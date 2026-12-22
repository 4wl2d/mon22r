import type { KnownCategory } from "./intents.js";
import { monthOf } from "./language/dates.js";
import {
  firstName,
  isAccountWord,
  isPersonDoing,
  isPersonObject,
  isPersonTo,
  knownNominative,
  looksLikeAdjective,
} from "./language/forms.js";
import {
  FOOD,
  FOOD_GROUPS,
  type Group,
  isGeneral,
  isKnownThing,
  isSpecialist,
  keepsMeaning,
  rootOf,
  thingOf,
  thingsIn,
} from "./language/goods.js";
import { cleanText, type Token, tokenize } from "./language/tokens.js";
import { CONJUNCTIONS, INCOME_NOUNS, PREPOSITIONS, wordSet } from "./language/words.js";

type Categorized = { readonly noteKey: string; readonly categoryId: string };
type Input = { readonly categories: readonly KnownCategory[]; readonly notes: readonly Categorized[] };

type Word = {
  /** For a first name it is `@макс`, so that `Максу` is not the shop `макси`. */
  readonly key: string;
  readonly person: boolean;
  /** Said after a number, like `литров` in `заправка на 40 литров`, or a size: `колёса r17`. */
  readonly counted: boolean;
  /** A capital inside the note: `Ленина` in `магнит на Ленина`. */
  readonly proper: boolean;
};
type Words = readonly Word[];
/** One of the things a note lists. */
type Part = {
  readonly words: Words;
  /** The words without where it was: `магазин` of `магазин у дома`. */
  readonly bought: Words;
  /** General words of these that mean something else here: `масло` in `моторное масло`. */
  readonly changed: ReadonlySet<Word>;
};
type Named = { readonly id: string; readonly roots: readonly string[] };
type Earlier = {
  readonly categoryId: string;
  /** Roots of all its words, joined. */
  readonly said: string;
  readonly bought: () => Words;
  /** The category it would have by its words alone. */
  readonly meaning: () => string | null;
};

/**
 * Category for a note nobody has filed before: from an earlier note, then from the category's name in the note, then
 * from the dictionary of common purchases. Null when nothing fits, or when two categories fit equally well: an empty
 * category is easier to notice than a wrong one. `notes` come with the latest first.
 */
export function guessCategory(note: string, input: Input): string | null {
  const items = itemsOf(note);
  if (items.every((words) => words.length === 0) || input.categories.length === 0) return null;
  const categories = input.categories.map(({ id, name }) => ({ id, roots: rootsOf(wordsOf(name)) }));
  const existing = new Set(input.categories.map((category) => category.id));
  const earlier = input.notes
    .filter((item) => existing.has(item.categoryId))
    .map((item) => earlierNote(item, categories));
  const same = sameNote(items, earlier);
  if (same !== null) return same;
  // `хлеб и такси` fits neither category as a whole; `хлеб и молоко` does.
  return onlyOne(
    items.map((words) => {
      const part = partOf(words);
      const meaning = read(part, categories);
      return sameNote([words], earlier) ?? similarNote(part.bought, meaning, earlier) ?? meaning;
    }),
  );
}

function earlierNote({ noteKey, categoryId }: Categorized, categories: readonly Named[]): Earlier {
  const items = itemsOf(noteKey);
  // Few notes have a word in common with the new one, and only those are looked at closer.
  const parts = once(() => items.map(partOf));
  return {
    categoryId,
    said: saidIn(items),
    bought: once(() => parts().flatMap((part) => part.bought)),
    meaning: once(() => onlyOne(parts().map((part) => read(part, categories)))),
  };
}

function once<T>(make: () => T): () => T {
  let made: { readonly value: T } | undefined;
  return () => {
    made ??= { value: make() };
    return made.value;
  };
}

function onlyOne(guesses: readonly (string | null)[]): string | null {
  const [only = null, ...others] = new Set(guesses.filter((guess) => guess !== null));
  return others.length === 0 ? only : null;
}

/** The words of a note, cut where it lists several things. */
function itemsOf(note: string): readonly Words[] {
  const items: Word[][] = [[]];
  const tokens = tokenize(cleanText(note));
  for (const [index, token] of tokens.entries()) {
    const [before = "", after = ""] = [tokens[index - 1]?.key, tokens[index + 1]?.key];
    // `яндекс плюс` and `вкусно и точка` are names.
    if (thingOf(before, token.key) !== null || thingOf(before, token.key, after) !== null) {
      items.at(-1)?.push(wordOf(token, tokens));
    } else if (CONJUNCTIONS.has(token.key) || /^[,+/;]$/.test(token.key)) items.push([]);
    else if (token.kind === "word") items.at(-1)?.push(wordOf(token, tokens));
  }
  return items;
}

