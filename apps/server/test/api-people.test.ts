import {
  createAccount,
  createCategory,
  createIncomePlan,
  createInvite,
  createRegularPayment,
  hasAccess,
  listLedgerPeople,
  listOpenInvites,
  MAX_MEMBERS,
  type Mon22rDb,
  materializePlanExpectation,
  openLedger,
  readInvite,
  readPerson,
  recordTransaction,
  rememberPerson,
  setCategoryLimit,
  updateStoredUser,
} from "@mon22r/db";
import type { User } from "@mon22r/domain";
import { describe, expect, it } from "vitest";

import { apiClient, createLedger, GUEST, joinLedger, NOW, OWNER, snapshot } from "./api-client.js";
import { memoryDatabase } from "./helpers.js";

const STRANGER = 99;
const NOVEMBER = { year: 2026, month: 11 };

/** One of everything that has an id. */
function furnish(db: Mon22rDb, user: User) {
  const account = createAccount(db, user.id, { name: "Карта", currency: "RSD" });
  const spare = createAccount(db, user.id, { name: "Наличные", currency: "RSD" });
  const category = createCategory(db, user.id, { name: "Еда" });
  const { transaction } = recordTransaction(db, user.id, {
    accountId: account.id,
    kind: "expense",
    amountMinor: 35_000,
    currency: "RSD",
    occurredAt: NOW.toISOString(),
    description: "тайный подарок",
  });
  const payment = createRegularPayment(db, user.id, {
    name: "Аренда",
    amountMinor: 5_000_000,
    currency: "RSD",
    dayOfMonth: 5,
    startYear: 2026,
    startMonth: 11,
  });
  const plan = createIncomePlan(db, user.id, {
    name: "зп",
    amountMinor: 18_000_000,
    currency: "RSD",
    dayOfMonth: 5,
    recurrence: "monthly",
    startYear: 2026,
    startMonth: 11,
  });
  const expectation = materializePlanExpectation(db, user.id, plan.id, NOVEMBER);
  setCategoryLimit(db, user.id, { categoryId: category.id, currency: "RSD", amountMinor: 3_000_000 });
  return { account, spare, category, transaction, payment, plan, expectation };
}

