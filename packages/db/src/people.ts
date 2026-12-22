import { createHash, randomBytes, randomUUID } from "node:crypto";
import { assertUserId, LedgerError, type User } from "@mon22r/domain";
import { and, asc, eq, gt, isNotNull, isNull } from "drizzle-orm";

import type { Mon22rDb } from "./client.js";
import { getAccount, getUser, getUserByTelegramId, readUserFlags, updateStoredUser } from "./repository.js";
import { invites, people, transactions, users } from "./schema.js";

/** People one ledger can hold besides its owner. */
export const MAX_MEMBERS = 5;
/** An unused invitation stops working after three days. */
export const INVITE_TTL_MS = 3 * 86_400_000;
const MAX_OPEN_INVITES = 5;
const MAX_NAME_LENGTH = 64;

export type LedgerRole = "owner" | "member";

/** The ledger a person works with, and what they are in it. */
export type LedgerSession = {
  readonly user: User;
  readonly role: LedgerRole;
};

export type PersonSettings = {
  readonly telegramId: number;
  /** Name from Telegram, empty until the person has written once. */
  readonly name: string;
  readonly notifyShared: boolean;
  /** Minute of the local day for the evening reminder. Null: off. */
  readonly reminderMinute: number | null;
  readonly reminderSentOn: string | null;
  readonly weeklyDigest: boolean;
  readonly digestSentOn: string | null;
  /** The account this person chose in the ledger they joined. Null: they use the ledger's. */
  readonly defaultAccountId: string | null;
};

export type PersonPatch = {
  readonly notifyShared?: boolean;
  readonly reminderMinute?: number | null;
  readonly reminderSentOn?: string | null;
  readonly weeklyDigest?: boolean;
  readonly digestSentOn?: string | null;
};

export type LedgerPerson = {
  readonly telegramId: number;
  readonly name: string;
  readonly role: LedgerRole;
  /** False for somebody who left but whose entries stayed. */
  readonly active: boolean;
  readonly joinedAt: string | null;
};

export type Invite = {
  readonly id: string;
  readonly userId: string;
  readonly createdAt: string;
  readonly expiresAt: string;
};

export type InviteState = "open" | "used" | "expired" | "revoked";

/**
 * Ledger this Telegram account works with: the one it was invited into, otherwise its own.
 * Null when there is neither.
 */
export function openLedger(db: Mon22rDb, telegramId: number): LedgerSession | null {
  const own = getUserByTelegramId(db, telegramId);
  const joined = db.orm
    .select({ userId: people.joinedUserId })
    .from(people)
    .where(eq(people.telegramId, telegramId))
    .get();
  if (joined?.userId != null) {
    const user = getUser(db, joined.userId);
    if (user !== null) return { user, role: "member" };
  }
  return own === null ? null : { user: own, role: "owner" };
}

/**
 * True for people the server's settings list, and for people such a person invited.
 * Taking an owner off the list closes the ledger for everyone who joined it.
 */
export function hasAccess(db: Mon22rDb, allowedIds: ReadonlySet<number>, telegramId: number): boolean {
  if (allowedIds.has(telegramId)) return true;
  const row = db.orm
    .select({ ownerId: users.telegramId })
    .from(people)
    .innerJoin(users, eq(users.id, people.joinedUserId))
    .where(eq(people.telegramId, telegramId))
    .get();
  return row?.ownerId != null && allowedIds.has(row.ownerId);
}

/** Keeps the name Telegram shows for this person. */
export function rememberPerson(db: Mon22rDb, telegramId: number, name: string, now: Date = new Date()): void {
  const clean = cleanName(name);
  db.orm
    .insert(people)
    .values({ telegramId, name: clean, createdAt: now.toISOString() })
    .onConflictDoUpdate({ target: people.telegramId, set: { name: clean } })
    .run();
}

export function readPerson(db: Mon22rDb, telegramId: number): PersonSettings {
  const row = db.orm.select().from(people).where(eq(people.telegramId, telegramId)).get();
  return {
    telegramId,
    name: row?.name ?? "",
    notifyShared: row?.notifyShared === 1,
    reminderMinute: row?.reminderMinute ?? null,
    reminderSentOn: row?.reminderSentOn ?? null,
    weeklyDigest: row?.weeklyDigest === 1,
    digestSentOn: row?.digestSentOn ?? null,
    defaultAccountId: row?.defaultAccountId ?? null,
  };
}

