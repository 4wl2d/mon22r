import { randomUUID } from "node:crypto";
import {
  assertAccountCurrency,
  assertCurrency,
  assertEnteredMinor,
  assertRegularPayment,
  assertUserId,
  type CalendarMonth,
  type CategoryLimit,
  type CurrencyCode,
  createCategoryLimit,
  LedgerError,
  matchExpenseToPayment,
  monthNamed,
  monthRange,
  noteKey,
  type RegularPayment,
  type RegularPaymentLine,
  regularPaymentApplies,
  type Transaction,
  tellsOf,
} from "@mon22r/domain";
import { and, eq, sql } from "drizzle-orm";

import type { Mon22rDb } from "./client.js";
import { getAccount, getTransaction, getUser, listTransactions, recordTransaction } from "./repository.js";
import { categories, categoryLimits, regularPaymentMonths, regularPayments } from "./schema.js";

export function listCategoryLimits(db: Mon22rDb, userId: string): readonly CategoryLimit[] {
  const owner = assertUserId(userId);
  return (
    db.orm
      .select()
      .from(categoryLimits)
      .where(eq(categoryLimits.userId, owner))
      // Two limits set in the same millisecond stay in the order they were set.
      .orderBy(categoryLimits.createdAt, sql`${categoryLimits}.rowid`)
      .all()
      .map(toLimit)
  );
}

/** Sets what a category may cost per month in one currency. Null removes the limit. */
export function setCategoryLimit(
  db: Mon22rDb,
  userId: string,
  input: { readonly categoryId: string; readonly currency: CurrencyCode; readonly amountMinor: number | null },
  now: Date = new Date(),
): CategoryLimit | null {
  const owner = assertUserId(userId);
  requireOwnCategory(db, owner, input.categoryId);
  const currency = assertCurrency(input.currency);
  if (input.amountMinor !== null) assertEnteredMinor(input.amountMinor);
  if (input.amountMinor === null) {
    db.orm
      .delete(categoryLimits)
      .where(
        and(
          eq(categoryLimits.userId, owner),
          eq(categoryLimits.categoryId, input.categoryId),
          eq(categoryLimits.currency, currency),
        ),
      )
      .run();
    return null;
  }
  const limit = createCategoryLimit({
    id: randomUUID(),
    userId: owner,
    categoryId: input.categoryId,
    currency,
    amountMinor: input.amountMinor,
  });
  const stored = db.orm
    .insert(categoryLimits)
    .values({ ...limit, createdAt: now.toISOString() })
    .onConflictDoUpdate({
      target: [categoryLimits.userId, categoryLimits.categoryId, categoryLimits.currency],
      set: { amountMinor: limit.amountMinor },
    })
    .returning()
    .get();
  return toLimit(stored);
}

export type RegularPaymentInput = {
  readonly id?: string;
  readonly name: string;
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
  readonly dayOfMonth: number;
  readonly accountId?: string | null;
  readonly categoryId?: string | null;
  /** First month it is due. */
  readonly startYear: number;
  readonly startMonth: number;
  readonly createdBy?: number | null;
};

export type RegularPaymentPatch = {
  readonly name?: string;
  readonly amountMinor?: number;
  readonly currency?: CurrencyCode;
  readonly dayOfMonth?: number;
  readonly accountId?: string | null;
  readonly categoryId?: string | null;
  readonly startYear?: number;
  readonly startMonth?: number;
  readonly active?: boolean;
};

export function listRegularPayments(db: Mon22rDb, userId: string): readonly RegularPayment[] {
  const owner = assertUserId(userId);
  return db.orm
    .select()
    .from(regularPayments)
    .where(eq(regularPayments.userId, owner))
    .orderBy(regularPayments.dayOfMonth, regularPayments.name, regularPayments.id)
    .all()
    .map(toPayment);
}

