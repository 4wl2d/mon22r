import type { IncomeExpectation } from "@mon22r/domain";
import { describe, expect, it } from "vitest";

import type { RegularRow } from "../src/api.js";
import {
  amountOf,
  arrivalAccount,
  chartTop,
  comparisonLine,
  dailySpending,
  daysPassed,
  estimatedComparison,
  firstChartDay,
  spendingCurrencies,
  splitDue,
} from "../src/month.js";
import { account, month } from "./fixtures.js";

const NOVEMBER = { year: 2026, month: 11 };
const spent = (currency: string, expenseMinor: number) => ({ currency, expenseMinor, incomeMinor: 0 });
const day = (number: number, expenseMinor: number, currency = "RSD") => ({ day: number, currency, expenseMinor });

describe("spending by day", () => {
  it("has a place for every day and keeps currencies apart", () => {
    const view = month({ daily: [day(1, 500), day(30, 700), day(1, 9, "EUR")] });
    const values = dailySpending(view, "RSD", NOVEMBER);
    expect(values).toHaveLength(30);
    expect([values[0], values[1], values[29]]).toEqual([500, 0, 700]);
  });

  it("starts with the currency spent on the most days, then the home one", () => {
    const view = month({
      totalsByCurrency: [spent("EUR", 100), spent("RSD", 100), spent("RUB", 100), spent("USD", 0)],
      daily: [day(1, 50), day(2, 50), day(3, 100, "EUR"), day(4, 100, "RUB")],
    });
    expect(spendingCurrencies(view, "RUB")).toEqual(["RSD", "RUB", "EUR"]);
  });

  it("cuts one or two days far above the rest, and nothing in an even month", () => {
    expect(chartTop([65_000, 1000, 2000, 1500])).toBe(2600);
    expect(chartTop([65_000, 60_000, 2000, 1500, 1000])).toBe(2600);
    expect(chartTop([3000, 1000, 2000, 1500])).toBe(3000);
    // Three days say nothing about what is usual.
    expect(chartTop([65_000, 1000, 2000])).toBe(65_000);
    expect(chartTop([0, 0])).toBe(0);
  });

  it("starts at today, or at the costliest day of a month that is over", () => {
    expect(daysPassed(NOVEMBER, "2026-11-12")).toBe(12);
    expect(daysPassed(NOVEMBER, "2026-12-01")).toBe(30);
    expect(daysPassed(NOVEMBER, "2026-10-31")).toBe(0);
    expect(firstChartDay([1, 9, 3, 0], 3)).toBe(3);
    expect(firstChartDay([1, 9, 3], 3)).toBe(2);
  });

  it("compares a month under way with the same days of the one before", () => {
    const view = month({
      totalsByCurrency: [spent("RSD", 88_000)],
      previous: { totalsByCurrency: [spent("RSD", 100_000)], throughDay: 12, expenseInHomeCurrency: null },
    });
    expect(comparisonLine(view, "RSD", NOVEMBER)).toBe("На 12% меньше, чем в октябре к этому дню");
    expect(comparisonLine(month(), "RSD", NOVEMBER)).toBe("");
  });

  it("compares spending in several currencies by its estimate, when there is one for both months", () => {
    const about = (minor: number) =>
      ({ kind: "estimate", minor, currency: "RSD", asOf: "2026-11-11", source: "ecb", usedConversion: true }) as const;
    const view = (now: number | null, before: number | null) =>
      month({
        expenseInHomeCurrency: now === null ? null : about(now),
        previous: {
          totalsByCurrency: [spent("RSD", 1), spent("EUR", 1)],
          throughDay: null,
          expenseInHomeCurrency: before === null ? null : about(before),
        },
      });
    expect(estimatedComparison(view(110_000, 100_000), NOVEMBER)).toBe("На 10% больше, чем в октябре");
    expect(estimatedComparison(view(null, 100_000), NOVEMBER)).toBe("");
    expect(estimatedComparison(view(110_000, null), NOVEMBER)).toBe("");
    expect(estimatedComparison(month(), NOVEMBER)).toBe("");
  });
});

describe("payments and expected income", () => {
  const payment = (id: string, dayOfMonth: number, status: RegularRow["status"]): RegularRow => ({
    paymentId: id,
    name: id,
    amountMinor: 100,
    currency: "RSD",
    dayOfMonth,
    status,
    paid: null,
    transactionId: null,
    accountId: null,
    categoryId: null,
    active: true,
  });
  const income = (id: string, dayOfMonth: number, status: IncomeExpectation["status"]): IncomeExpectation => ({
    id,
    userId: "user",
    planId: null,
    name: id,
    expectedMinor: 100,
    receivedMinor: 0,
    currency: "EUR",
    accountId: null,
    dayOfMonth,
    year: 2026,
    month: 11,
    status,
    matchedTransactionId: null,
  });

  it("keeps what is open apart from what is settled, both in day order", () => {
    const view = month({
      regular: [payment("internet", 22, "due"), payment("rent", 1, "recorded"), payment("gym", 5, "skipped")],
      expectations: [
        income("salary", 10, "expected"),
        income("advance", 25, "partial"),
        income("bonus", 3, "received"),
      ],
    });
    const { open, settled } = splitDue(view, NOVEMBER);
    expect(open.map((item) => item.id)).toEqual(["salary", "internet", "advance"]);
    expect(settled.map((item) => item.id)).toEqual(["rent", "bonus", "gym"]);
  });

  it("shows the money that has moved, and the plan only while nothing has", () => {
    const { open, settled } = splitDue(
      month({
        regular: [
          { ...payment("rent", 1, "recorded"), paid: { minor: 130, currency: "EUR" } },
          payment("gym", 2, "skipped"),
          payment("internet", 3, "due"),
        ],
        expectations: [
          { ...income("bonus", 4, "received"), receivedMinor: 80 },
          { ...income("more", 5, "received"), receivedMinor: 120 },
          { ...income("advance", 6, "partial"), receivedMinor: 30 },
        ],
      }),
      NOVEMBER,
    );
    const amounts = [...settled, ...open].map((item) => [item.id, amountOf(item).minor, amountOf(item).currency]);
    expect(amounts).toEqual([
      ["rent", 130, "EUR"],
      ["gym", 100, "RSD"],
      ["bonus", 80, "EUR"],
      ["more", 120, "EUR"],
      ["internet", 100, "RSD"],
      // What is still to come of it.
      ["advance", 70, "EUR"],
    ]);
  });

  it("moves what is due on the 31st to the last day of a shorter month", () => {
    const view = month({ regular: [payment("rent", 31, "due")], expectations: [income("salary", 31, "expected")] });
    expect(splitDue(view, NOVEMBER).open.map((item) => item.day)).toEqual([30, 30]);
    expect(splitDue(view, { year: 2026, month: 2 }).open.map((item) => item.day)).toEqual([28, 28]);
  });

  it("receives money on the plan's account, or on the usual one once that is archived", () => {
    const own = account("own", { currency: "EUR" });
    const usual = account("usual", { currency: "EUR", entries: 5 });
    const plan = { accountId: "own", currency: "EUR" };
    expect(arrivalAccount(plan, [usual, own], null)?.id).toBe("own");
    expect(arrivalAccount(plan, [usual, { ...own, archived: true }], null)?.id).toBe("usual");
    expect(arrivalAccount(plan, [account("dinars")], null)).toBeNull();
  });
});
