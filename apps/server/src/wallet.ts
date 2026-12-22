import { lastManualAccountId, listAccounts, type Mon22rDb, readDefaultAccountId } from "@mon22r/db";
import { type Account, noteKey, type User } from "@mon22r/domain";

/** The accounts one person can write to, and which of them is their usual one. */
export type Wallet = {
  readonly accounts: readonly Account[];
  readonly defaultAccount: Account | null;
  /** Currency of an amount written without one. */
  readonly bareCurrency: string;
  /** Telegram ID of the person; absent when it does not matter who asks. */
  readonly actorId?: number;
};

export function readWallet(db: Mon22rDb, user: User, actorId?: number): Wallet {
  const accounts = listAccounts(db, user.id);
  const defaultId = readDefaultAccountId(db, user.id, actorId);
  const defaultAccount = accounts.find((account) => account.id === defaultId && !account.archived) ?? null;
  return { accounts, defaultAccount, bareCurrency: defaultAccount?.currency ?? user.homeCurrency, actorId };
}

/**
 * Account for a new entry in `currency`: the default account when it holds that currency,
 * else the account the last hand-entered line of that currency went to, else the oldest active one.
 */
export function pickAccount(
  db: Mon22rDb,
  userId: string,
  wallet: Wallet,
  currency: string,
  exceptId?: string,
): Account | null {
  const usable = wallet.accounts.filter(
    (account) => !account.archived && account.currency === currency && account.id !== exceptId,
  );
  if (usable.length === 0) return null;
  const preferred = usable.find((account) => account.id === wallet.defaultAccount?.id);
  if (preferred !== undefined) return preferred;
  // The person's own last account first: two people sharing a budget rarely pay from the same card.
  const ownId = wallet.actorId === undefined ? null : lastManualAccountId(db, userId, currency, wallet.actorId);
  const lastId = ownId ?? lastManualAccountId(db, userId, currency);
  return usable.find((account) => account.id === lastId) ?? usable[0] ?? null;
}

/**
 * Active account by name. An exact name wins; otherwise the name may be any part of it
 * (`личная` finds `Карта личная`). `currency` narrows several matches down.
 */
export function findAccountByName(
  accounts: readonly Account[],
  name: string,
  options?: { readonly currency?: string; readonly exceptId?: string },
): { readonly account: Account | null; readonly candidates: readonly Account[] } {
  const wanted = noteKey(name);
  const active = accounts.filter((account) => !account.archived && account.id !== options?.exceptId);
  if (wanted.length === 0) return { account: null, candidates: [] };
  const exact = active.filter((account) => noteKey(account.name) === wanted);
  const partial = exact.length > 0 ? exact : active.filter((account) => noteKey(account.name).includes(wanted));
  if (partial.length <= 1) return { account: partial[0] ?? null, candidates: partial };
  const narrowed = options?.currency === undefined ? [] : partial.filter((item) => item.currency === options.currency);
  if (narrowed.length === 1) return { account: narrowed[0] ?? null, candidates: narrowed };
  return { account: null, candidates: narrowed.length > 1 ? narrowed : partial };
}
