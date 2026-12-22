import { type Context, GrammyError, type InlineKeyboard, type Keyboard } from "grammy";

import type { View } from "./view.js";

type Markup = InlineKeyboard | Keyboard | { readonly remove_keyboard: true };

/** Every message goes out as HTML, without a link preview. */
export function messageOptions<T extends Markup>(markup?: T) {
  return {
    parse_mode: "HTML" as const,
    link_preview_options: { is_disabled: true },
    ...(markup === undefined ? {} : { reply_markup: markup }),
  };
}

/** Sends a message and returns its id. */
export async function say(ctx: Context, body: string, markup?: Markup): Promise<number> {
  const sent = await ctx.reply(body, messageOptions(markup));
  return sent.message_id;
}

export function show(ctx: Context, view: View): Promise<number> {
  return say(ctx, view.text, view.keyboard);
}

/**
 * Replaces the message a button belongs to and returns the id of the message that shows the view now.
 * Falls back to a new message when the old one can no longer be edited.
 */
export async function redraw(ctx: Context, view: View): Promise<number> {
  const current = ctx.callbackQuery?.message?.message_id;
  try {
    await ctx.editMessageText(view.text, messageOptions(view.keyboard));
    if (current !== undefined) return current;
  } catch (error) {
    // Telegram answers 400 when a double tap asks for the text that is already shown.
    if (isUnchanged(error) && current !== undefined) return current;
  }
  return show(ctx, view);
}

/** Takes the pressed button off a message that shows more than what the button is about. */
export async function dropPressed(ctx: Context): Promise<void> {
  const pressed = ctx.callbackQuery?.data;
  const rows = (ctx.callbackQuery?.message?.reply_markup?.inline_keyboard ?? [])
    .map((row) => row.filter((button) => !("callback_data" in button) || button.callback_data !== pressed))
    .filter((row) => row.length > 0);
  try {
    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: rows } });
  } catch (error) {
    if (!isUnchanged(error)) throw error;
  }
}

/** Replaces an earlier message of the bot. Returns false when it can no longer be edited. */
export async function rewrite(ctx: Context, messageId: number, view: View): Promise<boolean> {
  const chatId = ctx.chat?.id;
  if (chatId === undefined) return false;
  try {
    await ctx.api.editMessageText(chatId, messageId, view.text, messageOptions(view.keyboard));
    return true;
  } catch (error) {
    return isUnchanged(error);
  }
}

/**
 * Turns an answered setup question into its answer and takes its buttons away.
 * It is a courtesy: when the message cannot be edited, setup goes on without it.
 */
export async function settle(ctx: Context, body: string): Promise<void> {
  await ctx.editMessageText(body, messageOptions<InlineKeyboard>()).catch(() => undefined);
}

function isUnchanged(error: unknown): boolean {
  return error instanceof GrammyError && error.description.includes("message is not modified");
}
