import type { EntryList, KnownAccount, Period, QuestionPhrase, Reading } from "../intents.js";
import { type Candidate, minorOf, scanAmounts } from "./amounts.js";
import { currencyWord, hasCoins } from "./currencies.js";
import { peelDay } from "./dates.js";
import { type Line, unclear } from "./entries.js";
import { isPersonDoing, isPersonTo } from "./forms.js";
import { isKnownThing, thingsIn } from "./goods.js";
import { comparisonIn, ENTRIES, isTotal, ONE_OF, PURCHASES, rankIn, TOTAL } from "./lists.js";
import { findPeriod } from "./periods.js";
import { accountAt, categoryOf, isAnyAccount, isBankName, type Setting, settleAccount } from "./setting.js";
import { REMOVES_LIMIT, subjectOf } from "./standing.js";
import { hasWord, THOUSANDS, type Token, without } from "./tokens.js";
import {
  FILLERS,
  GIVING_VERBS,
  INCOME_NOUNS,
  INCOME_VERBS,
  isPastVerb,
  isSpendingVerb,
  MONEY,
  noteOfVerb,
  PREPOSITIONS,
  TO_ME,
  wordSet,
} from "./words.js";

/** Questions in words: whatever is answered from the ledger and records nothing. */

export const POLITE = wordSet(
  "пожалуйста плиз плз покажи покажите выведи дай бот мне мои мой моя мое давай а ну же эй открой",
);
/** Said to the bot before a question: `слушай, подскажи, сколько…`. */
const LEAD_IN = wordSet(
  "и но вот так короче кстати теперь слушай слушайте скажи скажите подскажи подскажите напомни напомните расскажи",
  "посчитай посчитайте глянь посмотри проверь интересно хочу хотел хотела бы узнать знать понять посмотреть можешь можете",
  "спасибо спс сказать помнишь знаешь подскажешь скажешь привет здравствуйте добрый день вечер это",
);

export const HOW_MUCH = /^ск(?:ольк[оа]|ок[оа]?)$/;
const WHAT =
  /^(?:кто|кого|кому|кем|что|чего|чему|чем|че|чей|чья|где|куда|откуда|когда|почему|зачем|как|как(?:ой|ая|ое|ие|ого|ую|их|им|ом|ова?))$/;
/** `как там лимит на кафе`, `как дела с бюджетом`, not `как поставить лимит`. */
const HOW_IS = /^как (?:там|дела|обстоят|мой|наш|мои|наши|у (?:меня|нас)|лимит|бюджет)(?: |$)/;
/** `кому то 500`, `что нибудь 300`: nobody is asked. */
const ANYBODY = /^(?:то|нибудь|либо|попало|угодно|бы|ли)$/;

const RECEIVED = /^(?:заработа|получи|приш[ел]|поступ|доход|зачисл)/;
const RETURNED = /^(?:верну|возвра[тщ])/;
const LEFT = /^(?:осталось|остался|осталась|остались|остаток|остатк[а-я]+|баланс|есть|лежит|лежат|накоплено)$/;
const LIMITS = /^(?:лимит|бюджет|(?:можно|могу|можем)$)/;
const LIMIT_FORM = /^(?:лимит|бюджет)(?:а|у|ом|е|ы|ов|ам|ами|ах)?$/;
/** `перевёл`, `скинули`: money that goes to somebody or comes from them. */
const HANDED =
  /^(?:перев[ео]|переводи|скину|скидыва|кину|закину|отправ(?:и|ля)|присла|присыла|высла|перечисл(?:и|я)|подари|верну|да|одолжи)л[аио]?$/;
const CASH_TALK = /^(?:баб(?:ок|ки|кам|ло|ла|лу|лом)|деньжат|денежек|деньжищ|нала?|налички)$/;
const SAVED = /^(?:накоп|скоп|отлож)ил(?:[аио]|[ао]сь|ись|ся)?$/;

const ASKING = wordSet(
  "у меня нас я мы мной всего все всю весь уже еще там сейчас это вообще итого общая сумма среднем примерно по итогу",
  "уходит уходят уходило можно трачу тратим тратится деваются девается были был была будет было нужно надо тратить топ",
  "мои мой моя мое мою наши наша общие общий ли дни список статистика отчет сводка итоги больше чаще самые крупные большие дохода выходит набегает обходится обходятся получается раз разу",
  "дела обстоят что-то что-нибудь последний последние последнюю последняя вместе женой мужем дням неделям месяцам счетам людям включительно",
  "стоят много слишком мало часто деньгам не",
);

/**
 * An entry without the words that lead to it: `как обычно кофе 180`, `когда гуляли купили мороженое 260`. They ask
 * nothing, while `когда я купил телефон за 45000` does.
 */
export function withoutPreface(tokens: readonly Token[], today: string): readonly Token[] {
  const place = tokens.findIndex(({ key }) => /^(?:как|как-то|когда|пока)$/.test(key));
  const isOpening = ({ key, kind }: Token) => kind === "mark" || FILLERS.has(key) || isSpendingVerb(key);
  const opens = place !== -1 && peelDay(tokens.slice(0, place), today).rest.every(isOpening);
  if (!opens || tokens.at(-1)?.key === "?" || scanAmounts(tokens.slice(place), new Set()).length === 0) return tokens;
  if (!tokens[place]?.key.startsWith("как")) return withoutOccasion(tokens, place, today);
  const isHabit = /^(?:обычно|всегда|то)$/.test(tokens[place + 1]?.key ?? "");
  return without(tokens, place, place + (tokens[place]?.key === "как-то" ? 1 : isHabit ? 2 : 0));
}

