import {
  acceptInvite,
  createInvite,
  getTransaction,
  getUser,
  getUserByTelegramId,
  hasAccess,
  leaveLedger,
  linkMessage,
  listLedgerPeople,
  type Mon22rDb,
  openLedger,
  readInvite,
  readPerson,
  removeMember,
} from "@mon22r/db";
import { LedgerError, type Transaction, type User } from "@mon22r/domain";
import type { Api, Context, InlineKeyboard } from "grammy";

import { action } from "./callbacks.js";
import { messageOptions, redraw, say, show } from "./chat.js";
import { text, toast } from "./copy.js";
import { describeDeleted, entryText } from "./entry-view.js";
import { errorFields, type Logger } from "./log.js";
import { noticeView, refreshShown, type Shown } from "./shown.js";
import type { Actor, View } from "./view.js";
import { confirmRemove, inviteOffer, inviteView } from "./views/people.js";
import { button, screen } from "./views/shared.js";

/** What Telegram passes after `/start` when somebody opens an invitation link. */
const INVITE_PAYLOAD = /^join_([A-Za-z0-9_-]{32})$/;
const TOKEN = /^[A-Za-z0-9_-]{32}$/;
/** More entries than this are told about as a number. */
const ANNOUNCE_LIMIT = 5;

export function inviteLink(botUsername: string, token: string): string {
  return `https://t.me/${botUsername}?start=join_${token}`;
}

/** The invitation token of a `/start` message, or null. */
export function invitationIn(message: string | undefined): string | null {
  const payload = /^\/start(?:@\w+)?\s+(\S+)\s*$/i.exec(message ?? "")?.[1];
  return payload === undefined ? null : (INVITE_PAYLOAD.exec(payload)?.[1] ?? null);
}

/**
 * Tells the people who share a ledger what the others did, and keeps the messages about an entry up to date.
 * All of it is sent in the background, one after another: somebody's slow chat must not hold up the bot, and a message
 * that cannot be sent never fails the action.
 */
export type Announcer = {
  entries(actor: Actor, transactions: readonly Transaction[]): void;
  /** Brings messages that show changed entries up to date, in everybody's chat and without a sound. */
  changed(shown: readonly Shown[]): void;
  statement(actor: Actor, created: number, account: string): void;
  joined(user: User, name: string): void;
  left(user: User, name: string): void;
  removed(telegramId: number): void;
  /** Resolves when everything asked for so far has been sent. */
  idle(): Promise<void>;
};

