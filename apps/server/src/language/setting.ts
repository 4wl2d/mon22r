import { atDay, localDay } from "../days.js";
import type { KnownAccount, KnownCategory, ReadingContext } from "../intents.js";
import { currencyWord } from "./currencies.js";
import { accountWord, agree, isAccountWord, looksLikeAdjective, stemOf } from "./forms.js";
import { isExactThing } from "./goods.js";
import { remember } from "./once.js";
import { joinTokens, type Token, tokenize, without } from "./tokens.js";
import { PREPOSITIONS, table } from "./words.js";

/** What the readers know about the person and the moment, prepared once per message. */
export type Setting = {
  readonly now: Date;
  readonly timeZone: string;
  /** Local day as `YYYY-MM-DD`. */
  readonly today: string;
  /** Instants of the days read so far: a long list names the same day in every line. */
  readonly instants: Map<string, string>;
  readonly bareCurrency: string | undefined;
  /** False when the caller did not say which accounts exist, so names can only be passed on as written. */
  readonly knowsAccounts: boolean;
  readonly accounts: readonly (Named<KnownAccount> & { readonly adjectives: readonly string[] })[];
  /** What `картой` means when no account is called a card: the usual account unless it is cash, or any other such. */
  readonly cashless: Pick<AccountHit, "accounts" | "others">;
  readonly categories: readonly Named<KnownCategory>[];
  /** Currencies of the accounts. */
  readonly held: ReadonlySet<string>;
};

export type Named<T> = { readonly item: T; readonly words: readonly string[] };

export function settingOf(context: ReadingContext): Setting {
  const accounts = (context.accounts ?? []).map((item) => ({
    item,
    words: nameWords(item.name, accountStem),
    adjectives: nameWords(item.name, (key) => key)
      .filter((key, _, all) => all.length > 1 && looksLikeAdjective(key) && accountStem(key) !== CASH_STEM)
      .map(accountStem),
  }));
  const cashless = accounts.filter((own) => !isCash(own)).map(({ item }) => item);
  const usual = cashless.filter((item) => item.id === context.usualAccountId);
  return {
    now: context.now,
    timeZone: context.timeZone,
    today: localDay(context.now, context.timeZone),
    instants: new Map(),
    bareCurrency: context.bareCurrency,
    knowsAccounts: context.accounts !== undefined,
    accounts,
    cashless:
      usual.length > 0
        ? { accounts: usual, others: cashless.filter((item) => !usual.includes(item)) }
        : { accounts: cashless, others: [] },
    categories: (context.categories ?? []).map((item) => ({ item, words: nameWords(item.name, (key) => key) })),
    held: new Set(accounts.map((account) => account.item.currency)),
  };
}

/** The instant an entry of this day gets: the time of day is always that of now. */
export function instantOf(setting: Setting, day: string | null): string {
  if (day === null || day === setting.today) return setting.now.toISOString();
  const known = setting.instants.get(day);
  if (known !== undefined) return known;
  const instant = atDay(day, setting.timeZone, setting.now).toISOString();
  setting.instants.set(day, instant);
  return instant;
}

function nameWords(name: string, form: (key: string) => string): readonly string[] {
  return tokenize(name)
    .filter((token) => token.kind === "word" || token.kind === "number")
    .map((token) => form(token.key));
}

/** `нал`, `кэш` and `наличка` in every form: `с нала`, `кешом`. */
const CASH = /^(?:(?:нал|налик|к[эе]ш)(?:а|у|ом|ем|е)?|наличк(?:а|у|и|ой|е)|cash)$/;
const ALIASES = table<string>({
  card: "карт",
  карточк: "карт",
  кредитк: "кредитн",
  // A loan is not the beginning of `Кредитка`.
  кредит: "loan",
  дебетовк: "дебетов",
  зарплатк: "зарплатн",
  рублев: "RUB",
  евров: "EUR",
});
const CREDIT_STEM = "кредитн";
const CASH_STEM = "наличн";
/** The account to offer when cash is named and there is none yet. */
export const CASH_NAME = "наличные";
/** `безналом`, `картой`: any account that is not cash. */
const CASHLESS = /^(?:безнал.*|карт(?:ой|ы|е)|карточк(?:ой|и|е))$/;
/** The same after a preposition. Alone they may be what was bought or paid: `карта 500`, `счёт за воду 1200`. */
const CASHLESS_AFTER = /^(?:карт[ау]|карточк[ау]|сч[её]т[аеу]|сч[её]т)$/;
/** Words for an account of any name, in the cases that follow its name: `с евро счёта`, `на личной карте`. */
const GENERIC = /^(?:карт(?:ы|е|у|ой|очки|очке|очку|очкой)|сч[её]т(?:а|е|у|ом)|кошельк(?:а|е|ом)|вклад(?:а|е|ом))$/;

