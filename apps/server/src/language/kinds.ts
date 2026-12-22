import { scanAmounts } from "./amounts.js";
import { type Clause, clausesOf, isVerb } from "./clauses.js";
import { monthOf } from "./dates.js";
import { EXTRA } from "./differences.js";
import {
  agreesWith,
  feminineNominative,
  firstName,
  isAccountWord,
  isPersonDoing,
  isPersonFrom,
  isPersonObject,
  isPersonTo,
  isSubject,
  looksLikeAdjective,
  personDative,
  personName,
  placeName,
  WORKERS,
} from "./forms.js";
import { isKnownThing, isUsedUp, thingOf } from "./goods.js";
import { isBankName, isCashWord } from "./setting.js";
import { findPhrase, hasWord, type Token } from "./tokens.js";
import {
  ARRIVING_BILLS,
  CONJUNCTIONS,
  DEBTS,
  FILLERS,
  GIVING_VERBS,
  HOUSEHOLD,
  INCOME_NOUNS,
  INCOME_VERBS,
  isSpendingVerb,
  LOANS,
  LONE_INCOME,
  MONEY,
  noteOfVerb,
  PAY_NOUNS,
  PAYERS,
  PAYERS_FROM,
  PREPOSITIONS,
  RENTED_OUT,
  surelySpends,
  TO_ME,
} from "./words.js";

/** Which way the money went, and the words that said so. */
export type Kind = {
  readonly type: "expense" | "income" | "refund";
  /** Tokens that only told the direction and leave the note. */
  readonly rest: readonly Token[];
  /** Goes before the note: `занял у Пети` is `в долг у Пети`. */
  readonly lead?: string;
  /** A verb stood before the words, so the first of them may be an accusative. */
  readonly led: boolean;
};

/**
 * Reads the direction from the words of an entry. The rules go from the most telling words to the least;
 * whatever none of them recognizes is an expense, because that is what people write down most, unless the lines
 * stand under a heading that says otherwise.
 */
export function kindOf(tokens: readonly Token[], otherwise: Kind["type"] = "expense"): Kind {
  const { told, written } = plainly(withoutPayday(tokens));
  const { own, part } = cutPart(isAnother(told) ? told.slice(1) : told);
  const { entry, scene } = staged(own);
  const isSpent = entry.some((token) => isSpendingVerb(token.key));
  const found = directionOf(entry) ?? kind(isSpent ? "expense" : otherwise, entry, []);
  const rest = found.rest.some(isNamed) || scene.length === 0 ? found.rest : besideScene(found.rest, scene);
  return { ...found, rest: [...rest, ...part].flatMap((token) => written.get(token) ?? [token]) };
}

/** `получил 50000, из них 10000 на подарок маме`: what a part of it is for says nothing about the whole. */
function cutPart(tokens: readonly Token[]): { readonly own: readonly Token[]; readonly part: readonly Token[] } {
  const place = tokens.findIndex(({ key }, index) => key === "из" && OF_IT.test(tokens[index + 1]?.key ?? ""));
  const isPriced = tokens.slice(0, Math.max(place, 0)).some((token) => token.kind === "number");
  const end = isPriced ? (tokens[place - 1]?.kind === "mark" ? place - 1 : place) : tokens.length;
  return { own: tokens.slice(0, end), part: tokens.slice(end) };
}

/** The words of an entry without the clauses before it: `зарплата пришла, снял 10000` is `снял 10000`. */
export function withoutScene(tokens: readonly Token[]): readonly Token[] {
  const { told, written } = plainly(withoutPayday(tokens));
  const { main, before, clauses } = around(told);
  if (main === null || before.length === 0 || !standsAlone(main, before)) return withoutPayday(tokens);
  return clauses
    .slice(clauses.indexOf(main))
    .flatMap((clause) => clause.flatMap((token) => written.get(token) ?? [token]));
}

/** `из них`, `из неё`: what follows is about a part of the sum before. */
const OF_IT = /^(?:них|нее|него|которых|которой|которого)$/;

const PAYDAY = /^(?:зп$|зарплат|аванс|преми(?:и|я|ю|ей)$|пенси|получк|стипенди|отпускны)/;

/** `после зарплаты купил телефон`, `кроссовки в день зарплаты`: the noun only says when. */
function withoutPayday(tokens: readonly Token[]): readonly Token[] {
  const lengthAt = (index: number) => {
    const [first, second] = [tokens[index]?.key ?? "", tokens[index + 1]?.key];
    const lead = /^(?:после|перед|накануне)$/.test(first) ? 1 : first === "в" && second === "день" ? 2 : 0;
    return lead > 0 && PAYDAY.test(tokens[index + lead]?.key ?? "") ? lead + 1 : 0;
  };
  const rest = tokens.filter((_, index) => ![0, 1, 2].some((back) => lengthAt(index - back) > back));
  return rest.some((token) => token.kind === "word") ? rest : tokens;
}

type Staged = {
  /** What decides the direction and names the entry. */
  readonly entry: readonly Token[];
  /** What was said before it. It names the entry when the entry does not: `мастер починил кран, отдала 5000`. */
  readonly scene: readonly Token[];
};

/**
 * The amount belongs to one clause, and the direction is told there: `пенсия пришла, купила лекарств на 1840` is
 * spending. Another clause is left out when it speaks of other money or of somebody else, and only if the clause with
 * the amount says enough by itself: in `продал велосипед, отдал за 5000` it does not.
 */
function staged(tokens: readonly Token[]): Staged {
  const whole: Staged = { entry: tokens, scene: [] };
  const { main, before, after, clauses } = around(tokens);
  if (main === null) return whole;
  const giver = giverOf(main, before);
  if (giver !== null) return { entry: [giver, TO_WRITER, ...main.filter(isSaidByItself)], scene: [] };
  const creditor = creditorOf(main, before);
  if (creditor !== null)
    return {
      entry: [...main.filter((token) => isSaidByItself(token) && !PRONOUN.test(token.key)), creditor],
      scene: [],
    };
  if (!standsAlone(main, before)) return whole;
  const aside = [
    ...before.filter((clause) => main.some(isVerb) || !leadsTo(clause, main)),
    ...after.filter((clause) => !goesOn(clause, main)),
  ];
  const without = (left: readonly Clause[]) => clauses.filter((clause) => !left.includes(clause)).flat();
  const [all, own] = [typeOf(tokens), typeOf(without(aside))];
  const gives = main.some((token) => GIVING_VERBS.has(token.key));
  const isLent = directionOf(without(aside))?.lead !== undefined;
  const left = aside.filter(
    (clause) =>
      all !== own ||
      isLent ||
      (gives && hasDoer(clause)) ||
      (own === "expense" && (isAboutIncome(clause) || hasWord(clause, INCOME_VERBS))),
  );
  if (left.length === 0) return whole;
  const scene = before.find((clause) => left.includes(clause) && typeOf(clause) !== "income" && !isAboutIncome(clause));
  return { entry: without(left), scene: scene ?? [] };
}

type Around = {
  /** The only clause with a number. Null when there is nothing to choose from. */
  readonly main: Clause | null;
  /** The other clauses that tell something, unlike `с карты` or `молоко` between two commas. */
  readonly before: readonly Clause[];
  readonly after: readonly Clause[];
  readonly clauses: readonly Clause[];
};

function around(tokens: readonly Token[]): Around {
  const clauses = clausesOf(tokens);
  const isTelling = (clause: Clause) => clause.some((token) => isVerb(token) || isAboutMoney(token) || isWorker(token));
  // `получил сдачу 50, кофе 350`: the change is no price.
  const isPriced = (clause: Clause) => clause.some((token) => token.kind === "number");
  const isChange = (clause: Clause) => clause.some((token) => /^сдач[аиу]$/.test(token.key));
  const priced = clauses.filter(isPriced);
  const [main, other] = priced.length > 1 ? priced.filter((clause) => !isChange(clause)) : priced;
  const place = main === undefined ? -1 : clauses.indexOf(main);
  const before = clauses.slice(0, Math.max(place, 0)).filter(isTelling);
  const after = clauses.slice(place + 1).filter(isTelling);
  const isAlone = main === undefined || other !== undefined || before.length + after.length === 0;
  return { main: isAlone ? null : main, before, after, clauses };
}

