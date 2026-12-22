import {
  createAccount,
  createCategory,
  createRegularPayment,
  getTransaction,
  listOpenExpectations,
  listRegularPaymentLines,
  listTransactions,
  markRegularPayment,
  recordTransaction,
  setAccountBalance,
  updateAccount,
} from "@mon22r/db";
import type { IncomePlan, RegularPayment, Transaction } from "@mon22r/domain";
import { describe, expect, it } from "vitest";

import type { AccountRow } from "../src/api/accounts.js";
import { apiClient, createLedger, GUEST, joinLedger, NOW, OWNER } from "./api-client.js";
import { memoryDatabase } from "./helpers.js";

const NOVEMBER = { year: 2026, month: 11 };

function setUp(now: Date = NOW) {
  const db = memoryDatabase();
  const user = createLedger(db);
  const card = createAccount(db, user.id, { name: "Карта", currency: "RSD", createdAt: "2026-01-01T00:00:00.000Z" });
  const euro = createAccount(db, user.id, { name: "Евро", currency: "EUR", createdAt: "2026-01-02T00:00:00.000Z" });
  const food = createCategory(db, user.id, { name: "Еда" });
  const told: Transaction[] = [];
  const api = apiClient(db, { now: () => now, onEntries: ({ transactions }) => void told.push(...transactions) });
  const spend = (accountId: string, amountMinor: number, currency = "RSD") =>
    recordTransaction(db, user.id, {
      accountId,
      kind: "expense",
      amountMinor,
      currency,
      occurredAt: NOW.toISOString(),
    }).transaction;
  return { db, user, card, euro, food, told, spend, ...api };
}