const LETTERS: Readonly<Record<string, string>> = Object.fromEntries(
  "а-a б-b в-f г-g д-d е-e ж-zh з-s и-i й-i к-k л-l м-m н-n о-o п-p р-r с-s т-t у-u ф-f х-h ц-c ч-ch ш-sh щ-sh ъ- ы-y ь- э-e ю-u я-ya v-f z-s c-k"
    .split(" ")
    .map((pair) => pair.split("-") as [string, string]),
);
/** Names that are not written as they sound, and banks that go by two names. */
const SPELLED = table<string>({
  вайз: "wise",
  пейпал: "paypal",
  пайонир: "payoneer",
  бинанс: "binance",
  байбит: "bybit",
  "т-банк": "tinkoff",
  тбанк: "tinkoff",
  "t-bank": "tinkoff",
});

/** `сберовской`, `тинькоффской`, `втбшной`, `сберкарты`: a bank by the names people make of it. */
const OF_BANK = /(?<=\p{L}{3})(?:овск|(?<=ф)ск|шн|-?карт)$/u;

const isOfBank = remember((stem) => OF_BANK.test(stem) && isBankName(stem.replace(OF_BANK, "")));

/** `тиньк`, `тинькова` and `Tinkoff`, `револют` and `Revolut`: how a name sounds, whatever letters it is written in. */
const soundOf = remember((said: string): string => {
  const stem = isOfBank(said) ? said.replace(OF_BANK, "") : said;
  const name = SPELLED[stem] ?? stem.replace(/(?<=\p{L}{3})-?(?:банк|bank)$/u, "");
  const letters = [...name].map((letter) => LETTERS[letter] ?? letter).join("");
  return letters
    .replace(/(.)\1/g, "$1")
    .replace("ai", "ei")
    .replace(/(?<=.{3})[aeiouy]$/, "");
});

const BANKS = new Map(
  "тинькофф сбер альфа райффайзен втб газпромбанк интеза revolut wise payoneer paypal bunq monobank приватбанк erste unicredit binance bybit"
    .split(" ")
    .map((name) => [soundOf(stemOf(name)), name] as const),
);

/** A well-known bank or a purse by any of its names: an account, even when there is none for it yet. */
export function isBankName(key: string): boolean {
  return bankOf(key) !== null;
}

function bankOf(key: string): string | null {
  const sound = soundOf(stemOf(key));
  const begun = sound.length > 3 ? [...BANKS].find(([bank]) => bank.startsWith(sound)) : undefined;
  return BANKS.get(sound) ?? begun?.[1] ?? null;
}

/** What to call an account that is not there yet: `с карты тинькофф` is about `карта тинькофф`. */
export function newAccountName(said: string): string {
  const named = tokenize(said).map((token) => {
    const stem = stemOf(token.key);
    const known = isCashWord(token.key) ? CASH_NAME : accountWord(token.key);
    const name = known ?? (stem in SPELLED ? stem : bankOf(token.key));
    return name === null ? token : { ...token, text: name };
  });
  return joinTokens(named);
}

/** Stem of a word in an account name. Every word for cash is one word, and so is every form of a currency. */
function accountStem(key: string): string {
  if (CASH.test(key)) return CASH_STEM;
  const currency = key === "р" ? null : currencyWord({ text: key, key, kind: "word", index: 0, spaced: true });
  if (currency !== null && "code" in currency) return currency.code;
  const stem = stemOf(key);
  return ALIASES[stem] ?? stem;
}

