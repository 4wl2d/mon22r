import {
  categorizeTransactions,
  deleteTransaction,
  getAccount,
  getTransaction,
  getTransferLegs,
  listFrequentEntries,
  listTransactions,
  type Mon22rDb,
  recordTransfer,
} from "@mon22r/db";
import { type Account, LedgerError, monthRange, noteKey, type User } from "@mon22r/domain";

import { atDay, localDay } from "../days.js";
import { correctEntry, recordEntry } from "../entries.js";
import {
  type Body,
  nullable,
  optional,
  parseMonth,
  readBody,
  readDay,
  readId,
  readIds,
  readMinor,
  readNote,
  readOneOf,
  readString,
  readUuid,
  requireChange,
} from "./body.js";
import { type Api, type ApiDeps, actorOf, announce, changeEntries } from "./context.js";
import { Refusal, withChosenId } from "./errors.js";

const ENTRY_KINDS = ["expense", "income", "refund"] as const;
const SEARCH_LIMIT = 200;
const MAX_SEARCH_LENGTH = 200;
const SUGGESTION_LIMIT = 12;

/** Entries, transfers, search over all months, and what this person writes most. */
export function registerEntries(app: Api, deps: ApiDeps): void {
  const { db, now } = deps;

  app.get("/api/transactions", (c) => {
    const { user } = actorOf(deps, c);
    const range = monthRange(parseMonth(c.req.query("month")), user.timeZone);
    return c.json({
      transactions: listTransactions(db, user.id, {
        fromInclusive: range.startInclusive.toISOString(),
        toExclusive: range.endExclusive.toISOString(),
      }),
    });
  });

  app.get("/api/search", (c) => {
    const { user } = actorOf(deps, c);
    const text = noteKey(c.req.query("q") ?? "");
    if (text.length < 2) throw new Refusal(400, "invalid_posting", "Для поиска нужно хотя бы два символа.");
    if (text.length > MAX_SEARCH_LENGTH) throw new LedgerError("invalid_posting", "The search text is too long");
    const found = listTransactions(db, user.id, { text, limit: SEARCH_LIMIT + 1 });
    return c.json({ transactions: found.slice(0, SEARCH_LIMIT), more: found.length > SEARCH_LIMIT });
  });

  app.get("/api/suggestions", (c) => {
    const { user, telegramId } = actorOf(deps, c);
    const options = { limit: SUGGESTION_LIMIT, minUses: 1, now: now() };
    const own = listFrequentEntries(db, user.id, { ...options, authorId: telegramId });
    return c.json({ entries: own.length > 0 ? own : listFrequentEntries(db, user.id, options) });
  });

  app.post("/api/transactions", async (c) => {
    const body = await readBody(c);
    const actor = actorOf(deps, c);
    const { user } = actor;
    const input = {
      id: readUuid(body, "id"),
      kind: readOneOf(body, "kind", ENTRY_KINDS),
      amountMinor: readMinor(body, "amountMinor"),
      accountId: readString(body, "accountId"),
      categoryId: nullable(readString)(body, "categoryId"),
      description: readNote(body, "description"),
      occurredAt: momentOn(optional(body, "day", readDay), user.timeZone, now()),
    };
    // A repeat is answered before anything else is checked: the account may have been archived since.
    const known = getTransaction(db, user.id, input.id);
    if (known !== null) return c.json({ transaction: known });
    const { currency } = requireOpenAccount(db, user.id, input.accountId);
    const { transaction } = withChosenId(() => recordEntry(db, actor, { ...input, currency }, now()));
    announce(deps, () => deps.hooks.onEntries?.({ actor, transactions: [transaction] }));
    return c.json({ transaction }, 201);
  });

  app.post("/api/transfers", async (c) => {
    const body = await readBody(c);
    const actor = actorOf(deps, c);
    const { user, telegramId } = actor;
    const id = readUuid(body, "id");
    const amountMinor = readMinor(body, "amountMinor");
    const occurredAt = momentOn(optional(body, "day", readDay), user.timeZone, now());
    const note = optional(body, "description", readNote) ?? "";
    const known = getTransferLegs(db, user.id, id);
    if (known !== null) return c.json({ transactions: known });
    const from = requireOpenAccount(db, user.id, readString(body, "fromAccountId"));
    const to = requireOpenAccount(db, user.id, readString(body, "toAccountId"));
    if (from.id === to.id) throw new Refusal(400, "invalid_posting", "Выберите два разных счёта.");
    const arrivalMinor = from.currency === to.currency ? amountMinor : readArrival(body);
    const transactions = withChosenId(() =>
      recordTransfer(db, user.id, {
        outflowId: id,
        fromAccountId: from.id,
        toAccountId: to.id,
        from: { minor: amountMinor, currency: from.currency },
        to: { minor: arrivalMinor, currency: to.currency },
        occurredAt,
        description: note === "" ? `${from.name} → ${to.name}` : note,
        createdAt: now().toISOString(),
        createdBy: telegramId,
      }),
    );
    announce(deps, () => deps.hooks.onEntries?.({ actor, transactions }));
    return c.json({ transactions }, 201);
  });

  app.post("/api/transactions/categorize", async (c) => {
    const body = await readBody(c);
    const actor = actorOf(deps, c);
    const ids = readIds(body, "ids");
    const categoryId = nullable(readString)(body, "categoryId");
    const updated = changeEntries(deps, actor, ids, () => categorizeTransactions(db, actor.user.id, ids, categoryId));
    return c.json({ updated });
  });

  app.patch("/api/transactions/:id", async (c) => {
    const body = await readBody(c);
    const actor = actorOf(deps, c);
    const { user } = actor;
    const id = readId(c.req.param("id"));
    const accountId = optional(body, "accountId", readString);
    const day = optional(body, "day", readDay);
    const patch = requireChange({
      categoryId: optional(body, "categoryId", nullable(readString)),
      accountId,
      // An account keeps one currency, so moving an entry there means recording it in that currency.
      currency: accountId === undefined ? undefined : accountFor(db, user.id, id, accountId).currency,
      amountMinor: optional(body, "amountMinor", readMinor),
      description: optional(body, "description", readNote),
      kind: optional(body, "kind", (source, key) => readOneOf(source, key, ENTRY_KINDS)),
      occurredAt: day === undefined ? undefined : movedTo(db, user, id, day, now()),
    });
    const { transaction } = changeEntries(deps, actor, [id], () => correctEntry(db, actor, id, patch, now()));
    return c.json({ transaction });
  });

  app.delete("/api/transactions/:id", (c) => {
    const actor = actorOf(deps, c);
    const id = readId(c.req.param("id"));
    const deleted = changeEntries(deps, actor, [id], () => deleteTransaction(db, actor.user.id, id));
    // Deleting twice is not an error: the row is gone either way.
    return c.json({ deleted: deleted.map((transaction) => transaction.id) });
  });
}

