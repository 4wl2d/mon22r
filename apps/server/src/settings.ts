import {
  deleteRegularPayment,
  listAccounts,
  listCategories,
  listCategoryLimits,
  listIncomePlans,
  listRegularPayments,
  type Mon22rDb,
  setCategoryLimit,
  updateAccount,
  updateRegularPayment,
} from "@mon22r/db";
import { type CalendarMonth, type IncomePlan, noteKey, type RegularPayment } from "@mon22r/domain";

import type { CaptureResult } from "./capture.js";
import { settingNames } from "./copy.js";
import type { Reading } from "./intents.js";
import { openMonths, restorePlan, stopPlan } from "./plans.js";

/** What a message can change besides entries. */
export type Setting = Extract<CaptureResult, { type: "limit" | "plan" | "regular" | "balance" }>;

type Value =
  | { readonly type: "limit"; readonly categoryId: string; readonly currency: string; readonly amountMinor: number }
  | { readonly type: "balance"; readonly accountId: string; readonly openingMinor: number }
  | { readonly type: "regular"; readonly payment: RegularPayment }
  | { readonly type: "plan"; readonly plan: IncomePlan; readonly months: readonly CalendarMonth[] };

/** One of these things before a message changed it and after. Null where it was not there. */
export type Change = {
  readonly key: string;
  readonly name: string;
  readonly before: Value | null;
  readonly after: Value | null;
};

/** What one line of a message set up, and the way back. */
export type SettingLine = { readonly result: Setting; readonly changes: readonly Change[] };

export function isSetting(result: CaptureResult): result is Setting {
  return isSettingType(result.type);
}

/** The same for a line that was read and not applied. */
export function asksForSetting(reading: Reading | null | undefined): boolean {
  return reading != null && isSettingType(reading.type);
}

function isSettingType(type: string): boolean {
  return type === "limit" || type === "plan" || type === "regular" || type === "balance";
}

/** Applies something and tells what that did to the limits, plans, regular payments and balances of a ledger. */
export function trackChanges<Result>(
  db: Mon22rDb,
  userId: string,
  apply: () => Result,
): { readonly result: Result; readonly changes: readonly Change[] } {
  const before = readValues(db, userId);
  const result = apply();
  const after = readValues(db, userId);
  const changes: Change[] = [];
  for (const [key, { name, value }] of new Map([...before, ...after])) {
    const change = { key, name, before: before.get(key)?.value ?? null, after: after.has(key) ? value : null };
    if (!isSame(change.before, change.after)) changes.push(change);
  }
  return { result, changes };
}

/**
 * Puts things back the way they were. What was changed again since then is left alone.
 * Returns the names of both, and the changes that are still to be taken back.
 */
export function takeBack(
  db: Mon22rDb,
  userId: string,
  changes: readonly Change[],
): { readonly undone: readonly string[]; readonly kept: readonly string[]; readonly left: readonly Change[] } {
  const left: Change[] = [];
  const undone = new Set<string>();
  const kept = new Set<string>();
  const apply = db.sqlite.transaction(() => {
    const current = new Map([...readValues(db, userId)].map(([key, { value }]) => [key, value] as const));
    for (const change of [...changes].reverse()) {
      const isUntouched = isSame(current.get(change.key) ?? null, change.after);
      if (isUntouched) {
        restore(db, userId, change);
        if (change.before === null) current.delete(change.key);
        else current.set(change.key, change.before);
      } else left.unshift(change);
      (isUntouched ? undone : kept).add(change.name);
    }
  });
  apply();
  return { undone: [...undone], kept: [...kept], left };
}

/**
 * What a line has changed after it was changed itself: the way back leads to before the message.
 * `left` is what the line had set and does not mention any more.
 */
