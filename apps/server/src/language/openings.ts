import { dayAt } from "./dates.js";
import { accountAt, type Setting } from "./setting.js";
import { LONGEST_ENTRY, type Token } from "./tokens.js";
import { PREPOSITIONS, wordSet } from "./words.js";

/** Words that take back what was said before them, at the beginning of a message or in the middle of a line. */

const OOPS = wordSet(
  "ой упс опс тьфу точнее вернее тоесть ошибся ошиблась ошиблись опечатался опечаталась",
  "извини извините прости простите сорри сори пардон",
);
/** These may begin an entry too (`нет молока`, `ошибка в чеке`), so something has to set them apart. */
const DOUBTFUL =
  /^(?:нет|неа|стоп|ошибка|ошибочка|опечатка|правильно|верно|неправильно|неверно|(?:пере|на)путал[аи]?)$/;
/** And these count only before one of the others: `хотя нет, 450`. */
const BEFORE_OOPS = /^(?:а|и|да|ну|хотя|все-таки|блин|черт)$/;
/** `кофе 350, хотя 400`, `всё-таки 450`: before a sum they take the one before it back. */
const BEFORE_SUM = /^(?:хотя|все-таки)$/;
export const SEPARATOR = /^[,.:;!-]$/;

/** Where the words that take something back end: `ой, нет, 450`, `на самом деле 450`. */
export function openingEnd(tokens: readonly Token[], from: number, setting: Setting): number {
  const length = openingLength(tokens, from);
  if (length === 0) return from;
  const start = pastSeparators(tokens, from + length);
  const end = openingEnd(tokens, start, setting);
  if (end > start) return end;
  const key = tokens[from]?.key ?? "";
  if (BEFORE_OOPS.test(key)) {
    // `блин, не 350, а 450`.
    const isDenial = tokens[start]?.key === "не" && tokens[start + 1]?.kind === "number";
    return isDenial || (BEFORE_SUM.test(key) && tokens[start]?.kind === "number") ? start : from;
  }
  return DOUBTFUL.test(key) && !isSetApart(tokens, from + 1, setting) ? from : start;
}

export function pastSeparators(tokens: readonly Token[], from: number): number {
  let index = from;
  while (SEPARATOR.test(tokens[index]?.key ?? "")) index += 1;
  return index;
}

/** How many words at this place may begin a correction. */
function openingLength(tokens: readonly Token[], from: number): number {
  const key = (index: number) => tokens[from + index]?.key ?? "";
  const isPhrase = (...words: readonly string[]) => words.every((word, index) => key(index) === word);
  if (OOPS.has(key(0)) || DOUBTFUL.test(key(0)) || BEFORE_OOPS.test(key(0))) return 1;
  if (key(0) === "не" && SEPARATOR.test(key(1))) return 1;
  if (key(0) === "не" && /^(?:то|та|тот|так)$/.test(key(1)) && tokens[from + 2]?.kind !== "word") return 2;
  if (isPhrase("то", "есть") || isPhrase("должно", "быть") || isPhrase("в", "смысле")) return 2;
  return isPhrase("на", "самом", "деле") ? 3 : 0;
}

/** `нет, такси`, `нет вчера` and `нет наличными`, unlike `нет молока`. */
function isSetApart(tokens: readonly Token[], index: number, setting: Setting): boolean {
  const token = tokens[index];
  if (token?.kind !== "word" || token.key === "не") return true;
  const place = PREPOSITIONS.has(token.key) ? index + 1 : index;
  return dayAt(tokens, index, setting.today) !== null || accountAt(tokens, place, setting) !== null;
}

/** Whether a word that may belong to the entry (`молока нет, купил сок`) stands apart from what is before it. */
export function needsBreak(token: Token | undefined): boolean {
  return DOUBTFUL.test(token?.key ?? "") || BEFORE_OOPS.test(token?.key ?? "");
}

/** `*450`, `450*`: an asterisk corrects the message before. Null without one; two of them only stress a word. */
export function withoutStar(tokens: readonly Token[]): readonly Token[] | null {
  if (tokens.length < 2 || tokens.length > LONGEST_ENTRY) return null;
  const stars = tokens.filter(({ key }) => key === "*");
  if (stars.length !== 1) return null;
  if (tokens[0]?.key === "*") return tokens[1]?.spaced === false ? tokens.slice(1) : null;
  const last = tokens.at(-1);
  return last?.key === "*" && !last.spaced ? tokens.slice(0, -1) : null;
}