export function updatePerson(db: Mon22rDb, telegramId: number, patch: PersonPatch, now: Date = new Date()): void {
  const minute = patch.reminderMinute;
  if (minute != null && (!Number.isInteger(minute) || minute < 0 || minute > 1439)) {
    throw new LedgerError("invalid_posting", "Reminder time must be a minute of the day");
  }
  const flag = (value: boolean | undefined) => (value === undefined ? undefined : value ? 1 : 0);
  const next = {
    notifyShared: flag(patch.notifyShared),
    reminderMinute: patch.reminderMinute,
    reminderSentOn: patch.reminderSentOn,
    weeklyDigest: flag(patch.weeklyDigest),
    digestSentOn: patch.digestSentOn,
  };
  if (Object.values(next).every((value) => value === undefined)) return;
  db.orm
    .insert(people)
    .values({ telegramId, createdAt: now.toISOString(), ...next })
    .onConflictDoUpdate({ target: people.telegramId, set: next })
    .run();
}

/**
 * Owner first, then members by the day they joined.
 * With `withPast`, people who left but wrote entries follow, so those entries keep a name.
 */
export function listLedgerPeople(
  db: Mon22rDb,
  userId: string,
  options?: { readonly withPast?: boolean },
): readonly LedgerPerson[] {
  const owner = getUser(db, assertUserId(userId));
  if (owner === null) return [];
  const result: LedgerPerson[] = [];
  if (owner.telegramId !== null) {
    const { name } = readPerson(db, owner.telegramId);
    result.push({ telegramId: owner.telegramId, name, role: "owner", active: true, joinedAt: null });
  }
  const members = db.orm
    .select({ telegramId: people.telegramId, name: people.name, joinedAt: people.joinedAt })
    .from(people)
    .where(eq(people.joinedUserId, owner.id))
    .orderBy(asc(people.joinedAt), asc(people.telegramId))
    .all();
  for (const member of members) result.push({ ...member, role: "member", active: true });
  if (options?.withPast === true) {
    const known = new Set(result.map((person) => person.telegramId));
    const authors = db.orm
      .selectDistinct({ telegramId: transactions.createdBy })
      .from(transactions)
      .where(and(eq(transactions.userId, owner.id), isNotNull(transactions.createdBy)))
      .all();
    for (const { telegramId } of authors) {
      if (telegramId === null || known.has(telegramId)) continue;
      const { name } = readPerson(db, telegramId);
      result.push({ telegramId, name, role: "member", active: false, joinedAt: null });
    }
  }
  return result;
}

/**
 * Creates a one-time invitation into this ledger. Only its owner can.
 * The token is returned once and never stored: the database keeps its hash.
 */
export function createInvite(
  db: Mon22rDb,
  userId: string,
  actorId: number,
  now: Date = new Date(),
): Invite & { readonly token: string } {
  const owner = requireOwner(db, userId, actorId);
  const token = randomBytes(24).toString("base64url");
  const invite = {
    id: randomUUID(),
    userId: owner.id,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + INVITE_TTL_MS).toISOString(),
  };
  const apply = db.sqlite.transaction(() => {
    assertRoom(db, owner.id);
    const open = listOpenInvites(db, owner.id, now);
    for (const old of open.slice(MAX_OPEN_INVITES - 1)) revokeInvite(db, owner.id, actorId, old.id, now);
    db.orm
      .insert(invites)
      .values({ ...invite, tokenHash: hashToken(token), createdBy: actorId })
      .run();
  });
  apply();
  return { ...invite, token };
}

