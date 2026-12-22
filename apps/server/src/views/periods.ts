import { listLedgerPeople, type Mon22rDb } from "@mon22r/db";
import {
  type CalendarMonth,
  type CurrencyTotals,
  monthContaining,
  spendByCategory,
  type Transaction,
  totalsByCurrency,
  type User,
} from "@mon22r/domain";
import { InlineKeyboard } from "grammy";

import { action } from "../callbacks.js";
import { buttons, esc, screenButtons, screens, weekdayLabel } from "../copy.js";
import { addDays, dayOf, daysBetween, localDay, mondayOf, monthDays } from "../days.js";
import { formatMoney } from "../format.js";
import { monthSummary } from "../month-summary.js";
import type { Actor, View } from "../view.js";
import { limitText, plannedText, readLimitUse, readPlanned } from "./budget.js";
import { capitalize, dateLabel, dayTitle, inMonth, monthTitle, nearWeek, rangeLabel } from "./labels.js";
import {
  button,
  capped,
  distinctEntries,
  entriesBetween,
  entryText,
  estimateLine,
  flowLine,
  homeFirst,
  monthKey,
  personName,
  readNames,
  screen,
  shiftMonth,
  title,
  topCategories,
} from "./shared.js";

const DAY_ENTRIES = 20;
const MONTH_LIMITS = 3;
const MONTH_DUE = 4;
/** A limit appears on the month screen once more than this share of it is spent, in percent. */
const LIMIT_NOTICE = 80;

/** One day: totals per currency and what was written, newest first. */
export function dayView(db: Mon22rDb, actor: Actor, day: string, now: Date): View {
  const { user } = actor;
  const today = localDay(now, user.timeZone);
  const names = readNames(db, user.id);
  const rows = entriesBetween(db, user, day, day);
  const entries = distinctEntries(rows).map((entry) => entryText(db, names, entry));
  const heading = title(dayTitle(day, today));
  return screen(
    entries.length === 0
      ? [[heading, `${screens.noEntries} ${addHint(day, day, today)}`]]
      : [[heading, ...homeFirst(totalsByCurrency(rows), user).map(flowLine)], capped(entries, DAY_ENTRIES)],
    [
      [
        button(screenButtons.back(dateLabel(addDays(day, -1), today)), action.day, [], addDays(day, -1)),
        day < today
          ? button(screenButtons.forward(dateLabel(addDays(day, 1), today)), action.day, [], addDays(day, 1))
          : null,
      ],
      [button(screenButtons.month, action.month, [], day.slice(0, 7))],
    ],
  );
}

/** Monday to Sunday of the week `anyDay` is in. The current week is shown and compared up to today. */
export function weekView(db: Mon22rDb, actor: Actor, anyDay: string, now: Date): View {
  const { user } = actor;
  const today = localDay(now, user.timeZone);
  const from = mondayOf(anyDay);
  const to = addDays(from, 6);
  const isCurrent = from === mondayOf(today);
  const lastShown = isCurrent ? today : to;
  const rows = entriesBetween(db, user, from, to);
  const range = rangeLabel(from, to, today);
  const near = nearWeek(from, today);
  const heading = title(near === null ? range : `${near}, ${range}`);
  const steps = [
    button(
      screenButtons.back(rangeLabel(addDays(from, -7), addDays(to, -7), today)),
      action.week,
      [],
      addDays(from, -7),
    ),
    from < mondayOf(today)
      ? button(
          screenButtons.forward(rangeLabel(addDays(from, 7), addDays(to, 7), today)),
          action.week,
          [],
          addDays(from, 7),
        )
      : null,
  ];
  if (rows.length === 0) return screen([[heading, `${screens.noEntries} ${addHint(from, to, today)}`]], [steps]);

  const totals = homeFirst(totalsByCurrency(rows), user);
  const before = totalsByCurrency(entriesBetween(db, user, addDays(from, -7), addDays(lastShown, -7)));
  const than = isCurrent ? screens.byThisDay(screens.onLastWeek) : screens.weekEarlier;
  const spend = spendByCategory(rows);
  const names = readNames(db, user.id);
  return screen(
    [
      [heading],
      ...totals.map((row) => {
        const compared = compareLine(row.expenseMinor, expenseIn(before, row.currency), than);
        return [
          flowLine(row),
          ...topCategories(spend, row.currency, names),
          ...(compared === null ? [] : [capitalize(compared)]),
        ];
      }),
      estimateLine(db, user, spentParts(totals), screens.totalSpent),
      dailyLines(rows, user, from, lastShown),
    ],
    [steps],
  );
}

/**
 * The month summary with what gives it meaning: the month before, limits that are nearly used up,
 * what is still to be paid or to arrive, and who spent how much.
 */
