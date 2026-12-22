import {
  getTransferLegs,
  type LedgerPerson,
  listAccounts,
  listCategories,
  listFxRates,
  listTransactions,
  type Mon22rDb,
} from "@mon22r/db";
import type { CalendarMonth, CategorySpend, CurrencyTotals, Money, Transaction, User } from "@mon22r/domain";
import { InlineKeyboard } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";

import { type Action, callbackData } from "../callbacks.js";
import { esc, screens } from "../copy.js";
import { dayRange } from "../days.js";
import { clip, formatMinor, formatMoney, formatSigned, NAME_LENGTH, transferLine } from "../format.js";
import { estimateOrNull } from "../month-view.js";
import type { View } from "../view.js";
import { capitalize } from "./labels.js";

export { clip, NAME_LENGTH };

/** Telegram refuses a longer message. */
const MESSAGE_LIMIT = 4096;
const NOTE_LENGTH = 40;
const BUTTON_LENGTH = 32;
const TOP_CATEGORIES = 4;

/** Buttons that could not be made are null and disappear, and so does a row left empty. */
export type ButtonRow = readonly (InlineKeyboardButton | null)[];

/**
 * Puts a message together: blocks are separated by an empty line, and empty blocks disappear.
 * Every line closes its own tags, so a message that is still too long can lose whole lines from its end.
 */
export function screen(blocks: readonly (readonly string[])[], rows: readonly ButtonRow[] = []): View {
  const text = blocks
    .filter((block) => block.length > 0)
    .map((block) => block.join("\n"))
    .join("\n\n");
  const buttons = rows.map((row) => row.filter((item) => item !== null)).filter((row) => row.length > 0);
  return { text: fit(text), keyboard: buttons.length === 0 ? undefined : InlineKeyboard.from(buttons) };
}

export function title(plain: string): string {
  return `<b>${esc(plain)}</b>`;
}

export function button(
  label: string,
  action: Action,
  ids: readonly string[] = [],
  argument?: string,
): InlineKeyboardButton | null {
  const data = callbackData(action, ids, argument);
  return data === null ? null : InlineKeyboard.text(clip(label, BUTTON_LENGTH), data);
}

/** `a, b и c`. The items are HTML. */
export function joinList(items: readonly string[]): string {
  const last = items.at(-1) ?? "";
  return items.length < 2 ? last : `${items.slice(0, -1).join(", ")}${screens.and}${last}`;
}

/** At most `max` lines; the rest is counted. */
export function capped(lines: readonly string[], max: number): readonly string[] {
  return lines.length <= max ? lines : [...lines.slice(0, max), screens.more(lines.length - max)];
}

export function personName(person: LedgerPerson): string {
  if (person.name !== "") return clip(person.name);
  return person.role === "owner" ? screens.ownerRole : screens.memberRole;
}

/** `2026-11`, the way buttons carry a month. */
export function monthKey(month: CalendarMonth): string {
  return `${String(month.year).padStart(4, "0")}-${String(month.month).padStart(2, "0")}`;
}

export function shiftMonth(month: CalendarMonth, count: number): CalendarMonth {
  const index = month.year * 12 + month.month - 1 + count;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/** Entries of the local days `from`..`to`, newest first. */
export function entriesBetween(db: Mon22rDb, user: User, from: string, to: string): readonly Transaction[] {
  return listTransactions(db, user.id, dayRange(from, to, user.timeZone));
}

/** The two rows of a transfer are one entry for a person. Keeps the first row of each. */
export function distinctEntries(rows: readonly Transaction[]): readonly Transaction[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (row.transferGroupId === null) return true;
    if (seen.has(row.transferGroupId)) return false;
    seen.add(row.transferGroupId);
    return true;
  });
}

export type Names = {
  /** Plain and clipped. */
  readonly account: (id: string) => string;
  readonly category: (id: string | null) => string;
};

export function readNames(db: Mon22rDb, userId: string): Names {
  const accounts = new Map(listAccounts(db, userId).map((item) => [item.id, clip(item.name)]));
  const categories = new Map(listCategories(db, userId).map((item) => [item.id, clip(item.name)]));
  return {
    account: (id) => accounts.get(id) ?? screens.unnamedAccount,
    category: (id) => (id === null ? screens.noCategory : (categories.get(id) ?? screens.unnamedCategory)),
  };
}

/** `−350 RSD · кофе · Еда`, escaped. An entry with neither a note nor a category names its account. */
export function entryText(db: Mon22rDb, names: Names, entry: Transaction): string {
  const legs = entry.kind === "transfer" ? getTransferLegs(db, entry.userId, entry.id) : null;
  if (legs !== null) return transferLine(...legs, names.account(legs[0].accountId), names.account(legs[1].accountId));
  const about: string[] = [];
  const note = clip(entry.description, NOTE_LENGTH);
  if (note !== "") about.push(note);
  if (entry.kind === "refund") about.push(screens.refund);
  if (entry.categoryId !== null) about.push(names.category(entry.categoryId));
  if (about.length === 0) about.push(names.account(entry.accountId));
  return esc([formatSigned(entry), ...about].join(" · "));
}

/** Rows of a list in one order everywhere: the home currency first, then by code. */
export function homeFirst<Row extends { readonly currency: string }>(rows: readonly Row[], user: User): readonly Row[] {
  const rank = (row: Row) => (row.currency === user.homeCurrency ? 0 : 1);
  return [...rows].sort((left, right) => rank(left) - rank(right) || left.currency.localeCompare(right.currency));
}

/** `Расходы <b>4 200 RSD</b> · доходы 5 000 RSD`: the first figure is the one to see. */
export function flowLine(totals: CurrencyTotals): string {
  const flows: string[] = [];
  const amount = (minor: number) => {
    const money = formatMoney(minor, totals.currency);
    return flows.length === 0 ? `<b>${money}</b>` : money;
  };
  if (totals.expenseMinor !== 0 || totals.incomeMinor === 0) flows.push(screens.expenses(amount(totals.expenseMinor)));
  if (totals.incomeMinor !== 0) flows.push(screens.incomes(amount(totals.incomeMinor)));
  return capitalize(flows.join(" · "));
}

/** The largest categories of one currency on one line, as in the month summary. */
export function topCategories(spend: readonly CategorySpend[], currency: string, names: Names): readonly string[] {
  const rows = spend
    .filter((row) => row.currency === currency && row.spentMinor > 0)
    .sort((left, right) => right.spentMinor - left.spentMinor)
    .slice(0, TOP_CATEGORIES)
    .map((row) => `${esc(names.category(row.categoryId))} ${formatMinor(row.spentMinor, currency)}`);
  return rows.length === 0 ? [] : [rows.join(" · ")];
}

/** Several currencies in the home one, as a labelled estimate. Nothing with one currency or without a rate. */
export function estimateLine(
  db: Mon22rDb,
  user: User,
  parts: readonly Money[],
  label: string = screens.total,
): readonly string[] {
  if (parts.length < 2) return [];
  const estimate = estimateOrNull(parts, user.homeCurrency, listFxRates(db));
  return estimate === null
    ? []
    : [screens.estimate(label, formatMoney(estimate.minor, estimate.currency), estimate.asOf)];
}

/** Drops whole lines from the end of a message that is too long. */
export function fit(text: string): string {
  if (text.length <= MESSAGE_LIMIT) return text;
  const kept: string[] = [];
  let length = 1;
  for (const line of text.split("\n")) {
    length += line.length + 1;
    if (length > MESSAGE_LIMIT) break;
    kept.push(line);
  }
  return [...kept, "…"].join("\n");
}
