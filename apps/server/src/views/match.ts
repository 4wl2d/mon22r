import { noteKey } from "@mon22r/domain";

/**
 * Compares words the way people use them: a question says «на продукты» or «без продуктов» while the note says
 * «продукты». Two words are the same when they differ only in a grammatical ending.
 */

const ENDINGS: ReadonlySet<string> = new Set(
  (
    " а я о е и ы у ю ь й ам ям ах ях ами ями ом ем ов ев ей ой ию ия ии ие ий ье ья ью" +
    " ый ая ое ые ого его ому ему ую юю ым им ыми ими ых их яя ее"
  ).split(" "),
);
const LONGEST_ENDING = 3;
const SHORTEST_STEM = 2;
/** Words that only tie others together. */
const TIES: ReadonlySet<string> = new Set("и а в во на с со к ко о об от из у по за для до без".split(" "));

export function wordsOf(value: string): readonly string[] {
  const words = noteKey(value)
    .replaceAll("ё", "е")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
  const telling = words.filter((word) => !TIES.has(word));
  return telling.length === 0 ? words : telling;
}

/** Every wanted word is somewhere in the text. With `prefix`, the beginning of a word is enough. */
export function mentions(text: string, wanted: readonly string[], options?: { readonly prefix?: boolean }): boolean {
  const words = wordsOf(text);
  return (
    wanted.length > 0 &&
    wanted.every((want) =>
      words.some(
        (word) => sameWord(word, want) || (options?.prefix === true && want.length >= 3 && word.startsWith(want)),
      ),
    )
  );
}

/** Both texts consist of the same words, in any order and form. */
export function sameWords(left: string, right: string): boolean {
  return mentions(left, wordsOf(right)) && mentions(right, wordsOf(left));
}

function sameWord(left: string, right: string): boolean {
  return left === right || forms(left).some((one) => forms(right).some((other) => differOnlyInEnding(one, other)));
}

function differOnlyInEnding(left: string, right: string): boolean {
  let shared = 0;
  while (shared < left.length && left[shared] === right[shared]) shared += 1;
  const shortest = Math.max(SHORTEST_STEM, Math.max(left.length, right.length) - LONGEST_ENDING);
  // The endings may begin alike, as in «продуктов» and «продуктом», so shorter stems are tried too.
  for (let stem = shared; stem >= shortest; stem -= 1) {
    if (ENDINGS.has(left.slice(stem)) && ENDINGS.has(right.slice(stem))) return true;
  }
  return false;
}

/** The word, and the word without the vowel that drops out in other forms: «подарок» and «подарки». */
function forms(word: string): readonly string[] {
  const fleeting = /^(.{2,}[^аеиоуыэюя])[ое]([кцн])$/u.exec(word);
  return fleeting === null ? [word] : [word, `${fleeting[1]}${fleeting[2]}`];
}
