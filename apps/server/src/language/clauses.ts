import { isPersonFrom } from "./forms.js";
import type { Token } from "./tokens.js";
import { GIVING_VERBS, INCOME_NOUNS, INCOME_VERBS, isPastVerb, isSpendingVerb, PAYERS, surelySpends } from "./words.js";

/** What a sentence tells one after another: `зарплата пришла`, `купила сапоги 7800`. */
export type Clause = readonly Token[];

const ENDS = /^[,.;:!()-]$/;
const JOINS = /^(?:и|а|но)$/;
/** Between a conjunction and its verb: `и потом отдал`, `и я купил`. */
const BETWEEN = /^(?:я|мы|потом|сразу|затем|тут|там|еще|уже|тоже|сегодня|вчера)$/;
/** Past forms without a vowel before their ending. */
const IRREGULAR =
  /^(?:(?:по|за|у|до|вы|пере|про)?ш(?:ла|ли|ло)|(?:при|у|от|до|за|под)?вез(?:ла|ли)?|(?:при|у|от|за|вы|пере)нес(?:ла|ли)?|помог(?:ла|ли)?)$/;

export function isVerb(token: Token): boolean {
  const { key } = token;
  if (isSpendingVerb(key) || INCOME_VERBS.has(key) || GIVING_VERBS.has(key) || IRREGULAR.test(key)) return true;
  // `у Коли` only looks like one.
  return isPastVerb(key) && !isPersonFrom(token);
}

/**
 * Cuts at marks, at `и` before a verb, and before a verb of money that follows another verb without any mark:
 * `зарплата пришла купила сапоги 7800`. The marks and the conjunctions stay with the clause they begin.
 */
export function clausesOf(tokens: readonly Token[]): readonly Clause[] {
  const clauses: Token[][] = [[]];
  for (const [index, token] of tokens.entries()) {
    const last = clauses.at(-1) ?? [];
    if (last.length > 0 && begins(tokens, index, last)) clauses.push([token]);
    else last.push(token);
  }
  return clauses;
}

function begins(tokens: readonly Token[], index: number, before: Clause): boolean {
  const token = tokens[index];
  if (token === undefined || before.every((other) => other.kind === "mark" || JOINS.test(other.key))) return false;
  if (token.kind === "mark" && ENDS.test(token.key)) return true;
  if (JOINS.test(token.key)) {
    let next = index + 1;
    while (BETWEEN.test(tokens[next]?.key ?? "")) next += 1;
    const verb = tokens[next];
    return verb !== undefined && isVerb(verb);
  }
  const moves = surelySpends(token.key) || GIVING_VERBS.has(token.key) || /^снял[аи]?$/.test(token.key);
  if (!moves) return false;
  if (before.some(isVerb)) return true;
  // `зарплата купил сапоги` is two clauses, while `зарплату потратил` and `кэшбэк потратил` tell what was spent.
  const [pay] = before.filter((other) => INCOME_NOUNS.has(other.key) && !PAYERS.test(other.key));
  const isPriced = before.some((other) => other.kind === "number");
  return pay !== undefined && !/[ую]$/.test(pay.key) && (isPriced || /[ая]$/.test(pay.key));
}
