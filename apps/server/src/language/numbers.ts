import { add, compare, type Decimal, multiply, parseNumeral, smallWhole, whole } from "./decimals.js";
import { followsPrevious, THOUSANDS, type Token } from "./tokens.js";
import { isSpendingVerb, table } from "./words.js";

/** A number as it was written, up to `end` (excluded). */
export type Written = {
  readonly value: Decimal;
  readonly end: number;
  readonly inWords: boolean;
  /** Its first part, when the rest can be a number of its own: 15 of `айфон 15 900`, `две` of `две триста`. */
  readonly head?: Written;
  /** It may as well be two numbers, or one that cannot be told: `15 120к`, `два пятьсот`. */
  readonly doubtful?: true;
};

const UNITS = table<number>({
  один: 1,
  одна: 1,
  одну: 1,
  одно: 1,
  два: 2,
  две: 2,
  три: 3,
  четыре: 4,
  пять: 5,
  шесть: 6,
  семь: 7,
  восемь: 8,
  девять: 9,
  десять: 10,
  одиннадцать: 11,
  двенадцать: 12,
  тринадцать: 13,
  четырнадцать: 14,
  пятнадцать: 15,
  шестнадцать: 16,
  семнадцать: 17,
  восемнадцать: 18,
  девятнадцать: 19,
  двадцать: 20,
  тридцать: 30,
  сорок: 40,
  пятьдесят: 50,
  шестьдесят: 60,
  семьдесят: 70,
  восемьдесят: 80,
  девяносто: 90,
  сто: 100,
  двести: 200,
  триста: 300,
  четыреста: 400,
  пятьсот: 500,
  шестьсот: 600,
  семьсот: 700,
  восемьсот: 800,
  девятьсот: 900,
});

const WHOLE_WORDS = table<number>({
  // `дважды такси по 500`.
  дважды: 2,
  трижды: 3,
  полтинник: 50,
  полтос: 50,
  сотня: 100,
  сотню: 100,
  сотка: 100,
  сотку: 100,
  стольник: 100,
  полсотни: 50,
  полтысячи: 500,
  полтыщи: 500,
  полкосаря: 500,
  пятихатка: 500,
  пятихатку: 500,
  пятисотка: 500,
  пятисотку: 500,
  полмиллиона: 500_000,
  полляма: 500_000,
});

const SCALES = table<number>(
  Object.fromEntries([
    ..."сотни сотен сотки соток".split(" ").map((word) => [word, 100]),
    ...`${THOUSANDS} к т тыс тысяча тысячу тысяче тысячи тысяч тыща тыщу тыще тыщи тыщ т.р тр тыр`
      .split(" ")
      .map((word) => [word, 1000]),
    ..."косарь косаря косарей косарик косарика косариков касарь касаря касарей касарик касарика касариков"
      .split(" ")
      .map((word) => [word, 1000]),
    ..."кк млн миллион миллиона миллионов лям ляма лямов".split(" ").map((word) => [word, 1_000_000]),
  ]),
);

/** `тысяча двести`, `по тысяче` start with the thousand itself; a lone `к` or `млн` is not a number. */
const ONE_OF_SCALE = /^(?:тысяч[ауе]|тыщ[ауе]|к[оа]сар(?:ь|ик)|миллион|лям)$/;

/** Thousands that say the currency too: `5 т.р.` */
export const THOUSAND_ROUBLES: ReadonlySet<string> = new Set(["т.р", "тр", "тыр"]);

const HALVES = table<Decimal>({
  полтора: { units: 15n, scale: 1 },
  полторы: { units: 15n, scale: 1 },
  пол: { units: 5n, scale: 1 },
});

const QUARTER: Decimal = { units: 25n, scale: 2 };

/**
 * Reads digits or words with their thousands and millions: `1 200`, `1,5к`, `две тысячи`, `2 тысячи 300`.
 * `below` is the scale the number continues: after thousands only hundreds can follow.
 */
export function readNumber(tokens: readonly Token[], start: number, below = Number.POSITIVE_INFINITY): Written | null {
  const first = tokens[start];
  if (first === undefined || first.fixed) return null;
  if (first.kind === "number") return readDigits(tokens, start, below);
  return first.kind === "word" ? readWords(tokens, start, below) : null;
}

