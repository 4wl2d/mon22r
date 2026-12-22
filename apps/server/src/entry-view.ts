import {
  getTransferLegs,
  listAccounts,
  listCategories,
  listCategoriesByUse,
  listLedgerPeople,
  type Mon22rDb,
} from "@mon22r/db";
import type { Account, Transaction } from "@mon22r/domain";
import { InlineKeyboard } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";

import { action, callbackData } from "./callbacks.js";
import { offerFor } from "./capture.js";
import { buttons, closePlanLabel, countPaymentLabel, DAY_BUTTONS, text, whenLabel } from "./copy.js";
import { addDays, localDay } from "./days.js";
import { clip, entryHtml, entryLine, transferHtml, transferLine } from "./format.js";
import type { Actor, View } from "./view.js";
import { limitLine } from "./views/budget.js";

const CATEGORY_BUTTONS = 9;
const ACCOUNT_BUTTONS = 3;
const PER_ROW = 3;

/**
 * Confirmation of an entry, built from what the ledger holds now.
 * The same function redraws the message after a button or a reply changes the entry.
 *
 * Buttons read top to bottom in the order they are needed: a category while there is none, then the other
 * accounts of the same currency, then what this one could count toward, and the way out last.
 */
export function viewEntry(db: Mon22rDb, actor: Actor, transaction: Transaction, now: Date): View {
  const userId = actor.user.id;
  const rows: InlineKeyboardButton[][] = [];
  const lines = [entryText(db, actor, transaction, now)];
  if (transaction.kind !== "transfer") {
    if (transaction.categoryId === null && transaction.kind !== "income") {
      rows.push(...categoryRows(db, userId, transaction));
    }
    rows.push(...accountRows(listAccounts(db, userId), transaction));
    const limit = limitLine(db, userId, transaction);
    if (limit !== null) lines.push(limit);
  }
  pushRow(rows, [offerButton(db, actor, transaction)]);
  pushRow(rows, [
    button(buttons.edit, callbackData(action.editEntry, [transaction.id])),
    button(buttons.undo, callbackData(action.undo, [transaction.id])),
  ]);
  return { text: lines.join("\n"), keyboard: InlineKeyboard.from(rows) };
}

/** Counts the entry toward an expected income or a regular payment that it may be. */
export function offerButton(db: Mon22rDb, actor: Actor, transaction: Transaction): InlineKeyboardButton | null {
  const offer = offerFor(db, actor.user, transaction);
  if (offer === null) return null;
  const ids = [transaction.id, offer.id];
  return offer.type === "plan"
    ? button(closePlanLabel(offer.name), callbackData(action.closePlan, ids))
    : button(countPaymentLabel(offer.name), callbackData(action.countPayment, ids));
}

/** `с альфы` about an entry, when several accounts are called so. */
export function askMoveTo(transaction: Transaction, name: string, accounts: readonly Account[]): View {
  if (accounts.length === 0) return { text: text.noSuchAccount(name) };
  return { text: text.askAccount(name), keyboard: InlineKeyboard.from(moveRows(accounts, transaction)) };
}

/** The same entry with everything a button can change about it. A reply to the message changes the rest. */
export function editView(db: Mon22rDb, actor: Actor, transaction: Transaction, now: Date): View {
  const userId = actor.user.id;
  const rows: InlineKeyboardButton[][] = [];
  if (transaction.kind !== "transfer") {
    rows.push(...categoryRows(db, userId, transaction));
    rows.push(...accountRows(listAccounts(db, userId), transaction));
  }
  const today = localDay(now, actor.user.timeZone);
  const day = localDay(new Date(transaction.occurredAt), actor.user.timeZone);
  pushRow(
    rows,
    DAY_BUTTONS.map((label, back) =>
      button(
        addDays(today, -back) === day ? `✓ ${label}` : label,
        callbackData(action.setDay, [transaction.id], String(back)),
      ),
    ),
  );
  if (transaction.kind !== "transfer") {
    const kinds = [
      { kind: "expense", label: buttons.toExpense },
      { kind: "income", label: buttons.toIncome },
      { kind: "refund", label: buttons.toRefund },
    ];
    pushRow(
      rows,
      kinds
        .filter(({ kind }) => kind !== transaction.kind)
        .map(({ kind, label }) => button(label, callbackData(action.setKind, [transaction.id], kind))),
    );
  }
  pushRow(rows, [
    button(buttons.repeat, callbackData(action.repeat, [transaction.id])),
    button(buttons.undo, callbackData(action.undo, [transaction.id])),
  ]);
  pushRow(rows, [button(buttons.done, callbackData(action.showEntry, [transaction.id]))]);
  return {
    text: `${entryText(db, actor, transaction, now)}\n\n${text.editHint}`,
    keyboard: InlineKeyboard.from(rows),
  };
}