/** `когда` at `place` tells what was going on when it is followed by two verbs, and the second one is of a purchase. */
function withoutOccasion(tokens: readonly Token[], place: number, today: string): readonly Token[] {
  const isDoing = ({ key }: Token) => isPastVerb(key) || isSpendingVerb(key) || /ш(?:ел|л[аио])$/.test(key);
  const isPaying = ({ key }: Token) => isSpendingVerb(key) || noteOfVerb(key) !== null;
  const doing = tokens.findIndex((token, index) => index > place && isDoing(token));
  const verb = tokens.findIndex((token, index) => index > doing && isPaying(token));
  if (tokens[place]?.key === "когда" && doing !== -1 && verb === -1) return withoutOuting(tokens, place, doing, today);
  // `когда последний раз были в кино и потратили 1200` asks.
  if (doing === -1 || verb === -1 || /^последн/.test(tokens[place + 1]?.key ?? "")) return tokens;
  // `когда гуляли, Петя заплатил 500` says who paid.
  const comma = tokens.findIndex((token, index) => index > doing && index < verb && token.key === ",");
  const start = comma !== -1 ? comma + 1 : isPersonDoing(tokens[verb - 1]) ? verb - 1 : verb;
  const [occasion, paid] = [peelDay(tokens.slice(place + 1, start), today).rest, tokens.slice(start)];
  const [amount] = scanAmounts(paid, new Set());
  if (amount === undefined || scanAmounts(occasion, new Set()).length > 0) return tokens;
  const isNaming = ({ key, kind }: Token) => kind === "word" && !PREPOSITIONS.has(key) && !FILLERS.has(key);
  const others = without(paid, amount.start, amount.end).filter((token) => token !== tokens[verb]);
  const isClear = noteOfVerb(tokens[verb]?.key ?? "") !== null || /^снял[аи]?$/.test(tokens[verb]?.key ?? "");
  if (!isClear && !others.some(isNaming)) {
    // `когда были в кино потратили 1200`: only the occasion says what it was for.
    if (occasion.some(({ key }) => RECEIVED.test(key) || HANDED.test(key))) return tokens;
    const isSpare = (index: number) =>
      index === place || index === comma || (index === doing && /^был[аи]?$/.test(tokens[doing]?.key ?? ""));
    return tokens.filter(({ key }, index) => !isSpare(index) && !(key === "и" && index === verb - 1));
  }
  // A day stays, and so does the word that denies the purchase.
  const told = new Set(occasion.filter(({ key }) => key !== "не").map(({ index }) => index));
  return tokens.filter(({ index }) => index !== tokens[place]?.index && !told.has(index));
}

/** Verbs that take no object, so that a thing after them was bought: `гуляли`, `ходили в парк`, `был на работе`. */
const WENT =
  /^(?:(?:по|за|при|съ|с|вы|про|у|до)?(?:гуля|ход[ияы]|езд[иы]|езжа|еха|лета|лете|бега|плава|ката)|отдыха|сиде|стоя|жи|рабо|путешествова|болта|встреча|дет|уста)[а-я]*л[аио]?(?:сь|ся)?$|^был[аи]?$/;

/** `когда гуляли мороженое 260`: a known thing with its price at the end is what was bought there. */
function withoutOuting(tokens: readonly Token[], place: number, doing: number, today: string): readonly Token[] {
  const [amount, other] = scanAmounts(tokens, new Set());
  const thing = (amount?.start ?? 0) - 1;
  const isBought =
    thing > doing && isKnownThing(tokens[thing]?.key ?? "") && !PREPOSITIONS.has(tokens[thing - 1]?.key ?? "");
  if (!isBought || other !== undefined || !WENT.test(tokens[doing]?.key ?? "")) return tokens;
  // `когда был ужин 900` asks, `когда был на работе кофе 180` does not.
  const occasion = tokens.slice(place + 1, thing);
  const isPlaced = occasion.some(({ key }) => /^(?:во?|на|у)$/.test(key));
  if ((/^был/.test(tokens[doing]?.key ?? "") && !isPlaced) || occasion.some(({ key }) => /^последн/.test(key))) {
    return tokens;
  }
  const told = new Set(peelDay(occasion, today).rest);
  return tokens.filter((token, index) => index !== place && !told.has(token));
}