export function createAnnouncer(input: {
  readonly db: Mon22rDb;
  readonly api: Api;
  readonly allowed: ReadonlySet<number>;
  readonly log: Logger;
  readonly now: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
}): Announcer {
  const { db, api, allowed, log, now } = input;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let queue: Promise<void> = Promise.resolve();
  /** Messages that wait to be redrawn. Several changes in a row need one redraw. */
  const waiting = new Map<string, Shown>();

  async function send(chatId: number, view: View): Promise<number | null> {
    try {
      const sent = await api.sendMessage(chatId, view.text, messageOptions(view.keyboard));
      return sent.message_id;
    } catch (error) {
      // Most often the person has blocked the bot. Who it was stays out of the log.
      log.warn("notice not delivered", errorFields(error));
      return null;
    }
  }

  function readers(actor: Actor): readonly number[] {
    return listLedgerPeople(db, actor.user.id)
      .map(({ telegramId }) => telegramId)
      .filter((id) => id !== actor.telegramId && hasAccess(db, allowed, id) && readPerson(db, id).notifyShared);
  }

  const nameOf = (telegramId: number): string => readPerson(db, telegramId).name || text.somebody;

  /** Callers do not wait for a notice, so nothing may escape from here. */
  function inTurn(notify: () => Promise<unknown>): void {
    queue = queue.then(notify).then(
      () => undefined,
      (error: unknown) => log.error("notice failed", errorFields(error)),
    );
  }

  function tell(telegramId: number | null, body: string): void {
    if (telegramId !== null) inTurn(() => send(telegramId, { text: body }));
  }

  function refresh(shown: readonly Shown[]): void {
    for (const item of shown) {
      const key = `${item.chatId}:${item.messageId}`;
      waiting.set(key, item);
      inTurn(async () => {
        const next = waiting.get(key);
        waiting.delete(key);
        if (next === undefined || (await refreshShown(api, db, next, sleep))) return;
        for (const [other, { chatId }] of waiting) if (chatId === next.chatId) waiting.delete(other);
      });
    }
  }

  return {
    entries(actor, transactions) {
      // A transfer is one fact with two legs.
      const entries = transactions.filter((item) => item.kind !== "transfer" || item.direction === "outflow");
      if (entries.length === 0) return;
      for (const reader of readers(actor)) inTurn(() => tellEntries(actor, reader, entries));
    },

    changed: refresh,

    statement(actor, created, account) {
      const body = text.sharedStatement(nameOf(actor.telegramId), created, account);
      for (const reader of readers(actor)) tell(reader, body);
    },

    joined: (user, name) => tell(user.telegramId, text.joinedNotice(name || text.somebody)),
    left: (user, name) => tell(user.telegramId, text.leftNotice(name || text.somebody)),
    removed: (telegramId) => tell(telegramId, text.removedNotice),

    async idle() {
      let last: Promise<void> | undefined;
      while (last !== queue) {
        last = queue;
        await last;
      }
    },
  };

  /** Several entries under numbers, with a button for each. */
  function listedEntries(reader: Actor, entries: readonly Transaction[], now: Date): View {
    const listed = entries.slice(0, ANNOUNCE_LIMIT);
    const lines = listed.map((entry, index) => `${index + 1}. ${entryText(db, reader, entry, now)}`);
    if (entries.length > ANNOUNCE_LIMIT) lines.push(text.andMore(entries.length - ANNOUNCE_LIMIT));
    return screen([lines], [listed.map(({ id }, index) => button(String(index + 1), action.openEntry, [id]))]);
  }

  async function tellEntries(actor: Actor, reader: number, written: readonly Transaction[]): Promise<void> {
    const session = openLedger(db, reader);
    if (session === null || session.user.id !== actor.user.id) return;
    const own: Actor = { telegramId: reader, ...session };
    const current = () => written.flatMap(({ id }) => getTransaction(db, actor.user.id, id) ?? []);
    const entries = current();
    const [first] = entries;
    if (first === undefined) return;
    const isSingle = entries.length === 1;
    const sentAt = now();
    const messageId = await send(
      reader,
      isSingle ? noticeView(db, own, first, sentAt) : listedEntries(own, entries, sentAt),
    );
    if (messageId === null) return;
    const left = new Map(current().map((entry) => [entry.id, entry]));
    // One that was removed while the notice was on its way still takes its place in the list.
    const about = entries.map(({ id }) => (left.has(id) ? id : { text: "" }));
    linkMessage(db, { chatId: reader, messageId }, "reply", about, sentAt);
    if (isSingle && JSON.stringify(left.get(first.id)) !== JSON.stringify(first)) {
      const line = describeDeleted(db, actor.user.id, [first]).join("\n");
      refresh([{ chatId: reader, messageId, entryId: first.id, line, sentAt }]);
    }
  }
}

