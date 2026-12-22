import type { LedgerRole } from "@mon22r/db";
import type { User } from "@mon22r/domain";
import type { InlineKeyboard } from "grammy";

/** One chat message: Telegram HTML, and the buttons under it. */
export type View = { readonly text: string; readonly keyboard?: InlineKeyboard };

/** Who is talking to the bot or the API, and the ledger they work with. `user` is the ledger, not the person. */
export type Actor = {
  readonly telegramId: number;
  readonly role: LedgerRole;
  readonly user: User;
};