/** `сколько потратил на кофе в октябре`, `траты больше 5000`, `за что списали 990`, `сколько на карте`. */
export function readQuestion(line: Line, setting: Setting): Reading | null {
  // `когда гуляли купили мороженое 260`.
  if (withoutPreface(line.tokens, setting.today) !== line.tokens) return null;
  // `осталось 14.10` in euros is a sum, not a day.
  const [left, sum] = line.tokens;
  if (left?.key === "осталось" && /^\d+[.,]\d\d$/.test(sum?.key ?? "") && hasCoins(setting.bareCurrency)) return null;
  const said = sayingOf(line.tokens, setting);
  const { words } = said;
  // `такси, не помню сколько` lacks its amount.
  const isForgotten =
    isUnsure(words) && (HOW_MUCH.test(words.at(-1)?.key ?? "") || said.rest.some(({ kind }) => kind === "number"));
  const how = !isForgotten && words.some(({ key }) => HOW_MUCH.test(key));
  const what = whatIsAsked(said, setting);
  // `как записать трату` is for the help, and `как обычно 350` for nobody. `как там лимит на кафе` is a question.
  const isAboutRest = words.some(({ key }) => LIMITS.test(key) || LEFT.test(key));
  if (words.length === 0 || (what === "как" && !how && !(HOW_IS.test(keysOf(words)) && isAboutRest))) return null;
  const filtered = filterIn(said, how || what !== null, setting);
  if (filtered !== null) return answerable(line, said, setting, filtered);
  const amounts = scanAmounts(said.rest, setting.held);
  // `990?`
  const isWondered = line.tokens.at(-1)?.key === "?" && amounts[0]?.start === 0 && amounts[0].end === words.length;
  if (isWondered) return lookUp(line, said, "что", amounts, setting);
  if (amounts.length > 0) {
    if (what !== null) return lookUp(line, said, what, amounts, setting);
    if (!how) return null;
    // `сколько потратил на iphone 15` names a thing, `сколько 100 евро в динарах` is not for the ledger.
    if (amounts.some(({ currency }) => currency !== null)) return unclear("not_understood");
  }
  if (!how && what === null) {
    if (isSummary(said, setting)) return answerable(line, said, setting);
    const reading = goesOn(line.tokens, said, setting) ? answerable(line, said, setting) : null;
    return reading?.type === "question" ? { ...reading, follows: true } : reading;
  }
  // `сколько я должен Пете`, `кто мне должен`: the bot keeps no debts.
  if (words.some(({ key }) => /^долж(?:ен|на|ны)$/.test(key))) return unclear("owed");
  if (!how && !isAboutMoney(said, what ?? "", setting)) return unclear("not_understood");
  // `кто сколько потратил`, `кто больше тратит`: the month tells people apart.
  if (what === "кто" && (how || words.some(({ key }) => /^(?:больше|меньше|чаще)$/.test(key)))) {
    return bothWays(said.period);
  }
  if (what !== null && words.some(({ key }, index) => key === "всего" && words[index - 1]?.key === "больше")) {
    return answerable(line, said, setting, { list: { by: "category" } });
  }
  // `кому я перевёл деньги`, `за что списали деньги` are answered with the entries themselves.
  const isOfEach = !how && /^(?:кто|кому|кем|где|когда|чем|(?:за|от|с|у) \S+)$/.test(what ?? "");
  const isLast = words.some(({ key }, index) => /^последн/.test(key) && words[index + 1]?.key === "раз");
  return answerable(line, said, setting, {
    ...(isOfEach ? { list: { by: "latest", ...(isLast ? { count: 1 } : {}) } } : {}),
  });
}

/** Shown by its name alone: `кофе 350, баланс`. A single `лимит` may be set by the amount before it. */
const SHOWN =
  /^(?:покажи(?:те)?|баланс|остаток|остатки|итог[ои]?|лимиты|счета|отчет|сводка|статистика|последние|напоминай(?:те)?)$/;
/** With a verb in the past they go on about the entry: `такси 500, когда ехали домой`. */
const GOES_ON = /^(?:что|че|где|когда|как)$/;
/** `такси 500, сколько точно не помню` asks for nothing. */
const UNSURE = /(?:^| )(?:не (?:помню|знаю|считала?|уверена?)|забыла?)(?: |$)/;

/** The end of what is told, the start of what is asked, and whether it can only be a question. */
type AskedAfter = { readonly end: number; readonly start: number; readonly isSure: boolean };

/** Where a line turns from an entry into a question: `кофе 350, подскажи сколько осталось`, `обед 900, какой остаток`. */
export function askedAfter(tokens: readonly Token[]): AskedAfter | null {
  const isMarked = tokens.at(-1)?.key === "?";
  const lastNumber = tokens.map(({ kind }) => kind).lastIndexOf("number");
  let mark = 0;
  for (const [index, { key, kind }] of tokens.entries()) {
    if (kind === "mark") mark = index;
    // `кофе 350, напомни лимит на кафе`: with no number of its own, whatever is said about a limit sets none.
    if (LIMIT_FORM.test(key) && mark > lastNumber) return { end: mark, start: mark + 1, isSure: true };
    const how = HOW_MUCH.test(key);
    const what = WHAT.test(key) && !ANYBODY.test(tokens[index + 1]?.key ?? "");
    if (!how && !what && !SHOWN.test(key)) continue;
    const start = openingOf(tokens, index, how || what);
    const before = tokens[start - 1];
    if (before === undefined) return null;
    // `потратил 500 не помню на что` asks nobody, `пополнил баланс` neither. `сколько` and `покажи` stand anywhere.
    const isPrice = before.kind === "number" || before.key === THOUSANDS || currencyWord(before) !== null;
    // So does `кофе 350 и напоминай в 9 вечера`.
    const isNext = (what || /^напоминай/.test(key)) && isPrice;
    if (!how && !/^покажи/.test(key) && before.kind !== "mark" && !isNext) continue;
    const more = tokens.slice(index + 1).filter(({ kind }) => kind === "word");
    if ((how && more.length === 0) || ((how || what) && isUnsure(tokens.slice(Math.max(0, start - 2))))) return null;
    const isLed = PREPOSITIONS.has(tokens[index - 1]?.key ?? "");
    if (what && !isMarked && !isLed && GOES_ON.test(key) && isToldAbout(more)) continue;
    let end = start;
    while (end > 0 && /^[,.;:!/|-]$/.test(tokens[end - 1]?.key ?? "")) end -= 1;
    return { end, start, isSure: how || (what && (isMarked || OPEN.test(keysOf(tokens.slice(index))))) };
  }
  return null;
}

