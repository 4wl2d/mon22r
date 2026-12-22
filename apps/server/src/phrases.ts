import type { ParsedAmount } from "@mon22r/domain";

import {
  type Correction,
  isMovement,
  isParsedPhrase,
  type MessageItem,
  type MovementPhrase,
  type ParsedPhrase,
  type Reading,
  type ReadingContext,
  type UnclearPhrase,
} from "./intents.js";
import { minorOf, scanAmounts } from "./language/amounts.js";
import { readChange } from "./language/corrections.js";
import { currencyWord, hasCoins } from "./language/currencies.js";
import { isPast, peelDay } from "./language/dates.js";
import { plainText } from "./language/edges.js";
import { type Line, readEntry, type Surroundings, unclear } from "./language/entries.js";
import { correctedLine, type Fix, findFix, type RecentEntry, withoutOpening } from "./language/fixes.js";
import { thingsIn } from "./language/goods.js";
import { cutMessage } from "./language/pieces.js";
import { readQuestion, withoutPreface } from "./language/questions.js";
import { type Recount, recountIn } from "./language/recounts.js";
import { readPart, readRefusal } from "./language/refusals.js";
import { endOfPlan } from "./language/removals.js";
import { readRequest } from "./language/requests.js";
import { type Setting, settingOf } from "./language/setting.js";
import { readBalance, readLimit, readSchedule } from "./language/standing.js";
import { readStatement, startsStatement } from "./language/statements.js";
import { cleanText, joinTokens, LONGEST_ENTRY, type Token, tagOf, tokenize } from "./language/tokens.js";
import { isTotal, type Piece } from "./language/totals.js";
import { readTransfer } from "./language/transfers.js";
import { isPastVerb, noteOfVerb, PREPOSITIONS } from "./language/words.js";

/**
 * Turns a chat message into what it asks for. The grammar is deterministic: the text is cut into entries, each
 * entry into tokens, and the readers below try it from the most specific to the plain expense that is left over.
 * Every reader removes what it understood; the rest is the note.
 */

const READERS: readonly ((line: Line, setting: Setting) => Reading | null)[] = [
  readStatement,
  readCorrected,
  readQuestion,
  readLimit,
  readSchedule,
  readBalance,
  readRefusal,
  readTransfer,
  readPart,
  readEntry,
];

/** Reads a whole message: one item per entry. Nothing for an empty one. */
export function readMessage(text: string, context: ReadingContext): readonly MessageItem[] {
  const setting = settingOf(context);
  const message = plainText(text, setting);
  if (message === "") return [];
  const single = message.replaceAll("\n", " ");
  const statement = readWholeStatement(message, setting);
  if (statement !== null) return [{ source: message, reading: statement }];
  if (message.startsWith("/")) return [{ source: single, reading: unclear("not_understood") }];
  const pieces = cutMessage(message, setting);
  const items = pieces.map((piece) => readAny(piece, setting));
  // `сколько осталось на кафе? кофе 250` asks first, and `кофе 350, сколько стоит евро` cannot be answered.
  const isBoth =
    items.some(({ reading }, index) => reading.type === "question" || pieces[index]?.asks === true) &&
    items.some((item) => hasMovedMoney(item.reading));
  const request = isBoth ? null : requestIn(message, setting);
  if (request !== null) return [{ source: single, reading: request }];
  return items.length === 0 ? [{ source: single, reading: unclear("not_understood") }] : items;
}

function readAny({ source, around, asks }: Piece, setting: Setting): MessageItem {
  const request = asks === true ? requestIn(source, setting) : reminderIn(source, setting);
  const reading = request ?? readPiece(source, around, setting);
  return { source, reading, ...(isUnfinished(reading) ? { around } : {}) };
}

type Unfinished = UnclearPhrase & { readonly reason: "no_amount" | "no_price" };

/** `снял наличные`, `жду зарплату 25 ноября`, `купил 100 евро`: only the amount is missing, so it can be asked for. */
export function isUnfinished(reading: Reading): reading is Unfinished {
  return reading.type === "unclear" && (reading.reason === "no_amount" || reading.reason === "no_price");
}

/**
 * `снял наличные`, then `5000`: the words are read again together with the number. Null when the answer is not an
 * amount, with a day or an account at most, and for an entry of its own: `в лидле 3400`, `от мамы 5000`. It is still
 * unclear after `купил евро`, then `100`: the price is missing.
 */