describe("accounts with balances", () => {
  it("shows what an account holds once it is stated, below zero too, and follows entries exactly", async () => {
    const { card, spend, call } = setUp();
    const created = await call("POST", "/api/accounts", { name: "Кредитка", currency: "RSD", balanceMinor: -150_075 });
    expect(created.status).toBe(201);
    const credit = created.json.account as AccountRow;
    expect(credit).toMatchObject({ balanceMinor: -150_075, entries: 0, archived: false });
    spend(credit.id, 1);
    spend(card.id, 35_000);
    const rows = (await call("GET", "/api/me")).json.accounts as AccountRow[];
    expect(rows.map((row) => [row.name, row.balanceMinor, row.entries])).toEqual([
      ["Карта", null, 1],
      ["Евро", null, 0],
      ["Кредитка", -150_076, 1],
    ]);

    // Stating a balance counts the entries that are already there.
    const stated = await call("PATCH", `/api/accounts/${card.id}`, { balanceMinor: 1_000_000, name: "Основная" });
    expect(stated.json).toMatchObject({ account: { name: "Основная", balanceMinor: 1_000_000, entries: 1 } });
    spend(card.id, 250_001);
    expect((await call("PATCH", `/api/accounts/${card.id}`, { name: "Карта" })).json.account).toMatchObject({
      balanceMinor: 749_999,
      entries: 2,
    });
    expect((await call("PATCH", `/api/accounts/${card.id}`, { balanceMinor: null })).json.account).toMatchObject({
      balanceMinor: null,
    });
    const hidden = await call("POST", "/api/accounts", { name: "Копилка", currency: "RSD", balanceMinor: null });
    expect(hidden.json.account).toMatchObject({ balanceMinor: null });
  });

  it("refuses a balance that is not an exact amount, and changes nothing else in that request", async () => {
    const { card, call } = setUp();
    for (const balanceMinor of [1.5, "100", Number.MAX_SAFE_INTEGER, true, {}]) {
      const answer = await call("PATCH", `/api/accounts/${card.id}`, { name: "Другая", balanceMinor });
      expect(answer).toMatchObject({ status: 400, json: { code: "invalid_amount" } });
    }
    expect((await call("PATCH", `/api/accounts/${card.id}`, {})).status).toBe(400);
    expect((await call("GET", "/api/me")).json.accounts).toMatchObject([{ name: "Карта" }, { name: "Евро" }]);
  });

  it("creates an account and a category once per id, and answers a repeat with the saved row", async () => {
    const { spend, call } = setUp();
    const account = { id: crypto.randomUUID(), name: "Копилка", currency: "RSD", balanceMinor: 1_000 };
    const created = await call("POST", "/api/accounts", account);
    expect(created).toMatchObject({ status: 201, json: { account: { id: account.id, balanceMinor: 1_000 } } });
    spend(account.id, 100);
    expect(await call("POST", "/api/accounts", { ...account, name: "Другая", balanceMinor: 5 })).toMatchObject({
      status: 200,
      json: { account: { name: "Копилка", balanceMinor: 900, entries: 1 } },
    });
    const category = { id: crypto.randomUUID(), name: "Спорт" };
    expect((await call("POST", "/api/categories", category)).status).toBe(201);
    expect(await call("POST", "/api/categories", { ...category, name: "Бассейн" })).toMatchObject({
      status: 200,
      json: { category },
    });
    expect((await call("POST", "/api/categories", { ...category, id: crypto.randomUUID() })).json).toEqual({
      error: "Такое название уже есть.",
      code: "conflict",
    });
    for (const [path, body] of [
      ["/api/accounts", account],
      ["/api/categories", category],
    ] as const) {
      expect((await call("POST", path, { ...body, id: "x" })).status).toBe(400);
    }
    const me = (await call("GET", "/api/me")).json;
    expect((me.accounts as AccountRow[]).map((row) => row.name)).toEqual(["Карта", "Евро", "Копилка"]);
    expect(me.categories).toMatchObject([{ name: "Еда" }, { name: "Спорт" }]);
  });

  it("deletes an account without entries and only archives one that has them", async () => {
    const { db, user, card, euro, spend, call } = setUp();
    spend(card.id, 100);
    expect((await call("DELETE", `/api/accounts/${euro.id}`)).json).toEqual({ deleted: true });
    expect((await call("DELETE", `/api/accounts/${euro.id}`)).status).toBe(404);
    expect(await call("DELETE", `/api/accounts/${card.id}`)).toMatchObject({
      status: 409,
      json: { error: "На этом счёте есть записи. Его можно убрать в архив.", code: "account_in_use" },
    });
    expect(listTransactions(db, user.id)).toHaveLength(1);
  });
});

describe("limits", () => {
  it("sets, replaces and removes a limit, per currency", async () => {
    const { card, food, call } = setUp();
    const byCurrency = (json: Record<string, unknown>) =>
      [...(json.limits as { currency: string }[])].sort((left, right) => left.currency.localeCompare(right.currency));
    const limit = { categoryId: food.id, currency: "RSD", amountMinor: 3_000_000 };
    await call("PUT", "/api/limits", limit);
    await call("PUT", "/api/limits", { ...limit, currency: "EUR", amountMinor: 10_000 });
    const replaced = await call("PUT", "/api/limits", { ...limit, amountMinor: 2_000_000 });
    expect(byCurrency(replaced.json)).toMatchObject([
      { categoryId: food.id, currency: "EUR", amountMinor: 10_000 },
      { categoryId: food.id, currency: "RSD", amountMinor: 2_000_000 },
    ]);
    expect((await call("GET", "/api/limits")).json).toEqual(replaced.json);

    const entry = { id: crypto.randomUUID(), kind: "expense", amountMinor: 50_000, accountId: card.id };
    await call("POST", "/api/transactions", { ...entry, categoryId: food.id, description: "обед" });
    expect(byCurrency((await call("GET", "/api/month?month=2026-11")).json)).toMatchObject([
      { currency: "EUR", amountMinor: 10_000, spentMinor: 0 },
      { currency: "RSD", amountMinor: 2_000_000, spentMinor: 50_000 },
    ]);
    const removed = await call("PUT", "/api/limits", { ...limit, currency: "EUR", amountMinor: null });
    expect(removed.json.limits).toHaveLength(1);
    for (const bad of [{ amountMinor: 0 }, { amountMinor: undefined }, { currency: "ZZZ" }, { categoryId: null }]) {
      expect((await call("PUT", "/api/limits", { ...limit, ...bad })).status).toBe(400);
    }
  });
});

