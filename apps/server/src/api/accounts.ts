import {
  type AccountTotals,
  accountTotals,
  balanceOf,
  createAccount,
  createCategory,
  deleteAccount,
  deleteCategory,
  listAccounts,
  listCategories,
  type Mon22rDb,
  readDefaultAccountId,
  renameCategory,
  setAccountBalance,
  updateAccount,
} from "@mon22r/db";
import type { Account } from "@mon22r/domain";

import {
  nullable,
  optional,
  readBalance,
  readBody,
  readBoolean,
  readCurrency,
  readId,
  readText,
  readUuid,
  requireChange,
} from "./body.js";
import { type Api, type ApiDeps, actorOf } from "./context.js";
import { withChosenId } from "./errors.js";

export type AccountRow = Account & {
  /** What the account holds now. Null until somebody states a balance. */
  readonly balanceMinor: number | null;
  readonly entries: number;
};

export function accountRows(db: Mon22rDb, userId: string): readonly AccountRow[] {
  const totals = accountTotals(db, userId);
  return listAccounts(db, userId).map((account) => toRow(account, totals));
}

export function registerAccounts(app: Api, deps: ApiDeps): void {
  const { db, now } = deps;

  app.post("/api/accounts", async (c) => {
    const body = await readBody(c);
    const { user } = actorOf(deps, c);
    const input = {
      id: optional(body, "id", readUuid),
      name: readText(body, "name"),
      currency: readCurrency(body, "currency"),
      openingMinor: optional(body, "balanceMinor", nullable(readBalance)),
      createdAt: now().toISOString(),
    };
    const known = accountRows(db, user.id).find((account) => account.id === input.id);
    if (known !== undefined) return c.json({ account: known });
    const account = withChosenId(() => createAccount(db, user.id, input));
    return c.json({ account: toRow(account, new Map()) }, 201);
  });

  app.patch("/api/accounts/:id", async (c) => {
    const body = await readBody(c);
    const { user, telegramId } = actorOf(deps, c);
    const id = readId(c.req.param("id"));
    const name = optional(body, "name", readText);
    const archived = optional(body, "archived", readBoolean);
    const balanceMinor = optional(body, "balanceMinor", nullable(readBalance));
    requireChange({ name, archived, balanceMinor });
    const apply = db.sqlite.transaction(() => {
      if (name !== undefined || archived !== undefined) updateAccount(db, user.id, id, { name, archived });
      if (balanceMinor !== undefined) setAccountBalance(db, user.id, id, balanceMinor);
    });
    apply();
    return c.json({
      account: accountRows(db, user.id).find((account) => account.id === id),
      defaultAccountId: readDefaultAccountId(db, user.id, telegramId),
    });
  });

  app.delete("/api/accounts/:id", (c) => {
    const { user } = actorOf(deps, c);
    deleteAccount(db, user.id, readId(c.req.param("id")));
    return c.json({ deleted: true });
  });

  app.post("/api/categories", async (c) => {
    const body = await readBody(c);
    const { user } = actorOf(deps, c);
    const input = {
      id: optional(body, "id", readUuid),
      name: readText(body, "name"),
      createdAt: now().toISOString(),
    };
    const known = listCategories(db, user.id).find((category) => category.id === input.id);
    if (known !== undefined) return c.json({ category: known });
    return c.json({ category: withChosenId(() => createCategory(db, user.id, input)) }, 201);
  });

  app.patch("/api/categories/:id", async (c) => {
    const body = await readBody(c);
    const { user } = actorOf(deps, c);
    return c.json({ category: renameCategory(db, user.id, readId(c.req.param("id")), readText(body, "name")) });
  });

  app.delete("/api/categories/:id", (c) => {
    const { user } = actorOf(deps, c);
    return c.json(deleteCategory(db, user.id, readId(c.req.param("id"))));
  });
}

function toRow(account: Account, totals: ReadonlyMap<string, AccountTotals>): AccountRow {
  return { ...account, balanceMinor: balanceOf(account, totals), entries: totals.get(account.id)?.entries ?? 0 };
}
