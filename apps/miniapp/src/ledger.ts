import type { Category, User } from "@mon22r/domain";
import { createContext, useContext } from "react";

import type { AccountRow, LedgerPersonRow, LedgerRole, Person } from "./api";
import type { Draft } from "./draft";
import type { EntryTarget } from "./EntrySheet";
import type { EntryFilter } from "./entries";
import type { MonthPoint } from "./format";

/** What every screen knows about the ledger and the person using it. */
export type Ledger = {
  readonly user: User;
  readonly accounts: readonly AccountRow[];
  readonly categories: readonly Category[];
  readonly defaultAccountId: string | null;
  readonly role: LedgerRole;
  readonly person: Person;
  readonly people: readonly LedgerPersonRow[];
  readonly canInvite: boolean;
  readonly version: string;
};

export type Session = {
  readonly ledger: Ledger;
  /** The local day it is now, `YYYY-MM-DD`. */
  readonly today: string;
  /** Puts the answer of a write on screen without reading everything again. */
  readonly change: (next: (current: Ledger) => Ledger) => void;
  /** Entries were written or removed: totals, balances and lists are out of date. */
  readonly entriesChanged: () => void;
  /** Reads the profile again in the background. */
  readonly reload: () => void;
  /** This person has left the ledger on screen. */
  readonly left: () => void;
  readonly openEntry: (target: EntryTarget) => void;
  readonly addEntry: (preset?: Partial<Draft>) => void;
  /** Goes to the entries screen with a filter, in the given month or the one on screen. */
  readonly showEntries: (filter: Partial<EntryFilter>, month?: MonthPoint) => void;
};

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (session === null) throw new Error("The screen is outside of an open ledger");
  return session;
}

/** True when it matters who wrote an entry: somebody else writes here too, or did. */
export function isShared(ledger: Ledger): boolean {
  return ledger.people.length > 1;
}
