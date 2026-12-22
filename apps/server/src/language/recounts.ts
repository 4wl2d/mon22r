import type { Period } from "../intents.js";
import { minorOf, scanAmounts } from "./amounts.js";
import { isAccountWord } from "./forms.js";
import { isIdle, TOTALS } from "./headings.js";
import { findPeriod } from "./periods.js";
import { accountAt, type Setting, settleAccount } from "./setting.js";
import { LONGEST_ENTRY, type Token, without } from "./tokens.js";
import { isSpendingVerb, SPENDING_NOUNS } from "./words.js";

/**
 * A total sent as a message of its own, `итого 1150` after `кофе 350` and `такси 800`: it counts again what is written
 * already. Totals within one message are in `totals.ts`.
 */
export type Recount = {
  readonly amountMinor: number;
  /** Null when none is written. */
  readonly currency: string | null;
  /** `за сегодня`, `вчера`, `за неделю`. */
  readonly period: Period | null;
  /** `всего с карты 1150` counts only what was paid from it. */
  readonly accountId: string | null;
  /** False for `потратил 1150`, which is a total only when the sum is right. */
  readonly isSure: boolean;
};

const SURE = /^(?:итого?|итогов\S+|всего|общ(?:ая|ий|ее|им|ей)|вместе|суммарно|получается)$/;
const SPENT = /(?:тра(?:тил|чен)|^ушл)/;

/** Null for a line that names anything: `всего за продукты 1150` is a purchase. */
export function recountIn(tokens: readonly Token[], setting: Setting): Recount | null {
  if (tokens.length > LONGEST_ENTRY || tokens.some(({ key }) => key === "?")) return null;
  const [amount, other] = scanAmounts(tokens, setting.held);
  if (amount === undefined || other !== undefined || amount.unknownCurrency || amount.sign !== null) return null;
  const words = [...tokens.slice(0, amount.start), ...tokens.slice(amount.end)].filter(({ kind }) => kind !== "mark");
  const found = findPeriod(words, setting.today);
  const said = found === null ? words : [...words.slice(0, found.start), ...words.slice(found.end)];
  const isCounting = ({ key }: Token) =>
    TOTALS.has(key) || SURE.test(key) || SPENT.test(key) || SPENDING_NOUNS.has(key);
  const isEmpty = (token: Token) =>
    isCounting(token) || isIdle(token, setting) || /^(?:в|за|на|по|со?)$/.test(token.key) || isAccountWord(token.key);
  const place = said.findIndex((token, index) => !isCounting(token) && accountAt(said, index, setting) !== null);
  const hit = place === -1 ? null : accountAt(said, place, setting);
  const others = hit === null ? said : without(said, place, hit.end);
  if (!others.every(isEmpty)) return null;
  // `заплатил всего 500` is a price, and `вчера 500` an entry without a name.
  const isPaid = said.some(({ key }) => isSpendingVerb(key) && !SPENT.test(key));
  const spans = found !== null && words[found.start]?.key === "за";
  // `= 1150`.
  const isEqual = tokens[0]?.key === "=";
  if (!spans && !isEqual && !said.some(isCounting) && !isPaid) return null;
  const account = settleAccount(hit, { written: amount.currency, usual: setting.bareCurrency });
  const bareCurrency = account?.currency ?? setting.bareCurrency;
  const amountMinor = minorOf(amount.value, amount.currency, bareCurrency);
  if (amountMinor === null) return null;
  return {
    amountMinor,
    currency: amount.currency ?? bareCurrency ?? null,
    period: found?.period ?? null,
    accountId: account?.id ?? null,
    isSure: !isPaid && (spans || isEqual || said.some(({ key }) => SURE.test(key))),
  };
}
