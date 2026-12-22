import { listCategories, listFxRates, listTransactions, type Mon22rDb } from "@mon22r/db";
import {
  type FxRate,
  minorExponent,
  monthContaining,
  type Transaction,
  totalsByCurrency,
  type User,
} from "@mon22r/domain";

import { entryCount, esc, screens } from "../copy.js";
import { dayRange, localDay, monthDays } from "../days.js";
import { formatMinor, formatMoney } from "../format.js";
import type { EntryList, Period, QuestionPhrase } from "../intents.js";
import { estimateOrNull } from "../month-view.js";
import type { Actor, View } from "../view.js";
import { accountLabel, datedEntry, periodButton, topicsOf } from "./asked.js";
import { openButtons } from "./entries.js";
import { capitalize, whenLabel } from "./labels.js";
import { type ButtonRow, clip, distinctEntries, flowLine, homeFirst, readNames, screen } from "./shared.js";

/** As many as there are buttons for. */
const SHOWN = 10;
const CATEGORIES_SHOWN = 20;

type Listing = QuestionPhrase & { readonly list: EntryList };

/** The entries themselves, or what they come to by category: `траты больше 5000`, `топ 5 трат`, `за что списали 990`. */
export function listAnswer(db: Mon22rDb, actor: Actor, question: Listing, now: Date): View {
  const { list } = question;
  const month: Period = { unit: "month", ...monthDays(monthContaining(now, actor.user.timeZone)) };
  if (list.by === "category")
    return categoriesAnswer(db, actor, { ...question, period: question.period ?? month }, now);
  // The largest of all time would never change, while an amount is looked for wherever it is.
  const period = question.period ?? (list.by === "latest" ? null : month);
  return entriesAnswer(db, actor, { ...question, period }, list.by, now);
}

function entriesAnswer(
  db: Mon22rDb,
  actor: Actor,
  question: Listing,
  by: Exclude<EntryList["by"], "category">,
  now: Date,
): View {
  const { user } = actor;
  const { list, period } = question;
  const today = localDay(now, user.timeZone);
  const names = readNames(db, user.id);
  const { heading, entries, isPartial } = asked(db, user, question, by, today);
  const partial = isPartial ? [screens.notCompared] : [];
  const buttons: ButtonRow[] = period === null ? [] : [[periodButton(period, today)]];
  const lined = (rows: readonly Transaction[]) =>
    rows.map((entry, index) => `${index + 1}. ${datedEntry(db, names, entry, user, today)}`);
  if (entries.length === 0) {
    // `кому я перевёл 5000 вчера` may have been the day before, or money that came.
    const { from, to, currency } = list;
    const anywhere = {
      type: "question",
      about: "moved",
      subject: null,
      period: null,
      list: { by, from, to, currency },
    } as const;
    const same = isExact(list) ? asked(db, user, anywhere, by, today).entries.slice(0, SHOWN) : [];
    const elsewhere = question.subject === null || period === null ? null : screens.tryFinding(clip(question.subject));
    // The example is no news to somebody who has just asked about a period or `больше 5000`.
    const isExampleNew = period === null && (isExact(list) || (from === undefined && to === undefined));
    const advice = elsewhere ?? (isExampleNew ? screens.tryList : screens.seeLatest);
    const hint = same.length > 0 ? [screens.sameAmount, ...lined(same)] : [advice];
    return screen([[screens.notFound(heading), ...partial], hint], [...openButtons(same), ...buttons]);
  }
  const worth = worthIn(user.homeCurrency, listFxRates(db));
  const sign = by === "largest" ? 1 : -1;
  // What cannot be converted goes last.
  const place = (entry: Transaction) => sign * (worth(entry) ?? -sign * Number.MAX_SAFE_INTEGER);
  const sorted = by === "latest" ? entries : [...entries].sort((left, right) => place(right) - place(left));
  const shown = sorted.slice(0, Math.min(list.count ?? SHOWN, SHOWN));
  const isWhole = by === "latest" && list.count === undefined;
  const isCut = entries.length > SHOWN && (list.count ?? (isWhole ? entries.length : 0)) > SHOWN;
  const totals =
    isWhole && entries.length > 1 && !isExact(list) ? homeFirst(totalsByCurrency(entries), user).map(flowLine) : [];
  return screen(
    [
      [`<b>${heading}</b>${isWhole ? ` · ${entryCount(entries.length)}` : ""}`, ...totals],
      lined(shown),
      [...(isCut ? [(by === "latest" ? screens.findNewest : screens.findFirst)(SHOWN)] : []), ...partial],
    ],
    [...openButtons(shown), ...buttons],
  );
}

/** The entries a question is about, newest first, and how to call them. */
function asked(
  db: Mon22rDb,
  user: User,
  question: Listing,
  by: Exclude<EntryList["by"], "category">,
  today: string,
): {
  readonly heading: string;
  readonly entries: readonly Transaction[];
  /** Entries in other currencies that could not be compared with the amount. */
  readonly isPartial: boolean;
} {
  const { about, list, period, accountId } = question;
  const range = period === null ? {} : dayRange(period.from, period.to, user.timeZone);
  const worth = worthIn(list.currency ?? user.homeCurrency, listFxRates(db));
  const moved = listTransactions(db, user.id, { ...range, accountId }).filter((entry) =>
    wentThatWay(entry, about, isExact(list)),
  );
  const rows = moved.filter((entry) => fits(entry, list, worth));
  const topics = topicsOf(db, user.id, question);
  // An exact amount says enough when the words around it are not in the note.
  const topic = topics.find((item) => rows.some(item.includes)) ?? (isExact(list) ? undefined : topics[0]);
  const account =
    accountId === undefined ? "" : accountLabel(readNames(db, user.id).account(accountId), about === "spent");
  const kinds = screens.listed[by === "latest" && list.count !== undefined ? "newest" : by];
  const parts = [
    kinds[about === "balance" || about === "limit" ? "moved" : about],
    topic?.label ?? "",
    amountLabel(list, user),
    account,
    period === null ? "" : whenLabel(period, today),
  ];
  const isMeant = topic?.includes ?? (() => true);
  const compares = !isExact(list) && (by !== "latest" || list.from !== undefined || list.to !== undefined);
  return {
    heading: capitalize(parts.filter((part) => part !== "").join(" ")),
    entries: distinctEntries(rows.filter(isMeant)),
    isPartial: compares && moved.some((entry) => isMeant(entry) && worth(entry) === null),
  };
}

