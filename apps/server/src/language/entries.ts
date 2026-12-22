import type { CalendarMonth } from "@mon22r/domain";

import type { DraftPhrase, KnownAccount, KnownCategory, MovementPhrase, Reading, UnclearPhrase } from "../intents.js";
import { type Candidate, chooseAmount, countsThings, minorOf, scanAmounts } from "./amounts.js";
import { currencySaid, currencyWord, hasCoins, isCounted, isMinorSign } from "./currencies.js";
import { type DayProblem, pastDay, peelDay, type SaidDay } from "./dates.js";
import { EXTRA } from "./differences.js";
import { isAccountWord, isPersonDoing, isPersonFrom, isPersonTo, looksLikeAdjective } from "./forms.js";
import { isExactThing, isKnownThing, thingOf, thingsIn } from "./goods.js";
import { type Kind, kindOf } from "./kinds.js";
import { noteOf, type Remains } from "./note.js";
import { isNoPrice, isNumbered } from "./refusals.js";
import {
  type AccountHit,
  accountAt,
  anyCard,
  CASH_NAME,
  categoryOf,
  instantOf,
  isByMeans,
  isCash,
  isCashHit,
  isCashWord,
  type Setting,
  settleAccount,
  sharedName,
  unknownAccount,
} from "./setting.js";
import { hasWord, isLatin, joinTokens, type Token, tokenize, without } from "./tokens.js";
import {
  ARRIVING_BILLS,
  CONJUNCTIONS,
  FILLERS,
  INCOME_NOUNS,
  isSpendingVerb,
  MONEY,
  PREPOSITIONS,
  SENDING_WORDS,
  wordSet,
} from "./words.js";

/** What the lines around an entry say about it. */
export type Surroundings = {
  /** Day of a heading above, or of the first entry in the same line. */
  readonly day?: string;
  /** `октябрь:` above `аренда 65000 1-го`: the month such a day belongs to. */
  readonly month?: CalendarMonth;
  readonly categoryId?: string;
  /** `#отпуск` above a list, when there is no such category yet. */
  readonly categoryName?: string;
  /** The line began with a verb: `купил кофе 350, булку 120`. */
  readonly led?: boolean;
  /** `каждый месяц` is said for the whole list, before or after it. */
  readonly monthly?: boolean;
  /**
   * Money that came in, unless the line says otherwise: it stands under `Доходы:` or `мне вернули:`. What stands under
   * `получил 5000:` is a `share` of it, or what it was spent on.
   */
  readonly income?: "income" | "refund" | "share";
  /** So is the day of the month: `интернет 2500, телефон 1200 каждый месяц 1 числа`. */
  readonly due?: SaidDay;
  /** The list is what the person waits for: `жду:`, or a plan: `план:`. */
  readonly expected?: "soon" | "planned";
  /** The line sets limits (`лимиты: еда 30000, кафе 10000`) or says what accounts hold. */
  readonly sets?: "limit" | "balance";
  /** Account said once for the whole line: `кофе 350, такси 900, всё картой`. */
  readonly account?: AccountHit;
  /** `сбер:` above a list, when there is no such account. */
  readonly accountName?: string;
  /** `в евро:` above a list or before it: the currency of its bare prices, or `unknown` for `в кронах:`. */
  readonly currency?: string;
  /** Why nothing here is written: `20 ноября:` said on the 12th, `надо купить хлеб 90, молоко 150`. */
  readonly refused?: UnclearPhrase["reason"];
};

/** One line as the readers see it: cut into tokens, with the category tag aside. */
export type Line = {
  readonly tokens: readonly Token[];
  readonly tag: string | null;
  readonly around: Surroundings;
};

const LONGEST_DRAFT = 5;

export function unclear(reason: UnclearPhrase["reason"]): UnclearPhrase {
  return { type: "unclear", reason };
}

/** The day an entry belongs to, or the reason it has none. */
export function entryDay(
  said: SaidDay | null,
  line: Line,
  setting: Setting,
): { readonly day: string | null; readonly dated: boolean } | { readonly problem: DayProblem } {
  if (said === null) return { day: line.around.day ?? null, dated: line.around.day !== undefined };
  const settled = pastDay(inMonth(said, line.around.month), setting.today);
  return "problem" in settled ? settled : { day: settled.day, dated: true };
}

/** `1-го` under `октябрь:` is the first of October. */
export function inMonth(said: SaidDay, month: CalendarMonth | undefined): SaidDay {
  return month === undefined || said.type !== "calendar" || said.month !== undefined ? said : { ...said, ...month };
}

