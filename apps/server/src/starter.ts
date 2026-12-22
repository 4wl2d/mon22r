import { createAccount, createCategory, listAccounts, listCategories, type Mon22rDb } from "@mon22r/db";
import { noteKey, type User } from "@mon22r/domain";

import { STARTER_ACCOUNTS, STARTER_CATEGORIES } from "./onboarding.js";

/**
 * Something to begin with: two accounts, and everyday categories the bot can file entries under by itself.
 * Names that are there already are left alone, and so are the categories of a ledger that has any.
 */
export function createStarterSet(db: Mon22rDb, user: User): void {
  const names = new Set(listAccounts(db, user.id).map((account) => noteKey(account.name)));
  const started = Date.now();
  const apply = db.sqlite.transaction(() => {
    STARTER_ACCOUNTS.forEach((name, index) => {
      if (names.has(noteKey(name))) return;
      const createdAt = new Date(started + index).toISOString();
      createAccount(db, user.id, { name, currency: user.homeCurrency, createdAt });
    });
    if (listCategories(db, user.id).length > 0) return;
    for (const name of STARTER_CATEGORIES) createCategory(db, user.id, { name });
  });
  apply();
}
