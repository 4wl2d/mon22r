import { listCategories, listCategoryLimits, listTransactions, type Mon22rDb } from "@mon22r/db";
import {
  type CurrencyTotals,
  monthContaining,
  spendByCategory,
  type Transaction,
  totalsByCurrency,
} from "@mon22r/domain";

import { entryCount, screens } from "../copy.js";
import { dayRange, daysBetween, localDay, monthDays } from "../days.js";
import { formatMoney } from "../format.js";
import { foodCategories } from "../guess.js";
import type { Period, QuestionPhrase } from "../intents.js";
import type { Actor, View } from "../view.js";
import {
  type AccountBalance,
  accountBlocks,
  accountsView,
  currencySums,
  readBalances,
  wholeEstimate,
} from "./accounts.js";
import { accountLabel, datedEntry, periodButton, topicsOf } from "./asked.js";
import { limitBar, limitsView, limitText, readLimitUse } from "./budget.js";
import { capitalize, whenLabel } from "./labels.js";
import { isReturn, listAnswer } from "./listed.js";
import { mentions, sameWords, wordsOf } from "./match.js";
import { clip, estimateLine, homeFirst, joinList, readNames, screen, topCategories } from "./shared.js";

/** Enough to see that the right entries were counted. */
const EXAMPLES = 5;

/** The answer to a question in words: the figure first, then what it is made of. */
export function answerView(db: Mon22rDb, actor: Actor, question: QuestionPhrase, now: Date): View {
  // `все записи за октябрь` have no single figure.
  const list = question.list ?? (question.about === "moved" ? ({ by: "latest" } as const) : undefined);
  if (list !== undefined) return listAnswer(db, actor, { ...question, list }, now);
  switch (question.about) {
    case "balance":
      return balanceAnswer(db, actor, question);
    case "limit":
      return limitAnswer(db, actor, question, now);
    default:
      return movementAnswer(db, actor, question, now);
  }
}

/**
 * What a number alone sets right after this answer: the balance or the limit the bot has just told how to set. Null
 * when it has told what there is.
 */
export function wantedFigure(db: Mon22rDb, actor: Actor, question: QuestionPhrase, now: Date): string | null {
  if (question.list !== undefined) return null;
  if (question.about === "limit") {
    const { name, uses } = askedLimit(db, actor, question, now);
    // Without any limits the screen tells how to set one, and a number alone still names no category.
    if (name === null) return listCategoryLimits(db, actor.user.id).length === 0 ? "лимит" : null;
    return uses.length > 0 ? null : `лимит ${name}`;
  }
  if (question.about !== "balance") return null;
  const asked = askedBalances(readBalances(db, actor.user.id), question);
  // `остаток сбер` with no such account: the bot offers to add it.
  if (asked.length === 0 && question.subject !== null) return `остаток ${question.subject}`;
  const [unknown, more] = asked.filter(({ minor }) => minor === null);
  if (unknown === undefined) return null;
  return more === undefined ? `остаток ${unknown.account.name}` : "остаток";
}

/** The verb of the answer, what to say when there is nothing, and how such an entry is added. */
const WAYS = {
  spent: { did: screens.spent, nothing: screens.noExpenses, howToAdd: screens.howToAdd },
  received: { did: screens.received, nothing: screens.noIncomes, howToAdd: screens.howToAddIncome },
  returned: { did: screens.returned, nothing: screens.noReturns, howToAdd: screens.howToAddRefund },
} as const;

function movementAnswer(db: Mon22rDb, actor: Actor, question: QuestionPhrase, now: Date): View {
  const { user } = actor;
  const isSpent = question.about === "spent";
  const way = WAYS[question.about === "received" || question.about === "returned" ? question.about : "spent"];
  const today = localDay(now, user.timeZone);
  const period: Period = question.period ?? { unit: "month", ...monthDays(monthContaining(now, user.timeZone)) };
  const read = (range?: ReturnType<typeof dayRange>) =>
    listTransactions(db, user.id, { kinds: KINDS[question.about], accountId: question.accountId, ...range }).filter(
      (entry) => question.about !== "returned" || isReturn(entry),
    );
  const rows = read(dayRange(period.from, period.to, user.timeZone));
  const topics = topicsOf(db, user.id, question);
  // The most literal reading that has entries wins; without any, the first one names what was not found.
  const topic = topics.find((item) => rows.some(item.includes)) ?? topics[0];
  const found = topic === undefined ? rows : rows.filter(topic.includes);
  const names = readNames(db, user.id);
  const account = question.accountId === undefined ? "" : accountLabel(names.account(question.accountId), isSpent);
  const about = [topic?.label ?? "", account, whenLabel(period, today)].filter((part) => part !== "").join(" ");
  const buttons = [[periodButton(period, today)]];

  if (found.length === 0) {
    const nothing = `${capitalize(about)} ${way.nothing}`;
    const isAsked = (entry: Transaction) => topics.length === 0 || topics.some((item) => item.includes(entry));
    const latest = read().find(isAsked);
    const hint =
      latest !== undefined
        ? screens.latestMatch(datedEntry(db, names, latest, user, today))
        : question.subject === null
          ? way.howToAdd
          : screens.tryFinding(clip(question.subject));
    return screen([[nothing], [hint]], buttons);
  }

  // A refund counts as less spending, so what came back is the income and that together.
  const amountOf = ({ incomeMinor, expenseMinor }: CurrencyTotals) =>
    isSpent ? expenseMinor : question.about === "returned" ? incomeMinor - expenseMinor : incomeMinor;
  const totalsOf = (entries: readonly Transaction[]) => homeFirst(totalsByCurrency(entries), user);
  const sumOf = (entries: readonly Transaction[]) =>
    joinList(totalsOf(entries).map((row) => `<b>${formatMoney(amountOf(row), row.currency)}</b>`));
  const totals = totalsOf(found);
  const days = Math.min(daysBetween(period.from, period.to), daysBetween(period.from, today)) + 1;
  const isPerDay = question.perDay === true && days > 1;
  const perDay = () => totals.map((row) => formatMoney(Math.round(amountOf(row) / days), row.currency));
  const isEverything = topic === undefined || topic.label === "";
  return screen(
    [
      [
        `${capitalize(about)} ${way.did} ${sumOf(found)} · ${entryCount(found.length)}`,
        ...estimateLine(
          db,
          user,
          totals.map((row) => ({ minor: amountOf(row), currency: row.currency })),
        ),
        ...(isPerDay ? [screens.perDay(joinList(perDay()))] : []),
        // `на кофе и такси`: each has a figure of its own.
        ...(topic?.parts ?? []).map(({ label, includes }) => {
          const part = found.filter(includes);
          return `${capitalize(label)}: ${part.length === 0 ? screens.none : sumOf(part)}`;
        }),
      ],
      isEverything && isSpent
        ? totals.flatMap((row) => topCategories(spendByCategory(found), row.currency, names))
        : [
            ...found.slice(0, EXAMPLES).map((entry) => datedEntry(db, names, entry, user, today)),
            ...(found.length > EXAMPLES ? [screens.more(found.length - EXAMPLES)] : []),
          ],
    ],
    buttons,
  );
}

