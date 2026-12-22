import { listRecentAmounts, type Mon22rDb, type SettledPayment } from "@mon22r/db";
import type { Account, LedgerErrorCode } from "@mon22r/domain";
import { InlineKeyboard } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";

import { action, callbackData } from "./callbacks.js";
import { type CaptureResult, entryOf, isWritten, type Outcome, readingContext } from "./capture.js";
import type { Question } from "./conversation.js";
import { buttons, createAccountLabel, onceOnLabel, screens, text, whenMonthlyLabel } from "./copy.js";
import { entryText, offerButton, viewEntry } from "./entry-view.js";
import { clip, formatMoney } from "./format.js";
import { isParsedPhrase, type MessageItem, type ParsedPhrase, type UnclearPhrase } from "./intents.js";
import { isAnyAccount, newAccountName } from "./language/setting.js";
import { isUnfinished, readCorrection } from "./phrases.js";
import { amountExpected } from "./plans.js";
import { isSetting } from "./settings.js";
import type { Actor, View } from "./view.js";
import { limitLine } from "./views/budget.js";
import { fit } from "./views/shared.js";
import { readWallet } from "./wallet.js";

const LIST_LIMIT = 20;
const OFFERS_LIMIT = 5;
/** Of a piece that was not written, enough to recognise it by. */
const QUOTE_LENGTH = 80;
const AMOUNT_BUTTONS = 3;
const ACCOUNT_CHOICES = 6;
const NUMBERS_PER_ROW = 5;

/**
 * What came of a message: one entry with its buttons, or a numbered list of what was written and what was not.
 * `isPart` when the message had more to it than these outcomes, so that a piece that failed has to be named.
 */
export function renderOutcomes(
  db: Mon22rDb,
  actor: Actor,
  outcomes: readonly Outcome[],
  now: Date,
  isPart = false,
): View {
  const [single] = outcomes;
  if (single !== undefined && outcomes.length === 1 && (!isPart || isWritten(single.result))) {
    return renderResult(db, actor, single.result, now);
  }
  const written = outcomes.filter(({ result }) => isWritten(result));
  const failed = outcomes.filter(({ result }) => !isWritten(result));
  const lines: string[] = [];
  const openers: InlineKeyboardButton[] = [];
  const offers: InlineKeyboardButton[] = [];
  written.slice(0, LIST_LIMIT).forEach(({ result }, index) => {
    const entry = entryOf(result);
    const body = entry === null ? renderResult(db, actor, result, now).text : entryText(db, actor, entry, now);
    lines.push([`${index + 1}. ${body}`, ...(result.type === "saved" ? savedNotes(result) : [])].join("\n"));
    const offer = entry === null ? null : offerButton(db, actor, entry);
    if (offer !== null) offers.push(offer);
    const data = entry === null ? null : callbackData(action.openEntry, [entry.id]);
    if (data !== null) openers.push(InlineKeyboard.text(String(index + 1), data));
  });
  if (written.length > LIST_LIMIT) lines.push(text.andMore(written.length - LIST_LIMIT));
  const limits = new Set(
    written.flatMap(({ result }) =>
      result.type === "saved" ? (limitLine(db, actor.user.id, result.transaction) ?? []) : [],
    ),
  );
  if (limits.size > 0) lines.push([...limits].join("\n"));
  // Why `надо купить хлеб 90, молоко 150` is not written is said once for all of it.
  const reasons = new Map<string, string[]>();
  for (const { source, result } of failed.slice(0, LIST_LIMIT)) {
    const quote = clip(source, QUOTE_LENGTH);
    const reason = failureReason(db, actor, result, now);
    if (reason === null) lines.push(text.notWritten(quote));
    else reasons.set(reason, [...(reasons.get(reason) ?? []), text.quoted(quote)]);
  }
  for (const [reason, quotes] of reasons) lines.push([...quotes, reason].join("\n"));
  if (failed.length > LIST_LIMIT) lines.push(text.andMore(failed.length - LIST_LIMIT));
  const rows: InlineKeyboardButton[][] = [];
  for (let index = 0; index < openers.length; index += NUMBERS_PER_ROW) {
    rows.push(openers.slice(index, index + NUMBERS_PER_ROW));
  }
  rows.push(...offers.slice(0, OFFERS_LIMIT).map((offer) => [offer]));
  if (written.length > 0) rows.push([InlineKeyboard.text(buttons.undoAll, action.undoAll)]);
  const title = written.length === 0 ? [] : [text.written(written.length)];
  return {
    text: fit([...title, ...lines].join("\n\n")),
    keyboard: rows.length === 0 ? undefined : InlineKeyboard.from(rows),
  };
}

