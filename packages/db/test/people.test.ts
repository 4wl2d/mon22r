import {
  acceptInvite,
  createAccount,
  createInvite,
  createUser,
  hasAccess,
  INVITE_TTL_MS,
  leaveLedger,
  listLedgerPeople,
  listOpenInvites,
  MAX_MEMBERS,
  type Mon22rDb,
  migrate,
  openDatabase,
  openLedger,
  readDefaultAccountId,
  readInvite,
  readPendingCsv,
  readPerson,
  recordTransaction,
  rememberPerson,
  removeMember,
  revokeInvite,
  updatePerson,
  writeDefaultAccountId,
  writePendingCsv,
} from "@mon22r/db";
import type { LedgerErrorCode } from "@mon22r/domain";
import { afterEach, describe, expect, it } from "vitest";

const OWNER = 1;
const GUEST = 2;
const NOW = new Date("2026-11-10T12:00:00.000Z");
const ALLOWED: ReadonlySet<number> = new Set([OWNER]);
const open: Mon22rDb[] = [];

function shared() {
  const db = openDatabase(":memory:");
  open.push(db);
  migrate(db);
  const user = createUser(db, { id: "user-a", telegramId: OWNER, homeCurrency: "RSD" });
  const card = createAccount(db, user.id, { id: "card", name: "Карта", currency: "RSD" });
  rememberPerson(db, OWNER, "Аня", NOW);
  return { db, user, card };
}

function join(db: Mon22rDb, userId: string, telegramId: number, name = "Боря") {
  const { token } = createInvite(db, userId, OWNER, NOW);
  return acceptInvite(db, token, { telegramId, name }, NOW);
}

function codeOf(run: () => unknown): LedgerErrorCode | string {
  try {
    run();
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error ? String(error.code) : "no code";
  }
  return "did not throw";
}

afterEach(() => {
  for (const db of open) db.close();
  open.length = 0;
});

