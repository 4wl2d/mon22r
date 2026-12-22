import {
  getTransaction,
  listCategoryLimits,
  listFxRates,
  listIncomeExpectations,
  listIncomePlans,
  listRegularPaymentLines,
  listTransactions,
  type Mon22rDb,
} from "@mon22r/db";
import {
  type CalendarMonth,
  type CategorySpend,
  type CurrencyTotals,
  clampDayOfMonth,
  estimateInHomeCurrency,
  expectationFromPlan,
  type HomeCurrencyEstimate,
  type IncomeExpectation,
  type IncomePlan,
  LedgerError,
  type Money,
  monthRange,
  type RegularPaymentStatus,
  spendByCategory,
  type Transaction,
  totalsByCurrency,
  type User,
} from "@mon22r/domain";

import { dayOf, dayRange, localClock } from "./days.js";
import { materializeApplicable } from "./plans.js";

/** The month before, to compare with. */
export type PreviousMonth = {
  readonly totalsByCurrency: readonly CurrencyTotals[];
  /** The last day counted, when the month shown is not over yet. Null when the month before is counted whole. */
  readonly throughDay: number | null;
  /** Spending counted here in the home currency, at the same rates as the month shown. */
  readonly expenseInHomeCurrency: HomeCurrencyEstimate | null;
};

export type DailySpend = { readonly day: number; readonly currency: string; readonly expenseMinor: number };
export type PersonSpend = { readonly telegramId: number; readonly currency: string; readonly expenseMinor: number };

export type LimitRow = {
  readonly id: string;
  readonly categoryId: string;
  readonly currency: string;
  readonly amountMinor: number;
  readonly spentMinor: number;
};

export type RegularRow = {
  readonly paymentId: string;
  readonly name: string;
  readonly amountMinor: number;
  readonly currency: string;
  /** Already moved back to the last day of a shorter month. */
  readonly dayOfMonth: number;
  readonly status: RegularPaymentStatus;
  /** What the recorded entry says, which may differ from the plan. Null while there is none. */
  readonly paid: Money | null;
  readonly transactionId: string | null;
  readonly accountId: string | null;
  readonly categoryId: string | null;
  readonly active: boolean;
};

export type MonthView = {
  readonly month: CalendarMonth;
  readonly homeCurrency: string;
  readonly timeZone: string;
  readonly totalsByCurrency: readonly CurrencyTotals[];
  readonly categorySpend: readonly CategorySpend[];
  /** Income lines of this month, with the plans they come from. */
  readonly expectations: readonly IncomeExpectation[];
  readonly plans: readonly IncomePlan[];
  /** Net of the month in the home currency. Null when a needed rate is missing. */
  readonly estimateInHomeCurrency: HomeCurrencyEstimate | null;
  /** Spending and income of the month in the home currency, under the same rule as the net. */
  readonly expenseInHomeCurrency: HomeCurrencyEstimate | null;
  readonly incomeInHomeCurrency: HomeCurrencyEstimate | null;
  /** Null when nothing was recorded in the month before. */
  readonly previous: PreviousMonth | null;
  /** Spending minus refunds per local day. Days that cost nothing are absent. */
  readonly daily: readonly DailySpend[];
  readonly limits: readonly LimitRow[];
  readonly regular: readonly RegularRow[];
  /** Spending by author. Empty while the month has a single one. */
  readonly byPerson: readonly PersonSpend[];
  readonly entries: number;
};

/** Everything the month screen and the chat summary show, in one read. */
export function buildMonthView(db: Mon22rDb, user: User, month: CalendarMonth, now: Date = new Date()): MonthView {
  materializeApplicable(db, user.id, month);
  const transactions = entriesOf(db, user, month);
  const totals = totalsByCurrency(transactions);
  const categorySpend = spendByCategory(transactions);
  const rates = listFxRates(db);
  const estimate = (pick: (row: CurrencyTotals) => number) =>
    estimateOrNull(
      totals.map((row) => ({ minor: pick(row), currency: row.currency })),
      user.homeCurrency,
      rates,
    );
  return {
    month,
    homeCurrency: user.homeCurrency,
    timeZone: user.timeZone,
    totalsByCurrency: totals,
    categorySpend,
    expectations: listIncomeExpectations(db, user.id, month),
    plans: listIncomePlans(db, user.id).filter((plan) => expectationFromPlan(plan, month, "draft") !== null),
    estimateInHomeCurrency: estimate((row) => row.incomeMinor - row.expenseMinor),
    expenseInHomeCurrency: estimate((row) => row.expenseMinor),
    incomeInHomeCurrency: estimate((row) => row.incomeMinor),
    previous: previousMonth(db, user, month, now, rates),
    daily: dailySpend(transactions, user.timeZone),
    limits: limitRows(db, user.id, categorySpend),
    regular: regularRows(db, user.id, month),
    byPerson: spendByPerson(transactions, user),
    entries: transactions.length,
  };
}