describe("regular payments", () => {
  const rent = { name: "Аренда", amountMinor: 5_000_000, currency: "RSD", dayOfMonth: 15, accountId: null };

  it("starts this month while the day is ahead or today, and next month once it has passed", async () => {
    const { call } = setUp();
    const starts: string[] = [];
    for (const dayOfMonth of [11, 12, 15, 31]) {
      const body = { ...rent, id: crypto.randomUUID(), categoryId: null, dayOfMonth };
      const created = await call("POST", "/api/regular", body);
      expect(created.status).toBe(201);
      const payment = created.json.payment as RegularPayment;
      expect(payment).toMatchObject({ createdBy: OWNER, active: true });
      starts.push(`${dayOfMonth}: ${payment.startYear}-${payment.startMonth}`);
    }
    expect(starts).toEqual(["11: 2026-12", "12: 2026-11", "15: 2026-11", "31: 2026-11"]);
    const chosen = { ...rent, id: crypto.randomUUID(), categoryId: null, startMonth: "2027-03" };
    expect((await call("POST", "/api/regular", chosen)).json.payment).toMatchObject({ startYear: 2027, startMonth: 3 });
  });

  it("counts the 31st as the last day of a shorter month, and turns the year over in December", async () => {
    // The last day of November: a payment due on the 31st is due today.
    const november = setUp(new Date("2026-11-30T10:00:00.000Z"));
    const body = { ...rent, id: crypto.randomUUID(), categoryId: null };
    expect((await november.call("POST", "/api/regular", { ...body, dayOfMonth: 31 })).json.payment).toMatchObject({
      startYear: 2026,
      startMonth: 11,
    });
    const december = setUp(new Date("2026-12-20T10:00:00.000Z"));
    expect((await december.call("POST", "/api/regular", body)).json.payment).toMatchObject({
      startYear: 2027,
      startMonth: 1,
    });
  });

  it("creates once per id, changes, switches off, and deletes without touching what was paid", async () => {
    const { db, user, card, euro, food, call } = setUp();
    const body = { ...rent, id: crypto.randomUUID(), accountId: card.id, categoryId: food.id };
    const first = await call("POST", "/api/regular", body);
    const again = await call("POST", "/api/regular", { ...body, name: "Другое" });
    expect(again).toMatchObject({ status: 200, json: first.json });
    const path = `/api/regular/${body.id}`;
    expect((await call("PATCH", path, { amountMinor: 5_500_000, categoryId: null })).json.payment).toMatchObject({
      amountMinor: 5_500_000,
      categoryId: null,
      accountId: card.id,
    });
    expect((await call("PATCH", path, { currency: "EUR" })).json.code).toBe("currency_mismatch");
    expect((await call("PATCH", path, { currency: "EUR", accountId: euro.id })).status).toBe(200);
    expect((await call("PATCH", path, { active: false })).json.payment).toMatchObject({ active: false });
    expect((await call("GET", "/api/plans")).json).toMatchObject({
      plans: [],
      regular: [{ id: body.id, active: false }],
    });
    for (const bad of [
      {},
      { dayOfMonth: 0 },
      { dayOfMonth: 32 },
      { dayOfMonth: 1.5 },
      { name: " " },
      { name: "\u200b" },
      { active: 1 },
    ]) {
      expect((await call("PATCH", path, bad)).status).toBe(400);
    }
    await call("PATCH", path, { active: true });
    const paid = await call("POST", `${path}/months/2026-11`, { action: "pay" });
    expect(paid.status).toBe(200);
    expect((await call("DELETE", path)).json).toEqual({ deleted: true });
    expect((await call("DELETE", path)).status).toBe(404);
    expect(listTransactions(db, user.id)).toHaveLength(1);
  });

  it("pays a month once, for the amount and on the day given, and tells the bot once", async () => {
    const { db, user, card, food, told, call } = setUp();
    joinLedger(db, user, GUEST);
    const payment = createRegularPayment(db, user.id, {
      ...rent,
      categoryId: food.id,
      startYear: 2026,
      startMonth: 10,
    });
    const path = `/api/regular/${payment.id}/months/2026-10`;
    const row = async () => (await call("GET", "/api/month?month=2026-10")).json.regular;
    expect(await row()).toMatchObject([{ status: "due", amountMinor: 5_000_000, paid: null }]);
    const paid = await call("POST", path, { action: "pay", amountMinor: 5_200_000, day: "2026-11-02" }, GUEST);
    const transaction = paid.json.transaction as Transaction;
    expect(transaction).toMatchObject({
      kind: "expense",
      amountMinor: 5_200_000,
      accountId: card.id,
      categoryId: food.id,
      description: "Аренда",
      occurredAt: "2026-11-02T10:00:00.000Z",
      createdBy: GUEST,
    });
    expect(paid.json.created).toBe(true);
    // Whatever is asked next, a paid month stays paid with the same entry.
    for (const action of ["pay", "skip", "reopen"]) {
      expect((await call("POST", path, { action })).json).toMatchObject({
        transaction: { id: transaction.id },
        created: false,
      });
    }
    // The line says what was paid, also after the entry is corrected.
    expect(await row()).toMatchObject([{ amountMinor: 5_000_000, paid: { minor: 5_200_000, currency: "RSD" } }]);
    await call("PATCH", `/api/transactions/${transaction.id}`, { amountMinor: 5_100_000 });
    expect(await row()).toMatchObject([{ status: "recorded", paid: { minor: 5_100_000, currency: "RSD" } }]);
    expect(listTransactions(db, user.id)).toHaveLength(1);
    expect(told.map((item) => item.id)).toEqual([transaction.id]);

    await call("DELETE", `/api/transactions/${transaction.id}`);
    expect(await row()).toMatchObject([
      { paymentId: payment.id, status: "due", paid: null, transactionId: null, dayOfMonth: 15, active: true },
    ]);
  });

  it("records one entry and tells the bot once when two people press the button together", async () => {
    const { db, user, told, call } = setUp();
    joinLedger(db, user, GUEST);
    const payment = createRegularPayment(db, user.id, { ...rent, startYear: 2026, startMonth: 11 });
    const path = `/api/regular/${payment.id}/months/2026-11`;
    const [first, second] = await Promise.all([
      call("POST", path, { action: "pay" }),
      call("POST", path, { action: "pay" }, GUEST),
    ]);
    expect(first.json.transaction).toEqual(second.json.transaction);
    // Only one of them can take it back.
    expect([first.json.created, second.json.created].sort()).toEqual([false, true]);
    expect(listTransactions(db, user.id)).toHaveLength(1);
    expect(told).toHaveLength(1);
  });

  it("skips and reopens a month, and leaves a month nobody was asked about to its reminder", async () => {
    const { db, user, call } = setUp();
    const payment = createRegularPayment(db, user.id, { ...rent, startYear: 2026, startMonth: 11 });
    const path = `/api/regular/${payment.id}/months/2026-11`;
    const line = () => listRegularPaymentLines(db, user.id, NOVEMBER)[0];
    expect((await call("POST", path, { action: "reopen" })).json).toEqual({ transaction: null, created: false });
    expect(line()).toMatchObject({ status: "due", asked: false });
    expect((await call("POST", path, { action: "skip" })).json).toEqual({ transaction: null, created: false });
    expect(line()).toMatchObject({ status: "skipped" });
    await call("POST", path, { action: "reopen" });
    expect(line()).toMatchObject({ status: "due" });
    expect(listTransactions(db, user.id)).toEqual([]);
    for (const [target, body] of [
      [path, {}],
      [path, { action: "delete" }],
      [path, { action: "pay", day: "2026-11-13" }],
      [path, { action: "pay", amountMinor: 0 }],
      [`/api/regular/${payment.id}/months/2026-10`, { action: "pay" }],
      [`/api/regular/${payment.id}/months/november`, { action: "pay" }],
    ] as const) {
      expect((await call("POST", target, body)).status).toBe(400);
    }
    expect(listTransactions(db, user.id)).toEqual([]);
  });

  it("pays from the account named, else the payment's own, else the one this person uses", async () => {
    const { db, user, card, euro, spend, call } = setUp();
    joinLedger(db, user, GUEST);
    const cash = createAccount(db, user.id, { name: "Наличные", currency: "RSD" });
    const payOn = async (month: string, body: Record<string, unknown>, as = OWNER) => {
      const answer = await call("POST", `/api/regular/${payment.id}/months/${month}`, { action: "pay", ...body }, as);
      return answer.status === 200 ? (answer.json.transaction as Transaction).accountId : answer.json.error;
    };
    const payment = createRegularPayment(db, user.id, {
      ...rent,
      accountId: cash.id,
      startYear: 2026,
      startMonth: 1,
    });
    expect(await payOn("2026-01", { accountId: card.id })).toBe(card.id);
    expect(await payOn("2026-02", {})).toBe(cash.id);
    expect(await payOn("2026-03", { accountId: euro.id })).toBe("Валюта счёта не совпадает с валютой записи.");
    updateAccount(db, user.id, cash.id, { archived: true });
    expect(await payOn("2026-04", {})).toBe(card.id);
    expect(await payOn("2026-05", { accountId: cash.id })).toBe("Этот счёт в архиве. Выберите другой.");
    // A member's own habit decides for them.
    const shared = createAccount(db, user.id, { name: "Общая", currency: "RSD" });
    const entry = { id: crypto.randomUUID(), kind: "expense", amountMinor: 100, accountId: shared.id };
    await call("POST", "/api/transactions", { ...entry, categoryId: null, description: "" }, GUEST);
    spend(card.id, 100);
    expect(await payOn("2026-06", {}, GUEST)).toBe(shared.id);
    updateAccount(db, user.id, card.id, { archived: true });
    updateAccount(db, user.id, shared.id, { archived: true });
    expect(await payOn("2026-07", {})).toBe("Нет счёта в RSD. Добавьте его на вкладке «Счета».");
  });

  it("keeps a skipped month visible after the payment is switched off", async () => {
    const { db, user, call } = setUp();
    const payment = createRegularPayment(db, user.id, { ...rent, startYear: 2026, startMonth: 11 });
    markRegularPayment(db, user.id, payment.id, NOVEMBER, "skipped", NOW);
    await call("PATCH", `/api/regular/${payment.id}`, { active: false });
    expect((await call("GET", "/api/month?month=2026-11")).json.regular).toMatchObject([
      { paymentId: payment.id, status: "skipped", active: false },
    ]);
    expect((await call("GET", "/api/month?month=2026-12")).json.regular).toEqual([]);
  });
});