/** Which way the money went when the words of the entry itself do not say it. */
export function directionAbove({ income }: Surroundings, tokens: readonly Token[], setting: Setting): Kind["type"] {
  // `Пете 5000` and `счёт за свет 2500` were paid, whatever stands above them, while `доставка 2000` may be a job.
  const isBill = tokens.some(({ key }) => ARRIVING_BILLS.has(key) && !/^(?:доставк|заказ)/.test(key));
  if (income === undefined || isBill || tokens.some(isPersonTo)) return "expense";
  if (income === "refund") {
    // `мне вернули:` above `Петя 5000` is a debt that came back.
    return tokens.some((token) => isPersonDoing(token) || isPersonFrom(token)) ? "income" : "refund";
  }
  const words = tokens.filter((token) => token.kind === "word");
  const isBought = thingsIn(words.map((word) => word.key)).length > 0 || categoryOf(words, setting) !== null;
  return income === "share" && isBought ? "expense" : "income";
}

/** An expense, an income or a refund: whatever no other reader claimed. */
export function readEntry(line: Line, setting: Setting): Reading {
  const usual = line.around.currency ?? setting.bareCurrency;
  const dated = peelDay(line.tokens, setting.today, hasCoins(usual));
  const when = entryDay(dated.said, line, setting);
  if ("problem" in when) return unclear(when.problem);
  const told = kindOf(dated.rest, directionAbove(line.around, dated.rest, setting));
  const named = peelAccount(told.rest, told.type, setting);
  const missing = named.hit === null ? unknownAccount(named.rest, told.type, setting) : null;
  const paid = { ...named, rest: missing?.rest ?? named.rest };
  const first = paid.rest.find((token) => token.kind === "word")?.key ?? "";
  if (ORDERS.test(first) || STARTS_QUESTION.test(first)) return unclear("not_understood");
  if (first === "курс" && currencyWord(paid.rest[1]) !== null) return unclear("not_understood");
  const choice = chooseAmount(paid.rest, scanAmounts(paid.rest, setting.held, usual), usual);
  if (choice.type === "unclear") return unclear(choice.reason);
  const found = choice.type === "amount" ? choice.candidate : null;
  const apart = found?.currency === null ? (currencySaid(paid.rest, setting.held) ?? line.around.currency) : undefined;
  const said = found === null ? null : { ...found, currency: found.currency ?? apart ?? null };
  if (said?.currency === "unknown") return unclear("currency");
  if (said !== null && isUnknownCurrency(paid.rest, said)) return unclear("currency");
  if (said !== null && isNoPrice(paid.rest, said)) return unclear("not_understood");
  // `2 кофе` and `школа №5` lack their price.
  const counts = said !== null && countsThings(paid.rest, said) && !hasCoins(usual);
  const amount = said === null || counts || isNumbered(paid.rest, said) ? null : said;
  const words = remainsOf(paid.rest, amount);
  const placed = paid.hit === null ? besideAmount(words, amount, setting) : { words, hit: paid.hit };
  const isPlain = told.type === "expense" && told.rest.length === dated.rest.length;
  const kind = isPlain && placed.hit !== paid.hit ? kindWithout(told, paid.rest, placed.words, amount) : told;
  const filed = line.tag === null ? peelCategory(placed.words, setting) : { words: placed.words, category: null };
  const described = describe(filed.words, kind, line.around);
  const isMissing = missing !== null && placed.hit === null;
  const hit = isMissing ? null : (placed.hit ?? line.around.account ?? null);
  const account = accountFor(hit, amount?.currency ?? null, setting);
  const accountName = isMissing
    ? missing.name
    : isMissingCash(hit)
      ? CASH_NAME
      : hit === null
        ? line.around.accountName
        : account === null
          ? sharedName(hit)
          : undefined;
  const meant = categoryOf(tokenize(described), setting);
  const note = filed.category === null && meant !== null ? inCaseOf(described, meant.name) : described;
  const tag = line.tag ?? filed.name ?? null;
  const category = filed.category ?? (tag === null ? meant : null);
  const categoryId = category?.id ?? (tag === null ? line.around.categoryId : undefined);
  const entry: Omit<MovementPhrase, "amountMinor" | "currency"> = {
    type: kind.type,
    note,
    occurredAt: instantOf(setting, when.day),
    categoryName: tag,
    ...(categoryId === undefined ? {} : { categoryId }),
    ...(account === null ? {} : { accountId: account.id }),
    ...(accountName === undefined ? {} : { accountName }),
    ...(when.dated ? { dated: true } : {}),
  };
  if (amount === null) return draftOf(entry, line);
  const amountMinor = minorOf(amount.value, amount.currency, account?.currency ?? setting.bareCurrency);
  if (amountMinor === null || amountMinor <= 0) return unclear("bad_amount");
  return { ...entry, amountMinor, currency: amount.currency };
}