/** `наличных`, `налички`: a word for cash, whatever the accounts are called. */
export function isCashWord(key: string): boolean {
  return accountStem(key) === CASH_STEM;
}

/** A word of the name of a credit card: `Кредитка`, `Кредитная карта`. */
export function isCreditWord(word: string): boolean {
  return word === CREDIT_STEM;
}

export function isCash(account: Named<KnownAccount>): boolean {
  return account.words.includes(CASH_STEM);
}

const SHORT_CASH = /^(?:нал|налик|наличка|кэш|кеш|cash)$/;

/** `картой`, `наличными`, and the short words for cash that are never the thing bought. */
export function isByMeans(token: Token, setting: Setting): boolean {
  return isPaidWith(token, setting) || (token.kind === "word" && SHORT_CASH.test(token.key));
}

/** `карты`, `налом`, `интеза`: a word for an account, or the name of one of them. */
export function isOfAccount(token: Token, setting: Setting): boolean {
  if (token.kind !== "word") return false;
  const isUsual = isAccountWord(token.key) || isCashWord(token.key) || isBankName(token.key);
  return isUsual || accountAt([token], 0, setting) !== null;
}

/** `картой`, `наличными`: said of a payment, while `карта` and `наличные` may be what is there. */
export function isPaidWith(token: Token, setting: Setting): boolean {
  if (token.kind !== "word") return false;
  // An account called `Дом` ends like an instrumental and is not one.
  const asCalled = setting.accounts.some(({ item }) => tokenize(item.name).some((word) => word.key === token.key));
  if (asCalled) return false;
  // `рублей 500` is an amount, `рублями` is what it was paid with.
  if (currencyWord(token) !== null && !/(?:[ое]м|[ая]ми)$/.test(token.key)) return false;
  return /(?:[ое][йм]|[ыи]м|[аяыи]ми|ью)$/.test(token.key);
}

/** Whether the words can only mean cash. */
export function isCashHit(hit: AccountHit | null, setting: Setting): boolean {
  const accounts = hit?.accounts ?? [];
  return (
    accounts.length > 0 && accounts.every((item) => setting.accounts.some((own) => own.item === item && isCash(own)))
  );
}

/** Accounts some words fit. More than one means the words do not settle it. */
export type AccountHit = {
  readonly accounts: readonly KnownAccount[];
  /** Accounts the words fit less well: `Наличные евро` when `Наличные` exists. They count when the currency says so. */
  readonly others: readonly KnownAccount[];
  readonly end: number;
};

/**
 * The account named at `start`, in any grammatical form. The longest run of words wins (`карты личной` is not
 * `Карта`), then an account whose whole name was said, then whole words over the beginning of a word. The word for
 * an account may stand on either side of its name: `на счёте евро`, `с евро карты`.
 */
export function accountAt(
  tokens: readonly Token[],
  start: number,
  setting: Setting,
  /** `перевод карта альфа 5000`, `перевод альфа карта 5000`: next to each other they are two accounts. */
  apart = false,
): AccountHit | null {
  const hit = nameAt(tokens, start, setting);
  if (hit === null && MINE.test(tokens[start]?.key ?? "") && !MINE.test(tokens[start + 1]?.key ?? "")) {
    const named = accountAt(without(tokens, start, start + 1), start, setting, apart);
    return named === null ? null : { ...named, end: named.end + 1 };
  }
  const next = tokens[start + 1];
  if (
    /^(?:карт|сч[её]т|вклад)/.test(tokens[start]?.key ?? "") &&
    next?.kind === "word" &&
    !PREPOSITIONS.has(next.key) &&
    !(apart && hit !== null && NOMINATIVE.test(tokens[start]?.key ?? ""))
  ) {
    const named = hit !== null && hit.end > start + 1;
    const inner = named || accountStem(next.key) === CASH_STEM ? null : nameAt(tokens, start + 1, setting);
    if (inner !== null) return inner;
    // `с карты тинькофф` is not `Карта` when nobody has added `Тинькофф` yet.
    if (!named && isBankName(next.key)) return null;
  }
  if (hit === null) return null;
  return isGeneric(tokens, hit, setting, apart) ? { ...hit, end: hit.end + 1 } : hit;
}

