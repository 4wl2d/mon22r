import { type Candidate, scanAmounts } from "./amounts.js";
import { currencyWord } from "./currencies.js";
import type { Setting } from "./setting.js";
import type { Token } from "./tokens.js";
import { wordSet } from "./words.js";

/** A change said as a difference: `ещё 50`, `увеличь на 100`, `на 50 дешевле`, `добавь 50 к последней`. */

/** The number may follow these at once. */
const ADDS = /^(?:еще|добавь(?:те)?|прибавь(?:те)?|накинь(?:те)?|докинь(?:те)?)$/;
const TAKES = /^(?:отними(?:те)?|вычти(?:те)?|убавь(?:те)?)$/;
/** These need `на`: `увеличь до 500` and `больше: 500` name the whole. */
const GROWS = /^(?:увеличь(?:те)?|увеличить|подними(?:те)?|больше|дороже)$/;
const SHRINKS = /^(?:уменьши(?:те)?|уменьшить|снизь(?:те)?|меньше|дешевле)$/;
/** What the difference was for, when it belongs to the same purchase: `ещё 50 чаевых`. */
export const EXTRA = /^(?:чаев|доставк|сервис|обслуживан|комисси|сбор|пакет|упаковк)/;
const SILENT = wordSet(
  "это и а да нет ой упс сумму сумма цену цена к на за сверху сюда туда надо нужно было стало вышло получилось оказалось",
  "сумме цене чеку этому этой ней нему записи покупке трате последней последнему",
);

export type Difference = {
  /** The words without the target. */
  readonly said: readonly Token[];
  readonly amount: Candidate;
  readonly shrinks: boolean;
  /** What it is added to, when it is said: `последней`, `кофе`. */
  readonly target: readonly Token[];
};

/** Null when nothing is compared, or when other words are said too and the sentence may mean something else. */
export function differenceIn(tokens: readonly Token[], setting: Setting): Difference | null {
  const { said, target } = cutTarget(tokens);
  const [grows, shrinks] = [
    said.some((token) => ADDS.test(token.key) || GROWS.test(token.key)),
    said.some((token) => TAKES.test(token.key) || SHRINKS.test(token.key)),
  ];
  if (grows === shrinks) return null;
  const [amount, other] = scanAmounts(said, setting.held);
  if (amount === undefined || other !== undefined || amount.unknownCurrency || amount.sign !== null) return null;
  const direct = said.some((token) => ADDS.test(token.key) || TAKES.test(token.key));
  if (!direct && said[amount.start - 1]?.key !== "на") return null;
  const isUnderstood = said.every(
    (token, index) =>
      (index >= amount.start && index < amount.end) ||
      token.kind === "mark" ||
      token.kind === "emoji" ||
      SILENT.has(token.key) ||
      EXTRA.test(token.key) ||
      [ADDS, TAKES, GROWS, SHRINKS].some((pattern) => pattern.test(token.key)),
  );
  return isUnderstood ? { said, amount, shrinks, target } : null;
}

/** Words that ask for a difference, whether or not it could be read. */
export function comparesAmounts(key: string): boolean {
  return [ADDS, TAKES, GROWS, SHRINKS].some((pattern) => pattern.test(key));
}

/** `увеличь на 100` and `прибавь 50` are said about something that is there; `ещё 50` and `добавь 50` may be new. */
export function changesWhatIsThere(tokens: readonly Token[]): boolean {
  return tokens.some(({ key }) => comparesAmounts(key) && !/^(?:еще|добавь(?:те)?)$/.test(key));
}

/** `50 к последней` is not fifty thousand: a word follows, and it is no currency. */
function cutTarget(tokens: readonly Token[]): Pick<Difference, "target"> & { readonly said: readonly Token[] } {
  const to = tokens.findIndex((token, index) => {
    const next = tokens[index + 1];
    return token.key === "к" && token.spaced && index > 0 && next?.kind === "word" && currencyWord(next) === null;
  });
  if (to === -1) return { said: tokens, target: [] };
  const end = tokens.findIndex((token, index) => index > to && token.kind !== "word");
  const stop = end === -1 ? tokens.length : end;
  return { said: [...tokens.slice(0, to), ...tokens.slice(stop)], target: tokens.slice(to + 1, stop) };
}

/** `последней`, `этой записи`, or nothing: the entry just written, and no name. */
export function pointsAtLatest(tokens: readonly Token[]): boolean {
  return tokens.every(
    (token) =>
      token.kind === "mark" ||
      SILENT.has(token.key) ||
      /^(?:последн|предыдущ|прошл|трат|запис|покупк|расход|операци)/.test(token.key),
  );
}