/** What an entry has brought with it: a new category, and the payment it has settled. */
export function savedNotes({
  createdCategory,
  settled,
}: Pick<Extract<CaptureResult, { type: "saved" }>, "createdCategory" | "settled">): readonly string[] {
  return [
    ...(createdCategory === null ? [] : [text.newCategory(createdCategory.name)]),
    ...(settled === null ? [] : [settledText(settled)]),
  ];
}

/** Which payment an entry has settled, and for which month. */
export function settledText({ payment, month }: SettledPayment): string {
  return text.settled(payment.name, month.month);
}

/** What is wrong with a piece that was not written, where that is known. */
export function failureReason(db: Mon22rDb, actor: Actor, result: CaptureResult, now: Date): string | null {
  if (result.type === "unparsed" && result.reason === undefined) return null;
  return renderResult(db, actor, result, now).text;
}

export function renderResult(db: Mon22rDb, actor: Actor, result: CaptureResult, now: Date): View {
  const view = describeResult(db, actor, result, now);
  return isSetting(result) ? { ...view, keyboard: new InlineKeyboard().text(buttons.undo, action.undoAll) } : view;
}

function describeResult(db: Mon22rDb, actor: Actor, result: CaptureResult, now: Date): View {
  switch (result.type) {
    case "saved": {
      const view = viewEntry(db, actor, result.transaction, now);
      return { ...view, text: [view.text, ...savedNotes(result)].join("\n") };
    }
    case "transfer":
      return viewEntry(db, actor, result.transactions[0], now);
    case "plan": {
      const { plan, expectation } = result;
      return {
        text: text.planSaved(
          formatMoney(plan.amountMinor, plan.currency),
          plan.name,
          (plan.recurrence === "monthly" ? whenMonthlyLabel : onceOnLabel)(expectation),
        ),
      };
    }
    case "regular": {
      const { payment } = result;
      return {
        text: text.regularSaved(
          formatMoney(payment.amountMinor, payment.currency),
          payment.name,
          whenMonthlyLabel({ dayOfMonth: payment.dayOfMonth, year: payment.startYear, month: payment.startMonth }),
        ),
      };
    }
    case "limit": {
      if (result.limit === null) return { text: text.limitRemoved(result.category.name) };
      const body = text.limitSaved(result.category.name, formatMoney(result.limit.amountMinor, result.currency));
      return {
        text: result.createdCategory === null ? body : `${body}\n${text.newCategory(result.createdCategory.name)}`,
      };
    }
    case "no_limit":
      return { text: screens.noSuchLimit(clip(result.category.name)) };
    case "several_categories":
      return {
        text: text.severalCategories(
          clip(capitalized(result.name)),
          result.categories.map(({ name }) => clip(name)),
        ),
      };
    case "balance":
      return {
        text: text.balanceSaved(result.account.name, formatMoney(result.balanceMinor, result.account.currency)),
      };
    case "unparsed":
      return { text: unclearText(result.reason ?? "not_understood") };
    case "rejected":
      return { text: rejectedText(result.code) };
    case "no_account":
      return { text: text.noAccount(result.currency) };
    case "unknown_account":
      return { text: isNameless(result.name) ? text.askWhich[result.side] : text.noSuchAccount(result.name) };
    case "ambiguous_account":
      return { text: text.askAccount(result.name) };
    case "same_account":
      return { text: text.sameAccount(result.account.name) };
    case "arrival_amount_required":
      return { text: text.askArrival(result.from.name, result.to.name, result.to.currency) };
    case "currency_mismatch":
      return { text: text.currencyMismatch(result.accountName, result.accountCurrency, result.amountCurrency) };
  }
}

