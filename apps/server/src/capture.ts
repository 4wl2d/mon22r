import {
  claimUpdate,
  createCategory,
  createIncomePlan,
  createRegularPayment,
  findCategoryByName,
  findPaymentOf,
  isMatchedToExpectation,
  isUpdateHandled,
  listCategories,
  listCategorizedNotes,
  listCategoryLimits,
  listIncomePlans,
  listOpenExpectations,
  listRegularPayments,
  type Mon22rDb,
  materializePlanExpectation,
  readMessageLines,
  recordTransfer,
  rememberedCategoryId,
  removeOpenExpectations,
  type SettledPayment,
  saveMessageLines,
  setAccountBalance,
  setCategoryLimit,
  updateIncomePlan,
  updateRegularPayment,
} from "@mon22r/db";
import {
  type Account,
  bringsExpected,
  type CalendarMonth,
  type Category,
  type CategoryLimit,
  type IncomeExpectation,
  type IncomePlan,
  LedgerError,
  type LedgerErrorCode,
  matchInflowToExpectation,
  minorExponent,
  monthContaining,
  monthsBetween,
  noteKey,
  type ParsedAmount,
  type RegularPayment,
  type Transaction,
  type User,
} from "@mon22r/domain";

import { recordEntry } from "./entries.js";
import { foodCategories, guessCategory } from "./guess.js";
import type {
  BalancePhrase,
  LimitPhrase,
  MessageItem,
  MovementPhrase,
  ParsedPhrase,
  PlanPhrase,
  Reading,
  ReadingContext,
  RegularPhrase,
  TransferPhrase,
  UnclearPhrase,
} from "./intents.js";
import { isUnfinished, readMessage, splitTrailingAmount } from "./phrases.js";
import { refreshOpenExpectations, stopPlan } from "./plans.js";
import { asksForSetting, type Change, trackChanges } from "./settings.js";
import type { Actor } from "./view.js";
import { sameWords } from "./views/match.js";
import { findAccountByName, pickAccount, readWallet, type Wallet } from "./wallet.js";

/** Which side of a transfer an account name stands for; `entry` for everything that has one account. */
export type AccountSide = "source" | "destination" | "entry";

export type CaptureResult =
  | {
      readonly type: "saved";
      readonly transaction: Transaction;
      readonly account: Account;
      /** Set when a `#tag` named a category that did not exist yet. */
      readonly createdCategory: Category | null;
      /** Regular payment this entry was the payment of. */
      readonly settled: SettledPayment | null;
    }
  | {
      readonly type: "transfer";
      readonly transactions: readonly [Transaction, Transaction];
      readonly from: Account;
      readonly to: Account;
    }
  | { readonly type: "plan"; readonly plan: IncomePlan; readonly expectation: IncomeExpectation }
  | { readonly type: "regular"; readonly payment: RegularPayment }
  | {
      readonly type: "limit";
      readonly category: Category;
      readonly currency: string;
      /** Null when the limit was removed. */
      readonly limit: CategoryLimit | null;
      readonly createdCategory: Category | null;
    }
  /** There is no limit to remove or to change. */
  | { readonly type: "no_limit"; readonly category: Category }
  /** `лимит на еду`, while food is filed under these. A new category would stay empty. */
  | { readonly type: "several_categories"; readonly name: string; readonly categories: readonly Category[] }
  | { readonly type: "balance"; readonly account: Account; readonly balanceMinor: number }
  /** `reason` is set when it is known what is wrong with the text. */
  | { readonly type: "unparsed"; readonly reason?: Exclude<UnclearPhrase["reason"], "not_understood"> }
  | { readonly type: "rejected"; readonly code: LedgerErrorCode }
  /** `side` is set when only where a transfer goes is missing. */
  | { readonly type: "no_account"; readonly currency: string; readonly side?: "destination" }
  | {
      readonly type: "unknown_account";
      readonly name: string;
      readonly side: AccountSide;
      /** Currency such an account would need. Null when the text does not settle it. */
      readonly currency: string | null;
    }
  | {
      readonly type: "ambiguous_account";
      readonly name: string;
      readonly side: AccountSide;
      readonly candidates: readonly Account[];
    }
  /** Both sides of a transfer are this account. `side` is the one that was not named, or else the destination. */
  | { readonly type: "same_account"; readonly account: Account; readonly side: AccountSide }
  | { readonly type: "arrival_amount_required"; readonly from: Account; readonly to: Account }
  | {
      readonly type: "currency_mismatch";
      readonly accountName: string;
      readonly accountCurrency: string;
      readonly amountCurrency: string;
    };