describe("invitations", () => {
  it("lets an invited person into the ledger without any server setting", () => {
    const { db, user } = shared();
    expect(hasAccess(db, ALLOWED, GUEST)).toBe(false);
    expect(openLedger(db, GUEST)).toBeNull();

    expect(join(db, user.id, GUEST).status).toBe("joined");
    expect(hasAccess(db, ALLOWED, GUEST)).toBe(true);
    expect(openLedger(db, GUEST)).toMatchObject({ role: "member", user: { id: user.id } });
    expect(openLedger(db, OWNER)).toMatchObject({ role: "owner", user: { id: user.id } });
    expect(listLedgerPeople(db, user.id)).toMatchObject([
      { telegramId: OWNER, name: "Аня", role: "owner", active: true },
      { telegramId: GUEST, name: "Боря", role: "member", active: true },
    ]);
    // The ledger closes for everybody once the server stops serving its owner.
    expect(hasAccess(db, new Set(), GUEST)).toBe(false);
  });

  it("works once, keeps no readable token, and stops when it expires or is withdrawn", () => {
    const { db, user } = shared();
    const used = createInvite(db, user.id, OWNER, NOW);
    const stored = JSON.stringify(db.sqlite.prepare("SELECT * FROM invites").all());
    expect(stored).not.toContain(used.token);
    acceptInvite(db, used.token, { telegramId: GUEST, name: "Боря" }, NOW);
    expect(readInvite(db, used.token, NOW)).toMatchObject({ state: "used", usedBy: GUEST, ownerName: "Аня" });
    expect(codeOf(() => acceptInvite(db, used.token, { telegramId: 3, name: "Вера" }, NOW))).toBe("invite_invalid");
    // Pressing the button twice is harmless.
    expect(acceptInvite(db, used.token, { telegramId: GUEST, name: "Боря" }, NOW).status).toBe("already");

    const late = createInvite(db, user.id, OWNER, NOW);
    const after = new Date(NOW.getTime() + INVITE_TTL_MS);
    expect(readInvite(db, late.token, after)?.state).toBe("expired");
    expect(codeOf(() => acceptInvite(db, late.token, { telegramId: 3, name: "Вера" }, after))).toBe("invite_invalid");

    expect(revokeInvite(db, user.id, OWNER, late.id, NOW)).toBe(true);
    expect(revokeInvite(db, user.id, OWNER, late.id, NOW)).toBe(false);
    expect(codeOf(() => acceptInvite(db, late.token, { telegramId: 3, name: "Вера" }, NOW))).toBe("invite_invalid");
    expect(codeOf(() => acceptInvite(db, "made-up", { telegramId: 3, name: "Вера" }, NOW))).toBe("invite_invalid");
    expect(listOpenInvites(db, user.id, NOW)).toEqual([]);
    expect(hasAccess(db, ALLOWED, 3)).toBe(false);
  });

  it("does not let somebody who left back in through the invitation they already used", () => {
    const { db, user } = shared();
    const { token } = createInvite(db, user.id, OWNER, NOW);
    acceptInvite(db, token, { telegramId: GUEST, name: "Боря" }, NOW);
    removeMember(db, user.id, OWNER, GUEST);
    expect(codeOf(() => acceptInvite(db, token, { telegramId: GUEST, name: "Боря" }, NOW))).toBe("invite_invalid");
    expect(hasAccess(db, ALLOWED, GUEST)).toBe(false);
  });

  it("belongs to the owner alone", () => {
    const { db, user } = shared();
    const invite = createInvite(db, user.id, OWNER, NOW);
    join(db, user.id, GUEST);
    join(db, user.id, 3, "Вера");
    expect(codeOf(() => createInvite(db, user.id, GUEST, NOW))).toBe("not_allowed");
    expect(codeOf(() => revokeInvite(db, user.id, GUEST, invite.id, NOW))).toBe("not_allowed");
    expect(codeOf(() => removeMember(db, user.id, GUEST, 3))).toBe("not_allowed");
    expect(codeOf(() => acceptInvite(db, invite.token, { telegramId: OWNER, name: "Аня" }, NOW))).toBe("not_allowed");
    expect(removeMember(db, user.id, OWNER, OWNER)).toBe(false);
  });

  it("caps the number of people and of open invitations", () => {
    const { db, user } = shared();
    for (let index = 0; index < 8; index += 1) createInvite(db, user.id, OWNER, new Date(NOW.getTime() + index));
    expect(listOpenInvites(db, user.id, NOW)).toHaveLength(5);
    const spare = createInvite(db, user.id, OWNER, new Date(NOW.getTime() + 100));
    for (let index = 0; index < MAX_MEMBERS; index += 1) join(db, user.id, 10 + index);
    expect(codeOf(() => createInvite(db, user.id, OWNER, NOW))).toBe("conflict");
    expect(listLedgerPeople(db, user.id)).toHaveLength(MAX_MEMBERS + 1);
    expect(readInvite(db, spare.token, NOW)?.state).not.toBe("used");
  });
});

describe("open invitations", () => {
  it("stop working when somebody is removed, who may still hold one", () => {
    const { db, user } = shared();
    join(db, user.id, GUEST);
    const spare = createInvite(db, user.id, OWNER, NOW);
    expect(removeMember(db, user.id, OWNER, 77, NOW)).toBe(false);
    expect(readInvite(db, spare.token, NOW)?.state).toBe("open");
    expect(removeMember(db, user.id, OWNER, GUEST, NOW)).toBe(true);
    expect(readInvite(db, spare.token, NOW)?.state).toBe("revoked");
    expect(codeOf(() => acceptInvite(db, spare.token, { telegramId: GUEST, name: "Боря" }, NOW))).toBe(
      "invite_invalid",
    );
  });

  it("to a ledger stop working once its owner moves into another one", () => {
    const { db, user } = shared();
    const own = createUser(db, { id: "user-b", telegramId: GUEST, homeCurrency: "EUR" });
    const spare = createInvite(db, own.id, GUEST, NOW);
    join(db, user.id, GUEST);
    expect(readInvite(db, spare.token, NOW)?.state).toBe("revoked");
  });
});

