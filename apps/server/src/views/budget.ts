import {
  getTransaction,
  getUser,
  listCategories,
  listCategoriesByUse,
  listCategoryLimits,
  listIncomeExpectations,
  listRegularPaymentLines,
  listTransactions,
  type Mon22rDb,
} from "@mon22r/db";
import {
  type CalendarMonth,
  type CategoryLimit,
  monthContaining,
  spendByCategory,
  type Transaction,
  type User,
} from "@mon22r/domain";

import { action } from "../callbacks.js";
import { esc, inMonthLabel, screenButtons, screens } from "../copy.js";
import { dayOf, dayRange, localDay, monthDays } from "../days.js";
import { formatMinor, formatMoney } from "../format.js";
import { materializeApplicable } from "../plans.js";
import type { Actor, View } from "../view.js";
import { dateLabel, monthTitle } from "./labels.js";
import {
  button,
  capped,
  clip,
  homeFirst,
  joinList,
  monthKey,
  NAME_LENGTH,
  screen,
  shiftMonth,
  title,
} from "./shared.js";

const BAR_CELLS = 10;
const LIMITS_SHOWN = 9;
const PLANS_SHOWN = 16;
const PLAN_BUTTONS = 8;

export type LimitUse = {
  readonly limit: CategoryLimit;
  /** Plain and clipped. */
  readonly name: string;
  readonly spentMinor: number;
};

/** What each limit has left in a month, the most used one first. */
export function readLimitUse(db: Mon22rDb, user: User, month: CalendarMonth): readonly LimitUse[] {
  const limits = listCategoryLimits(db, user.id);
  if (limits.length === 0) return [];
  const { from, to } = monthDays(month);
  const spend = spendByCategory(listTransactions(db, user.id, dayRange(from, to, user.timeZone)));
  const names = new Map(listCategories(db, user.id).map((category) => [category.id, category.name]));
  return limits
    .map((limit) => ({
      limit,
      name: clip(names.get(limit.categoryId) ?? screens.unnamedCategory),
      spentMinor:
        spend.find((row) => row.categoryId === limit.categoryId && row.currency === limit.currency)?.spentMinor ?? 0,
    }))
    .sort((left, right) => usedShare(right) - usedShare(left));
}

/** `Еда: осталось 2 500 из 30 000 RSD` or `Еда: лимит превышен на 500 RSD`, escaped. */
export function limitText(use: LimitUse): string {
  const { amountMinor, currency } = use.limit;
  const left = amountMinor - use.spentMinor;
  return left < 0
    ? screens.limitOver(use.name, formatMoney(-left, currency))
    : screens.limitLeft(use.name, formatMinor(left, currency), formatMoney(amountMinor, currency));
}

/** `█████████░ потрачено 27 500`. The last cell fills only when nothing is left. */
export function limitBar(use: LimitUse): string {
  const filled = Math.min(BAR_CELLS, Math.max(0, Math.floor(usedShare(use) * BAR_CELLS)));
  const bar = "█".repeat(filled) + "░".repeat(BAR_CELLS - filled);
  return screens.limitUsed(bar, formatMinor(use.spentMinor, use.limit.currency));
}

export function limitsView(db: Mon22rDb, actor: Actor, now: Date): View {
  const { user } = actor;
  const month = monthContaining(now, user.timeZone);
  const heading = title(screens.limitsOf(monthTitle(month, localDay(now, user.timeZone))));
  const uses = readLimitUse(db, user, month);
  if (uses.length === 0) {
    const usual = listCategoriesByUse(db, user.id, now).find((category) => category.name.length <= NAME_LENGTH);
    return screen([[heading, screens.limitsEmpty(usual?.name ?? "кафе")]]);
  }
  const shown = uses.slice(0, LIMITS_SHOWN).map((use) => [limitText(use), limitBar(use)]);
  const rest = uses.length - shown.length;
  return screen([[heading], shown.flat(), rest > 0 ? [screens.more(rest)] : []]);
}

/**
 * One escaped line for the confirmation of an entry: what is left of its category's limit.
 * Null when the entry does not count toward any. An entry written into another month names that month.
 */
export function limitLine(db: Mon22rDb, userId: string, transaction: Transaction): string | null {
  if (transaction.categoryId === null || (transaction.kind !== "expense" && transaction.kind !== "refund")) return null;
  const isAbout = (limit: CategoryLimit) =>
    limit.categoryId === transaction.categoryId && limit.currency === transaction.currency;
  const user = getUser(db, userId);
  // Most entries have no limit, so the month is read only for those that do.
  if (user === null || !listCategoryLimits(db, userId).some(isAbout)) return null;
  const month = monthContaining(new Date(transaction.occurredAt), user.timeZone);
  const use = readLimitUse(db, user, month).find((item) => isAbout(item.limit));
  if (use === undefined) return null;
  const written = monthContaining(new Date(transaction.createdAt), user.timeZone);
  const isOtherMonth = monthKey(written) !== monthKey(month);
  return limitText(isOtherMonth ? { ...use, name: `${use.name} ${inMonthLabel(month.month)}` } : use);
}

