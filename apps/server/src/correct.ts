import {
  claimUpdate,
  deleteTransaction,
  getTransaction,
  getTransferLegs,
  isUpdateHandled,
  listAccounts,
  type MessageLine,
  type Mon22rDb,
  moveMessageLinks,
  recordTransfer,
  type SettledPayment,
  saveMessageLines,
  type TransactionPatch,
} from "@mon22r/db";
import {
  type Account,
  type Category,
  LedgerError,
  type LedgerErrorCode,
  noteKey,
  type Transaction,
} from "@mon22r/domain";

import {
  applyReading,
  type CaptureResult,
  chooseCategory,
  entryOf,
  inDecimalsOf,
  isWritten,
  lacksSomething,
  missingAccount,
  readingContext,
} from "./capture.js";
import { correctEntry, recordEntry } from "./entries.js";
import {
  type Correction,
  type DraftPhrase,
  isMovement,
  isParsedPhrase,
  isPoliteness,
  isQuestionAside,
  type MessageItem,
  type MovementPhrase,
  type Reading,
} from "./intents.js";
import { readMessage } from "./phrases.js";
import {
  type Change,
  isInForce,
  isSetting,
  joinChanges,
  type SettingLine,
  takeBack,
  trackChanges,
} from "./settings.js";
import type { Actor } from "./view.js";
import { findAccountByName, pickAccount, readWallet } from "./wallet.js";

export type CorrectionResult =
  | {
      readonly type: "corrected";
      readonly transaction: Transaction;
      readonly settled: SettledPayment | null;
      /** Set when a `#tag` named a category that did not exist yet. */
      readonly createdCategory: Category | null;
    }
  | { readonly type: "removed"; readonly deleted: readonly Transaction[] }
  | { readonly type: "gone" }
  | { readonly type: "replayed" }
  | { readonly type: "no_account"; readonly currency: string }
  /** The other account holds another currency, so the amount in it is needed too. */
  | { readonly type: "amount_needed"; readonly account: Account }
  /** `ещё 50` cannot be added to this entry, so the new sum has to be written whole. */
  | { readonly type: "sum_needed" }
  | { readonly type: "rejected"; readonly code: LedgerErrorCode };

/** Applies what somebody wrote in reply to a confirmation, at most once per Telegram update. */
export function applyCorrection(
  db: Mon22rDb,
  actor: Actor,
  transactionId: string,
  correction: Correction,
  now: Date,
  updateId?: number,
): CorrectionResult {
  const { user } = actor;
  const apply = db.sqlite.transaction((): CorrectionResult => {
    if (updateId !== undefined && isUpdateHandled(db, updateId)) return { type: "replayed" };
    const existing = meantEntry(db, user.id, transactionId, correction);
    if (existing === null) return { type: "gone" };
    if (updateId !== undefined) claimUpdate(db, updateId, now);
    if (correction.remove === true) {
      return { type: "removed", deleted: deleteTransaction(db, user.id, existing.id) };
    }
    const amountMinor = correction.addMinor === undefined ? correction.amountMinor : sumOf(db, existing, correction);
    if (amountMinor === null) return { type: "sum_needed" };
    const place = placeFor(db, actor, existing, correction);
    if ("type" in place) return place;
    const { categoryId, created } = chooseCategory(
      db,
      user.id,
      {
        // Naming an entry that has no category yet files it the way a new one would be.
        note: existing.categoryId === null && existing.kind !== "transfer" ? (correction.note ?? "") : "",
        categoryName: correction.categoryName ?? null,
        categoryId: correction.categoryId,
        guess: existing.kind !== "income",
      },
      now,
    );
    const patch: TransactionPatch = {
      amountMinor,
      ...place,
      description: correction.note,
      occurredAt: correction.occurredAt,
      kind: correction.kind,
      categoryId: categoryId ?? undefined,
    };
    const other = getTransferLegs(db, user.id, existing.id)?.find(({ id }) => id !== existing.id);
    if (correction.keepsRate === true && amountMinor !== undefined && other !== undefined) {
      const counted = Math.round((other.amountMinor * amountMinor) / existing.amountMinor);
      correctEntry(db, actor, other.id, { amountMinor: counted }, now);
    }
    return { type: "corrected", ...correctEntry(db, actor, existing.id, patch, now), createdCategory: created };
  });
  return orRejected(apply);
}

