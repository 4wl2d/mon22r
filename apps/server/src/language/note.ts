import { monthOf } from "./dates.js";
import {
  feminineNominative,
  isPersonFrom,
  isPersonObject,
  isPersonTo,
  knownNominative,
  personName,
  placeName,
} from "./forms.js";
import { isExactThing, isKnownThing, thingOf } from "./goods.js";
import { isLatin, joinTokens, type Token } from "./tokens.js";
import {
  CONJUNCTIONS,
  ENTRY_NOUNS,
  FILLERS,
  isSpendingVerb,
  MONEY,
  noteOfVerb,
  PREPOSITIONS,
  SPENDING_NOUNS,
  TO_ME,
} from "./words.js";

/** Words that leave when they stand right before the amount: `кофе за`, `обошёлся в`, `примерно`. */
const BEFORE_AMOUNT = new Set([
  "за",
  "в",
  "на",
  "по",
  "с",
  "около",
  "примерно",
  "где-то",
  "почти",
  "ровно",
  "всего",
  "было",
  "была",
  "был",
]);

export type Remains = {
  /** What stood before the amount, and after it. */
  readonly before: readonly Token[];
  readonly after: readonly Token[];
};

/**
 * What an entry was for: the words around the amount without verbs, fillers and the preposition that tied them to it.
 * `led` says that a verb of the message stands before these words even though it is not among them, and `addressed`
 * that the caller puts `перевод` or `долг` in front, so a person keeps the dative.
 */
export function noteOf(
  remains: Remains,
  options: { readonly led?: boolean; readonly addressed?: boolean } = {},
): string {
  const before = trimEnd(remains.before);
  const after = trimStart(remains.after);
  const words = withoutAside([...before.kept, ...after.kept].filter((token) => token.kind !== "tag"));
  const verbal = before.verb || after.verb || options.led === true;
  const start = stripLead(words, before.kept.length);
  const { word, kept } = mealIn(start.word, words.slice(start.index));
  // `пообедал в кафе` is `обед в кафе`: the words after such a verb stay as they are.
  const governed = word !== null || (options.addressed === true && isPersonTo(kept[0]));
  return finish(word, governed ? kept : nominative(kept, verbal || start.verb), kept);
}

/** `с мужем поужинали` is `ужин с мужем`, as `поужинали с мужем` is. */
function mealIn(lead: string | null, words: readonly Token[]) {
  const place = lead === null ? words.findIndex((token) => MEAL.test(noteOfVerb(token.key) ?? "")) : -1;
  const before = words.slice(0, Math.max(place, 0));
  const isLed = PREPOSITIONS.has(before[0]?.key ?? "") && before.every((token) => token.kind === "word");
  if (!isLed) return { word: lead, kept: words };
  if (before.at(-1)?.key === "и") before.pop();
  return { word: noteOfVerb(words[place]?.key ?? ""), kept: [...before, ...words.slice(place + 1)] };
}

const MEAL = /^(?:обед|ужин|завтрак|еда)$/;

/** `кофе 350, запиши пожалуйста`, `рынок 1500, оплатила`: what is added after a comma is not about the purchase. */
function withoutAside(words: readonly Token[]): readonly Token[] {
  const last = words.map((token) => token.kind).lastIndexOf("mark");
  const added = words.slice(last + 1);
  const isAside = added.length > 0 && added.every(({ key }) => ASIDE.test(key) || isSpendingVerb(key));
  return last > 0 && isAside ? words.slice(0, last) : words;
}

const ASIDE = /^(?:запиши(?:те)?|запомни|добавь(?:те)?|внеси|пожалуйста|плиз|спасибо|спс)$/;