describe("who gets in", () => {
  it("lets neither a stranger nor an unsigned request in on any endpoint there is", async () => {
    const db = memoryDatabase();
    createLedger(db);
    const { app, call } = apiClient(db, { botUsername: () => "mon22r_test_bot" });
    const before = snapshot(db);
    const endpoints = app.routes.filter((route) => route.path.startsWith("/api/") && route.method !== "ALL");
    expect(endpoints.length).toBeGreaterThan(30);
    for (const { method, path } of endpoints) {
      const target = path.replace(":telegramId", String(OWNER)).replace(":month", "2026-11").replace(":id", "some-id");
      const body = method === "GET" || method === "DELETE" ? undefined : {};
      const refused = [];
      for (const as of [STRANGER, null]) {
        const { status, json } = await call(method, target, body, as);
        refused.push(`${method} ${path} ${status} ${json.code}`);
        expect(Object.keys(json)).toEqual(["error", "code"]);
      }
      // A stranger is known, so asking again from the same page is of no use to them.
      expect(refused).toEqual([`${method} ${path} 403 no_access`, `${method} ${path} 401 unauthorized`]);
    }
    expect(snapshot(db)).toBe(before);
  });

  it("lets an invited person in without any server setting, into the shared ledger and past setup", async () => {
    const db = memoryDatabase();
    const user = createLedger(db);
    furnish(db, user);
    rememberPerson(db, OWNER, "Аня", NOW);
    const { call } = apiClient(db, { botUsername: () => "mon22r_test_bot" });
    expect((await call("GET", "/api/me", undefined, GUEST)).status).toBe(403);

    joinLedger(db, user, GUEST);
    const me = await call("GET", "/api/me", undefined, GUEST);
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({
      ready: true,
      onboardingStep: null,
      telegramId: GUEST,
      user: { id: user.id },
      role: "member",
      canInvite: false,
      person: { telegramId: GUEST, name: "Боря", notifyShared: false, reminderMinute: null, weeklyDigest: false },
      people: [
        { telegramId: OWNER, name: "Аня", role: "owner", active: true, joinedAt: null },
        { telegramId: GUEST, name: "Боря", role: "member", active: true, joinedAt: NOW.toISOString() },
      ],
    });
    expect((await call("GET", "/api/me")).json).toMatchObject({ role: "owner", canInvite: true });
  });

  it("never asks a member to finish the owner's setup", async () => {
    const db = memoryDatabase();
    const user = createLedger(db);
    updateStoredUser(db, user.id, { onboardingStep: "accounts" });
    joinLedger(db, user, GUEST);
    const { call } = apiClient(db);
    expect((await call("GET", "/api/me")).json).toMatchObject({ ready: false, onboardingStep: "accounts" });
    expect((await call("GET", "/api/me", undefined, GUEST)).json).toMatchObject({ ready: true, onboardingStep: null });
  });

  it("closes the ledger to a member at once when the owner removes them, and keeps their entries", async () => {
    const db = memoryDatabase();
    const user = createLedger(db);
    const { account } = furnish(db, user);
    joinLedger(db, user, GUEST);
    const events: unknown[] = [];
    const { call } = apiClient(db, { onPeople: (event) => void events.push(event) });
    const entry = {
      id: crypto.randomUUID(),
      kind: "expense",
      amountMinor: 100,
      accountId: account.id,
      categoryId: null,
    };
    expect((await call("POST", "/api/transactions", { ...entry, description: "чай" }, GUEST)).status).toBe(201);

    expect((await call("DELETE", `/api/people/${GUEST}`)).json).toEqual({ removed: true });
    expect((await call("GET", "/api/me", undefined, GUEST)).status).toBe(403);
    expect((await call("GET", "/api/month?month=2026-11", undefined, GUEST)).status).toBe(403);
    expect(events).toEqual([{ event: "removed", user, telegramId: GUEST, name: "Боря" }]);
    // Removing twice, and removing the owner, change nothing.
    expect((await call("DELETE", `/api/people/${GUEST}`)).json).toEqual({ removed: false });
    expect((await call("DELETE", `/api/people/${OWNER}`)).json).toEqual({ removed: false });
    expect((await call("DELETE", "/api/people/abc")).status).toBe(400);
    expect(events).toHaveLength(1);
    expect((await call("GET", "/api/me")).json.people).toMatchObject([
      { telegramId: OWNER, active: true },
      { telegramId: GUEST, name: "Боря", active: false },
    ]);
  });

  it("closes the ledger to everybody in it at once when the server stops serving its owner", async () => {
    const db = memoryDatabase();
    const user = createLedger(db);
    furnish(db, user);
    const listed = 78;
    joinLedger(db, user, GUEST);
    joinLedger(db, user, listed, "Вера");
    const allowed = new Set([OWNER, listed]);
    const { call } = apiClient(db, { allowed });
    expect((await call("GET", "/api/me", undefined, GUEST)).status).toBe(200);
    expect((await call("GET", "/api/me", undefined, listed)).json).toMatchObject({ role: "member" });

    allowed.delete(OWNER);
    for (const as of [OWNER, GUEST, listed]) {
      expect((await call("GET", "/api/me", undefined, as)).status).toBe(403);
      expect((await call("GET", "/api/transactions?month=2026-11", undefined, as)).status).toBe(403);
    }
    // Somebody the server serves by themselves can still walk out, and then sets up a ledger of their own.
    expect((await call("POST", "/api/leave", undefined, listed)).json).toEqual({ left: true });
    expect((await call("GET", "/api/me", undefined, listed)).json).toMatchObject({ ready: false, role: "owner" });
  });

  it("lets a member leave, back to their own ledger if they have one", async () => {
    const db = memoryDatabase();
    const user = createLedger(db);
    joinLedger(db, user, GUEST);
    const events: unknown[] = [];
    const { call } = apiClient(db, {
      allowed: new Set([OWNER, STRANGER]),
      onPeople: (event) => void events.push(event),
    });
    expect((await call("POST", "/api/leave")).status).toBe(409);
    expect((await call("POST", "/api/leave", undefined, GUEST)).json).toEqual({ left: true });
    expect((await call("GET", "/api/me", undefined, GUEST)).status).toBe(403);
    expect(events).toEqual([{ event: "left", user, telegramId: GUEST, name: "Боря" }]);

    const own = createLedger(db, STRANGER);
    joinLedger(db, user, STRANGER, "Вера");
    expect((await call("GET", "/api/me", undefined, STRANGER)).json).toMatchObject({ user: { id: user.id } });
    await call("POST", "/api/leave", undefined, STRANGER);
    expect((await call("GET", "/api/me", undefined, STRANGER)).json).toMatchObject({
      user: { id: own.id },
      role: "owner",
    });
  });
});