describe("expected income", () => {
  it("creates a plan once per id, with its first line open from the start", async () => {
    const { db, user, card, call } = setUp();
    const body = {
      id: crypto.randomUUID(),
      name: "зп",
      amountMinor: 18_000_000,
      currency: "RSD",
      dayOfMonth: 20,
      accountId: card.id,
      recurrence: "monthly",
      remind: true,
    };
    const created = await call("POST", "/api/plans", body);
    expect(created.status).toBe(201);
    expect(created.json.plan).toMatchObject({
      id: body.id,
      startYear: 2026,
      startMonth: 11,
      remind: true,
      active: true,
    });
    expect(await call("POST", "/api/plans", body)).toMatchObject({ status: 200, json: created.json });
    // The first line is there at once, so an income written in the chat can be matched to it.
    expect(listOpenExpectations(db, user.id)).toMatchObject([{ planId: body.id, year: 2026, month: 11, name: "зп" }]);

    const once = {
      ...body,
      id: undefined,
      recurrence: "once",
      startMonth: "2027-01",
      accountId: null,
      remind: undefined,
    };
    const plan = (await call("POST", "/api/plans", once)).json.plan as IncomePlan;
    expect(plan).toMatchObject({ recurrence: "once", startYear: 2027, startMonth: 1, remind: false });
    expect((await call("GET", "/api/plans")).json.plans).toHaveLength(2);

    for (const bad of [
      { recurrence: "weekly" },
      { startMonth: "2026-1" },
      { startMonth: null },
      { dayOfMonth: 40 },
      { id: "x" },
      { remind: "да" },
    ]) {
      expect((await call("POST", "/api/plans", { ...once, ...bad })).status).toBe(400);
    }
    expect((await call("GET", "/api/plans")).json.plans).toHaveLength(2);
  });

  it("moves a one-time income to another month with its line, unless the money has come", async () => {
    const { db, user, card, call } = setUp();
    const terms = { name: "Премия", amountMinor: 100_000, currency: "RSD", dayOfMonth: 20, accountId: card.id };
    const add = async (recurrence: string) =>
      (await call("POST", "/api/plans", { ...terms, recurrence, startMonth: "2026-11" })).json.plan as IncomePlan;
    const lines = () => listOpenExpectations(db, user.id).map((line) => [line.planId, line.month, line.dayOfMonth]);
    const once = await add("once");
    const path = `/api/plans/${once.id}`;
    expect((await call("PATCH", path, { startMonth: "2026-12", dayOfMonth: 5 })).json.plan).toMatchObject({
      startYear: 2026,
      startMonth: 12,
      dayOfMonth: 5,
    });
    expect(lines()).toEqual([[once.id, 12, 5]]);
    // Left out in December, it can still come in January.
    const skipped = listOpenExpectations(db, user.id)[0];
    await call("PATCH", `/api/expectations/${skipped?.id}`, { status: "skipped" });
    expect((await call("PATCH", path, { startMonth: "2027-01" })).status).toBe(200);
    expect(lines()).toEqual([[once.id, 1, 5]]);

    const line = listOpenExpectations(db, user.id)[0];
    await call("POST", `/api/expectations/${line?.id}/receive`, {});
    expect(await call("PATCH", path, { startMonth: "2027-02", name: "Другое" })).toMatchObject({
      status: 409,
      json: { code: "conflict" },
    });
    // The same month is no move, and nothing of the refused change was kept.
    expect((await call("PATCH", path, { startMonth: "2027-01", dayOfMonth: 6 })).json.plan).toMatchObject({
      name: "Премия",
      startMonth: 1,
      dayOfMonth: 6,
    });
    expect(lines()).toEqual([]);

    const monthly = await add("monthly");
    expect((await call("PATCH", `/api/plans/${monthly.id}`, { startMonth: "2026-12" })).status).toBe(400);
    expect((await call("PATCH", "/api/plans/unknown", { startMonth: "2026-12" })).status).toBe(404);
  });
});

it("keeps balances exact for the largest amounts the API accepts", async () => {
  const { db, user, card, call } = setUp();
  const most = 10_000_000_000_000;
  setAccountBalance(db, user.id, card.id, 0);
  const ids: string[] = [];
  for (let index = 0; index < 5; index += 1) {
    const id = crypto.randomUUID();
    ids.push(id);
    const entry = { id, kind: "income", amountMinor: most - index, accountId: card.id, categoryId: null };
    expect((await call("POST", "/api/transactions", { ...entry, description: "" })).status).toBe(201);
  }
  const [row] = (await call("GET", "/api/me")).json.accounts as AccountRow[];
  expect(row?.balanceMinor).toBe(5 * most - 10);
  expect(Number.isSafeInteger(row?.balanceMinor)).toBe(true);
  expect(getTransaction(db, user.id, ids[0] ?? "")?.amountMinor).toBe(most);
});
