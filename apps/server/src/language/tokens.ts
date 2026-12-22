import { remember } from "./once.js";
import { mended } from "./typos.js";

/**
 * Text cut into words, numbers and marks. Every reader works on these tokens and removes the ones it understood,
 * so whatever nobody claimed becomes the note, spelled exactly as it was typed.
 */

export type Token = {
  /** As typed. */
  readonly text: string;
  /** For comparing: lower case, `ё` as `е`, dashes and arrows unified, look-alike letters of the other script folded. */
  readonly key: string;
  readonly kind: "word" | "number" | "mark" | "emoji" | "tag";
  /** Position in the text it was cut from. Neighbours keep their original spacing when they are joined again. */
  readonly index: number;
  readonly spaced: boolean;
  /** A number that already means something else (`билеты на 12 ноября`, a phone), so it cannot be the amount. */
  readonly fixed?: true;
};

/** What the thousands of `5 т.р` and `5 т.евро` are counted in. `т.е` and `т.к` are other words. */
const MONEY = "р|руб\\p{L}*|дин\\p{L}*|евро?|дол\\p{L}*|бакс\\p{L}*|rub|rsd|eur|usd";

/** Their case never matters: `Т БАНК` is `т банк`. */
const PATTERNS = {
  tag: "(?<![^\\s])#[\\p{L}\\p{N}_-]+",
  // A lone `>` is an arrow between words, and part of a tag or a smile otherwise.
  arrow: "[-–—=]{1,3}>|(?<=\\s)>(?=\\s)|[→⇒➡]\\uFE0F?",
  salary: "з\\/п(?![\\p{L}\\p{N}])",
  // `кэш бэк` is one word, and its first half is not the cash it looks like.
  cashback: "к[эе]ш[ -]?б[эе]к(?![\\p{L}\\p{N}])",
  // The numbers of an address on the web are not prices.
  link: "(?:https?:\\/\\/|www\\.)\\S*[^\\s.,;!…]",
  // `+79990000000`, `8 999 000-00-00`, `060 123 4567`: a number nobody pays.
  phone:
    "\\+\\d{11,14}(?!\\d)|(?:\\+7|8) ?\\(?\\d{3}\\)? ?\\d{3}[ -]\\d{2}[ -]\\d{2}(?!\\d)|[78]9\\d{9}(?!\\d)|(?<!\\d |\\d)0\\d{2}[ \\/-]?\\d{3}[ -]?\\d{2}[ -]?\\d{1,2}(?!\\d)",
  // `д. 15`, `кв. 23`: a part of an address.
  house: "(?<![\\p{L}\\p{N}])(?:д|кв|корп|стр|оф|эт)\\. ?\\d{1,3}(?!\\d| ?(?:[€$₽]|р|eur|евр|дин|rsd))",
  // Dates, times and ranges stay whole: none of them is an amount.
  number:
    "\\d{4}-\\d{2}-\\d{2}(?!\\d)|\\d{1,2}-\\d{1,2}-\\d{4}(?!\\d)|\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?(?![\\d/])|\\d{1,2}:\\d{2}(?!\\d)|\\d+-\\d+(?!\\d)|\\d{1,3}(?:['’_]\\d{3})+(?:[.,]\\d+)?(?!\\d)|\\d+(?:[.,]\\d+)*",
  sign: "[$€£₽₴₸₺₾¥₪]",
  // One name however it is typed, and its first letter alone would be thousands: `500 т банк`.
  bank: "(?<![\\p{L}\\p{N}])[тt][- ]?(?:банк|bank)\\p{L}{0,2}(?![\\p{L}\\p{N}])",
  // `100 тыс.руб`, `350 руб.на такси`: a space is missing, and the dot does not make one word of the two.
  shortened: `(?<!\\p{L})(?:тыс|тыщ|млн|руб|дин)(?=\\.\\p{L})|(?<=\\d ?)[тк](?=\\.(?:${MONEY})(?!\\p{L}))|(?<=\\d ?(?:т\\.)?)р(?=\\.\\p{L})`,
  // `2x2.50`, `кофе2.50`: the number after the letters is read whole.
  glued: "(?<=\\d)[xх](?=\\d)|(?<![\\p{L}\\p{N}])\\p{Script=Cyrillic}{3,}(?=\\d+[.,]\\d)",
  word: "\\p{L}[\\p{L}\\p{M}\\p{N}]*(?:[-'’.&_]\\p{L}[\\p{L}\\p{M}\\p{N}]*)*",
  emoji: "\\p{RI}\\p{RI}|\\p{Extended_Pictographic}(?:\\uFE0F|\\p{EMod}|\\u200D\\p{Extended_Pictographic})*",
  mark: "[^\\s]",
};

