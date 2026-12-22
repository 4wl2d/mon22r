import { isKnownCurrency } from "@mon22r/domain";

import { stemOf } from "./forms.js";
import { isExactThing } from "./goods.js";
import { readNumber } from "./numbers.js";
import { isLatin, THOUSANDS, type Token } from "./tokens.js";
import { CONJUNCTIONS, PREPOSITIONS, table } from "./words.js";

const FORMS = table<string>({
  RUB: "₽ rouble roubles ruble rubles р руб рубль рубля рублей рубли рублю рублями рублях рублик рублика рубликов rur",
  RSD: "dinar dinars дин динар динара динаров динары динарами динарах рсд din",
  EUR: "€ euro euros евро евр еврик еврика евриков",
  USD: "$ dollar dollars юсд доллар доллара долларов доллары долларами долларах долл дол бакс бакса баксов баксы баксами долларовый долларовая долларового долларовом долларовой долларовую",
  GBP: "£ pound pounds фунт фунта фунтов фунты фунтами фунтах",
  HUF: "форинт форинта форинтов форинты",
  TRY: "₺ lira liras лира лиры лиру лир",
  KZT: "₸ тенге тг",
  GEL: "₾ лари ларей",
  PLN: "zloty злотый злотых злотые злотого",
  CHF: "франк франка франков франки",
  CNY: "¥ юань юаня юаней юани",
  AED: "дирхам дирхама дирхамов дирхамы",
  AMD: "драм драма драмов драмы",
  UAH: "₴ гривна гривны гривен гривень гривну грн",
  BGN: "лев лева левов левы",
  ILS: "₪ шекель шекеля шекелей шекели",
  JPY: "йена йены йен иена иены иен",
  AZN: "манат маната манатов манаты",
  UZS: "сум сума сумов сумы",
  KGS: "сом сома сомов сомы",
  THB: "бат бата батов баты",
  MNT: "тугрик тугрика тугриков тугрики",
});

const BY_WORD = new Map(
  Object.entries(FORMS).flatMap(([code, words]) => words.split(" ").map((word) => [word, code] as const)),
);

/** For the forms the list lacks: `в гривнах`, `2000 тенгов`. A shorter stem is a part of too many words. */
const BY_STEM = new Map(
  [...BY_WORD].flatMap(([word, code]) => (stemOf(word).length >= 4 ? [[stemOf(word), code] as const] : [])),
);

/** `чешских крон`, `белорусских рублей`: the country settles it. */
const COUNTRIES = table<string>({
  российск: "RUB",
  русск: "RUB",
  белорусск: "BYN",
  украинск: "UAH",
  казахстанск: "KZT",
  узбекск: "UZS",
  киргизск: "KGS",
  грузинск: "GEL",
  армянск: "AMD",
  азербайджанск: "AZN",
  сербск: "RSD",
  болгарск: "BGN",
  венгерск: "HUF",
  польск: "PLN",
  румынск: "RON",
  молдавск: "MDL",
  македонск: "MKD",
  американск: "USD",
  канадск: "CAD",
  австралийск: "AUD",
  гонконгск: "HKD",
  сингапурск: "SGD",
  чешск: "CZK",
  шведск: "SEK",
  норвежск: "NOK",
  датск: "DKK",
  турецк: "TRY",
  швейцарск: "CHF",
  английск: "GBP",
  британск: "GBP",
  египетск: "EGP",
  израильск: "ILS",
  исландск: "ISK",
  китайск: "CNY",
  японск: "JPY",
  тайск: "THB",
  индийск: "INR",
  вьетнамск: "VND",
  аргентинск: "ARS",
  мексиканск: "MXN",
});

const SHORT = table<string>({ рос: "российских", бел: "белорусских", тур: "турецких" });

/**
 * Currency of a country's money, when `token` is its adjective and a currency follows: `турецких лир`. `unknown` for
 * `бахрейнских динаров`: they are not the dinars that come to mind first.
 */
