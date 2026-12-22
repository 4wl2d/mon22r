import { createAccount, createUser, listAccounts, listTransactions, type Mon22rDb, writeState } from "@mon22r/db";
import type { User } from "@mon22r/domain";
import type { Bot } from "grammy";
import type { Update } from "grammy/types";

import { createBot } from "../src/bot.js";
import { createWallet, memoryDatabase, recordingLogger, TEST_TOKEN } from "./helpers.js";

export const OWNER = 42;
export const GUEST = 77;
export const now = new Date("2026-11-12T10:00:00.000Z");

const botInfo = {
  id: 1,
  is_bot: true,
  first_name: "mon22r",
  username: "mon22r_test_bot",
  can_join_groups: false,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
} as Bot["botInfo"];

/** One call the bot made to Telegram. `messageId` is the message it sent or changed. */
export type Sent = {
  readonly method: string;
  readonly payload: Record<string, unknown>;
  readonly messageId: number | null;
};
type Button = { readonly text: string; readonly callback_data?: string; readonly url?: string };

const NAMES = new Map([
  [OWNER, "Аня"],
  [GUEST, "Боря"],
]);

/** A bot whose calls to Telegram are recorded instead of sent, and ways to talk to it. */
export function openChat(
  db: Mon22rDb,
  options?: {
    clock?: () => Date;
    /** Who may use the bot without an invitation. */
    allowed?: ReadonlySet<number>;
    files?: Record<string, string>;
    /** Number of the first update, for a bot that goes on after a restart. */
    from?: number;
    /** Makes the stand-in refuse a call the way Telegram refuses a bad request. */
    reject?: (method: string, payload: Record<string, unknown>) => boolean;
  },
) {
  // The tests live in November 2026; entries made since then know which message they came from.
  writeState(db, "capture.links_since", "2026-11-01T00:00:00.000Z");
  const sent: Sent[] = [];
  const logger = recordingLogger();
  const clock = options?.clock ?? (() => now);
  const { bot, announce } = createBot({
    token: TEST_TOKEN,
    db,
    allowed: options?.allowed ?? new Set([OWNER]),
    miniAppUrl: "https://ledger.test",
    now: clock,
    log: logger.log,
    botInfo,
    downloadFile: async (path) => new TextEncoder().encode(options?.files?.[path] ?? ""),
  });
  let nextMessage = 1000;
  // The last transformer installed runs first, so no call leaves the process.
  bot.api.config.use(async (_prev, method, rawPayload) => {
    const payload = rawPayload as Record<string, unknown>;
    const refused = options?.reject?.(method, payload) === true;
    const isNew = method === "sendMessage" || method === "sendDocument";
    if (isNew) nextMessage += 1;
    const messageId = isNew ? nextMessage : method === "editMessageText" ? Number(payload.message_id) : null;
    sent.push({ method, payload, messageId });
    if (refused) return { ok: false, error_code: 400, description: "Bad Request: simulated" } as never;
    const result =
      method === "getFile"
        ? { file_id: "f", file_unique_id: "u", file_path: "statement.csv" }
        : messageId === null
          ? true
          : { message_id: messageId, date: 1, chat: { id: payload.chat_id, type: "private" } };
    return { ok: true, result } as never;
  });

  let nextUpdate = options?.from ?? 1;
  let seconds = Math.floor(now.getTime() / 1000);
  const texts = new Map<number, { date: number; answered?: object }>();

  async function deliver(update: unknown): Promise<Sent[]> {
    const before = sent.length;
    await bot.handleUpdate(update as Update);
    // What goes to the others, and redraws of older messages, are sent in the background.
    await announce.idle();
    return sent.slice(before);
  }

  const person = (id: number) => ({ id, is_bot: false, first_name: NAMES.get(id) ?? "A" });

  const messageFrom = (id: number, messageId: number, body: Record<string, unknown>, chatType = "private") => ({
    message_id: messageId,
    date: seconds,
    chat: { id, type: chatType, first_name: "A" },
    from: person(id),
    ...body,
  });

  return {
    sent,
    announce,
    lines: logger.lines,
    deliver,
    /** The id the next message or button press will arrive with. */
    get nextId() {
      return nextUpdate;
    },
    async say(message: string, from = OWNER, chatType = "private") {
      const id = nextUpdate++;
      seconds = Math.floor(clockOr(clock, seconds) / 1000);
      texts.set(id, { date: seconds });
      return deliver({ update_id: id, message: messageFrom(from, id, { text: message }, chatType) });
    },
    /** Answers a message with Telegram's reply. */
    async reply(to: Sent | undefined, message: string, from = OWNER) {
      const id = nextUpdate++;
      seconds = Math.floor(clockOr(clock, seconds) / 1000);
      const target = {
        message_id: to?.messageId ?? 0,
        date: seconds,
        chat: { id: from, type: "private" },
        from: to?.payload.from ?? { id: 1, is_bot: true, first_name: "mon22r" },
        text: to === undefined ? "…" : textOf(to).replace(/<[^>]+>/g, ""),
        reply_markup: to?.payload.reply_markup,
      };
      texts.set(id, { date: seconds, answered: target });
      return deliver({
        update_id: id,
        message: messageFrom(from, id, { text: message, reply_to_message: target }),
      });
    },
    /** Changes the text of an earlier message. `messageId` is the update id it was said with. */
    async edit(messageId: number, message: string, from = OWNER) {
      const id = nextUpdate++;
      const answered = texts.get(messageId)?.answered;
      const body = messageFrom(from, messageId, {
        text: message,
        edit_date: seconds + 60,
        ...(answered === undefined ? {} : { reply_to_message: answered }),
      });
      return deliver({ update_id: id, edited_message: { ...body, date: texts.get(messageId)?.date ?? seconds } });
    },
    async press(data: string, from = OWNER, under?: Sent) {
      const id = nextUpdate++;
      return deliver({
        update_id: id,
        callback_query: {
          id: String(id),
          chat_instance: "1",
          from: person(from),
          data,
          message: {
            message_id: under?.messageId ?? 500,
            date: seconds,
            chat: { id: from, type: "private", first_name: "A" },
            from: { id: 1, is_bot: true, first_name: "mon22r" },
            text: under === undefined ? "entry" : textOf(under).replace(/<[^>]+>/g, ""),
            reply_markup: under?.payload.reply_markup,
          },
        },
      });
    },
    /** Presses a button by its label. */
    async tap(under: Sent | undefined, label: string, from = OWNER) {
      return this.press(dataOf(under, label), from, under);
    },
  };
}