/** When something recorded for `day` happened: right now for today, otherwise that day at the current local time. */
export function momentOn(day: string | undefined, timeZone: string, now: Date): string {
  if (day === undefined || day === localDay(now, timeZone)) return now.toISOString();
  assertNotAhead(day, timeZone, now);
  return atDay(day, timeZone, now).toISOString();
}

/** An account that takes new entries. */
export function requireOpenAccount(db: Mon22rDb, userId: string, id: string): Account {
  const account = requireAccount(db, userId, id);
  if (account.archived) throw new Refusal(400, "invalid_posting", "Этот счёт в архиве. Выберите другой.");
  return account;
}

/** The account an entry moves to. It may stay on the one it has, also when that is archived. */
function accountFor(db: Mon22rDb, userId: string, entryId: string, accountId: string): Account {
  const isThere = getTransaction(db, userId, entryId)?.accountId === accountId;
  return isThere ? requireAccount(db, userId, accountId) : requireOpenAccount(db, userId, accountId);
}

function requireAccount(db: Mon22rDb, userId: string, id: string): Account {
  const account = getAccount(db, userId, id);
  if (account === null) throw new LedgerError("account_not_found", "Account was not found for this user");
  return account;
}

/** The entry's own local time of day on another day. */
function movedTo(db: Mon22rDb, user: User, id: string, day: string, now: Date): string {
  assertNotAhead(day, user.timeZone, now);
  const existing = getTransaction(db, user.id, id);
  if (existing === null) throw new LedgerError("not_found", "Transaction was not found for this user");
  const happened = new Date(existing.occurredAt);
  if (day === localDay(happened, user.timeZone)) return existing.occurredAt;
  return atDay(day, user.timeZone, happened).toISOString();
}

function assertNotAhead(day: string, timeZone: string, now: Date): void {
  if (day > localDay(now, timeZone)) throw new Refusal(400, "invalid_posting", "Дата в будущем.");
}

/** Between currencies the arrived amount is required: guessing a rate would put a wrong number in the ledger. */
function readArrival(body: Body): number {
  if (body.arrivalMinor == null) {
    throw new Refusal(400, "currency_mismatch", "Счета в разных валютах. Укажите, сколько пришло.");
  }
  return readMinor(body, "arrivalMinor");
}