const KINDS: Readonly<Record<QuestionPhrase["about"], readonly Transaction["kind"][]>> = {
  spent: ["expense", "refund"],
  received: ["income"],
  returned: ["income", "refund"],
  moved: [],
  balance: [],
  limit: [],
};

function balanceAnswer(db: Mon22rDb, actor: Actor, question: QuestionPhrase): View {
  const { user } = actor;
  const { subject, accountId } = question;
  const balances = readBalances(db, user.id);
  if (balances.length === 0) return accountsView(db, actor);
  const hintFor = (items: readonly AccountBalance[]) => {
    const unknown = items.find((item) => item.minor === null);
    return unknown === undefined ? [] : [screens.balanceHint(clip(unknown.account.name))];
  };
  if (accountId === undefined && subject === null) {
    const sums = currencySums(balances, user).map((row) => `<b>${formatMoney(row.minor, row.currency)}</b>`);
    return screen([
      [
        sums.length === 0 ? screens.balancesUnknown : screens.nowThereIs(joinList(sums)),
        ...(sums.length > 0 && balances.some(({ minor }) => minor === null) ? [screens.partOfBalances] : []),
        ...wholeEstimate(db, user, balances),
      ],
      ...accountBlocks(db, actor, balances),
      hintFor(balances),
    ]);
  }
  const asked = askedBalances(balances, question);
  if (asked.length === 0) {
    return screen([[screens.noSuchAccount(clip(subject ?? ""))], ...accountBlocks(db, actor, balances)]);
  }
  return screen([
    asked.map(({ account, minor }) =>
      screens.accountHolds(clip(account.name), minor === null ? null : formatMoney(minor, account.currency)),
    ),
    hintFor(asked),
  ]);
}

/** The accounts a question is about: all of them when it names none. */
function askedBalances(
  balances: readonly AccountBalance[],
  { subject, accountId }: QuestionPhrase,
): readonly AccountBalance[] {
  if (accountId !== undefined) return balances.filter(({ account }) => account.id === accountId);
  return subject === null ? balances : balances.filter(({ account }) => mentions(account.name, wordsOf(subject)));
}

function limitAnswer(db: Mon22rDb, actor: Actor, question: QuestionPhrase, now: Date): View {
  const { name, example, uses } = askedLimit(db, actor, question, now);
  if (name === null) return limitsView(db, actor, now);
  if (uses.length === 0) return screen([[screens.noSuchLimit(clip(name), clip(example))]]);
  return screen([uses.flatMap((use) => [`<b>${limitText(use)}</b>`, limitBar(use)])]);
}

/**
 * The category a question about a limit names, and its limits. Without a name it is about all of them, and `еда` is
 * about the categories of food. `example` is a category to set a limit for.
 */
function askedLimit(db: Mon22rDb, { user }: Actor, { subject, categoryId }: QuestionPhrase, now: Date) {
  if (subject === null && categoryId === undefined) return { name: null, example: "", uses: [] };
  const categories = listCategories(db, user.id);
  const category =
    categories.find((item) => item.id === categoryId) ??
    categories.find((item) => sameWords(item.name, subject ?? "")) ??
    categories.find((item) => mentions(item.name, wordsOf(subject ?? "")));
  const meant = category === undefined ? foodCategories(subject ?? "", categories) : [category];
  const uses = readLimitUse(db, user, monthContaining(now, user.timeZone)).filter(({ limit }) =>
    meant.some(({ id }) => id === limit.categoryId),
  );
  const name = category?.name ?? subject ?? "";
  return { name, example: meant[0]?.name ?? name, uses };
}