export function getRegularPayment(db: Mon22rDb, userId: string, id: string): RegularPayment | null {
  const owner = assertUserId(userId);
  const row = db.orm
    .select()
    .from(regularPayments)
    .where(and(eq(regularPayments.userId, owner), eq(regularPayments.id, id)))
    .get();
  return row === undefined ? null : toPayment(row);
}

/** An `id` chosen by the caller makes a repeated request harmless: the stored payment comes back. */
export function createRegularPayment(
  db: Mon22rDb,
  userId: string,
  input: RegularPaymentInput,
  now: Date = new Date(),
): RegularPayment {
  const owner = assertUserId(userId);
  assertEnteredMinor(input.amountMinor);
  if (input.id !== undefined) {
    const existing = getRegularPayment(db, owner, input.id);
    if (existing !== null) return existing;
  }
  const payment = checkedPayment(db, owner, {
    id: input.id ?? randomUUID(),
    userId: owner,
    name: input.name,
    amountMinor: input.amountMinor,
    currency: input.currency,
    dayOfMonth: input.dayOfMonth,
    accountId: input.accountId ?? null,
    categoryId: input.categoryId ?? null,
    startYear: input.startYear,
    startMonth: input.startMonth,
    active: true,
    createdBy: input.createdBy ?? null,
  });
  db.orm
    .insert(regularPayments)
    .values({ ...payment, active: 1, createdAt: now.toISOString() })
    .run();
  return payment;
}

export function updateRegularPayment(
  db: Mon22rDb,
  userId: string,
  id: string,
  patch: RegularPaymentPatch,
): RegularPayment {
  const owner = assertUserId(userId);
  const existing = getRegularPayment(db, owner, id);
  if (existing === null) throw new LedgerError("not_found", "Regular payment was not found for this user");
  if (patch.amountMinor !== undefined) assertEnteredMinor(patch.amountMinor);
  const next = checkedPayment(db, owner, {
    ...existing,
    name: patch.name ?? existing.name,
    amountMinor: patch.amountMinor ?? existing.amountMinor,
    currency: patch.currency ?? existing.currency,
    dayOfMonth: patch.dayOfMonth ?? existing.dayOfMonth,
    accountId: patch.accountId === undefined ? existing.accountId : patch.accountId,
    categoryId: patch.categoryId === undefined ? existing.categoryId : patch.categoryId,
    startYear: patch.startYear ?? existing.startYear,
    startMonth: patch.startMonth ?? existing.startMonth,
    active: patch.active ?? existing.active,
  });
  db.orm
    .update(regularPayments)
    .set({ ...next, active: next.active ? 1 : 0 })
    .where(and(eq(regularPayments.userId, owner), eq(regularPayments.id, id)))
    .run();
  // Moved to a later day, it is asked about again.
  if (next.dayOfMonth > existing.dayOfMonth) {
    db.orm
      .delete(regularPaymentMonths)
      .where(and(eq(regularPaymentMonths.paymentId, id), eq(regularPaymentMonths.status, "asked")))
      .run();
  }
  return next;
}

/** Removes the payment and its monthly marks. Entries already recorded for it stay. */
export function deleteRegularPayment(db: Mon22rDb, userId: string, id: string): void {
  const owner = assertUserId(userId);
  const result = db.orm
    .delete(regularPayments)
    .where(and(eq(regularPayments.userId, owner), eq(regularPayments.id, id)))
    .run();
  if (result.changes === 0) throw new LedgerError("not_found", "Regular payment was not found for this user");
}

/** Regular payments of one month in the order they fall due, with what happened to each. */
export function listRegularPaymentLines(
  db: Mon22rDb,
  userId: string,
  month: CalendarMonth,
): readonly (RegularPaymentLine & { readonly asked: boolean })[] {
  const lastDay = new Date(Date.UTC(month.year, month.month, 0)).getUTCDate();
  return listRegularPayments(db, userId).flatMap((payment) => {
    const mark = readMark(db, payment.id, month);
    // A month that already has a mark stays visible after the payment is switched off.
    if (!regularPaymentApplies(payment, month) && (mark === null || mark.status === "asked")) return [];
    const recorded = mark?.status === "recorded" && mark.transactionId !== null;
    return [
      {
        payment,
        year: month.year,
        month: month.month,
        dayOfMonth: Math.min(payment.dayOfMonth, lastDay),
        status: recorded ? ("recorded" as const) : mark?.status === "skipped" ? ("skipped" as const) : ("due" as const),
        transactionId: recorded ? mark.transactionId : null,
        asked: mark !== null,
      },
    ];
  });
}

