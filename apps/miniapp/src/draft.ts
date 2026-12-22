import type { Transaction } from "@mon22r/domain";

import {
  type AccountRow,
  createTransaction,
  createTransfer,
  deleteTransaction,
  type EntryPatch,
  type NewEntry,
  type NewTransfer,
  updateTransaction,
} from "./api";
import { transferNote } from "./entries";
import { amountProblem, dayKey, formatAmount, readAmount } from "./format";

export type EntryMode = "expense" | "income" | "transfer";

/** What the entry sheet holds while it is open: text as typed, choices as made. */
export type Draft = {
  readonly mode: EntryMode;
  /** An income that gives back money spent earlier: it lowers spending instead of adding to income. */
  readonly refund: boolean;
  readonly amount: string;
  /** What arrived, for a transfer between currencies. */
  readonly arrival: string;
  readonly note: string;
  readonly categoryId: string | null;
  /** The account of an entry, or the one a transfer leaves. */
  readonly accountId: string | null;
  readonly toAccountId: string | null;
  readonly day: string;
};

export type DraftField = "amount" | "arrival" | "account" | "toAccount";
export type DraftProblems = Partial<Record<DraftField, string>>;

/** An entry or a transfer as it should end up in the ledger. */
export type WantedEntry = Omit<NewEntry, "id" | "day"> & { readonly day: string };
export type WantedTransfer = Omit<Required<NewTransfer>, "id">;
export type Transfer = readonly [outflow: Transaction, inflow: Transaction];

export type DraftCheck =
  | { readonly type: "problems"; readonly problems: DraftProblems }
  | { readonly type: "entry"; readonly wanted: WantedEntry }
  | { readonly type: "transfer"; readonly wanted: WantedTransfer };

export function draftOf(entry: Transaction, arrival: Transaction | null, timeZone: string): Draft {
  const transfer = entry.kind === "transfer";
  return {
    mode: transfer ? "transfer" : entry.kind === "expense" ? "expense" : "income",
    refund: entry.kind === "refund",
    amount: formatAmount(entry.amountMinor, entry.currency),
    arrival: arrival === null ? "" : formatAmount(arrival.amountMinor, arrival.currency),
    note: transfer ? transferNote(entry.description) : entry.description,
    categoryId: entry.categoryId,
    accountId: entry.accountId,
    toAccountId: arrival?.accountId ?? null,
    day: dayKey(entry.occurredAt, timeZone),
  };
}

/** Reads the form. Every problem is named at once, each for its own field. */
export function checkDraft(draft: Draft, accounts: readonly AccountRow[]): DraftCheck {
  const account = accounts.find((item) => item.id === draft.accountId);
  if (account === undefined) return { type: "problems", problems: { account: "Выберите счёт." } };
  const problem = amountProblem(draft.amount, account.currency);
  const amountMinor = readAmount(draft.amount, account.currency) ?? 0;
  const note = draft.note.replace(/\s+/g, " ").trim();
  if (draft.mode !== "transfer") {
    if (problem !== "") return { type: "problems", problems: { amount: problem } };
    const kind = draft.mode === "expense" ? "expense" : draft.refund ? "refund" : "income";
    const { categoryId, day } = draft;
    return { type: "entry", wanted: { kind, amountMinor, accountId: account.id, categoryId, description: note, day } };
  }
  const to = accounts.find((item) => item.id === draft.toAccountId);
  const exchange = to !== undefined && to.currency !== account.currency;
  const problems: DraftProblems = {
    ...(problem === "" ? {} : { amount: problem }),
    ...(to === undefined ? { toAccount: "Выберите, куда перевести." } : {}),
    ...(exchange && amountProblem(draft.arrival, to.currency) !== ""
      ? { arrival: amountProblem(draft.arrival, to.currency) }
      : {}),
  };
  if (to === undefined || Object.keys(problems).length > 0) return { type: "problems", problems };
  return {
    type: "transfer",
    wanted: {
      fromAccountId: account.id,
      toAccountId: to.id,
      amountMinor,
      arrivalMinor: exchange ? (readAmount(draft.arrival, to.currency) ?? 0) : amountMinor,
      day: draft.day,
      description: note === "" ? `${account.name} → ${to.name}` : note,
    },
  };
}

/**
 * Writes an entry: a new one under `id`, or the changes to `saved`.
 * After a lost answer the server returns what the first attempt wrote under the same id. The form may have
 * changed since, so what came back is compared with what is wanted, and the difference is sent as a correction.
 */
export async function saveEntry(
  id: string,
  wanted: WantedEntry,
  saved: Transaction | null,
  timeZone: string,
): Promise<Transaction> {
  const written = saved ?? (await createTransaction({ ...wanted, id }));
  const patch = entryPatch(written, wanted, timeZone);
  return patch === null ? written : updateTransaction(written.id, patch);
}

/** Only what differs, or null when nothing does. */
export function entryPatch(saved: Transaction, wanted: WantedEntry, timeZone: string): EntryPatch | null {
  const moved = wanted.accountId !== saved.accountId;
  const patch: EntryPatch = {
    ...(wanted.kind === saved.kind ? {} : { kind: wanted.kind }),
    // An account may hold another currency, and then the amount has to come with it.
    ...(moved || wanted.amountMinor !== saved.amountMinor ? { amountMinor: wanted.amountMinor } : {}),
    ...(moved ? { accountId: wanted.accountId } : {}),
    ...(wanted.categoryId === saved.categoryId ? {} : { categoryId: wanted.categoryId }),
    ...(wanted.description === saved.description ? {} : { description: wanted.description }),
    ...(wanted.day === dayKey(saved.occurredAt, timeZone) ? {} : { day: wanted.day }),
  };
  return Object.keys(patch).length === 0 ? null : patch;
}

/**
 * Writes a transfer: a new one under `id`, or the changes to `saved`.
 * Another pair of accounts makes it another transfer, so the new one is written first and the old one removed after.
 */
export async function saveTransfer(
  id: string,
  wanted: WantedTransfer,
  saved: Transfer | null,
  timeZone: string,
): Promise<void> {
  if (saved !== null && sameAccounts(saved, wanted)) {
    await alignTransfer(saved, wanted, timeZone);
    return;
  }
  let written = await createTransfer({ ...wanted, id });
  if (!sameAccounts(written, wanted)) {
    // An earlier attempt got through before the accounts were changed in the form.
    await deleteTransaction(written[0].id);
    written = await createTransfer({ ...wanted, id });
  }
  await alignTransfer(written, wanted, timeZone);
  if (saved !== null) await deleteTransaction(saved[0].id);
}

function sameAccounts([outflow, inflow]: Transfer, wanted: WantedTransfer): boolean {
  return outflow.accountId === wanted.fromAccountId && inflow.accountId === wanted.toAccountId;
}

/** The note and the day follow to the other side by themselves, and so does an amount in the same currency. */
async function alignTransfer([outflow, inflow]: Transfer, wanted: WantedTransfer, timeZone: string): Promise<void> {
  const patch: EntryPatch = {
    ...(wanted.amountMinor === outflow.amountMinor ? {} : { amountMinor: wanted.amountMinor }),
    ...(wanted.description === outflow.description ? {} : { description: wanted.description }),
    ...(wanted.day === dayKey(outflow.occurredAt, timeZone) ? {} : { day: wanted.day }),
  };
  if (Object.keys(patch).length > 0) await updateTransaction(outflow.id, patch);
  if (inflow.currency !== outflow.currency && inflow.amountMinor !== wanted.arrivalMinor) {
    await updateTransaction(inflow.id, { amountMinor: wanted.arrivalMinor });
  }
}
