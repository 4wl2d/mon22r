import { accountTotals, balanceOf, listAccounts, type Mon22rDb, readDefaultAccountId } from "@mon22r/db";
import type { Account, Money, User } from "@mon22r/domain";

import { esc, screens } from "../copy.js";
import { formatMinor, formatMoney } from "../format.js";
import type { Actor, View } from "../view.js";
import { capped, clip, estimateLine, homeFirst, screen, title } from "./shared.js";

const ACCOUNTS_PER_CURRENCY = 10;

/** An active account with what it holds. Null until somebody stated a balance. */
export type AccountBalance = { readonly account: Account; readonly minor: number | null };

export function readBalances(db: Mon22rDb, userId: string): readonly AccountBalance[] {
  const totals = accountTotals(db, userId);
  return listAccounts(db, userId)
    .filter((account) => !account.archived)
    .map((account) => ({ account, minor: balanceOf(account, totals) }));
}

/** Active accounts by currency with what each holds, as far as somebody has said. */
export function accountsView(db: Mon22rDb, actor: Actor): View {
  const balances = readBalances(db, actor.user.id);
  const example = balances.find((item) => item.minor === null) ?? balances[0];
  if (example === undefined) return screen([[title(screens.accountsTitle), screens.accountsEmpty]]);
  return screen([
    [title(screens.accountsTitle)],
    ...accountBlocks(db, actor, balances),
    wholeEstimate(db, actor.user, balances),
    [screens.balanceHint(clip(example.account.name))],
  ]);
}

/** A block for each currency: its total when every account has a balance, then the accounts. */
export function accountBlocks(
  db: Mon22rDb,
  actor: Actor,
  balances: readonly AccountBalance[],
): readonly (readonly string[])[] {
  const usualId = readDefaultAccountId(db, actor.user.id, actor.telegramId);
  return byCurrency(balances, actor.user).map(({ currency, items }) => {
    const sum = sumOf(items);
    const heading = [`<b>${currency}</b>`];
    // One account is its own total.
    if (sum !== null && items.length > 1) heading.push(screens.currencyTotal(`<b>${formatMinor(sum, currency)}</b>`));
    const lines = items.map(({ account, minor }) => {
      const parts = [clip(account.name), minor === null ? screens.balanceUnknown : formatMoney(minor, currency)];
      if (account.id === usualId) parts.push(screens.usualAccount);
      return esc(parts.join(" · "));
    });
    return [heading.join(" · "), ...capped(lines, ACCOUNTS_PER_CURRENCY)];
  });
}

/** What there is of each currency, as far as it is known. */
export function currencySums(balances: readonly AccountBalance[], user: User): readonly Money[] {
  const known = balances.filter(({ minor }) => minor !== null);
  return byCurrency(known, user).flatMap(({ currency, items }) => {
    const minor = sumOf(items);
    return minor === null ? [] : [{ currency, minor }];
  });
}

/** Everything in the home currency. Nothing while a balance is missing: a part would read as the whole. */
export function wholeEstimate(db: Mon22rDb, user: User, balances: readonly AccountBalance[]): readonly string[] {
  return sumOf(balances) === null ? [] : estimateLine(db, user, currencySums(balances, user));
}

function byCurrency(balances: readonly AccountBalance[], user: User) {
  const currencies = [...new Set(balances.map((item) => item.account.currency))].map((currency) => ({
    currency,
    items: balances.filter((item) => item.account.currency === currency),
  }));
  return homeFirst(currencies, user);
}

/** Null when one of the balances is unknown. */
function sumOf(items: readonly AccountBalance[]): number | null {
  return items.reduce<number | null>((sum, item) => (sum === null || item.minor === null ? null : sum + item.minor), 0);
}