/** Words on both sides of the amount. */
export function remainsOf(tokens: readonly Token[], amount: Candidate | null): Remains {
  if (amount === null) return { before: tokens, after: [] };
  const [before, after] = [tokens.slice(0, amount.start), tokens.slice(amount.end)];
  // `обед 900+100 чаевых`: the last word is about a part of the sum.
  const isSum = tokens.slice(amount.start + 1, amount.end).some(({ key }) => key === "+") && before.length > 0;
  return { before, after: isSum && after.length === 1 && after.every(({ key }) => EXTRA.test(key)) ? [] : after };
}

/** `тинькофф 5000 от мамы`: with the account aside, the rest says that the money came in. */
function kindWithout(told: Kind, tokens: readonly Token[], left: Remains, amount: Candidate | null): Kind {
  const sum = amount === null ? [] : tokens.slice(amount.start, amount.end);
  return { ...told, type: kindOf([...left.before, ...sum, ...left.after]).type };
}

/** `кофе 5 xyz` and `кофе 350 kn` name a currency no account may hold, while `бургер 900 kfc` names a place. */
function isUnknownCurrency(tokens: readonly Token[], amount: Candidate): boolean {
  const next = tokens[amount.end];
  const last = amount.end === tokens.length - 1;
  return (
    amount.currency === null &&
    amount.start > 0 &&
    last &&
    next !== undefined &&
    isLatin(next) &&
    (next.key.length === 3 ? !isKnownThing(next.key) : isMinorSign(next.key))
  );
}

const STARTS_QUESTION =
  /^(?:как|какой|какая|какие|какое|когда|где|куда|откуда|почему|зачем|кто|кому|что|чем|чей|сколько|почем|можно|можешь)$/;
/** Said to the bot. `удали кофе 350` must not record one more coffee. */
export const ORDERS =
  /^(?:удали|удалить|убери|убрать|отмени|отменить|сотри|исправь|измени|поменяй|перенеси|покажи|сделай|создай|открой|настрой|поставь|установи|задай)$/;
const SAYS_NOTHING = wordSet("ой хаха ха погода ага угу ок окей хорошо ладно понятно ясно тест");
const ANSWERS = wordSet("да нет не ничего ты");

/** `вернулся` and `пришла` are about a person as well. */
const COMES = /^(?:возврат|верну(?:л[аи]?|ли)|получил[аи]?|пришло|поступило|мне|нам|кэшбэк)$/;

/** An entry that lacks only its amount. A longer text, a question or an order to the bot is not one. */
function draftOf(entry: Omit<MovementPhrase, "amountMinor" | "currency">, line: Line): DraftPhrase | UnclearPhrase {
  const words = tokenize(entry.note).filter((token) => token.kind === "word");
  const first = line.tokens.find((token) => token.kind === "word")?.key ?? "";
  const letters = words.reduce((total, word) => total + word.key.length, 0);
  // `Ваш заказ доставлен` and a phone number were pasted.
  const pasted = /^ваш[аеи]?$/.test(first) || line.tokens.some((token) => token.fixed === true);
  const wrong = pasted || ANSWERS.has(first) || (words.length === 1 && SAYS_NOTHING.has(first));
  // `вернули деньги`, `возврат`: there is nothing to name, but it is clear what is meant.
  const comes = entry.type !== "expense" && first !== "спасибо" && line.tokens.some(({ key }) => COMES.test(key));
  if (!wrong && words.length === 0 && comes) return unclear("no_amount");
  if (wrong || letters < 2 || words.length > LONGEST_DRAFT) return unclear("not_understood");
  return { ...entry, amountMissing: true };
}

