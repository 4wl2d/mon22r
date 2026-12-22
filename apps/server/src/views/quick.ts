import { type FrequentEntry, listFrequentEntries, type Mon22rDb } from "@mon22r/db";
import { minorExponent, noteKey } from "@mon22r/domain";
import { Keyboard } from "grammy";
import { parsePhrase } from "../phrases.js";
import type { Actor } from "../view.js";
import { readWallet } from "../wallet.js";

const LINES = 9;
const PER_ROW = 3;
/** A longer line does not fit on a button. */
const LINE_LENGTH = 40;

/**
 * What this person writes most, as buttons that send the line for them.
 * Null when there is nothing to offer yet.
 */
export function quickKeyboard(
  db: Mon22rDb,
  actor: Actor,
  now: Date = new Date(),
): { readonly keyboard: Keyboard; readonly lines: readonly string[] } | null {
  const { user, telegramId } = actor;
  const { bareCurrency } = readWallet(db, user, telegramId);
  const lines = listFrequentEntries(db, user.id, { authorId: telegramId, limit: LINES * 2, minUses: 1, now })
    .map((entry) => ({ entry, line: lineOf(entry, bareCurrency) }))
    .filter(({ entry, line }) => line.length <= LINE_LENGTH && readsBack(line, entry, bareCurrency, now, user.timeZone))
    .slice(0, LINES)
    .map(({ line }) => line);
  if (lines.length === 0) return null;
  const keyboard = new Keyboard();
  lines.forEach((line, index) => {
    if (index > 0 && index % PER_ROW === 0) keyboard.row();
    keyboard.text(line);
  });
  return { keyboard: keyboard.resized().persistent(), lines };
}

/** `кофе 350`, `+зп 180000` or `кофе 4.50 GBP`, the way a person would type it. */
function lineOf(entry: FrequentEntry, bareCurrency: string): string {
  const exponent = minorExponent(entry.currency);
  const scale = 10 ** exponent;
  const fraction = entry.amountMinor % scale;
  const cents = fraction === 0 ? "" : `.${String(fraction).padStart(exponent, "0")}`;
  const amount = `${Math.trunc(entry.amountMinor / scale)}${cents}`;
  const currency = entry.currency === bareCurrency ? "" : ` ${entry.currency}`;
  const note = entry.description.replace(/\s+/gu, " ").trim();
  return `${entry.kind === "income" ? "+" : ""}${note} ${amount}${currency}`;
}

/** A note can hold anything, for example a number or the word «перевод». A button must send what it shows. */
function readsBack(line: string, entry: FrequentEntry, bareCurrency: string, now: Date, timeZone: string): boolean {
  const phrase = parsePhrase(line, now, timeZone, bareCurrency);
  return (
    phrase !== null &&
    phrase.type === entry.kind &&
    phrase.amountMinor === entry.amountMinor &&
    (phrase.currency ?? bareCurrency) === entry.currency &&
    noteKey(phrase.note) === noteKey(entry.description)
  );
}