/** Drops verbs, fillers and prepositions next to the amount: `на продукты ушло`, `интернет стоит около`. */
function trimEnd(tokens: readonly Token[]): { readonly kept: readonly Token[]; readonly verb: boolean } {
  let end = tokens.length;
  let verb = false;
  for (; end > 0; end -= 1) {
    const token = tokens[end - 1];
    if (token === undefined) break;
    const spending = isSpendingVerb(token.key);
    verb ||= spending;
    // `зашла в магазин и потратила`, `подарок коллеге, я 1000`.
    const isJoint = token.key === "и" ? verb : token.key === "я" && tokens[end - 2]?.kind === "mark";
    const isSpare = isJoint || token.kind === "mark" || BEFORE_AMOUNT.has(token.key) || TO_ME.has(token.key);
    if (!spending && !isSpare) break;
    if (/^[)»">%]$/.test(token.key)) break;
  }
  return { kept: tokens.slice(0, end), verb };
}

/** `ушло на продукты` after the amount. */
function trimStart(tokens: readonly Token[]): { readonly kept: readonly Token[]; readonly verb: boolean } {
  let start = 0;
  let verb = false;
  for (; start < tokens.length; start += 1) {
    const token = tokens[start];
    if (token === undefined) break;
    // `ужин 4500 и 10% чаевые` goes on, while `20000 и заплатил за квартиру` starts anew.
    if (/^[аи]$/.test(token.key) && !isSpendingVerb(tokens[start + 1]?.key ?? "")) break;
    if (!isSpendingVerb(token.key) && !MONEY.has(token.key) && !FILLERS.has(token.key)) break;
    verb ||= isSpendingVerb(token.key);
  }
  return { kept: tokens.slice(start), verb };
}

/** Where the note starts after `я купил`, `расход:`, and the word a verb such as `пообедал` leaves behind. */
function stripLead(
  words: readonly Token[],
  gap: number,
): { readonly index: number; readonly verb: boolean; readonly word: string | null } {
  let verb = false;
  let index = 0;
  for (; index < words.length; index += 1) {
    const token = words[index];
    if (token === undefined) break;
    const word = noteOfVerb(token.key);
    const next = words[index + 1];
    if (isPreface(token, next, index)) continue;
    if (word === "заправка") return { index: index + (FUELLED.test(next?.key ?? "") ? 2 : 1), verb: true, word };
    // `подарил жене цветы` is `цветы жене`, and `подарил жене` is `подарок жене`.
    const named = word === "подарок" && words.slice(index + 1).some(isObject);
    if (word !== null && !named) return { index: index + 1, verb: true, word };
    const alone = next === undefined || index + 1 === gap || next.kind === "mark" || /^(?:за|на)$/.test(next.key);
    if (isSpendingVerb(token.key) || named) verb = true;
    else if (isEntryNoun(token, next) ? !alone && !SPENDING_NOUNS.has(token.key) : !isDroppedLead(token, verb)) break;
  }
  return { index, verb, word: null };
}

/** `добрый день`, `запиши, что`, `новая трата`: words before an entry that belong to the talk, not to the note. */
function isPreface(token: Token, next: Token | undefined, index: number): boolean {
  if (/^добр(?:ый|ое|ой)$/.test(token.key)) return /^(?:день|вечер|утро|ночи)$/.test(next?.key ?? "");
  if (/^нов(?:ый|ая|ое)$/.test(token.key))
    return ENTRY_NOUNS.has(next?.key ?? "") || SPENDING_NOUNS.has(next?.key ?? "");
  // `это кофе`, `там ещё пиво`, `блин, на косметику`.
  if (index === 0 && /^(?:это|там|блин)$/.test(token.key)) {
    if (token.key === "это") return next?.kind === "word" && !/^(?:не|был[аои]?)$/.test(next.key);
    return next?.key === (token.key === "там" ? "еще" : "на");
  }
  return index > 0 && (token.key === "что" || /^(?:день|вечер|утро|ночи)$/.test(token.key));
}

const FUELLED = /^(?:машину|бак|авто|тачку|мотоцикл)$/;

function isObject(token: Token, index: number, words: readonly Token[]): boolean {
  if (token.kind !== "word" || isPersonTo(token) || MONEY.has(token.key)) return false;
  return !words.slice(0, index + 1).some((word) => PREPOSITIONS.has(word.key));
}

/** `расход кофе`, `покупка: кофе`, while `расходы по дому` stay whole. */
function isEntryNoun(token: Token, next: Token | undefined): boolean {
  if (SPENDING_NOUNS.has(token.key))
    return next?.key === "на" || next?.key === "за" || !PREPOSITIONS.has(next?.key ?? "");
  return ENTRY_NOUNS.has(token.key);
}

function isDroppedLead(token: Token, afterVerb: boolean): boolean {
  if (token.kind === "mark") return /^[-+,.:;=*•→!?)]$/.test(token.key);
  if (afterVerb && (MONEY.has(token.key) || token.key === "себе")) return true;
  return FILLERS.has(token.key) || TO_ME.has(token.key);
}