describe("what belongs to the owner", () => {
  it("refuses a member everything that decides about the ledger itself", async () => {
    const db = memoryDatabase();
    const user = createLedger(db);
    joinLedger(db, user, GUEST);
    joinLedger(db, user, 78, "Вера");
    const invite = createInvite(db, user.id, OWNER, NOW);
    const { call } = apiClient(db, { botUsername: () => "mon22r_test_bot" });
    const before = snapshot(db);
    const attempts: readonly (readonly [string, string, unknown?])[] = [
      ["POST", "/api/setup", { homeCurrency: "EUR" }],
      ["PATCH", "/api/settings", { homeCurrency: "EUR" }],
      ["PATCH", "/api/settings", { timeZone: "Europe/London", defaultAccountId: null }],
      ["GET", "/api/invites"],
      ["POST", "/api/invites"],
      ["DELETE", `/api/invites/${invite.id}`],
      ["DELETE", "/api/people/78"],
      ["DELETE", `/api/people/${OWNER}`],
    ];
    for (const [method, path, body] of attempts) {
      const answer = await call(method, path, body, GUEST);
      expect(answer).toMatchObject({
        status: 403,
        json: { error: "Это может сделать только владелец бюджета.", code: "not_allowed" },
      });
    }
    expect(snapshot(db)).toBe(before);
  });

  it("creates invitation links that work once, lists them without the secret, and withdraws them", async () => {
    const db = memoryDatabase();
    const user = createLedger(db);
    let username: string | null = null;
    const { call, lines } = apiClient(db, { botUsername: () => username });
    expect((await call("GET", "/api/me")).json.canInvite).toBe(false);
    expect(await call("POST", "/api/invites")).toMatchObject({ status: 503, json: { code: "unavailable" } });
    expect(listOpenInvites(db, user.id, NOW)).toEqual([]);

    username = "mon22r_test_bot";
    const created = await call("POST", "/api/invites");
    expect(created.status).toBe(201);
    const link = String(created.json.link);
    const token = /^https:\/\/t\.me\/mon22r_test_bot\?start=join_([\w-]{32})$/.exec(link)?.[1] ?? "";
    expect(readInvite(db, token, NOW)).toMatchObject({ id: created.json.id, state: "open" });
    const listed = await call("GET", "/api/invites");
    expect(listed.json).toEqual({
      invites: [{ id: created.json.id, createdAt: NOW.toISOString(), expiresAt: created.json.expiresAt }],
    });
    expect((await call("DELETE", `/api/invites/${created.json.id}`)).json).toEqual({ revoked: true });
    expect((await call("DELETE", `/api/invites/${created.json.id}`)).json).toEqual({ revoked: false });
    expect(readInvite(db, token, NOW)?.state).toBe("revoked");
    expect(JSON.stringify(lines)).not.toContain(token);
    expect(JSON.stringify(lines)).not.toContain("join_");
  });

  it("says plainly when the ledger is full", async () => {
    const db = memoryDatabase();
    const user = createLedger(db);
    for (let index = 0; index < MAX_MEMBERS; index += 1) joinLedger(db, user, 100 + index);
    const { call } = apiClient(db, { botUsername: () => "mon22r_test_bot" });
    expect(await call("POST", "/api/invites")).toMatchObject({
      status: 409,
      json: { error: "В бюджете уже максимум участников.", code: "conflict" },
    });
  });
});

