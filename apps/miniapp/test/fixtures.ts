import type { Transaction } from "@mon22r/domain";

import type { AccountRow, LedgerPersonRow, MonthView, Suggestion } from "../src/api.js";

/** Rows as the server sends them, with only what a test is about written out. */

export const ZONE = "Europe/Belgrade";
export const OWNER = 11;
export const MEMBER = 22;

export function account(id: string, patch: Partial<AccountRow> = {}): AccountRow {
  return {
    id,
    userId: "user",
    name: id,
    currency: "RSD",
    archived: false,
    openingMinor: null,
    createdAt: "2026-01-01T09:00:00.000Z",
    balanceMinor: null,
    entries: 0,
    ...patch,
  };
}

export function entry(id: string, patch: Partial<Transaction> = {}): Transaction {
  return {
    id,
    userId: "user",
    accountId: "card",
    categoryId: null,
    amountMinor: 35_000,
    currency: "RSD",
    direction: "outflow",
    kind: "expense",
    transferGroupId: null,
    refundOfTransactionId: null,
    occurredAt: "2026-11-12T10:00:00.000Z",
    description: id,
    createdAt: "2026-11-12T10:00:00.000Z",
    importIdentity: null,
    createdBy: OWNER,
    ...patch,
  };
}

/** Both sides of a transfer. */
export function transfer(
  group: string,
  from: Partial<Transaction>,
  to: Partial<Transaction>,
): readonly [Transaction, Transaction] {
  const shared = { kind: "transfer", transferGroupId: group, description: "card → cash" } as const;
  return [
    entry(`${group}-out`, { ...shared, direction: "outflow", accountId: "card", ...from }),
    entry(`${group}-in`, { ...shared, direction: "inflow", accountId: "cash", ...to }),
  ];
}

export function suggestion(description: string, patch: Partial<Suggestion> = {}): Suggestion {
  return {
    description,
    kind: "expense",
    amountMinor: 35_000,
    currency: "RSD",
    accountId: "card",
    categoryId: null,
    uses: 1,
    ...patch,
  };
}

export const PEOPLE: readonly LedgerPersonRow[] = [
  { telegramId: OWNER, name: "Аня", role: "owner", active: true, joinedAt: null },
  { telegramId: MEMBER, name: "", role: "member", active: true, joinedAt: "2026-10-01T09:00:00.000Z" },
];

export function month(patch: Partial<MonthView> = {}): MonthView {
  return {
    totalsByCurrency: [],
    categorySpend: [],
    expectations: [],
    plans: [],
    estimateInHomeCurrency: null,
    expenseInHomeCurrency: null,
    incomeInHomeCurrency: null,
    previous: null,
    daily: [],
    limits: [],
    regular: [],
    byPerson: [],
    entries: 0,
    ...patch,
  };
}