/** `какой сейчас курс евро`, `чему равен евро` can only be asked, even when nobody can answer. `какой вкусный` is said. */
const OPEN =
  /^(?:как(?:ой|ая|ое|ие) (?:\S+ )?(?:курс|погода|день|число|дата|год|месяц|счет|процент|кэшбэк)|чему|как (?:там|дела|обстоят))(?: |$)/;
const keysOf = (tokens: readonly Token[]) => tokens.map(({ key }) => key).join(" ");

/** Where a question begins with what leads to it: `, а на что`, `подскажи сколько`. */
function openingOf(tokens: readonly Token[], index: number, takesPreposition: boolean): number {
  let start = index;
  const isLead = ({ key }: Token) => LEAD_IN.has(key) || POLITE.has(key) || (takesPreposition && PREPOSITIONS.has(key));
  while (start > 0 && tokens.slice(start - 1, start).some(isLead)) start -= 1;
  return start;
}

/** `сколько точно не помню`. */
function isUnsure(tokens: readonly Token[]): boolean {
  return UNSURE.test(tokens.map(({ key }) => key).join(" "));
}

/** `когда ехали домой`, `что купил вчера`, while `что осталось` and `когда пришла зп` are questions. */
function isToldAbout(words: readonly Token[]): boolean {
  const isDone = ({ key }: Token) => (isPastVerb(key) || isSpendingVerb(key)) && !LEFT.test(key);
  return words.some(isDone) && !hasWord(words, INCOME_NOUNS);
}

/** `какие лимиты`, `сколько осталось на кафе`: the words begin with a question or an order to show something. */
export function asksFirst(tokens: readonly Token[]): boolean {
  const first = tokens.find(({ key }) => !LEAD_IN.has(key) && !POLITE.has(key) && !PREPOSITIONS.has(key))?.key ?? "";
  return [HOW_MUCH, SHOWN, WHAT].some((pattern) => pattern.test(first)) || /^покажи/.test(tokens[0]?.key ?? "");
}

/** A question cut into what it is about and when. Marks stay in `rest`: `1000 - 5000` needs its dash. */
type Saying = {
  readonly all: readonly Token[];
  readonly words: readonly Token[];
  readonly rest: readonly Token[];
  readonly period: Period | null;
  /** `за октябрь`, `в этом году`, not `вчера`. */
  readonly overTime: boolean;
  /** `трачу в день`, `средний расход`. */
  readonly perDay: boolean;
};

function sayingOf(tokens: readonly Token[], setting: Setting): Saying {
  const all = withoutUntil(tokens.filter(({ kind }) => kind !== "emoji"));
  const spoken = withoutRate(all.filter(({ key }) => !POLITE.has(key))).filter(({ key }) => !MEAN.test(key));
  const start = spoken.findIndex(({ key, kind }) => kind !== "mark" && !LEAD_IN.has(key));
  const said = start === -1 ? [] : spoken.slice(start);
  const time = findPeriod(said, setting.today);
  const led = time !== null && /^(?:за|в|с)$/.test(said[time.start]?.key ?? "");
  return {
    all,
    words: said.filter(({ kind }) => kind !== "mark"),
    rest: time === null ? said : without(said, time.start, time.end),
    period: time?.period ?? null,
    overTime: led && time.period.unit !== "day",
    perDay: isPerDay(all),
  };
}

/** `средний расход`, `средние траты в день`. */
const MEAN = /^средн(?:ий|ие|яя|юю|их|его|ее|ем)$/;

/** `сколько в день уходит`, while `в среднем в месяц` is the month itself and `в день рождения` a day. */
function isPerDay(tokens: readonly Token[]): boolean {
  const spoken = tokens.map(({ key }) => key).join(" ");
  if (/(?:^| )в (?:день|сутки)(?! (?:рожден|свадьб|зарплат))/.test(spoken)) return true;
  return tokens.some(({ key }) => MEAN.test(key)) && !/ в (?:неделю|месяц|год)(?: |$)/.test(spoken);
}

/** `зарплаты`, `зп`, `аванса`: pay in the form it has after a preposition. */
const PAY = /^(?:зарплат|получк|пенси|стипенди|преми)и?ы?$|^(?:зп|з\/п|аванса)$/;

/**
 * `до зарплаты`, `до лимита`, `до конца месяца` say until when, `осталось от зарплаты` out of what, and nothing about
 * what is asked.
 */
