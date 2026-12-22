import type { Category, Transaction } from "@mon22r/domain";

import type { AccountRow, LedgerPersonRow, Suggestion } from "./api";
import { dayKey } from "./format";

/**
 * What the lists of entries are made of: filters, days, transfers shown as one line, and the likely choices
 * for a new entry. No interface here, so all of it is tested directly.
 */

export const NO_CATEGORY = "none";

/** What the entries screen shows. Null means "any"; the category can also be `NO_CATEGORY`. */
export type EntryFilter = {
  readonly categoryId: string | null;
  readonly accountId: string | null;
  readonly personId: number | null;
  readonly day: string | null;
};

export const ANY_ENTRY: EntryFilter = { categoryId: null, accountId: null, personId: null, day: null };

export function isFiltered(filter: EntryFilter): boolean {
  return Object.values(filter).some((value) => value !== null);
}

/** One line of the list: an entry, or a transfer with the side the money arrived on. */
export type EntryLine = { readonly entry: Transaction; readonly arrival: Transaction | null };
export type Spending = { readonly currency: string; readonly minor: number };
export type DayGroup = {
  readonly day: string;
  readonly spent: readonly Spending[];
  readonly lines: readonly EntryLine[];
};

/** An expense or a refund without a category is unfinished; an income or a transfer is fine without one. */
export function needsCategory(entry: Transaction): boolean {
  return entry.categoryId === null && (entry.kind === "expense" || entry.kind === "refund");
}

/** Who wrote an entry. Entries from before the ledger was shared are the owner's. */
export function authorOf(entry: Transaction, people: readonly LedgerPersonRow[]): number | null {
  return entry.createdBy ?? people.find((person) => person.role === "owner")?.telegramId ?? null;
}

export function selectEntries(
  entries: readonly Transaction[],
  filter: EntryFilter,
  search: string,
  people: readonly LedgerPersonRow[],
  timeZone: string,
): readonly Transaction[] {
  // Every word somewhere in the note, in any order: a search through all months answers the same way.
  const words = noteKey(search).split(" ");
  return entries.filter((entry) => {
    if (filter.categoryId === NO_CATEGORY && !needsCategory(entry)) return false;
    if (filter.categoryId !== null && filter.categoryId !== NO_CATEGORY && entry.categoryId !== filter.categoryId) {
      return false;
    }
    if (filter.accountId !== null && entry.accountId !== filter.accountId) return false;
    if (filter.personId !== null && authorOf(entry, people) !== filter.personId) return false;
    if (filter.day !== null && dayKey(entry.occurredAt, timeZone) !== filter.day) return false;
    const note = noteKey(entry.description);
    return words.every((word) => note.includes(word));
  });
}

/** Spending minus refunds per currency, in the order the currencies appear. Transfers and income are not spending. */
export function spentByCurrency(entries: readonly Transaction[]): readonly Spending[] {
  const sums = new Map<string, number>();
  for (const { kind, currency, amountMinor } of entries) {
    if (kind !== "expense" && kind !== "refund") continue;
    sums.set(currency, (sums.get(currency) ?? 0) + (kind === "expense" ? amountMinor : -amountMinor));
  }
  return [...sums].filter(([, minor]) => minor !== 0).map(([currency, minor]) => ({ currency, minor }));
}

/** Newest first, by local day, with both sides of a transfer on one line when both are in the list. */
export function groupByDay(entries: readonly Transaction[], timeZone: string): readonly DayGroup[] {
  const sorted = [...entries].sort(
    (left, right) => right.occurredAt.localeCompare(left.occurredAt) || right.createdAt.localeCompare(left.createdAt),
  );
  const days = new Map<string, Transaction[]>();
  for (const entry of sorted) {
    const day = dayKey(entry.occurredAt, timeZone);
    const items = days.get(day);
    if (items === undefined) days.set(day, [entry]);
    else items.push(entry);
  }
  return [...days].map(([day, items]) => ({ day, spent: spentByCurrency(items), lines: joinTransfers(items) }));
}

function joinTransfers(entries: readonly Transaction[]): readonly EntryLine[] {
  const legs = (group: string) => entries.filter((entry) => entry.transferGroupId === group);
  return entries.flatMap((entry): readonly EntryLine[] => {
    if (entry.transferGroupId === null) return [{ entry, arrival: null }];
    const pair = legs(entry.transferGroupId);
    if (pair.length < 2) return [{ entry, arrival: null }];
    // The line belongs to the side the money left; the other side is part of it.
    if (entry.direction === "inflow") return [];
    return [{ entry, arrival: pair.find((leg) => leg.direction === "inflow") ?? null }];
  });
}

/** What the filter sheet offers, with how many entries each choice has. Only what the entries really contain. */
export function filterCounts(entries: readonly Transaction[], people: readonly LedgerPersonRow[]) {
  const categories = new Map<string, number>();
  const accounts = new Map<string, number>();
  const authors = new Map<number, number>();
  const add = <K>(counts: Map<K, number>, key: K) => counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const entry of entries) {
    if (needsCategory(entry)) add(categories, NO_CATEGORY);
    else if (entry.categoryId !== null) add(categories, entry.categoryId);
    add(accounts, entry.accountId);
    const author = authorOf(entry, people);
    if (author !== null) add(authors, author);
  }
  return { categories, accounts, authors };
}

export function categoryName(categories: readonly Category[], id: string | null): string {
  if (id === null || id === NO_CATEGORY) return "без категории";
  return categories.find((category) => category.id === id)?.name ?? "категория";
}