/** `9500 р` in reply to `100 $ → 9 000 ₽` is about what arrived; an amount without a currency is about the row asked for. */
function meantEntry(db: Mon22rDb, userId: string, id: string, { currency }: Correction): Transaction | null {
  const named = getTransferLegs(db, userId, id)?.filter((leg) => leg.currency === currency) ?? [];
  return (named.length === 1 ? named[0] : undefined) ?? getTransaction(db, userId, id);
}

/**
 * What an entry costs after `ещё 50` or `на 100 дешевле`. Null when that would leave nothing of it, for another
 * currency, and for an exchange, where the words do not say which of its two sums they are about.
 */
function sumOf(db: Mon22rDb, existing: Transaction, { addMinor = 0, currency }: Correction): number | null {
  if (currency !== undefined && currency !== existing.currency) return null;
  const legs = getTransferLegs(db, existing.userId, existing.id);
  if (currency === undefined && legs !== null && legs[0].currency !== legs[1].currency) return null;
  const sum = existing.amountMinor + addMinor;
  return sum > 0 ? sum : null;
}

/** The account, currency and amount a corrected entry ends up with, as far as they change. */
function placeFor(
  db: Mon22rDb,
  actor: Actor,
  existing: Transaction,
  wanted: { readonly accountId?: string; readonly currency?: string | null; readonly amountMinor?: number },
):
  | Pick<TransactionPatch, "accountId" | "currency" | "amountMinor">
  | Extract<CorrectionResult, { type: "no_account" | "amount_needed" | "rejected" }> {
  const wallet = readWallet(db, actor.user, actor.telegramId);
  const named = wallet.accounts.find((account) => account.id === wanted.accountId && !account.archived);
  if (named !== undefined) {
    if (wanted.currency != null && wanted.currency !== named.currency) {
      return { type: "rejected", code: "currency_mismatch" };
    }
    if (named.currency !== existing.currency && wanted.amountMinor === undefined) {
      return { type: "amount_needed", account: named };
    }
    return { accountId: named.id, currency: named.currency };
  }
  const currency = wanted.currency ?? existing.currency;
  if (currency === existing.currency) return {};
  const account = pickAccount(db, actor.user.id, wallet, currency);
  if (account === null) return { type: "no_account", currency };
  // `евро` alone corrects the currency of the same number.
  const amountMinor = wanted.amountMinor ?? inDecimalsOf(existing.amountMinor, existing.currency, currency);
  if (amountMinor === null) return { type: "rejected", code: "invalid_amount" };
  return { accountId: account.id, currency, amountMinor };
}

/** One line of a message after the person changed the message. */
export type RevisedLine = {
  readonly item: MessageItem;
  readonly result: CaptureResult;
  /** False for a line that reads as before; it is here because its entry still belongs to the message. */
  readonly changed: boolean;
  /** The entry the line had, which a text that could not be read leaves as it was. */
  readonly existing: Transaction | null;
  readonly line: number;
};

/** What became of the limits, plans and balances a message had set, now that its text is different. */
export type RevisedSettings = {
  /** By line of the new text. */
  readonly lines: ReadonlyMap<number, SettingLine>;
  /** Names of what was taken back, and of what somebody has changed since. */
  readonly undone: readonly string[];
  readonly kept: readonly string[];
  /** Lines that are gone or could not be read while what they set is still in force. */
  readonly staying: readonly string[];
};

export type RevisionResult =
  | { readonly type: "replayed" }
  | {
      readonly type: "revised";
      readonly lines: readonly RevisedLine[];
      /** Entries whose line disappeared from the message. */
      readonly removed: readonly Transaction[];
      /** Entries that would have gone the same way, had the rest of the change been understood. */
      readonly held: readonly Transaction[];
      readonly settings: RevisedSettings;
    };

/**
 * An edited message means its entries should read the way the text reads now. Each line finds the one it was before:
 * a line that did not change is left alone with everything done to its entry since, a changed one corrects its entry
 * in place, an added one is written, and a removed one takes its entry along. The same goes for what a line has set,
 * as long as it is remembered how that was before.
 */
