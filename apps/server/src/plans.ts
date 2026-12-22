import {
  getIncomeExpectation,
  isMatchedToExpectation,
  listIncomeExpectations,
  listIncomePlans,
  listOpenExpectations,
  listRegularPaymentLines,
  listTransactions,
  type Mon22rDb,
  materializePlanExpectation,
  removeOpenExpectations,
  updateIncomeExpectation,
  updateIncomePlan,
} from "@mon22r/db";
import {
  type CalendarMonth,
  type ExpectationStatus,
  expectationFromPlan,
  type IncomeExpectation,
  type IncomePlan,
  matchInflowToExpectation,
  monthContaining,
  monthRange,
  noteKey,
  type Transaction,
  tellsOf,
  type User,
} from "@mon22r/domain";

import { recordEntry } from "./entries.js";
import type { DraftPhrase } from "./intents.js";
import type { Actor } from "./view.js";
import { pickAccount, readWallet } from "./wallet.js";

export function materializeApplicable(db: Mon22rDb, userId: string, month: CalendarMonth): void {
  for (const plan of listIncomePlans(db, userId)) {
    if (expectationFromPlan(plan, month, "draft") === null) continue;
    materializePlanExpectation(db, userId, plan.id, month);
  }
}

export function refreshOpenExpectations(db: Mon22rDb, userId: string, plan: IncomePlan): void {
  const open = listIncomeExpectationsForPlan(db, userId, plan.id);
  for (const expectation of open) {
    if (expectation.status !== "expected" || expectation.receivedMinor !== 0) continue;
    updateIncomeExpectation(db, userId, expectation.id, {
      name: plan.name,
      expectedMinor: plan.amountMinor,
      currency: plan.currency,
      dayOfMonth: plan.dayOfMonth,
      accountId: plan.accountId,
    });
  }
}

/**
 * Switches a plan off. Months from `from` onward stop listing it unless money already arrived there.
 * Past months keep their lines.
 */
export function stopPlan(db: Mon22rDb, userId: string, planId: string, from: CalendarMonth): IncomePlan {
  const apply = db.sqlite.transaction(() => {
    const plan = updateIncomePlan(db, userId, planId, { active: false });
    removeOpenExpectations(db, userId, plan.id, from);
    return plan;
  });
  return apply();
}

/** Months in which every plan has a line that nobody has touched, by the id of the plan. */
export function openMonths(db: Mon22rDb, userId: string): ReadonlyMap<string, readonly CalendarMonth[]> {
  const months = new Map<string, readonly CalendarMonth[]>();
  for (const { planId, status, receivedMinor, year, month } of listOpenExpectations(db, userId)) {
    if (planId === null || status !== "expected" || receivedMinor !== 0) continue;
    months.set(planId, [...(months.get(planId) ?? []), { year, month }]);
  }
  return months;
}

/** Makes a plan what it was, along with its lines in `months`. Lines that money has arrived on are left alone. */
export function restorePlan(
  db: Mon22rDb,
  userId: string,
  earlier: IncomePlan,
  months: readonly CalendarMonth[],
): IncomePlan {
  const apply = db.sqlite.transaction(() => {
    const now = listIncomePlans(db, userId).find(({ id }) => id === earlier.id);
    const plan = updateIncomePlan(db, userId, earlier.id, earlier);
    if (now !== undefined && (now.startYear !== plan.startYear || now.startMonth !== plan.startMonth)) {
      removeOpenExpectations(db, userId, plan.id, { year: now.startYear, month: now.startMonth });
    }
    for (const month of months) {
      if (expectationFromPlan(plan, month, "draft") !== null) materializePlanExpectation(db, userId, plan.id, month);
    }
    refreshOpenExpectations(db, userId, plan);
    return plan;
  });
  return apply();
}

export function setExpectationStatus(
  db: Mon22rDb,
  userId: string,
  id: string,
  status: ExpectationStatus,
): IncomeExpectation {
  const existing = getIncomeExpectation(db, userId, id);
  if (existing === null) {
    return updateIncomeExpectation(db, userId, id, { status });
  }
  if (status === "expected") {
    return updateIncomeExpectation(db, userId, id, { status, receivedMinor: 0, matchedTransactionId: null });
  }
  if (status === "received") {
    return updateIncomeExpectation(db, userId, id, {
      status,
      receivedMinor: Math.max(existing.receivedMinor, existing.expectedMinor),
    });
  }
  return updateIncomeExpectation(db, userId, id, { status });
}

function listIncomeExpectationsForPlan(db: Mon22rDb, userId: string, planId: string): IncomeExpectation[] {
  const plans = listIncomePlans(db, userId);
  const plan = plans.find((item) => item.id === planId);
  if (plan === undefined) return [];
  const months = new Set<string>();
  const rows: IncomeExpectation[] = [];
  const cursor = { year: plan.startYear, month: plan.startMonth };
  for (let index = 0; index < 36; index += 1) {
    const key = `${cursor.year}-${cursor.month}`;
    if (months.has(key)) break;
    months.add(key);
    if (expectationFromPlan(plan, cursor, "draft") !== null) {
      rows.push(...listIncomeExpectations(db, userId, cursor).filter((item) => item.planId === planId));
    }
    if (plan.recurrence === "once") break;
    if (cursor.month === 12) {
      cursor.year += 1;
      cursor.month = 1;
    } else {
      cursor.month += 1;
    }
  }
  return rows;
}