/** The entry itself, without buttons: what it was, where it went, and the day and the author when they matter. */
export function entryText(db: Mon22rDb, actor: Actor, transaction: Transaction, now: Date): string {
  const { user } = actor;
  const names = new Map(listAccounts(db, user.id).map((account) => [account.id, account.name]));
  const nameOf = (item: Transaction): string => names.get(item.accountId) ?? "счёт";
  const day = whenLabel(localDay(new Date(transaction.occurredAt), user.timeZone), localDay(now, user.timeZone));
  const extra = [day, authorOf(db, actor, transaction)].flatMap((part) => part ?? []);
  const legs = getTransferLegs(db, user.id, transaction.id);
  if (legs !== null) return transferHtml(legs[0], legs[1], nameOf(legs[0]), nameOf(legs[1]), extra);
  return entryHtml(transaction, nameOf(transaction), categoryName(db, user.id, transaction), extra);
}

/** One line per removed entry, escaped for HTML, so that a wrong undo is noticed at once. */
export function describeDeleted(db: Mon22rDb, userId: string, deleted: readonly Transaction[]): string[] {
  const names = new Map(listAccounts(db, userId).map((account) => [account.id, account.name]));
  const nameOf = (item: Transaction): string => names.get(item.accountId) ?? "счёт";
  return deleted.flatMap((item) => {
    if (item.kind !== "transfer") return [entryLine(item, nameOf(item), categoryName(db, userId, item))];
    if (item.direction === "inflow") return [];
    const inflow = deleted.find(
      (other) => other.transferGroupId === item.transferGroupId && other.direction === "inflow",
    );
    return inflow === undefined ? [] : [transferLine(item, inflow, nameOf(item), nameOf(inflow))];
  });
}

/** Who wrote the entry, when it was somebody else. */
function authorOf(db: Mon22rDb, actor: Actor, transaction: Transaction): string | null {
  // Entries from before sharing carry no author: they are the owner's.
  const authorId = transaction.createdBy ?? actor.user.telegramId;
  if (authorId === null || authorId === actor.telegramId) return null;
  const author = listLedgerPeople(db, actor.user.id, { withPast: true }).find(
    ({ telegramId }) => telegramId === authorId,
  );
  return author === undefined || author.name.length === 0 ? null : author.name;
}

function categoryName(db: Mon22rDb, userId: string, transaction: Transaction): string | null {
  if (transaction.categoryId === null) return null;
  return listCategories(db, userId).find((item) => item.id === transaction.categoryId)?.name ?? null;
}

function categoryRows(db: Mon22rDb, userId: string, transaction: Transaction): InlineKeyboardButton[][] {
  const choices = listCategoriesByUse(db, userId)
    .slice(0, CATEGORY_BUTTONS)
    .flatMap(
      ({ id, name }) =>
        button(
          clip(id === transaction.categoryId ? `✓ ${name}` : name, 18),
          callbackData(action.setCategory, [transaction.id, id]),
        ) ?? [],
    );
  const rows: InlineKeyboardButton[][] = [];
  for (let index = 0; index < choices.length; index += PER_ROW) rows.push(choices.slice(index, index + PER_ROW));
  return rows;
}

function accountRows(accounts: readonly Account[], transaction: Transaction): InlineKeyboardButton[][] {
  const others = accounts.filter(
    (item) => !item.archived && item.currency === transaction.currency && item.id !== transaction.accountId,
  );
  return moveRows(others.slice(0, ACCOUNT_BUTTONS), transaction);
}

function moveRows(accounts: readonly Account[], transaction: Transaction): InlineKeyboardButton[][] {
  return accounts.flatMap(({ id, name }) => {
    const move = button(`→ ${name}`, callbackData(action.setAccount, [transaction.id, id]));
    return move === null ? [] : [[move]];
  });
}

function button(label: string, data: string | null): InlineKeyboardButton | null {
  return data === null ? null : InlineKeyboard.text(clip(label, 32), data);
}

function pushRow(rows: InlineKeyboardButton[][], row: readonly (InlineKeyboardButton | null)[]): void {
  const present = row.flatMap((item) => item ?? []);
  if (present.length > 0) rows.push(present);
}
