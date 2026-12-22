/** The words that decide which way the money went, when, and from where, with their forms. */
const MEANT = [
  "зарплата зарплату аванс вернул вернула вернули получил получила получили",
  "вчера позавчера наличные наличными",
].flatMap((words) => words.split(" "));
/** These are so short that a wrong letter makes another word of them: `смял`. */
const SHORT = ["снял", "сняла"];
/** Words of their own that are one letter away: `заплата`, `вечера`, `полечил`, `наливные`. */
const OTHER =
  /^(?:заплат|ванс|вера|веера|вечера|неличн|наливн|наличн(?:ое|ый|ым$|ых)|[вс]вернул|[дп]ернул|по(?:[дм]?уч|жуч|руч|леч|луд|луп|лущ)ил|получал)/;
const LETTERS = [..."абвгдежзийклмнопрстуфхцчшщъыьэюя"];
const VOWEL = /[аеиоуыюя]$/;

/** One letter doubled, swapped with the next one, left out, added or wrong. */
function slipsOf(word: string): readonly string[] {
  return [...word].flatMap((letter, index) => {
    const [head, tail] = [word.slice(0, index), word.slice(index + 1)];
    const isLast = tail === "";
    const near = [head + letter + letter + tail, head + tail.slice(0, 1) + letter + tail.slice(1)];
    // The ending tells the form, `зарплате`, `вернут`: only what ends no form is a slip, `вернулм`.
    const wrong = isLast ? LETTERS.filter((one) => VOWEL.test(word) && !VOWEL.test(one)) : LETTERS;
    if (!isLast) near.push(head + tail);
    if (SHORT.includes(word)) return near;
    return [...near, ...wrong.map((one) => head + one + tail), ...LETTERS.map((one) => head + one + letter + tail)];
  });
}

const SLIPS = new Map(
  [...MEANT, ...SHORT]
    .flatMap((word) => slipsOf(word).map((slip) => [slip, word] as const))
    .filter(([slip]) => !OTHER.test(slip)),
);
for (const word of [...MEANT, ...SHORT]) SLIPS.delete(word);

/** `зарплта`, `вренули`, `налчиные`: the word that was meant. Any other word is given back as it is. */
export function mended(key: string): string {
  return SLIPS.get(key) ?? key;
}
