import {
  createAccount,
  createCategory,
  createUser,
  getTransaction,
  type Mon22rDb,
  migrate,
  openDatabase,
  recordTransaction,
  recordTransfer,
  setCategoryLimit,
  upsertFxRate,
} from "@mon22r/db";
import type { TransactionKind } from "@mon22r/domain";
import { afterEach, describe, expect, it } from "vitest";

import { buildMonthView } from "../src/month-view.js";

const open: Mon22rDb[] = [];

function database(): Mon22rDb {
  const db = openDatabase(":memory:");
  migrate(db);
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open) db.close();
  open.length = 0;
});

describe("month estimate", () => {
  it("returns null when a rate is missing and leaves the transaction amount alone", () => {
    const db = database();
    const user = createUser(db, { id: "user-a", homeCurrency: "RSD", timeZone: "Europe/Belgrade" });
    const uk = createAccount(db, user.id, { id: "uk", name: "Фунты", currency: "GBP" });
    const card = createAccount(db, user.id, { id: "card", name: "Дебетовая", currency: "RSD" });
    recordTransaction(db, user.id, {
      id: "pounds",
      accountId: uk.id,
      kind: "expense",
      amountMinor: 450,
      currency: "GBP",
      occurredAt: "2026-11-12T10:00:00.000Z",
    });
    recordTransaction(db, user.id, {
      id: "dinars",
      accountId: card.id,
      kind: "expense",
      amountMinor: 35_000,
      currency: "RSD",
      occurredAt: "2026-11-12T11:00:00.000Z",
    });
    const missing = buildMonthView(db, user, { year: 2026, month: 11 });
    expect(missing.estimateInHomeCurrency).toBeNull();
    expect(missing.expenseInHomeCurrency).toBeNull();
    expect(missing.incomeInHomeCurrency).toBeNull();
    expect(missing.plans).toEqual([]);
    expect(missing.expectations).toEqual([]);
    expect(missing.totalsByCurrency).toEqual([
      { currency: "GBP", incomeMinor: 0, expenseMinor: 450 },
      { currency: "RSD", incomeMinor: 0, expenseMinor: 35_000 },
    ]);
    expect(getTransaction(db, user.id, "pounds")?.amountMinor).toBe(450);

    upsertFxRate(db, {
      baseCurrency: "GBP",
      quoteCurrency: "RSD",
      numerator: 150,
      denominator: 1,
      asOf: "2026-11-12",
      source: "ecb",
    });
    const estimated = buildMonthView(db, user, { year: 2026, month: 11 });
    expect(estimated.estimateInHomeCurrency).toMatchObject({
      kind: "estimate",
      currency: "RSD",
      usedConversion: true,
      asOf: "2026-11-12",
    });
    expect(estimated.estimateInHomeCurrency?.minor).toBe(-450 * 150 - 35_000);
    // Spending and income are estimated apart, so the screen can lead with what was spent.
    expect(estimated.expenseInHomeCurrency).toMatchObject({ minor: 450 * 150 + 35_000, currency: "RSD" });
    expect(estimated.incomeInHomeCurrency).toMatchObject({ minor: 0, currency: "RSD", usedConversion: true });
    expect(getTransaction(db, user.id, "pounds")?.amountMinor).toBe(450);
    expect(getTransaction(db, user.id, "dinars")?.amountMinor).toBe(35_000);
  });
});

/** A ledger in one time zone with an account per currency, and a short way to write into it. */
function ledger(timeZone = "Europe/Belgrade") {
  const db = database();
  const user = createUser(db, { id: "user-a", telegramId: 1, homeCurrency: "RSD", timeZone });
  createAccount(db, user.id, { id: "RSD", name: "Карта", currency: "RSD" });
  createAccount(db, user.id, { id: "EUR", name: "Евро", currency: "EUR" });
  const write = (
    occurredAt: string,
    amountMinor: number,
    options?: {
      readonly kind?: Exclude<TransactionKind, "transfer">;
      readonly currency?: string;
      readonly createdBy?: number;
      readonly categoryId?: string;
    },
  ) =>
    recordTransaction(db, user.id, {
      accountId: options?.currency ?? "RSD",
      kind: options?.kind ?? "expense",
      amountMinor,
      currency: options?.currency ?? "RSD",
      categoryId: options?.categoryId ?? null,
      occurredAt,
      createdBy: options?.createdBy ?? null,
    }).transaction;
  const view = (month: string, now: string) =>
    buildMonthView(db, user, { year: Number(month.slice(0, 4)), month: Number(month.slice(5)) }, new Date(now));
  return { db, user, write, view };
}

const rsd = (expenseMinor: number) => [{ currency: "RSD", incomeMinor: 0, expenseMinor }];