export function accountName(accounts: readonly AccountRow[], id: string | null): string {
  if (id === null) return "обычный счёт";
  return accounts.find((account) => account.id === id)?.name ?? "счёт";
}

/** The account with its currency, unless the name says it already or there is only one currency to have. */
export function accountLabel(account: AccountRow, accounts: readonly AccountRow[]): string {
  const several = accounts.some((other) => other.currency !== account.currency);
  return several && !account.name.toUpperCase().includes(account.currency)
    ? `${account.name} · ${account.currency}`
    : account.name;
}

/** How a person is called: `вы`, their name, or their place in the ledger when Telegram told no name. */
export function personName(people: readonly LedgerPersonRow[], id: number | null, selfId: number): string {
  if (id === selfId) return "вы";
  const person = people.find((item) => item.telegramId === id);
  return person?.name || (person?.role === "owner" ? "владелец" : "участник");
}

export function entryTitle(entry: Transaction): string {
  const description = entry.description.trim();
  if (description !== "") return description;
  if (entry.kind === "expense") return "Расход";
  if (entry.kind === "income") return "Доход";
  return entry.kind === "refund" ? "Возврат" : "Перевод";
}

/** A transfer nobody commented carries the names of its accounts, as `Карта → Наличные`. */
export function transferNote(description: string): string {
  return description.includes(" → ") ? "" : description;
}

export function byName(left: { readonly name: string }, right: { readonly name: string }): number {
  return left.name.localeCompare(right.name, "ru");
}

/** Accounts that take new entries: this person's default first, then the busiest. */
export function openAccounts(accounts: readonly AccountRow[], defaultAccountId: string | null): readonly AccountRow[] {
  const first = (account: AccountRow) => Number(account.id === defaultAccountId);
  return accounts
    .filter((account) => !account.archived)
    .sort((left, right) => first(right) - first(left) || right.entries - left.entries || byName(left, right));
}

/** Where money in `currency` usually goes: the default account when it holds that currency, else the busiest one. */
export function usualAccount(
  accounts: readonly AccountRow[],
  defaultAccountId: string | null,
  currency: string,
): AccountRow | null {
  return openAccounts(accounts, defaultAccountId).find((account) => account.currency === currency) ?? null;
}

/** The account a new entry starts with. */
export function firstAccount(
  accounts: readonly AccountRow[],
  defaultAccountId: string | null,
  homeCurrency: string,
): AccountRow | null {
  const open = openAccounts(accounts, defaultAccountId);
  const chosen = open.find((account) => account.id === defaultAccountId);
  return chosen ?? usualAccount(accounts, null, homeCurrency) ?? open[0] ?? null;
}

export type AccountGroup = {
  readonly currency: string;
  readonly accounts: readonly AccountRow[];
  /** What the currency adds up to. Null unless every account in it has a stated balance. */
  readonly totalMinor: number | null;
};

/** Accounts in use by currency, the default account's currency first, and the archived ones apart. */
export function groupAccounts(
  accounts: readonly AccountRow[],
  defaultAccountId: string | null,
): { readonly groups: readonly AccountGroup[]; readonly archived: readonly AccountRow[] } {
  const byCurrency = new Map<string, AccountRow[]>();
  for (const account of openAccounts(accounts, defaultAccountId)) {
    const group = byCurrency.get(account.currency);
    if (group === undefined) byCurrency.set(account.currency, [account]);
    else group.push(account);
  }
  const total = (sum: number | null, account: AccountRow) =>
    sum === null || account.balanceMinor === null ? null : sum + account.balanceMinor;
  return {
    groups: [...byCurrency].map(([currency, group]) => ({
      currency,
      accounts: group,
      totalMinor: group.reduce<number | null>(total, 0),
    })),
    archived: accounts.filter((account) => account.archived).sort(byName),
  };
}

/** Categories in the order they are likely to be needed, and how many of them this person really uses. */
export function rankCategories(
  categories: readonly Category[],
  suggestions: readonly Suggestion[],
  kind: Suggestion["kind"],
): { readonly ordered: readonly Category[]; readonly likely: number } {
  const uses = new Map<string, number>();
  for (const suggestion of suggestions) {
    if (suggestion.kind !== kind || suggestion.categoryId === null) continue;
    uses.set(suggestion.categoryId, (uses.get(suggestion.categoryId) ?? 0) + suggestion.uses);
  }
  const score = (category: Category) => uses.get(category.id) ?? 0;
  const ordered = [...categories].sort((left, right) => score(right) - score(left) || byName(left, right));
  return { ordered, likely: ordered.filter((category) => score(category) > 0).length };
}

/** Frequent entries of this kind that go with what is typed so far. All of them once one is taken, to change it. */
export function matchSuggestions(
  suggestions: readonly Suggestion[],
  kind: Suggestion["kind"],
  note: string,
): readonly Suggestion[] {
  const needle = sameNote(suggestions, kind, note) === undefined ? noteKey(note) : "";
  return suggestions.filter((item) => item.kind === kind && noteKey(item.description).includes(needle));
}

/** The frequent entry with exactly this note, whose category and account are the likely ones. */
export function sameNote(
  suggestions: readonly Suggestion[],
  kind: Suggestion["kind"],
  note: string,
): Suggestion | undefined {
  const key = noteKey(note);
  return key === "" ? undefined : suggestions.find((item) => item.kind === kind && noteKey(item.description) === key);
}

/** Notes are compared the way the server compares them: without case and extra spaces. */
function noteKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}
