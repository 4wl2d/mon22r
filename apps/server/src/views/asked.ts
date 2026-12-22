import { listCategories, type Mon22rDb } from "@mon22r/db";
import type { Category, Transaction, User } from "@mon22r/domain";

import { action } from "../callbacks.js";
import { screens } from "../copy.js";
import { localDay } from "../days.js";
import { foodCategories } from "../guess.js";
import type { Period, QuestionPhrase } from "../intents.js";
import { capitalize, dateLabel, monthTitle, nearWeek, rangeLabel } from "./labels.js";
import { mentions, sameWords, wordsOf } from "./match.js";
import { button, clip, entryText, joinList, type Names } from "./shared.js";

/** What the answers to questions share: the entries that are meant, and how each of them is written. */

/** One way to understand what the question is about. */
type Topic = {
  /** The start of the answer, escaped. Empty when the question is about everything. */
  readonly label: string;
  readonly includes: (entry: Transaction) => boolean;
  /** Set for `кофе и такси`: each of them has a figure of its own. */
  readonly parts?: readonly Topic[];
};

/**
 * What the words may stand for, the most literal first: a category with that name, a word in the notes,
 * a category that has the word in its name, the categories of food for `еда`, several things at once. Empty when the
 * question names nothing.
 */
export function topicsOf(db: Mon22rDb, userId: string, question: QuestionPhrase): readonly Topic[] {
  const { subject } = question;
  const isSpent = question.about === "spent";
  const categories = listCategories(db, userId);
  const inCategory = (category: Category): Topic => ({
    label: (isSpent ? screens.onCategory : screens.aboutCategory)(clip(category.name)),
    includes: (entry) => entry.categoryId === category.id,
  });
  const named = categories.filter((item) => item.id === question.categoryId).map(inCategory);
  if (subject === null) return named;
  const wanted = wordsOf(subject);
  const isSalary = SALARY.test(subject);
  const said = subject.split(/,\s*|\s+и\s+/u).filter((part) => part !== "");
  const label = (isSpent ? screens.onSubject : screens.aboutSubject)(clip(subject));
  const food = foodCategories(subject, categories).map(inCategory);
  return [
    ...named,
    ...categories.filter((item) => sameWords(item.name, subject)).map(inCategory),
    {
      label,
      includes: ({ description }) => mentions(description, wanted) || (isSalary && SALARY.test(description)),
    },
    ...categories.filter((item) => mentions(item.name, wanted)).map(inCategory),
    ...(food.length < 2 ? food : [{ ...anyOf(food), label }]),
    ...(said.length < 2 ? [] : [together(said.map((part) => topicsOf(db, userId, { ...question, subject: part })))]),
  ];
}

/** Written in many ways and always the same thing. */
const SALARY = /^(?:зп|з\/п|зарплат\p{L}*|получк\p{L}*)$/iu;

function together(readings: readonly (readonly Topic[])[]): Topic {
  const parts = readings.map((topics): Topic => {
    const includes = (entry: Transaction) => topics.some((topic) => topic.includes(entry));
    return { label: topics[0]?.label ?? "", includes };
  });
  return anyOf(parts);
}

function anyOf(parts: readonly Topic[]): Topic {
  return {
    label: joinList(parts.map(({ label }) => label)),
    includes: (entry) => parts.some((part) => part.includes(entry)),
    parts,
  };
}

export function accountLabel(name: string, isSpent: boolean): string {
  return (isSpent ? screens.fromAccount : screens.toAccount)(name);
}

export function datedEntry(db: Mon22rDb, names: Names, entry: Transaction, user: User, today: string): string {
  return `${dateLabel(localDay(new Date(entry.occurredAt), user.timeZone), today)} · ${entryText(db, names, entry)}`;
}

/** Opens the screen of the period the answer is about, when there is one. */
export function periodButton(period: Period, today: string) {
  switch (period.unit) {
    case "day":
      return button(capitalize(dateLabel(period.from, today)), action.day, [], period.from);
    case "week":
      return button(
        nearWeek(period.from, today) ?? rangeLabel(period.from, period.to, today),
        action.week,
        [],
        period.from,
      );
    case "month": {
      const month = { year: Number(period.from.slice(0, 4)), month: Number(period.from.slice(5, 7)) };
      return button(capitalize(monthTitle(month, today)), action.month, [], period.from.slice(0, 7));
    }
    default:
      return null;
  }
}
