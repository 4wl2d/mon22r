import { listCategories, listTransactions, type Mon22rDb } from "@mon22r/db";
import { type Transaction, totalsByCurrency } from "@mon22r/domain";

import { action } from "../callbacks.js";
import { entryCount, esc, screenButtons, screens } from "../copy.js";
import { localDay } from "../days.js";
import type { Actor, View } from "../view.js";
import { dayTitle } from "./labels.js";
import { mentions, wordsOf } from "./match.js";
import {
  type ButtonRow,
  button,
  clip,
  distinctEntries,
  entryText,
  flowLine,
  homeFirst,
  readNames,
  screen,
  title,
} from "./shared.js";

const PAGE = 10;
const PER_ROW = 5;

/** A page of entries, newest first, under the days they belong to. `skip` counts entries, a transfer as one. */
export function lastView(db: Mon22rDb, actor: Actor, skip: number, now: Date = new Date()): View {
  const start = Math.max(0, Math.trunc(skip) || 0);
  // A transfer takes two rows, and one entry more than the page tells whether there is anything older.
  const rows = listTransactions(db, actor.user.id, { limit: (start + PAGE + 1) * 2 });
  const entries = distinctEntries(rows);
  const page = entries.slice(start, start + PAGE);
  if (page.length === 0) {
    return start === 0 ? screen([[title(screens.lastTitle), screens.noEntriesYet]]) : lastView(db, actor, 0, now);
  }
  const older = entries.length > start + PAGE;
  return screen(
    [[title(screens.lastTitle)], numberedLines(db, actor, page, now)],
    [
      ...openButtons(page),
      [
        older ? button(screenButtons.older, action.last, [], String(start + PAGE)) : null,
        start > 0 ? button(screenButtons.newer, action.last, [], String(Math.max(0, start - PAGE))) : null,
      ],
    ],
  );
}

/** Entries whose note or category has every word of the query, in any grammatical form or only begun. */
export function findView(db: Mon22rDb, actor: Actor, query: string, now: Date = new Date()): View {
  const { user } = actor;
  const wanted = wordsOf(query);
  if (wanted.length === 0) return screen([[screens.findAsk]]);
  const isWanted = (value: string) => mentions(value, wanted, { prefix: true });
  const categories = new Set<string | null>(
    listCategories(db, user.id)
      .filter((category) => isWanted(category.name))
      .map((category) => category.id),
  );
  const found = distinctEntries(listTransactions(db, user.id)).filter(
    (entry) => categories.has(entry.categoryId) || isWanted(entry.description),
  );
  const shownQuery = clip(query);
  if (found.length === 0) {
    // One word cannot be made shorter.
    const advice = /\s/u.test(query.trim()) ? screens.tryOneWord : screens.seeLatest;
    return screen([[screens.findNothing(shownQuery), advice]]);
  }
  const newest = found.slice(0, PAGE);
  return screen(
    [
      [
        `<b>${screens.quoted(shownQuery)}</b> · ${entryCount(found.length)}`,
        ...homeFirst(totalsByCurrency(found), user).map(flowLine),
      ],
      numberedLines(db, actor, newest, now),
      found.length > PAGE ? [screens.findNewest(PAGE)] : [],
    ],
    openButtons(newest),
  );
}

/** Numbered lines with the day above the first entry of each. */
function numberedLines(db: Mon22rDb, actor: Actor, entries: readonly Transaction[], now: Date): readonly string[] {
  const { id, timeZone } = actor.user;
  const names = readNames(db, id);
  const today = localDay(now, timeZone);
  let above = "";
  return entries.flatMap((entry, index) => {
    const day = localDay(new Date(entry.occurredAt), timeZone);
    const line = `${index + 1}. ${entryText(db, names, entry)}`;
    if (day === above) return [line];
    above = day;
    return [esc(dayTitle(day, today)), line];
  });
}

/** One button for each number in the list. */
export function openButtons(entries: readonly Transaction[]): readonly ButtonRow[] {
  const all = entries.map((entry, index) => button(String(index + 1), action.openEntry, [entry.id]));
  return [all.slice(0, PER_ROW), all.slice(PER_ROW)];
}