function typeOf(tokens: readonly Token[]): Kind["type"] {
  return directionOf(tokens)?.type ?? "expense";
}

function isAboutMoney(token: Token): boolean {
  return INCOME_NOUNS.has(token.key);
}

function isAboutIncome(clause: Clause): boolean {
  return clause.some(isAboutMoney);
}

function isWorker(token: Token): boolean {
  return isPersonDoing(token) && WORKERS.test(token.key);
}

/** Puts `мне` where the clauses before have told it: `клиент пришел, заплатил 5000`. */
const TO_WRITER: Token = { kind: "word", text: "мне", key: "мне", index: 0, spaced: true };

/** Not the comma, the conjunction and the pronoun a clause begins with. */
function isSaidByItself(token: Token): boolean {
  return token.kind !== "mark" && !CONJUNCTIONS.has(token.key) && !/^он[аи]?$/.test(token.key);
}

function withoutOpening(clause: Clause): Clause {
  return clause.slice(clause.findIndex((token) => token.kind !== "mark" && !CONJUNCTIONS.has(token.key)));
}

/** Somebody came or got money and then gave it. After any other deed, `Маша купила билеты, отдала 700`, she was paid. */
const CAME =
  /^(?:(?:при|за|у)(?:шел|шла|шли|ходил|ехал|езжал|летел|бежал|бегал)|заскочил|верну(?:лся|лась|лись)|появил|был[аи]?$|получил|прода|заработал|выиграл|проиграл|проспорил)/;

/** `Петя приехал, отдал 5000`: he did both. Null when the giver is the writer. */
function giverOf(main: Clause, before: readonly Clause[]): Token | null {
  const place = main.findIndex((token) => GIVING_VERBS.has(token.key));
  const verb = main[place]?.key;
  // `отдал за такси 500` paid for it.
  if (verb === undefined || main[place + 1]?.key === "за" || hasDoer(main) || main.some(isPersonTo)) return null;
  // `сделал ремонт соседу, он заплатил 15000`, `встретил Петю, он вернул 1000`.
  if (/^он[аи]?$/.test(main[place - 1]?.key ?? "")) {
    const people = before.flat().filter((token) => isPersonTo(token) || !/плат/.test(verb));
    return people.map(asDoer).find((person) => person !== null) ?? null;
  }
  const deeds = deedsBefore(before);
  const doer = doersIn(deeds).find((person) => agreesWith(person, verb));
  const verbs = deeds.filter(isVerb);
  const cameBy = verbs.length > 0 && verbs.every(({ key }) => CAME.test(key)) && !deeds.some(isWorker);
  return doer !== undefined && (cameBy || main[0]?.key === "и") ? doer : null;
}

/** `соседу`, `Петю` → `сосед`, `Петя`. Null for a word that is no person. */
function asDoer(token: Token): Token | null {
  if (isPersonDoing(token)) return token;
  const key = personName(token)?.toLowerCase() ?? firstName(token.key) ?? feminineNominative(token.key);
  if (key === null) return null;
  const isName = /^\p{Lu}/u.test(token.text);
  const doer = { ...token, key, text: isName ? key.charAt(0).toUpperCase() + key.slice(1) : key };
  return isPersonDoing(doer) ? doer : null;
}

/** What the last person who was named did, up to the clause with the amount. */
function deedsBefore(before: readonly Clause[]): Clause {
  const place = before.map(hasDoer).lastIndexOf(true);
  return place === -1 ? [] : before.slice(place).flat();
}

/** `мама купила продукты, вернул 1800`, `вернул ей 1800`: the money went to her. Null when nobody waits for it. */
function creditorOf(main: Clause, before: readonly Clause[]): Token | null {
  const toWhom = main.find(isPersonTo);
  const isLent = toWhom !== undefined && main.some((token) => /^(?:занял|одолжил)[аи]?$/.test(token.key));
  const isReturned = isLent || main.some((token) => /^(?:вернул|возместил)[аи]?$/.test(token.key));
  const isNamedHere = toWhom !== undefined && !PRONOUN.test(toWhom.key);
  const isToShop = main.some((token) => PREPOSITIONS.has(token.key));
  if (!isReturned || isNamedHere || isToShop || comesToMe(main) || namesIn(main).length > 0) return null;
  const deeds = deedsBefore(before);
  // `встретил Петю, вернул ему 1000`.
  const [doer] = toWhom === undefined ? doersIn(deeds) : before.flat().flatMap((token) => asDoer(token) ?? []);
  const dative = doer === undefined ? null : personDative(doer);
  const paid = toWhom !== undefined || deeds.some(({ key }) => isSpendingVerb(key) && !CAME.test(key));
  return doer === undefined || dative === null || !paid ? null : { ...doer, text: dative, key: dative.toLowerCase() };
}

/** Whether a clause tells what its amount was without the others. */
function standsAlone(main: Clause, before: readonly Clause[]): boolean {
  const isThing = (token: Token) => isKnownThing(token.key) || isAboutMoney(token) || DUES.test(token.key);
  const verb = main.find(isVerb);
  // `кофе 350`, while `за обед 500` and `на такси 500` go on.
  if (verb === undefined) {
    const first = withoutOpening(main)[0]?.key ?? "";
    // `вернула куртку, новая 7200`, while `продал велосипед, новый, 5000` still tells about the sale.
    if (NEW.test(first)) return !before.some((clause) => clause.some(({ key }) => /^прода/.test(key)));
    return !PREPOSITIONS.has(first) && main.some(isThing);
  }
  // `зарплата пришла, раздал долги 15000`, while in `зарплата пришла, составила 120000` it is the salary still.
  const isPaid = before.some((clause) => clause.some(({ key }) => PAYDAY.test(key)));
  if (isPaid && !INCOME_VERBS.has(verb.key) && !GIVING_VERBS.has(verb.key)) return !AMOUNTS_TO.test(verb.key);
  // `продал телефон и доплатил 5000`, `вернул обувь, взял другую 7000`.
  if (/^(?:за|до|о|у|про)платила?$/.test(verb.key)) return true;
  if (/^взял/.test(verb.key) && namesIn(main).length > 0) return true;
  if (GIVING_VERBS.has(verb.key)) {
    const isSaid = hasDoer(main) || hasWord(main, TO_ME) || main.some((token) => isPersonTo(token) || isThing(token));
    // `продал велосипед, отдал за 5000`, `сделал сайт, заплатили 20000`.
    return isSaid || !(/[лсз]и$/.test(verb.key) || before.some((clause) => clause.some(isSale)));
  }
  if (surelySpends(verb.key) || INCOME_VERBS.has(verb.key) || /^(?:снял|верну|сдал)/.test(verb.key)) return true;
  return main.some((token) => isThing(token) || isPersonTo(token) || isPersonFrom(token));
}

/** Said of a sum: `составила 120000`, `вышло 120000`. */
const AMOUNTS_TO = /ло(?:сь)?$|^(?:состав|оказал|получ|вышл|был|набра|насчит|накоп)/;

/** `продали дачу, заплатили налог 50000`. */
const DUES = /^(?:налог|штраф|комисси|(?:гос)?пошлин|взнос|неустойк)/;

function isSale(token: Token): boolean {
  return /^(?:про|с)дал[аи]?$/.test(token.key);
}

/** What the clause names itself: `вернула куртку`, `зарплата пришла`, unlike `вернули деньги` and `Петя скинул`. */
function namesIn(clause: Clause): readonly Token[] {
  return clause.filter(
    (token, index) =>
      isNaming(token) && !isVerb(token) && !isPersonDoing(token) && !isPersonTo(token) && !isGoverned(clause, index),
  );
}