export function reviseMessage(
  db: Mon22rDb,
  actor: Actor,
  before: readonly MessageLine[],
  items: readonly MessageItem[],
  now: Date,
  options: {
    readonly updateId: number;
    readonly message: { readonly chatId: number; readonly messageId: number };
    /** The old text read as a whole, as far as it is remembered: a line alone does not know its heading. */
    readonly was?: readonly MessageItem[];
    /** Lines the bot had asked about. Those that are no entry yet are tried again even when they did not change. */
    readonly waiting?: ReadonlySet<number>;
    /** What the lines have set. Not known after a restart. */
    readonly settings?: ReadonlyMap<number, SettingLine>;
  },
): RevisionResult {
  const { user } = actor;
  const apply = db.sqlite.transaction((): RevisionResult => {
    if (isUpdateHandled(db, options.updateId)) return { type: "replayed" };
    claimUpdate(db, options.updateId, now);
    const read = (text: string): Reading | null =>
      readMessage(text, readingContext(db, actor, now))[0]?.reading ?? null;
    const old = before.map((line, index): OldLine => {
      const whole = options.was?.[index];
      const isWhole = whole !== undefined && sameText(whole.source, line.text);
      return { ...line, index, isWhole, reading: isWhole ? whole.reading : read(line.text) };
    });
    const pairs = pairLines(old, items);
    const saved: MessageLine[] = [];
    const lines: RevisedLine[] = [];
    const settings = new Map<number, SettingLine>();
    const left: Change[] = [];
    const staying: string[] = [];
    pairs.forEach(({ item, was }, line) => {
      const existing = was?.transactionId == null ? null : getTransaction(db, user.id, was.transactionId);
      const set = was === null ? undefined : options.settings?.get(was.index);
      const isWaiting = existing === null && was !== null && options.waiting?.has(was.index) === true;
      if (was !== null && !isWaiting && (saysTheSame(was, item) || (existing === null && !set && isGone(was, item)))) {
        saved.push({ text: item.source, transactionId: existing?.id ?? null });
        if (set !== undefined) settings.set(line, set);
        const result = existing === null ? (set?.result ?? null) : resultOf(db, user.id, existing);
        if (result !== null) lines.push({ item, result, changed: false, existing, line });
        return;
      }
      const { result, changes } = trackChanges(db, user.id, () => {
        // Where a limit was before is known then, so it does not have to be looked for. A change of it goes by the last one.
        const changes = item.reading.type === "limit" && item.reading.by !== undefined;
        const before = set?.result.type === "limit" && !changes ? null : (was?.reading ?? null);
        return reviseLine(db, actor, existing, before, item.reading, now);
      });
      if (was !== null && set !== undefined && !isWritten(result)) {
        settings.set(line, set);
        staying.push(was.text);
        saved.push({ text: was.text, transactionId: null });
        lines.push({ item, result, changed: true, existing, line });
        return;
      }
      const joined = joinChanges(set?.changes ?? [], changes);
      left.push(...joined.left);
      if (isSetting(result)) settings.set(line, { result, changes: joined.changes });
      const entry = entryOf(result);
      // The old entry goes only once the new reading is in the ledger: a line that became unreadable changes nothing.
      if (existing !== null && isWritten(result) && entry?.id !== existing.id) {
        moveLinks(db, existing, result);
        deleteTransaction(db, user.id, existing.id);
      }
      saved.push(
        was !== null && existing !== null && !isWritten(result)
          ? { text: was.text, transactionId: existing.id }
          : { text: item.source, transactionId: entry?.id ?? null },
      );
      lines.push({ item, result, changed: true, existing, line });
    });
    const paired = new Set(pairs.flatMap(({ was }) => (was === null ? [] : [was.index])));
    const gone = old.filter(
      ({ index, transactionId }) => !paired.has(index) && (transactionId !== null || options.settings?.has(index)),
    );
    const isUnderstood = lines.every(
      ({ item, result, existing }) =>
        isWritten(result) ||
        isPoliteness(item.reading) ||
        (existing === null && isQuestionAside(item.reading)) ||
        lacksSomething(item.reading, result),
    );
    const removed = isUnderstood
      ? gone.flatMap(({ transactionId }) =>
          transactionId === null ? [] : deleteTransaction(db, user.id, transactionId),
        )
      : [];
    const held = isUnderstood ? [] : gone;
    // What is held back stays with the message, so that the next change can still take it away.
    saveMessageLines(
      db,
      options.message,
      [...saved, ...held.map(({ text, transactionId }) => ({ text, transactionId }))],
      now,
    );
    held.forEach(({ index, text }, place) => {
      const set = options.settings?.get(index);
      if (set === undefined) return;
      settings.set(saved.length + place, set);
      staying.push(text);
    });
    if (isUnderstood) left.push(...gone.flatMap(({ index }) => options.settings?.get(index)?.changes ?? []));
    if (options.settings === undefined) {
      const isElsewhere = ({ index, reading }: OldLine) =>
        pairs.find(({ was }) => was?.index === index)?.item.reading.type !== reading?.type;
      staying.push(
        ...old.filter((line) => isElsewhere(line) && isInForce(db, user.id, line.reading)).map((line) => line.text),
      );
    }
    return {
      type: "revised",
      lines,
      removed,
      held: held.flatMap(({ transactionId }) => getTransaction(db, user.id, transactionId ?? "") ?? []),
      settings: { lines: settings, ...takeBack(db, user.id, left), staying },
    };
  });
  return apply();
}

