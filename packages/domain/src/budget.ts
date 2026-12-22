import { assertUserId, LedgerError } from "./errors.js";
import { assertCurrency, assertPositiveMinor, type CurrencyCode } from "./money.js";
import { assertCalendarMonth, type CalendarMonth } from "./month.js";

/** What a category may cost per calendar month. Only spending in the limit's own currency counts toward it. */
export type CategoryLimit = {
  readonly id: string;
  readonly userId: string;
  readonly categoryId: string;
  readonly currency: CurrencyCode;
  readonly amountMinor: number;
};

/**
 * An expense that comes back every month, such as rent or a subscription.
 * It is a reminder, not a transaction: nothing is recorded until somebody confirms the payment.
 */
export type RegularPayment = {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
  readonly dayOfMonth: number;
  /** Null: the usual account of the currency at the moment the payment is recorded. */
  readonly accountId: string | null;
  readonly categoryId: string | null;
  readonly startYear: number;
  readonly startMonth: number;
  readonly active: boolean;
  /** Telegram ID of the person who set it up; the reminder goes to them. */
  readonly createdBy: number | null;
};

export type RegularPaymentStatus = "due" | "recorded" | "skipped";

/** One month of a regular payment. */
export type RegularPaymentLine = {
  readonly payment: RegularPayment;
  readonly year: number;
  readonly month: number;
  /** The payment's day, moved back to the last day of a shorter month. */
  readonly dayOfMonth: number;
  readonly status: RegularPaymentStatus;
  readonly transactionId: string | null;
};

export function createCategoryLimit(input: CategoryLimit): CategoryLimit {
  return {
    id: requiredId(input.id),
    userId: assertUserId(input.userId),
    categoryId: requiredId(input.categoryId),
    currency: assertCurrency(input.currency),
    amountMinor: assertPositiveMinor(input.amountMinor),
  };
}

export function assertRegularPayment(input: RegularPayment): RegularPayment {
  const start = assertCalendarMonth({ year: input.startYear, month: input.startMonth });
  if (!Number.isInteger(input.dayOfMonth) || input.dayOfMonth < 1 || input.dayOfMonth > 31) {
    throw new LedgerError("invalid_plan", "Day of month must be from 1 to 31");
  }
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length === 0) throw new LedgerError("invalid_plan", "Name is required");
  return {
    id: requiredId(input.id),
    userId: assertUserId(input.userId),
    name,
    amountMinor: assertPositiveMinor(input.amountMinor),
    currency: assertCurrency(input.currency),
    dayOfMonth: input.dayOfMonth,
    accountId: input.accountId,
    categoryId: input.categoryId,
    startYear: start.year,
    startMonth: start.month,
    active: input.active,
    createdBy: input.createdBy,
  };
}

/** True when the payment is due in that month at all. */
export function regularPaymentApplies(payment: RegularPayment, month: CalendarMonth): boolean {
  const target = assertCalendarMonth(month);
  return payment.active && target.year * 12 + target.month >= payment.startYear * 12 + payment.startMonth;
}

function requiredId(value: string): string {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value) {
    throw new LedgerError("invalid_plan", "Id is required");
  }
  return value;
}
