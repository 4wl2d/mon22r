import type { Category } from "@mon22r/domain";

import { type AccountRow, createAccount, createCategory, deleteAccount, renameCategory, updateAccount } from "./api";

/** Writes behind a new account and a new category. Like an entry, each goes out under one id. */

export type WantedAccount = {
  readonly name: string;
  readonly currency: string;
  readonly balanceMinor: number | null;
};

/** What came back may be from an earlier attempt whose answer was lost, so it is brought in line with the form. */
export async function addAccount(id: string, wanted: WantedAccount): Promise<AccountRow> {
  let written = await createAccount({ ...wanted, id });
  if (written.currency !== wanted.currency) {
    // The currency is settled when an account is made.
    await deleteAccount(id);
    written = await createAccount({ ...wanted, id });
  }
  const { name, balanceMinor } = wanted;
  if (written.name === name && written.openingMinor === balanceMinor) return written;
  return (await updateAccount(id, { name, balanceMinor })).account;
}

export async function addCategory(id: string, name: string): Promise<Category> {
  const written = await createCategory(name, id);
  return written.name === name ? written : renameCategory(id, name);
}