/** Nouns that never change, so their case cannot be told from the ending. */
const UNCHANGING = /^(?:кафе|кофе|кино|метро|такси|ателье|пюре|филе|суфле|желе)$/;

/**
 * The leading phrase in the nominative where that is certain. `за`, `на` and `в` go when they only tied the words to
 * the verb or the amount; a place or time keeps its preposition: `в гостях`, `на работе`.
 */
function nominative(tokens: readonly Token[], afterVerb: boolean): readonly Token[] {
  const [first, second] = tokens;
  if (first === undefined) return tokens;
  if (isPersonTo(first)) return aboutPerson(first, tokens, afterVerb);
  if (!/^(?:за|на|во?)$/.test(first.key)) return afterVerb ? accusative(tokens, false) : tokens;
  if (second === undefined) return [];
  const rest = tokens.slice(1);
  const place = placeName(second.key, first.key);
  if (place !== null) return atPlace([first, second], place, tokens.slice(2));
  if (first.key === "за" && isPersonObject(second)) return tokens;
  // `за октябрь аренда` is `аренда за октябрь`.
  if (first.key === "за" && monthOf(second.key) !== null) return [...tokens.slice(2), first, second];
  // `в кредит холодильник` is `холодильник в кредит`.
  if (/^(?:кредит|рассрочку|долг)$/.test(second.key) && tokens[2]?.kind === "word" && first.key === "в") {
    return [...accusative(tokens.slice(2), true), first, second];
  }
  if (first.key === "за") return isInstrumental(second.key) ? instrumental(rest) : accusative(rest, true);
  const settled = isLatin(second) || UNCHANGING.test(second.key) || second.kind !== "word";
  return settled || !isLocative(second.key, first.key) ? accusative(rest, true) : tokens;
}

/** `маме` alone is `мама`, and `купил маме подарок` is `подарок маме`. */
function aboutPerson(person: Token, tokens: readonly Token[], afterVerb: boolean): readonly Token[] {
  const [, second] = tokens;
  if (second === undefined) return [{ ...person, text: personName(person) ?? person.text }];
  if (!afterVerb || second.kind !== "word" || PREPOSITIONS.has(second.key)) return tokens;
  return [...accusative(tokens.slice(1), false), person];
}

/** `в магазине` is `магазин`, `в магазине продукты` is `продукты в магазине`, `в баре Мост` is `бар Мост`. */
function atPlace(said: readonly [Token, Token], name: string, rest: readonly Token[]): readonly Token[] {
  const [next] = rest;
  const bought = next?.kind === "word" && !PREPOSITIONS.has(next.key) && !CONJUNCTIONS.has(next.key);
  if (!bought || /^\p{Lu}/u.test(next.text) || isLatin(next)) return [{ ...said[1], text: name }, ...rest];
  return [...accusative(rest, true), ...said];
}

/** `на работе`, `в гостях`, while `на лечение` and `в театр` are accusatives. */
function isLocative(key: string, preposition: string): boolean {
  if (/(?:[аяыи]х|[оеы]м)$/.test(key)) return key.length > 4;
  if (preposition !== "на") return /[аеиоыя]$/.test(key) || /(?:ой|ей)$/.test(key);
  if (/[а-я]{3}ой$/.test(key)) return true;
  return /е$/.test(key) && !/[иьоеы]е$/.test(key);
}