describe("two ledgers on one server", () => {
  it("answers 404 for every id of another ledger and changes nothing", async () => {
    const db = memoryDatabase();
    const mine = furnish(db, createLedger(db));
    const other = createLedger(db, STRANGER);
    const theirs = furnish(db, other);
    const invite = createInvite(db, other.id, STRANGER, NOW);
    joinLedger(db, other, GUEST);
    const { call } = apiClient(db, { allowed: new Set([OWNER, STRANGER]) });
    const before = snapshot(db);
    const id = crypto.randomUUID();
    const entry = { id, kind: "expense", amountMinor: 100, description: "чай" };
    const terms = { name: "Свет", amountMinor: 100, currency: "RSD", dayOfMonth: 5 };
    const attempts: readonly (readonly [string, string, unknown?])[] = [
      ["PATCH", `/api/transactions/${theirs.transaction.id}`, { amountMinor: 1 }],
      ["PATCH", `/api/transactions/${theirs.transaction.id}`, { day: "2026-11-01" }],
      ["PATCH", `/api/transactions/${mine.transaction.id}`, { accountId: theirs.account.id }],
      ["PATCH", `/api/transactions/${mine.transaction.id}`, { categoryId: theirs.category.id }],
      ["POST", "/api/transactions/categorize", { ids: [mine.transaction.id], categoryId: theirs.category.id }],
      ["POST", "/api/transactions", { ...entry, accountId: theirs.account.id, categoryId: null }],
      ["POST", "/api/transactions", { ...entry, accountId: mine.account.id, categoryId: theirs.category.id }],
      [
        "POST",
        "/api/transfers",
        { id, amountMinor: 1, fromAccountId: mine.account.id, toAccountId: theirs.account.id },
      ],
      [
        "POST",
        "/api/transfers",
        { id, amountMinor: 1, fromAccountId: theirs.account.id, toAccountId: mine.account.id },
      ],
      ["PATCH", `/api/accounts/${theirs.account.id}`, { balanceMinor: 1 }],
      ["PATCH", `/api/accounts/${theirs.account.id}`, { name: "Моя" }],
      ["DELETE", `/api/accounts/${theirs.spare.id}`],
      ["PATCH", `/api/categories/${theirs.category.id}`, { name: "Моя" }],
      ["DELETE", `/api/categories/${theirs.category.id}`],
      ["PUT", "/api/limits", { categoryId: theirs.category.id, currency: "RSD", amountMinor: 1 }],
      ["PUT", "/api/limits", { categoryId: theirs.category.id, currency: "RSD", amountMinor: null }],
      ["POST", "/api/regular", { ...terms, id, accountId: theirs.account.id, categoryId: null }],
      ["POST", "/api/regular", { ...terms, id, accountId: null, categoryId: theirs.category.id }],
      ["PATCH", `/api/regular/${theirs.payment.id}`, { amountMinor: 1 }],
      ["DELETE", `/api/regular/${theirs.payment.id}`],
      ["POST", `/api/regular/${theirs.payment.id}/months/2026-11`, { action: "pay" }],
      ["POST", `/api/regular/${theirs.payment.id}/months/2026-11`, { action: "skip" }],
      ["POST", `/api/regular/${mine.payment.id}/months/2026-11`, { action: "pay", accountId: theirs.account.id }],
      ["POST", "/api/plans", { ...terms, accountId: theirs.account.id, recurrence: "monthly" }],
      ["PATCH", `/api/plans/${theirs.plan.id}`, { active: false }],
      ["PATCH", `/api/expectations/${theirs.expectation.id}`, { status: "received" }],
      ["PATCH", "/api/settings", { defaultAccountId: theirs.account.id }],
      ["PATCH", "/api/me/settings", { defaultAccountId: theirs.account.id, weeklyDigest: true }],
    ];
    for (const [method, path, body] of attempts) {
      const answer = await call(method, path, body);
      expect(`${method} ${path} ${JSON.stringify(body)} ${answer.status}`).toBe(
        `${method} ${path} ${JSON.stringify(body)} 404`,
      );
    }
    // These answer with what they did, which is nothing.
    expect((await call("DELETE", `/api/transactions/${theirs.transaction.id}`)).json).toEqual({ deleted: [] });
    expect((await call("DELETE", `/api/invites/${invite.id}`)).json).toEqual({ revoked: false });
    expect((await call("DELETE", `/api/people/${GUEST}`)).json).toEqual({ removed: false });
    expect(snapshot(db)).toBe(before);
  });

  it("refuses an id that is taken in another ledger without showing or changing what holds it", async () => {
    const db = memoryDatabase();
    const { account, spare } = furnish(db, createLedger(db));
    const other = createLedger(db, STRANGER);
    const theirs = furnish(db, other);
    const { call, lines } = apiClient(db);
    const before = snapshot(db);
    const id = theirs.transaction.id;
    const terms = { name: "Свет", amountMinor: 100, currency: "RSD", dayOfMonth: 5, accountId: null };
    const attempts: readonly (readonly [string, unknown])[] = [
      [
        "/api/transactions",
        { id, kind: "expense", amountMinor: 1, accountId: account.id, categoryId: null, description: "" },
      ],
      ["/api/transfers", { id, amountMinor: 1, fromAccountId: account.id, toAccountId: spare.id }],
      ["/api/regular", { ...terms, id: theirs.payment.id, categoryId: null }],
      ["/api/plans", { ...terms, id: theirs.plan.id, recurrence: "monthly" }],
      ["/api/accounts", { id: theirs.account.id, name: "Моя", currency: "RSD", balanceMinor: 1 }],
      ["/api/categories", { id: theirs.category.id, name: "Моя" }],
    ];
    for (const [path, body] of attempts) {
      const answer = await call("POST", path, body);
      expect(answer.status).toBe(409);
      expect(answer.json).toEqual({
        error: "Не удалось записать. Закройте форму и введите заново.",
        code: "conflict",
      });
    }
    expect(snapshot(db)).toBe(before);
    expect(lines.filter((line) => line.level === "error")).toEqual([]);
  });
});