function withoutUntil(tokens: readonly Token[]): readonly Token[] {
  const start = tokens.findIndex(({ key }, index) => {
    const next = tokens[index + 1]?.key ?? "";
    // `сколько потратил с зарплаты`.
    const isOutOf = (token: Token) => LEFT.test(token.key) || (isMoving(token.key) && !INCOME_VERBS.has(token.key));
    if (/^(?:от|с|из)$/.test(key)) return PAY.test(next) && tokens.some(isOutOf);
    return key === "до" && (next === "конца" || PAY.test(next) || INCOME_NOUNS.has(next) || LIMITS.test(next));
  });
  if (start === -1) return tokens;
  const next = tokens[start + 1]?.key ?? "";
  // `до лимита` still says that the question is about limits.
  if (LIMITS.test(next)) return without(tokens, start, start + 1);
  const isSpan = /^(?:дня|недели|месяца|года)$/.test(tokens[start + 2]?.key ?? "");
  return without(tokens, start, start + (next === "конца" && isSpan ? 3 : 2));
}

/** `сколько трачу в день`, `сколько выходит в месяц`, `сколько в среднем`: how often or how, not when. */
function withoutRate(tokens: readonly Token[]): readonly Token[] {
  const isRate = /^(?:день|неделю|месяц|год|сутки|среднем|целом|сумме|итоге)$/;
  return tokens.filter(({ key }, index) => {
    const start = isRate.test(key) ? index - 1 : index;
    return tokens[start]?.key !== "в" || !isRate.test(tokens[start + 1]?.key ?? "");
  });
}

/**
 * The word that asks, with its preposition: `за что` of `вчера за что списали 990`. Only a day, an amount and what is
 * said to the bot may stand before it, so `потратил 500 не помню на что` records. Null when nothing is asked.
 */
function whatIsAsked({ rest }: Saying, setting: Setting): string | null {
  const place = rest.findIndex(({ key }, index) => WHAT.test(key) && !ANYBODY.test(rest[index + 1]?.key ?? ""));
  const word = rest[place];
  if (word === undefined) return null;
  const lead = PREPOSITIONS.has(rest[place - 1]?.key ?? "") ? rest[place - 1] : undefined;
  const before = rest.slice(0, lead === undefined ? place : place - 1);
  const amounts = scanAmounts(before, setting.held);
  const told = before.filter((_, index) => !amounts.some(({ start, end }) => index >= start && index < end));
  // `не знаешь, за что списали 990`.
  const isAside = ({ key, kind }: Token, index: number) =>
    kind === "mark" ||
    LEAD_IN.has(key) ||
    ONE_OF.test(key) ||
    (key === "не" && LEAD_IN.has(told[index + 1]?.key ?? ""));
  if (!told.every(isAside)) return null;
  return lead === undefined ? word.key : `${lead.key} ${word.key}`;
}

/** Whether `кому…`, `где…` or `какие…` is about money that moved, which the ledger knows, or about anything else. */
function isAboutMoney({ words, rest }: Saying, what: string, setting: Setting): boolean {
  const has = (pattern: RegExp) => words.some(({ key }) => pattern.test(key));
  if (what.startsWith("как")) return words.some(({ key }) => isTotal(key)) || has(LEFT) || has(LIMITS);
  if (/^(?:почему|зачем)$/.test(what)) return false;
  if (words.some(({ key }) => isMoving(key))) return true;
  // `что на карте`, `что было вчера`.
  return /^(?:что|че)$/.test(what) && (has(LIMITS) || has(/^был[аио]?$/) || accountIn(rest, setting) !== null);
}

/** Forms the lists of verbs leave out: `уходит`, `трачу`, `покупал`, `списали`. */
const MOVING =
  /^(?:уш(?:ел|л[аои])|уход(?:ит|ят|ил[аои]?)|дел(?:[ао]сь|ись|ся)|дева(?:ет|ют|ли)с[яь]|тра(?:т|ч)[^ы]\S*|покупа(?:л|ю|ем|ет)\S*|плат(?:ил|ит|им|ят)\S*|плач\S+|перевод(?:ил|ит|им)\S*|спис(?:а|ы)\S+|спишут|сним\S+|сня\S+)$/;

function isMoving(key: string): boolean {
  const known = isSpendingVerb(key) || INCOME_VERBS.has(key) || GIVING_VERBS.has(key);
  return known || [RECEIVED, RETURNED, MOVING].some((pattern) => pattern.test(key));
}