/** The account named at `start`. Cash without an account of its own is a hit with none, so that it can be offered. */
export function paidFrom(tokens: readonly Token[], start: number, setting: Setting): AccountHit | null {
  const key = tokens[start]?.key ?? "";
  // `проценты по кредиту` is about a loan, even with an account called `Кредитка`.
  const isLoan = /^кредит(?:а|у|ом|е|ы)?$/.test(key) && !setting.accounts.some((own) => own.words.includes("кредит"));
  const hit = isLoan ? null : accountAt(tokens, start, setting);
  if (hit !== null || setting.accounts.length === 0 || setting.accounts.some(isCash)) return hit;
  return isCashWord(key) ? { accounts: [], others: [], end: start + 1 } : null;
}

function isMissingCash(hit: AccountHit | null): boolean {
  return hit !== null && hit.accounts.length === 0;
}

type Paid = { readonly rest: readonly Token[]; readonly hit: AccountHit | null };

/**
 * Takes the account out of an entry: `с карты`, `по карте`, `за наличные`, `наличными`, and for money that came in
 * also `на карту`. `на машину` in an expense says what was bought even when an account has the same name.
 */
function peelAccount(tokens: readonly Token[], type: Kind["type"], setting: Setting): Paid {
  if (setting.accounts.length === 0) return { rest: tokens, hit: null };
  const lead = type === "expense" ? /^(?:с|со|из|по|за)$/ : /^(?:с|со|из|на|в|по)$/;
  for (const [index, token] of tokens.entries()) {
    const preceded = PREPOSITIONS.has(tokens[index - 1]?.key ?? "") || isCounted(tokens, index);
    const start = lead.test(token.key) ? index + 1 : !preceded && isByMeans(token, setting) ? index : null;
    const hit = start === null ? null : paidFrom(tokens, start, setting);
    const cash = isMissingCash(hit) || isCashHit(hit, setting);
    // `по карте` pays from it, `по наличным` and `за карту` do not; with cash it is the other way round.
    const fits = token.key === "по" ? !cash : token.key !== "за" || cash;
    // `выиграл в карты`.
    if (token.key === "в" && tokens[index + 1]?.key === "карты") continue;
    // `картой мужа`: whose card it was is not what was bought.
    const owned = type === "expense" && hit !== null && isPersonFrom(tokens[hit.end]) ? 1 : 0;
    if (hit !== null && fits) return { rest: without(tokens, index, hit.end + owned), hit };
  }
  // `карта: хлеб 120`, whatever the card is called.
  const heading = tokens[0]?.kind === "word" ? (paidFrom(tokens, 0, setting) ?? anyCard(tokens, 0, setting)) : null;
  if (heading !== null && tokens[heading.end]?.key === ":")
    return { rest: tokens.slice(heading.end + 1), hit: heading };
  return { rest: tokens, hit: null };
}

/**
 * An account said without a preposition: `кофе 350 карта`, `зп тинькофф 150к`, `тинькофф обед 350`, and `карта 350`
 * alone. In `3000 подарочная карта` and `карта памяти 1500` the word is what was bought.
 */
function besideAmount(words: Remains, amount: Candidate | null, setting: Setting) {
  const { before, after } = words;
  if (amount === null) return { words, hit: null };
  const spoken = (tokens: readonly Token[]) => tokens.filter((token) => token.kind !== "mark");
  const [told, last] = [spoken(before).filter((token) => !isSpendingVerb(token.key)), spoken(after)];
  const all = [...told, ...last];
  const whole = told.length === 0 || last.length === 0 ? wholeAccount(all, setting) : null;
  if (whole !== null && !isBoughtCard(all) && categoryOf(all, setting) === null) {
    return { words: { before: [], after: [] }, hit: whole };
  }
  const trailing = told.length > 0 ? (wholeAccount(last, setting) ?? bareCard(last, setting)) : null;
  if (trailing !== null) return { words: { before, after: [] }, hit: trailing };
  const near = told.length > 0 ? told : last;
  const found = endingAccount(near, last.length > 0 && told.length > 0, setting) ?? leadingName(near, all, setting);
  if (found === null) return { words, hit: null };
  const left = (tokens: readonly Token[]) => tokens.filter((token) => !found.said.includes(token));
  return { words: { before: left(before), after: left(after) }, hit: found.hit };
}

type Said = { readonly hit: AccountHit; readonly said: readonly Token[] };