describe("comparison with the month before", () => {
  it("counts the month before up to the end of the same local day while this month is running", () => {
    const { write, view } = ledger();
    write("2026-09-30T21:59:59.000Z", 1); // 30 September, 23:59 in Belgrade
    write("2026-09-30T22:00:00.000Z", 10); // 1 October, midnight
    write("2026-10-12T21:59:59.999Z", 100); // 12 October, the last moment
    write("2026-10-12T22:00:00.000Z", 1000); // 13 October
    write("2026-11-02T10:00:00.000Z", 5);
    expect(view("2026-11", "2026-11-12T10:00:00.000Z").previous).toMatchObject({
      totalsByCurrency: rsd(110),
      throughDay: 12,
    });
    // A month that is over is compared whole, and so is one that has not begun.
    expect(view("2026-10", "2026-11-12T10:00:00.000Z").previous).toMatchObject({
      totalsByCurrency: rsd(1),
      throughDay: null,
    });
    expect(view("2026-12", "2026-11-12T10:00:00.000Z").previous).toMatchObject({
      totalsByCurrency: rsd(5),
      throughDay: null,
    });
  });

  it("takes a shorter month whole on days it did not have", () => {
    const { write, view } = ledger();
    write("2027-02-27T12:00:00.000Z", 1);
    write("2027-02-28T22:59:59.000Z", 10); // 28 February, 23:59 in Belgrade
    write("2028-02-29T12:00:00.000Z", 100);
    const through = (now: string) => view(now.slice(0, 7), now).previous;
    expect(through("2027-03-27T12:00:00.000Z")).toMatchObject({ totalsByCurrency: rsd(1), throughDay: 27 });
    expect(through("2027-03-28T12:00:00.000Z")).toMatchObject({ totalsByCurrency: rsd(11), throughDay: 28 });
    expect(through("2027-03-31T12:00:00.000Z")).toMatchObject({ totalsByCurrency: rsd(11), throughDay: 28 });
    expect(through("2028-03-31T12:00:00.000Z")).toMatchObject({ totalsByCurrency: rsd(100), throughDay: 29 });
  });

  it("goes back over the new year, and from a short month into a longer one", () => {
    const { write, view } = ledger();
    write("2026-12-31T12:00:00.000Z", 1);
    write("2027-01-28T12:00:00.000Z", 10);
    write("2027-01-29T12:00:00.000Z", 100);
    expect(view("2027-01", "2027-01-31T12:00:00.000Z").previous).toMatchObject({
      totalsByCurrency: rsd(1),
      throughDay: 31,
    });
    // The last day of February is compared with 28 days of January, not with all of it.
    expect(view("2027-02", "2027-02-28T12:00:00.000Z").previous).toMatchObject({
      totalsByCurrency: rsd(10),
      throughDay: 28,
    });
    expect(view("0001-01", "2027-02-28T12:00:00.000Z").previous).toBeNull();
  });

  it("reads today and the day borders in the ledger's own time zone", () => {
    const now = "2026-11-12T11:30:00.000Z"; // the 13th in Auckland, the 12th in Los Angeles
    const borders = {
      "Pacific/Auckland": ["2026-10-13T10:59:59.000Z", "2026-10-13T11:00:00.000Z", 13],
      "America/Los_Angeles": ["2026-10-13T06:59:59.000Z", "2026-10-13T07:00:00.000Z", 12],
    } as const;
    for (const [timeZone, [inside, outside, throughDay]] of Object.entries(borders)) {
      const { write, view } = ledger(timeZone);
      write(inside, 1);
      write(outside, 10);
      expect(view("2026-11", now).previous).toMatchObject({ totalsByCurrency: rsd(1), throughDay });
    }
    // At 23:30 UTC on the 30th it is already December in Belgrade, so November is over.
    const { write, view } = ledger();
    write("2026-10-31T12:00:00.000Z", 1);
    expect(view("2026-11", "2026-11-30T23:30:00.000Z").previous?.throughDay).toBeNull();
    expect(view("2026-11", "2026-11-30T22:30:00.000Z").previous?.throughDay).toBe(30);
  });

  it("estimates spending in several currencies at the rates of the month shown", () => {
    const { db, write, view } = ledger();
    write("2026-10-05T10:00:00.000Z", 100_000);
    write("2026-10-06T10:00:00.000Z", 1000, { currency: "EUR" });
    write("2026-10-20T10:00:00.000Z", 500_000); // later than the day compared
    const previous = () => view("2026-11", "2026-11-12T10:00:00.000Z").previous;
    expect(previous()?.expenseInHomeCurrency).toBeNull();
    upsertFxRate(db, {
      baseCurrency: "EUR",
      quoteCurrency: "RSD",
      numerator: 117,
      denominator: 1,
      asOf: "2026-11-11",
      source: "ecb",
    });
    expect(previous()?.expenseInHomeCurrency).toMatchObject({ minor: 217_000, currency: "RSD", usedConversion: true });
  });

  it("tells an empty month from one whose entries all came later", () => {
    const { write, view } = ledger();
    expect(view("2026-11", "2026-11-12T10:00:00.000Z").previous).toBeNull();
    write("2026-10-20T10:00:00.000Z", 1);
    expect(view("2026-11", "2026-11-12T10:00:00.000Z").previous).toMatchObject({
      totalsByCurrency: [],
      throughDay: 12,
    });
  });
});