/** Invitations that still work, newest first. */
export function listOpenInvites(db: Mon22rDb, userId: string, now: Date = new Date()): readonly Invite[] {
  const owner = assertUserId(userId);
  return db.orm
    .select({
      id: invites.id,
      userId: invites.userId,
      createdAt: invites.createdAt,
      expiresAt: invites.expiresAt,
    })
    .from(invites)
    .where(
      and(
        eq(invites.userId, owner),
        isNull(invites.usedAt),
        isNull(invites.revokedAt),
        gt(invites.expiresAt, now.toISOString()),
      ),
    )
    .all()
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

/** Stops every invitation of a ledger that nobody has used yet. */
function revokeOpenInvites(db: Mon22rDb, userId: string, now: Date): void {
  db.orm
    .update(invites)
    .set({ revokedAt: now.toISOString() })
    .where(and(eq(invites.userId, userId), isNull(invites.usedAt), isNull(invites.revokedAt)))
    .run();
}

/** Stops an unused invitation. Returns false when there was nothing to stop. */
export function revokeInvite(
  db: Mon22rDb,
  userId: string,
  actorId: number,
  inviteId: string,
  now: Date = new Date(),
): boolean {
  const owner = requireOwner(db, userId, actorId);
  const result = db.orm
    .update(invites)
    .set({ revokedAt: now.toISOString() })
    .where(
      and(eq(invites.userId, owner.id), eq(invites.id, inviteId), isNull(invites.usedAt), isNull(invites.revokedAt)),
    )
    .run();
  return result.changes === 1;
}

/** Looks an invitation up by its token. Null when there is no such invitation. */
export function readInvite(
  db: Mon22rDb,
  token: string,
  now: Date = new Date(),
): (Invite & { readonly state: InviteState; readonly usedBy: number | null; readonly ownerName: string }) | null {
  const row = db.orm
    .select()
    .from(invites)
    .where(eq(invites.tokenHash, hashToken(token)))
    .get();
  if (row === undefined) return null;
  const owner = getUser(db, row.userId);
  if (owner === null) return null;
  const state: InviteState =
    row.usedAt !== null
      ? "used"
      : row.revokedAt !== null
        ? "revoked"
        : row.expiresAt <= now.toISOString()
          ? "expired"
          : "open";
  return {
    id: row.id,
    userId: row.userId,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    state,
    usedBy: row.usedBy,
    ownerName: owner.telegramId === null ? "" : readPerson(db, owner.telegramId).name,
  };
}

/**
 * Adds a person to the ledger the invitation belongs to and uses the invitation up.
 * Their own ledger, if they have one, stays as it is and opens again when they leave.
 * `already` means they are in this ledger, and the invitation stays unused.
 */
export function acceptInvite(
  db: Mon22rDb,
  token: string,
  person: { readonly telegramId: number; readonly name: string },
  now: Date = new Date(),
): { readonly status: "joined" | "already"; readonly user: User } {
  const apply = db.sqlite.transaction(() => {
    const invite = readInvite(db, token, now);
    const user = invite === null ? null : getUser(db, invite.userId);
    if (invite === null || user === null) throw new LedgerError("invite_invalid", "Invitation does not exist");
    if (user.telegramId === person.telegramId) {
      throw new LedgerError("not_allowed", "The owner is already in this ledger");
    }
    const current = db.orm
      .select({ userId: people.joinedUserId })
      .from(people)
      .where(eq(people.telegramId, person.telegramId))
      .get();
    if (current?.userId === user.id) return { status: "already" as const, user };
    if (invite.state !== "open") throw new LedgerError("invite_invalid", "Invitation no longer works");
    if (current?.userId != null) throw new LedgerError("conflict", "This person is in another shared ledger");
    const own = getUserByTelegramId(db, person.telegramId);
    if (own !== null && countMembers(db, own.id) > 0) {
      throw new LedgerError("conflict", "This person shares their own ledger with others");
    }
    assertRoom(db, user.id);
    // Their own ledger waits closed: nobody may be let into it meanwhile.
    if (own !== null) revokeOpenInvites(db, own.id, now);
    const joined = {
      name: cleanName(person.name),
      joinedUserId: user.id,
      joinedAt: now.toISOString(),
      ...FRESH_SETTINGS,
    };
    db.orm
      .insert(people)
      .values({ telegramId: person.telegramId, createdAt: now.toISOString(), ...joined })
      .onConflictDoUpdate({ target: people.telegramId, set: joined })
      .run();
    db.orm
      .update(invites)
      .set({ usedBy: person.telegramId, usedAt: now.toISOString() })
      .where(eq(invites.id, invite.id))
      .run();
    return { status: "joined" as const, user };
  });
  return apply();
}

/**
 * Takes a member out of the ledger. What they entered stays. Only the owner can.
 * Open invitations stop working too, since the member may hold one of them.
 */
export function removeMember(
  db: Mon22rDb,
  userId: string,
  actorId: number,
  memberId: number,
  now: Date = new Date(),
): boolean {
  const owner = requireOwner(db, userId, actorId);
  const apply = db.sqlite.transaction(() => {
    const removed = detach(db, owner.id, memberId);
    if (removed) revokeOpenInvites(db, owner.id, now);
    return removed;
  });
  return apply();
}

/** A member leaves by themselves. Returns the ledger they left, or null when they were in none. */
export function leaveLedger(db: Mon22rDb, telegramId: number): User | null {
  const session = openLedger(db, telegramId);
  if (session === null || session.role !== "member") return null;
  detach(db, session.user.id, telegramId);
  return session.user;
}

/** The account this person's entries go to by default: a member's own choice first, then the ledger's. */
export function readDefaultAccountId(db: Mon22rDb, userId: string, actorId?: number): string | null {
  const owner = assertUserId(userId);
  if (actorId !== undefined) {
    const member = memberRow(db, owner, actorId);
    if (member?.defaultAccountId != null) return member.defaultAccountId;
  }
  return readUserFlags(db, owner)?.defaultAccountId ?? null;
}

/** Sets the default account for one member, or for the ledger when its owner asks. */
export function writeDefaultAccountId(db: Mon22rDb, userId: string, accountId: string | null, actorId?: number): void {
  const owner = assertUserId(userId);
  if (actorId === undefined || memberRow(db, owner, actorId) === null) {
    updateStoredUser(db, owner, { defaultAccountId: accountId });
    return;
  }
  if (accountId !== null && getAccount(db, owner, accountId)?.archived !== false) {
    throw new LedgerError("account_not_found", "An active account was not found for this user");
  }
  db.orm.update(people).set({ defaultAccountId: accountId }).where(eq(people.telegramId, actorId)).run();
}

/** CSV header this person still has to describe. */
export function readPendingCsv(db: Mon22rDb, userId: string, actorId?: number): string | null {
  const owner = assertUserId(userId);
  const member = actorId === undefined ? null : memberRow(db, owner, actorId);
  return member === null ? (readUserFlags(db, owner)?.pendingCsvJson ?? null) : member.pendingCsvJson;
}

export function writePendingCsv(db: Mon22rDb, userId: string, json: string | null, actorId?: number): void {
  const owner = assertUserId(userId);
  if (actorId === undefined || memberRow(db, owner, actorId) === null) {
    updateStoredUser(db, owner, { pendingCsvJson: json });
    return;
  }
  db.orm.update(people).set({ pendingCsvJson: json }).where(eq(people.telegramId, actorId)).run();
}

/** What belongs to one ledger and not to the person. Their reminders go on wherever they are. */
const FRESH_SETTINGS = { defaultAccountId: null, pendingCsvJson: null, notifyShared: 0 } as const;

function detach(db: Mon22rDb, userId: string, telegramId: number): boolean {
  const result = db.orm
    .update(people)
    .set({ joinedUserId: null, joinedAt: null, ...FRESH_SETTINGS })
    .where(and(eq(people.telegramId, telegramId), eq(people.joinedUserId, userId)))
    .run();
  return result.changes === 1;
}

function memberRow(db: Mon22rDb, userId: string, telegramId: number) {
  return (
    db.orm
      .select()
      .from(people)
      .where(and(eq(people.telegramId, telegramId), eq(people.joinedUserId, userId)))
      .get() ?? null
  );
}

function requireOwner(db: Mon22rDb, userId: string, actorId: number): User {
  const user = getUser(db, assertUserId(userId));
  if (user === null || user.telegramId !== actorId) {
    throw new LedgerError("not_allowed", "Only the owner of the ledger can do this");
  }
  return user;
}

function countMembers(db: Mon22rDb, userId: string): number {
  return db.orm.select({ id: people.telegramId }).from(people).where(eq(people.joinedUserId, userId)).all().length;
}

function assertRoom(db: Mon22rDb, userId: string): void {
  if (countMembers(db, userId) >= MAX_MEMBERS) throw new LedgerError("conflict", "The ledger is full");
}

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function cleanName(name: string): string {
  return name.replace(/\s+/gu, " ").trim().slice(0, MAX_NAME_LENGTH);
}