/** `зп тинькофф`, `массаж карта`: the account ends the words before the amount. */
function endingAccount(words: readonly Token[], goesOn: boolean, setting: Setting): Said | null {
  for (let start = 1; start < words.length; start += 1) {
    const [thing, said] = [words.slice(0, start), words.slice(start)];
    const previous = thing.at(-1)?.key ?? "";
    const hit = PREPOSITIONS.has(previous) || hasWord(thing, SENDING_WORDS) ? null : wholeAccount(said, setting);
    // `ужин 25 евро = 2900 динаров`: the euros are counted.
    if (
      hit === null ||
      isBoughtCard(said) ||
      isCounted(words, start) ||
      thingOf(...words.slice(start - 1).map((token) => token.key)) !== null
    ) {
      continue;
    }
    const known = thingsIn(thing.map((token) => token.key)).length > 0;
    // `подарочная карта`, `флеш карта`.
    const isPart = looksLikeAdjective(previous) || /^(?:сим|флеш|флэш|смарт)$/.test(previous);
    const fits = isOwnName(said, setting) || (/^карт/.test(said[0]?.key ?? "") && !goesOn);
    if ((known && !goesOn) || (fits && !isPart)) return { hit, said };
  }
  return null;
}

/** `тинькофф обед 350`, `тинькофф 350 обед`, `вклад проценты 1200`: the account comes first. */
function leadingName(near: readonly Token[], all: readonly Token[], setting: Setting): Said | null {
  const hit = near[0]?.kind === "word" ? paidFrom(near, 0, setting) : null;
  const [said, next] = [all.slice(0, hit?.end ?? 0), all[hit?.end ?? 0]];
  if (hit === null || next === undefined || isBoughtCard(said)) return null;
  // `наличные 5000 банкомат` moved the money, and `счёт интернет 1200` is a bill.
  if (/^(?:счет|банкомат)/.test(next.key) || /^счет/.test(said[0]?.key ?? "")) return null;
  const adjacent = hit.end < near.length;
  if (adjacent && PREPOSITIONS.has(next.key) && !/^(?:за|от)$/.test(next.key)) return null;
  if (adjacent && thingOf(...said.map((token) => token.key), next.key) !== null) return null;
  if (isOwnName(said, setting)) return { hit, said };
  // `личный врач`: the adjective belongs to the next word.
  if (adjacent && looksLikeAdjective(said.at(-1)?.key ?? "")) return null;
  const known = isExactThing(next.key) || INCOME_NOUNS.has(next.key) || next.key === "проценты";
  return known ? { hit, said } : null;
}

/** `тинькофф`, `наличные`: nothing else is called that, while `карта`, `вклад`, `отпуск` may be the thing itself. */
function isOwnName(said: readonly Token[], setting: Setting): boolean {
  if (isCashWord(said[0]?.key ?? "")) return true;
  const ordinary = said.some(
    (token) => isAccountWord(token.key) || currencyWord(token) !== null || looksLikeAdjective(token.key),
  );
  return !ordinary && thingsIn(said.map((token) => token.key)).length === 0 && categoryOf(said, setting) === null;
}

/** `заказал карту 300`: the card itself was paid for. */
function isBoughtCard(said: readonly Token[]): boolean {
  return /^(?:карт|карточк|кредитк|дебетовк)у$/.test(said.at(-1)?.key ?? "");
}

/** `обед 350 карта` when no account is called a card. */
function bareCard(words: readonly Token[], setting: Setting): AccountHit | null {
  return words.length === 1 ? anyCard(words, 0, setting) : null;
}

/** The account these words name, all of them. */
export function wholeAccount(tokens: readonly Token[], setting: Setting): AccountHit | null {
  const hit = tokens[0]?.kind === "word" ? paidFrom(tokens, 0, setting) : null;
  return hit !== null && hit.end === tokens.length ? hit : null;
}

/** The account named, unless the amount is in a currency it does not hold. */
function accountFor(hit: AccountHit | null, currency: string | null, setting: Setting): KnownAccount | null {
  const account = settleAccount(hit, { written: currency, usual: setting.bareCurrency });
  return account === null || (currency !== null && account.currency !== currency) ? null : account;
}

type Filed = { readonly words: Remains; readonly category: KnownCategory | null; readonly name?: string };

/**
 * A category named without a tag: before a colon, a comma or a dash (`еда: пицца`), or as the very last word
 * (`пицца еда`). In `детский дом` and `обед в кафе` the last word belongs to the phrase, so nothing is taken.
 */