describe("what a month is made of", () => {
  const NOW = "2026-11-12T10:00:00.000Z";

  it("adds spending up per local day and currency, exactly, with refunds taken off and transfers left out", () => {
    const { db, user, write, view } = ledger();
    write("2026-10-31T23:30:00.000Z", 35_000); // 1 November, 00:30 in Belgrade
    write("2026-11-02T22:59:00.000Z", 120_075); // still the 2nd
    write("2026-11-02T23:00:00.000Z", 9_900); // the 3rd
    write("2026-11-03T12:00:00.000Z", 450, { currency: "EUR" });
    write("2026-11-04T12:00:00.000Z", 5_000, { kind: "refund" });
    write("2026-11-05T12:00:00.000Z", 700);
    write("2026-11-05T13:00:00.000Z", 700, { kind: "refund" });
    write("2026-11-06T12:00:00.000Z", 250_000, { kind: "income", currency: "EUR" });
    recordTransfer(db, user.id, {
      fromAccountId: "EUR",
      toAccountId: "RSD",
      from: { minor: 10_000, currency: "EUR" },
      to: { minor: 1_172_000, currency: "RSD" },
      occurredAt: "2026-11-07T12:00:00.000Z",
    });
    const { daily, totalsByCurrency, entries } = view("2026-11", NOW);
    expect(daily).toEqual([
      { day: 1, currency: "RSD", expenseMinor: 35_000 },
      { day: 2, currency: "RSD", expenseMinor: 120_075 },
      { day: 3, currency: "EUR", expenseMinor: 450 },
      { day: 3, currency: "RSD", expenseMinor: 9_900 },
      { day: 4, currency: "RSD", expenseMinor: -5_000 },
    ]);
    expect(entries).toBe(10);
    for (const total of totalsByCurrency) {
      const days = daily.filter((row) => row.currency === total.currency);
      expect(days.reduce((sum, row) => sum + row.expenseMinor, 0)).toBe(total.expenseMinor);
    }
  });

  it("splits spending by author only when several people wrote, with unsigned entries as the owner's", () => {
    const { write, view } = ledger();
    write("2026-11-02T10:00:00.000Z", 100);
    write("2026-11-02T10:00:00.000Z", 10, { createdBy: 1 });
    expect(view("2026-11", NOW).byPerson).toEqual([]);
    write("2026-11-03T10:00:00.000Z", 7, { createdBy: 2 });
    write("2026-11-03T10:00:00.000Z", 3, { createdBy: 2, currency: "EUR" });
    write("2026-11-03T10:00:00.000Z", 2, { createdBy: 2, kind: "refund" });
    const { byPerson } = view("2026-11", NOW);
    expect(byPerson).toHaveLength(3);
    expect(byPerson).toEqual(
      expect.arrayContaining([
        { telegramId: 1, currency: "RSD", expenseMinor: 110 },
        { telegramId: 2, currency: "RSD", expenseMinor: 5 },
        { telegramId: 2, currency: "EUR", expenseMinor: 3 },
      ]),
    );
  });

  it("counts toward a limit only spending of its category, currency and month", () => {
    const { db, user, write, view } = ledger();
    const food = createCategory(db, user.id, { name: "Еда" }).id;
    setCategoryLimit(db, user.id, { categoryId: food, currency: "RSD", amountMinor: 1000 });
    write("2026-11-02T10:00:00.000Z", 1200, { categoryId: food });
    write("2026-11-03T10:00:00.000Z", 100, { categoryId: food, kind: "refund" });
    write("2026-11-03T10:00:00.000Z", 50, { categoryId: food, currency: "EUR" });
    write("2026-11-03T10:00:00.000Z", 30);
    write("2026-10-03T10:00:00.000Z", 9, { categoryId: food });
    expect(view("2026-11", NOW).limits).toMatchObject([
      { categoryId: food, currency: "RSD", amountMinor: 1000, spentMinor: 1100 },
    ]);
    expect(view("2026-12", NOW).limits).toMatchObject([{ spentMinor: 0 }]);
  });
});