/** `на свою карту`, `с моего вклада`. */
export const MINE = /^(?:сво(?:й|я|ю|ей|его|ем)|мо(?:й|я|ю|ей|его|ем))$/;
const NOMINATIVE = /^(?:карта|карточка|счет)$/;

const SAVED = /^(?:вклад|депозит|копилк|накопительн)/;

/** Whether a word for an account of any name follows: `с евро счёта`, `с альфа банка`, `обед 350 тинькофф карта`. */
function isGeneric(tokens: readonly Token[], hit: AccountHit, setting: Setting, apart: boolean): boolean {
  const [last, word, next] = [tokens[hit.end - 1]?.key ?? "", tokens[hit.end]?.key ?? "", tokens[hit.end + 1]];
  if (/^банк(?:а|е|у|ом)?$/.test(word)) return isBankName(last);
  // `на рублёвый счёт`: after an adjective the nominative form belongs to it too.
  if (GENERIC.test(word) || (word === "счет" && looksLikeAdjective(last))) return true;
  if (!/^(?:карта|карточка)$/.test(word) || (next?.kind === "word" && !PREPOSITIONS.has(next.key))) return false;
  // `перевод вклад карта 5000` goes from one to the other: a deposit is no card.
  return !isCashHit(hit, setting) && !SAVED.test(last) && !(apart && nameAt(tokens, hit.end, setting) !== null);
}

function nameAt(tokens: readonly Token[], start: number, setting: Setting): AccountHit | null {
  const stems: string[] = [];
  let best: AccountHit | null = null;
  for (let end = start; end < tokens.length && stems.length < 4; end += 1) {
    const token = tokens[end];
    if (token === undefined || token.kind === "mark" || token.kind === "emoji" || PREPOSITIONS.has(token.key)) break;
    stems.push(accountStem(token.key));
    const fits = fitting(stems, setting);
    if (fits.accounts.length === 0) break;
    best = { ...fits, end: end + 1 };
  }
  if (best !== null) {
    const alone = best.end === start + 1 && isOnlyAdjective(tokens, best, stems[0] ?? "", setting);
    return alone ? null : best;
  }
  if (meansCashless(tokens, start)) {
    return setting.cashless.accounts.length === 0 ? null : { ...setting.cashless, end: start + 1 };
  }
  // `на евро` when no account is called that: the accounts that hold it.
  const fits = setting.accounts.filter((own) => own.item.currency === stems[0]);
  return fits.length === 0 ? null : { accounts: fits.map((own) => own.item), others: [], end: start + 1 };
}

/**
 * `наличными` when there is no cash account, `с альфы`, `с кредитки`, `картой тинькофф`, and `на тинькофф` for money
 * that came in, when no such account is there. An entry must not go to the usual one instead.
 */
export function unknownAccount(
  tokens: readonly Token[],
  type: "expense" | "income" | "refund",
  setting: Setting,
): { readonly rest: readonly Token[]; readonly name: string } | null {
  if (setting.accounts.length === 0) return null;
  const isName = (key: string) => isBankName(key) || isAccountWord(key) || isCashWord(key);
  const lead = type === "expense" ? /^со?$/ : /^на$/;
  const keyAt = (index: number) => tokens[index]?.key ?? "";
  const taken = (start: number, from: number, end: number) => ({
    rest: without(tokens, start, end),
    name: joinTokens(tokens.slice(from, end)),
  });
  const place = tokens.findIndex(({ key }, index) => {
    const next = keyAt(index + 1);
    return (lead.test(key) && isName(next)) || (type === "expense" && key === "за" && isCashWord(next));
  });
  if (place !== -1) {
    // `с карты тинькофф`, `с альфа банка`.
    const more = keyAt(place + 2);
    return taken(place, place + 1, place + (isBankName(more) || GENERIC.test(more) || /^банк/.test(more) ? 3 : 2));
  }
  if (type !== "expense") return null;
  const means = tokens.findIndex((token, index) => {
    const isAlone = !PREPOSITIONS.has(keyAt(index - 1)) && !isBankName(keyAt(index + 1));
    return isAlone && isByMeans(token, setting) && (isCashWord(token.key) || isAccountWord(token.key));
  });
  if (means !== -1) return taken(means, means, means + 1);
  const card = tokens.findIndex(({ key }, index) => {
    const next = keyAt(index + 1);
    // `карта тинькофф 500` alone may be about the card itself.
    const isPaidWithIt = index > 0 || key.endsWith("ой");
    return isPaidWithIt && ((CARD.test(key) && isBankName(next)) || (isBankName(key) && CARD.test(next)));
  });
  if (card === -1 || accountAt(tokens, card, setting) !== null) return null;
  return taken(keyAt(card - 1) === "по" ? card - 1 : card, card, card + 2);
}