/** `траты на кафе за октябрь`, `осталось на еду`, `кафе за октябрь`: a question with no word that asks. */
function isSummary({ all, words, rest, period, overTime, perDay }: Saying, setting: Setting): boolean {
  const shows = all.some(({ key }) => /^покажи(?:те)?$/.test(key));
  const own = rest.filter(({ kind }) => kind !== "mark");
  // `все траты`, `общие расходы`.
  const first = own.find(({ key }) => !/^(?:все|наши|общие|текущие|самые|топ)$/.test(key))?.key ?? "";
  if (TOTAL.test(first) || LEFT.test(words[0]?.key ?? "")) return true;
  if (perDay && /^(?:расход|доход|трата)$/.test(first)) return true;
  if (ENTRIES.test(first) && period !== null) return true;
  if ((PURCHASES.test(first) || first === "доход") && (overTime || shows)) return true;
  // `я много трачу на кофе`.
  const spends = words.some(({ key }) => /^(?:трачу|тратим|уходит|покупаю)$/.test(key));
  if (spends && words.some(({ key }) => /^(?:много|слишком|часто|мало)$/.test(key))) return true;
  // `я превысил лимит?`
  const exceeds = words.some(({ key }) => /^(?:превы[сш]|улож|впис)/.test(key));
  if (exceeds && words.some(({ key }) => LIMITS.test(key))) return true;
  // `покажи лимит на кафе`, `это уже лимит на кафе?`, while `поставь лимит на кафе` and `сними лимит` are orders.
  const limit = all.findIndex(({ key }) => LIMIT_FORM.test(key));
  const isAsked = ({ key, kind }: Token, index: number) =>
    kind === "mark" || POLITE.has(key) || (isAskingWord(all, index, setting) && !REMOVES_LIMIT.test(key));
  if (limit > 0 && all.slice(0, limit).every(isAsked)) return true;
  // `кафе за октябрь` asks about the category, while `кафе вчера` lacks its amount.
  const known = own.length > 0 && own.length <= 2 && thingsIn(own.map(({ key }) => key)).length > 0;
  return overTime && (known || categoryOf(own, setting) !== null);
}

/** `а на такси?`, `а кафе?` after `сколько на кофе`. */
function goesOn(tokens: readonly Token[], { rest }: Saying, setting: Setting): boolean {
  const own = rest.filter(({ kind }) => kind !== "mark");
  if (tokens.at(-1)?.key !== "?" || own.length === 0 || own.length > 3) return false;
  if (own[0]?.key === "на") return own.length > 1;
  const isKnown = thingsIn(own.map(({ key }) => key)).length > 0 || categoryOf(own, setting) !== null;
  return /^[аи]$/.test(tokens[0]?.key ?? "") && isKnown;
}

type Filter = {
  readonly list?: EntryList;
  /** What is left to say about the subject. All that was said, when absent. */
  readonly rest?: readonly Token[];
  readonly about?: QuestionPhrase["about"];
};

/** `траты больше 5000`, `топ 5 трат`, `самая большая трата больше 1000`. */
function filterIn({ words, rest }: Saying, asks: boolean, setting: Setting): Filter | null {
  if (words.some(({ key }) => LIMITS.test(key))) return null;
  const isListed = words.some(({ key }) => isTotal(key));
  // `потратил больше 5000` is what people write about a purchase.
  const moves = words.some(({ key }) => isMoving(key) && !isTotal(key));
  const compared = moves && !asks ? null : comparisonIn(rest, isListed || asks, setting);
  const ranked = rankIn(compared?.rest ?? rest, setting);
  if (ranked !== null) return { list: { ...ranked.list, ...compared?.list }, rest: ranked.rest };
  if (compared === null || scanAmounts(compared.rest, setting.held).length > 0) return null;
  // `кофе больше 300` can only ask about what is known to be bought.
  const thing = compared.rest.filter(({ key, kind }) => kind !== "mark" && !PREPOSITIONS.has(key));
  const isKnown = thingsIn(thing.map(({ key }) => key)).length > 0 || categoryOf(thing, setting) !== null;
  if (!isListed && !asks && thing.length > 0 && !isKnown) return null;
  return { list: { by: "latest", ...compared.list }, rest: compared.rest };
}

/** `за что списали 990`, `кому я перевёл 5000 вчера`: the entries of exactly this amount. */
function lookUp(line: Line, said: Saying, what: string, amounts: readonly Candidate[], setting: Setting): Reading {
  const [amount, other] = amounts;
  if (amount === undefined || other !== undefined || amount.unknownCurrency) return unclear("not_understood");
  const minor = Math.abs(minorOf(amount.value, amount.currency, undefined) ?? 0);
  if (minor === 0) return unclear("not_understood");
  const spends = /^(?:кому|куда)$/.test(what) || said.words.some(({ key }) => isMoving(key));
  const way = directionOf(said.all) ?? (/^от(?:куда| )/.test(what) ? "received" : spends ? "spent" : "moved");
  return answerable(line, said, setting, {
    list: { by: "latest", from: minor, to: minor, currency: amount.currency },
    rest: without(said.rest, amount.start, amount.end),
    about: way,
  });
}

