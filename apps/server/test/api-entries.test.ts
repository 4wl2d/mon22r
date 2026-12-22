import {
  createAccount,
  createCategory,
  createRegularPayment,
  getTransaction,
  listTransactions,
  type Mon22rDb,
  recordTransaction,
  recordTransfer,
  updateAccount,
} from "@mon22r/db";
import type { Transaction } from "@mon22r/domain";
import { describe, expect, it } from "vitest";

import { apiClient, createLedger, GUEST, joinLedger, NOW, OWNER } from "./api-client.js";
import { memoryDatabase } from "./helpers.js";

type Told = { readonly actor: { readonly telegramId: number }; readonly transactions: readonly Transaction[] };

function setUp(options?: { now?: () => Date; timeZone?: string }) {
  const db = memoryDatabase();
  const user = createLedger(db, OWNER, options?.timeZone);
  const card = createAccount(db, user.id, { name: "Карта", currency: "RSD" });
  const cash = createAccount(db, user.id, { name: "Наличные", currency: "RSD" });
  const euro = createAccount(db, user.id, { name: "Евро", currency: "EUR" });
  const food = createCategory(db, user.id, { name: "Еда" });
  const told: Told[] = [];
  const api = apiClient(db, { onEntries: (input) => void told.push(input), now: options?.now ?? (() => NOW) });
  const draft = () => ({
    id: crypto.randomUUID() as string,
    kind: "expense",
    amountMinor: 35_000,
    accountId: card.id,
    categoryId: null as string | null,
    description: "кофе",
  });
  return { db, user, card, cash, euro, food, told, ...api, draft };
}

function transactionOf(json: Record<string, unknown>): Transaction {
  return json.transaction as Transaction;
}

describe("creating an entry", () => {
  it("records it now, in the account's currency, under the person who sent it", async () => {
    const { db, user, euro, food, told, call, draft } = setUp();
    joinLedger(db, user, GUEST);
    const input = { ...draft(), accountId: euro.id, categoryId: food.id, description: "  кофе \n с собой " };
    const created = await call("POST", "/api/transactions", input, GUEST);
    expect(created.status).toBe(201);
    expect(created.json.transaction).toMatchObject({
      id: input.id,
      kind: "expense",
      direction: "outflow",
      amountMinor: 35_000,
      currency: "EUR",
      categoryId: food.id,
      description: "кофе с собой",
      occurredAt: NOW.toISOString(),
      createdAt: NOW.toISOString(),
      createdBy: GUEST,
    });
    expect(told).toMatchObject([{ actor: { telegramId: GUEST, role: "member" }, transactions: [{ id: input.id }] }]);
  });

  it("writes once when the same request arrives twice, even after the account was archived", async () => {
    const { db, user, card, told, call, draft } = setUp();
    const input = draft();
    const first = await call("POST", "/api/transactions", input);
    updateAccount(db, user.id, card.id, { archived: true });
    const again = await call("POST", "/api/transactions", { ...input, id: input.id.toUpperCase(), amountMinor: 1 });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.json).toEqual(first.json);
    expect(listTransactions(db, user.id)).toHaveLength(1);
    expect(told).toHaveLength(1);
  });

  it("puts another day at the current local time, and today at this very moment", async () => {
    // 23:30 in Belgrade is still the 12th there, and 22:30 in UTC.
    const late = new Date("2026-11-12T22:30:15.250Z");
    const { call, draft } = setUp({ now: () => late });
    const today = await call("POST", "/api/transactions", { ...draft(), day: "2026-11-12" });
    expect(transactionOf(today.json).occurredAt).toBe(late.toISOString());
    const summer = await call("POST", "/api/transactions", { ...draft(), day: "2026-07-01" });
    expect(transactionOf(summer.json).occurredAt).toBe("2026-07-01T21:30:15.000Z");
    const tomorrow = await call("POST", "/api/transactions", { ...draft(), day: "2026-11-13" });
    expect(tomorrow).toMatchObject({ status: 400, json: { error: "Дата в будущем.", code: "invalid_posting" } });
  });

  it("counts today in the ledger's time zone, not in UTC", async () => {
    // Already the 13th in Auckland while UTC and the server are on the 12th.
    const evening = new Date("2026-11-12T20:00:00.000Z");
    const { call, draft } = setUp({ now: () => evening, timeZone: "Pacific/Auckland" });
    const today = await call("POST", "/api/transactions", { ...draft(), day: "2026-11-13" });
    expect(transactionOf(today.json).occurredAt).toBe(evening.toISOString());
    expect((await call("POST", "/api/transactions", { ...draft(), day: "2026-11-14" })).status).toBe(400);
  });

  it("settles the regular payment it is named after", async () => {
    const { db, user, call, draft } = setUp();
    createRegularPayment(db, user.id, {
      name: "Аренда",
      amountMinor: 5_000_000,
      currency: "RSD",
      dayOfMonth: 15,
      startYear: 2026,
      startMonth: 11,
    });
    const paid = { ...draft(), description: "аренда", amountMinor: 5_100_000 };
    await call("POST", "/api/transactions", paid);
    expect((await call("GET", "/api/month?month=2026-11")).json.regular).toMatchObject([
      { name: "Аренда", status: "recorded", transactionId: paid.id },
    ]);
  });

  it("refuses fields that do not fit and writes nothing", async () => {
    const { db, user, card, call, draft } = setUp();
    const closed = createAccount(db, user.id, { name: "Старая", currency: "RSD", archived: true });
    const bad: Record<string, unknown>[] = [
      { id: undefined },
      { id: "1" },
      { id: `${crypto.randomUUID()}x` },
      { kind: "transfer" },
      { kind: "Expense" },
      { kind: undefined },
      { amountMinor: 0 },
      { amountMinor: -100 },
      { amountMinor: 10.5 },
      { amountMinor: "100" },
      { amountMinor: Number.MAX_SAFE_INTEGER },
      { amountMinor: null },
      { accountId: null },
      { accountId: { id: card.id } },
      { accountId: closed.id },
      { categoryId: undefined },
      { categoryId: 5 },
      { description: 5 },
      { description: undefined },
      { description: "x".repeat(501) },
      { day: "12.11.2026" },
      { day: "2026-11-31" },
      { day: "0026-11-12" },
      { day: null },
      { day: "2026-11-12T10:00:00Z" },
    ];
    for (const change of bad) {
      const answer = await call("POST", "/api/transactions", { ...draft(), ...change });
      expect(`${JSON.stringify(change)} ${answer.status}`).toBe(`${JSON.stringify(change)} 400`);
      expect(answer.json.error).toMatch(/^[А-Я]/);
    }
    expect(listTransactions(db, user.id)).toEqual([]);
  });
});