export function currencyOfCountry(token: Token | undefined, next: Token | undefined): string | "unknown" | null {
  const [, country] = /^([а-я]+[сц]к)(?:ий|их|ая|ие|ую|ими)$/.exec(SHORT[token?.key ?? ""] ?? token?.key ?? "") ?? [];
  const word = country === undefined ? null : (currencyNear(next) ?? currencyWithin(next));
  if (country === undefined || word === null) return null;
  // Euros are the same everywhere.
  return "code" in word && word.code === "EUR" ? "EUR" : (COUNTRIES[country] ?? "unknown");
}

/** Money whose prices have no use for hundredths: a bare `2 кофе` there counts the coffees. */
const WITHOUT_COINS = new Set("RSD RUB HUF KZT AMD JPY KRW CZK UZS KGS UAH THB TRY ISK VND IDR INR MNT".split(" "));

export function hasCoins(currency: string | undefined): boolean {
  return currency === undefined || !WITHOUT_COINS.has(currency);
}

/** In what thousands or cents people count there, next to dinars and roubles: a coffee is 200, or 2, or 1200. */
const UNITS_TO_A_DINAR = new Map([
  ...["HUF", "KZT", "AMD"].map((code) => [code, 5] as const),
  ...["KRW", "MNT"].map((code) => [code, 20] as const),
  ...["UZS", "VND", "IDR"].map((code) => [code, 150] as const),
]);

/** Only tells a believable price from an absurd one: `бензин 95 500` cannot cost 95 500 in dinars. */
export function priceLevel(currency: string | undefined): number {
  if (currency === undefined) return 1;
  return hasCoins(currency) ? 0.01 : (UNITS_TO_A_DINAR.get(currency) ?? 1);
}

/** Several countries use these names, so they count only when one account settles which is meant. */
const SHARED_NAMES: readonly (readonly [RegExp, readonly string[]])[] = [
  [/^(?:крон|крона|кроны|крону)$/, ["CZK", "SEK", "NOK", "DKK", "ISK"]],
  [/^песо$/, ["ARS", "MXN", "CLP", "COP", "PHP", "UYU", "DOP", "CUP"]],
  [/^(?:лей|лея|леи|леев)$/, ["RON", "MDL"]],
  [/^риал(?:а|ов|ы)?$/, ["SAR", "QAR", "OMR", "IRR", "YER"]],
  [/^(?:рупия|рупии|рупий|рупию)$/, ["INR", "IDR", "PKR", "LKR", "NPR"]],
  // The ledger holds money of countries only. `биткоин 5000` is what was bought.
  [/^(?:usdt|usdc|юсдт|btc|биткоина|биткоинов)$/, []],
  [/^у\.?е$/, []],
];

/** Short signs of money the bot does not know by them: `кофе 350 kn`. */
export function isMinorSign(key: string): boolean {
  return /^(?:kn|kc|kč|zl|zł|kr|ft|lv)$/.test(key);
}

/** ISO codes that are also English words: `shower gel 300` is not an amount in lari. */
const WORDLIKE = new Set([
  "ALL",
  "AMD",
  "BAM",
  "BOB",
  "COP",
  "CUP",
  "GEL",
  "LAK",
  "MAD",
  "MOP",
  "PEN",
  "SOS",
  "TOP",
  "TRY",
]);

export type CurrencyWord = { readonly code: string } | { readonly shared: readonly string[] };

/** Rare names and slips of the finger that name one currency when they follow a number: `20 доларов`, `12 еуро`, `350 dinara`. */
const SPELLINGS: readonly (readonly [RegExp, string])[] = [
  [/^(?:д[оа]л+[аоэ]р|dol+[ao]r)[а-яa-z]{0,5}$/, "USD"],
  [/^(?:й?евр|еур|эвр|evr|eur)(?:о|а|ы|у|ов|ах|ик|ики|ико|os?|a|i)?$/, "EUR"],
  [/^(?:рубл|rubl)[а-яa-z]{0,3}$/, "RUB"],
  [/^донг(?:а|ов|и)?$/, "VND"],
  [/^реал(?:а|ов|ы)?$/, "BRL"],
  [/^р[аэ]нд(?:а|ов|ы)?$/, "ZAR"],
  [/^(?:динар|dinar)[а-яa-z]{0,5}$/, "RSD"],
];

