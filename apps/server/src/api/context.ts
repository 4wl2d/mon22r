import { type LedgerSession, type Mon22rDb, openLedger } from "@mon22r/db";
import { type CalendarMonth, LedgerError, type Transaction, type User } from "@mon22r/domain";
import type { Context, Hono } from "hono";

import type { LaunchUser } from "../auth.js";
import { text } from "../copy.js";
import { errorFields, type Logger } from "../log.js";
import type { Actor } from "../view.js";
import { noAccess, Refusal } from "./errors.js";

export type AppEnv = { Variables: { person: LaunchUser } };
export type Api = Hono<AppEnv>;

export type OutgoingFile = { readonly name: string; readonly content: string; readonly caption: string };

/** What the API needs from the bot. All optional: without the bot the rest of the API still works. */
export type AppHooks = {
  /** Null until Telegram has told the bot its own name. */
  readonly botUsername?: () => string | null;
  /** Called after an entry was created here. Never awaited, and a failure never reaches the request. */
  readonly onEntries?: (input: { readonly actor: Actor; readonly transactions: readonly Transaction[] }) => void;
  /** Somebody stopped being a member of `user`'s ledger. */
  readonly onPeople?: (input: {
    readonly event: "removed" | "left";
    readonly user: User;
    readonly telegramId: number;
    readonly name: string;
  }) => void;
  /** Called before these entries are changed or removed. What it returns is called once they are. */
  readonly onChanging?: (change: { readonly actor: Actor; readonly entryIds: readonly string[] }) => () => void;
  /** Sends a file into this person's chat with the bot. */
  readonly sendFile?: (telegramId: number, file: OutgoingFile) => Promise<void>;
  /** The ledger as a file: one month, or everything for null. */
  readonly buildExport?: (actor: Actor, month: CalendarMonth | null) => OutgoingFile;
};

export type ApiDeps = {
  readonly db: Mon22rDb;
  readonly allowed: ReadonlySet<number>;
  readonly now: () => Date;
  readonly log: Logger;
  readonly version: string;
  readonly hooks: AppHooks;
};

/**
 * The ledger this person works with. Null before setup.
 * A shared ledger closes for everyone in it once the server stops serving its owner, even for a member
 * the settings list by name.
 */
export function openSession(deps: ApiDeps, telegramId: number): LedgerSession | null {
  const session = openLedger(deps.db, telegramId);
  if (session?.role === "member" && !isServed(deps, session.user)) throw noAccess(text.ledgerClosed);
  return session;
}

export function actorOf(deps: ApiDeps, c: Context<AppEnv>): Actor {
  const telegramId = c.get("person").id;
  const session = openSession(deps, telegramId);
  if (session === null) {
    throw new Refusal(409, "onboarding_required", "Сначала домашняя валюта и часовой пояс.");
  }
  return { telegramId, ...session };
}

/** The actor of a request only the ledger's owner may make. */
export function ownerOf(deps: ApiDeps, c: Context<AppEnv>): Actor {
  const actor = actorOf(deps, c);
  if (actor.role !== "owner") throw new LedgerError("not_allowed", "Only the owner of the ledger can do this");
  return actor;
}

/** Tells the bot about something that already happened. The answer to the request does not wait for it. */
export function announce(deps: ApiDeps, tell: () => unknown): void {
  void Promise.resolve()
    .then(tell)
    .catch((error: unknown) => deps.log.warn("announcement failed", errorFields(error)));
}

/** Changes entries and lets the bot bring its messages about them up to date. */
export function changeEntries<Result>(
  deps: ApiDeps,
  actor: Actor,
  entryIds: readonly string[],
  change: () => Result,
): Result {
  const changed = deps.hooks.onChanging?.({ actor, entryIds });
  const result = change();
  if (changed !== undefined) announce(deps, changed);
  return result;
}

function isServed(deps: ApiDeps, owner: User): boolean {
  return owner.telegramId !== null && deps.allowed.has(owner.telegramId);
}