function partOf(words: Words): Part {
  const bought = withoutPlaces(words);
  return { words, bought, changed: new Set(bought.filter((_, index) => isChanged(bought, index))) };
}

function wordsOf(text: string): Words {
  const tokens = tokenize(cleanText(text));
  return tokens.filter((token) => token.kind === "word").map((token) => wordOf(token, tokens));
}

const INTO = /^(?:во?|на)$/;

function wordOf(token: Token, tokens: readonly Token[]): Word {
  const name = nameIn(token);
  const before = tokens[token.index - 1];
  // `в Москву` only looks like `Пете`.
  const listed = !INTO.test(before?.key ?? "") && [isPersonDoing, isPersonTo, isPersonObject].some((is) => is(token));
  return {
    key: name === null ? token.key : `@${name}`,
    person: name !== null || (listed && !isKnownThing(token.key)),
    // `5w30` is a kind of oil, not a count.
    counted: (before?.kind === "number" && !/^w\d*$/.test(token.key)) || /^r\d\d$/.test(token.key),
    proper: token.index > 0 && /^\p{Lu}/u.test(token.text),
  };
}

/** `Света` is a person, while `оплата света` is about light and `2 кг лука` about onions. */
function nameIn(token: Token): string | null {
  const name = firstName(token.key);
  const thing = name === token.key ? isKnownThing(token.key) : knownNominative(token.key) !== null;
  return thing && token.index > 0 && !/^\p{Lu}/u.test(token.text) ? null : name;
}

const NEAR = wordSet("у к ко до около возле напротив перед после мимо вокруг рядом недалеко неподалеку");

/** What was bought, without where: `магазин у дома`, `шаурма возле метро`, `торт домой`, `доставка на дом`. */
function withoutPlaces(words: Words): Words {
  let end = 0;
  return words.filter((_, index) => {
    if (index >= end) end = endOfPlace(words, index);
    return index >= end;
  });
}

/** Where a place that begins at `start` ends. It is `start` itself when none begins there. */
function endOfPlace(words: Words, start: number): number {
  const [key, next] = [keyAt(words, start), keyAt(words, start + 1)];
  // `ужин дома` is known as a whole, and `для дома` is not about where.
  const own = isTie(words[start - 1]) || thingOf(keyAt(words, start - 1), key) !== null;
  if (key === "домой" || (key === "дома" && !own)) return start + 1;
  if (key === "от" && next === "дома") return start + 2;
  if (key === "на" && next === "дом" && /^(?:достав|заказ|вызов|массаж)/.test(keyAt(words, start - 1)))
    return start + 2;
  if (!NEAR.has(key)) return start;
  let noun = start + 1;
  while (isTie(words[noun])) noun += 1;
  noun = nounFrom(words, noun);
  // `был у врача` is about the one who was paid.
  const paid = /^(?:у|ко?)$/.test(key) && (words[noun]?.person === true || isSpecialist(keyAt(words, noun)));
  return paid ? start : Math.min(noun + 1, words.length);
}

function keyAt(words: Words, index: number): string {
  return words[index]?.key ?? "";
}

function isTie(word: Word | undefined): boolean {
  return PREPOSITIONS.has(word?.key ?? "");
}

/** Where the noun of a phrase stands: `дома` in `нашего дома`, `метро` in `станции метро`, `квартиры` in `1к квартиры`. */
function nounFrom(words: Words, start: number): number {
  let index = start;
  while (words[index]?.counted === true || isDescribing(words, index)) index += 1;
  return index;
}

/** A noun like `столовой` is no description, and neither is the last word of a phrase. */
function isDescribing(words: Words, index: number): boolean {
  const key = keyAt(words, index);
  const describes = looksLikeAdjective(key) || /[а-я]{2}[иы]м$|[а-я]ей$|^станци/.test(key);
  return describes && !isKnownThing(key) && words[index + 1] !== undefined && !isTie(words[index + 1]);
}

/** Whether the words beside a general one change it: `ремонт часов`, `моторное масло`, `магнит на холодильник`. */
function isChanged(words: Words, at: number): boolean {
  const [general, next] = [keyAt(words, at), keyAt(words, at + 1)];
  if (!isGeneral(general)) return false;
  if (looksLikeAdjective(keyAt(words, at - 1)) && addsMeaning(words, at - 1, general)) return true;
  if (keepsMeaning(general, next)) return false;
  const tied = PREPOSITIONS.has(next);
  const noun = nounFrom(words, at + (tied ? 2 : 1));
  if (!addsMeaning(words, noun, general)) return false;
  // `масло хлеб` are two things, to be compared as such, and `лента доставка` is one.
  if (!tied) return groupAt(words, noun) === null && !isGeneral(keyAt(words, noun));
  const joined = (INTO.test(next) || next === "для") && words[noun]?.proper !== true;
  return joined && groupAt(words, noun) !== groupAt(words, at);
}