export function readAnswered(
  { source, reading, around }: MessageItem,
  answer: string,
  context: ReadingContext,
): (MessageItem & { readonly reading: ParsedPhrase | UnclearPhrase }) | null {
  // Two sums, one under the other.
  if (/\d.*\n[\s\S]*\d/.test(answer)) return null;
  const setting = settingOf(context);
  // `ноль` and `минус 500` are answers about a balance.
  const said = plainText(answer, setting)
    .replace(/^\+\s*/, "")
    .replace(/^минус\s+/i, "-")
    .replace(/^(?:ноль|нуль)$/i, "0");
  // `купил 100 евро`, then `11700`, `за 11700` or `по 117`.
  const isPrice = reading.type === "unclear" && reading.reason === "no_price";
  const [lead, sum] = isPrice ? priceIn(said) : ["", said];
  const undated = joinTokens(peelDay(tokenize(sum), setting.today).rest).replace(/^-\s*/, "");
  const { amountMinor, currency, accountId, occurredAt, ...more } = readChange(undated, setting) ?? {};
  const isAmount = amountMinor !== undefined && Object.values(more).every((value) => value === undefined);
  if (!isAmount && undated !== "0") return null;
  const words = tokenize(source);
  const place = isPrice ? -1 : words.findIndex((_, index) => isMoneyAsked(words, index, currency ?? null));
  // A gap keeps `план зп 5` and `500` from making 5500.
  const added = tokenize(`${lead} ${sum}`).map((token) => ({ ...token, index: words.length + 1 + token.index }));
  const joined =
    place === -1
      ? [...words, ...added]
      : tokenize(
          [words.slice(0, place), added, words.slice(currency == null ? place : place + 1)].map(joinTokens).join(" "),
        );
  const read = readLine(lineOf(joined, around), setting);
  // `снял 5000` says all of it once more.
  const own = readSum(sum, context) === null ? parseAlone(sum, context) : null;
  const isOther = own !== null && (isMovement(own) || (isParsedPhrase(read) && read.type !== own.type));
  if (isOther && !/^(?:в|на)\s+банк/iu.test("note" in own ? own.note : "")) return null;
  const isWhole = read.type === "unclear" || (isParsedPhrase(read) && read.type !== "expense");
  return {
    source: joinTokens(joined),
    reading: isWhole ? read : unclear(isPrice ? "no_price" : "no_amount"),
    ...(around === undefined ? {} : { around }),
  };
}

/** Words that only go with a sum: `это 600 динаров`, `думаю, 350`, `350 за двоих`, `350, но вчера`, `350 с чаевыми`. */
const WITH_SUM = new RegExp(
  String.raw`(?<![\p{L}\p{N}-])(?:${[
    String.raw`(?:за|на)\s+(?:вс[её](?:\s+про\s+вс[её])?|всех|об[ае]|обоих|обеих|двоих|троих|четверых|раз|это|н(?:их|его|е[её]))`,
    String.raw`в\s+(?:итоге|сумме|общем|целом|месяц|обед)|у\s+(?:меня|нас)|с\s+(?:человека|каждого)|по\s+(?:чеку|акции|скидке)`,
    String.raw`(?:общая|вся)\s+сумма|(?:моя|наша)\s+(?:часть|доля)|(?:чек|сч[её]т)(?:\s+на(?=\s+\d))?`,
    String.raw`как\s+(?:обычно|всегда)|не\s+(?:больше|меньше|помню)`,
    // `с мужем`, `с большой скидкой`, but not `с нашей карты`.
    String.raw`со?(?:\s+\p{L}+(?:[оеё][мй]|ью|[аяиы]ми|[иы]м)){1,2}(?!\s+\p{L})|с\s+чем-то|(?:без|включая)\s+\p{L}+`,
    "это|вс[её]|был[аои]?|стало|будет|вместе|всего|итого|получ(?:илось|ается)|вы(?:шло|ходит)|оказалось|цена|стоимость",
    "кажется|думаю|наверное?|по-моему|точно|максимум|минимум|опять|снова|целиком|полностью|лишь|аж|целых|дорого",
    "тогда|значит|ладно|короче|давай|поставь|пусть|да|ага|но|только|правда|прич[её]м",
  ].join("|")})(?![\p{L}\p{N}-])`,
  "giu",
);
const COUNT = /^(?:\d+|дв[ае]|три|четыре|пять|шесть|семь|восемь|девять|десять|десяток|пар[ау]|[хx]\d*|\d+[хx])$/;
const COUNTED =
  /^(?:шт|штук\p{L}?|к?г|грамм\p{L}*|кило|м?л|литр\p{L}?|пач(?:ек|к\p{L})|бутыл\p{L}+|бан(?:ок|к\p{L})|порци\p{L}|упаков\p{L}+|чаш\p{L}+|кружк?\p{L}+|стакан\p{L}*|раза?)$/u;