/** `Петя скинул, пицца 900`, `возврат, куртка 5000`: the price that follows says how much it was. */
function leadsTo(clause: Clause, main: Clause): boolean {
  // `зп не пришла, обед 500`.
  if (clause.some((token) => token.key.startsWith("не "))) return false;
  // `заказал кухню, аванс 50000`.
  if (hasWord(main, PREPAID) && clause.some((token) => surelySpends(token.key))) return true;
  const verb = clause.find(isVerb);
  const isBought = main.some((token) => isUsedUp(token.key));
  // `доход, такси 700` is one entry, `зарплата, такси 700` is not.
  if (verb === undefined) return !clause.some(isWorker) && !(isBought && clause.some(({ key }) => PAYDAY.test(key)));
  // `отменили рейс, билет 120 евро`, while `отменили рейс, новый билет 120 евро` bought another one.
  if (CANCELLED.test(verb.key))
    return !isBought && !isAfterTrip(clause, main) && !main.some(({ key }) => NEW.test(key));
  // `клиент пришел, стрижка 1500`, while `клиент отменился, кофе 180` brought nothing.
  if (clause.some((token) => PAYERS.test(token.key))) return !isBought || PAID.test(verb.key) || CAME.test(verb.key);
  if (namesIn(clause).length > 0 || clause.some((token) => PREPOSITIONS.has(token.key))) return false;
  return GIVING_VERBS.has(verb.key) || (INCOME_VERBS.has(verb.key) && !isBought);
}

const PREPAID = new Set(["аванс"]);
const CANCELLED = /^отменил[аи]?$/;
/** What a client does who pays. */
const PAID = /^(?:(?:за|о|до|вы)плат|рассчит|переве|скину|(?:вы|по)?куп|заказа|забра|взя)/;
/** `вернула куртку, новая 7200`: another one was bought. */
const NEW = /^(?:нов(?:ый|ая|ое|ые)|друг(?:ой|ая|ое|ие))$/;

/** `отменили рейс, отель 90 евро`: the night was paid because of it. */
function isAfterTrip(clause: Clause, main: Clause): boolean {
  const isOf = (words: Clause, pattern: RegExp) => words.some((token) => pattern.test(token.key));
  return isOf(clause, /^(?:рейс|вылет|поезд$|самолет)/) && isOf(main, /^(?:отел|гостиниц|хостел)/);
}
const SHARE = /^(?:половин|част|треть|остал|остат|сдач)/;
/** A part of a price in the words of who gave it back: `половину вернул Саша`. */
export const PART = /^(?:половин[ау]|част[ьи]|треть|дол[яю]|остальное|остаток)$/;

/** `куртка 3000, вернула` is about the same money, `зп 100000, отдал маме` is not. */
function goesOn(clause: Clause, main: Clause): boolean {
  if (clause.some((token) => CANCELLED.test(token.key))) return true;
  if (clause.some((token) => surelySpends(token.key))) return false;
  if (clause.some(isPersonTo) && main.some((token) => isVerb(token) || isAboutMoney(token))) return false;
  // `аренда 45000, Маша перевела`, while in `такси 500, Петя приехал` he paid nothing.
  const isAbout = !hasDoer(clause) || clause.some(({ key }) => GIVING_VERBS.has(key) || /^верну/.test(key));
  return isAbout && !clause.some((token) => SHARE.test(token.key)) && namesIn(clause).length === 0;
}

const PRONOUN = /^(?:ему|ей|им|н?его|н?ее|н?их|это)$/;

/** Whether an entry has a name of its own besides what was done with the money. */
function isNamed(token: Token): boolean {
  if (!isNaming(token) || isVerb(token) || PRONOUN.test(token.key)) return false;
  return !isAccountWord(token.key) && !isCashWord(token.key) && !isBankName(token.key);
}

/** `приходил мастер, отдала 5000` is `мастер`, and `отдала ему 3500 наличными` still says how it was paid. */
function besideScene(rest: readonly Token[], scene: readonly Token[]): readonly Token[] {
  const came = /^(?:при(?:ходил|езжал|ехал)|заходил|был)[аи]?$/;
  const told = scene.filter((token) => !INCOME_VERBS.has(token.key) && !came.test(token.key));
  const isSpare = (token: Token, index: number) =>
    isVerb(token) ||
    PRONOUN.test(token.key) ||
    token.kind === "mark" ||
    CONJUNCTIONS.has(token.key) ||
    (PREPOSITIONS.has(token.key) && PRONOUN.test(rest[index + 1]?.key ?? ""));
  return [...told, ...rest.filter((token, index) => token.kind === "number" || !isSpare(token, index))];
}

function directionOf(tokens: readonly Token[]): Kind | null {
  const plus = tokens.findIndex((token, index) => isPlus(tokens, token, index));
  if (plus !== -1) return kind("income", tokens, [plus]);
  for (const read of RULES) {
    const found = read(tokens);
    if (found !== null) return found;
  }
  return null;
}

/**
 * The words with every sum as one number, so that `5 тысяч рублей от мамы` says the same as `5000 от мамы`, and
 * without the meaning of what is denied: `такси 500, залог не вернули` is no refund. `written` keeps what was changed.
 */
function plainly(tokens: readonly Token[]) {
  const told: Token[] = [];
  const written = new Map<Token, readonly Token[]>();
  let end = 0;
  for (const sum of scanAmounts(tokens, new Set())) {
    // The sign is not a part of the number: it says the direction.
    const start = sum.sign === null ? sum.start : sum.start + 1;
    const [first] = tokens.slice(start, sum.end);
    if (first === undefined) continue;
    const number: Token = { ...first, kind: "number" };
    written.set(number, tokens.slice(start, sum.end));
    told.push(...tokens.slice(end, start), number);
    end = sum.end;
  }
  told.push(...tokens.slice(end));
  return { told: told.map((token, index) => (told[index - 1]?.key === "не" ? denied(token) : token)), written };

  function denied(token: Token): Token {
    const silent: Token = { ...token, key: `не ${token.key}` };
    written.set(silent, written.get(token) ?? [token]);
    return silent;
  }
}

/** `+зп`, `зп +180000`, `плюс 5000`. A plus between two numbers adds them. */
function isPlus(tokens: readonly Token[], token: Token, index: number): boolean {
  if (token.key === "плюс") return index === 0;
  if (token.key !== "+") return false;
  // `очки +1 2500`: the price is still to come.
  if (index > 0 && tokens[index + 2]?.kind === "number") return false;
  return index === 0 || (token.spaced && tokens[index + 1]?.spaced === false && tokens[index - 1]?.kind === "word");
}

/** What comes in as often as it is paid for: `+ аренда 30000`, `+подарок 5000`, and `+ чаевые 500`. */
const EITHER_WAY = /^(?:аренд|квартир|подар)/;
const SERVICE = /^(?:массаж|стриж|маникюр|педикюр|ресниц|бров|эпиляц|тренировк)/;

/**
 * `плюс такси 800`, `+800 такси`, `плюс ещё на такси 800`: one more purchase. `+велосипед 5000` may be a sale,
 * `плюс велосипед` is not. `+700 за такси` was given back, while `плюс за такси 700` was paid.
 */
function isAnother([sign, ...words]: readonly Token[]): boolean {
  const isWord = sign?.key === "плюс";
  if (!isWord && sign?.key !== "+") return false;
  const isSkipped = ({ key, kind }: Token) => kind === "number" || FILLERS.has(key);
  const start = words.findIndex((token) => !isSkipped(token));
  const isFor = /^(?:на|за)$/.test(words[start]?.key ?? "") && (isWord || words[start - 1]?.kind !== "number");
  const next = words[isFor ? start + 1 : start];
  if (next?.kind !== "word" || EITHER_WAY.test(next.key) || (!isWord && /^чаев/.test(next.key))) return false;
  // `+2000 массаж` is what a masseur earned.
  if (!isWord && start > 0 && SERVICE.test(next.key)) return false;
  return isUsedUp(next.key) || EXTRA.test(next.key) || DUES.test(next.key) || (isWord && isKnownThing(next.key));
}

function kind(
  type: Kind["type"],
  tokens: readonly Token[],
  taken: readonly number[],
  options: { readonly lead?: string; readonly led?: boolean } = {},
): Kind {
  const rest = tokens.filter((_, index) => !taken.includes(index));
  return { type, rest, led: options.led ?? false, ...(options.lead === undefined ? {} : { lead: options.lead }) };
}

function placeOf(tokens: readonly Token[], pattern: RegExp): number {
  return tokens.findIndex((token) => pattern.test(token.key));
}

function placesOf(tokens: readonly Token[], ...sets: readonly ReadonlySet<string>[]): readonly number[] {
  return tokens.flatMap((token, index) => (sets.some((words) => words.has(token.key)) ? [index] : []));
}