function groupAt(words: Words, index: number): Group | null {
  const group = thingOf(keyAt(words, index))?.group;
  return group === undefined || group.names.length === 0 ? null : group;
}

const OCCASION =
  /^(?:недел|(?:еже|по)?мес(?:яц|ячн|$)|год|лет[оау]?$|зим|осен|весн|выходн|праздник|день|дн[яей]|вечер|утро|завтра|обед|ужин)/;
const PAID = /^(?:о|за|у)пла[тч]/;

/** Whether a word beside a general one says what it is. For whom, how many, where and when do not. */
function addsMeaning(words: Words, index: number, general: string): boolean {
  const word = words[index];
  if (word === undefined || word.person || word.counted || isTie(word)) return false;
  if (keepsMeaning(general, word.key) || monthOf(word.key) !== null || OCCASION.test(word.key)) return false;
  if (isAccountWord(word.key) || PAID.test(word.key)) return false;
  // `ремонт в прихожей` says where, `масло в двигатель` says for what.
  const where = INTO.test(keyAt(words, index - 1)) && /(?:[еой]|[ое]м|[ая]х)$/.test(word.key);
  return !where || isKnownThing(word.key);
}

/**
 * The category one thing belongs to by its words alone. In `такси до дома` the thing stands before the preposition,
 * while `кофе в зёрнах` is one thing and `кофе для работы` says what it was for.
 */
function read(part: Part, categories: readonly Named[]): string | null {
  const { bought } = part;
  const tie = bought.findIndex(isTie);
  const phrase = thingsIn(bought.map((word) => word.key)).some((thing) => thing.word.includes(" "));
  const whole = categoryOf(part, categories);
  if (tie === -1 || phrase) return whole.id;
  const before = bought.slice(0, tie);
  const own = categoryOf({ ...part, words: before, bought: before }, categories);
  if (keyAt(bought, tie) !== "для") return own.said ? own.id : whole.id;
  if (own.said) return whole.id;
  // `горшок для цветов` is no gift, while `коврик для йоги` is for sport.
  const served = bought.filter((word) => groupAt([word], 0)?.goods !== true);
  return categoryOf({ ...part, words: served, bought: served }, categories).id;
}

/** `said` is whether the words name something at all, even when no category or more than one fits it. */
type Guess = { readonly said: boolean; readonly id: string | null };

function categoryOf({ words, bought, changed }: Part, categories: readonly Named[]): Guess {
  const named = namedIn(words, bought, categories);
  if (named.length > 0) return { said: true, id: single(named) };
  if (bought.some((word) => INCOME_NOUNS.has(word.key))) return { said: true, id: null };
  const things = thingsIn(bought.map((word) => word.key)).filter(({ at, group, shop, word }) => {
    // `магниты` and `ленты` are not bought at the shops of these names.
    const misnamed = shop === true && keyAt(bought, at) !== word && !isTie(bought[at - 1]);
    return group.names.length > 0 && !misnamed;
  });
  const vague = things.some((thing) => {
    const word = bought[thing.at];
    return word !== undefined && changed.has(word) && !thing.word.includes(" ");
  });
  const fits = new Set(
    things.map(({ at, group: { names } }, index) => {
      // `булочка с сыром` is food for sure, but nobody said whether from a shop or a café.
      const dish = index === 0 && names.includes(FOOD) && isIngredient(bought, at);
      return categoryFor(dish ? [FOOD] : names, categories);
    }),
  );
  const [only = null] = fits;
  return { said: things.length > 0, id: fits.size === 1 && !vague ? only : null };
}

/** `сыром` in `булочка с сыром` and `грибами` in `блины с мясом и грибами`, while `с рынка` says where from. */
function isIngredient(words: Words, at: number): boolean {
  const key = keyAt(words, at);
  if (thingOf(key)?.word === key) return false;
  const tie = words.slice(0, at).filter(isTie).at(-1)?.key;
  if (tie === undefined) return /(?:[ое]м|[ая]ми|ой|ью)$/.test(key);
  return /^со?$/.test(tie) && /(?:[ое][мй]|[ая]ми|ью)$/.test(key);
}

/** The words in a form for comparing notes, without prepositions and conjunctions. */
function rootsOf(words: Words): readonly string[] {
  return words.filter((word) => !isTie(word) && !CONJUNCTIONS.has(word.key)).map((word) => rootOf(word.key));
}

