import type { Reading } from "../intents.js";
import { minorOf, scanAmounts } from "./amounts.js";
import { latestDay, peelDay } from "./dates.js";
import { type Line, unclear } from "./entries.js";
import { tidy } from "./note.js";
import { accountAt, instantOf, isCash, type Setting, settleAccount } from "./setting.js";
import { joinTokens, type Token } from "./tokens.js";
import { PREPOSITIONS, wordSet } from "./words.js";

/** Messages from a bank, pasted or forwarded: `Покупка 1 250,00 RSD MAXI 123 Карта *1234. Баланс: 53 200,00 RSD`. */

const PAID = wordSet(
  "покупка списание оплата платеж pokupka spisanie oplata platezh kupovina placanje isplata purchase payment",
);
const RECEIVED = wordSet("зачисление пополнение поступление zachislenie popolnenie postuplenie uplata priliv deposit");
const RETURNED = wordSet("возврат отмена vozvrat otmena refund povracaj");
const WITHDRAWN = wordSet("снятие выдача snyatie vydacha withdrawal");
const TRANSFERRED = wordSet("перевод perevod transfer");
/** People write `покупка` and `оплата` too; these words come from banks. */
const BANK_JARGON = /^(?:списание|зачисление|[a-z]+)$/;
/** From here on the bank tells what is left, not what was paid. */
const LEFT = /^(?:баланс|доступно|остаток|dostupno|balans|balance|ostatok|raspolozivo|stanje|available)$/;
const CARD = /^(?:карта|карты|карте|карту|счет|счета|card|karta|kartica|visa|mastercard|мир|mir|maestro)$/;
const CARD_CODE = /^(?:карта|счет|visa|mc|mir|мир|card|ecmc|maestro)\d{4}$/;

/** Nothing was paid: a code to type in, or a payment that did not go through. */
const NOT_A_PAYMENT =
  /^(?:код|пароль|отказ|отклонен[ао]?|отклонено|недостаточно|kod|otkaz|odbijen[ao]?|declined|otp|code)$/;

/** Whether a line begins with a word banks begin with. */
export function startsStatement(tokens: readonly Token[]): boolean {
  return isBankWord(tokens[0]);
}

function isBankWord(token: Token | undefined): boolean {
  return [PAID, RECEIVED, RETURNED, WITHDRAWN, TRANSFERRED].some((words) => words.has(token?.key ?? ""));
}

/** Reads one bank message. Null for anything that only starts with a similar word. */
export function readStatement(line: Line, setting: Setting): Reading | null {
  const { tokens } = line;
  const verb = tokens.findIndex(isBankWord);
  const tail = tokens.findIndex((token) => LEFT.test(token.key));
  if (isRefused(tokens, setting)) return unclear("not_understood");
  if ((verb === -1 && tail === -1) || line.tag !== null) return null;
  const word = tokens[verb]?.key ?? "";
  // `Доступно 45000 RSD. Покупка 1250 RSD` tells the balance first.
  const body = tail > verb ? tokens.slice(0, tail) : tail === -1 ? tokens : tokens.slice(verb);
  const marked = tail !== -1 || body.some((token, index) => isMask(body, index) || CARD_CODE.test(token.key));
  const paid = scanAmounts(withoutCard(body), setting.held).find((amount) => amount.currency !== null);
  if (paid === undefined || paid.currency === null) return null;
  // `MAGNIT 1250р Баланс: 5000р` has no verb, but nobody else writes two sums like that.
  if (verb === -1 && scanAmounts(tokens.slice(tail), setting.held).length !== 1) return null;
  // Without a balance or a card number only a bank's own word followed by the amount is enough.
  if (!marked && !(verb === 0 && paid.start === 1 && BANK_JARGON.test(word))) return null;
  const rest = withoutCard(body).filter(
    (token, index) => token !== tokens[verb] && (index < paid.start || index >= paid.end) && !SAYS_CAME.test(token.key),
  );
  const dated = peelDay([...rest, amountStandIn], setting.today);
  const settled = dated.said === null ? null : latestDay(dated.said, setting.today);
  const day = settled !== null && "day" in settled ? settled.day : null;
  const account = cardAccount(body, paid.currency, setting);
  const amountMinor = minorOf(paid.value, paid.currency, undefined);
  if (amountMinor === null || amountMinor <= 0) return unclear("bad_amount");
  const shared = {
    amountMinor,
    currency: paid.currency,
    occurredAt: instantOf(setting, day),
    ...(day === null ? {} : { dated: true as const }),
  };
  if (WITHDRAWN.has(word)) {
    const cash = setting.accounts.filter((entry) => isCash(entry) && entry.item.currency === paid.currency);
    const [only] = cash;
    return {
      type: "transfer",
      ...shared,
      sourceName: account?.name ?? null,
      destinationText: only?.item.name ?? "наличные",
      ...(account === null ? {} : { sourceId: account.id }),
      ...(cash.length === 1 && only !== undefined ? { destinationId: only.item.id } : {}),
    };
  }
  return {
    type: RECEIVED.has(word) || isReceived(body, word) ? "income" : RETURNED.has(word) ? "refund" : "expense",
    note: merchantOf(dated.rest),
    ...shared,
    categoryName: null,
    ...(account === null ? {} : { accountId: account.id }),
  };
}