/** `за хлебом`, `за продуктами`. `за альбом` and `за дом` only look like it, so the word must be a known one. */
function isInstrumental(key: string): boolean {
  return /(?:[ое][мй]|[ая]ми)$/.test(key) && key.length > 3 && !isExactThing(key) && isKnownThing(key);
}

function instrumental(tokens: readonly Token[]): readonly Token[] {
  const [first, ...rest] = tokens;
  const word = first === undefined ? null : (thingOf(first.key)?.word ?? null);
  return first === undefined || word === null ? tokens : [{ ...first, text: word }, ...rest];
}

/** Turns `зимнюю куртку и шапку` into the nominative, up to the first preposition inside the note. */
function accusative(tokens: readonly Token[], afterPreposition: boolean): readonly Token[] {
  const boundary = tokens.findIndex((token) => PREPOSITIONS.has(token.key));
  const phrase = boundary === -1 ? tokens : tokens.slice(0, boundary);
  const single = phrase.filter((token) => token.kind === "word").length === 1;
  const changed = phrase.map((token, index) => {
    // `мастер починил стиралку`: a verb the grammar does not know governs the word.
    if (token.kind !== "word" || isPersonTo(token) || isUnknownVerb(phrase[index - 1])) return token;
    const known = knownNominative(token.key);
    // A partitive (`купил хлеба`) is safe alone; in `литр молока` the case belongs to the measure.
    if (known !== null && (single || /[ую]$/.test(token.key))) return { ...token, text: known };
    // `оплатил репетитора`: people have one form for the genitive and the accusative.
    if (single && isPersonFrom(token)) return { ...token, text: personName(token) ?? token.text };
    const nominativeText = feminineNominative(token.text);
    if (nominativeText === null) return token;
    const next = phrase[index + 1];
    const ends = next === undefined || next.kind === "mark" || CONJUNCTIONS.has(next.key);
    const agrees = /[ую]ю$/.test(token.key) || /[ую]ю$/.test(phrase[index - 1]?.key ?? "");
    // `купил коту корм`: after a verb a masculine dative looks the same, so other signs are needed.
    const certain = afterPreposition || ends || agrees || isKnownThing(token.key);
    return certain ? { ...token, text: nominativeText } : token;
  });
  return [...changed, ...tokens.slice(phrase.length)];
}

function isUnknownVerb(token: Token | undefined): boolean {
  return token?.kind === "word" && /[а-я]{2}[аиыеу]л(?:а|и)?$/.test(token.key) && !isKnownThing(token.key);
}

function finish(lead: string | null, tokens: readonly Token[], original: readonly Token[]): string {
  const words = tokens.filter((token) => token.kind !== "emoji");
  const text = tidy(joinTokens(words.some((token) => token.kind !== "mark") ? words : original));
  return [lead, text].filter((part) => part !== null && part !== "").join(" ");
}

/** Removes the punctuation the amount, the date and the account left behind. */
export function tidy(text: string): string {
  const note = text
    .replace(/\(\s?\)|\[\s?\]|"\s?"|«\s?»|“\s?”/g, " ")
    .replace(/ ([,.;:!?])/g, "$1")
    .replace(/([,;:])[,.;:]+/g, "$1")
    .replace(/ {2,}/g, " ");
  // `кофе 350)))` ends in a smile, not in a bracket.
  const loose = `${TRAILING}${note.includes("(") ? "" : ")"}${note.includes("[") ? "" : "]"}`;
  let start = 0;
  let end = note.length;
  while (start < end && LEADING.includes(note.charAt(start))) start += 1;
  while (end > start && loose.includes(note.charAt(end - 1))) end -= 1;
  return note.slice(start, end);
}

const LEADING = " -–—+=→,.;:!?*•)]";
const TRAILING = " -–—+=→,.;:!?*([";