/** Puts the question together: what it is about, on which account, and how it is to be answered. */
function answerable(line: Line, said: Saying, setting: Setting, filter: Filter = {}): Reading {
  const { all, words, period } = said;
  const { list } = filter;
  const spoken = (filter.rest ?? said.rest).filter(({ key, kind }) => kind !== "mark" || key === ",");
  const place = accountIn(spoken, setting);
  const placed = place === null ? spoken : place.rest;
  const rest = withoutCurrency(placed);
  const left = rest.filter((_, index) => !isAskingWord(rest, index, setting));
  // `сколько на карте`, `сколько евро`, `сколько у меня в евро`.
  const isPlaced = place !== null || rest.length < placed.length;
  const isHeld = left.length === 0 ? isPlaced : left.every(currencyWord);
  const about = filter.about ?? aboutOf(all, words, isHeld);
  // `сколько мне вернули долгов`.
  const topic = isHeld ? [] : left.filter(({ key }) => about !== "returned" || !/^долг/.test(key));
  const named = topic.filter(({ key }) => !PREPOSITIONS.has(key));
  const has = (pattern: RegExp) => words.some(({ key }) => pattern.test(key));
  // `сколько будет 2+2`, `сколько стоит евро`, `сколько это в динарах`: the ledger does not know.
  const isMoney = !words.some(({ key }) => isMoving(key) || isTotal(key)) && words.some((word) => currencyWord(word));
  const isPrice = named.length === 0 && (has(/^стоит$/) || (isMoney && has(/^(?:это|будет)$/)));
  // Nor does it know `сколько останется, если потрачу 5000`, and it leaves nothing out.
  if (named[0]?.kind === "number" || isPrice || has(/^(?:если|останется)$/) || excludes(topic)) {
    return unclear("not_understood");
  }
  if (list === undefined && named.length === 0 && isBothWays(words)) return bothWays(period);
  if (about === "balance" || about === "limit") return restOf(line, said, setting, { about, topic, place });
  // `сколько потратила жена`: the month says who spent how much.
  if (list === undefined && named.length === 1 && isPersonDoing(named[0]) && about === "spent") {
    return { type: "command", name: "month", ...(period?.unit === "month" ? { period } : {}) };
  }
  const own = subjectOf(topic, setting, line.tag);
  // `сколько перевёл за октябрь`, `сколько вернул`: the verb says what it was.
  const isNamed = own.name !== "" || about !== "spent" || list?.from !== undefined;
  const name = isNamed ? own.name : subjectOfVerb(words);
  return {
    type: "question",
    about,
    subject: name === "" ? null : name,
    ...(own.id === undefined ? {} : { categoryId: own.id }),
    ...(place?.account == null ? {} : { accountId: place.account.id }),
    period,
    ...(list === undefined ? {} : { list }),
    ...(said.perDay ? { perDay: true } : {}),
  };
}

/** `сколько без кофе`, `траты кроме аренды`, while `кофе без кофеина` and `без категории` name what is asked about. */
function excludes(topic: readonly Token[]): boolean {
  return topic.some(({ key }, index) => {
    const next = topic[index + 1]?.key ?? "";
    if (key === "без") return !/^категори/.test(next) && (index === 0 || isKnownThing(next));
    return /^(?:кроме|считая|исключая|исключением)$/.test(key);
  });
}

/** `доходы и расходы`, `сколько потратил и заработал`. */
function isBothWays(words: readonly Token[]): boolean {
  const comes = words.some(({ key }) => RECEIVED.test(key));
  return comes && words.some(({ key }) => /^(?:трат|расход|(?:по|ис)трати)/.test(key));
}

/** The screen of a month has both, and so has a list of entries. */
function bothWays(period: Period | null): Reading {
  if (period === null) return { type: "command", name: "month" };
  if (period.unit === "month") return { type: "command", name: "month", period };
  return { type: "question", about: "moved", subject: null, period, list: { by: "latest" } };
}

/** `сколько потратил в евро`: every currency is answered anyway. */
function withoutCurrency(tokens: readonly Token[]): readonly Token[] {
  const start = tokens.findIndex(({ key }, index) => key === "в" && currencyWord(tokens[index + 1]) !== null);
  return start === -1 ? tokens : without(tokens, start, start + 2);
}

/** What an account holds or a limit has left. */
function restOf(
  line: Line,
  { words, period }: Saying,
  setting: Setting,
  { about, topic, place }: { about: "balance" | "limit"; topic: readonly Token[]; place: Place | null },
): Reading {
  // `на еду 30000 сколько осталось`.
  const isNamedSo = categoryOf(topic, setting) !== null;
  const subject = subjectOf(isNamedSo ? topic : topic.filter(({ kind }) => kind !== "number"), setting, line.tag);
  // `остаток карта` with no account of that name.
  const isAny = about === "balance" && subject.id === undefined && isAnyAccount(subject.name);
  const any = isAny ? settleAccount({ ...setting.cashless, end: 0 }, { usual: setting.bareCurrency }) : null;
  const account = place?.account ?? any;
  const isNamed = subject.name !== "" && any === null && (subject.id !== undefined || !isStray(words, topic));
  const name = isNamed ? subject.name : about === "balance" ? (account?.name ?? "") : "";
  // `остаток еда` is what the limit has left. `баланс` of something unknown and `остаток сбер` can only be meant for an
  // account.
  const isHeld = words.some(({ key }) => key === "баланс") || topic.some(({ key }) => isBankName(key));
  const isOfLimit = isNamed && (subject.id !== undefined || !isHeld);
  return {
    type: "question",
    about: isOfLimit ? "limit" : about,
    subject: name === "" ? null : name,
    ...(subject.id === undefined ? {} : { categoryId: subject.id }),
    ...(account === null ? {} : { accountId: account.id }),
    period,
  };
}

/** `сколько осталось вообще`: in a sentence, words that name nothing known are no category unless `на` leads to them. */
function isStray(words: readonly Token[], topic: readonly Token[]): boolean {
  const isSentence = words.some(({ key }) => HOW_MUCH.test(key) || WHAT.test(key) || /^остал/.test(key));
  return isSentence && !topic.some(({ key }, index) => key === "на" && topic[index + 1] !== undefined);
}