/** `Код подтверждения 1234. Покупка 500 RSD`, `Отказ: недостаточно средств`, while `код 500` may be a note. */
function isRefused(tokens: readonly Token[], setting: Setting): boolean {
  const words = tokens.filter((token) => token.kind === "word");
  if (words.some((token) => /^сообща(?:йте|ть)$/.test(token.key))) return true;
  const told = words.some((token, index) => {
    if (!NOT_A_PAYMENT.test(token.key)) return false;
    return (
      !/^(?:код|пароль|kod|code)$/.test(token.key) ||
      /^(?:подтвержд|для|доступ|никому|za|for)/.test(words[index + 1]?.key ?? "")
    );
  });
  return told && (words.length > 2 || scanAmounts(tokens, setting.held).length > 0);
}

const SAYS_CAME = /^(?:вам|входящ(?:ий|ая)|зачислен|поступил|получен)$/;

/** `Перевод 5000р от Ивана`, `Вам перевод 5000р`, `Входящий платеж 5000р`: a transfer goes out unless it says that. */
function isReceived(tokens: readonly Token[], word: string): boolean {
  const before = tokens[tokens.findIndex(({ key }) => key === word) - 1]?.key ?? "";
  if (!TRANSFERRED.has(word)) return /^входящ/.test(before);
  return (
    before === "вам" || tokens.some(({ key }) => /^(?:от|ot|from)$/.test(key) || (key !== "вам" && SAYS_CAME.test(key)))
  );
}

/** Lets `peelDay` read `05.11` as a day: next to a bank's amount it always is one. */
const amountStandIn: Token = { text: "1", key: "1", kind: "number", index: Number.MAX_SAFE_INTEGER, spaced: true };

/** `*1234`, `**1234`, `*** 1234`. */
function isMask(tokens: readonly Token[], index: number): boolean {
  return /^\d{4}$/.test(tokens[index]?.key ?? "") && /^[*•·xх]$/.test(tokens[index - 1]?.key ?? "");
}

function withoutCard(tokens: readonly Token[]): readonly Token[] {
  return tokens.filter((token, index) => {
    if (isMask(tokens, index) || token.key === "*" || token.key === "•" || CARD_CODE.test(token.key)) return false;
    // `Карта 1234` without a mark is a card too; `MAXI 1234` is a shop and its number.
    return !(CARD.test(token.key) || (/^\d{4}$/.test(token.key) && CARD.test(tokens[index - 1]?.key ?? "")));
  });
}

/** The account that carries the card's last digits in its name. */
function cardAccount(tokens: readonly Token[], currency: string, setting: Setting) {
  for (const [index, token] of tokens.entries()) {
    const digits = isMask(tokens, index) || CARD.test(tokens[index - 1]?.key ?? "") ? token.key : token.key.slice(-4);
    if (!/^\d{4}$/.test(digits) || (digits !== token.key && !CARD_CODE.test(token.key))) continue;
    const hit = accountAt([{ ...token, key: digits, kind: "word" }], 0, setting);
    const account = settleAccount(hit, { written: currency });
    if (account !== null && account.currency === currency) return account;
  }
  return null;
}

/** The shop: words only, without terminal numbers and codes. */
function merchantOf(tokens: readonly Token[]): string {
  const words = tokens.filter((token) => token.kind !== "number" && !/\d{3,}/.test(token.key));
  const last = words.at(-1);
  // `списание 350р с карты`: the card is gone, and so is its preposition.
  const text = joinTokens(last !== undefined && PREPOSITIONS.has(last.key) ? words.slice(0, -1) : words)
    .replace(/[*#№"]/g, " ")
    .replace(/ {2,}/g, " ");
  return tidy(text);
}