/** Answers and corrections go on being about what stands in place of the entry, each side of a transfer apart. */
function moveLinks(db: Mon22rDb, existing: Transaction, result: CaptureResult): void {
  const rows = result.type === "transfer" ? result.transactions : result.type === "saved" ? [result.transaction] : [];
  const old = getTransferLegs(db, existing.userId, existing.id) ?? [existing];
  old.forEach(({ id }, side) => {
    const row = rows[side] ?? rows[0];
    if (row !== undefined) moveMessageLinks(db, id, row.id);
  });
}

type OldLine = MessageLine & {
  readonly index: number;
  readonly reading: Reading | null;
  /** False for a line read alone, so that what stood above it is not known. */
  readonly isWhole: boolean;
};

/**
 * Finds for each line of the new text the line it was before: the same text first, then the same thing at the same
 * price, the same thing, the same price, the same beginning, and what is left in the order it stands.
 */
function pairLines(
  before: readonly OldLine[],
  items: readonly MessageItem[],
): readonly { readonly item: MessageItem; readonly was: OldLine | null }[] {
  const free = [...before];
  const pairs = new Map<number, OldLine>();
  const pair = (matches: (was: OldLine, item: MessageItem, line: number) => boolean) => {
    items.forEach((item, line) => {
      if (pairs.has(line)) return;
      const found = free.findIndex((was) => matches(was, item, line));
      const [was] = found === -1 ? [] : free.splice(found, 1);
      if (was !== undefined) pairs.set(line, was);
    });
  };
  const sameName = (was: OldLine, item: MessageItem) => {
    const name = nameIn(item.reading);
    return name !== "" && name === nameIn(was.reading);
  };
  const samePrice = (was: OldLine, item: MessageItem) => {
    const price = priceIn(item.reading);
    return price !== null && price === priceIn(was.reading);
  };
  pair((was, item, line) => was.index === line && sameText(was.text, item.source));
  pair((was, item) => sameText(was.text, item.source));
  pair((was, item) => sameName(was, item) && samePrice(was, item));
  pair(sameName);
  pair(samePrice);
  // A line that cannot be read any more still begins the way it did.
  pair((was, item) => firstWord(was.text) === firstWord(item.source));
  pair((was, _, line) => was.index === line);
  pair(() => true);
  return items.map((item, line) => ({ item, was: pairs.get(line) ?? null }));
}

/** `350 кофе` instead of `кофе 350` changes nothing, while under another heading the same words say something else. */
function saysTheSame(was: OldLine, item: MessageItem): boolean {
  // `купил 100 евро` and `купил 200 евро` lack the same thing, and only their words tell them apart.
  const isHalf = item.reading.type === "unclear" && was.transactionId !== null;
  if (isHalf && wordsIn(was.text) !== wordsIn(item.source)) return false;
  if (JSON.stringify(was.reading) === JSON.stringify(item.reading)) return true;
  return !was.isWhole && !isMovement(item.reading) && sameText(was.text, item.source);
}

/** A line that had an entry once and does not any more: its entry stays cancelled when only the heading changes. */
function isGone(was: OldLine, item: MessageItem): boolean {
  return was.reading !== null && isParsedPhrase(was.reading) && sameText(was.text, item.source);
}

function firstWord(text: string): string {
  return /\p{L}+/u.exec(text)?.[0].toLowerCase() ?? "";
}

function wordsIn(text: string): string {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
}

