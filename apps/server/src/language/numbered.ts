import { priceLevel } from "./currencies.js";
import { thingsIn } from "./goods.js";
import type { Token } from "./tokens.js";
import { PREPOSITIONS } from "./words.js";

/**
 * Things people tell apart by a number: a route, an octane, a model, a size, a share of fat. The number stands
 * before the price, and with a space between them the two look like one: `бензин 95 500`, `айфон 15 900 евро`.
 */
type Numbered = {
  readonly words: RegExp;
  /** Which numbers can say it. */
  readonly numbers: readonly [low: number, high: number];
  /** What the thing can cost in dinars or roubles. */
  readonly price: readonly [low: number, high: number];
  /** The number may also count the things: `пиво 2 300`. */
  readonly counts?: true;
  /** It counts them when the price of one follows: `яйца 10 по 25`. */
  readonly each?: true;
};

const NUMBERED: readonly Numbered[] = [
  { words: /^(?:трамва|троллейбус|маршрут)/, numbers: [1, 999], price: [10, 1000] },
  { words: /^автобус/, numbers: [1, 999], price: [10, 10_000] },
  // Rides, or a shop called so.
  { words: /^метро$/, numbers: [1, 99], price: [10, 100_000], counts: true },
  { words: /^(?:бенз|топлив|заправ|аи$)/, numbers: [92, 100], price: [100, 50_000] },
  {
    words: /^(?:айфон|iphone|пиксел|pixel|самсунг|samsung|galaxy|сяоми|ксиаоми|xiaomi|хонор|honor|айпад|ipad)/,
    numbers: [3, 30],
    price: [3000, 400_000],
  },
  { words: /^(?:плойк|плейстейшн|playstation|ps$|xbox)/, numbers: [3, 5], price: [3000, 100_000] },
  { words: /^(?:макбук|macbook|ноут)/, numbers: [11, 18], price: [5000, 700_000] },
  { words: /^(?:монитор|тел[еи](?:визор|к))/, numbers: [19, 100], price: [3000, 700_000] },
  {
    words:
      /^(?:размер|кроссов|кед(?:ы|ов)$|ботин|туфл|сапог|сандал|джинс|брюк|штан|куртк|пальто|плать|рубашк|футболк|костюм)/,
    numbers: [26, 60],
    price: [300, 60_000],
  },
  { words: /^(?:шин[аыу]?$|резин|диски$|колес)/, numbers: [13, 22], price: [1000, 200_000] },
  {
    words: /^(?:сметан|сливк|сливок|творог|кефир|молок|йогурт|яйц|яиц)/,
    numbers: [1, 40],
    price: [20, 5000],
    each: true,
  },
  {
    words: /^(?:аспирин|парацетамол|ибупрофен|нурофен|анальгин|витамин|магни|омега)/,
    numbers: [3, 10_000],
    price: [20, 20_000],
  },
  {
    words:
      /^(?:кофе|капучино|латте|ча[йя]|пив[оа]|хлеба?|бул(?:к|очк).*|пиро(?:г|ж).*|кол[аыу]|соки?|вод[аыу]|морожен.*|шаурм.*|бургер.*)$/,
    numbers: [2, 20],
    price: [20, 5000],
    counts: true,
  },
];

/** How far back the thing can be named: `кроссовки нью баланс 43 120 евро`. */
const REACH = 3;

/** Bought for the thing, so it costs little whatever the thing does: `чехол на айфон 15 900`. */
const ACCESSORY = /^(?:чех[оел]|стекл|пленк|заряд|кабел|провод|ремонт|экран|батаре|аккумулятор|ремеш|шнур|игр)/;

/** The thing named before the number at `start`, when the number can be the one it is known by. */
function thingBefore(tokens: readonly Token[], start: number, value: number): Numbered | null {
  for (let index = start - 1; index >= Math.max(0, start - REACH); index -= 1) {
    const key = tokens[index]?.kind === "word" ? (tokens[index]?.key ?? "") : "";
    if (key === "" || PREPOSITIONS.has(key)) return null;
    const thing = NUMBERED.find(({ words }) => words.test(key));
    if (thing !== undefined) return value >= thing.numbers[0] && value <= thing.numbers[1] ? thing : null;
  }
  return null;
}

/** `бензин 95`, `кроссовки 43`: the number says which one, not how much. */
export function isKnownBy(tokens: readonly Token[], start: number, value: number): boolean {
  const thing = thingBefore(tokens, start, value);
  return thing !== null && thing.counts !== true;
}

/** The same where the price of one follows: `бензин 95 по 190` has no count, and `яйца 10 по 25` has one. */
export function isModel(tokens: readonly Token[], start: number, value: number): boolean {
  const thing = thingBefore(tokens, start, value);
  return thing !== null && thing.counts !== true && thing.each !== true;
}

/** `кроссовки 42`, `яйца 10`: the number says which one or how many, and nobody sells the thing for so little. */
export function namesModel(tokens: readonly Token[], start: number, value: number, currency?: string): boolean {
  const thing = thingBefore(tokens, start, value);
  return thing !== null && thing.counts !== true && value < thing.price[0] * priceLevel(currency);
}

/** Nobody pays that much for a lunch or a ride: `такси 500 600`, `кофе 90 120`. In euros the limit is 6000. */
const DAILY_LIMIT = 60_000;

/**
 * Whether two numbers side by side are one written with a space, `ремонт 12 500`, or a number of the thing and its
 * price. `unsure` when both prices are believable, as in `автобус 2 500`.
 */
export function weighGroups(
  tokens: readonly Token[],
  said: {
    readonly start: number;
    readonly end: number;
    readonly first: number;
    readonly rest: number;
    readonly joined: number;
    readonly currency: string | undefined;
  },
): "one" | "two" | "unsure" {
  const level = priceLevel(said.currency);
  const thing = thingBefore(tokens, said.start, said.first);
  if (thing === null) {
    // Cents end one number: `продукты 12 340,50`.
    const absurd = said.joined > DAILY_LIMIT * Math.max(level, 0.1) && Number.isInteger(said.joined);
    return absurd && isDaily(tokens, said.start, said.end) ? "unsure" : "one";
  }
  const cheap = tokens.slice(0, said.start).some((token) => ACCESSORY.test(token.key));
  const [low, high] = [cheap ? 0 : thing.price[0] * level, thing.price[1] * level];
  const [one, two] = [said.joined <= high, said.rest >= low && said.rest <= high];
  return one === two ? "unsure" : one ? "one" : "two";
}

/** Food, coffee, medicine and rides, on either side of the amount. */
function isDaily(tokens: readonly Token[], start: number, end: number): boolean {
  return namesDaily([...tokens.slice(Math.max(0, start - REACH), start), ...tokens.slice(end, end + 1)]);
}

export function namesDaily(tokens: readonly Token[]): boolean {
  const keys = tokens.map((token) => token.key);
  return (
    keys.some((key) => /^(?:аптек|лекарств|таблет)/.test(key)) ||
    thingsIn(keys).some(({ group }) => group.names.some((names) => DAILY.test(names)))
  );
}
const DAILY = /(?:^| )(?:еда|алкоголь|такси|метро)(?: |$)/;