export type Outcome = {
  readonly source: string;
  readonly result: CaptureResult;
  /** The way back, for a limit, a plan, a regular payment or a balance. */
  readonly changes?: readonly Change[];
};

export type MessageOutcome =
  /** The same Telegram update was applied before; nothing was written now. */
  { readonly type: "replayed" } | { readonly type: "applied"; readonly outcomes: readonly Outcome[] };

/**
 * Applies everything one message asked for. Each piece stands on its own: one that cannot be applied is
 * reported and the others are still written.
 * With `updateId` the writes and the "this update is done" mark share one SQLite transaction,
 * so a redelivered update returns `replayed` instead of writing a second time.
 */
export function applyMessage(
  db: Mon22rDb,
  actor: Actor,
  items: readonly MessageItem[],
  now: Date,
  options?: {
    readonly updateId?: number;
    /**
     * The person's message, so that editing it later changes these entries.
     * With `line`, `items` finish that one piece of the message and the rest of it stays as it is.
     */
    readonly message?: { readonly chatId: number; readonly messageId: number; readonly line?: number };
  },
): MessageOutcome {
  const updateId = options?.updateId;
  const apply = db.sqlite.transaction((): MessageOutcome => {
    if (updateId !== undefined && isUpdateHandled(db, updateId)) return { type: "replayed" };
    const outcomes = items.map(({ source, reading }): Outcome => {
      const apply = () => applyReading(db, actor, reading, now);
      return asksForSetting(reading)
        ? { source, ...trackChanges(db, actor.user.id, apply) }
        : { source, result: apply() };
    });
    if (outcomes.some(({ result }) => isWritten(result)) && updateId !== undefined) claimUpdate(db, updateId, now);
    if (options?.message !== undefined) {
      const { line, ...message } = options.message;
      const lines = outcomes.map(({ source, result }) => ({
        text: source,
        transactionId: entryOf(result)?.id ?? null,
      }));
      const finished = lines[0]?.transactionId ?? null;
      const saved =
        line === undefined
          ? lines
          : readMessageLines(db, message).map((known, index) =>
              index === line ? { text: lines[0]?.text || known.text, transactionId: finished } : known,
            );
      saveMessageLines(db, message, saved, now);
    }
    return { type: "applied", outcomes };
  });
  return apply();
}

/** True for a piece that could be written if the person said one thing more, so that it is worth asking. */
export function lacksSomething(reading: Reading, result: CaptureResult): boolean {
  return (
    "amountMissing" in reading ||
    isUnfinished(reading) ||
    result.type === "arrival_amount_required" ||
    result.type === "same_account" ||
    result.type === "ambiguous_account" ||
    result.type === "unknown_account" ||
    result.type === "no_account"
  );
}

/** Reads and applies a message with one entry in it, as the ledger's owner: the whole path in one call, for tools. */
export function applyPhrase(
  db: Mon22rDb,
  user: User,
  message: string,
  now: Date,
  options?: { readonly updateId?: number },
): CaptureResult | { readonly type: "replayed" } {
  const actor: Actor = { telegramId: user.telegramId ?? 0, role: "owner", user };
  const applied = applyMessage(db, actor, readMessage(message, readingContext(db, actor, now)), now, options);
  if (applied.type === "replayed") return applied;
  return applied.outcomes[0]?.result ?? { type: "unparsed" };
}

/** True when the ledger changed. */
export function isWritten(result: CaptureResult): boolean {
  return ["saved", "transfer", "plan", "regular", "limit", "balance"].includes(result.type);
}

/** The entry a result stands for: the transaction, or the outgoing leg of a transfer. */
export function entryOf(result: CaptureResult): Transaction | null {
  if (result.type === "saved") return result.transaction;
  if (result.type === "transfer") return result.transactions[0];
  return null;
}

