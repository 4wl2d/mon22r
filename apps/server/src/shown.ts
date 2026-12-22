import {
  getTransaction,
  getTransferLegs,
  listEntryMessages,
  listLedgerPeople,
  type Mon22rDb,
  messageLinkedAt,
  openLedger,
  readMessageLinks,
} from "@mon22r/db";
import type { Transaction } from "@mon22r/domain";
import { type Api, GrammyError, HttpError, InlineKeyboard } from "grammy";

import { action, callbackData } from "./callbacks.js";
import { messageOptions } from "./chat.js";
import { buttons, text } from "./copy.js";
import { describeDeleted, entryText, viewEntry } from "./entry-view.js";
import { MAX_FLOOD_WAIT_SECONDS, ONCE } from "./retry.js";
import type { Actor, View } from "./view.js";

/** A message of the bot that shows one entry, in the chat of anybody who works with the ledger. */
export type Shown = {
  readonly chatId: number;
  readonly messageId: number;
  readonly entryId: string;
  /** How the entry reads, for the case that it is removed. */
  readonly line: string;
  /** When the message was sent. It says `вчера` about the day before that. */
  readonly sentAt: Date;
};

/** Messages about one entry in one chat that are brought up to date with it, and all of them after one change. */
const REDRAWN = 3;
const REDRAWN_AT_ONCE = 20;

/**
 * The messages that show these entries. Ask before changing an entry: a removed one is no longer linked to anything.
 * `except` is a message of the person's own chat that is redrawn anyway. Lists of several entries are left as sent.
 */
export function messagesShowing(
  db: Mon22rDb,
  actor: Actor,
  entryIds: readonly string[],
  except?: number,
): readonly Shown[] {
  const people = listLedgerPeople(db, actor.user.id);
  const shown = [...new Set(entryIds.map((id) => confirmedId(db, actor.user.id, id)))].flatMap((entryId) => {
    const entry = getTransaction(db, actor.user.id, entryId);
    if (entry === null) return [];
    const rows = getTransferLegs(db, actor.user.id, entryId) ?? [entry];
    const line = describeDeleted(db, actor.user.id, rows).join("\n");
    // A private chat has the number of the person in it.
    return people.flatMap(({ telegramId: chatId }) =>
      listEntryMessages(db, chatId, entryId, "reply")
        .filter((messageId) => chatId !== actor.telegramId || messageId !== except)
        .filter((messageId) => readMessageLinks(db, { chatId, messageId }).length === 1)
        .slice(0, REDRAWN)
        .map((messageId) => {
          const sentAt = new Date(messageLinkedAt(db, { chatId, messageId }) ?? entry.createdAt);
          return { chatId, messageId, entryId, line, sentAt };
        }),
    );
  });
  return shown.slice(0, REDRAWN_AT_ONCE);
}

/** How often one message is tried, with the pauses in between when Telegram names none. */
const PAUSES_MS = [1000, 3000];

/**
 * Redraws a message the way its entry is now. The entry is read again before every attempt, so a late one cannot put
 * an old state back. One that cannot be edited any more stays as it is. Returns false when the chat gets no more
 * edits for now.
 */
export async function refreshShown(
  api: Api,
  db: Mon22rDb,
  { chatId, messageId, entryId, line, sentAt }: Shown,
  sleep: (ms: number) => Promise<void>,
): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    const session = openLedger(db, chatId);
    if (session === null) return true;
    const entry = getTransaction(db, session.user.id, entryId);
    const view =
      entry === null ? { text: text.undone(line) } : viewFor(db, { telegramId: chatId, ...session }, entry, sentAt);
    try {
      await api.editMessageText(chatId, messageId, view.text, messageOptions(view.keyboard), ONCE);
      return true;
    } catch (error) {
      const flood = error instanceof GrammyError ? error.parameters.retry_after : undefined;
      const isPassing = error instanceof HttpError || (error instanceof GrammyError && error.error_code >= 500);
      const pause = flood === undefined ? PAUSES_MS[attempt] : flood * 1000;
      if (flood !== undefined && (attempt > 0 || flood > MAX_FLOOD_WAIT_SECONDS)) return false;
      if ((flood === undefined && !isPassing) || pause === undefined) return true;
      await sleep(pause);
    }
  }
}

/** What somebody sees of an entry another person wrote: the entry, and a way to change it. */
export function noticeView(db: Mon22rDb, reader: Actor, entry: Transaction, now: Date): View {
  const edit = callbackData(action.editEntry, [entry.id]);
  return {
    text: entryText(db, reader, entry, now),
    keyboard: edit === null ? undefined : new InlineKeyboard().text(buttons.edit, edit),
  };
}

/** A transfer is confirmed as one thing, under the row the money left with. */
export function confirmedId(db: Mon22rDb, userId: string, transactionId: string): string {
  return getTransferLegs(db, userId, transactionId)?.[0].id ?? transactionId;
}

function viewFor(db: Mon22rDb, reader: Actor, entry: Transaction, now: Date): View {
  // Entries from before sharing carry no author: they are the owner's.
  const isOwn = (entry.createdBy ?? reader.user.telegramId) === reader.telegramId;
  return isOwn ? viewEntry(db, reader, entry, now) : noticeView(db, reader, entry, now);
}