/** One line of a month's plans: a regular payment or an income that is expected. */
export type Planned = {
  readonly kind: "payment" | "income";
  /** The payment's id, or the id of the expected income. */
  readonly id: string;
  readonly name: string;
  readonly day: number;
  /** What was planned, or for a payment that is made, what was really paid. */
  readonly currency: string;
  readonly amountMinor: number;
  /** What has already come of an income. */
  readonly receivedMinor: number;
  readonly state: "open" | "done" | "skipped";
};

/** Payments and expected income of a month in the order of their days. Opens the month's income lines when needed. */
export function readPlanned(db: Mon22rDb, userId: string, month: CalendarMonth): readonly Planned[] {
  materializeApplicable(db, userId, month);
  const payments = listRegularPaymentLines(db, userId, month).map((line): Planned => {
    const paid = line.transactionId === null ? null : getTransaction(db, userId, line.transactionId);
    const { currency, amountMinor } = paid ?? line.payment;
    return {
      kind: "payment",
      id: line.payment.id,
      name: line.payment.name,
      day: line.dayOfMonth,
      currency,
      amountMinor,
      receivedMinor: 0,
      state: line.status === "due" ? "open" : line.status === "recorded" ? "done" : "skipped",
    };
  });
  const incomes = listIncomeExpectations(db, userId, month).map(
    (line): Planned => ({
      kind: "income",
      id: line.id,
      name: line.name,
      day: line.dayOfMonth,
      currency: line.currency,
      amountMinor: line.expectedMinor,
      receivedMinor: line.receivedMinor,
      state: line.status === "received" ? "done" : line.status === "skipped" ? "skipped" : "open",
    }),
  );
  return [...payments, ...incomes].sort((left, right) => left.day - right.day);
}

/**
 * `15 ноября · Аренда · −45 000 RSD`, escaped. An income that came in part shows what is still missing, and one that
 * has come shows what came.
 */
export function plannedText(item: Planned, month: CalendarMonth, today: string): string {
  const came = item.state === "done" && item.receivedMinor > 0 ? item.receivedMinor : item.amountMinor;
  const amount = item.state === "open" ? Math.max(0, item.amountMinor - item.receivedMinor) : came;
  const sign = item.kind === "payment" ? "−" : "+";
  const date = dateLabel(dayOf(month.year, month.month, item.day), today);
  return esc([date, clip(item.name), `${sign}${formatMoney(amount, item.currency)}`].join(" · "));
}

/** Everything planned for a month with what became of it, and buttons to settle what is open. */
export function plansView(db: Mon22rDb, actor: Actor, month: CalendarMonth, now: Date): View {
  const { user } = actor;
  const today = localDay(now, user.timeZone);
  const items = readPlanned(db, user.id, month);
  const open = items.filter((item) => item.state === "open");
  // A later month is only for looking ahead.
  const isAhead = monthKey(month) > today.slice(0, 7);
  const heading = title(screens.plansOf(monthTitle(month, today)));
  const lines = items.map((item) => `${plannedText(item, month, today)} · ${plannedState(item, month, today)}`);
  return screen(
    items.length === 0
      ? [[heading, screens.plansEmpty]]
      : [[heading, ...leftToPay(open, user)], capped(lines, PLANS_SHOWN)],
    [
      ...(isAhead ? [] : open.slice(0, PLAN_BUTTONS).map((item) => [settleButton(item, month)])),
      [
        monthButton(screenButtons.back, shiftMonth(month, -1), today),
        monthButton(screenButtons.forward, shiftMonth(month, 1), today),
      ],
    ],
  );
}

function plannedState(item: Planned, month: CalendarMonth, today: string): string {
  if (item.state === "skipped") return screens.skipped;
  if (item.state === "done") return item.kind === "payment" ? screens.paid : screens.arrived;
  if (item.receivedMinor > 0) return screens.arrivedPartly(formatMoney(item.receivedMinor, item.currency));
  if (dayOf(month.year, month.month, item.day) > today) return screens.ahead;
  return item.kind === "payment" ? screens.notPaid : screens.notArrived;
}

function leftToPay(open: readonly Planned[], user: User): readonly string[] {
  const left = new Map<string, number>();
  for (const item of open) {
    if (item.kind === "payment") left.set(item.currency, (left.get(item.currency) ?? 0) + item.amountMinor);
  }
  const rows = homeFirst(
    [...left].map(([currency, minor]) => ({ currency, minor })),
    user,
  );
  return rows.length === 0
    ? []
    : [screens.leftToPay(joinList(rows.map((row) => `<b>${formatMoney(row.minor, row.currency)}</b>`)))];
}

function settleButton(item: Planned, month: CalendarMonth) {
  return item.kind === "payment"
    ? button(screenButtons.paidFor(item.name), action.payRegular, [item.id], monthKey(month))
    : button(screenButtons.arrivedFor(item.name), action.incomeArrived, [item.id]);
}

function monthButton(arrow: (label: string) => string, month: CalendarMonth, today: string) {
  return button(arrow(monthTitle(month, today)), action.plans, [], monthKey(month));
}

function usedShare(use: LimitUse): number {
  return use.spentMinor / use.limit.amountMinor;
}