/**
 * Writes one piece of a message. When the person changed that piece, `previous` is what it said before:
 * a plan or a regular payment that it had set up is then changed instead of getting a second one next to it.
 */
export function applyReading(
  db: Mon22rDb,
  actor: Actor,
  reading: Reading,
  now: Date,
  previous?: Reading,
): CaptureResult {
  // A nested transaction is a savepoint: a piece that fails half-way leaves nothing behind.
  const apply = db.sqlite.transaction((): CaptureResult => {
    const wallet = readWallet(db, actor.user, actor.telegramId);
    switch (reading.type) {
      case "expense":
      case "income":
      case "refund":
        if ("amountMissing" in reading) return { type: "unparsed" };
        return applyMovement(db, actor, reading, wallet, now);
      case "transfer":
        return applyTransfer(db, actor, reading, wallet, now);
      case "plan":
        return applyPlan(db, actor, reading, wallet, now, previous);
      case "regular":
        return applyRegular(db, actor, reading, wallet, now, previous);
      case "limit":
        return applyLimit(db, actor, reading, wallet, now, previous);
      case "balance":
        return applyBalance(db, actor, reading, wallet);
      case "unclear":
        return reading.reason === "not_understood"
          ? { type: "unparsed" }
          : { type: "unparsed", reason: reading.reason };
      default:
        return { type: "unparsed" };
    }
  });
  try {
    return apply();
  } catch (error) {
    if (error instanceof LedgerError) return { type: "rejected", code: error.code };
    throw error;
  }
}

/** What the language reader may know about this person's ledger. */
export function readingContext(db: Mon22rDb, actor: Actor, now: Date): ReadingContext {
  const wallet = readWallet(db, actor.user, actor.telegramId);
  return {
    now,
    timeZone: actor.user.timeZone,
    bareCurrency: wallet.bareCurrency,
    accounts: wallet.accounts.filter((account) => !account.archived),
    usualAccountId: pickAccount(db, actor.user.id, wallet, wallet.bareCurrency)?.id,
    categories: listCategories(db, actor.user.id),
  };
}

/**
 * Category for a new entry, from the surest sign to the weakest: a tag, a category named in the text,
 * the category this note had last time, and for spending a guess that has to be unambiguous.
 */
export function chooseCategory(
  db: Mon22rDb,
  userId: string,
  phrase: {
    readonly note: string;
    readonly categoryName: string | null;
    readonly categoryId?: string;
    readonly guess: boolean;
  },
  now: Date,
): { readonly categoryId: string | null; readonly created: Category | null } {
  if (phrase.categoryName !== null) {
    const existing = findCategoryByName(db, userId, phrase.categoryName);
    if (existing !== null) return { categoryId: existing.id, created: null };
    const created = createCategory(db, userId, { name: phrase.categoryName, createdAt: now.toISOString() });
    return { categoryId: created.id, created };
  }
  const known = phrase.categoryId ?? rememberedCategoryId(db, userId, phrase.note);
  if (known !== null || !phrase.guess || phrase.note.length === 0) return { categoryId: known, created: null };
  const guess = guessCategory(phrase.note, {
    categories: listCategories(db, userId),
    notes: listCategorizedNotes(db, userId),
  });
  return { categoryId: guess, created: null };
}

function applyMovement(db: Mon22rDb, actor: Actor, phrase: MovementPhrase, wallet: Wallet, now: Date): CaptureResult {
  const { user } = actor;
  const chosen = chooseAccount(db, user.id, wallet, phrase);
  if (chosen.type !== "found") return chosen.result;
  const { account } = chosen;
  const { categoryId, created } = chooseCategory(db, user.id, { ...phrase, guess: phrase.type !== "income" }, now);
  const recorded = recordEntry(
    db,
    actor,
    {
      accountId: account.id,
      kind: phrase.type,
      amountMinor: phrase.amountMinor,
      currency: account.currency,
      categoryId,
      occurredAt: phrase.occurredAt,
      description: phrase.note,
    },
    now,
  );
  return {
    type: "saved",
    transaction: recorded.transaction,
    account,
    createdCategory: created,
    settled: recorded.settled,
  };
}

