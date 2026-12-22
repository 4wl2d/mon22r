import {
  correctTransaction,
  getIncomeExpectation,
  getTransaction,
  listCategories,
  type Mon22rDb,
  recordTransaction,
  recordTransfer,
  settleRegularPayment,
  updateIncomeExpectation,
} from "@mon22r/db";
import { type IncomeExpectation, minorExponent, monthContaining, type Transaction } from "@mon22r/domain";

import type { Reverted } from "./conversation.js";
import { correctEntry } from "./entries.js";
import type { Actor } from "./view.js";
import { mentions, wordsOf } from "./views/match.js";

/**
 * `верни`: writes removed entries again, with the ids they had, or undoes a correction. Returns the rows as they are
 * now, and nothing when a corrected entry is gone since.
 */
export function putBack(
  db: Mon22rDb,
  actor: Actor,
  { type, before, closed }: Pick<Reverted, "type" | "before" | "closed">,
  now: Date,
): readonly Transaction[] {
  const apply = db.sqlite.transaction(() => {
    const rows =
      type === "removed" ? writeAgain(db, actor, before, now) : before.flatMap((row) => asBefore(db, actor, row, now));
    for (const row of rows) countAgain(db, row, closed);
    return rows;
  });
  return apply();
}

/** An expected income that this entry has closed is closed again, unless something else has come for it since. */
function countAgain(db: Mon22rDb, { id, userId, amountMinor }: Transaction, closed: readonly IncomeExpectation[]) {
  for (const { id: expectationId, matchedTransactionId, status } of closed) {
    const open = getIncomeExpectation(db, userId, expectationId);
    if (matchedTransactionId !== id || open === null || open.matchedTransactionId !== null) continue;
    const receivedMinor = open.receivedMinor + amountMinor;
    updateIncomeExpectation(db, userId, expectationId, { status, receivedMinor, matchedTransactionId: id });
  }
}

function writeAgain(db: Mon22rDb, actor: Actor, rows: readonly Transaction[], now: Date): readonly Transaction[] {
  const { user } = actor;
  const categories = new Set(listCategories(db, user.id).map(({ id }) => id));
  return rows.flatMap((row): readonly Transaction[] => {
    const { kind, importIdentity, categoryId } = row;
    if (kind === "transfer") {
      const into = rows.find((other) => other.transferGroupId === row.transferGroupId && other.id !== row.id);
      return row.direction === "outflow" && into !== undefined ? transferAgain(db, row, into) : [];
    }
    const { transaction } = recordTransaction(db, user.id, {
      ...row,
      kind,
      importIdentity,
      categoryId: categoryId !== null && categories.has(categoryId) ? categoryId : null,
      refundOfTransactionId: null,
    });
    const month = monthContaining(new Date(row.occurredAt), user.timeZone);
    settleRegularPayment(db, user.id, transaction, month, now);
    return [transaction];
  });
}

function transferAgain(db: Mon22rDb, out: Transaction, into: Transaction): readonly Transaction[] {
  return recordTransfer(db, out.userId, {
    fromAccountId: out.accountId,
    toAccountId: into.accountId,
    from: { minor: out.amountMinor, currency: out.currency },
    to: { minor: into.amountMinor, currency: into.currency },
    occurredAt: out.occurredAt,
    description: out.description,
    createdAt: out.createdAt,
    createdBy: out.createdBy,
    outflowId: out.id,
    inflowId: into.id,
    transferGroupId: out.transferGroupId ?? undefined,
  });
}

function asBefore(db: Mon22rDb, actor: Actor, row: Transaction, now: Date): readonly Transaction[] {
  if (getTransaction(db, row.userId, row.id) === null) return [];
  const { accountId, amountMinor, occurredAt, description, kind, categoryId, currency } = row;
  const place = { accountId, amountMinor, occurredAt, description };
  if (kind === "transfer") return [correctTransaction(db, row.userId, row.id, place)];
  return [correctEntry(db, actor, row.id, { ...place, kind, categoryId, currency }, now).transaction];
}

/** The rows that `кофе`, `350` or `кофе 350` names, a transfer with both of its sides. All of them for no words. */
export function namedAmong(rows: readonly Transaction[], said: string): readonly Transaction[] {
  const words = said.trim() === "" ? [] : wordsOf(said.replace(/(?<=\d)\s(?=\d{3}(?!\d))/gu, ""));
  const names = words.filter((word) => !/^\d/.test(word));
  const sums = words.filter((word) => /^\d/.test(word));
  const isNamed = ({ amountMinor, currency, description }: Transaction) =>
    (names.length === 0 || mentions(description, names)) &&
    sums.every((sum) => Math.round(Number(sum) * 10 ** minorExponent(currency)) === amountMinor);
  const named = rows.filter(isNamed);
  const isPair = (row: Transaction) => named.some((other) => other.transferGroupId === row.transferGroupId);
  return rows.filter((row) => named.includes(row) || (row.transferGroupId !== null && isPair(row)));
}