describe("changing an entry", () => {
  it("changes the amount, note, kind and category, and keeps who wrote it", async () => {
    const { db, user, food, call, draft } = setUp();
    joinLedger(db, user, GUEST);
    const { id } = transactionOf((await call("POST", "/api/transactions", draft(), GUEST)).json);
    const changed = await call("PATCH", `/api/transactions/${id}`, {
      amountMinor: 40_000,
      description: "кофе и булка",
      kind: "refund",
      categoryId: food.id,
    });
    expect(changed.json.transaction).toMatchObject({
      amountMinor: 40_000,
      description: "кофе и булка",
      kind: "refund",
      direction: "inflow",
      categoryId: food.id,
      createdBy: GUEST,
      occurredAt: NOW.toISOString(),
    });
    expect(getTransaction(db, user.id, id)).toEqual(changed.json.transaction);
  });

  it("moves an entry to another day at its own local time of day, across a clock change too", async () => {
    const { db, user, card, call } = setUp();
    const { transaction } = recordTransaction(db, user.id, {
      accountId: card.id,
      kind: "expense",
      amountMinor: 100,
      currency: "RSD",
      // 08:15:30 in Belgrade, summer time.
      occurredAt: "2026-10-20T06:15:30.500Z",
    });
    const path = `/api/transactions/${transaction.id}`;
    const same = await call("PATCH", path, { day: "2026-10-20" });
    expect(transactionOf(same.json).occurredAt).toBe("2026-10-20T06:15:30.500Z");
    const winter = await call("PATCH", path, { day: "2026-11-02" });
    expect(transactionOf(winter.json).occurredAt).toBe("2026-11-02T07:15:30.000Z");
    expect(await call("PATCH", path, { day: "2026-11-13" })).toMatchObject({
      status: 400,
      json: { error: "Дата в будущем." },
    });
  });

  it("needs the amount in the new currency to move between currencies", async () => {
    const { db, user, euro, cash, call, draft } = setUp();
    const { id } = transactionOf((await call("POST", "/api/transactions", draft())).json);
    expect((await call("PATCH", `/api/transactions/${id}`, { accountId: cash.id })).json.transaction).toMatchObject({
      accountId: cash.id,
      amountMinor: 35_000,
    });
    expect(await call("PATCH", `/api/transactions/${id}`, { accountId: euro.id })).toMatchObject({
      status: 400,
      json: { code: "currency_mismatch" },
    });
    expect(getTransaction(db, user.id, id)).toMatchObject({ accountId: cash.id, currency: "RSD" });
    const moved = await call("PATCH", `/api/transactions/${id}`, { accountId: euro.id, amountMinor: 299 });
    expect(moved.json.transaction).toMatchObject({ accountId: euro.id, currency: "EUR", amountMinor: 299 });
  });

  it("moves nothing to an archived account, while an entry that is there can still be changed", async () => {
    const { db, user, card, cash, call, draft } = setUp();
    const { id } = transactionOf((await call("POST", "/api/transactions", draft())).json);
    updateAccount(db, user.id, cash.id, { archived: true });
    expect(await call("PATCH", `/api/transactions/${id}`, { accountId: cash.id })).toMatchObject({
      status: 400,
      json: { error: "Этот счёт в архиве. Выберите другой." },
    });
    expect(getTransaction(db, user.id, id)?.accountId).toBe(card.id);
    updateAccount(db, user.id, card.id, { archived: true });
    const same = await call("PATCH", `/api/transactions/${id}`, { accountId: card.id, amountMinor: 40_000 });
    expect(same.json.transaction).toMatchObject({ accountId: card.id, amountMinor: 40_000 });
  });

  it("keeps the two sides of a transfer together", async () => {
    const { db, user, card, cash, euro, food, call } = setUp();
    const [out, into] = recordTransfer(db, user.id, {
      fromAccountId: card.id,
      toAccountId: cash.id,
      from: { minor: 5000, currency: "RSD" },
      to: { minor: 5000, currency: "RSD" },
      occurredAt: "2026-11-10T09:00:00.000Z",
      description: "Карта → Наличные",
    });
    const change = { amountMinor: 7000, description: "на рынок", day: "2026-11-09" };
    expect((await call("PATCH", `/api/transactions/${into.id}`, change)).status).toBe(200);
    for (const id of [out.id, into.id]) {
      expect(getTransaction(db, user.id, id)).toMatchObject({
        amountMinor: 7000,
        description: "на рынок",
        occurredAt: "2026-11-09T09:00:00.000Z",
      });
    }
    for (const refused of [
      { kind: "expense" },
      { categoryId: food.id },
      { accountId: card.id },
      { accountId: euro.id },
      { accountId: euro.id, amountMinor: 10 },
    ]) {
      expect((await call("PATCH", `/api/transactions/${into.id}`, refused)).status).toBe(400);
    }
    expect(getTransaction(db, user.id, into.id)).toMatchObject({ accountId: cash.id, kind: "transfer" });
  });

  it("refuses an empty change and values that do not fit", async () => {
    const { db, user, call, draft } = setUp();
    const { id } = transactionOf((await call("POST", "/api/transactions", draft())).json);
    const before = getTransaction(db, user.id, id);
    for (const body of [
      {},
      { note: "x" },
      { amountMinor: 0 },
      { kind: "transfer" },
      { description: null },
      { day: 5 },
    ]) {
      expect((await call("PATCH", `/api/transactions/${id}`, body)).status).toBe(400);
    }
    expect((await call("PATCH", `/api/transactions/${crypto.randomUUID()}`, { amountMinor: 1 })).status).toBe(404);
    expect(getTransaction(db, user.id, id)).toEqual(before);
  });
});