function isExact({ from, to }: EntryList): boolean {
  return from !== undefined && from === to;
}

/** A question about one amount also means a transfer: `кому я перевёл 5000`. */
function wentThatWay(entry: Transaction, about: QuestionPhrase["about"], exact: boolean): boolean {
  switch (about) {
    case "spent":
      return entry.kind === "expense" || (exact && entry.kind === "transfer" && entry.direction === "outflow");
    case "received":
      return entry.kind === "income" || (exact && entry.kind !== "expense" && entry.direction === "inflow");
    case "returned":
      return isReturn(entry);
    default:
      return true;
  }
}

/** Money that came back: a refund, or a debt that was paid. */
export function isReturn({ kind, description }: Transaction): boolean {
  return kind === "refund" || (kind === "income" && /(?:^|\s)(?:долг|возврат|верну)/iu.test(description));
}

type Worth = (entry: Transaction) => number | null;

/** Whether the amount is within the bounds. Without a rate, another currency cannot be compared and is left out. */
function fits(entry: Transaction, list: EntryList, worth: Worth): boolean {
  const { from, to, strict, currency } = list;
  if (from === undefined && to === undefined) return true;
  if (isExact(list)) {
    // Without a currency the same number in any of them is meant.
    return currency == null
      ? entry.amountMinor * 100 === (from ?? 0) * 10 ** minorExponent(entry.currency)
      : entry.currency === currency && entry.amountMinor === from;
  }
  const minor = worth(entry);
  if (minor === null || (strict === true && (minor === from || minor === to))) return false;
  return minor >= (from ?? 0) && minor <= (to ?? Number.POSITIVE_INFINITY);
}

function worthIn(currency: string, rates: readonly FxRate[]): Worth {
  return (entry) => {
    if (entry.currency === currency) return entry.amountMinor;
    return estimateOrNull([{ minor: entry.amountMinor, currency: entry.currency }], currency, rates)?.minor ?? null;
  };
}

/** `больше 5 000 RSD`, `от 1 000 RSD до 5 000 RSD`, `на 990`. */
function amountLabel(list: EntryList, user: User): string {
  const { from, to, strict, currency } = list;
  // Two decimals are what an amount without a currency is kept in.
  const label = (minor: number) =>
    currency == null && isExact(list) ? formatMinor(minor, "EUR") : formatMoney(minor, currency ?? user.homeCurrency);
  if (from !== undefined && isExact(list)) return screens.exactly(label(from));
  return [
    from === undefined ? "" : (strict === true ? screens.above : screens.atLeast)(label(from)),
    to === undefined ? "" : (strict === true ? screens.below : screens.atMost)(label(to)),
  ]
    .filter((part) => part !== "")
    .join(strict === true ? screens.and : " ");
}

/** `расходы по категориям`, `топ 3 категории`: every category on a line of its own, the largest first. */
function categoriesAnswer(
  db: Mon22rDb,
  actor: Actor,
  question: Listing & { readonly period: Period },
  now: Date,
): View {
  const { user } = actor;
  const { period, list, accountId } = question;
  const isSpent = question.about !== "received";
  const today = localDay(now, user.timeZone);
  const rows = listTransactions(db, user.id, {
    kinds: isSpent ? ["expense", "refund"] : ["income"],
    accountId,
    ...dayRange(period.from, period.to, user.timeZone),
  });
  const title = capitalize(`${screens.listed.category[isSpent ? "spent" : "received"]} ${whenLabel(period, today)}`);
  const names = readNames(db, user.id);
  const buttons = [[periodButton(period, today)]];
  if (rows.length === 0)
    return screen([[screens.notFound(title)], [isSpent ? screens.howToAdd : screens.howToAddIncome]], buttons);
  const sums = new Map<
    string,
    { readonly currency: string; readonly categoryId: string | null; readonly minor: number }
  >();
  for (const { currency, categoryId, kind, amountMinor } of rows) {
    const key = `${currency} ${categoryId ?? ""}`;
    const minor = (sums.get(key)?.minor ?? 0) + (kind === "refund" ? -amountMinor : amountMinor);
    sums.set(key, { currency, categoryId, minor });
  }
  const blocks = homeFirst(totalsByCurrency(rows), user).map(({ currency }) =>
    [...sums.values()]
      .filter((row) => row.currency === currency)
      .sort((left, right) => right.minor - left.minor)
      .slice(0, list.count ?? CATEGORIES_SHOWN)
      .map((row) => `${esc(names.category(row.categoryId))} · ${formatMoney(row.minor, currency)}`),
  );
  const used = new Set(rows.map(({ categoryId }) => categoryId));
  const unused = listCategories(db, user.id).filter(({ id }) => !used.has(id));
  const isWhole = isSpent && list.count === undefined && accountId === undefined && unused.length > 0;
  return screen(
    [
      [`<b>${title}</b>`],
      ...blocks,
      isWhole ? [screens.unusedCategories(unused.slice(0, CATEGORIES_SHOWN).map(({ name }) => clip(name)))] : [],
    ],
    buttons,
  );
}