/** `половину вернул Саша` is named after him. With nobody named the part is all there is to say. */
function partIn(tokens: readonly Token[]): readonly number[] {
  return hasDoer(tokens) ? tokens.flatMap(({ key }, index) => (PART.test(key) ? [index] : [])) : [];
}

/** `у коллеги`, `у моей коллеги`: the preposition says the case, whatever the form looks like. */
function isGoverned(tokens: readonly Token[], index: number): boolean {
  const before = tokens[index - 1]?.key ?? "";
  if (PREPOSITIONS.has(before)) return true;
  return (looksLikeAdjective(before) || /^(?:мо|тво|сво|наш|ваш)ей$/.test(before)) && isGoverned(tokens, index - 1);
}

function doersIn(tokens: readonly Token[]): readonly Token[] {
  return tokens.filter((token, index) => isPersonDoing(token) && !isGoverned(tokens, index));
}

function hasDoer(tokens: readonly Token[]): boolean {
  return doersIn(tokens).length > 0;
}

function comesToMe(tokens: readonly Token[]): boolean {
  return hasWord(tokens, TO_ME) || hasDoer(tokens);
}

/** `мама перевела`, `мастер маникюра отдала`: the form of the verb says whether that person did it. */
export function isDoneBySomebody(tokens: readonly Token[], verb: number): boolean {
  const doers = doersIn(tokens);
  const key = tokens[verb]?.key ?? "";
  // `Петя и Маша скинули`, `мама с папой подарили`.
  const several = /[лсз]и(?:сь)?$/.test(key) && tokens.some((token) => /^(?:и|с|со)$/.test(token.key));
  return doers.length > 0 && (several || doers.some((person) => agreesWith(person, key)));
}

/** Whether somebody else did it: a person from the lists, or an unknown name right before the verb. */
function isDoneByOther(tokens: readonly Token[], verb: number): boolean {
  if (isDoneBySomebody(tokens, verb)) return true;
  if (hasDoer(tokens)) return false;
  const before = tokens[verb - 1];
  // `у брата занял`.
  if (before === undefined || isGoverned(tokens, verb - 1)) return false;
  return isSubject(before, tokens[verb]?.key ?? "") && !isKnownThing(before.key);
}

/** The words on both sides of the one at `place` that belong to it: up to a number, a mark or a preposition. */
function besides(tokens: readonly Token[], place: number): readonly Token[] {
  const isPart = (token: Token | undefined) => token?.kind === "word" && !PREPOSITIONS.has(token.key);
  let start = place;
  while (isPart(tokens[start - 1])) start -= 1;
  let end = place + 1;
  while (isPart(tokens[end])) end += 1;
  // `за ремонт получил 5000`: these words belong to the preposition.
  const governed = PREPOSITIONS.has(tokens[start - 1]?.key ?? "");
  return [...(governed ? [] : tokens.slice(start, place)), ...tokens.slice(place + 1, end)];
}

/** Words that name something, unlike pronouns, prepositions and the word for money itself. */
function isNaming(token: Token): boolean {
  return ![PREPOSITIONS, FILLERS, TO_ME, MONEY].some((words) => words.has(token.key)) && token.kind === "word";
}

/** Money lent by a bank. Given back it is a payment: `возврат кредита`, `вернул банку 5000`. */
const BANK_LOAN = /^(?:(?:микро)?кредит|микрозайм|ипотек|рассрочк|банку$)/;

function isPaidToBank(tokens: readonly Token[], verb: number): boolean {
  const [next] = tokens.slice(verb + 1).filter(isNaming);
  return BANK_LOAN.test(next?.key ?? "") || besides(tokens, verb).some((token) => BANK_LOAN.test(token.key));
}

/** `вернулся домой на такси`, `вернулись с дачи`: the person came back. Money or a deposit is named, or stands alone. */
function isComingHome(tokens: readonly Token[], verb: number): boolean {
  const key = tokens[verb]?.key ?? "";
  if (!/^вернул(?:ся|ась|ись)$/.test(key)) return false;
  const agrees = key.endsWith("ся") ? /[^аеиоуыэюя]$/ : key.endsWith("ась") ? /[аяь]$/ : /[аыи]$/;
  const subjects = besides(tokens, verb).filter((token) => isNaming(token) || MONEY.has(token.key));
  if (subjects.some((token) => agrees.test(token.key) && token.key !== "домой" && !isPersonDoing(token))) return false;
  return tokens.some((token, index) => index !== verb && isNaming(token) && !isAccountWord(token.key));
}

/** Money that came back: a purchase returned to a shop, or a debt. */
function returned(tokens: readonly Token[]): Kind | null {
  const many = placeOf(tokens, /^(?:возврат|возвратили|вернули|вернул(?:ась|ось|ись|ся)|рефанд|refund)$/);
  const taken = [many, ...placesOf(tokens, TO_ME, MONEY, INCOME_VERBS)];
  if (isComingHome(tokens, many)) return null;
  if (many !== -1) {
    if (isPaidToBank(tokens, many)) return kind("expense", tokens, []);
    // `возврат долга Пете`, `возврат клиенту`, and without a name somebody else's debt that came back.
    if (tokens[many]?.key === "возврат" && (hasWord(tokens, DEBTS) || tokens.some(isPersonTo))) {
      return kind(tokens.some(isPersonTo) ? "expense" : "income", tokens, []);
    }
    // `вернули Маше 3000`, while `вернули папе налог` and `маме вернули 3000` came from outside.
    const [person] = tokens.slice(many + 1).filter((token) => isNaming(token) && !DEBTS.has(token.key));
    const isOwn = isPersonTo(person) && !hasWord(tokens, TO_ME);
    if (isOwn && /ли$/.test(tokens[many]?.key ?? "") && namesIn(tokens).every((token) => DEBTS.has(token.key))) {
      return kind("expense", tokens, [...taken, ...placesOf(tokens, DEBTS)], { lead: "долг" });
    }
    const own = hasWord(tokens, DEBTS) || placeOf(tokens, /^налог/) !== -1;
    return kind(own ? "income" : "refund", named(tokens, many + 1), taken, { led: true });
  }
  if (hasWord(tokens, DEBTS)) {
    // `забрал долг у Пети`, `Маша погасила долг`, while `муж погасил долг` paid out of the same budget.
    const collected = placeOf(tokens, /^(?:забрал|стребовал)[аи]?$/);
    if (collected !== -1) return kind("income", tokens, [collected], { led: true });
    const paidOff = placeOf(tokens, /^(?:погасил|закрыл|выплатил)[аи]?$/);
    const isBill = findPhrase(tokens, ["за"]) !== -1 || findPhrase(tokens, ["по"]) !== -1;
    const isOwnDebt = isBill || hasWord(tokens, HOUSEHOLD);
    if (paidOff !== -1 && !isOwnDebt && (hasWord(tokens, TO_ME) || isDoneByOther(tokens, paidOff))) {
      return kind(tokens.some(isPersonTo) ? "expense" : "income", tokens, []);
    }
  }
  const settled = settledUp(tokens);
  if (settled !== null) return settled;
  const one = placeOf(tokens, /^(?:вернула?|возвратила?|отдала?|отдали)$/);
  // `отменил бронь 5600`: the money comes back.
  if (one === -1) return placeOf(tokens, /^отменил[аи]?$/) === -1 ? null : kind("refund", tokens, []);
  if (hasWord(tokens, DEBTS)) {
    // `Петя вернул долг` says it best as it is, `вернул маме долг` is `долг маме`.
    if (isDoneByOther(tokens, one)) return kind("income", tokens, placesOf(tokens, TO_ME));
    if (tokens.some(isPersonTo)) return kind("expense", tokens, [one, ...placesOf(tokens, DEBTS)], { lead: "долг" });
    return kind(comesToMe(tokens) ? "income" : "expense", tokens, [one, ...placesOf(tokens, TO_ME)], { led: true });
  }
  if (/^отда/.test(tokens[one]?.key ?? "")) return null;
  if (isPaidToBank(tokens, one)) return kind("expense", tokens, []);
  if (tokens.some(isPersonTo)) return kind("expense", tokens, [one], { lead: "долг" });
  const type = comesToMe(tokens) ? "income" : "refund";
  return kind(type, tokens, [one, ...placesOf(tokens, TO_ME, MONEY), ...partIn(tokens)], { led: true });
}