function readDigits(tokens: readonly Token[], start: number, below: number): Written | null {
  let text = tokens[start]?.key ?? "";
  let end = start + 1;
  if (/^[1-9]\d{0,2}$/.test(text) && !isNumbering(tokens, start)) {
    // Groups of three after a space: `1 200`, `1 250 000,50`. In `2 вчера 500` the two numbers only became neighbours.
    for (let next = tokens[end]; next?.spaced === true && !next.fixed; next = tokens[end]) {
      if (!/^\d+$/.test(text) || !/^\d{3}(?:[.,]\d{1,2})?$/.test(next.key) || !followsPrevious(tokens, end)) break;
      text += next.key;
      end += 1;
    }
  }
  const value = parseNumeral(text);
  if (value === null) return null;
  const written = scaled(tokens, { value, end, inWords: false }, below);
  if (end === start + 1) return written;
  const first = parseNumeral(tokens[start]?.key ?? "");
  // The zeros of `15 000` and `10 000,50` are never a number of their own.
  const single = first === null || (end === start + 2 && tokens[start + 1]?.key.startsWith("000") === true);
  return {
    ...written,
    ...(single ? {} : { head: { value: first, end: start + 1, inWords: false } }),
    // `15 120к`: nobody shortens a number and writes out its thousands too.
    ...(written.end > end ? { doubtful: true } : {}),
  };
}

/** `№5 200`, `кофе x2 700`, `фото 9x13 300`, `аи-95 500`: the first number stands alone. */
function isNumbering(tokens: readonly Token[], start: number): boolean {
  const [mark, before] = [tokens[start - 1], tokens[start - 2]];
  if (mark?.key === "-" && !mark.spaced && tokens[start]?.spaced === false) return before?.key.length === 2;
  return mark?.key === "№" || (mark?.key === "х" && (before?.kind !== "number" || !mark.spaced));
}

function readWords(tokens: readonly Token[], start: number, below: number): Written | null {
  const first = tokens[start];
  if (first === undefined) return null;
  const named = WHOLE_WORDS[first.key];
  if (named !== undefined) return { value: whole(named), end: start + 1, inWords: true };
  const about = readAbout(tokens, start);
  if (about !== null) return about;
  if (isGrand(tokens, start)) return { value: whole(1000), end: start + 1, inWords: true };
  // `четверть кило кофе`, while in `репетитор за четверть` it is a term.
  const isQuarter = first.key === "четверть" && /^(?:кг|кило|литра$)/.test(tokens[start + 1]?.key ?? "");
  const half = isQuarter ? QUARTER : HALVES[first.key];
  if (half !== undefined) return scaled(tokens, { value: half, end: start + 1, inWords: true }, below);
  if (ONE_OF_SCALE.test(first.key) && isScaleWord(first)) {
    return scaled(tokens, { value: whole(1), end: start, inWords: true }, below);
  }
  if (/^пар[ау]$/.test(first.key)) {
    return isScaleWord(tokens[start + 1])
      ? scaled(tokens, { value: whole(2), end: start + 1, inWords: true }, below)
      : null;
  }
  const small = readHundreds(tokens, start);
  if (small === null) return null;
  return (below === Number.POSITIVE_INFINITY ? unsaidThousands(tokens, small) : null) ?? scaled(tokens, small, below);
}

/** `тысяч пять`, `тыщи полторы`: turned around, it is about so much. */
function readAbout(tokens: readonly Token[], start: number): Written | null {
  if (!/^(?:тысячи?|тыщи?)$/.test(tokens[start]?.key ?? "")) return null;
  const half = HALVES[tokens[start + 1]?.key ?? ""];
  const said = half === undefined ? readHundreds(tokens, start + 1) : { value: half, end: start + 2, inWords: true };
  if (said === null || isScaleWord(tokens[said.end])) return null;
  const count = withHalf(tokens, said);
  return { ...count, value: multiply(count.value, whole(1000)) };
}

/** `пару тысяч`, `пара сотен`, while `пару к чаю` only has the letter. */
function isScaleWord(token: Token | undefined): boolean {
  return token?.kind === "word" && token.key.length > 1 && SCALES[token.key] !== undefined;
}

