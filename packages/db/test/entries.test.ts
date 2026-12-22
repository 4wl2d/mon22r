import {
  accountTotals,
  balanceOf,
  correctTransaction,
  createAccount,
  createCategory,
  createIncomeExpectation,
  createRegularPayment,
  createUser,
  deleteAccount,
  deleteLatestTransaction,
  deleteTransaction,
  getAccount,
  getIncomeExpectation,
  getTransferLegs,
  lastManualAccountId,
  latestTransaction,
  linkMessage,
  linksSince,
  listAccounts,
  listCategorizedNotes,
  listCategoryLimits,
  listFrequentEntries,
  listRecentAmounts,
  listRegularPaymentLines,
  listTransactions,
  type Mon22rDb,
  markRegularPayment,
  matchInflowAndSave,
  migrate,
  moveMessageLinks,
  openDatabase,
  pruneMessageLinks,
  readMessageLines,
  readMessageLinks,
  recordRegularPayment,
  recordTransaction,
  recordTransfer,
  resettleRegularPayment,
  saveMessageLines,
  setAccountBalance,
  setCategoryLimit,
  settleRegularPayment,
  updateRegularPayment,
} from "@mon22r/db";
import { MAX_AMOUNT_MINOR } from "@mon22r/domain";
import { afterEach, describe, expect, it } from "vitest";

const OWNER = 1;
const GUEST = 2;
const NOW = new Date("2026-11-10T12:00:00.000Z");
const NOVEMBER = { year: 2026, month: 11 };
const open: Mon22rDb[] = [];

function ledger() {
  const db = openDatabase(":memory:");
  open.push(db);
  migrate(db);
  createUser(db, { id: "user-a", telegramId: OWNER, homeCurrency: "RSD" });
  createAccount(db, "user-a", { id: "card", name: "Карта", currency: "RSD" });
  createAccount(db, "user-a", { id: "cash", name: "Наличные", currency: "RSD" });
  createAccount(db, "user-a", { id: "euro", name: "Евро", currency: "EUR" });
  createCategory(db, "user-a", { id: "food", name: "еда" });
  let tick = 0;
  function spend(input: {
    amountMinor: number;
    description?: string;
    accountId?: string;
    currency?: string;
    kind?: "expense" | "income" | "refund";
    categoryId?: string;
    createdBy?: number;
  }) {
    tick += 1;
    return recordTransaction(db, "user-a", {
      accountId: input.accountId ?? "card",
      kind: input.kind ?? "expense",
      amountMinor: input.amountMinor,
      currency: (input.currency ?? "RSD") as "RSD",
      categoryId: input.categoryId ?? null,
      occurredAt: NOW.toISOString(),
      createdAt: new Date(NOW.getTime() + tick * 1000).toISOString(),
      description: input.description ?? "",
      createdBy: input.createdBy ?? null,
    }).transaction;
  }
  return { db, spend };
}