/** The account a phrase names, otherwise the usual one of its currency. */
function chooseAccount(
  db: Mon22rDb,
  userId: string,
  wallet: Wallet,
  phrase: { readonly accountId?: string; readonly accountName?: string; readonly currency: string | null },
): { readonly type: "found"; readonly account: Account } | { readonly type: "failed"; readonly result: CaptureResult } {
  const named = activeAccount(wallet, phrase.accountId);
  if (named !== null) {
    if (phrase.currency !== null && phrase.currency !== named.currency) {
      return { type: "failed", result: mismatch(named, phrase.currency) };
    }
    return { type: "found", account: named };
  }
  const currency = phrase.currency ?? wallet.bareCurrency;
  const account = pickAccount(db, userId, wallet, currency);
  if (phrase.accountName !== undefined) {
    const { candidates } = findAccountByName(wallet.accounts, phrase.accountName, { currency });
    // `с альфы` is the usual account when that is one of several with this name.
    if (candidates.length < 2 || !candidates.some(({ id }) => id === account?.id)) {
      return { type: "failed", result: missingAccount(phrase.accountName, candidates, currency, "entry") };
    }
  }
  return account === null ? { type: "failed", result: { type: "no_account", currency } } : { type: "found", account };
}

function activeAccount(wallet: Wallet, id: string | undefined): Account | null {
  if (id === undefined) return null;
  return wallet.accounts.find((account) => account.id === id && !account.archived) ?? null;
}

function applyTransfer(db: Mon22rDb, actor: Actor, phrase: TransferPhrase, wallet: Wallet, now: Date): CaptureResult {
  const { user } = actor;
  let currency = phrase.currency ?? wallet.bareCurrency;
  let source = activeAccount(wallet, phrase.sourceId);
  if (source === null && phrase.sourceName !== null) {
    const found = findAccountByName(wallet.accounts, phrase.sourceName, { currency });
    if (found.account === null) return missingAccount(phrase.sourceName, found.candidates, currency, "source");
    source = found.account;
  }
  if (source !== null && source.currency !== currency) {
    // A bare amount takes the named account's currency when both use the same number of decimals.
    if (phrase.currency !== null || !sameDecimals(source.currency, currency)) return mismatch(source, currency);
    currency = source.currency;
  }

  // `обменял 500 евро на 58600 динар` names no account, so the usual one of that currency is meant.
  const arrivesIn = phrase.arrival?.currency ?? phrase.arrivesIn ?? wallet.bareCurrency;
  const isUnnamed = phrase.destinationText === "" && (phrase.arrival ?? phrase.arrivesIn) !== undefined;
  const usual = isUnnamed ? pickAccount(db, user.id, wallet, arrivesIn, source?.id) : null;
  if (isUnnamed && usual === null) return { type: "no_account", currency: arrivesIn, side: "destination" };
  const destination = resolveDestination(
    wallet,
    usual === null ? phrase : { ...phrase, destinationId: phrase.destinationId ?? usual.id },
    source,
    currency,
  );
  if (destination.type !== "found") return destination.result;
  const to = destination.account;
  if (source === null && phrase.currency === null && to.currency !== currency && destination.arrival === null) {
    // `перевод 5000 на наличные` means the currency of the cash when there is another account in it.
    const twin = pickAccount(db, user.id, wallet, to.currency, to.id);
    if (twin !== null && sameDecimals(to.currency, currency)) {
      source = twin;
      currency = to.currency;
    }
  }
  if (source === null && pickAccount(db, user.id, wallet, currency)?.id === to.id) {
    // `пополнил сбер 3000`: money for the usual account came from another one, and nothing says from which.
    const others = wallet.accounts.filter((item) => !item.archived && item.currency === currency && item.id !== to.id);
    if (others.length > 1) return { type: "same_account", account: to, side: "source" };
  }
  source ??= pickAccount(db, user.id, wallet, currency, to.id);
  if (source === null) {
    const sameCurrencyExists = wallet.accounts.some((account) => !account.archived && account.currency === currency);
    return sameCurrencyExists
      ? { type: "same_account", account: to, side: "source" }
      : { type: "no_account", currency };
  }
  if (source.id === to.id) return { type: "same_account", account: to, side: "destination" };

  let arrivalMinor = phrase.amountMinor;
  if (destination.arrival !== null) {
    if (destination.arrival.currency !== null && destination.arrival.currency !== to.currency) {
      return mismatch(to, destination.arrival.currency);
    }
    arrivalMinor = destination.arrival.minor;
  } else if (to.currency !== source.currency) {
    return { type: "arrival_amount_required", from: source, to };
  }
  const pair = recordTransfer(db, user.id, {
    fromAccountId: source.id,
    toAccountId: to.id,
    from: { minor: phrase.amountMinor, currency: source.currency },
    to: { minor: arrivalMinor, currency: to.currency },
    occurredAt: phrase.occurredAt,
    description: `${source.name} → ${to.name}`,
    createdAt: now.toISOString(),
    createdBy: actor.telegramId,
  });
  return { type: "transfer", transactions: pair, from: source, to };
}