/**
 * `две триста` is 2300 and `двадцать пять четыреста` 25 400: aloud the thousands go without saying. They are feminine,
 * so `два пятьсот` may be two of something for 500.
 */
function unsaidThousands(tokens: readonly Token[], small: Written): Written | null {
  const rest = compare(small.value, whole(100)) < 0 ? readHundreds(tokens, small.end) : null;
  if (rest === null || compare(rest.value, whole(100)) < 0) return null;
  const doubtful = /^(?:од[а-я]+|два)$/.test(tokens[small.end - 1]?.key ?? "") || isScaleWord(tokens[rest.end]);
  return {
    value: add(multiply(small.value, whole(1000)), rest.value),
    end: rest.end,
    inWords: true,
    head: small,
    ...(doubtful ? { doubtful } : {}),
  };
}

const HANDLES_MONEY =
  /^(?:(?:по|ис)?трат|отда|(?:за|о|у|вы)плат|снял|занял|получ|заработ|выигра|проигра|внес|(?:за|с|пере)кину|переве)/;

/** `потратил штуку`, `штука на ремонт`, `куртка за штуку`: a thousand, unless a number shows that things are counted. */
function isGrand(tokens: readonly Token[], start: number): boolean {
  if (!/^штук[ау]$/.test(tokens[start]?.key ?? "")) return false;
  const isNumber = (token: Token) => token.kind === "number" || UNITS[token.key] !== undefined || isScaleWord(token);
  if (tokens.some(isNumber)) return false;
  // `снял штуку` and `перевёл штуку на карту`, once the rest was read.
  if (tokens.length === 1) return tokens[start]?.key === "штуку";
  const [before, after] = [tokens[start - 1]?.key ?? "", tokens[start + 1]?.key ?? ""];
  return HANDLES_MONEY.test(before) || /^(?:за|в)$/.test(before) || (/^(?:на|за)$/.test(after) && opens(tokens, start));
}

/** Nothing but verbs before it. */
function opens(tokens: readonly Token[], start: number): boolean {
  return tokens.slice(0, start).every((token) => isSpendingVerb(token.key) && !/^(?:купи|взя|зака)/.test(token.key));
}

/** Number words below a thousand, each smaller than the one before: `триста пятьдесят два`. */
function readHundreds(tokens: readonly Token[], start: number): Written | null {
  let total = 0;
  let end = start;
  let room = 1000;
  for (let word = tokens[end]; word !== undefined; word = tokens[end]) {
    const value = UNITS[word.key];
    // `СТО 5000` is a garage, not a hundred.
    if (value === undefined || value >= room || word.text === "СТО") break;
    total += value;
    end += 1;
    room = value >= 100 ? 100 : value >= 20 ? 10 : 1;
  }
  return end === start ? null : { value: whole(total), end, inWords: true };
}

/** Applies `к`, `тысяч`, `млн` and what follows them: `2 тысячи 300`, `1 млн 200 тысяч`. */
function scaled(tokens: readonly Token[], bare: Written, below: number): Written {
  const written = withHalf(tokens, bare);
  const token = tokens[written.end];
  const scale = token === undefined || token.kind !== "word" ? undefined : SCALES[token.key];
  if (token === undefined || scale === undefined) return written;
  if (token.key === "к" && token.spaced && isToSomething(tokens[written.end + 1])) return written;
  if (token.key === "т" && isTonnes(tokens, written.end)) return written;
  if (/^сот(?:ки|ок)$/.test(token.key) && isLand(tokens, written)) return written;
  let end = written.end + 1;
  if (tokens[end]?.key === "." && tokens[end]?.spaced === false) end += 1;
  const value = multiply(written.value, whole(scale));
  const result = { value, end, inWords: written.inWords && token.kind === "word" };
  // After a letter only `1к500` goes on: in `монитор 4к 900` the numbers are apart.
  const apart = token.key === "к" || (token.key === THOUSANDS && tokens[end]?.spaced !== false);
  if (apart || scale >= below) return result;
  const rest = readNumber(tokens, end, scale);
  const restValue = rest === null ? null : toNumber(rest.value);
  // `2 тысячи 5` is more likely two numbers than 2005.
  if (rest === null || restValue === null || restValue >= scale || (!rest.inWords && restValue < 100)) return result;
  // `миллион двести` is said about 1 200 000.
  const unit = scale === 1_000_000 && restValue < 1000 ? 1000 : 1;
  const total = add(value, multiply(rest.value, whole(unit)));
  return { value: total, end: rest.end, inWords: written.inWords && rest.inWords };
}