function sameText(left: string, right: string): boolean {
  const plain = (value: string) => value.replace(/\s+/gu, " ").trim();
  return plain(left) === plain(right);
}

function nameIn(reading: Reading | null): string {
  if (reading === null) return "";
  if ("note" in reading) return noteKey(reading.note);
  if ("name" in reading) return noteKey(reading.name);
  if (reading.type === "limit") return noteKey(reading.categoryName);
  return reading.type === "balance" ? noteKey(reading.accountName) : "";
}

function priceIn(reading: Reading | null): number | null {
  return reading !== null && "amountMinor" in reading ? reading.amountMinor : null;
}

/** What was written down for an entry that is in the ledger already. */
function resultOf(db: Mon22rDb, userId: string, entry: Transaction): CaptureResult | null {
  const accounts = new Map(listAccounts(db, userId).map((account) => [account.id, account]));
  const legs = getTransferLegs(db, userId, entry.id);
  const from = accounts.get(legs?.[0].accountId ?? entry.accountId);
  if (from === undefined) return null;
  if (legs === null) return { type: "saved", transaction: entry, account: from, createdCategory: null, settled: null };
  const to = accounts.get(legs[1].accountId);
  return to === undefined ? null : { type: "transfer", transactions: legs, from, to };
}

function reviseLine(
  db: Mon22rDb,
  actor: Actor,
  existing: Transaction | null,
  before: Reading | null,
  reading: Reading,
  now: Date,
): CaptureResult {
  if (existing !== null && existing.kind !== "transfer" && isMovement(reading)) {
    return reviseMovement(db, actor, existing, before !== null && isMovement(before) ? before : null, reading, now);
  }
  const wasDated = before !== null && "dated" in before;
  return applyReading(
    db,
    actor,
    existing === null || wasDated ? reading : keepDay(reading, existing),
    now,
    before === null ? undefined : before,
  );
}

/** An undated line that replaces an entry stays on that entry's day. */
export function keepDay<Kind extends Reading>(reading: Kind, existing: Transaction): Kind {
  if (!("occurredAt" in reading) || reading.dated === true) return reading;
  return { ...reading, occurredAt: existing.occurredAt };
}

/**
 * Carries over what differs between the two texts and nothing else: the entry may have been moved to another
 * account, day or category with a button since, and may have got its amount or its note from another message.
 */
function reviseMovement(
  db: Mon22rDb,
  actor: Actor,
  existing: Transaction,
  before: MovementPhrase | DraftPhrase | null,
  phrase: MovementPhrase | DraftPhrase,
  now: Date,
): CaptureResult {
  const { user } = actor;
  const wallet = readWallet(db, user, actor.telegramId);
  if (phrase.accountName !== undefined && phrase.accountName !== before?.accountName) {
    const { currency } = existing;
    const { candidates } = findAccountByName(wallet.accounts, phrase.accountName, { currency });
    if (candidates.length < 2 || !candidates.some(({ id }) => id === existing.accountId)) {
      return missingAccount(phrase.accountName, candidates, currency, "entry");
    }
  }
  const currencyOf = (id: string | undefined) => wallet.accounts.find((account) => account.id === id)?.currency;
  /** The currency a text means, whatever has become of the entry since. */
  const meantIn = (said: MovementPhrase | DraftPhrase) =>
    ("currency" in said ? said.currency : null) ?? currencyOf(said.accountId) ?? wallet.bareCurrency;
  const isSameCurrency = before !== null && meantIn(before) === meantIn(phrase);
  // `кофе 350 наличными` without its last word goes where an entry goes that names no account.
  const usual = isSameCurrency ? pickAccount(db, user.id, wallet, existing.currency)?.id : undefined;
  const accountId = phrase.accountId === before?.accountId ? undefined : (phrase.accountId ?? usual);
  const isSameAmount = "amountMissing" in phrase || (isSameCurrency && amountIn(before) === phrase.amountMinor);
  // The entry was moved to another currency, and the new number is still in the old one.
  if (!isSameAmount && isSameCurrency && existing.currency !== meantIn(phrase)) {
    return { type: "rejected", code: "currency_mismatch" };
  }
  const currency = isSameCurrency ? existing.currency : meantIn(phrase);
  const amountMinor = isSameAmount ? undefined : inDecimalsOf(phrase.amountMinor, meantIn(phrase), currency);
  if (amountMinor === null) return { type: "rejected", code: "invalid_amount" };
  const place = placeFor(db, actor, existing, {
    accountId,
    amountMinor,
    currency: amountMinor === undefined ? undefined : currency,
  });
  if ("type" in place) return place.type === "amount_needed" ? { type: "rejected", code: "currency_mismatch" } : place;

  const isRenamed =
    phrase.note.length > 0 && noteKey(phrase.note) !== noteKey(before === null ? existing.description : before.note);
  const chosen = chooseCategory(
    db,
    user.id,
    {
      note: isRenamed ? phrase.note : "",
      categoryName: phrase.categoryName === before?.categoryName ? null : phrase.categoryName,
      categoryId: phrase.categoryId === before?.categoryId ? undefined : phrase.categoryId,
      guess: phrase.type !== "income",
    },
    now,
  );
  const isSameKind = before === null ? phrase.type === "expense" : phrase.type === before.type;
  const isSameDay =
    phrase.dated === before?.dated && (phrase.dated !== true || phrase.occurredAt === before?.occurredAt);
  const patch: TransactionPatch = {
    amountMinor,
    ...place,
    description: isRenamed ? phrase.note : undefined,
    kind: isSameKind ? undefined : phrase.type,
    occurredAt: isSameDay ? undefined : phrase.occurredAt,
    categoryId: chosen.categoryId ?? undefined,
  };
  const result = orRejected(() =>
    Object.values(patch).every((value) => value === undefined)
      ? { type: "same" as const, transaction: existing, settled: null }
      : { type: "corrected" as const, ...correctEntry(db, actor, existing.id, patch, now) },
  );
  if (result.type === "rejected") return result;
  const { transaction, settled } = result;
  const account = listAccounts(db, user.id).find((item) => item.id === transaction.accountId);
  if (account === undefined) return { type: "rejected", code: "account_not_found" };
  return { type: "saved", transaction, account, createdCategory: chosen.created, settled };
}