/** A currency right after a number, or after `в`: there a slip of the finger still says which one. */
function currencyNear(token: Token | undefined): CurrencyWord | null {
  const word = currencyWord(token);
  if (word !== null || token?.kind !== "word") return word;
  const code = BY_STEM.get(stemOf(token.key)) ?? SPELLINGS.find(([pattern]) => pattern.test(token.key))?.[1];
  return code === undefined ? null : { code };
}

/** Long enough not to meet another word by chance, and the shortest one everybody uses. */
const EASY_TO_MISTYPE = [...BY_WORD.keys()].filter((word) => word.length >= 6 || word === "евро");

/** `12 евор`, `350 рубелй`: one slip away from a currency, so the number is not in the usual one. */
export function looksLikeCurrency(token: Token | undefined): boolean {
  return token?.kind === "word" && EASY_TO_MISTYPE.some((word) => isOneSlipAway(token.key, word));
}

/** A letter missing, added, replaced, or swapped with its neighbour. */
function isOneSlipAway(typed: string, word: string): boolean {
  if (typed === word || Math.abs(typed.length - word.length) > 1) return false;
  let start = 0;
  while (start < word.length && typed[start] === word[start]) start += 1;
  const [left, right] = [typed.slice(start), word.slice(start)];
  if (left.length !== right.length)
    return left.length > right.length ? left.slice(1) === right : left === right.slice(1);
  const swapped = left[0] === right[1] && left[1] === right[0] && left.slice(2) === right.slice(2);
  return left.slice(1) === right.slice(1) || swapped;
}

/** Currency a word names, in any case or as a code. */
export function currencyWord(token: Token | undefined): CurrencyWord | null {
  if (token?.kind !== "word") return null;
  const named = BY_WORD.get(token.key);
  if (named !== undefined) return { code: named };
  const shared = SHARED_NAMES.find(([pattern]) => pattern.test(token.key));
  if (shared !== undefined) return { shared: shared[1] };
  const code = token.key.toUpperCase();
  return /^[A-Z]{3}$/.test(code) && isKnownCurrency(code) ? { code } : null;
}

function isCertain(token: Token, code: string, held: ReadonlySet<string>): boolean {
  return !WORDLIKE.has(code) || !isLatin(token) || token.text === code || held.has(code);
}

/**
 * The currency written next to a number, or `unknown` for a name that fits several and no account settles it.
 * `count` is the end of the number a currency follows, and `next` the word after it; a prefix has neither.
 */
export function currencyBeside(
  token: Token | undefined,
  place: { readonly side: "before" | "after"; readonly count?: Token | undefined; readonly next?: Token },
  held: ReadonlySet<string>,
): { readonly code: string } | "unknown" | null {
  if (place.side === "after" && isShortEuro(token, place)) return held.has("EUR") ? { code: "EUR" } : "unknown";
  const word = place.side === "after" ? currencyNear(token) : currencyWord(token);
  if (word === null || token === undefined) return null;
  if ("shared" in word) return settled(word, held);
  if (isCertain(token, word.code, held) || (place.side === "after" && !isLatin(place.next))) return word;
  return null;
}

/**
 * `квартира 550 е`, `200 е маме`, `садик 200 е ноябрь`, while `5 е ноября` is a day. Without a space `25е издание` is
 * told by its number too, and only before `соус` it cannot be.
 */
function isShortEuro(
  token: Token | undefined,
  { count, next }: { readonly count?: Token | undefined; readonly next?: Token | undefined },
): boolean {
  if (token?.key !== "е") return false;
  if (next?.kind !== "word" || PREPOSITIONS.has(next.key) || CONJUNCTIONS.has(next.key) || isExactThing(next.key))
    return true;
  if (MONTH_OF_DAY.test(next.key)) return !/^(?:[12]?\d|3[01])$/.test(count?.key ?? "");
  return (token.spaced || /[^оеыияю]$/.test(next.key)) && !IN_A_ROW.test(next.key);
}
/** `5 е место`, `9 е класс`: what is told by its number in a row. */
const IN_A_ROW = /^(?:класс|корпус|издани|числ|мест|этаж|годы|годов|сут)/;
const MONTH_OF_DAY = /^(?:январ|феврал|март|апрел|ма|июн|июл|август|сентябр|октябр|ноябр|декабр)[ая]$/;