function codeOf(run: () => unknown): string {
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

describe("correcting an entry", () => {
  it("changes amount, note, day and kind in place", () => {
    const { db, spend } = ledger();
    const coffee = spend({ amountMinor: 35_000, description: "Кофе" });
    const next = correctTransaction(db, "user-a", coffee.id, {
      amountMinor: 45_000,
      description: "Кофе с собой",
      occurredAt: "2026-11-09T12:00:00.000Z",
      kind: "refund",
    });
    expect(next).toMatchObject({ id: coffee.id, amountMinor: 45_000, kind: "refund", direction: "inflow" });
    expect(listTransactions(db, "user-a", { text: "СОБОЙ" })).toEqual([next]);
    expect(listTransactions(db, "user-a", { text: "чай" })).toEqual([]);
  });

  it("moves to another currency only with an amount and an account in it", () => {
    const { db, spend } = ledger();
    const entry = spend({ amountMinor: 35_000 });
    expect(codeOf(() => correctTransaction(db, "user-a", entry.id, { accountId: "euro" }))).toBe("currency_mismatch");
    expect(codeOf(() => correctTransaction(db, "user-a", entry.id, { currency: "EUR", amountMinor: 300 }))).toBe(
      "currency_mismatch",
    );
    expect(
      correctTransaction(db, "user-a", entry.id, { currency: "EUR", amountMinor: 300, accountId: "euro" }),
    ).toMatchObject({ currency: "EUR", amountMinor: 300, accountId: "euro" });
    expect(codeOf(() => correctTransaction(db, "user-a", entry.id, {}))).toBe("invalid_posting");
  });

  it("keeps both legs of a transfer in step", () => {
    const { db } = ledger();
    const [out, into] = recordTransfer(db, "user-a", {
      fromAccountId: "card",
      toAccountId: "cash",
      from: { minor: 500_000, currency: "RSD" },
      to: { minor: 500_000, currency: "RSD" },
      occurredAt: NOW.toISOString(),
    });
    correctTransaction(db, "user-a", into.id, { amountMinor: 700_000, occurredAt: "2026-11-01T12:00:00.000Z" });
    expect(getTransferLegs(db, "user-a", out.id)).toMatchObject([
      { id: out.id, amountMinor: 700_000, occurredAt: "2026-11-01T12:00:00.000Z" },
      { id: into.id, amountMinor: 700_000, occurredAt: "2026-11-01T12:00:00.000Z" },
    ]);
    expect(codeOf(() => correctTransaction(db, "user-a", out.id, { accountId: "cash" }))).toBe("invalid_posting");
    expect(codeOf(() => correctTransaction(db, "user-a", out.id, { kind: "expense" }))).toBe("invalid_posting");

    const [sold, bought] = recordTransfer(db, "user-a", {
      fromAccountId: "euro",
      toAccountId: "cash",
      from: { minor: 10_000, currency: "EUR" },
      to: { minor: 1_170_000, currency: "RSD" },
      occurredAt: NOW.toISOString(),
    });
    correctTransaction(db, "user-a", bought.id, { amountMinor: 1_172_000 });
    expect(getTransferLegs(db, "user-a", sold.id)).toMatchObject([
      { amountMinor: 10_000, currency: "EUR" },
      { amountMinor: 1_172_000, currency: "RSD" },
    ]);
  });

  it("carries a corrected salary into the income line it closed", () => {
    const { db, spend } = ledger();
    createIncomeExpectation(db, "user-a", {
      id: "salary",
      ...NOVEMBER,
      name: "зп",
      expectedMinor: 18_000_000,
      currency: "RSD",
      accountId: "card",
      dayOfMonth: 5,
    });
    const income = spend({ amountMinor: 18_000_000, kind: "income", description: "зп" });
    matchInflowAndSave(db, "user-a", income.id);
    correctTransaction(db, "user-a", income.id, { amountMinor: 9_000_000 });
    expect(getIncomeExpectation(db, "user-a", "salary")).toMatchObject({ status: "partial", receivedMinor: 9_000_000 });
    correctTransaction(db, "user-a", income.id, { kind: "refund" });
    expect(getIncomeExpectation(db, "user-a", "salary")).toMatchObject({
      status: "expected",
      receivedMinor: 0,
      matchedTransactionId: null,
    });
  });

  it("records an entry with a chosen id once", () => {
    const { db } = ledger();
    const input = {
      id: "from-the-app",
      accountId: "card",
      kind: "expense" as const,
      amountMinor: 100,
      currency: "RSD" as const,
      occurredAt: NOW.toISOString(),
    };
    expect(recordTransaction(db, "user-a", input).status).toBe("created");
    expect(recordTransaction(db, "user-a", input).status).toBe("duplicate");
    const move = {
      fromAccountId: "card",
      toAccountId: "cash",
      from: { minor: 100, currency: "RSD" as const },
      to: { minor: 100, currency: "RSD" as const },
      occurredAt: NOW.toISOString(),
      outflowId: "move",
    };
    expect(recordTransfer(db, "user-a", move)).toEqual(recordTransfer(db, "user-a", move));
    expect(listTransactions(db, "user-a")).toHaveLength(3);
  });
});

describe("entries of several people", () => {
  it("undoes only one's own, and old rows without an author are the owner's", () => {
    const { db, spend } = ledger();
    const old = spend({ amountMinor: 100, description: "старое" });
    const guest = spend({ amountMinor: 200, accountId: "cash", createdBy: GUEST });
    expect(latestTransaction(db, "user-a", OWNER)?.id).toBe(old.id);
    expect(latestTransaction(db, "user-a", GUEST)?.id).toBe(guest.id);
    expect(lastManualAccountId(db, "user-a", "RSD", OWNER)).toBe("card");
    expect(lastManualAccountId(db, "user-a", "RSD", GUEST)).toBe("cash");
    expect(lastManualAccountId(db, "user-a", "RSD")).toBe("cash");
    expect(deleteLatestTransaction(db, "user-a", OWNER).map((row) => row.id)).toEqual([old.id]);
    expect(deleteLatestTransaction(db, "user-a", OWNER)).toEqual([]);
    expect(listTransactions(db, "user-a").map((row) => row.id)).toEqual([guest.id]);
  });
});

describe("accounts", () => {
  it("shows a balance only once somebody stated it, and entries move it", () => {
    const { db, spend } = ledger();
    spend({ amountMinor: 1_000 });
    const card = () => listAccounts(db, "user-a").find((account) => account.id === "card");
    const balance = () => {
      const account = card();
      return account === undefined ? undefined : balanceOf(account, accountTotals(db, "user-a"));
    };
    expect(balance()).toBeNull();
    setAccountBalance(db, "user-a", "card", 50_000);
    expect(balance()).toBe(50_000);
    spend({ amountMinor: 20_000 });
    spend({ amountMinor: 5_000, kind: "income" });
    expect(balance()).toBe(35_000);
    setAccountBalance(db, "user-a", "card", -700);
    expect(balance()).toBe(-700);
    setAccountBalance(db, "user-a", "card", null);
    expect(balance()).toBeNull();
  });

  it("deletes an account only while nothing was recorded on it", () => {
    const { db, spend } = ledger();
    createRegularPayment(db, "user-a", {
      id: "rent",
      name: "аренда",
      amountMinor: 100,
      currency: "RSD",
      dayOfMonth: 1,
      accountId: "cash",
      startYear: 2026,
      startMonth: 11,
    });
    deleteAccount(db, "user-a", "cash");
    expect(getAccount(db, "user-a", "cash")).toBeNull();
    expect(listRegularPaymentLines(db, "user-a", NOVEMBER)[0]?.payment.accountId).toBeNull();
    spend({ amountMinor: 100 });
    expect(codeOf(() => deleteAccount(db, "user-a", "card"))).toBe("account_in_use");
    expect(codeOf(() => deleteAccount(db, "user-b", "card"))).toBe("account_not_found");
  });
});

describe("suggestions from history", () => {
  it("offers frequent entries and recent amounts of one person", () => {
    const { db, spend } = ledger();
    spend({ amountMinor: 30_000, description: "Кофе", categoryId: "food", createdBy: OWNER });
    spend({ amountMinor: 35_000, description: "кофе", categoryId: "food", createdBy: OWNER });
    spend({ amountMinor: 35_000, description: "кофе", createdBy: OWNER });
    spend({ amountMinor: 9_000, description: "автобус", createdBy: OWNER });
    spend({ amountMinor: 90_000, description: "такси", createdBy: GUEST });
    spend({ amountMinor: 90_000, description: "такси", createdBy: GUEST });
    expect(listFrequentEntries(db, "user-a", { authorId: OWNER, limit: 5, now: NOW })).toMatchObject([
      { description: "кофе", amountMinor: 35_000, uses: 3 },
    ]);
    expect(listFrequentEntries(db, "user-a", { limit: 5, now: NOW })).toHaveLength(2);
    expect(listRecentAmounts(db, "user-a", " КОФЕ ", 3).map((row) => row.amountMinor)).toEqual([35_000, 30_000]);
    expect(listCategorizedNotes(db, "user-a")).toEqual([{ noteKey: "кофе", categoryId: "food" }]);
  });
});

describe("category limits", () => {
  it("keeps one limit per category and currency", () => {
    const { db } = ledger();
    setCategoryLimit(db, "user-a", { categoryId: "food", currency: "RSD", amountMinor: 100 });
    setCategoryLimit(db, "user-a", { categoryId: "food", currency: "RSD", amountMinor: 200 });
    setCategoryLimit(db, "user-a", { categoryId: "food", currency: "EUR", amountMinor: 5 });
    expect(listCategoryLimits(db, "user-a").map((limit) => limit.amountMinor)).toEqual([200, 5]);
    setCategoryLimit(db, "user-a", { categoryId: "food", currency: "EUR", amountMinor: null });
    expect(listCategoryLimits(db, "user-a")).toHaveLength(1);
    expect(codeOf(() => setCategoryLimit(db, "user-a", { categoryId: "x", currency: "RSD", amountMinor: 1 }))).toBe(
      "category_not_found",
    );
  });
});

describe("regular payments", () => {
  function rent(db: Mon22rDb) {
    return createRegularPayment(db, "user-a", {
      name: "Аренда",
      amountMinor: 6_500_000,
      currency: "RSD",
      dayOfMonth: 31,
      startYear: 2026,
      startMonth: 11,
    });
  }

  it("is due each month from its first one, and records once", () => {
    const { db } = ledger();
    const payment = rent(db);
    expect(listRegularPaymentLines(db, "user-a", { year: 2026, month: 10 })).toEqual([]);
    expect(listRegularPaymentLines(db, "user-a", NOVEMBER)).toMatchObject([
      { status: "due", dayOfMonth: 30, asked: false },
    ]);
    const input = { paymentId: payment.id, month: NOVEMBER, accountId: "card", occurredAt: NOW.toISOString() };
    const first = recordRegularPayment(db, "user-a", input, NOW);
    expect(first).toMatchObject({ status: "created", transaction: { kind: "expense", description: "Аренда" } });
    expect(recordRegularPayment(db, "user-a", input, NOW)).toEqual({ ...first, status: "duplicate" });
    expect(listTransactions(db, "user-a")).toHaveLength(1);

    // Removing the entry makes the month due again, without another reminder.
    deleteTransaction(db, "user-a", first.transaction.id);
    expect(listRegularPaymentLines(db, "user-a", NOVEMBER)).toMatchObject([{ status: "due", asked: true }]);
  });

  it("can be skipped for a month, switched off, and settled by an entry written by hand", () => {
    const { db, spend } = ledger();
    const payment = rent(db);
    markRegularPayment(db, "user-a", payment.id, NOVEMBER, "skipped", NOW);
    expect(listRegularPaymentLines(db, "user-a", NOVEMBER)[0]?.status).toBe("skipped");
    markRegularPayment(db, "user-a", payment.id, NOVEMBER, "asked", NOW);

    expect(settleRegularPayment(db, "user-a", spend({ amountMinor: 1, description: "кофе" }), NOVEMBER)).toBeNull();
    const byHand = spend({ amountMinor: 6_600_000, description: "аренда" });
    expect(settleRegularPayment(db, "user-a", byHand, NOVEMBER)).toMatchObject({
      payment: { id: payment.id },
      month: NOVEMBER,
    });
    expect(listRegularPaymentLines(db, "user-a", NOVEMBER)[0]).toMatchObject({
      status: "recorded",
      transactionId: byHand.id,
    });

    updateRegularPayment(db, "user-a", payment.id, { active: false });
    expect(listRegularPaymentLines(db, "user-a", NOVEMBER)).toHaveLength(1);
    expect(listRegularPaymentLines(db, "user-a", { year: 2026, month: 12 })).toEqual([]);
    expect(codeOf(() => updateRegularPayment(db, "user-a", payment.id, { accountId: "euro" }))).toBe(
      "currency_mismatch",
    );
  });
});

describe("a corrected entry and its regular payment", () => {
  const paid = () => {
    const world = ledger();
    const start = { startYear: 2026, startMonth: 11, dayOfMonth: 1, currency: "RSD" } as const;
    const rent = createRegularPayment(world.db, "user-a", { name: "аренда", amountMinor: 6_500_000, ...start });
    const phone = createRegularPayment(world.db, "user-a", { name: "связь", amountMinor: 100_000, ...start });
    const entry = world.spend({ amountMinor: 6_400_000, description: "Аренда" });
    settleRegularPayment(world.db, "user-a", entry, NOVEMBER);
    let last = { transaction: entry, month: NOVEMBER };
    const correct = (patch: Parameters<typeof correctTransaction>[3], month = last.month) => {
      const before = last;
      last = { transaction: correctTransaction(world.db, "user-a", entry.id, patch), month };
      return resettleRegularPayment(world.db, "user-a", before, last);
    };
    const status = (id: string, month = NOVEMBER) =>
      listRegularPaymentLines(world.db, "user-a", month).find(({ payment }) => payment.id === id)?.status;
    return { ...world, rent, phone, entry, correct, status };
  };

  it("stays paid while the entry still reads as the payment", () => {
    const { correct, status, rent } = paid();
    expect(correct({ amountMinor: 6_600_000 })).toBeNull();
    expect(correct({ description: "аренда за ноябрь" })).toBeNull();
    expect(status(rent.id)).toBe("recorded");
  });

  it("is due again once the entry is something else, and the other payment is settled", () => {
    const { correct, status, rent, phone } = paid();
    expect(correct({ description: "связь" })?.payment.id).toBe(phone.id);
    expect([status(rent.id), status(phone.id)]).toEqual(["due", "recorded"]);
    correct({ kind: "income" });
    expect([status(rent.id), status(phone.id)]).toEqual(["due", "due"]);
  });

  it("keeps its month when it was paid in the next one", () => {
    const { db, rent, status } = paid();
    const december = { year: 2026, month: 12 };
    const occurredAt = "2026-12-01T10:00:00.000Z";
    const payment = createRegularPayment(db, "user-a", {
      ...{ name: "дом", amountMinor: 500_000, startYear: 2026, startMonth: 11, dayOfMonth: 30, currency: "RSD" },
    });
    const entry = recordRegularPayment(
      db,
      "user-a",
      { paymentId: payment.id, month: NOVEMBER, accountId: "card", occurredAt },
      new Date(occurredAt),
    ).transaction;
    const correct = (patch: Parameters<typeof correctTransaction>[3]) => {
      const transaction = correctTransaction(db, "user-a", entry.id, patch);
      resettleRegularPayment(db, "user-a", { transaction: entry, month: december }, { transaction, month: december });
    };
    correct({ amountMinor: 510_000 });
    correct({ description: "дом, ноябрь" });
    expect([status(payment.id), status(payment.id, december)]).toEqual(["recorded", "due"]);
    expect(status(rent.id)).toBe("recorded");
  });

  it("moves with the entry to another month", () => {
    const { correct, status, rent } = paid();
    const december = { year: 2026, month: 12 };
    expect(correct({ occurredAt: "2026-12-02T10:00:00.000Z" }, december)).toMatchObject({
      payment: { id: rent.id },
      month: december,
    });
    expect([status(rent.id), status(rent.id, december)]).toEqual(["due", "recorded"]);
  });
});

describe("large amounts", () => {
  it("are refused on the way in and still read when they are there", () => {
    const { db, spend } = ledger();
    const huge = MAX_AMOUNT_MINOR + 1;
    expect(codeOf(() => spend({ amountMinor: huge }))).toBe("invalid_amount");
    const entry = spend({ amountMinor: MAX_AMOUNT_MINOR });
    expect(codeOf(() => correctTransaction(db, "user-a", entry.id, { amountMinor: huge }))).toBe("invalid_amount");
    db.sqlite.prepare("UPDATE transactions SET amount_minor = ?").run(huge);
    expect(listTransactions(db, "user-a")[0]?.amountMinor).toBe(huge);
    expect(correctTransaction(db, "user-a", entry.id, { description: "дом" }).amountMinor).toBe(huge);
  });
});

describe("entries of one moment", () => {
  it("come back in the order they were written, newest first", () => {
    const { db } = ledger();
    const at = NOW.toISOString();
    const notes = ["один", "два", "три", "четыре", "пять"];
    for (const description of notes) {
      const entry = { accountId: "card", kind: "expense", amountMinor: 1, currency: "RSD", description } as const;
      recordTransaction(db, "user-a", { ...entry, occurredAt: at, createdAt: at });
    }
    expect(listTransactions(db, "user-a").map(({ description }) => description)).toEqual([...notes].reverse());
  });
});

describe("message links", () => {
  it("finds the entries behind a message and knows when they are deleted", () => {
    const { db, spend } = ledger();
    const first = spend({ amountMinor: 1 });
    const second = spend({ amountMinor: 2 });
    const message = { chatId: 5, messageId: 6 };
    linkMessage(db, message, "reply", [first.id, second.id], NOW);
    expect(readMessageLinks(db, message).map((link) => link.transactionId)).toEqual([first.id, second.id]);
    linkMessage(db, message, "reply", [first.id, second.id], NOW);
    deleteTransaction(db, "user-a", first.id);
    expect(readMessageLinks(db, message)).toEqual([
      { role: "reply", text: "", transactionId: null },
      { role: "reply", text: "", transactionId: second.id },
    ]);
    expect(readMessageLines(db, message)).toEqual([]);
    expect(readMessageLinks(db, { chatId: 5, messageId: 7 })).toEqual([]);
    expect(pruneMessageLinks(db, new Date(NOW.getTime() + 1))).toBe(2);
  });

  it("keeps every line of a message, the ones that are no entry included", () => {
    const { db, spend } = ledger();
    const first = spend({ amountMinor: 1 });
    const message = { chatId: 5, messageId: 6 };
    const lines = [
      { text: "кофе 1", transactionId: first.id },
      { text: "лимит еда 30000", transactionId: null },
    ];
    saveMessageLines(db, message, lines, NOW);
    expect(readMessageLines(db, message)).toEqual(lines);
    deleteTransaction(db, "user-a", first.id);
    expect(readMessageLines(db, message)).toEqual(lines.map((line) => ({ ...line, transactionId: null })));
  });

  it("gives what was about one entry to the one written in its place", () => {
    const { db, spend } = ledger();
    const [old, anew, other] = [spend({ amountMinor: 1 }), spend({ amountMinor: 2 }), spend({ amountMinor: 3 })];
    const [first, second] = [
      { chatId: 1, messageId: 10 },
      { chatId: 1, messageId: 11 },
    ];
    linkMessage(db, first, "reply", [old.id, other.id], NOW);
    linkMessage(db, second, "about", [{ text: "account:cash", transactionId: old.id }], NOW);
    moveMessageLinks(db, old.id, anew.id);
    expect(readMessageLinks(db, first).map(({ transactionId }) => transactionId)).toEqual([anew.id, other.id]);
    expect(readMessageLinks(db, second)).toEqual([{ role: "about", text: "account:cash", transactionId: anew.id }]);
  });

  it("knows since when messages have links, also after an older release ran for a while", () => {
    const { db, spend } = ledger();
    spend({ amountMinor: 1, createdBy: OWNER });
    const since = linksSince(db);
    expect(since.getTime()).toBeGreaterThan(0);
    const later = new Date(since.getTime() + 60_000).toISOString();
    recordTransaction(db, "user-a", {
      accountId: "card",
      kind: "expense",
      amountMinor: 1,
      currency: "RSD",
      occurredAt: later,
      createdAt: later,
    });
    expect(linksSince(db).toISOString()).toBe(later);
  });
});
