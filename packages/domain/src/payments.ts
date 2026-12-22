import type { RegularPayment } from "./budget.js";
import type { CalendarMonth } from "./month.js";
import { noteKey } from "./notes.js";
import type { Transaction } from "./transactions.js";

/** How far a bill may be from the usual one and still be the same thing told with other words around it. */
const CLOSE = 0.15;
/** Bills for power and water differ from month to month, but not more than this many times. */
const NEAR = 3;

export type PaymentMatch<Line> = {
  readonly line: Line;
  /** False when the expense only may be this payment, so the person has to say. */
  readonly sure: boolean;
};

/**
 * The payment an expense is, told in the person's own words: `оплата аренды`, `аренда квартиры` and `перевёл
 * хозяйке за аренду` are the payment `аренда` when the amount is about the same. Bills differ, so with nothing
 * else in the note the amount may differ more, and under the very name it may be any. An expense of another
 * amount, or of exactly this amount under other words, only may be the payment.
 */
export function matchExpenseToPayment<Line extends { readonly payment: RegularPayment }>(
  lines: readonly Line[],
  expense: Pick<Transaction, "description" | "amountMinor" | "currency" | "categoryId">,
): PaymentMatch<Line> | null {
  const note = tellingWords(expense.description);
  let best: (PaymentMatch<Line> & { readonly rank: readonly number[] }) | null = null;
  for (const line of lines) {
    const { payment } = line;
    if (payment.currency !== expense.currency) continue;
    const name = tellingWords(payment.name);
    const shared = name.filter((word) => note.some((other) => isSameWord(word, other))).length;
    const isWhole = shared === name.length;
    const isSame = isWhole && note.length === name.length;
    const diff = Math.abs(expense.amountMinor - payment.amountMinor);
    const isNear =
      expense.amountMinor * NEAR >= payment.amountMinor && expense.amountMinor <= payment.amountMinor * NEAR;
    // `продукты 2500` is not the internet for 2500.
    const isAkin = expense.categoryId === null || expense.categoryId === payment.categoryId;
    const sure =
      noteKey(expense.description) === noteKey(payment.name) ||
      (isWhole && (diff <= payment.amountMinor * CLOSE || (isSame && isNear)));
    const maybe = isSame || (isNear && (isWhole || (isAkin && (shared > 0 || diff === 0))));
    if (!sure && !maybe) continue;
    const rank = [Number(sure), Number(isSame), shared, -diff];
    if (best === null || isHigher(rank, best.rank)) best = { line, sure, rank };
  }
  return best === null ? null : { line: best.line, sure: best.sure };
}

/** True when a note has all the words that name a payment or an income, in whatever form. */
export function tellsOf(note: string, name: string): boolean {
  const words = tellingWords(note);
  return tellingWords(name).every((word) => words.some((other) => isSameWord(word, other)));
}

const MONTHS = "январ феврал март апрел ма июн июл август сентябр октябр ноябр декабр".split(" ");

/** The month a note names, `аренда за декабрь`: the one nearest to the month the expense is in. */
export function monthNamed(note: string, near: CalendarMonth): CalendarMonth | null {
  const named = wordsOf(note)
    .map(monthOf)
    .find((month) => month !== 0);
  if (named === undefined) return null;
  const index = near.year * 12 + near.month - 1 + ((named - near.month + 18) % 12) - 6;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

function monthOf(word: string): number {
  const isForm = (stem: string) => word.startsWith(stem) && /^(?:[ьйяюеау]|[ео]м)?$/.test(word.slice(stem.length));
  return MONTHS.findIndex(isForm) + 1;
}

/** `оплата`, `платёж`, `перевёл`, `подписка на`, `возврат за`: they say that something is paid, not what. */
const PAYING =
  /^(?:(?:о|за|у|вы)?плат(?!ь|о[кч]|к)|(?:о|за)?плач|перев[ое][дл]|взнос|возврат|подписк|счет[ауе]?$|ежемесячн|регулярн|месяц)/;
const LINKS = /^(?:за|по|на|во?|со?|от|до|для|из|и)$/;

/** The words that say what was paid for. All of them when there would be none left. */
function tellingWords(value: string): readonly string[] {
  const words = wordsOf(value);
  const telling = words.filter((word) => !PAYING.test(word) && !LINKS.test(word) && monthOf(word) === 0);
  return telling.length === 0 ? words : telling;
}

function wordsOf(value: string): readonly string[] {
  return (
    value
      .toLowerCase()
      .replaceAll("ё", "е")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

const ENDING = /^(?:[аеиоуыэюяьй]{1,2}(?:[мхвйью]|ми|го|му)?)?$/;

/** `аренда`, `аренды` and `арендой` are one word, and so are `кредит` and `кредиту`. `кредитка` is another. */
function isSameWord(left: string, right: string): boolean {
  if (left === right) return true;
  let shared = 0;
  while (shared < left.length && left[shared] === right[shared]) shared += 1;
  // `кредитов` and `кредитом` share a part of their endings too.
  for (let stem = shared; stem >= 2 && stem >= shared - 2; stem -= 1) {
    if (ENDING.test(left.slice(stem)) && ENDING.test(right.slice(stem))) return true;
  }
  return false;
}

function isHigher(left: readonly number[], right: readonly number[]): boolean {
  const at = left.findIndex((value, index) => value !== right[index]);
  return at !== -1 && (left[at] ?? 0) > (right[at] ?? 0);
}