/** `10 шт`, `две пачки`, `пара`: how many there were of what was asked about. */
export function isCount(text: string): boolean {
  const [first, ...others] = tokenize(text).filter(({ kind }) => kind !== "mark");
  return (
    first !== undefined && COUNT.test(first.key) && others.every(({ key }) => COUNT.test(key) || COUNTED.test(key))
  );
}

/**
 * The sum that a message consists of: `это 600 динаров`, `350 вместе`, `2 штуки 500`. Null when it says something of
 * its own, such as `снял 5000`, `от мамы 5000` or `в лидле 3400`.
 */
export function readSum(message: string, context: ReadingContext): MovementPhrase | null {
  // `350?` is not sure.
  const text = message.replace(WITH_SUM, " ").replace(/\?+\s*$/, "");
  // `350 вместе 120` holds two sums.
  if (countNumbers(text) !== countNumbers(message)) return null;
  const reading = parseAlone(text, context);
  if (reading === null || !isMovement(reading)) return null;
  // `👍 350` has a note without a word.
  return !/[\p{L}\p{N}]/u.test(reading.note) || isCount(reading.note) ? reading : null;
}

function countNumbers(text: string): number {
  return text.match(/\d[\d\s.,]*/g)?.length ?? 0;
}

/** Null for several entries, and for one that lacks something. */
function parseAlone(text: string, context: ReadingContext): ParsedPhrase | null {
  const [item, ...more] = readMessage(text, context);
  return item !== undefined && more.length === 0 && isParsedPhrase(item.reading) ? item.reading : null;
}

/** `обменял евро на динары`, then `100` or `100 евро`: the number counts the money that was named first. */
function isMoneyAsked(words: readonly Token[], index: number, currency: string | null): boolean {
  const [before, named] = [words[index - 1], currencyWord(words[index])];
  if (named === null || before?.kind !== "word" || PREPOSITIONS.has(before.key)) return false;
  return currency === null || ("code" in named && named.code === currency);
}

function priceIn(said: string): readonly [lead: string, sum: string] {
  const [begins = "", rate] = /^(?:(по\s+курсу|по|курс)|за)\s+/i.exec(said) ?? [];
  return [rate === undefined ? "за" : "по", said.slice(begins.length)];
}

/** `напоминай в 9 вечера` and `выключи напоминания` under `кофе 350` are the same commands as alone. */
function reminderIn(source: string, setting: Setting): Reading | null {
  const request = /напомин/i.test(source) ? requestIn(source, setting) : null;
  return request?.type === "command" && request.name === "remind" ? request : null;
}

/** Reads a reply to the confirmation of an entry. Null for an empty text and for `/commands`. */
export function readCorrection(text: string, context: ReadingContext): Correction | null {
  const setting = settingOf(context);
  const reply = plainText(text, setting).replaceAll("\n", " ");
  if (reply === "" || reply.startsWith("/")) return null;
  return readChange(reply, setting);
}

/** What a message corrects among the entries written just before it. Null when it corrects nothing. */
export function readFix(
  text: string,
  context: ReadingContext,
  recent: readonly (readonly (RecentEntry | null)[])[],
): Fix | null {
  const message = plainText(text, settingOf(context));
  if (message.includes("\n")) return null;
  return findFix(message, recent, (bareCurrency = context.bareCurrency) => settingOf({ ...context, bareCurrency }));
}

/** A total of what was written before: `итого 1150`. Null for anything else. */
export function readRecount(text: string, context: ReadingContext): Recount | null {
  const setting = settingOf(context);
  const message = plainText(text, setting);
  return message.includes("\n") ? null : recountIn(tokenize(message), setting);
}

/** A payment or a plan that should not come back: `больше не жду зарплату`. */
export function readPlanEnd(text: string): ReturnType<typeof endOfPlan> {
  return endOfPlan(tokenize(cleanText(text)));
}

/** An answer to a question may begin like a correction: `нет, 450`, `ой, 450`. `полторы` is short for the thousands. */
export function plainAnswer(text: string, context: ReadingContext): string {
  const setting = settingOf(context);
  return withoutOpening(plainText(text, setting), setting).replace(/^полторы$/i, "полторы тысячи");
}

/** `булка`, `такси`: a common purchase, while `по акции` only says more about one. */
export function namesThing(text: string): boolean {
  return thingsIn(tokenize(text).map(({ key }) => key)).length > 0;
}

/** `ездил`, `заказывала`, while `поужинал` says what the money was for. */
export function namesOnlyDeeds(text: string): boolean {
  return tokenize(text).every(({ key, kind }) => kind === "mark" || (isPastVerb(key) && noteOfVerb(key) === null));
}