/**
 * Records one month of a regular payment as an expense.
 * Doing it twice returns the entry that is already there, and so does a payment already written down by hand.
 */
export function recordRegularPayment(
  db: Mon22rDb,
  userId: string,
  input: {
    readonly paymentId: string;
    readonly month: CalendarMonth;
    readonly accountId: string;
    /** When this month's bill differs from the usual one. */
    readonly amountMinor?: number;
    readonly occurredAt: string;
    readonly createdBy?: number | null;
  },
  now: Date = new Date(),
): { readonly status: "created" | "duplicate"; readonly transaction: Transaction } {
  const owner = assertUserId(userId);
  const apply = db.sqlite.transaction(() => {
    const payment = requirePayment(db, owner, input.paymentId);
    const mark = readMark(db, payment.id, input.month);
    if (mark?.status === "recorded" && mark.transactionId !== null) {
      const transaction = getTransaction(db, owner, mark.transactionId);
      if (transaction !== null) return { status: "duplicate" as const, transaction };
    }
    const written = findWrittenPayment(db, owner, payment, input.month, input.amountMinor);
    if (written !== null) {
      writeMark(db, payment.id, input.month, "recorded", written.id, now);
      return { status: "duplicate" as const, transaction: written };
    }
    const { transaction } = recordTransaction(db, owner, {
      accountId: input.accountId,
      kind: "expense",
      amountMinor: input.amountMinor ?? payment.amountMinor,
      currency: payment.currency,
      categoryId: payment.categoryId,
      occurredAt: input.occurredAt,
      description: payment.name,
      createdAt: now.toISOString(),
      createdBy: input.createdBy ?? null,
    });
    writeMark(db, payment.id, input.month, "recorded", transaction.id, now);
    return { status: "created" as const, transaction };
  });
  return apply();
}

/**
 * Marks one month without recording an entry: `asked` once the reminder went out, `skipped` when there is
 * nothing to pay. Marking a skipped month as `asked` makes it due again.
 * Returns false when the month is paid already; its entry stays.
 */
export function markRegularPayment(
  db: Mon22rDb,
  userId: string,
  paymentId: string,
  month: CalendarMonth,
  status: "asked" | "skipped",
  now: Date = new Date(),
): boolean {
  const payment = requirePayment(db, assertUserId(userId), paymentId);
  const mark = readMark(db, payment.id, month);
  if (mark?.status === "recorded" && mark.transactionId !== null) return false;
  writeMark(db, payment.id, month, status, null, now);
  return true;
}

/**
 * An expense of that month that is the payment beyond doubt and was not taken for it: it is older than the payment.
 * An expense that only may be the payment is left alone; the chat offers it with a button.
 */
function findWrittenPayment(
  db: Mon22rDb,
  owner: string,
  payment: RegularPayment,
  month: CalendarMonth,
  amountMinor?: number,
): Transaction | null {
  const user = getUser(db, owner);
  if (user === null) return null;
  const { startInclusive, endExclusive } = monthRange(month, user.timeZone);
  const written = listTransactions(db, owner, {
    fromInclusive: startInclusive.toISOString(),
    toExclusive: endExclusive.toISOString(),
    kinds: ["expense"],
  }).find((row) => {
    const named = monthNamed(row.description, month) ?? month;
    return (
      named.month === month.month &&
      (amountMinor === undefined || row.amountMinor === amountMinor) &&
      matchExpenseToPayment([{ payment }], row)?.sure === true &&
      !isRegularPaymentEntry(db, row.id)
    );
  });
  return written ?? null;
}