function subjectOfVerb(words: readonly Token[]): string {
  if (words.some(({ key }) => RETURNED.test(key))) return "долг";
  return words.some(({ key }) => HANDED.test(key) && !/^(?:да|подари|одолжи)л/.test(key)) ? "перевод" : "";
}

function aboutOf(all: readonly Token[], words: readonly Token[], isHeld: boolean): QuestionPhrase["about"] {
  const has = (pattern: RegExp) => words.some(({ key }) => pattern.test(key));
  if (has(LIMITS)) return "limit";
  if (has(ENTRIES)) return "moved";
  const way = directionOf(all);
  if (way !== null) return way;
  if (words.some(({ key }) => (isMoving(key) && key !== "стоит") || isTotal(key))) return "spent";
  return isHeld || has(LEFT) || has(CASH_TALK) || has(SAVED) || hasWord(words, MONEY) ? "balance" : "spent";
}

/** Which way the money went: `сколько мне перевели`, `сколько зп`, `сколько вернули`. Null when the words leave it open. */
function directionOf(all: readonly Token[]): "spent" | "received" | "returned" | null {
  const has = (pattern: RegExp) => all.some(({ key }) => pattern.test(key));
  const isOwn = has(/^(?:я|мы)$/) || all.some(isPersonTo);
  if (has(RETURNED)) return isOwn ? "spent" : "returned";
  if (has(RECEIVED)) return "received";
  const handed = all.find(({ key }) => HANDED.test(key))?.key;
  if (handed !== undefined) {
    // `сколько мама перевела`, `кто перевёл 5000`, `сколько скинули`, while `сколько перевёл` is one's own.
    const comes = hasWord(all, TO_ME) || all.some(isPersonDoing) || has(/^кто$/) || handed.endsWith("ли");
    return comes && !isOwn ? "received" : "spent";
  }
  if (all.some(({ key }) => isSpendingVerb(key) || /^тра[тч]/.test(key))) return null;
  // `зарплата няне` is paid.
  const comes = all.some(({ key }) => INCOME_VERBS.has(key) || INCOME_NOUNS.has(key));
  return comes && !all.some(isPersonTo) ? "received" : null;
}

function isAskingWord(tokens: readonly Token[], index: number, setting: Setting): boolean {
  const token = tokens[index];
  // `что там с лимитом на кафе`, `уложился в лимит`.
  const next = tokens[index + 1]?.key ?? "";
  if (token !== undefined && PREPOSITIONS.has(token.key) && (LIMIT_FORM.test(next) || /^остатк/.test(next)))
    return true;
  if (token === undefined || /^(?:на|в)$/.test(token.key)) return false;
  const { key } = token;
  const isJoint = (at: number) => /^[и,]$/.test(tokens[at]?.key ?? "");
  // `сколько ушло на кафе, и на такси`: what stands around both of them.
  const isAsking = (at: number, step: number): boolean =>
    isJoint(at) ? isAsking(at + step, step) : tokens[at] === undefined || isAskingWord(tokens, at, setting);
  // `на кофе и такси`, while `и сколько` only leads in.
  if (isJoint(index)) return isAsking(index - 1, -1) || isAsking(index + 1, 1);
  // `от кого пришло 5000`.
  if (PREPOSITIONS.has(key) && WHAT.test(tokens[index + 1]?.key ?? "")) return true;
  if (ASKING.has(key) || LEAD_IN.has(key) || TO_ME.has(key) || MONEY.has(key) || isTotal(key) || isSpendingVerb(key))
    return true;
  if ([HOW_MUCH, WHAT, LEFT, LIMITS, RECEIVED, RETURNED, CASH_TALK, MOVING].some((pattern) => pattern.test(key)))
    return true;
  // `сколько я проел`, but not `на школу` nor a category of that name.
  const led = PREPOSITIONS.has(tokens[index - 1]?.key ?? "");
  return !led && isPastVerb(key) && !isKnownThing(key) && categoryOf([token], setting) === null;
}

type Place = { readonly rest: readonly Token[]; readonly account: KnownAccount | null };

function accountIn(tokens: readonly Token[], setting: Setting): Place | null {
  // `сколько рублей на карте`: the preposition says where, so it is looked for first.
  for (const led of [true, false]) {
    for (const [index, token] of tokens.entries()) {
      const lead = /^(?:на|в|с|со)$/.test(token.key) ? 1 : 0;
      if (token.kind !== "word" || lead !== (led ? 1 : 0) || (!led && PREPOSITIONS.has(token.key))) continue;
      const hit = accountAt(tokens, index + lead, setting);
      if (hit !== null) {
        const rest = without(tokens, index, hit.end).filter((other) => currencyWord(other) === null);
        return { rest, account: settleAccount(hit, { usual: setting.bareCurrency }) };
      }
      // `сколько на счету` is about money, whichever account it is.
      const generic = /^(?:счету|счете|счетах|руках|карте|картах|кошельке|копилке|заначке)$/;
      if (led && generic.test(tokens[index + 1]?.key ?? "")) {
        return { rest: without(tokens, index, index + 2), account: null };
      }
    }
  }
  return null;
}
