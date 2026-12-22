import { joinTokens, type Token } from "./tokens.js";
import { isSpendingVerb, wordSet } from "./words.js";

/**
 * Taking a whole entry back: an order (`удали`), a word for an entry that is not needed (`дубль`), or a statement that
 * nothing happened (`этого не было`, `я это не покупал`, `записал два раза`).
 */

const ORDER = /^(?:удали(?:ть|те)?|убери(?:те)?|убрать|отмени(?:ть|те)?|отмена|сотри(?:те)?|стереть|вычеркни(?:те)?)$/;
const NEEDLESS =
  /^(?:лишн(?:ее|яя|ий)|дубл(?:ь|икат)|повтор|задвоил(?:ось|ась|и|а)?|передумал[аи]?|отбой|забудь(?:те)?|забей|отменил(?:и|а|ось|ась|ся)?|отменен[ао]?|сорвал(?:ось|ась|ся))$/;
const MISTAKE = /^(?:ошиб(?:ка|очка|ся|лась)|случайно)$/;
/** After `не`: it was not bought, or it is not to be written down. */
const NOT_DONE =
  /^(?:надо|нужно|было|(?:покупа|бра|заказыва|трати|плати|ходи|езди|е|пи)л[аи]?|(?:записывай|считай|учитывай|пиши|вноси|добавляй)(?:те)?)$/;
const TWICE = /^(?:запис|внес|добав|отправ|ввел|ввод|вбил)/;
/** Words for the entry itself, and those that change nothing about the request. */
const SILENT = wordSet(
  "это эту этот эти этого такого ее его их все всю я мы мне нам нет ой упс не надо нужно да и а было просто лучше",
  "хотя ладно стоп блин черт пока",
  "запись записи трату траты расход доход операцию операция покупку покупка покупки заказ заказа брони бронь платеж поездку поездка",
  "последнюю последнее последний совсем полностью уже обратно пожалуйста плиз плз пж пжл спасибо спс",
);

export type Removal = {
  /** What else is said. */
  readonly rest: readonly Token[];
  /** The word that asks for it, when that stands before the rest. */
  readonly opening: string | null;
  /** The same after the rest. */
  readonly closing: string | null;
};

/**
 * What is left of a request to take an entry back: nothing for `удали это`, `кофе 350` for `кофе 350 удали`.
 * Null when it is no such request.
 */
export function removalIn(tokens: readonly Token[]): Removal | null {
  const said = tokens.filter((token) => token.kind === "word" || token.kind === "number");
  const taken = said.map((_, index) => lengthAt(said, index));
  const covered = said.map((_, index) => taken.some((length, start) => start <= index && index < start + length));
  if (!covered.includes(true)) return null;
  const isLeft = (token: Token, index: number) => !covered[index] && !SILENT.has(token.key) && !MISTAKE.test(token.key);
  const rest = said.filter(isLeft);
  const [first, last] = [said.findIndex(isLeft), said.map(isLeft).lastIndexOf(true)];
  const [start, end] = [covered.indexOf(true), covered.lastIndexOf(true)];
  return {
    rest,
    opening: start < first ? (said[start]?.key ?? null) : null,
    closing: end > last ? (said[end]?.key ?? null) : null,
  };
}

/** `удали`, but not `отмена`: that may be what was paid for. */
export function isRemovalOrder(key: string): boolean {
  return ORDER.test(key) && key !== "отмена";
}

/** `не записывай`: said about something that is not written yet. */
export function saysNotToWrite(words: readonly Token[]): boolean {
  const said = words.filter(({ kind }) => kind === "word");
  return said[0]?.key === "не" && /^(?:записывай|пиши|вноси|добавляй|считай|учитывай)(?:те)?$/.test(said[1]?.key ?? "");
}

const STOP =
  /^(?:(?:удали|убери|сними|отмени|отключи|выключи|останови|прекрати|заверши)(?:ть|те)?|убрать|снять|перестань(?:те)?|не)$/;
const EACH_MONTH = /^(?:регулярн|ежемесячн|ожидаем|напомина|план[аыу]?$|жд[уи](?:те)?$|ждем$|ожидаю$|плачу$|платим$)/;
const CALLED_SO = /^(?:платеж|подписк|списани|доход)/;
const AROUND_PLAN = wordSet(
  "я мы мне нам больше теперь уже за на про об о из от по пожалуйста плиз давай ладно каждый месяц",
);

/**
 * What should no longer come back every month: `аренда` in `удали регулярный платёж аренда` and in `больше не плачу за
 * аренду`, and an empty name for `удали подписки`. `isSure` when no entry can be meant. Null for any other text.
 */
export function endOfPlan(tokens: readonly Token[]): { readonly name: string; readonly isSure: boolean } | null {
  if (tokens.some(({ kind, key }) => kind === "number" || key === "?")) return null;
  const words = tokens.filter(({ kind }) => kind === "word");
  const start = words.findIndex(({ key }) => !AROUND_PLAN.has(key));
  const said = words.slice(start + 1).filter(({ key }) => !AROUND_PLAN.has(key));
  const order = words[start]?.key ?? "";
  const isSure = said.some(({ key }) => EACH_MONTH.test(key));
  // `не купил кофе` is about today.
  if (!STOP.test(order) || (order === "не" && !EACH_MONTH.test(said[0]?.key ?? ""))) return null;
  const name = said.filter(({ key }) => !EACH_MONTH.test(key) && !CALLED_SO.test(key));
  if (name.every(({ key }) => /^(?:все|вс[юе]х?|эт\S+|мо\S+)$/.test(key))) {
    // `подписка 999` may have been written a minute ago.
    const isAny = said.some(({ key }) => /^(?:регулярн|ежемесячн|ожидаем|подписк|план)/.test(key));
    return isAny ? { name: "", isSure } : null;
  }
  return { name: joinTokens(name), isSure };
}

/** `ошибка`, `случайно`, and nothing else. */
export function isMistake(words: readonly Token[]): boolean {
  return words.length > 0 && words.every((token) => MISTAKE.test(token.key));
}

/** How many words from here say that the entry should go. */
function lengthAt(said: readonly Token[], index: number): number {
  const [key = "", next = "", third = ""] = said.slice(index, index + 3).map((token) => token.key);
  if (ORDER.test(key) || NEEDLESS.test(key)) return 1;
  if (key === "не" && (NOT_DONE.test(next) || isSpendingVerb(next))) return 2;
  // `записал два раза`, `дважды записал`.
  if (TWICE.test(key)) return timesAt(next, third) === 0 ? 0 : 1 + timesAt(next, third);
  const times = timesAt(key, next);
  return times > 0 && TWICE.test(said[index + times]?.key ?? "") ? times + 1 : 0;
}

function timesAt(key: string, next: string): number {
  if (key === "дважды") return 1;
  return /^(?:2|два)$/.test(key) && next === "раза" ? 2 : 0;
}

/** `вернул`, `вернула в магазин`: the money came back, and nothing says whether the entry should go. */
export function saysReturned(words: readonly Token[]): boolean {
  return (
    words.some((token) => /^верну(?:л[аио]?|л[аио]?сь|лся)$/.test(token.key)) &&
    words.every((token) => /^верну/.test(token.key) || SILENT.has(token.key) || RETURNED_WHAT.has(token.key))
  );
}
const RETURNED_WHAT = wordSet(
  "в на за с деньги денег товар товары вещь вещи магазин магазине карту часть часть частично",
);
