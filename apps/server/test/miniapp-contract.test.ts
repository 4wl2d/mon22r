import { getUserByTelegramId, type Mon22rDb, replaceFxRate } from "@mon22r/db";
import { afterEach, describe, expect, it } from "vitest";

import {
  ApiError,
  categorizeTransactions,
  createAccount,
  createCategory,
  createInvite,
  createPlan,
  createRegular,
  createTransaction,
  createTransfer,
  deleteAccount,
  deleteCategory,
  deleteRegular,
  deleteTransaction,
  errorText,
  getInvites,
  getLimits,
  getMe,
  getMonth,
  getPlans,
  getSuggestions,
  getTransactions,
  leaveLedger,
  receiveExpectation,
  removePerson,
  renameCategory,
  revokeInvite,
  searchTransactions,
  sendExport,
  setInitData,
  setLimit,
  settleRegular,
  setup,
  updateAccount,
  updateExpectationStatus,
  updatePerson,
  updatePlan,
  updateRegular,
  updateSettings,
  updateTransaction,
} from "../../miniapp/src/api.js";
import type { AppHooks } from "../src/api/context.js";
import { applyPhrase } from "../src/capture.js";
import { createApp } from "../src/http.js";
import { joinLedger } from "./api-client.js";
import { authHeader, memoryDatabase, TEST_TOKEN } from "./helpers.js";

const OWNER = 42;
const GUEST = 77;
const now = new Date("2026-11-12T10:00:00.000Z");
let restoreFetch: (() => void) | null = null;

/** Points the Mini App's own client at an in-process server, the way the browser reaches the real one. */
function connect(db: Mon22rDb, telegramId: number = OWNER, hooks?: AppHooks): { calls: string[] } {
  const app = createApp({
    ...hooks,
    db,
    botToken: TEST_TOKEN,
    allowed: new Set([OWNER]),
    miniAppDist: "/no/such/dist",
    now: () => now,
  });
  const calls: string[] = [];
  swapFetch(async (input, init) => {
    const url = new URL(String(input), "http://127.0.0.1");
    calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
    return app.request(`${url.pathname}${url.search}`, {
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : undefined,
    });
  });
  setInitData(authHeader(telegramId).slice("tma ".length));
  return { calls };
}

function swapFetch(next: typeof fetch): void {
  const previous = globalThis.fetch;
  globalThis.fetch = next;
  restoreFetch ??= () => {
    globalThis.fetch = previous;
  };
}

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
});