/** How the money came, where that differs from the plan. */
export type ReceivedDetails = {
  readonly accountId?: string;
  readonly amountMinor?: number;
  readonly occurredAt?: string;
};

/**
 * Closes the line of an expected income: with an income somebody has already written down for it, otherwise
 * by recording the rest as received now. `created` tells which it was.
 * `closed` means there was nothing left to receive; `no_account` that no account holds the currency.
 */
export function receiveExpectedIncome(
  db: Mon22rDb,
  actor: Actor,
  expectationId: string,
  now: Date,
  details: ReceivedDetails = {},
):
  | { readonly type: "received"; readonly transaction: Transaction; readonly created: boolean }
  | { readonly type: "closed" | "no_account" } {
  const { user } = actor;
  const apply = db.sqlite.transaction(() => {
    const expected = getIncomeExpectation(db, user.id, expectationId);
    const open = expected !== null && (expected.status === "expected" || expected.status === "partial");
    const restMinor = expected === null ? 0 : expected.expectedMinor - expected.receivedMinor;
    if (!open || restMinor <= 0) return { type: "closed" as const };
    const written = findWrittenIncome(db, user, expected, details.amountMinor);
    if (written !== null) {
      updateIncomeExpectation(db, user.id, expected.id, {
        status: "received",
        receivedMinor: expected.receivedMinor + written.amountMinor,
        matchedTransactionId: written.id,
      });
      return { type: "received" as const, transaction: written, created: false };
    }
    const wallet = readWallet(db, user, actor.telegramId);
    const account =
      wallet.accounts.find((item) => item.id === (details.accountId ?? expected.accountId) && !item.archived) ??
      pickAccount(db, user.id, wallet, expected.currency);
    if (account === null) return { type: "no_account" as const };
    const { transaction } = recordEntry(
      db,
      actor,
      {
        accountId: account.id,
        kind: "income",
        amountMinor: details.amountMinor ?? restMinor,
        currency: expected.currency,
        occurredAt: details.occurredAt ?? now.toISOString(),
        description: expected.name,
      },
      now,
    );
    updateIncomeExpectation(db, user.id, expected.id, {
      status: "received",
      receivedMinor: expected.receivedMinor + transaction.amountMinor,
      matchedTransactionId: transaction.id,
    });
    return { type: "received" as const, transaction, created: true };
  });
  return apply();
}

/**
 * An income of the line's own month that was written down for it and counts toward no line yet: it carries the
 * line's name, or is the only one without any. Any other of a similar size is other money, so the line does not
 * take it by itself; the chat offers that with a button.
 */
function findWrittenIncome(
  db: Mon22rDb,
  user: User,
  expected: IncomeExpectation,
  amountMinor?: number,
): Transaction | null {
  const { startInclusive, endExclusive } = monthRange(expected, user.timeZone);
  const rows = listTransactions(db, user.id, {
    fromInclusive: startInclusive.toISOString(),
    toExclusive: endExclusive.toISOString(),
    kinds: ["income", "refund"],
  });
  const fitting = rows.filter(
    (row) =>
      (amountMinor === undefined || row.amountMinor === amountMinor) &&
      !isMatchedToExpectation(db, user.id, row.id) &&
      // The account may differ from the planned one: the person has just said that this money has come.
      matchInflowToExpectation([{ ...expected, accountId: null }], row) !== null,
  );
  const name = plainSalary(expected.name);
  const nameless = fitting.filter((row) => noteKey(row.description) === "");
  return (
    fitting.find((row) => tellsOf(plainSalary(row.description), name)) ??
    (nameless.length === 1 ? nameless[0] : undefined) ??
    null
  );
}

/** What is still to be paid or to come under a name said without an amount: `заплатил аренду`, `пришла зп`. */
export function amountExpected(
  db: Mon22rDb,
  user: User,
  draft: DraftPhrase,
  now: Date,
): { readonly amountMinor: number; readonly currency: string } | null {
  const names = (name: string) => tellsOf(plainSalary(draft.note), plainSalary(name));
  if (draft.type === "expense") {
    const lines = listRegularPaymentLines(db, user.id, monthContaining(now, user.timeZone));
    const due = lines.find(({ status, payment }) => status === "due" && names(payment.name));
    return due?.payment ?? null;
  }
  const line = listOpenExpectations(db, user.id).find(({ name }) => names(name));
  return line === undefined ? null : { amountMinor: line.expectedMinor - line.receivedMinor, currency: line.currency };
}

/** `зп за ноябрь` is the expected `зарплата`. */
export function plainSalary(name: string): string {
  return name.replace(/(?<!\p{L})(?:зп|з\/п|зарплат\p{L}*|получк\p{L}*)(?!\p{L})/giu, "зарплата");
}