/** Whether some words stand inside others in the same order. */
function contains(outer: readonly string[], inner: readonly string[]): boolean {
  return inner.length > 0 && ` ${outer.join(" ")} `.includes(` ${inner.join(" ")} `);
}

function saidIn(items: readonly Words[]): string {
  return items.flatMap(rootsOf).join(" ");
}

/** The latest note with the same words. */
function sameNote(items: readonly Words[], earlier: readonly Earlier[]): string | null {
  const said = saidIn(items);
  if (said === "") return null;
  return earlier.find((note) => note.said === said)?.categoryId ?? null;
}

/**
 * The latest note that contains this one or is contained in it. `кофе с молоком` goes where `кофе` went, but the
 * category of `ремонт` or of `такси и кофе` says nothing about `ремонт машины` or `кофе`: by their words these are
 * different things.
 */
function similarNote(bought: Words, meaning: string | null, earlier: readonly Earlier[]): string | null {
  const roots = rootsOf(bought);
  const similar = earlier.find((note) => {
    if (!roots.some((root) => ` ${note.said} `.includes(` ${root} `))) return false;
    const others = rootsOf(note.bought());
    const within = contains(others, roots);
    if (!within && !contains(roots, others)) return false;
    const vague = within ? saysLess(bought, note.bought()) : saysLess(note.bought(), bought);
    return !vague && note.meaning() === meaning;
  });
  return similar?.categoryId ?? null;
}

/** `билеты` says nothing about `билеты в Москву`, and neither does `Пете` about `Пете за билеты`. */
function saysLess(inner: Words, outer: Words): boolean {
  const spoken = inner.filter((word) => !isTie(word));
  if (!spoken.every((word) => word.person || isGeneral(word.key))) return false;
  const general = spoken.find((word) => isGeneral(word.key))?.key ?? "";
  const known = new Set(rootsOf(inner));
  const more = outer.filter((word, index) => !known.has(rootOf(word.key)) && addsMeaning(outer, index, general));
  return more.some((word) => !/^(?:перевод|долг|оплат|плат[аеуы]|счет|взнос)/.test(word.key));
}

/** Categories whose whole name is said in the note. A longer name wins over one inside it. */
function namedIn(words: Words, bought: Words, categories: readonly Named[]): readonly Named[] {
  const [all, own] = [rootsOf(words), rootsOf(bought)];
  // `стиральная машина` is not about the category `Машина`.
  const idioms = thingsIn(bought.map((word) => word.key))
    .filter((thing) => thing.idiom)
    .map((thing) => thing.word.split(" ").map(rootOf));
  const named = categories.filter(({ roots }) => {
    // `еда вне дома` may be a category, and in `еда у дома` the home is only a place.
    if (!contains(roots.length > 1 ? all : own, roots)) return false;
    return !idioms.some((idiom) => idiom.length > roots.length && contains(idiom, roots));
  });
  return named.filter(
    ({ roots: own }) => !named.some((other) => other.roots.length > own.length && contains(other.roots, own)),
  );
}

const FOOD_ROOTS: ReadonlySet<string> = new Set(FOOD.split(" ").map(rootOf));

/**
 * The categories that food is filed under, such as `Продукты` and `Кафе`, when `name` says no more than `еда` or
 * `питание`. Empty for any other name.
 */
export function foodCategories<Known extends KnownCategory>(
  name: string,
  categories: readonly Known[],
): readonly Known[] {
  const said = rootsOf(wordsOf(name));
  if (said.length === 0 || !said.every((root) => FOOD_ROOTS.has(root))) return [];
  const known = categories.map((category) => ({ id: category.id, roots: rootsOf(wordsOf(category.name)) }));
  const food = new Set(FOOD_GROUPS.map(({ names }) => categoryFor(names, known)));
  return categories.filter(({ id }) => food.has(id));
}

/** The existing category closest to a group. A category called exactly so wins over one that mentions it. */
function categoryFor(groupNames: Group["names"], categories: readonly Named[]): string | null {
  for (const names of groupNames) {
    const wanted = new Set(names.split(" ").map(rootOf));
    const fits = categories.filter((category) => subjects(category).some((root) => wanted.has(root)));
    const exact = fits.filter((category) => category.roots.length === 1);
    if (fits.length > 0) return single(exact.length > 0 ? exact : fits);
  }
  return null;
}

/** `Еда вне дома` is about eating out, not about food at home or the home itself. */
function subjects(category: Named): readonly string[] {
  const out = rootOf("вне");
  return category.roots.includes(out) ? [out] : category.roots;
}

function single(categories: readonly Named[]): string | null {
  return categories.length === 1 ? (categories[0]?.id ?? null) : null;
}