const TOKEN = new RegExp(
  Object.entries(PATTERNS)
    .map(([name, source]) => `(?<${name}>${source})`)
    .join("|"),
  "giu",
);

const KIND_OF: Readonly<Record<string, Token["kind"]>> = {
  tag: "tag",
  arrow: "mark",
  salary: "word",
  cashback: "word",
  link: "mark",
  phone: "number",
  house: "number",
  number: "number",
  sign: "word",
  bank: "word",
  shortened: "word",
  glued: "word",
  word: "word",
  emoji: "emoji",
  mark: "mark",
};

/** More tokens than any entry has. A longer text without separators is not one, and reading it would only cost time. */
export const LONGEST_ENTRY = 100;

/** Key of the letter in `180к`. A separate `к` keeps its own key, because it may be the preposition. */
export const THOUSANDS = "k";

export const tokenize = remember((text: string): readonly Token[] => {
  const tokens: Token[] = [];
  const tokenOf = (part: string, kind: Token["kind"], spaced: boolean, key = keyOf(part)): Token => {
    return { text: part, key, kind, index: tokens.length, spaced };
  };
  const add = (...parts: Parameters<typeof tokenOf>): void => {
    tokens.push(tokenOf(...parts));
  };
  let end = 0;
  for (const match of text.matchAll(TOKEN)) {
    const start = match.index ?? 0;
    const spaced = start > end || start === 0;
    end = start + match[0].length;
    const name = Object.keys(PATTERNS).find((candidate) => match.groups?.[candidate] !== undefined) ?? "mark";
    const kind = KIND_OF[name] ?? "mark";
    if (name === "arrow") add(match[0], kind, spaced, "→");
    else if (name === "link") add(match[0], kind, spaced);
    else if (name === "cashback") add(match[0], kind, spaced, "кэшбэк");
    else if (kind === "mark") add(match[0], kind, spaced, /[–—−‐‑]/u.test(match[0]) ? "-" : match[0]);
    else if (name === "word" || name === "shortened") addWord(match[0], spaced);
    else if (name === "bank") add(match[0], kind, spaced, keyOf(match[0]).replace(/^.[- ]?(?:банк|bank)/, "т-банк"));
    else if (name === "phone" || name === "house") tokens.push({ ...tokenOf(match[0], kind, spaced), fixed: true });
    // `1'200` groups its thousands.
    else add(match[0], kind, spaced, keyOf(match[0]).replace(/(?<=\d)['’_](?=\d)/g, ""));
  }
  return tokens;

  /** `кофе350`, `хлеб120р`, `зп180000`, `eur12`, `x2` and the second half of `3x450` are a word and a number; `iphone15` and `а4` are one word. */
  function addWord(word: string, spaced: boolean): void {
    // `180к`, `1к500`, `1т500`.
    const [, letter, hundreds] = /^([kк]|[tт](?=\d))(\d{3})?$/iu.exec(word) ?? [];
    if (!spaced && tokens.at(-1)?.kind === "number" && letter !== undefined) {
      add(letter, "word", spaced, /[tт]/i.test(letter) ? "т" : THOUSANDS);
      if (hundreds !== undefined) add(hundreds, "number", false);
      return;
    }
    const glued =
      /^(?:[xх]|зп|(?:\p{Script=Cyrillic}{3,}\d+)*\p{Script=Cyrillic}{3,}|eur|usd|rsd|rub|gbp)\d+(?:р|руб|дин|к)?$/iu;
    // `полкило`, `поллитра`: a half and what it is of.
    const [, half, unit] = /^(пол)(кило(?:грамма)?|литра)$/iu.exec(word) ?? [];
    if (half !== undefined && unit !== undefined) {
      add(half, "word", spaced);
      add(unit, "word", false);
      return;
    }
    // `теле2 500` is 500 for the phone, not 2500.
    if (!glued.test(word) || /^теле2$/i.test(word)) {
      add(word, "word", spaced);
      return;
    }
    for (const [index, part] of (word.match(/\d+|\D+/g) ?? []).entries()) {
      if (/^\d/.test(part)) add(part, "number", false);
      else if (/^к$/i.test(part)) add(part, "word", false, THOUSANDS);
      else add(part, "word", index === 0 && spaced);
    }
  }
});

/** Whether nothing was removed between the token at `index` and the one before it. */
export function followsPrevious(tokens: readonly Token[], index: number): boolean {
  const [previous, token] = [tokens[index - 1], tokens[index]];
  return previous !== undefined && token !== undefined && token.index === previous.index + 1;
}

/** The tokens as text. Where something was removed between two of them, one space remains. */
export function joinTokens(tokens: readonly Token[]): string {
  let text = "";
  let previous: Token | undefined;
  for (const token of tokens) {
    const glued = previous !== undefined && token.index === previous.index + 1 && !token.spaced;
    if (previous !== undefined && !glued) text += " ";
    text += token.text;
    previous = token;
  }
  return text;
}

/**
 * One kind of space and no invisible characters, except what ties an emoji together: `👨‍👩‍👧`. Line breaks stay. `1️⃣ кофе`
 * and `➕5000` are typed as `1) кофе` and `+5000` are.
 */
export function cleanText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(/\u200D(?!\p{Extended_Pictographic})|(?!\u200D)(?:\p{Cf}|\uFE0E)/gu, "")
    .replace(/(\d)\uFE0F?\u20E3(?= ?\p{L})/gu, "$1) ")
    .replace(/[➕➖]\uFE0F?/gu, (sign) => (sign.startsWith("➕") ? "+" : "-"))
    .replace(/[^\S\n]+/g, " ")
    .trim();
}

const LATIN_TWINS: Readonly<Record<string, string>> = {
  а: "a",
  в: "b",
  е: "e",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  с: "c",
  т: "t",
  у: "y",
  х: "x",
};
const CYRILLIC_TWINS = Object.fromEntries(Object.entries(LATIN_TWINS).map(([cyrillic, latin]) => [latin, cyrillic]));

/** Form of a word used for every comparison. A slip in a key word is mended here, while the note keeps it as typed. */
export function keyOf(text: string): string {
  const lower = text.toLowerCase().replaceAll("ё", "е");
  // A single letter is a preposition or a unit, and both are Cyrillic here: `350p`, `100k`, `c карты`.
  if (lower.length === 1) return CYRILLIC_TWINS[lower] ?? lower;
  if (!/\p{Script=Latin}/u.test(lower) || !/\p{Script=Cyrillic}/u.test(lower)) return mended(lower);
  const latin = swap(lower, LATIN_TWINS);
  return /\p{Script=Cyrillic}/u.test(latin) ? swap(lower, CYRILLIC_TWINS) : latin;
}

function swap(text: string, letters: Readonly<Record<string, string>>): string {
  return [...text].map((letter) => letters[letter] ?? letter).join("");
}

export function isLatin(token: Token | undefined): boolean {
  return token?.kind === "word" && /^\p{Script=Latin}/u.test(token.key);
}

/** Tokens without the range `start`..`end` (end excluded). */
export function without(tokens: readonly Token[], start: number, end: number): readonly Token[] {
  return [...tokens.slice(0, start), ...tokens.slice(end)];
}

/** Where a sequence of words stands, compared by key. -1 when it is absent. */
export function findPhrase(tokens: readonly Token[], phrase: readonly string[]): number {
  return tokens.findIndex((_, start) => phrase.every((word, offset) => tokens[start + offset]?.key === word));
}

export function hasWord(tokens: readonly Token[], words: ReadonlySet<string>): boolean {
  return tokens.some((token) => words.has(token.key));
}

/** Text of the first `#category`, with underscores read as spaces. */
export function tagOf(tokens: readonly Token[]): string | null {
  const tag = tokens
    .find((token) => token.kind === "tag")
    ?.text.slice(1)
    .replaceAll("_", " ")
    .trim();
  return tag === undefined || tag === "" ? null : tag;
}