describe("the Mini App client against the real server", () => {
  it("sets the ledger up and manages accounts, the default account, and categories", async () => {
    const db = memoryDatabase();
    connect(db);
    const before = await getMe();
    expect(before).toMatchObject({
      ready: false,
      user: null,
      onboardingStep: "currency",
      accounts: [],
      defaultAccountId: null,
    });

    const user = await setup({ homeCurrency: "EUR", timeZone: "Europe/Belgrade", starterAccounts: false });
    expect(user).toMatchObject({ homeCurrency: "EUR", timeZone: "Europe/Belgrade" });
    const card = await createAccount({ name: "Карта", currency: "RSD" });
    const euro = await createAccount({ name: "Евро", currency: "EUR" });
    expect((await updateSettings({ defaultAccountId: card.id })).defaultAccountId).toBe(card.id);
    expect((await updateAccount(euro.id, { name: "Счёт EUR" })).account.name).toBe("Счёт EUR");
    // Archiving the default account reports that the default is gone.
    expect(await updateAccount(card.id, { archived: true })).toMatchObject({
      account: { archived: true },
      defaultAccountId: null,
    });
    expect((await updateSettings({ timeZone: "Europe/London" })).user.timeZone).toBe("Europe/London");

    const food = await createCategory("Еда");
    expect((await renameCategory(food.id, "Продукты")).name).toBe("Продукты");
    const me = await getMe();
    expect(me.ready).toBe(true);
    expect(me.categories.map((category) => category.name)).toEqual(["Продукты"]);
    expect(me.accounts.map((account) => `${account.name} ${account.currency} ${account.archived}`)).toEqual([
      "Карта RSD true",
      "Счёт EUR EUR false",
    ]);
    await deleteCategory(food.id);
    expect((await getMe()).categories).toEqual([]);
  });

  it("reads a month and its feed, then categorizes, moves, and deletes", async () => {
    const db = memoryDatabase();
    connect(db);
    await setup({ homeCurrency: "EUR", timeZone: "Europe/Belgrade", starterAccounts: false });
    const card = await createAccount({ name: "Карта", currency: "RSD" });
    const cash = await createAccount({ name: "Наличные", currency: "RSD" });
    await createAccount({ name: "Евро", currency: "EUR" });
    const food = await createCategory("Еда");
    const user = getUserByTelegramId(db, OWNER);
    if (user === null) throw new Error("user missing");
    for (const line of ["maxi 1200 rsd", "lidl 800 rsd", "+оплата 2500", "перевод 100 eur на карта 11720"]) {
      expect(applyPhrase(db, user, line, now).type).not.toBe("unparsed");
    }
    replaceFxRate(db, {
      baseCurrency: "EUR",
      quoteCurrency: "RSD",
      numerator: 11_720,
      denominator: 100,
      asOf: "2026-11-12",
      source: "er-api",
    });

    const feed = await getTransactions("2026-11");
    expect(feed.map((row) => row.kind).sort()).toEqual(["expense", "expense", "income", "transfer", "transfer"]);
    const expenses = feed.filter((row) => row.kind === "expense");
    expect(
      await categorizeTransactions(
        expenses.map((row) => row.id),
        food.id,
      ),
    ).toBe(2);
    const first = expenses[0];
    if (first === undefined) throw new Error("expense missing");
    expect((await updateTransaction(first.id, { accountId: cash.id })).accountId).toBe(cash.id);
    expect(first.accountId).toBe(card.id);

    const month = await getMonth("2026-11");
    expect(month.totalsByCurrency).toEqual([
      { currency: "EUR", incomeMinor: 250_000, expenseMinor: 0 },
      { currency: "RSD", incomeMinor: 0, expenseMinor: 200_000 },
    ]);
    expect(month.categorySpend).toEqual([{ categoryId: food.id, currency: "RSD", spentMinor: 200_000 }]);
    // 2 500,00 EUR in, 2 000,00 RSD out at 117.20: the transfer is in neither side.
    expect(month.estimateInHomeCurrency).toMatchObject({
      currency: "EUR",
      minor: 250_000 - 1706,
      usedConversion: true,
    });
    // The headline of the month screen: spending and income apart, each in the home currency.
    expect(month.expenseInHomeCurrency).toMatchObject({ currency: "EUR", minor: 1706, usedConversion: true });
    expect(month.incomeInHomeCurrency).toMatchObject({ currency: "EUR", minor: 250_000, usedConversion: true });

    const transfer = feed.find((row) => row.kind === "transfer");
    if (transfer === undefined) throw new Error("transfer missing");
    expect(await deleteTransaction(transfer.id)).toHaveLength(2);
    expect(await deleteTransaction(transfer.id)).toEqual([]);
    expect(await getTransactions("2026-11")).toHaveLength(3);
  });

  it("shows expected income and lets a plan be changed and stopped", async () => {
    const db = memoryDatabase();
    connect(db);
    await setup({ homeCurrency: "RSD", timeZone: "Europe/Belgrade", starterAccounts: true });
    const user = getUserByTelegramId(db, OWNER);
    if (user === null) throw new Error("user missing");
    expect(applyPhrase(db, user, "план зп 180000 5", now).type).toBe("plan");

    const december = await getMonth("2026-12");
    expect(december.plans).toMatchObject([
      { name: "зп", amountMinor: 18_000_000, recurrence: "monthly", active: true },
    ]);
    expect(december.expectations).toMatchObject([{ name: "зп", status: "expected", dayOfMonth: 5 }]);
    const plan = december.plans[0];
    const line = december.expectations[0];
    if (plan === undefined || line === undefined) throw new Error("plan missing");

    expect((await updatePlan(plan.id, { amountMinor: 20_000_000, currency: "RSD" })).amountMinor).toBe(20_000_000);
    expect((await getMonth("2026-12")).expectations[0]?.expectedMinor).toBe(20_000_000);
    expect(await updateExpectationStatus(line.id, "received")).toMatchObject({
      status: "received",
      receivedMinor: 20_000_000,
    });
    expect((await updatePlan(plan.id, { active: false })).active).toBe(false);
    expect((await getMonth("2027-01")).expectations).toEqual([]);
    // December already has money against it, so it stays.
    expect((await getMonth("2026-12")).expectations).toHaveLength(1);
  });

  it("records, corrects, finds and suggests entries, and moves money between accounts", async () => {
    const db = memoryDatabase();
    connect(db);
    await setup({ homeCurrency: "RSD", timeZone: "Europe/Belgrade", starterAccounts: false });
    const wallet = { id: crypto.randomUUID(), name: "Карта", currency: "RSD", balanceMinor: 1_000_000 };
    const card = await createAccount(wallet);
    // Asked again after a lost answer, the server gives back what it has written.
    expect(await createAccount(wallet)).toEqual(card);
    const euro = await createAccount({ name: "Евро", currency: "EUR", balanceMinor: null });
    expect([card.balanceMinor, card.entries, euro.balanceMinor]).toEqual([1_000_000, 0, null]);
    const foodId = crypto.randomUUID();
    const food = await createCategory("Еда", foodId);
    expect(food.id).toBe(foodId);
    expect(await createCategory("Еда", foodId)).toEqual(food);

    const draft = {
      id: crypto.randomUUID(),
      kind: "expense",
      amountMinor: 35_000,
      accountId: card.id,
      categoryId: food.id,
      description: "кофе",
      day: "2026-11-10",
    } as const;
    const entry = await createTransaction(draft);
    expect(entry).toMatchObject({ id: draft.id, currency: "RSD", createdBy: OWNER });
    // Pressing the button again after a lost answer finds the entry the first press wrote.
    expect(await createTransaction(draft)).toEqual(entry);
    const change = { amountMinor: 40_000, description: "кофе и булка", day: "2026-11-11" };
    expect(await updateTransaction(entry.id, change)).toMatchObject({
      amountMinor: 40_000,
      description: "кофе и булка",
      occurredAt: "2026-11-11T10:00:00.000Z",
    });
    expect(await updateTransaction(entry.id, { accountId: euro.id, amountMinor: 350 })).toMatchObject({
      currency: "EUR",
    });
    const [out, into] = await createTransfer({
      id: crypto.randomUUID(),
      fromAccountId: euro.id,
      toAccountId: card.id,
      amountMinor: 10_000,
      arrivalMinor: 1_172_000,
    });
    expect([out.direction, into.direction]).toEqual(["outflow", "inflow"]);

    expect(await searchTransactions("БУЛКА")).toMatchObject({ transactions: [{ id: entry.id }], more: false });
    expect(await getSuggestions()).toEqual([
      {
        description: "кофе и булка",
        kind: "expense",
        amountMinor: 350,
        currency: "EUR",
        categoryId: food.id,
        accountId: euro.id,
        uses: 1,
      },
    ]);
    const stated = await updateAccount(card.id, { balanceMinor: 2_172_000 });
    expect(stated.account).toMatchObject({ balanceMinor: 2_172_000, entries: 1 });
    const spare = await createAccount({ name: "Лишний", currency: "RSD" });
    await deleteAccount(spare.id);
    const refused = await deleteAccount(card.id).catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 409, code: "account_in_use" });
    expect((await getMe()).accounts.map((account) => [account.name, account.balanceMinor, account.entries])).toEqual([
      ["Карта", 2_172_000, 1],
      ["Евро", null, 2],
    ]);
  });

  it("agrees on limits, regular payments and expected income, and shows them in the month", async () => {
    const db = memoryDatabase();
    connect(db);
    await setup({ homeCurrency: "RSD", timeZone: "Europe/Belgrade", starterAccounts: false });
    const card = await createAccount({ name: "Карта", currency: "RSD" });
    const home = await createCategory("Дом");
    expect(await setLimit({ categoryId: home.id, currency: "RSD", amountMinor: 6_000_000 })).toHaveLength(1);
    expect(await getLimits()).toMatchObject([{ categoryId: home.id, amountMinor: 6_000_000 }]);
    const terms = { currency: "RSD", dayOfMonth: 15, accountId: null } as const;
    const rent = await createRegular({
      ...terms,
      id: crypto.randomUUID(),
      name: "Аренда",
      amountMinor: 5_000_000,
      categoryId: home.id,
    });
    expect(rent).toMatchObject({ startYear: 2026, startMonth: 11, active: true, createdBy: OWNER });
    expect((await updateRegular(rent.id, { amountMinor: 5_500_000 })).amountMinor).toBe(5_500_000);
    const pay = await createPlan({
      ...terms,
      name: "зп",
      amountMinor: 18_000_000,
      recurrence: "monthly",
      remind: true,
    });
    expect((await updatePlan(pay.id, { dayOfMonth: 20, name: "зарплата" })).name).toBe("зарплата");
    expect(await getPlans()).toMatchObject({ plans: [{ id: pay.id, remind: true }], regular: [{ id: rent.id }] });

    const bonus = {
      ...terms,
      name: "премия",
      amountMinor: 1_000_000,
      recurrence: "once",
      startMonth: "2027-02",
    } as const;
    const once = await createPlan(bonus);
    expect(once).toMatchObject({ startYear: 2027, startMonth: 2 });
    expect(await updatePlan(once.id, { startMonth: "2027-03" })).toMatchObject({ startYear: 2027, startMonth: 3 });

    expect(await settleRegular(rent.id, "2026-11", { action: "skip" })).toEqual({ transaction: null, created: false });
    expect((await getMonth("2026-11")).regular).toMatchObject([{ paymentId: rent.id, status: "skipped", paid: null }]);
    await settleRegular(rent.id, "2026-11", { action: "reopen" });
    const pays = { action: "pay", day: "2026-11-11", amountMinor: 5_600_000 } as const;
    const { transaction: paid, created } = await settleRegular(rent.id, "2026-11", pays);
    expect(created).toBe(true);
    expect(paid).toMatchObject({ accountId: card.id, amountMinor: 5_600_000, description: "Аренда" });
    expect(await settleRegular(rent.id, "2026-11", pays)).toEqual({ transaction: paid, created: false });
    const month = await getMonth("2026-11");
    expect(month).toMatchObject({
      previous: null,
      daily: [{ day: 11, currency: "RSD", expenseMinor: 5_600_000 }],
      limits: [{ categoryId: home.id, amountMinor: 6_000_000, spentMinor: 5_600_000 }],
      regular: [
        {
          paymentId: rent.id,
          status: "recorded",
          transactionId: paid?.id,
          dayOfMonth: 15,
          amountMinor: 5_500_000,
          paid: { minor: 5_600_000, currency: "RSD" },
        },
      ],
      expectations: [{ name: "зарплата", dayOfMonth: 20 }],
      byPerson: [],
      entries: 1,
    });
    expect((await getMonth("2026-12")).previous).toMatchObject({
      totalsByCurrency: [{ currency: "RSD", incomeMinor: 0, expenseMinor: 5_600_000 }],
      throughDay: null,
      expenseInHomeCurrency: { minor: 5_600_000, currency: "RSD", usedConversion: false },
    });

    const salary = (await getMonth("2026-11")).expectations[0];
    if (salary === undefined) throw new Error("expected income missing");
    const received = await receiveExpectation(salary.id, { day: "2026-11-10", amountMinor: 17_000_000 });
    expect(received).toMatchObject({
      created: true,
      transaction: { kind: "income", accountId: card.id, amountMinor: 17_000_000, description: "зарплата" },
    });
    expect((await getMonth("2026-11")).expectations).toMatchObject([
      { status: "received", receivedMinor: 17_000_000, matchedTransactionId: received.transaction?.id },
    ]);
    // A second tap, here or on another phone, writes nothing more.
    expect(await receiveExpectation(salary.id, {})).toEqual({ ...received, created: false });
    await deleteTransaction(received.transaction?.id ?? "");
    expect((await getMonth("2026-11")).expectations).toMatchObject([{ status: "expected", receivedMinor: 0 }]);
    // An income that is in the ledger already, for example from the chat, closes the line by itself.
    const typed = { kind: "income", amountMinor: 18_000_000, accountId: card.id, categoryId: null } as const;
    const { id } = await createTransaction({ ...typed, id: crypto.randomUUID(), description: "зп за ноябрь" });
    expect(await receiveExpectation(salary.id, {})).toMatchObject({ created: false, transaction: { id } });
    await deleteTransaction(id);

    await deleteRegular(rent.id);
    expect(await setLimit({ categoryId: home.id, currency: "RSD", amountMinor: null })).toEqual([]);
    expect(await getTransactions("2026-11")).toHaveLength(1);
  });

  it("shares the ledger: invites, tells the two people apart, and lets either end it", async () => {
    const db = memoryDatabase();
    const files: string[] = [];
    const hooks: AppHooks = {
      botUsername: () => "mon22r_test_bot",
      buildExport: (_actor, month) => ({ name: month === null ? "all.csv" : "month.csv", content: "", caption: "" }),
      sendFile: async (telegramId, file) => void files.push(`${telegramId} ${file.name}`),
    };
    connect(db, OWNER, hooks);
    await setup({ homeCurrency: "RSD", timeZone: "Europe/Belgrade", starterAccounts: true });
    const user = getUserByTelegramId(db, OWNER);
    if (user === null) throw new Error("user missing");
    const invite = await createInvite();
    expect(invite.link).toMatch(/^https:\/\/t\.me\/mon22r_test_bot\?start=join_/);
    expect(await getInvites()).toEqual([{ id: invite.id, createdAt: now.toISOString(), expiresAt: invite.expiresAt }]);
    expect(await revokeInvite(invite.id)).toBe(true);
    expect(await getInvites()).toEqual([]);

    joinLedger(db, user, GUEST);
    connect(db, GUEST, hooks);
    const guest = await getMe();
    expect(guest).toMatchObject({ ready: true, role: "member", canInvite: false, person: { telegramId: GUEST } });
    const [account] = guest.accounts;
    if (account === undefined) throw new Error("account missing");
    const settled = await updatePerson({ defaultAccountId: account.id, reminderMinute: 1260, notifyShared: true });
    expect(settled).toEqual({
      person: {
        telegramId: GUEST,
        name: "Боря",
        notifyShared: true,
        reminderMinute: 1260,
        weeklyDigest: false,
        defaultAccountId: account.id,
      },
      defaultAccountId: account.id,
    });
    const entry = { kind: "expense", amountMinor: 100, accountId: account.id, categoryId: null } as const;
    await createTransaction({ ...entry, id: crypto.randomUUID(), description: "чай" });
    // A refusal by role is a sentence of its own, not an expired session.
    const refused = await updateSettings({ timeZone: "Europe/London" }).catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 403, code: "not_allowed" });
    expect(errorText(refused, "x")).toBe("Это может сделать только владелец бюджета.");
    await sendExport("2026-11");

    connect(db, OWNER, hooks);
    await sendExport();
    expect(files).toEqual([`${GUEST} month.csv`, `${OWNER} all.csv`]);
    await createTransaction({ ...entry, id: crypto.randomUUID(), amountMinor: 200, description: "хлеб" });
    expect((await getMonth("2026-11")).byPerson).toHaveLength(2);
    expect(await removePerson(GUEST)).toBe(true);
    expect((await getMe()).people).toMatchObject([
      { telegramId: OWNER, role: "owner", active: true },
      { telegramId: GUEST, name: "Боря", active: false, joinedAt: null },
    ]);

    joinLedger(db, user, GUEST);
    connect(db, GUEST, hooks);
    await leaveLedger();
    // Leaving again is not a failure: the first answer may have been lost.
    await leaveLedger();
    await expect(getMe()).rejects.toMatchObject({ status: 403, code: "no_access" });
  });

  it("turns failures into sentences the screens can show", async () => {
    const db = memoryDatabase();
    connect(db, 7);
    const denied = await getMe().catch((error: unknown) => error);
    expect(denied).toBeInstanceOf(ApiError);
    expect(errorText(denied, "x")).toMatch(/приглашение/);
    setInitData("");
    const unsigned = await getMe().catch((error: unknown) => error);
    expect(errorText(unsigned, "x")).toBe("Сессия истекла. Закройте приложение и откройте его из чата снова.");

    connect(db);
    await setup({ homeCurrency: "RSD", timeZone: "Europe/Belgrade", starterAccounts: false });
    await createCategory("Еда");
    const conflict = await createCategory("Еда").catch((error: unknown) => error);
    expect(errorText(conflict, "x")).toBe("Такое название уже есть.");
    const unknown = await createAccount({ name: "Счёт", currency: "ZZZ" }).catch((error: unknown) => error);
    expect(errorText(unknown, "x")).toBe("Валюта не распознана.");
    expect(errorText(new Error("stack trace"), "Не удалось.")).toBe("Не удалось.");
  });

  it("retries a failed read once, never a write, and rejects answers that do not fit the contract", async () => {
    let attempts = 0;
    swapFetch(async () => {
      attempts += 1;
      throw new TypeError("network down");
    });
    const offline = await getMonth("2026-11").catch((error: unknown) => error);
    expect(attempts).toBe(2);
    expect(errorText(offline, "x")).toBe("Нет соединения.");

    attempts = 0;
    const write = await createCategory("Еда").catch((error: unknown) => error);
    // The first attempt may have reached the server; sending it again could create a duplicate.
    expect(attempts).toBe(1);
    expect(errorText(write, "x")).toBe("Нет соединения.");

    swapFetch(async () => Response.json({ ready: "yes", accounts: [], categories: [] }));
    await expect(getMe()).rejects.toThrow("Не удалось прочитать ответ.");
    swapFetch(async () => Response.json({ transactions: [{ id: "t1", amountMinor: "12" }] }));
    await expect(getTransactions("2026-11")).rejects.toThrow("Не удалось прочитать ответ.");
    swapFetch(async () => new Response("<html>502 Bad Gateway</html>", { status: 502 }));
    expect(errorText(await getMe().catch((error: unknown) => error), "x")).toBe("Не удалось выполнить запрос.");
  });
});