export function joinChanges(
  earlier: readonly Change[],
  later: readonly Change[],
): { readonly changes: readonly Change[]; readonly left: readonly Change[] } {
  const changes = later.map((change) => {
    const first = earlier.find(({ key }) => key === change.key);
    return first !== undefined && isSame(first.after, change.before) ? { ...change, before: first.before } : change;
  });
  return {
    changes: changes.filter(({ before, after }) => !isSame(before, after)),
    left: earlier.filter(({ key }) => !later.some((change) => change.key === key)),
  };
}

/** True while the ledger still holds what this line asked for. */
export function isInForce(db: Mon22rDb, userId: string, reading: Reading | null | undefined): boolean {
  switch (reading?.type) {
    case "limit":
      return [...readValues(db, userId).values()].some(
        ({ name, value }) =>
          value.type === "limit" &&
          value.amountMinor === reading.amountMinor &&
          noteKey(name) === noteKey(settingNames.limit(reading.categoryName)),
      );
    case "plan":
      return listIncomePlans(db, userId).some(
        (plan) =>
          plan.active && plan.amountMinor === reading.amountMinor && noteKey(plan.name) === noteKey(reading.name),
      );
    case "regular":
      return listRegularPayments(db, userId).some(
        (payment) =>
          payment.active &&
          payment.amountMinor === reading.amountMinor &&
          noteKey(payment.name) === noteKey(reading.name),
      );
    case "balance":
      return listAccounts(db, userId).some(({ id, openingMinor }) => id === reading.accountId && openingMinor !== null);
    default:
      return false;
  }
}

function readValues(
  db: Mon22rDb,
  userId: string,
): ReadonlyMap<string, { readonly name: string; readonly value: Value }> {
  const categories = new Map(listCategories(db, userId).map(({ id, name }) => [id, name]));
  const values = new Map<string, { readonly name: string; readonly value: Value }>();
  for (const { categoryId, currency, amountMinor } of listCategoryLimits(db, userId)) {
    const name = settingNames.limit(categories.get(categoryId) ?? "");
    values.set(`limit:${categoryId}:${currency}`, {
      name,
      value: { type: "limit", categoryId, currency, amountMinor },
    });
  }
  for (const { id, name, openingMinor } of listAccounts(db, userId)) {
    if (openingMinor === null) continue;
    const value = { type: "balance", accountId: id, openingMinor } as const;
    values.set(`balance:${id}`, { name: settingNames.balance(name), value });
  }
  for (const payment of listRegularPayments(db, userId)) {
    const name = settingNames.regular(payment.name);
    values.set(`regular:${payment.id}`, { name, value: { type: "regular", payment } });
  }
  const months = openMonths(db, userId);
  for (const plan of listIncomePlans(db, userId)) {
    if (!plan.active) continue;
    const value = { type: "plan", plan, months: months.get(plan.id) ?? [] } as const;
    values.set(`plan:${plan.id}`, { name: settingNames.plan(plan.name), value });
  }
  return values;
}

function restore(db: Mon22rDb, userId: string, { before, after }: Change): void {
  const value = before ?? after;
  switch (value?.type) {
    case "limit":
      setCategoryLimit(db, userId, { ...value, amountMinor: before === null ? null : value.amountMinor });
      return;
    case "balance":
      updateAccount(db, userId, value.accountId, { openingMinor: before === null ? null : value.openingMinor });
      return;
    case "regular":
      if (before === null) deleteRegularPayment(db, userId, value.payment.id);
      else updateRegularPayment(db, userId, value.payment.id, value.payment);
      return;
    case "plan": {
      const { plan, months } = value;
      if (before === null) stopPlan(db, userId, plan.id, { year: plan.startYear, month: plan.startMonth });
      else restorePlan(db, userId, plan, months);
    }
  }
}

/** The months a plan has lines in follow from the plan and from what has been looked at, so they are no change. */
function isSame(left: Value | null, right: Value | null): boolean {
  const plain = (value: Value | null) => JSON.stringify(value?.type === "plan" ? value.plan : value);
  return plain(left) === plain(right);
}