export function rejectedText(code: LedgerErrorCode): string {
  if (code === "category_not_found") return text.noSuchCategory;
  if (code === "invalid_amount") return text.badAmount;
  if (code === "currency_mismatch") return text.otherCurrency;
  return text.unparsed;
}

export function unclearText(reason: UnclearPhrase["reason"]): string {
  switch (reason) {
    case "future_date":
      return text.futureDate;
    case "no_such_day":
      return text.noSuchDay;
    case "not_yet":
      return text.notYet;
    case "other_rhythm":
      return text.otherRhythm;
    case "two_days":
      return text.twoDays;
    case "one_reminder":
      return text.oneReminder;
    case "spending_plan":
      return text.spendingPlan;
    case "no_category":
      return text.limitOfWhat;
    case "owed":
      return text.owed;
    case "no_amount":
      return text.noAmount;
    case "no_price":
      return text.badExchange;
    case "bad_amount":
      return text.badAmount;
    case "several":
      return text.severalPrices;
    case "bad_exchange":
      return text.badExchange;
    case "bad_balance":
      return text.badBalance;
    case "currency":
      return text.badCurrency;
    case "total_unknown":
      return text.totalUnknown;
    case "total_differs":
      return text.totalDiffers;
    case "total":
      return text.total;
    case "not_paid":
      return text.notPaid;
    case "paid_by_other":
      return text.paidByOther;
    case "either_way":
      return text.eitherWay;
    case "part":
      return text.partOfEntry;
    case "new_category":
      return text.newCategoryHow;
    case "new_account":
      return text.newAccountHow;
    case "not_understood":
      return text.unparsed;
  }
}

/** What to ask so that a piece of a message can still be written. Null when a question would not help. */
export function questionAbout(
  db: Mon22rDb,
  actor: Actor,
  item: MessageItem,
  result: CaptureResult,
  now: Date,
): { readonly question: Question; readonly view: View } | null {
  const { reading } = item;
  if ("amountMissing" in reading) {
    const keyboard = new InlineKeyboard();
    const expected = amountExpected(db, actor.user, reading, now);
    const recent = listRecentAmounts(db, actor.user.id, reading.note, AMOUNT_BUTTONS);
    const others = recent.filter(
      (item) => item.amountMinor !== expected?.amountMinor || item.currency !== expected.currency,
    );
    for (const { amountMinor, currency } of [...(expected === null ? [] : [expected]), ...others].slice(
      0,
      AMOUNT_BUTTONS,
    )) {
      const data = callbackData(action.answerAmount, [], `${amountMinor}:${currency}`);
      if (data !== null) keyboard.text(formatMoney(amountMinor, currency), data);
    }
    return {
      question: { type: "amount", draft: reading },
      view: { text: text.askAmount(clip(reading.note, QUOTE_LENGTH)), keyboard: withButtons(keyboard) },
    };
  }
  if (isUnfinished(reading)) {
    const words = clip(item.source, QUOTE_LENGTH);
    const body = reading.reason === "no_price" ? text.askPrice(words) : text.askAmount(words);
    return { question: { type: "words", item }, view: { text: body } };
  }
  if (reading.type === "unclear" && reading.reason === "bad_balance") {
    return {
      question: { type: "words", item: balanceMeant(db, actor, item.source, now) },
      view: { text: text.badBalance },
    };
  }
  if (!isParsedPhrase(reading)) return null;
  switch (result.type) {
    case "arrival_amount_required": {
      if (reading.type !== "transfer") return null;
      const phrase = {
        ...reading,
        sourceId: result.from.id,
        sourceName: result.from.name,
        destinationId: result.to.id,
        destinationText: result.to.name,
      };
      return {
        question: { type: "arrival", phrase, currency: result.to.currency },
        view: { text: text.askArrival(result.from.name, result.to.name, result.to.currency) },
      };
    }
    case "same_account": {
      if (reading.type !== "transfer") return null;
      const { account: named, side } = result;
      const others = readWallet(db, actor.user, actor.telegramId).accounts.filter(
        (account) => !account.archived && account.id !== named.id,
      );
      const body = side === "source" ? text.askSource(named.name) : text.askOtherAccount(named.name);
      return askAccount(reading, side, body, others, null);
    }
    case "currency_mismatch":
      return askInItsMoney(reading, readWallet(db, actor.user, actor.telegramId).accounts);
    case "ambiguous_account":
      return askAccount(reading, result.side, text.askAccount(result.name), result.candidates, null);
    case "unknown_account": {
      const { side, currency } = result;
      const name = newAccountName(result.name);
      const taken = reading.type === "transfer" ? [reading.sourceId, reading.destinationId] : [];
      const accounts = readWallet(db, actor.user, actor.telegramId).accounts.filter(
        (account) => !account.archived && !taken.includes(account.id),
      );
      const isAny = isNameless(name);
      const create = currency === null || isAny ? null : { name: capitalized(name), currency };
      return askAccount(reading, side, isAny ? text.askWhich[side] : text.askNewAccount(name), accounts, create);
    }
    case "no_account": {
      const create = { name: text.newAccountName(result.currency), currency: result.currency };
      const side = result.side ?? (reading.type === "transfer" ? "source" : "entry");
      return askAccount(reading, side, text.askNewCurrency(result.currency), [], create);
    }
    default:
      return null;
  }
}