function amountIn(phrase: MovementPhrase | DraftPhrase | null): number | null {
  return phrase === null || "amountMissing" in phrase ? null : phrase.amountMinor;
}

/** Records the same thing again as of now. `closed` when the original is there but its account is archived. */
export function repeatEntry(
  db: Mon22rDb,
  actor: Actor,
  transactionId: string,
  now: Date,
  updateId: number,
):
  | { readonly type: "repeated"; readonly transaction: Transaction }
  | { readonly type: "gone" | "closed" | "replayed" } {
  const { user } = actor;
  const apply = db.sqlite.transaction(() => {
    if (isUpdateHandled(db, updateId)) return { type: "replayed" as const };
    const original = getTransaction(db, user.id, transactionId);
    if (original === null) return { type: "gone" as const };
    const open = new Set(
      listAccounts(db, user.id)
        .filter((account) => !account.archived)
        .map((account) => account.id),
    );
    const legs = getTransferLegs(db, user.id, original.id);
    if (![original, ...(legs ?? [])].every((leg) => open.has(leg.accountId))) return { type: "closed" as const };
    claimUpdate(db, updateId, now);
    if (legs !== null) {
      const [out, into] = legs;
      const [transaction] = recordTransfer(db, user.id, {
        fromAccountId: out.accountId,
        toAccountId: into.accountId,
        from: { minor: out.amountMinor, currency: out.currency },
        to: { minor: into.amountMinor, currency: into.currency },
        occurredAt: now.toISOString(),
        description: out.description,
        createdAt: now.toISOString(),
        createdBy: actor.telegramId,
      });
      return { type: "repeated" as const, transaction };
    }
    if (original.kind === "transfer") return { type: "gone" as const };
    const { transaction } = recordEntry(
      db,
      actor,
      {
        accountId: original.accountId,
        kind: original.kind,
        amountMinor: original.amountMinor,
        currency: original.currency,
        categoryId: original.categoryId,
        occurredAt: now.toISOString(),
        description: original.description,
      },
      now,
    );
    return { type: "repeated" as const, transaction };
  });
  return apply();
}

function orRejected<T>(run: () => T): T | { readonly type: "rejected"; readonly code: LedgerErrorCode } {
  try {
    return run();
  } catch (error) {
    if (error instanceof LedgerError) return { type: "rejected", code: error.code };
    throw error;
  }
}