const CARD = /^карт(?:а|ой|е|очка|очкой|очке)$/;

/** `карта`, `счёту`: the word for an account and no name. */
export function isAnyAccount(name: string): boolean {
  const key = tokenize(name)[0]?.key ?? "";
  return tokenize(name).length === 1 && (CASHLESS.test(key) || CASHLESS_AFTER.test(key));
}

/** The card a bare `карту` means next to a verb that moves money. In `карту тройка` a name follows. */
export function anyCard(tokens: readonly Token[], index: number, setting: Setting): AccountHit | null {
  const next = tokens[index + 1];
  if (setting.cashless.accounts.length === 0 || !/^карт(?:а|ы|у|очка|очки|очку)$/.test(tokens[index]?.key ?? ""))
    return null;
  // `перевод карта наличные 5000`: cash is an account of its own.
  const isApart = next === undefined || PREPOSITIONS.has(next.key) || isCashWord(next.key) || isByMeans(next, setting);
  const named = next?.kind === "word" && !isApart;
  return named ? null : { ...setting.cashless, end: index + 1 };
}

function meansCashless(tokens: readonly Token[], start: number): boolean {
  const [before, key, next] = [tokens[start - 1]?.key ?? "", tokens[start]?.key ?? "", tokens[start + 1]];
  if (CASHLESS.test(key)) return true;
  if (!CASHLESS_AFTER.test(key)) return false;
  if (!/^(?:на|с|со)$/.test(before)) return false;
  // `на счёт телефона` names what was paid for.
  return /^карт/.test(key) || next?.kind !== "word" || PREPOSITIONS.has(next.key);
}

/** `с личной охраной` is not said about `Карта личная`: the adjective belongs to the word after it. */
function isOnlyAdjective(tokens: readonly Token[], hit: AccountHit, stem: string, setting: Setting): boolean {
  const [adjective, next] = [tokens[hit.end - 1], tokens[hit.end]];
  if (adjective === undefined || next?.kind !== "word" || PREPOSITIONS.has(next.key)) return false;
  // `с личной кофе` and `с личной продукты`: the next word is not in the same case, so it starts something new.
  if (isExactThing(next.key) || !agree(adjective.key, next.key) || next.key === "счет") return false;
  return setting.accounts.some((account) => hit.accounts.includes(account.item) && account.adjectives.includes(stem));
}

function fitting(stems: readonly string[], setting: Setting): Pick<AccountHit, "accounts" | "others"> {
  const ranked = setting.accounts.flatMap((account) => {
    const rank = fitOf(stems, account.words);
    return rank === null ? [] : [{ account: account.item, rank }];
  });
  const top = Math.max(...ranked.map((entry) => entry.rank));
  const [accounts, others] = [true, false].map((best) =>
    ranked.filter((entry) => (entry.rank === top) === best).map((entry) => entry.account),
  );
  return { accounts: accounts ?? [], others: others ?? [] };
}

/** `сбербанк` for `Сбер`, `райф` for `Raiffeisen`. */
function soundsLike(said: string, name: string): boolean {
  const [sound, own] = [soundOf(said), soundOf(name)];
  return sound.length >= 3 && (sound === own || (sound.length >= 4 && own.startsWith(sound)));
}