/**
 * Where a transfer goes. The reader may have matched the account already; otherwise the text after `на` is an
 * account name, or a name followed by the amount that arrived. The whole text is tried as a name first,
 * so an account called `Счёт 2` still works.
 */
function resolveDestination(
  wallet: Wallet,
  phrase: TransferPhrase,
  source: Account | null,
  currency: string,
):
  | { readonly type: "found"; readonly account: Account; readonly arrival: ParsedAmount | null }
  | { readonly type: "failed"; readonly result: CaptureResult } {
  const { accounts } = wallet;
  const text = phrase.destinationText;
  const arrived =
    phrase.arrival === undefined ? null : { minor: phrase.arrival.amountMinor, currency: phrase.arrival.currency };
  const known = activeAccount(wallet, phrase.destinationId);
  if (known !== null) return { type: "found", account: known, arrival: arrived };
  const exceptId = source?.id;
  const whole = findAccountByName(accounts, text, { currency: arrived?.currency ?? currency, exceptId });
  if (whole.account !== null) return { type: "found", account: whole.account, arrival: arrived };
  const split = splitTrailingAmount(text, currency);
  if (split === null) {
    return {
      type: "failed",
      result: missingAccount(text, whole.candidates, arrived?.currency ?? currency, "destination"),
    };
  }
  // With an arrival amount the accounts usually differ in currency, so the hint is the arrival currency if written.
  const named = findAccountByName(accounts, split.name, { currency: split.amount.currency ?? undefined, exceptId });
  let account = named.account;
  if (account === null && split.amount.currency === null) {
    // An arrival amount means a conversion, so among several matches the one in another currency is meant.
    const converted = named.candidates.filter((candidate) => candidate.currency !== currency);
    if (converted.length === 1) account = converted[0] ?? null;
  }
  if (account === null) {
    const expected = split.amount.currency;
    return { type: "failed", result: missingAccount(split.name, named.candidates, expected, "destination") };
  }
  // Read the arrival amount again with the destination's decimal places.
  const arrival = splitTrailingAmount(text, account.currency)?.amount ?? split.amount;
  return { type: "found", account, arrival };
}

function applyPlan(
  db: Mon22rDb,
  actor: Actor,
  phrase: PlanPhrase,
  wallet: Wallet,
  now: Date,
  previous?: Reading,
): CaptureResult {
  const { user } = actor;
  const chosen = chooseAccount(db, user.id, wallet, phrase);
  if (chosen.type !== "found") return chosen.result;
  const { account } = chosen;
  const { currency } = account;
  const recurrence = phrase.once === true ? "once" : "monthly";
  const plans = listIncomePlans(db, user.id).filter((plan) => plan.active);
  const earlier = plans.find((plan) => previous?.type === "plan" && isPlanOf(plan, previous));
  // A plan cannot turn from a single one into a monthly one, so it makes way for the new one.
  if (earlier !== undefined && earlier.recurrence !== recurrence) {
    stopPlan(db, user.id, earlier.id, { year: earlier.startYear, month: earlier.startMonth });
  }
  const existing =
    plans.find(
      (plan) =>
        recurrence === "monthly" &&
        plan.recurrence === "monthly" &&
        plan.currency === currency &&
        noteKey(plan.name) === noteKey(phrase.name),
    ) ?? (earlier?.recurrence === recurrence ? earlier : undefined);
  const fields = {
    name: phrase.name,
    amountMinor: phrase.amountMinor,
    currency,
    dayOfMonth: phrase.dayOfMonth,
    accountId: account.id,
  };
  const plan =
    existing === undefined
      ? createIncomePlan(db, user.id, {
          ...fields,
          recurrence,
          startYear: phrase.month.year,
          startMonth: phrase.month.month,
          remind: true,
          active: true,
          createdBy: actor.telegramId,
        })
      : updateIncomePlan(db, user.id, existing.id, {
          ...fields,
          ...(recurrence === "once"
            ? { startYear: phrase.month.year, startMonth: phrase.month.month }
            : startOf(existing, phrase, user, now)),
        });
  if (existing !== undefined) {
    // Lines from before the first month belong to a day that has been changed since.
    if (monthsBetween(startMonthOf(existing), startMonthOf(plan)) !== 0) {
      removeOpenExpectations(db, user.id, plan.id, startMonthOf(existing));
    }
    refreshOpenExpectations(db, user.id, plan);
  }
  return { type: "plan", plan, expectation: materializePlanExpectation(db, user.id, plan.id, phrase.month) };
}