/** A regular payment and the month of it that is paid, which is not always the month of the entry. */
export type SettledPayment = { readonly payment: RegularPayment; readonly month: CalendarMonth };

export type FoundPayment = SettledPayment & {
  /** False when the expense only may be the payment. */
  readonly sure: boolean;
};

/**
 * The payment still due that an expense of `month` is or may be. `Аренда за декабрь` paid in November is looked
 * for in December first. `paymentId` asks about one payment only.
 */
export function findPaymentOf(
  db: Mon22rDb,
  userId: string,
  transaction: Transaction,
  month: CalendarMonth,
  paymentId?: string,
): FoundPayment | null {
  if (transaction.kind !== "expense" || isRegularPaymentEntry(db, transaction.id)) return null;
  const find = (candidate: CalendarMonth): FoundPayment | null => {
    const due = listRegularPaymentLines(db, userId, candidate).filter(
      ({ status, payment }) => status === "due" && (paymentId === undefined || payment.id === paymentId),
    );
    const match = matchExpenseToPayment(due, transaction);
    return match === null ? null : { payment: match.line.payment, month: candidate, sure: match.sure };
  };
  const named = monthNamed(transaction.description, month) ?? month;
  const inNamed = find(named);
  if (inNamed?.sure === true || (named.year === month.year && named.month === month.month)) return inNamed;
  const inOwn = find(month);
  if (inOwn === null) return inNamed;
  // `Свет за октябрь` is November's payment once October is closed. Before the first month it may be a debt.
  const isKnown = listRegularPaymentLines(db, userId, named).some(({ payment }) => payment.id === inOwn.payment.id);
  return { ...inOwn, sure: inOwn.sure && isKnown };
}

/**
 * An expense written by hand that is a payment still due settles that payment for the month,
 * so the bot does not ask about something already paid. Returns what it has settled.
 */
export function settleRegularPayment(
  db: Mon22rDb,
  userId: string,
  transaction: Transaction,
  month: CalendarMonth,
  now: Date = new Date(),
): SettledPayment | null {
  const found = findPaymentOf(db, userId, transaction, month);
  if (found === null || !found.sure) return null;
  writeMark(db, found.payment.id, found.month, "recorded", transaction.id, now);
  return { payment: found.payment, month: found.month };
}

/** Counts an expense toward the payment the person says it is. False when it no longer can be. */
export function countTowardPayment(
  db: Mon22rDb,
  userId: string,
  transaction: Transaction,
  month: CalendarMonth,
  paymentId: string,
  now: Date = new Date(),
): boolean {
  const found = findPaymentOf(db, userId, transaction, month, paymentId);
  if (found === null) return false;
  writeMark(db, found.payment.id, found.month, "recorded", transaction.id, now);
  return true;
}

/**
 * After an entry was corrected: the month it had settled is due again unless the entry is still that payment,
 * and the payment it reads as now is settled instead. Returns a payment that was not settled before.
 * The settled month is not always the entry's own: the rent for November can be paid on 1 December. So it is
 * looked at again only after a change that says what or when the entry is.
 */
export function resettleRegularPayment(
  db: Mon22rDb,
  userId: string,
  before: { readonly transaction: Transaction; readonly month: CalendarMonth },
  after: { readonly transaction: Transaction; readonly month: CalendarMonth },
  now: Date = new Date(),
): SettledPayment | null {
  const { transaction, month } = after;
  const isMoved = before.month.year !== month.year || before.month.month !== month.month;
  const isSame =
    before.transaction.kind === transaction.kind &&
    before.transaction.currency === transaction.currency &&
    before.transaction.amountMinor === transaction.amountMinor &&
    noteKey(before.transaction.description) === noteKey(transaction.description);
  if (isSame && !isMoved) return null;
  const mark = db.orm
    .select()
    .from(regularPaymentMonths)
    .where(eq(regularPaymentMonths.transactionId, transaction.id))
    .get();
  const payment = mark === undefined ? null : getRegularPayment(db, userId, mark.paymentId);
  if (mark !== undefined && payment !== null) {
    const stillPays =
      transaction.kind === "expense" &&
      transaction.currency === payment.currency &&
      (!isMoved || (mark.year === month.year && mark.month === month.month)) &&
      // «Аренда за декабрь» is still the rent, and what never bore its name was counted by the person.
      (tellsOf(transaction.description, payment.name) || !tellsOf(before.transaction.description, payment.name));
    if (stillPays) return null;
    db.orm.delete(regularPaymentMonths).where(eq(regularPaymentMonths.transactionId, transaction.id)).run();
  }
  return settleRegularPayment(db, userId, transaction, month, now);
}