describe("personal settings", () => {
  it("keeps a member's default account and reminders apart from the owner's", async () => {
    const db = memoryDatabase();
    const user = createLedger(db);
    const { account, spare } = furnish(db, user);
    joinLedger(db, user, GUEST);
    const { call } = apiClient(db);
    expect((await call("PATCH", "/api/settings", { defaultAccountId: account.id })).json).toMatchObject({
      defaultAccountId: account.id,
    });
    // Without a choice of their own a member uses the ledger's default, and can tell that it is not theirs.
    expect((await call("GET", "/api/me", undefined, GUEST)).json).toMatchObject({
      defaultAccountId: account.id,
      person: { defaultAccountId: null },
    });
    const changed = await call(
      "PATCH",
      "/api/me/settings",
      { defaultAccountId: spare.id, notifyShared: true, reminderMinute: 1260, weeklyDigest: true },
      GUEST,
    );
    expect(changed.json).toEqual({
      person: {
        telegramId: GUEST,
        name: "Боря",
        notifyShared: true,
        reminderMinute: 1260,
        weeklyDigest: true,
        defaultAccountId: spare.id,
      },
      defaultAccountId: spare.id,
    });
    expect((await call("GET", "/api/me")).json).toMatchObject({
      defaultAccountId: account.id,
      person: { reminderMinute: null, notifyShared: false },
    });
    // An older page sends the default account to /api/settings, also for a member.
    const older = await call("PATCH", "/api/settings", { defaultAccountId: null }, GUEST);
    expect(older.json).toMatchObject({ user: { id: user.id }, defaultAccountId: account.id });
    expect((await call("GET", "/api/me")).json.defaultAccountId).toBe(account.id);

    const off = await call("PATCH", "/api/me/settings", { reminderMinute: null }, GUEST);
    expect(off.json).toMatchObject({ person: { reminderMinute: null, weeklyDigest: true } });
  });

  it("refuses values out of range and applies nothing of a refused change", async () => {
    const db = memoryDatabase();
    const user = createLedger(db);
    const archived = createAccount(db, user.id, { name: "Старая", currency: "RSD", archived: true });
    const { call } = apiClient(db);
    const before = snapshot(db);
    for (const body of [
      {},
      { unknown: true },
      { reminderMinute: 1440 },
      { reminderMinute: -1 },
      { reminderMinute: 12.5 },
      { reminderMinute: "1260" },
      { notifyShared: 1 },
      { notifyShared: true, weeklyDigest: "yes" },
      { weeklyDigest: true, defaultAccountId: archived.id },
      "[]",
    ]) {
      expect((await call("PATCH", "/api/me/settings", body)).status).toBe(400);
    }
    expect(snapshot(db)).toBe(before);
  });

  it("takes the name from the signed launch data only while the bot does not know one", async () => {
    const db = memoryDatabase();
    createLedger(db);
    const { call } = apiClient(db);
    expect((await call("GET", "/api/me")).json.person).toMatchObject({ name: "A" });
    rememberPerson(db, OWNER, "Аня", NOW);
    expect((await call("GET", "/api/me")).json.person).toMatchObject({ name: "Аня" });
    expect(readPerson(db, OWNER).name).toBe("Аня");
  });
});