/** Reads one line that writes something down. Null for everything else, a list of entries included. */
export function parsePhrase(text: string, now: Date, timeZone: string, bareCurrency?: string): ParsedPhrase | null {
  const items = readMessage(text.replaceAll("\n", " "), {
    now,
    timeZone,
    ...(bareCurrency === undefined ? {} : { bareCurrency }),
  });
  const reading = items.length === 1 ? items[0]?.reading : undefined;
  return reading !== undefined && isParsedPhrase(reading) ? reading : null;
}

/** A bank message may take several lines; several messages in one text are read line by line. */
function readWholeStatement(message: string, setting: Setting): Reading | null {
  const lines = message.split("\n").map((line) => tokenize(line));
  if (lines.filter(startsStatement).length > 1) return null;
  return readStatement({ tokens: tokenize(message), tag: null, around: {} }, setting);
}

function hasMovedMoney(reading: Reading): boolean {
  return ["expense", "income", "refund", "transfer"].includes(reading.type) && !("amountMissing" in reading);
}

function requestIn(message: string, setting: Setting): Reading | null {
  const tokens = message.includes("\n") ? [] : tokenize(message);
  return tokens.length > LONGEST_ENTRY ? null : readRequest(lineOf(tokens), setting);
}

function readPiece(source: string, around: Surroundings, setting: Setting): Reading {
  const tokens = tokenize(source);
  if (tokens.length > LONGEST_ENTRY) return unclear("not_understood");
  return readLine(lineOf(withoutPreface(tokens, setting.today), around), setting);
}

function readLine(line: Line, setting: Setting): Reading {
  const words = { ...line, tokens: line.tokens.filter(({ kind }) => kind !== "emoji") };
  for (const read of READERS) {
    const reading = read(words, setting);
    if (reading !== null) return refusedAbove(line, reading, setting) ?? withEmoji(reading, line);
  }
  return unclear("not_understood");
}

/** `☕️ 350`, `🎁 +5000`: an emoji is the name of an entry that has no other. */
function withEmoji(reading: Reading, { tokens }: Line): Reading {
  const emoji = joinTokens(tokens.filter(({ kind }) => kind === "emoji"));
  return "note" in reading && reading.note === "" && emoji !== "" ? { ...reading, note: emoji } : reading;
}

/** `#отпуск` above a list is the tag of every line that has none. */
function lineOf(tokens: readonly Token[], around: Surroundings = {}): Line {
  const tag = tagOf(tokens) ?? around.categoryName ?? null;
  return { tokens: tokens.filter((token) => token.kind !== "tag"), tag, around };
}

/** `нет, 450` is about an entry that is there already, and `кофе 350, точнее 450` corrects itself. */
function readCorrected(line: Line, setting: Setting): Reading | null {
  const tokens = correctedLine(line.tokens, setting);
  if (tokens === null) return null;
  return tokens === "earlier" ? unclear("not_understood") : readLine({ ...line, tokens }, setting);
}

/**
 * `анализы 3400` after `завтра врач 5000` has not been paid yet either. A day of its own decides otherwise, while in
 * `надо заплатить: аренда 45000 5 числа` it only says when the rent is due.
 */
function refusedAbove({ tokens, around }: Line, reading: Reading, setting: Setting): Reading | null {
  const { refused } = around;
  if (refused === undefined || !REFUSABLE.has(reading.type)) return null;
  const { said } = peelDay(tokens, setting.today, hasCoins(around.currency ?? setting.bareCurrency));
  const isLifted = !isTotal(refused) && (refused === "future_date" ? said !== null : isPast(said, setting.today));
  return isLifted ? null : unclear(refused);
}

const REFUSABLE: ReadonlySet<Reading["type"]> = new Set<ParsedPhrase["type"]>([
  "expense",
  "income",
  "refund",
  "transfer",
  "balance",
]);

/** Splits `name 58600` into the name and the trailing amount. Null when the text has no trailing amount. */
export function splitTrailingAmount(
  text: string,
  fallbackCurrency: string,
): { readonly name: string; readonly amount: ParsedAmount } | null {
  const tokens = tokenize(cleanText(text).replace(/[.!…]+$/u, ""));
  const amount = scanAmounts(tokens, new Set([fallbackCurrency])).at(-1);
  if (amount === undefined || amount.start === 0 || amount.end !== tokens.length || amount.unknownCurrency) return null;
  const minor = minorOf(amount.value, amount.currency, fallbackCurrency);
  if (minor === null || minor <= 0) return null;
  return { name: joinTokens(tokens.slice(0, amount.start)), amount: { minor, currency: amount.currency } };
}