/** `Маша рассчиталась 3000`, `Маша погасила 3000`: with nothing said of what was paid for, it is what she owed. */
function settledUp(tokens: readonly Token[]): Kind | null {
  const verb = placeOf(tokens, /^(?:(?:рассчи|распла)тал(?:ся|ась|ись)|(?:расплатил)(?:ся|ась|ись)|погасил[аи]?)$/);
  if (verb === -1 || hasWord(tokens, HOUSEHOLD) || !isDoneBySomebody(tokens, verb)) return null;
  const withMe = findPhrase(tokens, ["со", "мной"]);
  const taken = [verb, ...placesOf(tokens, TO_ME), ...(withMe === -1 ? [] : [withMe, withMe + 1])];
  const isAlone = tokens.every(
    (token, index) =>
      taken.includes(index) || !(isNaming(token) || PREPOSITIONS.has(token.key)) || isPersonDoing(token),
  );
  return isAlone ? kind("income", tokens, taken) : null;
}

/** `сдал куртку` returns it to the shop, `сдал квартиру` rents it out, `сдал анализы` pays for them. */
function handedIn(tokens: readonly Token[]): Kind | null {
  const handed = placeOf(tokens, /^сда(?:л[аи]?|ю|ем|ча)$/);
  if (handed === -1) return null;
  // `сдал куртку в химчистку` pays for the service.
  const service = /^(?:химчистк|чистк|стирк|ремонт|ателье|сервис|мойк|багаж|камер|хранени)/;
  if (tokens.some((token, index) => service.test(token.key) && PREPOSITIONS.has(tokens[index - 1]?.key ?? ""))) {
    return kind("expense", tokens, [handed], { led: true });
  }
  const rented = hasWord(tokens, RENTED_OUT) || findPhrase(tokens, ["в", "аренду"]) !== -1;
  // `сдача квартиры` is rent, any other `сдача` is change or a test.
  if (tokens[handed]?.key === "сдача") return rented ? kind("income", tokens, []) : null;
  // `сдал в школу 1500`, `сдал деньги 1500`: with no thing to hand in, it is the money that was given.
  const isThing = (token: Token, index: number) =>
    index !== handed && isNaming(token) && !isPersonObject(token) && !isGoverned(tokens, index);
  const goesBack = tokens.some((token) => /^(?:магазин|обратно|назад)/.test(token.key)) || tokens.some(isThing);
  if (!goesBack || tokens.some((token) => /^(?:анализ|кров|на$|экзамен|тест|мазок|зачет)/.test(token.key))) {
    return kind("expense", tokens, [handed], { led: true });
  }
  return kind(rented ? "income" : "refund", tokens, [handed], { led: true });
}

/** `возврат билета` is about `билет`. The dictionary form replaces a genitive only for a word it knows. */
function named(tokens: readonly Token[], place: number): readonly Token[] {
  const token = tokens[place];
  const word = token === undefined || !/(?:[аяыи]|[оеё][вйк])$/.test(token.key) ? null : thingOf(token.key)?.word;
  if (token === undefined || !word || word === token.key) return tokens;
  return tokens.map((other) => (other === token ? { ...token, text: word } : other));
}

/** `занял соседу` and `сосед занял у меня` give, `занял у соседа`, `Петя занял мне` and `взял у мамы` take. */
function lent(tokens: readonly Token[]): Kind | null {
  const mine = placeOfMine(tokens);
  const occupied = placeOf(tokens, /^занял[аи]?$/);
  if (occupied !== -1) {
    const byOther = isDoneByOther(tokens, occupied) && !hasWord(tokens, TO_ME);
    const gives = mine !== -1 || byOther || tokens.some(isPersonTo);
    const taken = [occupied, ...placesOf(tokens, TO_ME), ...(mine === -1 ? [] : [mine, mine + 1])];
    return kind(gives ? "expense" : "income", tokens, taken, IN_DEBT);
  }
  const helped = placeOf(tokens, /^одолжил[аи]?$/);
  if (helped !== -1) {
    const takes = mine === -1 && (findPhrase(tokens, ["у"]) !== -1 || comesToMe(tokens));
    return kind(takes ? "income" : "expense", tokens, [helped, ...placesOf(tokens, TO_ME)], IN_DEBT);
  }
  if (!isTakenFromPerson(tokens) && !isTakenTillPay(tokens)) return null;
  return kind("income", tokens, [placeOf(tokens, TOOK), ...placesOf(tokens, MONEY, DEBTS)], IN_DEBT);
}

/** `взял в долг` brings money in, `дал в долг` takes it out. */
function borrowed(tokens: readonly Token[]): Kind | null {
  const debt = findPhrase(tokens, ["в", "долг"]);
  if (debt === -1 && !hasWord(tokens, LOANS)) return null;
  const spoken = debt === -1 ? { taken: [], options: { led: true } } : { taken: [debt, debt + 1], options: IN_DEBT };
  const took = placeOf(tokens, TOOK_LOAN);
  // `взял в кредит холодильник` bought it.
  const credit = findPhrase(tokens, ["в", "кредит"]);
  const others = tokens.filter((token, index) => token.kind === "word" && ![took, credit, credit + 1].includes(index));
  if (credit !== -1 && others.length > 0) return null;
  if (took !== -1) {
    // `Петя взял в долг`, `у меня взяли в долг`: it was the person's money. A bank lends its own.
    const mine = placeOfMine(tokens);
    const byOther = isDoneByOther(tokens, took) && (debt !== -1 || findPhrase(tokens, ["взаймы"]) !== -1);
    const gives = (mine !== -1 || byOther) && !hasWord(tokens, TO_ME);
    const said = gives && mine !== -1 ? [mine, mine + 1] : [];
    return kind(gives ? "expense" : "income", tokens, [took, ...spoken.taken, ...said], spoken.options);
  }
  const gave = placeOf(tokens, /^дал[аи]?$/);
  // `в долг у брата 5000`, while `купил в долг у брата` paid for something.
  if (gave === -1) {
    const lends =
      (debt !== -1 || findPhrase(tokens, ["взаймы"]) !== -1) && !tokens.some((token) => isSpendingVerb(token.key));
    return lends && placeOfLender(tokens) !== -1 ? kind("income", tokens, spoken.taken, spoken.options) : null;
  }
  const type = comesToMe(tokens) ? "income" : "expense";
  return kind(type, tokens, [gave, ...spoken.taken, ...placesOf(tokens, TO_ME)], spoken.options);
}
export const IN_DEBT = { lead: "в долг" };

/** `у меня`, `у нас`. */
function placeOfMine(tokens: readonly Token[]): number {
  return Math.max(findPhrase(tokens, ["у", "меня"]), findPhrase(tokens, ["у", "нас"]));
}

/** `взял`, and what people say of a small sum: `перехватил 5000 до зарплаты`, `стрельнул у Пети 500`. */
const TOOK = /^(?:взя|перехвати|стрельну)л[аи]?$/;
/** `оформил микрозайм` too, while `оформил визу` paid for it. */
const TOOK_LOAN = /^(?:(?:взя|перехвати|стрельну|получи|оформи)л[аи]?|выдали)$/;

/** Where `у брата`, `у моей мамы` begins. */
function placeOfLender(tokens: readonly Token[]): number {
  return tokens.findIndex((token, index) => {
    const own = /^(?:мо|сво)(?:его|ей|их)$/.test(tokens[index + 1]?.key ?? "") ? 1 : 0;
    return token.key === "у" && isPersonFrom(tokens[index + 1 + own]);
  });
}

/** `взял 5000 до зарплаты`: whoever lent it, it is to be given back. */
function isTakenTillPay(tokens: readonly Token[]): boolean {
  const isLent = tokens.some(({ key }, index) => key === "до" && PAYDAY.test(tokens[index + 1]?.key ?? ""));
  const isBare = tokens.every((token) => !isNaming(token) || TOOK.test(token.key) || PAYDAY.test(token.key));
  return isLent && isBare && placeOf(tokens, TOOK) !== -1;
}

/**
 * `взял у мамы 5000 до зарплаты`, `у мамы взяла 5000 на ремонт` are loans, while `взял у Пети велосипед` and
 * `взял у Пети на 5000` are purchases.
 */