describe("export", () => {
  it("builds the file for the person who asked and sends it into their chat", async () => {
    const db = memoryDatabase();
    const user = createLedger(db);
    joinLedger(db, user, GUEST);
    const sent: unknown[] = [];
    const months: unknown[] = [];
    const { call } = apiClient(db, {
      buildExport: (actor, month) => {
        months.push([actor.telegramId, actor.user.id, month]);
        return { name: "entries.csv", content: "date,note", caption: "Записи" };
      },
      sendFile: async (telegramId, file) => void sent.push([telegramId, file.name]),
    });
    expect((await call("POST", "/api/export", { month: "2026-11" }, GUEST)).json).toEqual({ sent: true });
    expect((await call("POST", "/api/export", {})).json).toEqual({ sent: true });
    expect(months).toEqual([
      [GUEST, user.id, NOVEMBER],
      [OWNER, user.id, null],
    ]);
    expect(sent).toEqual([
      [GUEST, "entries.csv"],
      [OWNER, "entries.csv"],
    ]);
    expect((await call("POST", "/api/export", { month: "2026-13" })).status).toBe(400);
    expect(sent).toHaveLength(2);
  });

  it("says so when the bot is not there or Telegram refuses the file, and logs no content", async () => {
    const db = memoryDatabase();
    createLedger(db);
    const without = await apiClient(db).call("POST", "/api/export", {});
    expect(without).toMatchObject({ status: 503, json: { error: "Выгрузка сейчас недоступна.", code: "unavailable" } });

    const { call, lines } = apiClient(db, {
      buildExport: () => ({ name: "entries.csv", content: "тайный подарок", caption: "Записи" }),
      sendFile: () => Promise.reject(new Error("telegram is down")),
    });
    expect(await call("POST", "/api/export", {})).toMatchObject({ status: 503, json: { code: "unavailable" } });
    expect(lines.some((line) => line.level === "warn" && line.message === "export not sent")).toBe(true);
    expect(JSON.stringify(lines)).not.toContain("подарок");
  });
});

it("never logs links, tokens, names, notes, search text or Telegram IDs, also when a request fails", async () => {
  const db = memoryDatabase();
  const user = createLedger(db);
  const { account } = furnish(db, user);
  joinLedger(db, user, GUEST, "Боряна");
  const { call, lines } = apiClient(db, {
    botUsername: () => "mon22r_test_bot",
    onEntries: () => {
      throw new Error("the bot is away");
    },
  });
  const invite = await call("POST", "/api/invites");
  const token = String(invite.json.link).split("join_")[1] ?? "";
  const entry = { id: crypto.randomUUID(), kind: "expense", amountMinor: 73_519, accountId: account.id };
  // A failing hook does not reach the person who wrote the entry.
  expect((await call("POST", "/api/transactions", { ...entry, categoryId: null, description: "секрет" })).status).toBe(
    201,
  );
  expect(lines.some((line) => line.level === "warn" && line.message === "announcement failed")).toBe(true);
  await call("GET", `/api/search?q=${encodeURIComponent("искомое")}`);
  await call("DELETE", `/api/people/${GUEST}`);
  db.sqlite.exec("DROP TABLE invites");
  expect((await call("DELETE", `/api/invites/${token}`)).status).toBe(500);
  db.sqlite.exec("DROP TABLE message_links; DROP TABLE people");
  expect((await call("DELETE", `/api/people/${GUEST}`)).status).toBe(500);

  const logged = JSON.stringify(lines);
  expect(lines.filter((line) => line.message === "request failed").length).toBeGreaterThan(0);
  expect(token).toHaveLength(32);
  for (const secret of [
    token,
    "join_",
    "t.me",
    "Боряна",
    "секрет",
    "73519",
    "искомое",
    encodeURIComponent("искомое"),
  ]) {
    expect(logged).not.toContain(secret);
  }
  expect(logged).not.toContain(`/people/${GUEST}`);
});

it("lists the people of the ledger the request belongs to, never of another one", async () => {
  const db = memoryDatabase();
  const user = createLedger(db);
  const other = createLedger(db, STRANGER);
  joinLedger(db, other, GUEST);
  const { call } = apiClient(db, { allowed: new Set([OWNER, STRANGER]) });
  expect((await call("GET", "/api/me")).json.people).toMatchObject([{ telegramId: OWNER }]);
  expect(listLedgerPeople(db, user.id)).toHaveLength(1);
  expect(openLedger(db, GUEST)?.user.id).toBe(other.id);
  expect(hasAccess(db, new Set([OWNER]), GUEST)).toBe(false);
});