/** The plan that this very phrase had set up, before the person changed the message. */
function isPlanOf(plan: IncomePlan, phrase: PlanPhrase): boolean {
  return (
    noteKey(plan.name) === noteKey(phrase.name) &&
    plan.amountMinor === phrase.amountMinor &&
    plan.recurrence === (phrase.once === true ? "once" : "monthly")
  );
}

function startMonthOf(item: { readonly startYear: number; readonly startMonth: number }): CalendarMonth {
  return { year: item.startYear, month: item.startMonth };
}

/**
 * First month after a change. What began in an earlier month keeps its beginning; what has just been set up
 * begins when the new day comes next, which may be this month already.
 */
function startOf(
  existing: { readonly startYear: number; readonly startMonth: number },
  phrase: { readonly month: CalendarMonth },
  user: User,
  now: Date,
): { readonly startYear: number; readonly startMonth: number } {
  const current = monthContaining(now, user.timeZone);
  const start = monthsBetween(startMonthOf(existing), current) > 0 ? startMonthOf(existing) : phrase.month;
  return { startYear: start.year, startMonth: start.month };
}

/** The same name and currency again changes the payment that is there instead of adding a second one. */
function applyRegular(
  db: Mon22rDb,
  actor: Actor,
  phrase: RegularPhrase,
  wallet: Wallet,
  now: Date,
  previous?: Reading,
): CaptureResult {
  const { user } = actor;
  const chosen = chooseAccount(db, user.id, wallet, phrase);
  if (chosen.type !== "found") return chosen.result;
  const { currency } = chosen.account;
  const { categoryId } = chooseCategory(db, user.id, { ...phrase, note: phrase.name, guess: true }, now);
  const payments = listRegularPayments(db, user.id).filter((payment) => payment.active);
  const existing =
    payments.find((payment) => payment.currency === currency && noteKey(payment.name) === noteKey(phrase.name)) ??
    payments.find(
      (payment) =>
        previous?.type === "regular" &&
        noteKey(payment.name) === noteKey(previous.name) &&
        payment.amountMinor === previous.amountMinor,
    );
  if (existing !== undefined) {
    const isRenamed = noteKey(existing.name) !== noteKey(phrase.name);
    const payment = updateRegularPayment(db, user.id, existing.id, {
      ...(isRenamed ? { name: phrase.name } : {}),
      amountMinor: phrase.amountMinor,
      currency,
      dayOfMonth: phrase.dayOfMonth,
      ...(phrase.accountId !== undefined
        ? { accountId: chosen.account.id }
        : existing.currency === currency
          ? {}
          : { accountId: null }),
      ...(categoryId === null ? {} : { categoryId }),
      ...startOf(existing, phrase, user, now),
    });
    return { type: "regular", payment };
  }
  const payment = createRegularPayment(
    db,
    user.id,
    {
      name: phrase.name,
      amountMinor: phrase.amountMinor,
      currency,
      dayOfMonth: phrase.dayOfMonth,
      // Only an account the person named is fixed; otherwise the usual one is taken when the payment is made.
      accountId: phrase.accountId === undefined ? null : chosen.account.id,
      categoryId,
      startYear: phrase.month.year,
      startMonth: phrase.month.month,
      createdBy: actor.telegramId,
    },
    now,
  );
  return { type: "regular", payment };
}

