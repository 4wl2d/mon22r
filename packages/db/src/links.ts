import { and, desc, eq, isNull, lt, max, min } from "drizzle-orm";

import type { Mon22rDb } from "./client.js";
import { LINKS_SINCE_KEY } from "./migrate.js";
import { messageLinks, transactions } from "./schema.js";
import { readState } from "./state.js";

/**
 * `source` is a message somebody wrote entries in, `reply` is the bot's confirmation, `about` is any other message
 * that concerns one entry: a person's answer that changed it, a question of the bot.
 */
export type MessageRole = "source" | "about" | "reply";

type ChatMessage = { readonly chatId: number; readonly messageId: number };

export type MessageLink = {
  readonly role: MessageRole;
  /** A line of a person's message, what a confirmation shows besides entries, or what was asked about an entry. */
  readonly text: string;
  /** Null when the entry is deleted, and for a line that never was one. */
  readonly transactionId: string | null;
};

export type MessageLine = {
  /** The line as it was written. */
  readonly text: string;
  readonly transactionId: string | null;
};

/**
 * Remembers which entries a chat message is about, replacing what was known about that message.
 * This is what lets somebody answer the bot's confirmation and change the entry.
 * A text stands for something else the message shows: a limit, a plan, a balance. Next to an entry it says
 * what the message asked about it.
 */
export function linkMessage(
  db: Mon22rDb,
  message: ChatMessage,
  role: "about" | "reply",
  about: readonly (string | { readonly text: string; readonly transactionId?: string })[],
  now: Date = new Date(),
): void {
  const rows = about.map((item) =>
    typeof item === "string"
      ? { text: "", transactionId: item }
      : { text: item.text, transactionId: item.transactionId ?? null },
  );
  replaceRows(db, message, role, rows, now);
}

/**
 * Remembers a message line by line with the entry each line became, so that editing the message later changes
 * the entries whose lines changed and no others.
 */
export function saveMessageLines(
  db: Mon22rDb,
  message: ChatMessage,
  lines: readonly MessageLine[],
  now: Date = new Date(),
): void {
  replaceRows(db, message, "source", lines, now);
}

function replaceRows(
  db: Mon22rDb,
  { chatId, messageId }: ChatMessage,
  role: MessageRole,
  lines: readonly MessageLine[],
  now: Date,
): void {
  const apply = db.sqlite.transaction(() => {
    const createdAt = messageLinkedAt(db, { chatId, messageId }) ?? now.toISOString();
    db.orm.delete(messageLinks).where(sameMessage({ chatId, messageId })).run();
    lines.forEach(({ text, transactionId }, line) => {
      db.orm.insert(messageLinks).values({ chatId, messageId, line, role, text, transactionId, createdAt }).run();
    });
  });
  apply();
}

/** An entry was written anew in place of another one: whatever was about that is about this one now. */
export function moveMessageLinks(db: Mon22rDb, fromId: string, toId: string): void {
  db.orm.update(messageLinks).set({ transactionId: toId }).where(eq(messageLinks.transactionId, fromId)).run();
}

/** When a message was first remembered, which is about when it was sent. Null when it is not known. */
export function messageLinkedAt(db: Mon22rDb, message: ChatMessage): string | null {
  const first = db.orm
    .select({ at: min(messageLinks.createdAt) })
    .from(messageLinks)
    .where(sameMessage(message))
    .get();
  return first?.at ?? null;
}

/** What a message is about, in the order it was written. Empty when the message is not known. */
export function readMessageLinks(db: Mon22rDb, message: ChatMessage): readonly MessageLink[] {
  return db.orm
    .select({ role: messageLinks.role, text: messageLinks.text, transactionId: messageLinks.transactionId })
    .from(messageLinks)
    .where(sameMessage(message))
    .orderBy(messageLinks.line)
    .all()
    .map(({ role, ...link }) => ({ ...link, role: role === "reply" || role === "about" ? role : "source" }));
}

/** The lines of a message somebody wrote entries in. Empty when it is not known. */
export function readMessageLines(db: Mon22rDb, message: ChatMessage): readonly MessageLine[] {
  return db.orm
    .select({ text: messageLinks.text, transactionId: messageLinks.transactionId })
    .from(messageLinks)
    .where(and(sameMessage(message), eq(messageLinks.role, "source")))
    .orderBy(messageLinks.line)
    .all();
}

/** Messages of one chat about an entry, newest first: the bot's confirmations, or those it was written in. */
export function listEntryMessages(
  db: Mon22rDb,
  chatId: number,
  transactionId: string,
  role: "source" | "reply",
): readonly number[] {
  return db.orm
    .select({ messageId: messageLinks.messageId })
    .from(messageLinks)
    .where(
      and(eq(messageLinks.chatId, chatId), eq(messageLinks.transactionId, transactionId), eq(messageLinks.role, role)),
    )
    .orderBy(desc(messageLinks.messageId))
    .all()
    .map(({ messageId }) => messageId);
}

/**
 * Messages older than this were recorded without links. An older release that ran for a while after a rollback
 * wrote none either; its entries carry no author.
 */
export function linksSince(db: Mon22rDb): Date {
  const stored = new Date(readState(db, LINKS_SINCE_KEY) ?? 0);
  const unlinked = db.orm
    .select({ last: max(transactions.createdAt) })
    .from(transactions)
    .where(isNull(transactions.createdBy))
    .get();
  const last = new Date(unlinked?.last ?? 0);
  return last > stored ? last : stored;
}

export function pruneMessageLinks(db: Mon22rDb, olderThan: Date): number {
  return db.orm.delete(messageLinks).where(lt(messageLinks.createdAt, olderThan.toISOString())).run().changes;
}

function sameMessage(message: ChatMessage) {
  return and(eq(messageLinks.chatId, message.chatId), eq(messageLinks.messageId, message.messageId));
}