/** Inviting somebody, joining, leaving and removing, as steps of the conversation. */
export function createSharing(input: {
  readonly db: Mon22rDb;
  readonly allowed: ReadonlySet<number>;
  readonly log: Logger;
  readonly announce: Announcer;
  readonly appKeyboard: InlineKeyboard | undefined;
}) {
  const { db, allowed, log, announce, appKeyboard } = input;

  /** Why this person cannot use the invitation, or null when they can. */
  function obstacle(telegramId: number, token: string, now: Date): string | null {
    const invite = TOKEN.test(token) ? readInvite(db, token, now) : null;
    if (invite === null) return text.inviteGone;
    const session = openLedger(db, telegramId);
    if (session?.user.id === invite.userId) return session.role === "owner" ? text.inviteOwn : text.inviteAlready;
    const ownerId = getUser(db, invite.userId)?.telegramId;
    // Joining a ledger whose owner has lost access would lead into a closed one.
    if (invite.state !== "open" || ownerId == null || !allowed.has(ownerId)) return text.inviteGone;
    if (session?.role === "member") return text.inviteBusy;
    if (session !== null && listLedgerPeople(db, session.user.id).length > 1) return text.inviteHasMembers;
    return null;
  }

  return {
    /** `/start join_…`: who invites, and what joining means. Nothing changes until the button is pressed. */
    async offer(ctx: Context, telegramId: number, token: string, now: Date): Promise<void> {
      const reason = obstacle(telegramId, token, now);
      const invite = reason === null ? readInvite(db, token, now) : null;
      if (invite === null) {
        await say(ctx, reason ?? text.inviteGone);
        return;
      }
      await show(ctx, inviteOffer(invite.ownerName, token, getUserByTelegramId(db, telegramId) !== null));
    },

    async join(ctx: Context, person: { telegramId: number; name: string }, token: string, now: Date): Promise<void> {
      const reason = obstacle(person.telegramId, token, now);
      if (reason !== null) {
        await redraw(ctx, { text: reason });
        return;
      }
      let user: User;
      try {
        user = acceptInvite(db, token, person, now).user;
      } catch (error) {
        if (!(error instanceof LedgerError)) throw error;
        // Somebody else used it, or the ledger filled up, between the check and the write.
        await redraw(ctx, { text: text.inviteGone });
        return;
      }
      log.info("person joined a ledger", { updateId: ctx.update.update_id });
      const owner = user.telegramId === null ? "" : readPerson(db, user.telegramId).name;
      await redraw(ctx, { text: text.joined(owner), keyboard: appKeyboard });
      announce.joined(user, person.name);
    },

    /** A new invitation as a view with the link in it. */
    invite(ctx: Context, actor: Actor, now: Date): View {
      if (actor.role !== "owner") return { text: text.inviteOwnerOnly };
      try {
        const invite = createInvite(db, actor.user.id, actor.telegramId, now);
        const name = readPerson(db, actor.telegramId).name;
        return inviteView(
          inviteLink(ctx.me.username ?? "", invite.token),
          invite.expiresAt,
          name,
          invite.id,
          actor.user.timeZone,
        );
      } catch (error) {
        if (error instanceof LedgerError && error.code === "conflict") return { text: text.inviteFull };
        throw error;
      }
    },

    /** Asks before removing. A button from an old list may name somebody who has left since. */
    async askRemove(ctx: Context, actor: Actor, memberId: number): Promise<string | undefined> {
      if (actor.role !== "owner") return toast.ownerOnly;
      const member = listLedgerPeople(db, actor.user.id).find(
        ({ telegramId, role }) => telegramId === memberId && role === "member",
      );
      if (member === undefined) return toast.alreadyRemoved;
      await redraw(ctx, confirmRemove(member.name || text.somebody, memberId));
      return undefined;
    },

    async remove(ctx: Context, actor: Actor, memberId: number): Promise<string | undefined> {
      if (actor.role !== "owner") return toast.ownerOnly;
      const name = readPerson(db, memberId).name || text.somebody;
      if (!removeMember(db, actor.user.id, actor.telegramId, memberId)) return toast.alreadyRemoved;
      await redraw(ctx, { text: text.removedMember(name) });
      announce.removed(memberId);
      return undefined;
    },

    async leave(ctx: Context, actor: Actor): Promise<void> {
      const name = readPerson(db, actor.telegramId).name;
      const user = leaveLedger(db, actor.telegramId);
      if (user === null) return;
      await redraw(ctx, { text: text.left });
      announce.left(user, name);
    },
  };
}
