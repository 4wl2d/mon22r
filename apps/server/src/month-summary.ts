import type { Mon22rDb } from "@mon22r/db";
import type { CalendarMonth, User } from "@mon22r/domain";

import { monthLabel, screens, text } from "./copy.js";
import { formatMinor, formatMoney } from "./format.js";
import { buildMonthView } from "./month-view.js";
import { capitalize } from "./views/labels.js";
import { homeFirst, readNames, title, topCategories } from "./views/shared.js";

/**
 * Month summary for the chat, as Telegram HTML: per currency the totals and the largest categories,
 * then the estimate in the home currency. The home currency comes first.
 */
export function monthSummary(db: Mon22rDb, user: User, month: CalendarMonth): string {
  const view = buildMonthView(db, user, month);
  const heading = title(capitalize(monthLabel(month.year, month.month)));
  if (view.totalsByCurrency.length === 0) return `${heading}\n${text.monthEmpty}`;
  const names = readNames(db, user.id);
  const blocks: string[] = [];
  for (const totals of homeFirst(view.totalsByCurrency, user)) {
    const flows: string[] = [];
    if (totals.expenseMinor !== 0) flows.push(screens.expenses(formatMinor(totals.expenseMinor, totals.currency)));
    if (totals.incomeMinor !== 0) flows.push(screens.incomes(formatMinor(totals.incomeMinor, totals.currency)));
    const head = [`<b>${totals.currency}</b>`, ...flows].join(" · ");
    blocks.push([head, ...topCategories(view.categorySpend, totals.currency, names)].join("\n"));
  }
  const estimate = view.estimateInHomeCurrency;
  if (estimate?.usedConversion) {
    const sum = `${estimate.minor > 0 ? "+" : ""}${formatMoney(estimate.minor, estimate.currency)}`;
    blocks.push(screens.estimate(screens.monthResult, sum, estimate.asOf));
  }
  return [heading, ...blocks].join("\n\n");
}