describe("transfers", () => {
  it("writes both sides once, names them after the accounts, and tells the bot once", async () => {
    const { db, user, card, cash, told, call } = setUp();
    const input = { id: crypto.randomUUID(), fromAccountId: card.id, toAccountId: cash.id, amountMinor: 50_000 };
    // Within one currency what arrives is what left, whatever the request claims.
    const first = await call("POST", "/api/transfers", { ...input, arrivalMinor: 1, day: "2026-11-10" });
    expect(first.status).toBe(201);
    expect(first.json.transactions).toMatchObject([
      { id: input.id, direction: "outflow", accountId: card.id, amountMinor: 50_000, description: "Карта → Наличные" },
      { direction: "inflow", accountId: cash.id, amountMinor: 50_000, occurredAt: "2026-11-10T10:00:00.000Z" },
    ]);
    const again = await call("POST", "/api/transfers", input);
    expect(again.status).toBe(200);
    expect(again.json).toEqual(first.json);
    expect(listTransactions(db, user.id).map((row) => row.createdBy)).toEqual([OWNER, OWNER]);
    expect(told).toHaveLength(1);
    expect(told[0]?.transactions).toHaveLength(2);
  });

  it("asks for the amount that arrived between currencies instead of guessing a rate", async () => {
    const { db, user, card, euro, call } = setUp();
    const input = { id: crypto.randomUUID(), fromAccountId: euro.id, toAccountId: card.id, amountMinor: 10_000 };
    expect(await call("POST", "/api/transfers", input)).toMatchObject({
      status: 400,
      json: { error: "Счета в разных валютах. Укажите, сколько пришло.", code: "currency_mismatch" },
    });
    expect((await call("POST", "/api/transfers", { ...input, arrivalMinor: 0 })).status).toBe(400);
    expect(listTransactions(db, user.id)).toEqual([]);
    const exchanged = { ...input, arrivalMinor: 1_172_000, description: "обмен" };
    expect((await call("POST", "/api/transfers", exchanged)).json.transactions).toMatchObject([
      { currency: "EUR", amountMinor: 10_000, description: "обмен" },
      { currency: "RSD", amountMinor: 1_172_000, description: "обмен" },
    ]);
  });

  it("refuses the same account twice, an archived account, and an id an ordinary entry has", async () => {
    const { db, user, card, cash, call, draft } = setUp();
    const input = { id: crypto.randomUUID(), fromAccountId: card.id, toAccountId: card.id, amountMinor: 100 };
    expect((await call("POST", "/api/transfers", input)).json.error).toBe("Выберите два разных счёта.");
    const entry = transactionOf((await call("POST", "/api/transactions", draft())).json);
    expect((await call("POST", "/api/transfers", { ...input, id: entry.id, toAccountId: cash.id })).status).toBe(409);
    updateAccount(db, user.id, cash.id, { archived: true });
    expect((await call("POST", "/api/transfers", { ...input, toAccountId: cash.id })).json.error).toBe(
      "Этот счёт в архиве. Выберите другой.",
    );
    expect(listTransactions(db, user.id)).toHaveLength(1);
  });
});