/** `с карты на карту` and `вывел 5000` have named no account, so there is none to miss. */
function isNameless(name: string): boolean {
  return name === "" || isAnyAccount(name);
}

/** `вчера на карте было 45000`, then `40000`: the number is what that account holds, and a debt needs no minus. */
function balanceMeant(db: Mon22rDb, actor: Actor, source: string, now: Date): MessageItem {
  const context = readingContext(db, actor, now);
  const id = readCorrection(source, context)?.accountId;
  const name = context.accounts?.find((account) => account.id === id)?.name ?? "";
  const words = `остаток ${name}${/долг|задолж/iu.test(source) ? " в минусе на" : ""}`;
  return { source: words, reading: { type: "unclear", reason: "no_amount" } };
}

/** `снял 200 евро с карты`: the card holds other money, so it is asked how much of that has left. */
function askInItsMoney(
  reading: ParsedPhrase,
  accounts: readonly Account[],
): { readonly question: Question; readonly view: View } | null {
  if (reading.type !== "transfer") return null;
  const { amountMinor, currency } = reading;
  const [from, to] = [reading.sourceId, reading.destinationId].map((id) => accounts.find((item) => item.id === id));
  if (from === undefined || from.currency === currency) return null;
  const phrase = to?.currency === currency ? { ...reading, arrival: { amountMinor, currency } } : reading;
  return {
    question: { type: "arrival", phrase, currency: from.currency, isPaid: true },
    view: { text: text.amountNeeded(from.name, from.currency) },
  };
}

function askAccount(
  phrase: ParsedPhrase,
  side: "source" | "destination" | "entry",
  body: string,
  accounts: readonly Account[],
  create: { readonly name: string; readonly currency: string } | null,
): { readonly question: Question; readonly view: View } | null {
  const keyboard = new InlineKeyboard();
  for (const account of accounts.slice(0, ACCOUNT_CHOICES)) {
    const data = callbackData(action.answerAccount, [account.id]);
    if (data !== null) keyboard.text(clip(account.name, 32), data).row();
  }
  if (create !== null) keyboard.text(createAccountLabel(create.name, create.currency), action.createMissingAccount);
  const buttonsUnder = withButtons(keyboard);
  if (buttonsUnder === undefined) return null;
  return { question: { type: "account", phrase, side, create }, view: { text: body, keyboard: buttonsUnder } };
}

function withButtons(keyboard: InlineKeyboard): InlineKeyboard | undefined {
  return keyboard.inline_keyboard.some((row) => row.length > 0) ? keyboard : undefined;
}

function capitalized(value: string): string {
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}