export function monthScreen(db: Mon22rDb, actor: Actor, month: CalendarMonth, now: Date, appUrl?: string): View {
  const { user } = actor;
  const today = localDay(now, user.timeZone);
  const current = monthContaining(now, user.timeZone);
  const isPast = monthKey(month) < monthKey(current);
  const { from, to } = monthDays(month);
  const rows = entriesBetween(db, user, from, to);
  const planned = isPast ? [] : readPlanned(db, user.id, month).filter((item) => item.state === "open");
  const limits = readLimitUse(db, user, month).filter(
    (item) => item.spentMinor * 100 > item.limit.amountMinor * LIMIT_NOTICE,
  );
  const section = (name: string, lines: readonly string[]) => (lines.length === 0 ? [] : [title(name), ...lines]);
  return screen(
    [
      [monthSummary(db, user, month), ...(rows.length === 0 ? [addHint(from, to, today)] : [])],
      monthComparison(db, user, rows, month, today),
      section(screens.limitsTitle, capped(limits.map(limitText), MONTH_LIMITS)),
      section(
        screens.dueTitle,
        capped(
          planned.map((item) => plannedText(item, month, today)),
          MONTH_DUE,
        ),
      ),
      section(screens.peopleTitle, spendingByPerson(db, user, rows)),
    ],
    [
      [
        monthButton(screenButtons.back, shiftMonth(month, -1), today),
        isPast ? monthButton(screenButtons.forward, shiftMonth(month, 1), today) : null,
      ],
      [appUrl === undefined ? null : InlineKeyboard.webApp(buttons.app, appUrl)],
    ],
  );
}

/**
 * `на 12% меньше, чем в октябре к этому дню`. The percent is rounded only here, for reading.
 * Null when either side has no spending, because there is nothing to compare then.
 */
export function compareLine(currentMinor: number, previousMinor: number, than: string): string | null {
  if (currentMinor <= 0 || previousMinor <= 0) return null;
  if (currentMinor === previousMinor) return screens.sameAs(than);
  const difference = BigInt(Math.abs(currentMinor - previousMinor));
  const base = BigInt(previousMinor);
  const percent = Number((difference * 100n + base / 2n) / base);
  if (percent === 0) return screens.nearlySameAs(than);
  return currentMinor < previousMinor ? screens.lessThan(percent, than) : screens.moreThan(percent, than);
}

/** The current month is compared with the same days of the month before, a past month with all of it. */
function monthComparison(
  db: Mon22rDb,
  user: User,
  rows: readonly Transaction[],
  month: CalendarMonth,
  today: string,
): readonly string[] {
  const totals = homeFirst(totalsByCurrency(rows), user);
  if (totals.length === 0) return [];
  const previous = shiftMonth(month, -1);
  const { from, to } = monthDays(previous);
  const isCurrent = today.startsWith(monthKey(month));
  const sameDay = dayOf(previous.year, previous.month, Number(today.slice(8)));
  const until = isCurrent && sameDay < to ? sameDay : to;
  const before = totalsByCurrency(entriesBetween(db, user, from, until));
  const when = inMonth(previous, today);
  const than = isCurrent ? screens.byThisDay(when) : when;
  return totals.flatMap((row) => {
    const compared = compareLine(row.expenseMinor, expenseIn(before, row.currency), than);
    return compared === null ? [] : [screens.spendingCompared(compared, totals.length > 1 ? row.currency : null)];
  });
}

function spendingByPerson(db: Mon22rDb, user: User, rows: readonly Transaction[]): readonly string[] {
  // Rows from before budgets could be shared have no author: they are the owner's.
  const authorOf = (row: Transaction) => row.createdBy ?? user.telegramId;
  if (new Set(rows.map(authorOf)).size < 2) return [];
  return listLedgerPeople(db, user.id, { withPast: true }).flatMap((person) => {
    const own = homeFirst(totalsByCurrency(rows.filter((row) => authorOf(row) === person.telegramId)), user);
    const spent = own.filter((row) => row.expenseMinor !== 0).map((row) => formatMoney(row.expenseMinor, row.currency));
    return spent.length === 0 ? [] : [[esc(personName(person)), ...spent].join(" · ")];
  });
}

/** `пн 9 · 1 200 RSD`, one line for each day. */
function dailyLines(rows: readonly Transaction[], user: User, from: string, to: string): readonly string[] {
  const byDay = new Map<string, Transaction[]>();
  for (const row of rows) {
    const day = localDay(new Date(row.occurredAt), user.timeZone);
    const known = byDay.get(day);
    if (known === undefined) byDay.set(day, [row]);
    else known.push(row);
  }
  return Array.from({ length: daysBetween(from, to) + 1 }, (_, index) => {
    const day = addDays(from, index);
    const spent = homeFirst(totalsByCurrency(byDay.get(day) ?? []), user)
      .filter((row) => row.expenseMinor !== 0)
      .map((row) => formatMoney(row.expenseMinor, row.currency));
    const amounts = spent.length === 0 ? screens.none : spent.join(" · ");
    return `${weekdayLabel(index)} ${Number(day.slice(8))} · ${amounts}`;
  });
}

function spentParts(totals: readonly CurrencyTotals[]) {
  return totals
    .filter((row) => row.expenseMinor !== 0)
    .map((row) => ({ minor: row.expenseMinor, currency: row.currency }));
}

function expenseIn(totals: readonly CurrencyTotals[], currency: string): number {
  return totals.find((row) => row.currency === currency)?.expenseMinor ?? 0;
}

/** Offers a line that would land in this period: a plain one when today is in it, a dated one otherwise. */
function addHint(from: string, to: string, today: string): string {
  if (from <= today && today <= to) return screens.howToAdd;
  const year = from.startsWith(today.slice(0, 4)) ? "" : `.${from.slice(0, 4)}`;
  return screens.howToAddThen(screens.datedExample(`${Number(from.slice(8))}.${from.slice(5, 7)}${year}`));
}

function monthButton(arrow: (label: string) => string, month: CalendarMonth, today: string) {
  return button(arrow(monthTitle(month, today)), action.month, [], monthKey(month));
}