describe("finding entries", () => {
  function writeMany(db: Mon22rDb, userId: string, accountId: string, count: number, description: string): void {
    for (let index = 0; index < count; index += 1) {
      recordTransaction(db, userId, {
        accountId,
        kind: "expense",
        amountMinor: 100 + index,
        currency: "RSD",
        occurredAt: new Date(NOW.getTime() - index * 86_400_000).toISOString(),
        description,
      });
    }
  }

  it("looks through all months whatever the case, newest first, and says when there is more", async () => {
    const { db, user, card, call } = setUp();
    writeMany(db, user.id, card.id, 200, "Кофе с собой");
    writeMany(db, user.id, card.id, 3, "такси");
    const all = await call("GET", `/api/search?q=${encodeURIComponent("  КОФЕ ")}`);
    expect(all.json.transactions).toHaveLength(200);
    expect(all.json.more).toBe(false);
    expect((all.json.transactions as Transaction[])[0]?.occurredAt).toBe(NOW.toISOString());
    writeMany(db, user.id, card.id, 1, "кофе");
    const cut = await call("GET", `/api/search?q=${encodeURIComponent("кофе")}`);
    expect(cut.json.transactions).toHaveLength(200);
    expect(cut.json.more).toBe(true);
    for (const q of ["", "к", "%20%20к%20", "a".repeat(201)]) {
      expect((await call("GET", `/api/search?q=${q}`)).status).toBe(400);
    }
    expect((await call("GET", "/api/search")).status).toBe(400);
  });

  it("stays inside the ledger", async () => {
    const { db, call } = setUp();
    const other = createLedger(db, 99);
    const account = createAccount(db, other.id, { name: "Чужая", currency: "RSD" });
    writeMany(db, other.id, account.id, 2, "кофе");
    expect((await call("GET", `/api/search?q=${encodeURIComponent("кофе")}`)).json).toEqual({
      transactions: [],
      more: false,
    });
    expect((await call("GET", "/api/suggestions")).json).toEqual({ entries: [] });
  });

  it("suggests what this person writes, and the ledger's habits to somebody new", async () => {
    const { db, user, card, food, call, draft } = setUp();
    joinLedger(db, user, GUEST);
    for (const amountMinor of [30_000, 35_000]) {
      await call("POST", "/api/transactions", { ...draft(), amountMinor, categoryId: food.id });
    }
    const habit = {
      description: "кофе",
      kind: "expense",
      amountMinor: 35_000,
      currency: "RSD",
      categoryId: food.id,
      accountId: card.id,
      uses: 2,
    };
    expect((await call("GET", "/api/suggestions")).json).toEqual({ entries: [habit] });
    expect((await call("GET", "/api/suggestions", undefined, GUEST)).json).toEqual({ entries: [habit] });
    await call("POST", "/api/transactions", { ...draft(), description: "метро", amountMinor: 9_000 }, GUEST);
    expect((await call("GET", "/api/suggestions", undefined, GUEST)).json.entries).toMatchObject([
      { description: "метро", uses: 1 },
    ]);
  });
});