function isTakenFromPerson(tokens: readonly Token[]): boolean {
  if (placeOfLender(tokens) === -1 || placeOf(tokens, TOOK) === -1) return false;
  if (findPhrase(tokens, ["в", "долг"]) !== -1) return false;
  const until = tokens.findIndex(
    (token, index) => /^(?:до|на|под)$/.test(token.key) && tokens[index + 1]?.kind === "word",
  );
  const rest = until === -1 ? tokens : tokens.slice(0, until);
  return rest.every(
    (token, index) =>
      TOOK.test(token.key) ||
      token.key === "долг" ||
      !(isNaming(token) || token.key === "на") ||
      isGoverned(rest, index),
  );
}

const OWED = /^(?:(?:авто)?кредит|ипотек|(?:микро)?займ|долг|рассрочк|алимент|зарплат|аванс)/;
/** What makes interest a cost: `погасил проценты`, `проценты банку`, `проценты за просрочку`. */
const CHARGED = /^(?:оплат|уплат|погас|погаш|просроч|пени$|штраф|комисси|банку$|списа|сняли$)/;

/** `проценты по вкладу` and `выплата по страховке` come in, and `по кредиту` they go out. */
function paidOut(tokens: readonly Token[]): Kind | null {
  const interest = placeOf(tokens, /^процент(?:ы|ов)?$/);
  const deposited = placeOf(tokens, /^(?:вклад|депозит|остат|счет)/) !== -1;
  if (
    interest !== -1 &&
    tokens[interest - 1]?.kind !== "number" &&
    (tokens[interest]?.key !== "процент" || deposited)
  ) {
    // `проценты в банк`, while `проценты пришли в банк`.
    const toBank = findPhrase(tokens, ["в", "банк"]) !== -1 && !hasWord(tokens, INCOME_VERBS);
    const isCharged = toBank || tokens.some(({ key }) => CHARGED.test(key) || surelySpends(key));
    if (placeOf(tokens, OWED) !== -1 || (isCharged && !deposited)) return kind("expense", tokens, []);
    return kind("income", tokens, placesOf(tokens, INCOME_VERBS));
  }
  // `купоны по облигациям`, while `купоны 500` may be from a shop.
  if (placeOf(tokens, /^купон/) !== -1 && placeOf(tokens, /^(?:облигаци|офз)/) !== -1) {
    return kind("income", tokens, placesOf(tokens, INCOME_VERBS));
  }
  // `расчет при увольнении`, `уволили, выплатили 80000`.
  if (
    placeOf(tokens, /^(?:уволил|увольнени|сократили|сокращени)/) !== -1 &&
    placeOf(tokens, /^(?:расчет|выплат)/) !== -1
  ) {
    return kind("income", tokens, []);
  }
  if (cameFrom(tokens) || isIncoming(tokens)) {
    return kind("income", tokens, placesOf(tokens, INCOME_VERBS, TO_ME));
  }
  const pays = placeOf(tokens, /^выплат[аы]$/) !== -1 && placeOf(tokens, OWED) === -1 && !tokens.some(isPersonTo);
  return pays ? kind("income", tokens, placesOf(tokens, INCOME_VERBS)) : null;
}

/** Income named by a noun: `зарплата`, `аванс`, `кэшбэк`. Paid to somebody or for something it is a cost. */
function earned(tokens: readonly Token[]): Kind | null {
  const noun = tokens.findIndex(
    (token, index) =>
      (INCOME_NOUNS.has(token.key) || isAid(tokens, index) || isLoneIncome(tokens, index)) &&
      !PREPOSITIONS.has(tokens[index - 1]?.key ?? "") &&
      !BESIDES.test(tokens[index - 1]?.key ?? ""),
  );
  const name = tokens[noun]?.key;
  if (name === undefined) return null;
  // `потратил зарплату`, `отметили премию`, while `клиент купил картину` and `папа отдал зарплату` brought money.
  const isSpent = tokens.some(({ key }) => surelySpends(key) && !(GIVING_VERBS.has(key) && comesToMe(tokens)));
  if (isSpent && !PAYERS.test(name)) return kind("expense", tokens, []);
  // `начисление за свет`.
  if (name === "начисление" && tokens.some((token) => UTILITY.test(token.key))) return kind("expense", tokens, []);
  const isPaid = isPaidByMe(tokens) || isPaidToSomebody(tokens, noun) || isPrepayment(tokens, name) || isPrize(tokens);
  const isGiven = PAY_NOUNS.has(name) || isAid(tokens, noun);
  if (isGiven && isPaid && !comesToFamily(tokens)) return kind("expense", tokens, []);
  // `оказал материальную помощь`.
  if (tokens.some(({ key }) => /^оказала?$/.test(key))) return kind("expense", tokens, []);
  const verbs = placesOf(tokens, INCOME_VERBS, TO_ME, GIVING_VERBS);
  // `доход 5000 фриланс`: the word says the direction, and what it was for is still there.
  const others = tokens.filter((token) => token.kind === "word").length - verbs.length - 1;
  const tied = PREPOSITIONS.has(tokens[noun + 1]?.key ?? "");
  const spare = /^(?:доход|доходы|приход)$/.test(name) && others > 0 && !tied ? [noun] : [];
  return kind("income", tokens, [...verbs, ...spare], { led: verbs.length > 0 });
}

/** `мужу дали премию`, `жене зарплата 60000`, while `жене дал аванс` is the money of the writer. */
function comesToFamily(tokens: readonly Token[]): boolean {
  const isPersonal = tokens.some((token) => /^(?:мужу|жене|сыну|дочери|дочке)$/.test(token.key));
  const comes = /^(?:приш(?:ел|ла|ли|ло)|(?:за|на)числили|(?:вы)?дали|выплатили|перевели|перечислили)$/;
  if (isPersonal && tokens.some((token) => comes.test(token.key))) return true;
  // `премия сыну 1000` may be for his marks.
  const isSpouse = tokens.some(({ key }) => /^(?:мужу|жене)$/.test(key));
  return isSpouse && !tokens.some((token) => isVerb(token) || token.key === "перевод");
}

/** `кроме зарплаты`, `после зарплаты 5000`. */
const BESIDES = /^(?:после|перед|накануне|кроме|вместо)$/;

/** `материальная помощь 10000`, `материнский капитал 100000`. */
function isAid(tokens: readonly Token[], index: number): boolean {
  const [before = "", key] = [tokens[index - 1]?.key, tokens[index]?.key];
  return (key === "помощь" && /^материальн/.test(before)) || (key === "капитал" && /^материнск/.test(before));
}

/** `детские 12000`, `командировочные пришли 15000`, while `детские ботинки` and `командировочные расходы` go on. */
function isLoneIncome(tokens: readonly Token[], index: number): boolean {
  if (!LONE_INCOME.has(tokens[index]?.key ?? "") || tokens.some((token) => isSpendingVerb(token.key))) return false;
  const goesWith = /^(?:пособи|выплат)/;
  return besides(tokens, index).every(
    (token) => !isNaming(token) || INCOME_VERBS.has(token.key) || goesWith.test(token.key),
  );
}

/**
 * `входящий перевод 3000`, `перевод зачислен`, `пришёл перевод на карту`, `мне перевод 3000`: somebody else sent it. In
 * `перевод 500 евро на карту, пришло 58600` the money was moved.
 */
export function isIncoming(tokens: readonly Token[]): boolean {
  const incoming = placeOf(tokens, /^входящ(?:ий|ая|ие)$/);
  // `комиссия за входящий перевод 100` was paid.
  if (incoming !== -1) return !isGoverned(tokens, incoming) && tokens.some(({ key }) => SENT_IN.test(key));
  if (hasWord(tokens, MONEY) && placeOf(tokens, /^получены$/) !== -1) return true;
  const place = placeOf(tokens, /^переводы?$/);
  if (place === -1 || isGoverned(tokens, place) || tokens.some(isPersonTo)) return false;
  const came = /^(?:(?:(?:за|на)числен|получен)ы?|пришел|пришли|прилетел|поступили?|упал)$/;
  if (tokens.some(({ key }) => came.test(key)) || /^получил[аи]?$/.test(tokens[place - 1]?.key ?? "")) return true;
  // `мне перевод документов` was paid for, and `перевод мне с вклада` came from an account of one's own.
  const next = tokens[place + 1];
  const isOf = next !== undefined && isNaming(next) && !isVerb(next) && !isPersonDoing(next) && next.key !== "сбп";
  return hasWord(tokens, TO_ME) && !isOf && placeOf(tokens, /^со?$/) === -1;
}
const SENT_IN = /^(?:перевод|платеж)ы?$|^(?:платежи|оплата|сбп|деньги|средства)$/;