/** 2 for the whole name, 1 for some whole words of it, 0 when a word is only begun (`сбер` for `Сбербанк`). */
function fitOf(stems: readonly string[], name: readonly string[]): number | null {
  const left = [...name];
  let begun = false;
  for (const stem of stems) {
    let place = left.indexOf(stem);
    if (place === -1) {
      place = left.findIndex((word) => (stem.length >= 4 && word.startsWith(stem)) || soundsLike(stem, word));
      begun = true;
    }
    if (place === -1) return null;
    left.splice(place, 1);
  }
  if (begun) return 0;
  return left.length === 0 ? 2 : 1;
}

/**
 * The one account meant, if the currency or the other side of a transfer leaves a single one. `written` is the
 * currency the text names and `usual` the one it would have without it.
 */
export function settleAccount(
  hit: AccountHit | null,
  hints: {
    readonly written?: string | null;
    readonly usual?: string | null | undefined;
    readonly exceptId?: string | undefined;
  } = {},
): KnownAccount | null {
  const allowed = (accounts: readonly KnownAccount[]) => accounts.filter((account) => account.id !== hints.exceptId);
  const holds = (account: KnownAccount) => account.currency === hints.written;
  const named = allowed(hit?.accounts ?? []);
  const holding = named.some(holds) ? [] : allowed(hit?.others ?? []).filter(holds);
  const possible = holding.length > 0 ? holding : named;
  if (possible.length <= 1) return possible[0] ?? null;
  const same = possible.filter((account) => account.currency === (hints.written ?? hints.usual));
  return same.length === 1 ? (same[0] ?? null) : null;
}

/** A hit for accounts that were not named but follow from the rest of the text. */
export function hitOf(accounts: readonly KnownAccount[]): AccountHit | null {
  return accounts.length === 0 ? null : { accounts, others: [], end: 0 };
}

/** How to name what was found: the account, or the words of the name that several accounts share. */
export function nameOf(hit: AccountHit, settled: KnownAccount | null, said: readonly Token[]): string {
  const [first] = hit.accounts;
  if (settled !== null || first === undefined) return settled?.name ?? "";
  const stems = new Set(said.map((token) => accountStem(token.key)));
  const shared = tokenize(first.name).filter((token) => stems.has(accountStem(token.key)));
  return shared.length > 0 ? joinTokens(shared) : (sharedName(hit) ?? joinTokens(said));
}

/** `Альфа` for `Альфа дебет` and `Альфа кредит`, and for `Альфа-дом` and `Альфабанк`: what all that fit are called. */
export function sharedName(hit: AccountHit | null): string | undefined {
  const [first, ...rest] = hit?.accounts ?? [];
  if (first === undefined || rest.length === 0) return undefined;
  const others = rest.map(({ name }) => new Set(tokenize(name).map(({ key }) => accountStem(key))));
  const shared = tokenize(first.name).filter(({ key }) => others.every((stems) => stems.has(accountStem(key))));
  return shared.length > 0 ? joinTokens(shared) : sharedBeginning(first.name, rest);
}

function sharedBeginning(name: string, others: readonly KnownAccount[]): string | undefined {
  const isShared = (length: number) =>
    others.every((other) => other.name.toLowerCase().startsWith(name.slice(0, length).toLowerCase()));
  let length = 0;
  while (length < name.length && isShared(length + 1)) length += 1;
  const shared = name.slice(0, length).replace(/[^\p{L}\p{N}]+$/u, "");
  return shared.length < 3 ? undefined : shared;
}

/** The category these words name, all of them, in any grammatical form. Null when several fit. */
export function categoryOf(tokens: readonly Token[], setting: Setting): KnownCategory | null {
  const keys = tokens.filter((token) => token.kind !== "mark" && token.kind !== "emoji").map((token) => token.key);
  if (keys.length === 0) return null;
  for (const form of [(key: string) => key, stemOf]) {
    const wanted = keys.map(form).join(" ");
    const fits = setting.categories.filter((category) => category.words.map(form).join(" ") === wanted);
    if (fits.length > 0) return fits.length === 1 ? (fits[0]?.item ?? null) : null;
  }
  return null;
}