describe("releases that overlap", () => {
  const account = { id: "a1", userId: "u1", name: "Карта", currency: "RSD", archived: false, createdAt: "" };
  const user = { id: "u1", telegramId: OWNER, homeCurrency: "RSD", timeZone: "Europe/Belgrade", createdAt: "" };
  /** What the release before shared ledgers answered. */
  const previousMe = {
    ready: true,
    telegramId: OWNER,
    user,
    onboardingStep: null,
    accounts: [account],
    categories: [],
    defaultAccountId: "a1",
    version: "previous",
  };
  const previousMonth = {
    month: { year: 2026, month: 11 },
    homeCurrency: "RSD",
    timeZone: "Europe/Belgrade",
    totalsByCurrency: [{ currency: "RSD", incomeMinor: 0, expenseMinor: 100 }],
    categorySpend: [{ categoryId: null, currency: "RSD", spentMinor: 100 }],
    expectations: [],
    plans: [],
    estimateInHomeCurrency: null,
    expenseInHomeCurrency: null,
    incomeInHomeCurrency: null,
  };

  function answerWith(body: unknown): void {
    swapFetch(async () => Response.json(body));
  }

  it("opens against the previous server: the person is the owner, and there are no balances", async () => {
    answerWith(previousMe);
    expect(await getMe()).toMatchObject({
      ready: true,
      version: "previous",
      role: "owner",
      person: { telegramId: OWNER, name: "", notifyShared: false, reminderMinute: null, weeklyDigest: false },
      people: [],
      canInvite: false,
      accounts: [{ id: "a1", openingMinor: null, balanceMinor: null, entries: 0 }],
    });
    answerWith({ ...previousMe, ready: false, user: null, onboardingStep: "currency", accounts: [] });
    expect(await getMe()).toMatchObject({ ready: false, role: "owner", person: { telegramId: OWNER } });
    answerWith(previousMonth);
    expect(await getMonth("2026-11")).toMatchObject({
      previous: null,
      daily: [],
      limits: [],
      regular: [],
      byPerson: [],
      entries: 1,
    });
  });

  it("does not take a new field of the wrong shape for a missing one", async () => {
    const person = { telegramId: OWNER, name: "", notifyShared: false, reminderMinute: null, weeklyDigest: false };
    const wrongMe: Record<string, unknown>[] = [
      { role: "admin" },
      { role: null },
      { person: null },
      { person: { ...person, telegramId: "42" } },
      { person: { ...person, reminderMinute: "21:00" } },
      { people: {} },
      { people: [{ telegramId: OWNER, name: "Аня", role: "owner" }] },
      { canInvite: "yes" },
      { accounts: [{ ...account, balanceMinor: 10.5, entries: 1 }] },
      { accounts: [{ ...account, balanceMinor: 10, entries: -1 }] },
    ];
    for (const wrong of wrongMe) {
      answerWith({ ...previousMe, ...wrong });
      await expect(getMe(), JSON.stringify(wrong)).rejects.toThrow("Не удалось прочитать ответ.");
    }
    const regular = { paymentId: "p1", name: "Аренда", amountMinor: 1, currency: "RSD", dayOfMonth: 5, active: true };
    const wrongMonth: Record<string, unknown>[] = [
      { previous: { throughDay: 12 } },
      { previous: { totalsByCurrency: [], throughDay: 32 } },
      { previous: { totalsByCurrency: [] } },
      { daily: [{ day: 0, currency: "RSD", expenseMinor: 1 }] },
      { daily: [{ day: 1, currency: "RSD", expenseMinor: 1.5 }] },
      { limits: [{ id: "l1", categoryId: "c1", currency: "RSD", amountMinor: 0, spentMinor: 0 }] },
      { limits: [{ id: "l1", categoryId: "c1", currency: "RSD", amountMinor: 1 }] },
      { regular: [{ ...regular, accountId: null, categoryId: null, transactionId: null, status: "asked" }] },
      { regular: [{ ...regular, status: "due", transactionId: null }] },
      {
        regular: [
          {
            ...regular,
            accountId: null,
            categoryId: null,
            transactionId: "t1",
            status: "recorded",
            paid: { minor: 0 },
          },
        ],
      },
      { byPerson: [{ telegramId: null, currency: "RSD", expenseMinor: 1 }] },
      { entries: "1" },
    ];
    for (const wrong of wrongMonth) {
      answerWith({ ...previousMonth, ...wrong });
      await expect(getMonth("2026-11"), JSON.stringify(wrong)).rejects.toThrow("Не удалось прочитать ответ.");
    }
  });

  it("still gives a cached older page every field it reads, with the same meaning", async () => {
    const db = memoryDatabase();
    const seen: Record<string, unknown>[] = [];
    connect(db);
    const reach = globalThis.fetch;
    swapFetch(async (input, init) => {
      const response = await reach(input, init);
      seen.push((await response.clone().json()) as Record<string, unknown>);
      return response;
    });
    await setup({ homeCurrency: "RSD", timeZone: "Europe/Belgrade", starterAccounts: false });
    // An older page creates and changes accounts without knowing about balances.
    const card = await createAccount({ name: "Карта", currency: "RSD" });
    await updateSettings({ defaultAccountId: card.id });
    await getMe();
    await getMonth("2026-11");
    const [, created, settings, me, month] = seen;
    expect(Object.keys(created?.account ?? {})).toEqual(expect.arrayContaining(Object.keys(account)));
    expect(settings).toMatchObject({ user: { homeCurrency: "RSD" }, defaultAccountId: card.id });
    expect(Object.keys(me ?? {})).toEqual(expect.arrayContaining(Object.keys(previousMe)));
    expect(Object.keys(month ?? {})).toEqual(expect.arrayContaining(Object.keys(previousMonth)));
  });
});