/** What people send, whoever they are: `перевод от мамы`, `подарок от коллектива`. */
const SENT =
  /^(?:перевод|деньги|подарок|долг|выплата|доплата|оплата|аванс|предоплата|задаток|наличные|наличка|алименты|помощь)$/;
/** What only people give: `половина от Саши`, while `половина от суммы` was paid. */
const GIVEN = /^(?:аренда|квартплата|залог|половин[ау]|часть|доля|взнос|донат|чаевые)$/;
/** Whatever comes from them, `аренда` or `за свет`, is paid to the writer. */
const TENANTS = /^(?:жильц(?:а|ов)|(?:квартирант|арендатор|(?:квартиро)?съемщик)(?:а|ов)|квартирант(?:ки|ок))$/;

/** `перевод от мамы 5000`, `5000 от Пети`, `5000 от работы`, `за обед от Саши 400`. */
function cameFrom(tokens: readonly Token[]): boolean {
  const from = tokens.findIndex((token) => token.key === "от");
  // `5000 от моей мамы`.
  const [giver, after] = tokens
    .slice(from + 1)
    .filter(({ key }, index) => index > 0 || !/^(?:мо|наш)(?:его|ей|их)$/.test(key));
  // `подарок от нас 3000` was given, and `потратил деньги от мамы` spent them.
  if (from === -1 || giver?.kind !== "word" || /^(?:меня|нас)$/.test(giver.key)) return false;
  if (tokens.some(({ key }) => /^(?:(?:по|ис|рас)трати|купи|(?:за|о)плати)ла?$/.test(key))) return false;
  const words = tokens.slice(0, from).filter((token) => token.kind === "word" && !FILLERS.has(token.key));
  const last = words.at(-1)?.key ?? "";
  // `перевод 3000 от Александр И.`, `перевод сбп от Иван И.` are the words of a bank.
  if (SENT.test(last)) return true;
  if (words.some(({ key }) => key === "перевод") && /^\p{Lu}/u.test(giver.text)) return true;
  // `на карту 5000 от мамы`: an account says nothing about what it was for.
  const said = words.filter((token) => !PREPOSITIONS.has(token.key) && !isAccountWord(token.key));
  // `от работы до дома 500` is a ride.
  if (after?.key === "до") return false;
  if (TENANTS.test(giver.key)) return true;
  const isSent = said.length === 0 || said.some((token) => SENT.test(token.key));
  if (isSent) return PAYERS_FROM.test(giver.key) || isPersonFrom(giver);
  // `за урок от репетитора 1500`, `аренда от хозяина 45000` are paid to them.
  const name = personName(giver);
  if (!isPersonFrom(giver) || WORKERS.test(name?.toLowerCase() ?? "")) return false;
  const isShare = words.some(({ key }, index) => GIVEN.test(key) && /^(?:за)?$/.test(words[index + 1]?.key ?? ""));
  return isShare || (words[0]?.key === "за" && name !== null);
}

/** `выплатил зарплату` is about the person who writes, `выплатили зарплату` about the employer. */
function isPaidByMe(tokens: readonly Token[]): boolean {
  const verb = /^(?:заплати|выплати|оплати|отда|выда|да|внес|внесла|переве|отправи|перечисли)(?:ла?)?$/;
  return tokens.some((token) => verb.test(token.key)) && !comesToMe(tokens);
}

function isPaidToSomebody(tokens: readonly Token[], noun: number): boolean {
  if (tokens.some(isPersonTo)) return true;
  const next = tokens[noun + 1];
  // `зарплата уже пришла`, `зарплату не задержали`.
  if (next?.kind !== "word" || next.key === "не") return false;
  if ([PREPOSITIONS, FILLERS, TO_ME].some((words) => words.has(next.key))) return false;
  // `зарплата няни` is paid to her, while `зарплата мужа` comes into the family.
  if (/^(?:няни|сиделки|уборщицы|домработницы|помощницы|репетитора|водителя|садовника|сотрудников)$/.test(next.key)) {
    return true;
  }
  return /(?:[ую]|[ая]м|[^оеыи]е)$/.test(next.key) && !INCOME_VERBS.has(next.key);
}

/** `аванс за ремонт` is paid, `аванс за ноябрь` and `аванс за проект` are earned. */
function isPrepayment(tokens: readonly Token[], name: string): boolean {
  if (name !== "аванс" || hasWord(tokens, INCOME_VERBS)) return false;
  const place = findPhrase(tokens, ["за"]);
  const forWhat = tokens[place + 1]?.key ?? "";
  const earnedOver = monthOf(forWhat) !== null || /^(?:месяц|недел|работ|проект|смен|прошл|эт|перв|втор)/.test(forWhat);
  return place !== -1 && !earnedOver;
}

/** `приз на конкурс 1000`, `приз для детей` are bought, while `приз за конкурс` and `приз на карту` were won. */
function isPrize(tokens: readonly Token[]): boolean {
  const place = placeOf(tokens, /^приз$/);
  const [lead, what] = [tokens[place + 1]?.key ?? "", tokens[place + 2]?.key ?? ""];
  return place !== -1 && (lead === "для" || (lead === "на" && !isAccountWord(what) && !isBankName(what)));
}

const WORKED = /^(?:провел[аи]?|выполнил[аи]?|отработал[аи]?)$/;
/** `таксовал 4500`: this work is done for money. */
const EARNED = /^(?:(?:по|на)?(?:таксовал|халтурил|шабашил|калымил)|подрабатывал)[аи]?$/;
const WORK = /^(?:заказ|урок|заняти|тренировк|консультаци|экскурси|смен[уы]?$|проект|сеанс|лекци|вебинар|съемк)/;

/** `у меня купили велосипед`, and `провел урок`, `выполнил заказ`: work is written down when it was paid for. */
function sold(tokens: readonly Token[]): Kind | null {
  const bought = placeOf(tokens, /^купил[аи]?$/);
  const from = Math.max(findPhrase(tokens, ["у", "меня"]), findPhrase(tokens, ["у", "нас"]));
  if (bought !== -1 && from !== -1) return kind("income", tokens, [from, from + 1, bought], { led: true });
  if (placeOf(tokens, EARNED) !== -1) return kind("income", tokens, []);
  return placeOf(tokens, WORKED) !== -1 && placeOf(tokens, WORK) !== -1 ? kind("income", tokens, []) : null;
}

/** `Петя заплатил свою часть 1500`, `Маша внесла свою долю`: it comes back to the one who had paid for them. */
function sharePaid(tokens: readonly Token[]): Kind | null {
  const share = tokens.findIndex(({ key }, index) => PART.test(key) && tokens[index - 1]?.key === "свою");
  const verb = placeOf(
    tokens,
    /^(?:(?:(?:за|о|до|у|вы)плати|отда|переда|скину|переве|положи|верну)л|(?:вн|прин)ес)(?:л?[аи])?$/,
  );
  if (share === -1 || verb === -1 || hasWord(tokens, HOUSEHOLD) || tokens.some(isPersonTo)) return null;
  return isDoneBySomebody(tokens, verb) ? kind("income", tokens, [verb, share - 1, share], { led: true }) : null;
}

/**
 * What comes and is paid for, not received as money: `пришла пицца`, `получил паспорт`, `нашли няню`. Only the words
 * tied to the verb count, so `получил за доставку` and `пришло на счёт` are still money.
 */
const COMES = /^(?:пришл|пришел|получил|поступил|прилетел|упа|наш|начисл|выдали|дал|подари|присла|прин|зан)/;
/** Charged, not credited: `начислили за свет`, while `начислили за октябрь` is pay. */
const UTILITY = /^(?:свет|вод[уы]|газ|отоплени|электр|тепло|коммунал|квартир|квартплат|капремонт|мусор)/;
const PAYMENT = /^(?:оплат|платеж|перевод|выплат|проценты|деньги|подар|чаевые)/;

