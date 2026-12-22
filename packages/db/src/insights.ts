import { type Account, assertUserId, LedgerError, noteKey } from "@mon22r/domain";
import { and, desc, eq, gte, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";

import type { Mon22rDb } from "./client.js";
import { enteredBy, getAccount, updateAccount } from "./repository.js";
import { accounts, importExternalKeys, transactions } from "./schema.js";

const USE_WINDOW_MS = 90 * 86_400_000;

export type AccountTotals = {
  /** Everything in minus everything out, in the account's own currency. */
  readonly netMinor: number;
  readonly entries: number;
};

/** What moved through each account. Accounts without entries are absent. */
export function accountTotals(db: Mon22rDb, userId: string): ReadonlyMap<string, AccountTotals> {
  const owner = assertUserId(userId);
  const rows = db.orm
    .select({
      accountId: transactions.accountId,
      netMinor: sql<number>`sum(CASE ${transactions.direction} WHEN 'inflow' THEN ${transactions.amountMinor} ELSE -${transactions.amountMinor} END)`,
      entries: sql<number>`count(*)`,
    })
    .from(transactions)
    .where(eq(transactions.userId, owner))
    .groupBy(transactions.accountId)
    .all();
  return new Map(rows.map((row) => [row.accountId, { netMinor: row.netMinor, entries: row.entries }]));
}

/** What the account holds now. Null until somebody stated a balance for it. */
export function balanceOf(account: Account, totals: ReadonlyMap<string, AccountTotals>): number | null {
  if (account.openingMinor === null) return null;
  return account.openingMinor + (totals.get(account.id)?.netMinor ?? 0);
}

/**
 * States what the account holds right now. Entries stay as they are: the difference goes into the opening
 * balance, so later entries keep moving the figure. Null stops showing a balance.
 */
export function setAccountBalance(
  db: Mon22rDb,
  userId: string,
  accountId: string,
  balanceMinor: number | null,
): Account {
  const owner = assertUserId(userId);
  const apply = db.sqlite.transaction(() => {
    if (balanceMinor === null) return updateAccount(db, owner, accountId, { openingMinor: null });
    if (!Number.isSafeInteger(balanceMinor)) {
      throw new LedgerError("invalid_amount", "Balance must be a safe integer");
    }
    if (getAccount(db, owner, accountId) === null) {
      throw new LedgerError("account_not_found", "Account was not found for this user");
    }
    const net = accountTotals(db, owner).get(accountId)?.netMinor ?? 0;
    return updateAccount(db, owner, accountId, { openingMinor: balanceMinor - net });
  });
  return apply();
}

export type FrequentEntry = {
  readonly description: string;
  readonly kind: "expense" | "income";
  readonly amountMinor: number;
  readonly currency: string;
  readonly categoryId: string | null;
  readonly accountId: string;
  readonly uses: number;
};

/**
 * What this person writes most, with the amount, category and account of the latest such entry.
 * Only entries typed by hand count, over the last 90 days.
 */
export function listFrequentEntries(
  db: Mon22rDb,
  userId: string,
  options: { readonly authorId?: number; readonly limit: number; readonly minUses?: number; readonly now?: Date },
): readonly FrequentEntry[] {
  const owner = assertUserId(userId);
  const since = new Date((options.now ?? new Date()).getTime() - USE_WINDOW_MS).toISOString();
  const rows = db.orm
    .select({
      noteKey: transactions.noteKey,
      description: transactions.description,
      kind: transactions.kind,
      amountMinor: transactions.amountMinor,
      currency: transactions.currency,
      categoryId: transactions.categoryId,
      accountId: transactions.accountId,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(importExternalKeys, eq(importExternalKeys.transactionId, transactions.id))
    .where(
      and(
        eq(transactions.userId, owner),
        inArray(transactions.kind, ["expense", "income"]),
        ne(transactions.noteKey, ""),
        gte(transactions.createdAt, since),
        eq(accounts.archived, 0),
        isNull(importExternalKeys.id),
        options.authorId === undefined ? undefined : enteredBy(owner, options.authorId),
      ),
    )
    .orderBy(desc(transactions.createdAt), desc(sql`${transactions}.rowid`))
    .all();
  const groups = new Map<string, FrequentEntry>();
  for (const { noteKey: key, ...row } of rows) {
    const kind = row.kind === "income" ? "income" : "expense";
    const group = `${kind}:${key}`;
    const latest = groups.get(group);
    groups.set(group, latest === undefined ? { ...row, kind, uses: 1 } : { ...latest, uses: latest.uses + 1 });
  }
  return [...groups.values()]
    .filter((entry) => entry.uses >= (options.minUses ?? 2))
    .sort((left, right) => right.uses - left.uses)
    .slice(0, options.limit);
}

/** Different amounts last written with this note, newest first. */
export function listRecentAmounts(
  db: Mon22rDb,
  userId: string,
  note: string,
  limit: number,
): readonly { readonly amountMinor: number; readonly currency: string }[] {
  const owner = assertUserId(userId);
  const key = noteKey(note);
  if (key.length === 0) return [];
  const rows = db.orm
    .select({ amountMinor: transactions.amountMinor, currency: transactions.currency })
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, owner),
        eq(transactions.noteKey, key),
        inArray(transactions.kind, ["expense", "income"]),
      ),
    )
    .orderBy(desc(transactions.createdAt), desc(sql`${transactions}.rowid`))
    .limit(50)
    .all();
  const seen = new Set<string>();
  return rows
    .filter((row) => {
      const id = `${row.amountMinor}:${row.currency}`;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .slice(0, limit);
}

/** Notes that were filed under a category, newest first, one line per note. Used to guess for a similar note. */
export function listCategorizedNotes(
  db: Mon22rDb,
  userId: string,
  limit = 500,
): readonly { readonly noteKey: string; readonly categoryId: string }[] {
  const owner = assertUserId(userId);
  const rows = db.orm
    .select({ noteKey: transactions.noteKey, categoryId: transactions.categoryId })
    .from(transactions)
    .where(and(eq(transactions.userId, owner), isNotNull(transactions.categoryId), ne(transactions.noteKey, "")))
    .orderBy(desc(transactions.createdAt), desc(sql`${transactions}.rowid`))
    .limit(limit)
    .all();
  const latest = new Map<string, string>();
  for (const row of rows) {
    if (row.categoryId !== null && !latest.has(row.noteKey)) latest.set(row.noteKey, row.categoryId);
  }
  return [...latest].map(([key, categoryId]) => ({ noteKey: key, categoryId }));
}