function clockOr(clock: () => Date, seconds: number): number {
  try {
    return clock().getTime();
  } catch {
    return seconds * 1000;
  }
}

/** Entries of a ledger, first written first, as `kind amount currency note @account`. */
export function ledger(db: Mon22rDb, userId = "user-a"): string[] {
  const names = new Map(listAccounts(db, userId).map((account) => [account.id, account.name]));
  return [...listTransactions(db, userId)]
    .reverse()
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .map((row) =>
      [row.kind, row.amountMinor / 100, row.currency, row.description, `@${names.get(row.accountId)}`]
        .filter((part) => part !== "")
        .join(" "),
    );
}

/** A chat with the owner of a ledger that has cash and money on cards. `pass` moves the clock on by minutes. */
export function open(db = memoryDatabase()) {
  const user = readyOwner(db);
  const cash = createAccount(db, user.id, { name: "Наличные", currency: "RSD" });
  let minutes = 0;
  const chat = openChat(db, { clock: () => new Date(now.getTime() + minutes * 60_000) });
  return {
    db,
    user,
    chat,
    cash,
    pass(count: number) {
      minutes += count;
    },
  };
}

export function readyOwner(db: Mon22rDb): User {
  const user = createUser(db, { id: "user-a", telegramId: OWNER, homeCurrency: "RSD", timeZone: "Europe/Belgrade" });
  createWallet(db, user.id);
  return user;
}

export function textOf(call: Sent | undefined): string {
  return String(call?.payload.text);
}

export function buttons(call: Sent | undefined): Button[] {
  const markup = call?.payload.reply_markup as { inline_keyboard?: Button[][] } | undefined;
  return (markup?.inline_keyboard ?? []).flat();
}

export function labels(call: Sent | undefined): string[] {
  return buttons(call).map((button) => button.text);
}

export function dataOf(call: Sent | undefined, label: string): string {
  const data = buttons(call).find((button) => button.text === label)?.callback_data;
  if (data === undefined) throw new Error(`No button "${label}" among: ${labels(call).join(", ")}`);
  return data;
}