/** `в долларах`, `в лирах`, `в евро`, `в eur`. Not `в доллары`, `в злотые`: money goes there. */
function currencyWithin(token: Token | undefined): CurrencyWord | null {
  if (token === undefined || !/(?:[аяы]х|^е[ву]ро|е|^лари|[a-z])$/.test(token.key) || token.key.endsWith("ые"))
    return null;
  // Neither list has `лирах` and `кронах`, only `лира` and `крона`.
  const stem = /^(.{3,})[ая]х$/.exec(token.key)?.[1];
  const forms =
    stem === undefined ? [] : ["", "а", "ь"].map((ending) => currencyWord({ ...token, key: stem + ending }));
  return currencyNear(token) ?? forms.find((word) => word !== null) ?? null;
}

/** `в евро`, `в турецких лирах` next to an amount, up to `end`. */
export function currencyIn(
  tokens: readonly Token[],
  start: number,
  held: ReadonlySet<string>,
): { readonly code: string | "unknown"; readonly end: number } | null {
  const [lead, name, next] = [tokens[start], tokens[start + 1], tokens[start + 2]];
  if (lead?.key !== "в" || name === undefined) return null;
  const country = currencyOfCountry(name, next);
  if (country !== null) return { code: country, end: start + 3 };
  const word = currencyWithin(name);
  // In `в евро магазине` the word belongs to the next one, while `в евро обед 12` goes on.
  const joins = next?.kind === "word" && ![PREPOSITIONS, CONJUNCTIONS].some((words) => words.has(next.key));
  if (word === null || (joins && !/[аяы]х$/.test(name.key) && !isExactThing(next.key))) return null;
  const named = settled(word, held);
  if (named === "unknown") return { code: named, end: start + 2 };
  // `обед в top 900` is about a place.
  return isCertain(name, named.code, held) ? { code: named.code, end: start + 2 } : null;
}

/** `евро:`, `лиры:`, `EUR:` above a list. */
export function currencyCalled(token: Token | undefined, held: ReadonlySet<string>): string | "unknown" | null {
  const word = token?.kind === "word" ? currencyWord(token) : null;
  if (token === undefined || word === null) return null;
  const named = settled(word, held);
  if (named === "unknown") return named;
  return isCertain(token, named.code, held) ? named.code : null;
}

/** `купил в евро хлеб за 3`: said apart from the amount, it still tells the currency. */
export function currencySaid(tokens: readonly Token[], held: ReadonlySet<string>): string | "unknown" | null {
  for (const start of tokens.keys()) {
    const found = currencyIn(tokens, start, held);
    if (found !== null) return found.code;
  }
  return null;
}

/** The one country it can be, going by the accounts. */
function settled(word: CurrencyWord, held: ReadonlySet<string>): { readonly code: string } | "unknown" {
  if ("code" in word) return word;
  const own = word.shared.filter((code) => held.has(code));
  return own.length === 1 && own[0] !== undefined ? { code: own[0] } : "unknown";
}

/** `500 евро`: the word is the currency of the number before it, not an account called so. */
export function isCounted(tokens: readonly Token[], index: number): boolean {
  if (currencyWord(tokens[index]) === null) return false;
  // `50 белорусских рублей`.
  const at = currencyOfCountry(tokens[index - 1], tokens[index]) === null ? index : index - 1;
  // `1,2к рублей`, `5 тысяч рублей`, `тысяча двести рублей`.
  const previous = tokens[at - 1];
  const thousands = previous?.key === THOUSANDS || /^тыс/.test(previous?.key ?? "");
  // `1 млн рублей`, `10 тыс. руб.`: the number takes its scale along, dot included.
  const isNumber = [1, 2, 3].some((length) => readNumber(tokens, at - length)?.end === at);
  return previous?.kind === "number" || thousands || isNumber;
}
