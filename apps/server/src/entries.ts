import {
  correctTransaction,
  getTransaction,
  type Mon22rDb,
  type RecordTransactionInput,
  type RecordTransactionResult,
  recordTransaction,
  resettleRegularPayment,
  type SettledPayment,
  settleRegularPayment,
  type TransactionPatch,
} from "@mon22r/db";
import { monthContaining, type Transaction } from "@mon22r/domain";

import type { Actor } from "./view.js";

/**
 * Writes one entry on behalf of a person, wherever it came from: the chat or the Mini App.
 * An expense that carries the name of a regular payment also settles that payment for its month.
 */
export function recordEntry(
  db: Mon22rDb,
  actor: Actor,
  input: Omit<RecordTransactionInput, "createdBy">,
  now: Date,
): RecordTransactionResult & { readonly settled: SettledPayment | null } {
  const { user } = actor;
  const apply = db.sqlite.transaction(() => {
    const recorded = recordTransaction(db, user.id, {
      ...input,
      createdAt: input.createdAt ?? now.toISOString(),
      createdBy: actor.telegramId,
    });
    if (recorded.status === "duplicate") return { ...recorded, settled: null };
    const month = monthContaining(new Date(recorded.transaction.occurredAt), user.timeZone);
    return { ...recorded, settled: settleRegularPayment(db, user.id, recorded.transaction, month, now) };
  });
  return apply();
}

/**
 * Changes an entry on behalf of a person, wherever the change came from. A regular payment the entry had settled
 * is due again when the entry no longer is that payment; `settled` is one it became the payment of.
 */
export function correctEntry(
  db: Mon22rDb,
  actor: Actor,
  id: string,
  patch: TransactionPatch,
  now: Date,
): { readonly transaction: Transaction; readonly settled: SettledPayment | null } {
  const { user } = actor;
  const apply = db.sqlite.transaction(() => {
    const dated = (transaction: Transaction) => ({
      transaction,
      month: monthContaining(new Date(transaction.occurredAt), user.timeZone),
    });
    const before = getTransaction(db, user.id, id);
    const transaction = correctTransaction(db, user.id, id, patch);
    const settled =
      before === null ? null : resettleRegularPayment(db, user.id, dated(before), dated(transaction), now);
    return { transaction, settled };
  });
  return apply();
}
