import {
  createInvite,
  createUser,
  getUserByTelegramId,
  leaveLedger,
  listCategories,
  listLedgerPeople,
  listOpenInvites,
  readDefaultAccountId,
  readPerson,
  readUserFlags,
  rememberPerson,
  removeMember,
  revokeInvite,
  updatePerson,
  updateStoredUser,
  writeDefaultAccountId,
} from "@mon22r/db";
import { DEFAULT_TIME_ZONE, LedgerError, type User } from "@mon22r/domain";

import { errorFields } from "../log.js";
import { eveningReminder } from "../reminders.js";
import { createStarterSet } from "../starter.js";
import { accountRows } from "./accounts.js";
import {
  nullable,
  optional,
  readBody,
  readBoolean,
  readCurrency,
  readId,
  readInteger,
  readMonth,
  readString,
  readTelegramId,
  requireChange,
} from "./body.js";
import { type Api, type ApiDeps, actorOf, announce, openSession, ownerOf } from "./context.js";
import { Refusal } from "./errors.js";

const LAST_MINUTE_OF_DAY = 1439;

/** Who is asking, setup, settings, and the people who share the ledger. */
export function registerPeople(app: Api, deps: ApiDeps): void {
  const { db, now, hooks } = deps;

  app.get("/api/me", (c) => {
    const { id: telegramId, name } = c.get("person");
    const session = openSession(deps, telegramId);
    // Somebody who opens the app before writing to the bot is still called by name in a shared ledger.
    if (readPerson(db, telegramId).name === "") rememberPerson(db, telegramId, name, now());
    const person = personOf(deps, telegramId);
    if (session === null) {
      return c.json({
        ready: false,
        telegramId,
        user: null,
        onboardingStep: "currency",
        accounts: [],
        categories: [],
        defaultAccountId: null,
        version: deps.version,
        role: "owner",
        person,
        people: [],
        canInvite: false,
      });
    }
    const { user, role } = session;
    // Setup belongs to the owner, so a member is never asked to finish it.
    const onboardingStep = role === "owner" ? (readUserFlags(db, user.id)?.onboardingStep ?? null) : null;
    return c.json({
      ready: onboardingStep === null,
      telegramId,
      user,
      onboardingStep,
      accounts: accountRows(db, user.id),
      categories: listCategories(db, user.id),
      defaultAccountId: readDefaultAccountId(db, user.id, telegramId),
      version: deps.version,
      role,
      person,
      people: listLedgerPeople(db, user.id, { withPast: true }),
      canInvite: role === "owner" && botUsername(deps) !== null,
    });
  });

  app.post("/api/setup", async (c) => {
    const body = await readBody(c);
    const telegramId = c.get("person").id;
    if (openSession(deps, telegramId)?.role === "member") {
      throw new LedgerError("not_allowed", "Only the owner sets the ledger up");
    }
    const homeCurrency = readCurrency(body, "homeCurrency");
    const timeZone = optional(body, "timeZone", nullable(readString)) ?? DEFAULT_TIME_ZONE;
    const starterAccounts = optional(body, "starterAccounts", readBoolean) ?? false;
    const existing = getUserByTelegramId(db, telegramId) ?? createUser(db, { telegramId, homeCurrency, timeZone });
    const user = updateStoredUser(db, existing.id, { homeCurrency, timeZone, onboardingStep: null });
    if (starterAccounts) createStarterSet(db, user);
    return c.json({ user, accounts: accountRows(db, user.id), onboardingStep: null });
  });

  app.patch("/api/settings", async (c) => {
    const body = await readBody(c);
    const { user, role, telegramId } = actorOf(deps, c);
    const profile = {
      homeCurrency: optional(body, "homeCurrency", readCurrency),
      timeZone: optional(body, "timeZone", readString),
    };
    const defaultAccountId = optional(body, "defaultAccountId", nullable(readString));
    requireChange({ ...profile, defaultAccountId });
    const changesLedger = profile.homeCurrency !== undefined || profile.timeZone !== undefined;
    if (changesLedger && role !== "owner") {
      throw new LedgerError("not_allowed", "Only the owner changes the currency and the time zone");
    }
    const apply = db.sqlite.transaction((): User => {
      if (defaultAccountId !== undefined) writeDefaultAccountId(db, user.id, defaultAccountId, telegramId);
      return changesLedger ? updateStoredUser(db, user.id, profile) : user;
    });
    return c.json({ user: apply(), defaultAccountId: readDefaultAccountId(db, user.id, telegramId) });
  });

  app.patch("/api/me/settings", async (c) => {
    const body = await readBody(c);
    const { user, telegramId } = actorOf(deps, c);
    const { defaultAccountId, reminderMinute, ...flags } = requireChange({
      defaultAccountId: optional(body, "defaultAccountId", nullable(readString)),
      notifyShared: optional(body, "notifyShared", readBoolean),
      reminderMinute: optional(
        body,
        "reminderMinute",
        nullable((source, key) => readInteger(source, key, 0, LAST_MINUTE_OF_DAY)),
      ),
      weeklyDigest: optional(body, "weeklyDigest", readBoolean),
    });
    const apply = db.sqlite.transaction(() => {
      if (defaultAccountId !== undefined) writeDefaultAccountId(db, user.id, defaultAccountId, telegramId);
      const evening = reminderMinute === undefined ? {} : eveningReminder(reminderMinute, user, now());
      updatePerson(db, telegramId, { ...flags, ...evening }, now());
    });
    apply();
    return c.json({
      person: personOf(deps, telegramId),
      defaultAccountId: readDefaultAccountId(db, user.id, telegramId),
    });
  });

  app.get("/api/invites", (c) => {
    const { user } = ownerOf(deps, c);
    const invites = listOpenInvites(db, user.id, now());
    return c.json({ invites: invites.map(({ id, createdAt, expiresAt }) => ({ id, createdAt, expiresAt })) });
  });

  app.post("/api/invites", (c) => {
    const { user, telegramId } = ownerOf(deps, c);
    const username = botUsername(deps);
    if (username === null) {
      throw new Refusal(503, "unavailable", "Бот ещё запускается. Попробуйте через минуту.");
    }
    try {
      const { id, token, expiresAt } = createInvite(db, user.id, telegramId, now());
      return c.json({ id, link: `https://t.me/${username}?start=join_${token}`, expiresAt }, 201);
    } catch (error) {
      if (!(error instanceof LedgerError) || error.code !== "conflict") throw error;
      throw new Refusal(409, "conflict", "В бюджете уже максимум участников.");
    }
  });

  app.delete("/api/invites/:id", (c) => {
    const { user, telegramId } = ownerOf(deps, c);
    return c.json({ revoked: revokeInvite(db, user.id, telegramId, readId(c.req.param("id")), now()) });
  });

  app.delete("/api/people/:telegramId", (c) => {
    const { user, telegramId } = ownerOf(deps, c);
    const memberId = readTelegramId(c.req.param("telegramId"));
    const removed = removeMember(db, user.id, telegramId, memberId);
    if (removed) announceDeparture(deps, "removed", user, memberId);
    return c.json({ removed });
  });

  app.post("/api/leave", (c) => {
    const telegramId = c.get("person").id;
    // Asked of the database directly: leaving must work even when the shared ledger is closed.
    const left = leaveLedger(db, telegramId);
    if (left === null) throw new Refusal(409, "conflict", "Выйти можно только из чужого бюджета.");
    announceDeparture(deps, "left", left, telegramId);
    return c.json({ left: true });
  });

  app.post("/api/export", async (c) => {
    const month = optional(await readBody(c), "month", nullable(readMonth)) ?? null;
    const actor = actorOf(deps, c);
    const { buildExport, sendFile } = hooks;
    if (buildExport === undefined || sendFile === undefined) {
      throw new Refusal(503, "unavailable", "Выгрузка сейчас недоступна.");
    }
    const file = buildExport(actor, month);
    try {
      await sendFile(actor.telegramId, file);
    } catch (error) {
      deps.log.warn("export not sent", errorFields(error));
      throw new Refusal(503, "unavailable", "Не удалось отправить файл в чат. Попробуйте ещё раз.");
    }
    return c.json({ sent: true });
  });
}

/** A person's own preferences, without the bookkeeping of what was already sent to them. */
function personOf(deps: ApiDeps, telegramId: number) {
  const { name, notifyShared, reminderMinute, weeklyDigest, defaultAccountId } = readPerson(deps.db, telegramId);
  return { telegramId, name, notifyShared, reminderMinute, weeklyDigest, defaultAccountId };
}

function botUsername(deps: ApiDeps): string | null {
  return deps.hooks.botUsername?.() ?? null;
}

function announceDeparture(deps: ApiDeps, event: "removed" | "left", user: User, telegramId: number): void {
  const { name } = readPerson(deps.db, telegramId);
  announce(deps, () => deps.hooks.onPeople?.({ event, user, telegramId, name }));
}