/** True for an expense that is the payment of some month. */
export function isRegularPaymentEntry(db: Mon22rDb, transactionId: string): boolean {
  const mark = db.orm
    .select({ id: regularPaymentMonths.paymentId })
    .from(regularPaymentMonths)
    .where(eq(regularPaymentMonths.transactionId, transactionId))
    .get();
  return mark !== undefined;
}

function readMark(db: Mon22rDb, paymentId: string, month: CalendarMonth) {
  return (
    db.orm
      .select()
      .from(regularPaymentMonths)
      .where(
        and(
          eq(regularPaymentMonths.paymentId, paymentId),
          eq(regularPaymentMonths.year, month.year),
          eq(regularPaymentMonths.month, month.month),
        ),
      )
      .get() ?? null
  );
}

function writeMark(
  db: Mon22rDb,
  paymentId: string,
  month: CalendarMonth,
  status: "asked" | "recorded" | "skipped",
  transactionId: string | null,
  now: Date,
): void {
  const next = { status, transactionId, updatedAt: now.toISOString() };
  db.orm
    .insert(regularPaymentMonths)
    .values({ paymentId, year: month.year, month: month.month, ...next })
    .onConflictDoUpdate({
      target: [regularPaymentMonths.paymentId, regularPaymentMonths.year, regularPaymentMonths.month],
      set: next,
    })
    .run();
}

function requirePayment(db: Mon22rDb, owner: string, id: string): RegularPayment {
  const payment = getRegularPayment(db, owner, id);
  if (payment === null) throw new LedgerError("not_found", "Regular payment was not found for this user");
  return payment;
}

function checkedPayment(db: Mon22rDb, owner: string, input: RegularPayment): RegularPayment {
  const payment = assertRegularPayment(input);
  if (payment.accountId !== null) {
    const account = getAccount(db, owner, payment.accountId);
    if (account === null) throw new LedgerError("account_not_found", "Account was not found for this user");
    assertAccountCurrency(account, payment.currency);
  }
  if (payment.categoryId !== null) requireOwnCategory(db, owner, payment.categoryId);
  return payment;
}

function requireOwnCategory(db: Mon22rDb, owner: string, categoryId: string): void {
  const row = db.orm
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.userId, owner), eq(categories.id, categoryId)))
    .get();
  if (row === undefined) throw new LedgerError("category_not_found", "Category was not found for this user");
}

function toLimit(row: typeof categoryLimits.$inferSelect): CategoryLimit {
  return createCategoryLimit({
    id: row.id,
    userId: row.userId,
    categoryId: row.categoryId,
    currency: assertCurrency(row.currency),
    amountMinor: row.amountMinor,
  });
}

function toPayment(row: typeof regularPayments.$inferSelect): RegularPayment {
  return assertRegularPayment({
    id: row.id,
    userId: row.userId,
    name: row.name,
    amountMinor: row.amountMinor,
    currency: assertCurrency(row.currency),
    dayOfMonth: row.dayOfMonth,
    accountId: row.accountId,
    categoryId: row.categoryId,
    startYear: row.startYear,
    startMonth: row.startMonth,
    active: row.active === 1,
    createdBy: row.createdBy,
  });
}
