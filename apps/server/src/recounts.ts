import { getTransaction, listTransactions, type Mon22rDb } from "@mon22r/db";
import type { Money, Transaction } from "@mon22r/domain";

import { dayRange, localDay } from "./days.js";
import type { Recount } from "./language/recounts.js";
import type { Actor } from "./view.js";

/**
 * Compares `итого 1150` with what is written already. `recent` holds ids of the entries just made in the chat, the
 * latest last. `written` is null when both are the same. Null when there is nothing to compare it with, or when it only
 * may be a total and does not add up.
 */
export function checkRecount(
  db: Mon22rDb,
  actor: Actor,
  recount: Recount,
  recent: readonly string[],
  now: Date,
): { readonly written: Money | null } | null {
  const { user, telegramId } = actor;
  const { amountMinor, period, accountId, isSure } = recount;
  const currency = recount.currency ?? user.homeCurrency;
  const isCounted = (entry: Transaction) => entry.currency === currency && entry.kind === "expense";
  const today = localDay(now, user.timeZone);
  const spent = listTransactions(db, user.id, {
    ...dayRange(period?.from ?? today, period?.to ?? today, user.timeZone),
    kinds: ["expense", "refund"],
  }).filter((entry) => entry.currency === currency);
  const own = spent.filter(({ createdBy }) => createdBy === null || createdBy === telegramId);
  const latest = period === null ? recent.flatMap((id) => getTransaction(db, user.id, id) ?? []).filter(isCounted) : [];
  // `итого 1150` may be about the last two entries as well as about the whole day.
  const lists = [spent, own, spent.filter(isCounted), own.filter(isCounted)];
  const endings = latest.map((_, start) => latest.slice(start));
  // `всего с карты 1150`, and `с карты` may be said of any card.
  const onAccount = (list: readonly Transaction[]) =>
    accountId === null ? list : list.filter((entry) => entry.accountId === accountId);
  const all = [...lists, ...endings];
  const isSame = [...all, ...all.map(onAccount)].some(
    (list) => list.length > (isSure ? 0 : 1) && sumOf(list) === amountMinor,
  );
  if (isSame) return { written: null };
  const written = sumOf(onAccount(spent.length > 0 ? spent : latest));
  return isSure && written > 0 ? { written: { minor: written, currency } } : null;
}

/** Money that came back makes the spending smaller. */
function sumOf(entries: readonly Transaction[]): number {
  return entries.reduce((sum, { kind, amountMinor }) => sum + (kind === "refund" ? -amountMinor : amountMinor), 0);
}
