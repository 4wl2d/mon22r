import { listAccounts, listCategories, listLedgerPeople, listTransactions, type Mon22rDb } from "@mon22r/db";
import { minorExponent, type Transaction } from "@mon22r/domain";

import { exported, monthLabel } from "../copy.js";
import { dayOf, dayRange, localClock } from "../days.js";
import type { Period } from "../intents.js";
import type { Actor } from "../view.js";
import { capitalize, rangeLabel } from "./labels.js";
import { distinctEntries } from "./shared.js";

export type ExportedFile = { readonly name: string; readonly content: string; readonly caption: string };

const COLUMNS = ["date", "time", "kind", "amount", "currency", "account", "category", "note", "author"];
/** Tells spreadsheet programs that the file is UTF-8. */
const BYTE_ORDER_MARK = "\uFEFF";

/** Entries of a period, or all of them, oldest first. A transfer keeps both of its rows: money out and money in. */
export function exportCsv(db: Mon22rDb, actor: Actor, period: Period | null, today: string): ExportedFile {
  const { user } = actor;
  const range = period === null ? undefined : dayRange(period.from, period.to, user.timeZone);
  const rows = listTransactions(db, user.id, range);
  const accounts = new Map(listAccounts(db, user.id).map((item) => [item.id, item.name]));
  const categories = new Map(listCategories(db, user.id).map((item) => [item.id, item.name]));
  const people = new Map(listLedgerPeople(db, user.id, { withPast: true }).map((item) => [item.telegramId, item.name]));
  const lines = [...rows].reverse().map((row) => {
    const clock = localClock(new Date(row.occurredAt), user.timeZone);
    const author = row.createdBy ?? user.telegramId;
    return [
      dayOf(clock.year, clock.month, clock.day),
      `${String(clock.hour).padStart(2, "0")}:${String(clock.minute).padStart(2, "0")}`,
      kindOf(row),
      decimal(row.amountMinor, row.currency),
      row.currency,
      textCell(accounts.get(row.accountId) ?? ""),
      textCell(row.categoryId === null ? "" : (categories.get(row.categoryId) ?? "")),
      textCell(row.description),
      textCell(author === null ? "" : (people.get(author) ?? "")),
    ].join(",");
  });
  return {
    name: `mon22r-${period === null ? "all" : fileLabel(period)}.csv`,
    content: `${BYTE_ORDER_MARK}${[COLUMNS.join(","), ...lines].join("\r\n")}\r\n`,
    caption: exported.caption(
      period === null ? exported.everything : capitalize(periodLabel(period, today)),
      distinctEntries(rows).length,
    ),
  };
}

function periodLabel({ unit, from, to }: Period, today: string): string {
  if (unit === "month") return monthLabel(Number(from.slice(0, 4)), Number(from.slice(5, 7)));
  return rangeLabel(from, to, today);
}

/** `2026-11` for a month, `2026-11-02` for a day, `2026-11-02_2026-11-08` for anything else. */
function fileLabel({ unit, from, to }: Period): string {
  if (unit === "month") return from.slice(0, 7);
  return from === to ? from : `${from}_${to}`;
}

function kindOf(row: Transaction): string {
  if (row.kind !== "transfer") return exported.kinds[row.kind];
  return row.direction === "outflow" ? exported.kinds.transferOut : exported.kinds.transferIn;
}

/** Exact, with a decimal point: `35000` minor units of RSD are `350.00`. */
function decimal(minor: number, currency: string): string {
  const exponent = minorExponent(currency);
  const digits = String(minor).padStart(exponent + 1, "0");
  return exponent === 0 ? digits : `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
}

/** A leading apostrophe keeps a spreadsheet from running a note as a formula. */
function textCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