/** `за свет пришло 5400`, while `перевод за свет` and the rent in `за квартиру пришло 45000` may be sent by others. */
function isBillFor(tokens: readonly Token[]): boolean {
  if (tokens.some(({ key }) => PAYMENT.test(key) && !ARRIVING_BILLS.has(key))) return false;
  const place = findPhrase(tokens, ["за"]);
  const thing = tokens[place + 1]?.key ?? "";
  return place !== -1 && (thing === "интернет" || (UTILITY.test(thing) && !/^квартир/.test(thing)));
}

/** `счёт за газ пришёл`, `посылка с алиэкспресс пришла`, while in `заказ сдал, пришло 5000` the order was paid for. */
function isBillComing(tokens: readonly Token[], verb: number): boolean {
  const before = tokens.slice(0, verb);
  const words = before.slice(before.map((token) => token.kind).lastIndexOf("mark") + 1);
  const isOf = ({ key }: Token) => looksLikeAdjective(key) || /^(?:мо[йяи]|наша?|наши)$/.test(key);
  const place = words.findIndex((token) => isNaming(token) && !isOf(token));
  const [head, deed] = [words[place]?.key ?? "", tokens[verb]?.key ?? ""];
  if (!ARRIVING_BILLS.has(head) || isGoverned(words, place)) return false;
  if (/ли$/.test(deed)) return /(?:[ыи]|счета|права)$/.test(head);
  return deed.endsWith("ла") ? /[ая]$/.test(head) : deed.endsWith("л") && /[^аяыиую]$/.test(head);
}

function bringsThing(tokens: readonly Token[], verb: number): boolean {
  const key = tokens[verb]?.key ?? "";
  const said = besides(tokens, verb);
  if (key.startsWith("начисл") && tokens.some((token) => UTILITY.test(token.key))) return true;
  if (/^(?:приш|поступ|прилет)/.test(key) && (isBillFor(tokens) || isBillComing(tokens, verb))) return true;
  if (!COMES.test(key) || said.some((token) => PAYMENT.test(token.key))) return false;
  // Rent comes in, unless it was charged.
  if (said.some((token) => /^аренд/.test(token.key))) return key.startsWith("начисл");
  // `нашла скидку на сапоги`.
  if (said.some(({ key }) => ARRIVING_BILLS.has(key) || isKnownThing(key) || /^скидк/.test(key))) return true;
  // `пришёл мастер` and `нашли мастера`, while a client who came has paid.
  const person = /^приш/.test(key) ? isPersonDoing : /^наш/.test(key) ? isPersonObject : null;
  return person !== null && said.some((token) => person(token) && !PAYERS.test(token.key));
}

/** `пришли в кафе`, `пришел к врачу`, `пришла домой`: a person came, while `пришло на карту` is money. */
function arrivesAt(tokens: readonly Token[], verb: number): boolean {
  const [{ key = "" } = {}, { key: to = "" } = {}, where, ...others] = tokens.slice(verb);
  if (!/^приш(?:ел|ла|ли)$/.test(key)) return false;
  if (to === "домой") return true;
  if (where === undefined) return false;
  // `пришёл из магазина 3400`, `пришла с работы на такси 700`, while `пришли с работы 5000` may be pay.
  if (/^(?:со?|из|от)$/.test(to)) {
    const isPlace = placeName(where.key, "в") !== null || isUsedUp(where.key);
    return isPlace || others.some((token) => isUsedUp(token.key));
  }
  if (!/^(?:во?|на|ко?)$/.test(to)) return false;
  if (/^к/.test(to) || placeName(where.key, to) !== null) return true;
  return !isAccountWord(where.key) && (isKnownThing(where.key) || /^(?:гости|дом$|офис|работ|школ)/.test(where.key));
}

/** Slang for earning, when the sum itself is the object: `поднял 5000 на ставках`, not `поднял аренду`. */
const WON = /^(?:подня|сруби|намути)л[аи]?$/;

/** Income told by a verb: `получил`, `пришло`, `продал велосипед`, `мне перевели`, `Петя скинул`. */
function received(tokens: readonly Token[]): Kind | null {
  const verb = tokens.findIndex(
    ({ key }, index) => INCOME_VERBS.has(key) || (WON.test(key) && tokens[index + 1]?.kind === "number"),
  );
  if (verb !== -1 && (bringsThing(tokens, verb) || arrivesAt(tokens, verb))) {
    return kind("expense", tokens, [verb], { led: true });
  }
  // `премировали сотрудника`.
  if (tokens[verb]?.key === "премировали" && tokens.some(isPersonObject)) return null;
  // `продал Пете велосипед`.
  if (verb !== -1 && (!tokens.some(isPersonTo) || /^прода/.test(tokens[verb]?.key ?? ""))) {
    // `подарили` leaves the word `подарок` behind when it begins the entry, so it stays for the note.
    const begins = tokens.slice(0, verb).every((token) => FILLERS.has(token.key));
    const taken = begins && noteOfVerb(tokens[verb]?.key ?? "") !== null ? [] : [verb];
    return kind("income", tokens, [...taken, ...placesOf(tokens, TO_ME, MONEY)], { led: true });
  }
  const gave = tokens.findIndex((token) => GIVING_VERBS.has(token.key));
  // `Вы перевели 5000 р.` is what a bank tells the person who sent it.
  if (tokens[gave - 1]?.key === "вы") return null;
  if (gave === -1 || (!hasWord(tokens, TO_ME) && tokens.some(isPersonTo))) return null;
  // `муж принёс пиццу`, `мне прислали посылку`.
  if (bringsThing(tokens, gave)) return null;
  const key = tokens[gave]?.key ?? "";
  // `перевели 5000` with nobody and nothing named came from outside.
  const impersonal = /^(?:перевели|скинули|прислали|кинули|закинули|подкинули|перекинули|перебросили|выплатили)$/.test(
    key,
  );
  const nothingElse = tokens.length <= 3;
  if (!hasWord(tokens, TO_ME) && !(impersonal && nothingElse) && !isPaidByOther(tokens, gave)) return null;
  return kind("income", tokens, [gave, ...placesOf(tokens, TO_ME, MONEY), ...partIn(tokens)], { led: true });
}

/** `Петя скинул` brings money in, while `муж оплатил` and `жена отдала за маникюр` spend it. */
function isPaidByOther(tokens: readonly Token[], verb: number): boolean {
  const key = tokens[verb]?.key ?? "";
  // `проиграли суд, заплатили 30000`.
  if (placeOf(tokens, /^проиграл[аи]?$/) !== -1) return false;
  // `папа положил на карту`, while `муж положил на телефон` spent it.
  if (/^(?:полож|пополн)/.test(key)) return hasDoer(tokens) && tokens.some((token) => isAccountWord(token.key));
  // `скинулись Петя 450`, while `скинулись на подарок 1000` is one's own share.
  if (key === "скинулись" && isPersonDoing(tokens[verb + 1])) return true;
  if (/^(?:заплат|оплат|выплат|доплат|скинулись|сбросились)/.test(key)) {
    // `страховка выплатила`, while `страховка подорожала, оплатил` paid for it.
    const isInsured = tokens[verb - 1]?.key === "страховка" && key.endsWith("ла");
    return isInsured || tokens.some((token) => PAYERS.test(token.key));
  }
  if (key.startsWith("отда") && hasWord(tokens, HOUSEHOLD) && findPhrase(tokens, ["за"]) !== -1) return false;
  // `муж оставил чаевые`, `сосед помог с мебелью`, `Петя подкинул до дома 300` are paid for.
  if (key.startsWith("остав") && placeOf(tokens, /^чаев/) !== -1) return false;
  if (key.startsWith("помог")) return hasDoer(tokens) && findPhrase(tokens, ["с"]) === -1;
  if (/^под(?:кин|брос)/.test(key) && tokens[verb + 1]?.key === "до") return false;
  // `брат просил 5000, перевёл`.
  if (placeOf(tokens, /^(?:по)?просил[аи]?$/) !== -1) return false;
  // An object may stand before these: `посылку отправил`, `велосипед отдал`.
  if (/^(?:отправ|отда|высл|посл|подар|прин|зан|остав|переда|вручи)/.test(key)) return isDoneBySomebody(tokens, verb);
  return isDoneByOther(tokens, verb);
}

const RULES = [returned, handedIn, lent, borrowed, paidOut, earned, sold, sharePaid, received];