describe("a person with their own ledger", () => {
  it("finds it untouched after leaving the shared one", () => {
    const { db, user } = shared();
    const own = createUser(db, { id: "user-b", telegramId: GUEST, homeCurrency: "EUR" });
    createAccount(db, own.id, { id: "own", name: "Своя", currency: "EUR" });
    join(db, user.id, GUEST);
    expect(openLedger(db, GUEST)?.user.id).toBe(user.id);

    expect(leaveLedger(db, GUEST)?.id).toBe(user.id);
    expect(openLedger(db, GUEST)).toMatchObject({ role: "owner", user: { id: own.id } });
    expect(leaveLedger(db, GUEST)).toBeNull();
    expect(leaveLedger(db, OWNER)).toBeNull();
  });

  it("cannot join while others depend on it, nor sit in two shared ledgers", () => {
    const { db, user } = shared();
    const second = createUser(db, { id: "user-b", telegramId: 20, homeCurrency: "EUR" });
    const guestOfSecond = createInvite(db, second.id, 20, NOW);
    acceptInvite(db, guestOfSecond.token, { telegramId: GUEST, name: "Боря" }, NOW);
    expect(codeOf(() => join(db, user.id, GUEST))).toBe("conflict");
    expect(codeOf(() => join(db, user.id, 20))).toBe("conflict");
    expect(openLedger(db, GUEST)?.user.id).toBe(second.id);
  });
});

describe("personal settings inside a shared ledger", () => {
  it("keeps the default account and the pending CSV apart for each person", () => {
    const { db, user, card } = shared();
    const cash = createAccount(db, user.id, { id: "cash", name: "Наличные", currency: "RSD" });
    join(db, user.id, GUEST);
    writeDefaultAccountId(db, user.id, card.id, OWNER);
    expect(readDefaultAccountId(db, user.id, GUEST)).toBe(card.id);
    writeDefaultAccountId(db, user.id, cash.id, GUEST);
    expect(readDefaultAccountId(db, user.id, GUEST)).toBe(cash.id);
    expect(readDefaultAccountId(db, user.id, OWNER)).toBe(card.id);
    expect(readDefaultAccountId(db, user.id)).toBe(card.id);
    expect(codeOf(() => writeDefaultAccountId(db, user.id, "foreign", GUEST))).toBe("account_not_found");

    writePendingCsv(db, user.id, "{}", GUEST);
    expect(readPendingCsv(db, user.id, GUEST)).toBe("{}");
    expect(readPendingCsv(db, user.id, OWNER)).toBeNull();
  });

  it("stores reminders, which stay the person's own when they leave", () => {
    const { db, user } = shared();
    join(db, user.id, GUEST);
    updatePerson(db, GUEST, { notifyShared: true, reminderMinute: 21 * 60, weeklyDigest: true }, NOW);
    expect(readPerson(db, GUEST)).toMatchObject({
      name: "Боря",
      notifyShared: true,
      reminderMinute: 1260,
      weeklyDigest: true,
    });
    expect(codeOf(() => updatePerson(db, GUEST, { reminderMinute: 1440 }))).toBe("invalid_posting");
    leaveLedger(db, GUEST);
    expect(readPerson(db, GUEST)).toMatchObject({ notifyShared: false, reminderMinute: 1260, weeklyDigest: true });
    join(db, user.id, GUEST);
    expect(readPerson(db, GUEST)).toMatchObject({ reminderMinute: 1260, weeklyDigest: true });
  });

  it("keeps the name of somebody who left on the entries they wrote", () => {
    const { db, user, card } = shared();
    join(db, user.id, GUEST);
    recordTransaction(db, user.id, {
      accountId: card.id,
      kind: "expense",
      amountMinor: 100,
      currency: "RSD",
      occurredAt: NOW.toISOString(),
      createdBy: GUEST,
    });
    leaveLedger(db, GUEST);
    expect(listLedgerPeople(db, user.id)).toHaveLength(1);
    expect(listLedgerPeople(db, user.id, { withPast: true })).toMatchObject([
      { telegramId: OWNER, active: true },
      { telegramId: GUEST, name: "Боря", active: false },
    ]);
  });
});
