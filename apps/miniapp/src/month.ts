import type { IncomeExpectation, Money } from "@mon22r/domain";

import type { AccountRow, MonthView, RegularRow } from "./api";
import { usualAccount } from "./entries";
import { addMonths, compareMonths, compareSpending, daysInMonth, type MonthPoint, monthOfDay } from "./format";

/** The month screen's arithmetic: which currency leads, the scale of the chart, what is still to be paid. */

/** How far above the rest a day has to be to be cut off in the chart. */
const OUTLIER = 2.5;

/** Currencies with spending in the month. The one spent on the most days comes first, then the home one. */
export function spendingCurrencies(view: MonthView, home: string): readonly string[] {
  const days = (currency: string) => view.daily.filter((row) => row.currency === currency).length;
  return view.totalsByCurrency
    .filter((row) => row.expenseMinor !== 0 || days(row.currency) > 0)
    .map((row) => row.currency)
    .sort((left, right) => days(right) - days(left) || Number(right === home) - Number(left === home));
}

/** Spending of each day of the month in one currency; index 0 is the 1st. */
export function dailySpending(view: MonthView, currency: string, point: MonthPoint): readonly number[] {
  const values = new Array<number>(daysInMonth(point)).fill(0);
  for (const row of view.daily) if (row.currency === currency) values[row.day - 1] = row.expenseMinor;
  return values;
}

/**
 * The value that fills the height of the chart. One or two days far above the rest, such as the day of the rent,
 * are cut off there, so the other days stay readable.
 */
export function chartTop(values: readonly number[]): number {
  const sorted = values.filter((value) => value > 0).sort((left, right) => right - left);
  for (const outliers of [2, 1]) {
    const last = sorted[outliers - 1];
    const next = sorted[outliers];
    if (last !== undefined && next !== undefined && sorted.length >= outliers + 3 && last > next * OUTLIER) {
      return Math.round(next * 1.3);
    }
  }
  return sorted[0] ?? 0;
}

/** Days of the month that have begun: all of them unless it is the current one. */
export function daysPassed(point: MonthPoint, today: string): number {
  const current = compareMonths(point, monthOfDay(today));
  if (current > 0) return 0;
  return current === 0 ? Number(today.slice(8, 10)) : daysInMonth(point);
}

/** The day the chart starts with: today, or the costliest day of a month that is over. */
export function firstChartDay(values: readonly number[], passed: number): number {
  if (passed < values.length) return Math.max(1, passed);
  return values.indexOf(Math.max(...values)) + 1;
}

/** The same for spending in several currencies, estimated in the home one. Empty when a rate is missing. */
export function estimatedComparison(view: MonthView, point: MonthPoint): string {
  const now = view.expenseInHomeCurrency;
  const before = view.previous?.expenseInHomeCurrency ?? null;
  if (now === null || before === null) return "";
  return compareSpending({
    nowMinor: now.minor,
    beforeMinor: before.minor,
    beforeMonth: addMonths(point, -1).month,
    partial: view.previous?.throughDay !== null,
  });
}

/** This month's spending in one currency next to the month before, in words. */
export function comparisonLine(view: MonthView, currency: string, point: MonthPoint): string {
  if (view.previous === null) return "";
  const spent = (rows: MonthView["totalsByCurrency"]) =>
    rows.find((row) => row.currency === currency)?.expenseMinor ?? 0;
  return compareSpending({
    nowMinor: spent(view.totalsByCurrency),
    beforeMinor: spent(view.previous.totalsByCurrency),
    beforeMonth: addMonths(point, -1).month,
    partial: view.previous.throughDay !== null,
  });
}

export type DueItem =
  | { readonly type: "payment"; readonly id: string; readonly day: number; readonly payment: RegularRow }
  | { readonly type: "income"; readonly id: string; readonly day: number; readonly income: IncomeExpectation };

/** True while a payment is not paid or skipped, and while an expected income has not come in full. */
export function isOpen(item: DueItem): boolean {
  if (item.type === "payment") return item.payment.status === "due";
  return item.income.status === "expected" || item.income.status === "partial";
}

/** What a line is about: the money that has moved, or else what is still to come of it. */
export function amountOf(item: DueItem): Money {
  if (item.type === "payment") {
    const { paid, amountMinor, currency } = item.payment;
    return paid ?? { minor: amountMinor, currency };
  }
  const { status, expectedMinor, receivedMinor, currency } = item.income;
  if (status === "received") return { minor: receivedMinor, currency };
  return { minor: Math.max(0, expectedMinor - receivedMinor) || expectedMinor, currency };
}

/**
 * Regular payments and expected income of the month in day order: what is still open, and what is settled.
 * What is due on the 31st falls on the last day of a shorter month.
 */
export function splitDue(
  view: MonthView,
  point: MonthPoint,
): { readonly open: readonly DueItem[]; readonly settled: readonly DueItem[] } {
  const last = daysInMonth(point);
  const items: DueItem[] = [
    ...view.regular.map((payment) => ({
      type: "payment" as const,
      id: payment.paymentId,
      day: Math.min(payment.dayOfMonth, last),
      payment,
    })),
    ...view.expectations.map((income) => ({
      type: "income" as const,
      id: income.id,
      day: Math.min(income.dayOfMonth, last),
      income,
    })),
  ].sort((left, right) => left.day - right.day);
  return { open: items.filter(isOpen), settled: items.filter((item) => !isOpen(item)) };
}

/** Where an expected income arrives: its own account while that is in use, else the usual one of the currency. */
export function arrivalAccount(
  income: Pick<IncomeExpectation, "accountId" | "currency">,
  accounts: readonly AccountRow[],
  defaultAccountId: string | null,
): AccountRow | null {
  const own = accounts.find((account) => account.id === income.accountId && !account.archived);
  return own ?? usualAccount(accounts, defaultAccountId, income.currency);
}