function peelCategory(words: Remains, setting: Setting): Filed {
  const spoken = [...words.before, ...words.after].filter((token) => token.kind !== "emoji");
  const plain = spoken.filter((token) => token.kind !== "mark");
  const keep = (taken: readonly Token[]): Remains => ({
    before: words.before.filter((token) => !taken.includes(token)),
    after: words.after.filter((token) => !taken.includes(token)),
  });
  // `обед 1200, категория: еда` says it outright, so the category may be a new one.
  const label = spoken.findIndex((token) => /^категори[яию]$/.test(token.key));
  const named = label === -1 ? [] : spoken.slice(label + 1).filter((token) => token.kind !== "mark");
  if (label > 0 && named.length > 0) {
    const start = /^(?:в|на)$/.test(spoken[label - 1]?.key ?? "") ? label - 1 : label;
    const category = categoryOf(named, setting);
    const filed = { words: keep(spoken.slice(start)), category };
    return category === null ? { ...filed, name: joinTokens(named) } : filed;
  }
  for (const { item, words: name } of setting.categories) {
    const size = name.length;
    if (size === 0 || plain.length <= size) continue;
    const same = (part: readonly Token[]) => part.map((token) => token.key).join(" ") === name.join(" ");
    const head = spoken.slice(0, size);
    if (same(head) && /^[:,-]$/.test(spoken[size]?.key ?? "")) return { words: keep(head), category: item };
    const tail = plain.slice(-size);
    if (!same(tail)) continue;
    const first = tail[0];
    const previous = plain.at(-size - 1);
    const mark = first === undefined ? undefined : spoken[spoken.indexOf(first) - 1];
    const left = noteOf(keep(tail));
    if (previous === undefined || left === "") continue;
    // `2` says nothing without the `такси` it counts.
    if (/^\d+$/.test(left)) return { words, category: item };
    // After `такси дом` nothing says which of the two categories is the note.
    const ownPhrase =
      PREPOSITIONS.has(previous.key) ||
      CONJUNCTIONS.has(previous.key) ||
      looksLikeAdjective(previous.key) ||
      thingOf(previous.key, ...name) !== null ||
      categoryOf(plain.slice(0, -size), setting) !== null;
    if (mark?.kind === "mark" || !ownPhrase) return { words: keep(tail), category: item };
  }
  return { words, category: null };
}

function describe(words: Remains, kind: Kind, around: Surroundings): string {
  const led = kind.led || around.led === true;
  const all = [...words.before, ...words.after];
  const person = all.find((token) => isPersonTo(token) || token.key === "себе");
  if (kind.type !== "expense" || isTranslation(all, person) || !hasWord(all, SENDING_WORDS)) {
    return withLead(kind.lead, noteOf(words, { led, addressed: kind.lead !== undefined }));
  }
  // Money sent to a person is named after the person, however the words stood: `перевод маме на карту`.
  const drop = (tokens: readonly Token[]) =>
    tokens.filter((token) => !SENDING_WORDS.has(token.key) && token !== person);
  if (person !== undefined) {
    const [object] = drop(all);
    // `отправила посылку маме` paid for sending a thing, `отправила маме на подарок` sent money.
    const isThing = object?.kind === "word" && ![PREPOSITIONS, MONEY, FILLERS].some((words) => words.has(object.key));
    if (isThing && all.some((token) => /^(?:отправи|высла|посла)/.test(token.key))) {
      return joinTokens([...tokenize(noteOf({ before: drop(all), after: [] }, { led: true })), person]);
    }
    const note = noteOf({ before: [person, ...drop(all)], after: [] }, { led, addressed: true });
    return withLead("перевод", note);
  }
  // `отправил посылку` begins with a verb, `перевод` does not.
  const sent = all.some((token) => SENDING_WORDS.has(token.key) && token.key !== "перевод");
  const note = noteOf({ before: drop(words.before), after: drop(words.after) }, { led: led || sent });
  return note === "" || note.startsWith("между ") ? withLead("перевод", note) : note;
}

/** `заплатил за перевод`, `перевод документов 3000`: a service, not money that was sent. */
function isTranslation(tokens: readonly Token[], person: Token | undefined): boolean {
  const place = tokens.findIndex((token) => token.key === "перевод");
  const next = tokens[place + 1];
  if (place === -1 || tokens[place - 1]?.key === "за") return place !== -1;
  return person === undefined && next?.kind === "word" && !PREPOSITIONS.has(next.key);
}

/** `еду 900` becomes `еда`, as the category is called; the first letter stays as it was typed. */
function inCaseOf(note: string, name: string): string {
  return /^\p{Ll}/u.test(note) ? name.toLowerCase() : name;
}

function withLead(lead: string | undefined, note: string): string {
  return [lead ?? "", note].filter((part) => part !== "").join(" ");
}