function limitedCategory(db: Mon22rDb, userId: string, phrase: LimitPhrase): Category | null {
  return (
    listCategories(db, userId).find((item) => item.id === phrase.categoryId) ??
    findCategoryByName(db, userId, phrase.categoryName)
  );
}

/** The existing categories that `еда`, `продукты и кафе` or `еда и такси` stands for. */
function categoriesWithin(name: string, categories: readonly Category[]): readonly Category[] {
  const parts = name.split(/,\s*|\s+и\s+/u);
  const named = parts.flatMap((part) => [
    ...categories.filter((category) => sameWords(category.name, part)),
    ...foodCategories(part, categories),
  ]);
  return [...new Set(named)];
}

/** What a phrase adds to a limit. Zero when it sets the limit itself. */
function changeOf({ by, amountMinor }: LimitPhrase): number {
  return by === undefined ? 0 : (amountMinor ?? 0) * (by === "more" ? 1 : -1);
}

function applyLimit(
  db: Mon22rDb,
  actor: Actor,
  phrase: LimitPhrase,
  wallet: Wallet,
  now: Date,
  previous?: Reading,
): CaptureResult {
  const { user } = actor;
  let currency = phrase.currency ?? wallet.bareCurrency;
  let category = limitedCategory(db, user.id, phrase);
  if (phrase.amountMinor === null) {
    if (category === null) return { type: "rejected", code: "category_not_found" };
    const categoryId = category.id;
    const limits = listCategoryLimits(db, user.id).filter(
      (limit) => limit.categoryId === categoryId && (phrase.currency === null || limit.currency === phrase.currency),
    );
    for (const limit of limits) setCategoryLimit(db, user.id, { ...limit, amountMinor: null }, now);
    const [removed] = limits;
    if (removed === undefined) return { type: "no_limit", category };
    return { type: "limit", category, currency: removed.currency, limit: null, createdCategory: null };
  }
  if (phrase.by !== undefined) {
    if (category === null) return { type: "rejected", code: "category_not_found" };
    const { id: categoryId } = category;
    const current = listCategoryLimits(db, user.id).find(
      (limit) => limit.categoryId === categoryId && limit.currency === currency,
    );
    if (current === undefined) return { type: "no_limit", category };
    // `на 5000` corrected to `на 3000`: the first change goes away.
    const amountMinor = current.amountMinor + changeOf(phrase) - (previous?.type === "limit" ? changeOf(previous) : 0);
    if (amountMinor <= 0) return { type: "rejected", code: "invalid_amount" };
    const limit = setCategoryLimit(db, user.id, { categoryId, currency, amountMinor }, now);
    return { type: "limit", category, currency, limit, createdCategory: null };
  }
  if (category === null) {
    const categories = categoriesWithin(phrase.categoryName, listCategories(db, user.id));
    if (categories.length > 0) return { type: "several_categories", name: phrase.categoryName, categories };
  }
  if (previous?.type === "limit") {
    // `лимит кофе` corrected to `лимит кафе`: the limit moves over.
    const before = limitedCategory(db, user.id, previous);
    const moved = listCategoryLimits(db, user.id).find(
      (limit) => limit.categoryId === before?.id && limit.amountMinor === previous.amountMinor,
    );
    if (moved !== undefined) setCategoryLimit(db, user.id, { ...moved, amountMinor: null }, now);
    if (moved !== undefined && phrase.currency === null) currency = moved.currency;
  }
  let createdCategory: Category | null = null;
  if (category === null) {
    const name = `${phrase.categoryName.charAt(0).toUpperCase()}${phrase.categoryName.slice(1)}`;
    createdCategory = createCategory(db, user.id, { name, createdAt: now.toISOString() });
    category = createdCategory;
  }
  const limit = setCategoryLimit(
    db,
    user.id,
    { categoryId: category.id, currency, amountMinor: phrase.amountMinor },
    now,
  );
  return { type: "limit", category, currency, limit, createdCategory };
}