/**
 * `щебень 5 т 20000` weighs that much, while `такси 1т 500` cost 1500. In `зп 120т отложил 20т` the numbers only became
 * neighbours when the verb was taken out.
 */
function isTonnes(tokens: readonly Token[], at: number): boolean {
  const [letter, next] = [tokens[at], tokens[at + 1]];
  if (next?.kind !== "number") return false;
  const isWeight = followsPrevious(tokens, at + 1) && !/^\d{3}$/.test(next.key);
  return letter?.spaced === true || isWeight || isAbout(BULK, tokens, at);
}

/** The words close to a number, so that a long text stays quick to read. */
function isAbout(words: RegExp, tokens: readonly Token[], at: number): boolean {
  return tokens.slice(Math.max(0, at - 5), at + 5).some((token) => words.test(token.key));
}

const BULK =
  /^(?:щебен|пес(?:ок|к)|угол|угл|грави|цемент|бетон|асфальт|земл|грунт|навоз|зерн|картоф|картош|груз|вывоз|мусор)/;

/** `участок 6 соток`: an area. Nobody says `десять соток` about money either. */
function isLand(tokens: readonly Token[], { value, end }: Written): boolean {
  return compare(value, whole(10)) >= 0 || isAbout(/^(?:участ|дач|земл|огород)/, tokens, end);
}

/** `2 с половиной тысячи`. */
function withHalf(tokens: readonly Token[], written: Written): Written {
  const half = tokens[written.end]?.key === "с" && tokens[written.end + 1]?.key === "половиной";
  return half ? { ...written, value: add(written.value, { units: 5n, scale: 1 }), end: written.end + 2 } : written;
}

/** `1200 к чаю`: the letter is a preposition when a word in the dative follows. */
function isToSomething(next: Token | undefined): boolean {
  return next?.kind === "word" && /[а-я]{2}(?:[уюеи]|[ая]м|ой)$/.test(next.key);
}

function toNumber(value: Decimal): number | null {
  return value.scale === 0 && value.units < 1_000_000n ? Number(value.units) : null;
}

const ORDINAL_STEMS =
  "перв втор трет четверт пят шест седьм восьм девят десят одиннадцат двенадцат тринадцат четырнадцат пятнадцат шестнадцат семнадцат восемнадцат девятнадцат двадцат".split(
    " ",
  );
const ORDINALS = new Map(
  ORDINAL_STEMS.flatMap((stem, index) =>
    (stem === "трет" ? ["ьего", "ье", "ьему"] : ["ого", "ое", "ому"]).map(
      (ending) => [stem + ending, index + 1] as const,
    ),
  ),
);
for (const ending of ["ого", "ое", "ому"]) ORDINALS.set(`тридцат${ending}`, 30);

/** A day of the month as an ordinal: `первого`, `двадцать пятое`. */
export function readOrdinal(
  tokens: readonly Token[],
  start: number,
): { readonly day: number; readonly end: number } | null {
  const key = tokens[start]?.key ?? "";
  const single = ORDINALS.get(key);
  if (single !== undefined) return { day: single, end: start + 1 };
  const tens = UNITS[key];
  const unit = ORDINALS.get(tokens[start + 1]?.key ?? "");
  if ((tens === 20 || tens === 30) && unit !== undefined && unit < 10) return { day: tens + unit, end: start + 2 };
  return null;
}

/** A count written with digits or a word: `3 дня`, `три дня`, `пару дней`. */
export function readCount(
  tokens: readonly Token[],
  start: number,
): { readonly count: number; readonly end: number } | null {
  const token = tokens[start];
  if (token === undefined || token.fixed) return null;
  if (/^(?:пару|пара)$/.test(token.key)) return { count: 2, end: start + 1 };
  if (token.kind === "number") return /^\d{1,3}$/.test(token.key) ? { count: Number(token.key), end: start + 1 } : null;
  const words = readHundreds(tokens, start);
  const count = words === null ? null : smallWhole(words.value);
  return words === null || count === null ? null : { count, end: words.end };
}