function entriesOf(db: Mon22rDb, user: User, month: CalendarMonth): readonly Transaction[] {
  const range = monthRange(month, user.timeZone);
  return listTransactions(db, user.id, {
    fromInclusive: range.startInclusive.toISOString(),
    toExclusive: range.endExclusive.toISOString(),
  });
}

/**
 * While a month is running, the month before counts up to the same day, so the two can be compared.
 * On a day the month before did not have, it counts whole.
 */
function previousMonth(
  db: Mon22rDb,
  user: User,
  month: CalendarMonth,
  now: Date,
  rates: ReturnType<typeof listFxRates>,
): PreviousMonth | null {
  const before = month.month === 1 ? { year: month.year - 1, month: 12 } : { year: month.year, month: month.month - 1 };
  if (before.year < 1) return null;
  const transactions = entriesOf(db, user, before);
  if (transactions.length === 0) return null;
  const summary = (counted: readonly Transaction[], throughDay: number | null): PreviousMonth => {
    const totals = totalsByCurrency(counted);
    const spent = totals.map((row) => ({ minor: row.expenseMinor, currency: row.currency }));
    return {
      totalsByCurrency: totals,
      throughDay,
      expenseInHomeCurrency: estimateOrNull(spent, user.homeCurrency, rates),
    };
  };
  const today = localClock(now, user.timeZone);
  if (today.year !== month.year || today.month !== month.month) return summary(transactions, null);
  const throughDay = clampDayOfMonth(before.year, before.month, today.day);
  const lastDay = dayOf(before.year, before.month, throughDay);
  const { toExclusive } = dayRange(lastDay, lastDay, user.timeZone);
  const counted = transactions.filter((transaction) => transaction.occurredAt < toExclusive);
  return summary(counted, throughDay);
}

function dailySpend(transactions: readonly Transaction[], timeZone: string): readonly DailySpend[] {
  const days = groupBy(transactions, (item) => localClock(new Date(item.occurredAt), timeZone).day);
  return [...days]
    .sort(([left], [right]) => left - right)
    .flatMap(([day, items]) => expenses(items).map((row) => ({ day, ...row })));
}

function spendByPerson(transactions: readonly Transaction[], user: User): readonly PersonSpend[] {
  // Entries without an author are from before the ledger could be shared, so they are the owner's.
  const authors = groupBy(transactions, (item) => item.createdBy ?? user.telegramId);
  if (authors.size < 2) return [];
  return [...authors].flatMap(([telegramId, items]) =>
    telegramId === null ? [] : expenses(items).map((row) => ({ telegramId, ...row })),
  );
}

function expenses(transactions: readonly Transaction[]): readonly { currency: string; expenseMinor: number }[] {
  return totalsByCurrency(transactions)
    .filter((row) => row.expenseMinor !== 0)
    .map(({ currency, expenseMinor }) => ({ currency, expenseMinor }));
}

function limitRows(db: Mon22rDb, userId: string, spend: readonly CategorySpend[]): readonly LimitRow[] {
  return listCategoryLimits(db, userId).map(({ id, categoryId, currency, amountMinor }) => {
    const spent = spend.find((row) => row.categoryId === categoryId && row.currency === currency);
    return { id, categoryId, currency, amountMinor, spentMinor: spent?.spentMinor ?? 0 };
  });
}

function regularRows(db: Mon22rDb, userId: string, month: CalendarMonth): readonly RegularRow[] {
  return listRegularPaymentLines(db, userId, month).map(({ payment, dayOfMonth, status, transactionId }) => {
    const entry = transactionId === null ? null : getTransaction(db, userId, transactionId);
    return {
      paymentId: payment.id,
      name: payment.name,
      amountMinor: payment.amountMinor,
      currency: payment.currency,
      dayOfMonth,
      status,
      paid: entry === null ? null : { minor: entry.amountMinor, currency: entry.currency },
      transactionId,
      accountId: payment.accountId,
      categoryId: payment.categoryId,
      active: payment.active,
    };
  });
}

function groupBy<K>(
  transactions: readonly Transaction[],
  keyOf: (transaction: Transaction) => K,
): ReadonlyMap<K, readonly Transaction[]> {
  const groups = new Map<K, Transaction[]>();
  for (const transaction of transactions) {
    const key = keyOf(transaction);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [transaction]);
    else group.push(transaction);
  }
  return groups;
}

/** Several currencies in the home one. Null when a rate is missing. */
export function estimateOrNull(
  parts: readonly Money[],
  homeCurrency: string,
  rates: ReturnType<typeof listFxRates>,
): HomeCurrencyEstimate | null {
  try {
    return estimateInHomeCurrency({ parts, homeCurrency, rates });
  } catch (error) {
    if (error instanceof LedgerError && (error.code === "fx_rate_missing" || error.code === "invalid_fx_rate"))
      return null;
    throw error;
  }
}