function applyBalance(db: Mon22rDb, actor: Actor, phrase: BalancePhrase, wallet: Wallet): CaptureResult {
  let account = activeAccount(wallet, phrase.accountId);
  if (account === null) {
    const currency = phrase.currency ?? undefined;
    const found = findAccountByName(wallet.accounts, phrase.accountName, { currency });
    if (found.account === null) {
      return missingAccount(phrase.accountName, found.candidates, currency ?? wallet.bareCurrency, "entry");
    }
    account = found.account;
  }
  if (phrase.currency !== null && phrase.currency !== account.currency) return mismatch(account, phrase.currency);
  const updated = setAccountBalance(db, actor.user.id, account.id, phrase.amountMinor);
  return { type: "balance", account: updated, balanceMinor: phrase.amountMinor };
}

/** Something expected that an entry may be: an open income line or a regular payment still due. */
export type Offer = { readonly type: "plan" | "payment"; readonly id: string; readonly name: string };

/** What this entry could be counted toward, if anything. Nothing is counted here. */
export function offerFor(db: Mon22rDb, { id: userId, timeZone }: User, transaction: Transaction): Offer | null {
  const month = monthContaining(new Date(transaction.occurredAt), timeZone);
  if (transaction.kind === "expense") {
    const found = findPaymentOf(db, userId, transaction, month);
    return found === null ? null : { type: "payment", id: found.payment.id, name: found.payment.name };
  }
  if (!bringsExpected(transaction) || isMatchedToExpectation(db, userId, transaction.id)) return null;
  const match = matchInflowToExpectation(listOpenExpectations(db, userId), { ...transaction, month });
  return match === null ? null : { type: "plan", id: match.expectation.id, name: match.expectation.name };
}

/**
 * The same phrase with an account the person has just picked or created for it. An amount written without
 * a currency is in the account's one; `readIn` is the currency whose decimal places it was read with.
 * Null when the account's currency has no such fraction.
 */
export function withAccount(
  phrase: ParsedPhrase,
  account: Account,
  side: AccountSide,
  readIn: string,
): ParsedPhrase | null {
  if (phrase.type === "limit") return phrase;
  if (phrase.type !== "transfer" || side !== "destination") {
    const amountMinor =
      phrase.currency === null ? inDecimalsOf(phrase.amountMinor, readIn, account.currency) : phrase.amountMinor;
    if (amountMinor === null) return null;
    return phrase.type === "transfer"
      ? { ...phrase, amountMinor, currency: account.currency, sourceId: account.id, sourceName: account.name }
      : { ...phrase, amountMinor, accountId: account.id };
  }
  const arrived = phrase.arrival ?? trailingArrival(phrase.destinationText, account.currency);
  return {
    ...phrase,
    destinationId: account.id,
    destinationText: account.name,
    ...(arrived === undefined ? {} : { arrival: arrived }),
  };
}

function trailingArrival(text: string, currency: string): TransferPhrase["arrival"] {
  const amount = splitTrailingAmount(text, currency)?.amount;
  return amount === undefined ? undefined : { amountMinor: amount.minor, currency: amount.currency };
}

/** `1200` read as 1200.00 dinars is 1200 yen: the same number in the minor units of another currency. */
export function inDecimalsOf(amountMinor: number, from: string, to: string): number | null {
  const shift = minorExponent(to) - minorExponent(from);
  const minor = shift >= 0 ? amountMinor * 10 ** shift : amountMinor / 10 ** -shift;
  return Number.isSafeInteger(minor) ? minor : null;
}

function sameDecimals(left: string, right: string): boolean {
  return minorExponent(left) === minorExponent(right);
}

export function missingAccount(
  name: string,
  candidates: readonly Account[],
  currency: string | null,
  side: AccountSide,
): CaptureResult {
  if (candidates.length > 1) return { type: "ambiguous_account", name, side, candidates };
  return { type: "unknown_account", name, side, currency };
}

function mismatch(account: Account, amountCurrency: string): CaptureResult {
  return {
    type: "currency_mismatch",
    accountName: account.name,
    accountCurrency: account.currency,
    amountCurrency,
  };
}
