import {
  claimUpdate,
  countTowardPayment,
  createAccount,
  deleteLatestTransaction,
  deleteTransaction,
  expectationsClosedBy,
  getIncomeExpectation,
  getRegularPayment,
  getTransaction,
  getTransferLegs,
  hasAccess,
  isMatchedToExpectation,
  isUpdateHandled,
  latestTransaction,
  linkMessage,
  linksSince,
  listAccounts,
  listEntryMessages,
  listIncomePlans,
  listRegularPayments,
  listTransactions,
  type MessageLine,
  type MessageLink,
  type Mon22rDb,
  markRegularPayment,
  openLedger,
  readMessageLines,
  readMessageLinks,
  readPerson,
  recordRegularPayment,
  rememberPerson,
  revokeInvite,
  saveMessageLines,
  type TransactionPatch,
  transactionExists,
  updateIncomeExpectation,
  updatePerson,
} from "@mon22r/db";
import {
  type Account,
  bringsExpected,
  type CalendarMonth,
  LedgerError,
  matchInflowToExpectation,
  minorExponent,
  monthContaining,
  monthsBetween,
  noteKey,
  type Transaction,
  type User,
} from "@mon22r/domain";
import { Bot, type Context, InlineKeyboard, InputFile } from "grammy";
import type { Message } from "grammy/types";

import { deniesDone, dropsQuestion, isNotYet, saidDone, saysCreate, saysRemove, withoutYesOrNo } from "./answers.js";
import { action, readCallback } from "./callbacks.js";
import { applyMessage, entryOf, isWritten, type Outcome, readingContext, withAccount } from "./capture.js";
import {
  failureReason,
  questionAbout,
  rejectedText,
  renderOutcomes,
  renderResult,
  savedNotes,
  unclearText,
} from "./capture-view.js";
import { dropPressed, redraw, rewrite, say, show } from "./chat.js";
import {
  type Answered,
  type Asked,
  Conversations,
  type Question,
  type Reverted,
  type Said,
  type SetByMessage,
  type Waiting,
} from "./conversation.js";
import { buttons, commands, esc, monthOnceLabel, screens, text, toast, UNDONE, UNDONE_ALL, whenLabel } from "./copy.js";
import {
  applyCorrection,
  type CorrectionResult,
  keepDay,
  type RevisionResult,
  repeatEntry,
  reviseMessage,
} from "./correct.js";
import { addDays, atDay, localDay, parseDay } from "./days.js";
import { correctEntry } from "./entries.js";
import { askMoveTo, describeDeleted, editView, viewEntry } from "./entry-view.js";
import { formatMinor, formatMoney } from "./format.js";
import type { Runtime } from "./health.js";
import {
  CHANGING,
  type CommandName,
  type Correction,
  type DraftPhrase,
  isMovement,
  isParsedPhrase,
  isPoliteness,
  isQuestionAside,
  type MessageItem,
  type MovementPhrase,
  type ParsedPhrase,
  type Period,
  type QuestionPhrase,
  type Reading,
  type ReadingContext,
} from "./intents.js";
import type { RecentEntry } from "./language/fixes.js";
import { errorFields, type Logger, silentLogger } from "./log.js";
import type { OnboardingStep } from "./onboarding.js";
import {
  isCount,
  isUnfinished,
  namesOnlyDeeds,
  namesThing,
  plainAnswer,
  readAnswered,
  readCorrection,
  readFix,
  readMessage,
  readPlanEnd,
  readRecount,
  readSum,
} from "./phrases.js";
import { plainSalary, type ReceivedDetails, receiveExpectedIncome } from "./plans.js";
import { checkRecount } from "./recounts.js";
import { eveningReminder } from "./reminders.js";
import { namedAmong, putBack } from "./restore.js";
import { boundedRetry } from "./retry.js";
import { isInForce, isSetting, type SettingLine, takeBack } from "./settings.js";
import { createSetup, isSetupButton } from "./setup.js";
import { type Announcer, createAnnouncer, createSharing, invitationIn } from "./sharing.js";
import { confirmedId, messagesShowing, type Shown } from "./shown.js";
import { createStatements, downloadTelegramFile } from "./statements.js";
import type { Actor, View } from "./view.js";
import { accountsView } from "./views/accounts.js";
import { answerView, wantedFigure } from "./views/answer.js";
import { limitsView, plansView } from "./views/budget.js";
import { findView, lastView } from "./views/entries.js";
import { exportCsv } from "./views/export.js";
import { mentions, wordsOf } from "./views/match.js";
import { confirmLeave, peopleView, remindersView } from "./views/people.js";
import { dayView, monthScreen, weekView } from "./views/periods.js";
import { quickKeyboard } from "./views/quick.js";
import { clip, fit } from "./views/shared.js";
import { findAccountByName, pickAccount, readWallet } from "./wallet.js";

/** Longer than a 30-second long poll, far shorter than the library's default of 500 seconds. */
const API_TIMEOUT_SECONDS = 50;

/** Buttons whose first id is an entry. */
const ENTRY_ACTIONS: ReadonlySet<string> = new Set([
  action.undo,
  action.setCategory,
  action.setAccount,
  action.setKind,
  action.setDay,
  action.closePlan,
  action.countPayment,
  action.showEntry,
  action.openEntry,
  action.editEntry,
  action.repeat,
]);
/** Buttons of a message that lists several entries. */
const ENTRY_LISTS: ReadonlySet<string> = new Set([action.openEntry, action.last]);
/** How the previous release confirmed a plan. Its message has neither buttons nor links. */
const PLAN_SAVED = /^План «.+» сохранён/u;
/** Buttons that say a payment was made or an income has come. */
const DUE: ReadonlySet<string> = new Set([action.payRegular, action.incomeArrived]);
/** `аренда теперь 70000`, `подорожал интернет`, `зп подняли`. */
const NEW_PRICE = /(?:^|\s)(?:теперь|(?:подорожа|подешеве|ста)л[аио]?|вырос(?:л[аи])?|(?:подня|повыси)ли)(?=[\s,]|$)/iu;
/** Stands before the account id in the link of a question about an entry that moves to that account. */
const MOVES_TO = "account:";
/** Stands in the link of the question which entry a message corrects. */
const WHICH_ENTRY = "entry:";
/** Stands in the link of a sum that the other side of an exchange was counted from: `100`, and then `по 117`. */
const BEFORE_RATE = "rate:";

/** What became of an answer to a question. After a hint nothing has changed, and the question still stands. */
type Heard = "settled" | "hinted";

type Session = { readonly actor: Actor | null; readonly step: OnboardingStep };

/** One update from somebody whose ledger is ready. */
type Turn = {
  readonly ctx: Context;
  readonly actor: Actor;
  readonly chatId: number;
  readonly updateId: number;
  /** When the person wrote or pressed. A message that waited for the server keeps its own time. */
  readonly at: Date;
};

export function createBot(input: {
  readonly token: string;
  readonly db: Mon22rDb;
  readonly allowed: ReadonlySet<number>;
  readonly miniAppUrl?: string;
  readonly now?: () => Date;
  readonly downloadFile?: (filePath: string) => Promise<Uint8Array>;
  readonly log?: Logger;
  readonly runtime?: Runtime;
  /** Alternative Bot API root: a local Bot API server, or a stub in tests. */
  readonly apiRoot?: string;
  /** Skips the `getMe` call at start. Tests pass it. */
  readonly botInfo?: Bot["botInfo"];
}): { readonly bot: Bot; readonly announce: Announcer } {
  const { db, allowed } = input;
  const log = input.log ?? silentLogger;
  const appUrl = isMiniAppUrl(input.miniAppUrl) ? input.miniAppUrl : undefined;
  const appKeyboard = appUrl === undefined ? undefined : new InlineKeyboard().webApp(buttons.app, appUrl);
  const bot = new Bot(input.token, {
    client: {
      timeoutSeconds: API_TIMEOUT_SECONDS,
      ...(input.apiRoot === undefined ? {} : { apiRoot: input.apiRoot }),
    },
    ...(input.botInfo === undefined ? {} : { botInfo: input.botInfo }),
  });
  const now = input.now ?? (() => new Date());
  const apiRoot = input.apiRoot ?? "https://api.telegram.org";
  const download = input.downloadFile ?? ((filePath: string) => downloadTelegramFile(apiRoot, input.token, filePath));
  const announce = createAnnouncer({ db, api: bot.api, allowed, log, now });
  const setup = createSetup({ db, appKeyboard });
  const statements = createStatements({ db, log, download, appKeyboard });
  const sharing = createSharing({ db, allowed, log, announce, appKeyboard });
  const conversations = new Conversations();

  // Dropped connections, 5xx answers, and short flood limits get a few quick retries, then the handler sees the error.
  bot.api.config.use(boundedRetry());
  bot.api.config.use(async (prev, method, payload, signal) => {
    const result = await prev(method, payload, signal);
    if (method === "getUpdates" && input.runtime !== undefined) input.runtime.lastPollAt = Date.now();
    return result;
  });

  bot.catch((failure) => {
    log.error("bot update failed", { updateId: failure.ctx.update.update_id, ...errorFields(failure.error) });
  });

  bot.use(async (ctx, next) => {
    const id = ctx.from?.id;
    if (id === undefined || !(hasAccess(db, allowed, id) || isInvitation(ctx) || isLeaving(ctx, id))) {
      log.warn("bot access denied", { updateId: ctx.update.update_id, chatType: ctx.chat?.type });
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: toast.denied });
      else if (ctx.chat?.type === "private") await say(ctx, text.denied);
      return;
    }
    if (ctx.chat?.type !== undefined && ctx.chat.type !== "private") return;
    if (hasAccess(db, allowed, id)) keepName(id, nameOf(ctx));
    if (isClosed(id)) {
      const data = ctx.callbackQuery?.data;
      const actor = loadSession(id).actor;
      if (data === action.leave && actor !== null) await sharing.leave(ctx, actor);
      else await say(ctx, text.ledgerClosed, new InlineKeyboard().text(buttons.leave, action.leave));
      if (data !== undefined) await ctx.answerCallbackQuery();
      return;
    }
    await next();
  });

  /** The way out of a closed ledger is open to people who had access only through its owner, too. */
  function isLeaving(ctx: Context, telegramId: number): boolean {
    return ctx.callbackQuery?.data === action.leave && isClosed(telegramId);
  }

  /** A shared ledger whose owner lost access. Somebody with access of their own can only leave it. */
  function isClosed(telegramId: number): boolean {
    const session = openLedger(db, telegramId);
    if (session?.role !== "member") return false;
    return session.user.telegramId === null || !allowed.has(session.user.telegramId);
  }

  /** The only things a person without access can do: open an invitation, and accept or decline it. */
  function isInvitation(ctx: Context): boolean {
    if (ctx.chat?.type !== "private") return false;
    if (ctx.message !== undefined) return invitationIn(ctx.message.text) !== null;
    const prefix = readCallback(ctx.callbackQuery?.data ?? "")?.prefix;
    return prefix === action.joinLedger || prefix === action.declineInvite;
  }

  function keepName(telegramId: number, name: string): void {
    if (name.length > 0 && readPerson(db, telegramId).name !== name) rememberPerson(db, telegramId, name, now());
  }

  function loadSession(telegramId: number): Session {
    const session = openLedger(db, telegramId);
    if (session === null) return { actor: null, step: "currency" };
    // A member joins a ledger that is already set up.
    const step = session.role === "member" ? "ready" : setup.stepOf(session.user);
    return { actor: { telegramId, ...session }, step };
  }

  // Buttons

  bot.on("callback_query:data", async (ctx) => {
    let answer: string | undefined;
    try {
      answer = await handleButton(ctx, ctx.callbackQuery.data);
    } catch (error) {
      log.error("callback failed", { updateId: ctx.update.update_id, ...errorFields(error) });
      // The button may already have changed the entry before the redraw failed, so this cannot claim otherwise.
      answer = toast.failedAction;
    } finally {
      await ctx.answerCallbackQuery(answer === undefined ? undefined : { text: answer }).catch(() => undefined);
    }
  });

  async function handleButton(ctx: Context, data: string): Promise<string | undefined> {
    const from = ctx.from;
    const chatId = ctx.chat?.id;
    if (from === undefined || chatId === undefined) return undefined;
    const parsed = readCallback(data);
    // An invitation works before there is a ledger, and for somebody who has one of their own.
    if (parsed?.prefix === action.joinLedger) {
      await sharing.join(ctx, { telegramId: from.id, name: nameOf(ctx) }, parsed.argument ?? "", now());
      return undefined;
    }
    if (parsed?.prefix === action.declineInvite) {
      await redraw(ctx, { text: text.inviteDeclined });
      return undefined;
    }
    const { actor, step } = loadSession(from.id);
    if (isSetupButton(data)) {
      await setup.press(ctx, from.id, actor?.user ?? null, step, data);
      return undefined;
    }
    if (step !== "ready" || actor === null) {
      if (step !== "ready") await setup.ask(ctx, step);
      return undefined;
    }
    if (parsed === null) return undefined;
    const turn: Turn = { ctx, actor, chatId, updateId: ctx.update.update_id, at: now() };
    return pressed(turn, parsed.prefix, parsed.ids, parsed.argument);
  }

  async function pressed(
    turn: Turn,
    prefix: string,
    ids: readonly string[],
    argument: string | null,
  ): Promise<string | undefined> {
    const { ctx, actor, at } = turn;
    const { user } = actor;
    const [first, second] = ids;
    if (first !== undefined && ENTRY_ACTIONS.has(prefix) && isForeign(actor, first)) return toast.otherLedger;
    switch (prefix) {
      case action.undo: {
        if (first === undefined) return undefined;
        const shown = messagesShowing(db, actor, [first], pressedId(ctx));
        const closed = expectationsClosedBy(db, user.id, [first]);
        const deleted = deleteTransaction(db, user.id, first);
        if (deleted.length === 0) {
          // It was removed from elsewhere, and this message still shows it as if it were there.
          const told = ctx.callbackQuery?.message?.text;
          if (told !== undefined && !told.startsWith(UNDONE))
            await redraw(ctx, { text: text.undone(esc(entryIn(told))) });
          return toast.alreadyUndone;
        }
        rememberReverted(turn, { type: "removed", before: deleted, closed }, shown, pressedId(ctx));
        await redraw(ctx, { text: text.undone(describeDeleted(db, user.id, deleted).join("\n")) });
        announce.changed(shown);
        return undefined;
      }
      case action.undoAll:
        return undoMessage(turn);
      case action.setCategory:
        return second === undefined ? undefined : change(turn, first, { categoryId: second }, toast.categoryGone);
      case action.setAccount: {
        if (second === undefined) return undefined;
        const account = listAccounts(db, user.id).find((item) => item.id === second);
        const isOpen = account !== undefined && !account.archived;
        const answer = await change(turn, first, isOpen ? { accountId: second } : {}, toast.accountClosed);
        return answer ?? (isOpen ? toast.movedTo(account.name) : toast.accountClosed);
      }
      case action.setKind:
        return isKind(argument) ? change(turn, first, { kind: argument }) : undefined;
      case action.setDay: {
        const entry = first === undefined ? null : getTransaction(db, user.id, first);
        const back = Number(argument);
        if (entry === null) return toast.alreadyUndone;
        if (!Number.isInteger(back) || back < 0 || back > 2) return undefined;
        const day = addDays(localDay(at, user.timeZone), -back);
        const occurredAt = atDay(day, user.timeZone, new Date(entry.occurredAt)).toISOString();
        return change(turn, first, { occurredAt });
      }
      case action.closePlan:
      case action.countPayment: {
        const accept = prefix === action.closePlan ? closeOffer : countOffer;
        const answer = accept(db, user, first, second);
        const transaction = first === undefined ? null : getTransaction(db, user.id, first);
        if (transaction === null) return answer;
        await (isEntryList(ctx) ? dropPressed(ctx) : redraw(ctx, viewEntry(db, actor, transaction, at)));
        return answer;
      }
      case action.showEntry:
      case action.editEntry:
      case action.openEntry: {
        const entry = first === undefined ? null : getTransaction(db, user.id, first);
        if (entry === null) return toast.alreadyUndone;
        const view = prefix === action.editEntry ? editView(db, actor, entry, at) : viewEntry(db, actor, entry, at);
        const messageId = prefix === action.openEntry ? await show(ctx, view) : await redraw(ctx, view);
        linkReply(turn, messageId, [entry.id]);
        return undefined;
      }
      case action.repeat:
        return first === undefined ? undefined : repeat(turn, first);
      case action.answerAmount:
      case action.answerAccount:
      case action.createMissingAccount:
        return answerByButton(turn, prefix, first, argument);
      case action.commitImport: {
        const written = first === undefined ? undefined : await statements.commit(ctx, actor, first);
        if (written === undefined || typeof written === "string") return written;
        announce.statement(actor, written.created, written.account);
        return undefined;
      }
      case action.cancelImport:
        return first === undefined ? undefined : statements.cancel(ctx, actor, first);
      case action.importAccount:
        return first === undefined || second === undefined
          ? undefined
          : statements.chooseAccount(ctx, actor, first, second);
      case action.day:
      case action.week:
      case action.month:
      case action.plans:
      case action.last: {
        const view = screen(turn, prefix, argument);
        if (view !== null) await redraw(ctx, view);
        return undefined;
      }
      case action.payRegular:
      case action.skipRegular:
        return answerPayment(turn, prefix, first, argument);
      case action.incomeArrived:
        return first === undefined ? undefined : receiveIncome(turn, first);
      case action.invite:
        await show(ctx, sharing.invite(ctx, actor, at));
        return undefined;
      case action.revokeInvite:
        if (actor.role !== "owner") return toast.ownerOnly;
        if (first === undefined) return undefined;
        await redraw(ctx, {
          text: revokeInvite(db, user.id, actor.telegramId, first, at) ? text.inviteRevoked : text.inviteNotRevoked,
        });
        return undefined;
      case action.askRemoveMember:
        return sharing.askRemove(ctx, actor, Number(argument));
      case action.removeMember:
        return sharing.remove(ctx, actor, Number(argument));
      case action.askLeave: {
        const ownerId = user.telegramId;
        await redraw(ctx, confirmLeave(ownerId === null ? "" : readPerson(db, ownerId).name));
        return undefined;
      }
      case action.leave:
        await sharing.leave(ctx, actor);
        return undefined;
      case action.people:
        await redraw(ctx, peopleView(db, actor, now()));
        return undefined;
      case action.reminders:
        if (!setReminder(actor, argument, at)) return undefined;
        await redraw(ctx, remindersView(db, actor));
        return toast.saved;
      default:
        return undefined;
    }
  }

  /** True for an entry of a ledger this person worked with before. Its buttons are still in the chat. */
  function isForeign(actor: Actor, id: string): boolean {
    return getTransaction(db, actor.user.id, id) === null && transactionExists(db, id);
  }

  /**
   * Applies a button's change to an entry and redraws it. Returns what went wrong, if anything did.
   * `gone` says so about the category or the account of the button, removed after the button was drawn:
   * the redrawn entry then offers what there is now.
   */
  async function change(
    turn: Turn,
    id: string | undefined,
    patch: TransactionPatch,
    gone: string = toast.notChanged,
  ): Promise<string | undefined> {
    const { ctx, actor, at } = turn;
    const entry = id === undefined ? null : getTransaction(db, actor.user.id, id);
    if (entry === null) return id === undefined ? undefined : toast.alreadyUndone;
    const shown = messagesShowing(db, actor, [entry.id], pressedId(ctx));
    let transaction = entry;
    let answer: string | undefined;
    try {
      if (Object.keys(patch).length > 0) transaction = correctEntry(db, actor, entry.id, patch, at).transaction;
    } catch (error) {
      if (!(error instanceof LedgerError)) throw error;
      answer = error.code.endsWith("not_found") ? gone : toast.notChanged;
    }
    await redraw(ctx, viewEntry(db, actor, transaction, at));
    announce.changed(shown);
    return answer;
  }

  /** Takes back everything one message did: its entries, and the limits, plans and balances it set. */
  async function undoMessage(turn: Turn): Promise<string | undefined> {
    const { ctx, actor, chatId } = turn;
    const messageId = pressedId(ctx);
    if (messageId === undefined) return undefined;
    const links = readMessageLinks(db, { chatId, messageId });
    const ids = links.flatMap(({ transactionId }) => transactionId ?? []);
    if (ids.some((id) => isForeign(actor, id))) return toast.otherLedger;
    const shown = messagesShowing(db, actor, ids, messageId);
    const closed = expectationsClosedBy(db, actor.user.id, ids);
    const record = conversations.settingsOf(chatId, messageId, actor.user.id);
    const apply = db.sqlite.transaction(() => ({
      deleted: ids.flatMap((id) => deleteTransaction(db, actor.user.id, id)),
      ...(record === null ? { undone: [], kept: [] } : undoSettings(turn, record)),
    }));
    const { deleted, undone, kept } = apply();
    rememberReverted(turn, { type: "removed", before: deleted, closed }, shown, messageId);
    // After a restart the way back is forgotten, and the person has to know what stays.
    const staying = record === null ? inForce(turn, links) : [];
    const parts = [
      ...(deleted.length === 0 ? [] : [text.undoneAll(describeDeleted(db, actor.user.id, deleted))]),
      ...(undone.length === 0 ? [] : [text.settingsUndone(undone)]),
      ...(kept.length === 0 ? [] : [text.settingsKept(kept)]),
    ];
    if (deleted.length === 0 && undone.length === 0) {
      if (kept.length > 0) await say(ctx, parts.join("\n\n"));
      if (kept.length > 0) return undefined;
      if (staying.length > 0) return toast.tooLate;
      return record === null || record.isTakenBack ? toast.alreadyUndone : toast.nothingChanged;
    }
    if (staying.length > 0) parts.push(text.settingsStay(staying));
    await redraw(ctx, { text: fit(parts.join("\n\n")) });
    announce.changed(shown);
    return undefined;
  }

  /** What a confirmation shows besides entries, as far as the ledger still says the same. */
  function inForce({ actor, at }: Turn, links: readonly MessageLink[]): readonly string[] {
    const context = readingContext(db, actor, at);
    return links
      .map((link) => link.text)
      .filter((said) => said !== "" && isInForce(db, actor.user.id, readMessage(said, context)[0]?.reading));
  }

  /** Takes back what a message has set. Something that was changed since then can still be taken back later. */
  function undoSettings({ actor }: Turn, record: SetByMessage): ReturnType<typeof takeBack> {
    const changes = [...record.lines.values()].flatMap((line) => line.changes);
    const result = record.isTakenBack ? { undone: [], kept: [], left: [] } : takeBack(db, actor.user.id, changes);
    const left = new Set(result.left);
    const lines = new Map(
      [...record.lines].map(([line, set]) => [line, { ...set, changes: set.changes.filter((item) => left.has(item)) }]),
    );
    conversations.rememberSettings({ ...record, lines, isTakenBack: left.size === 0 }, false);
    return result;
  }

  async function repeat(turn: Turn, id: string): Promise<string | undefined> {
    const { ctx, actor, at } = turn;
    const result = repeatEntry(db, actor, id, at, turn.updateId);
    if (result.type !== "repeated") {
      return { gone: toast.alreadyUndone, closed: toast.accountClosed, replayed: undefined }[result.type];
    }
    const { transaction } = result;
    const said = ctx.message ?? ctx.editedMessage;
    // `повтори` stands for the entry it made: changing that message later changes the entry.
    if (said !== undefined) {
      const lines = [{ text: said.text ?? "", transactionId: transaction.id }];
      saveMessageLines(db, { chatId: turn.chatId, messageId: said.message_id }, lines, now());
    }
    await confirm(turn, [transaction], () => show(ctx, viewEntry(db, actor, transaction, at)));
    return toast.repeated;
  }

  /** `Оплачено` and `Пропустить`, under a reminder or on the screen of plans. */
  async function answerPayment(
    turn: Turn,
    prefix: string,
    paymentId: string | undefined,
    argument: string | null,
    said: ReceivedDetails = {},
  ): Promise<string | undefined> {
    const { ctx, actor, at } = turn;
    const { user } = actor;
    const month = readMonth(argument);
    const payment = paymentId === undefined ? null : getRegularPayment(db, user.id, paymentId);
    if (month === null || payment === null) return toast.paymentGone;
    if (prefix === action.skipRegular) {
      if (!markRegularPayment(db, user.id, payment.id, month, "skipped", at)) return toast.alreadyRecorded;
      const skipped = { text: text.skippedPayment(payment.name, monthOnceLabel(month.year, month.month)) };
      await redraw(ctx, isPlansScreen(ctx) ? plansView(db, actor, month, at) : skipped);
      return toast.skipped;
    }
    const wallet = readWallet(db, user, actor.telegramId);
    const account =
      wallet.accounts.find((item) => item.id === (said.accountId ?? payment.accountId) && !item.archived) ??
      pickAccount(db, user.id, wallet, payment.currency);
    if (account === null) return toast.noAccount(payment.currency);
    const result = recordRegularPayment(
      db,
      user.id,
      {
        paymentId: payment.id,
        month,
        accountId: account.id,
        amountMinor: said.amountMinor,
        occurredAt: said.occurredAt ?? at.toISOString(),
        createdBy: actor.telegramId,
      },
      at,
    );
    await showRecorded(turn, result.transaction, () => plansView(db, actor, month, at), result.status === "created");
    return result.status === "created" ? toast.saved : toast.alreadyRecorded;
  }

  async function receiveIncome(
    turn: Turn,
    expectationId: string,
    said: ReceivedDetails = {},
  ): Promise<string | undefined> {
    const { actor, at } = turn;
    const expected = getIncomeExpectation(db, actor.user.id, expectationId);
    if (expected === null) return toast.planGone;
    const result = receiveExpectedIncome(db, actor, expectationId, at, said);
    if (result.type !== "received") {
      return result.type === "closed" ? toast.alreadyClosed : toast.noAccount(expected.currency);
    }
    await showRecorded(turn, result.transaction, () => plansView(db, actor, expected, at), result.created);
    return result.created ? toast.saved : toast.closed;
  }

  /** The screen of plans stays a screen; a reminder turns into the entry it led to. */
  async function showRecorded(
    turn: Turn,
    transaction: Transaction,
    plans: () => View,
    created: boolean,
  ): Promise<void> {
    const { ctx, actor, at } = turn;
    if (isPlansScreen(ctx)) {
      await redraw(ctx, plans());
      if (created) announce.entries(actor, [transaction]);
      return;
    }
    const entry = created ? [transaction] : [];
    const view = viewEntry(db, actor, transaction, at);
    const said = ctx.message ?? ctx.editedMessage;
    // Changing the answer later changes the entry, and so does another answer to the same reminder.
    for (const message of [said, said?.reply_to_message]) {
      if (message !== undefined) linkReply(turn, message.message_id, [transaction.id], "about");
    }
    await confirm(turn, entry, () => (ctx.callbackQuery === undefined ? show(ctx, view) : redraw(ctx, view)), [
      transaction.id,
    ]);
  }

  /**
   * `Уже оплачено?` answered in words: `да`, or what was paid this time, `67000 с наличных`.
   * Returns false when the replied message is no such question or the words are no answer to it.
   */
  async function answerReminder(turn: Turn, answered: Message, message: string): Promise<boolean> {
    const { ctx, actor, at } = turn;
    const { user } = actor;
    const offered = buttonsOf(answered);
    const [due, second] = offered.filter(({ prefix }) => DUE.has(prefix));
    const id = due?.ids[0];
    // The screen of plans has such buttons too, for several payments at once.
    if (due === undefined || id === undefined || second !== undefined) return false;
    if (offered.some(({ prefix }) => prefix === action.plans)) return false;
    const planned =
      due.prefix === action.payRegular ? getRegularPayment(db, user.id, id) : getIncomeExpectation(db, user.id, id);
    const plain = message.trim();
    if (isNotYet(plain)) {
      await say(ctx, due.prefix === action.payRegular ? text.notPaidYet : text.notReceivedYet);
      return true;
    }
    const done = saidDone(plain);
    const details = done?.details ?? plain;
    let said: ReceivedDetails = {};
    if (details !== "") {
      const context = readingContext(db, actor, at);
      const read = readCorrection(details, { ...context, bareCurrency: planned?.currency ?? context.bareCurrency });
      const { amountMinor, currency, accountId, accountName, occurredAt, ...rest } = read ?? {
        unclear: "not_understood",
      };
      if (Object.values(rest).some(isPresent)) {
        // `кофе 350` under a reminder is an entry of its own, but `да, …` can only be about the reminder.
        if (done?.leads !== true) return false;
        await say(ctx, text.dueHint);
        return true;
      }
      if (accountName !== undefined) {
        await say(ctx, text.dueAccount(accountName));
        return true;
      }
      const account = accountOf(actor, accountId);
      if (
        planned !== null &&
        [currency, account?.currency].some((item) => item !== undefined && item !== planned.currency)
      ) {
        await say(ctx, text.paymentCurrency(planned.currency));
        return true;
      }
      said = { amountMinor, accountId: account?.id, occurredAt };
    }
    // `спасибо` is no answer.
    if (done === null && !Object.values(said).some(isPresent)) return false;
    const outcome =
      due.prefix === action.payRegular
        ? await answerPayment(turn, due.prefix, id, due.argument, said)
        : await receiveIncome(turn, id, said);
    if (outcome !== undefined && outcome !== toast.saved) await say(ctx, outcome);
    return true;
  }

  function setReminder(actor: Actor, argument: string | null, at: Date): boolean {
    const person = readPerson(db, actor.telegramId);
    if (argument === "shared") updatePerson(db, actor.telegramId, { notifyShared: !person.notifyShared }, at);
    else if (argument === "digest") updatePerson(db, actor.telegramId, { weeklyDigest: !person.weeklyDigest }, at);
    else if (argument === "off") updatePerson(db, actor.telegramId, { reminderMinute: null }, at);
    else {
      const minute = /^\d{1,4}$/.test(argument ?? "") ? Number(argument) : Number.NaN;
      if (!(minute >= 0 && minute < 1440)) return false;
      updatePerson(db, actor.telegramId, eveningReminder(minute, actor.user, at), at);
    }
    return true;
  }

  // Messages

  bot.on("message:document", async (ctx) => {
    const { actor, step } = loadSession(ctx.from.id);
    if (step !== "ready" || actor === null) await say(ctx, text.setupFirst);
    else await statements.upload(ctx, actor);
  });

  bot.on(["message:text", "message:caption"], async (ctx) => {
    await guarded(ctx, () => handleText(ctx, ctx.from.id, wordsIn(ctx)));
  });

  bot.on("edited_message", async (ctx) => {
    await guarded(ctx, () => handleEdit(ctx));
  });

  bot.on(["message:voice", "message:video_note"], async (ctx) => {
    await say(ctx, text.voice);
  });

  // Only what a person sends. Service messages, such as a pinned message or a changed photo, need no answer.
  bot.on(
    [
      "message:photo",
      "message:video",
      "message:audio",
      "message:animation",
      "message:sticker",
      "message:location",
      "message:contact",
      "message:poll",
      "message:dice",
      "message:story",
    ],
    async (ctx) => {
      await say(ctx, text.unsupported);
    },
  );

  async function guarded(ctx: Context, handle: () => Promise<void>): Promise<void> {
    try {
      await handle();
    } catch (error) {
      // A rule violation the parser let through is the user's to fix; anything else is ours.
      if (error instanceof LedgerError) {
        log.warn("text rejected", { updateId: ctx.update.update_id, code: error.code });
        await say(ctx, text.unparsed);
        return;
      }
      log.error("text failed", { updateId: ctx.update.update_id, ...errorFields(error) });
      await say(ctx, text.failed);
    }
  }

  async function handleText(ctx: Context, telegramId: number, message: string): Promise<void> {
    const token = invitationIn(message);
    if (token !== null) {
      await sharing.offer(ctx, telegramId, token, now());
      return;
    }
    const { actor, step } = loadSession(telegramId);
    const slash = /^\/([a-z0-9_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(message.trim());
    const command = slash?.[1]?.toLowerCase();
    if (step !== "ready") {
      if (command === "start" || command === "help") await setup.greet(ctx, step);
      else if (command !== undefined) await setup.ask(ctx, step);
      else await setup.answer(ctx, telegramId, actor?.user ?? null, step, message);
      return;
    }
    const chatId = ctx.chat?.id;
    if (actor === null || chatId === undefined) return;
    const turn: Turn = { ctx, actor, chatId, updateId: ctx.update.update_id, at: writtenAt(ctx) };
    if (command !== undefined) {
      const left = keepsQuestion(command) ? null : conversations.moveOn(chatId);
      const replied = ctx.message?.reply_to_message;
      if (command === "start") await runCommand(turn, "help", "");
      // In reply to an entry these two are about that entry, as `удали` and `повтори` are.
      else if (replied !== undefined && (command === "undo" || command === "repeat")) {
        const words = command === "undo" ? "удали" : "повтори";
        if (await answerReply(turn, words, replied)) return;
        const items = readMessage(words, readingContext(db, actor, turn.at));
        if (!(await refuseMisplaced(turn, replied, items))) await say(ctx, text.notAboutEntry);
      } else if (isCommand(command)) await runCommand(turn, command, slash?.[2]?.trim() ?? "");
      else await say(ctx, text.unknownCommand);
      await tellLeft(turn, left);
      return;
    }
    if (/^профиль(?:\s|$)/iu.test(message)) {
      await statements.describe(ctx, actor, message);
      return;
    }
    await converse(turn, message);
  }

  /** A message in words: an answer to the bot, a correction, or something new. */
  async function converse(turn: Turn, message: string): Promise<void> {
    const { ctx, actor, chatId, at } = turn;
    // Delivered once more, it is not an answer to the question that it has raised itself.
    if (isUpdateHandled(db, turn.updateId)) {
      await say(ctx, text.replayed);
      return;
    }
    if (ctx.message !== undefined) conversations.hears(chatId, ctx.message.message_id, message);
    const answered = ctx.message?.reply_to_message;
    if (answered !== undefined && (await answerReply(turn, message, answered))) return;
    if (answered !== undefined && (await answerReminder(turn, answered, message))) return;
    const asked = conversations.waiting(chatId, at);
    if (asked !== null && (await hear(turn, asked, message)) !== null) return;
    const items = readMessage(message, readingContext(db, actor, at));
    // `кофе`, `сколько осталось?`, `350`: a question in between leaves everything as it was.
    const isAside = items.every(({ reading }) => isQuestionAside(reading) || isPoliteness(reading));
    const untitled = isAside ? null : conversations.takeUntitled(chatId, at);
    if (untitled !== null && (await nameUntitled(turn, untitled, message, items))) return;
    // `не помню` is nothing else to go on with, so the question stands.
    const isLost = asked !== null && items.length === 1 && items.every(({ reading }) => isBesides(reading));
    const left = isAside || isLost ? null : conversations.moveOn(chatId);
    if (answered === undefined || !(await refuseMisplaced(turn, answered, items))) await handleItems(turn, items);
    if (isLost && asked !== null) rememberMissed(turn, asked, message);
    await tellLeft(turn, left, items);
  }

  /** The person went on to something else while lines of a list were still to be asked about: names those lines. */
  async function tellLeft(
    { ctx, chatId }: Turn,
    left: Asked | null,
    items: readonly MessageItem[] = [],
  ): Promise<void> {
    if (left === null) return;
    const names = new Set(items.map(({ reading }) => nameOfLine(reading)));
    const isSaid = ({ question }: { readonly question: Question }) =>
      question.type === "amount" && names.has(noteKey(question.draft.note));
    if (isSaid(left)) conversations.answered(left);
    if (left.next.length === 0) return;
    // The old entry of a changed line is still there, and so is one that was to move to another currency.
    const waiting = [waitingAgain(left), ...left.next].filter(
      (item) => !isSaid(item) && item.replaces === undefined && item.question.type !== "converted",
    );
    if (waiting.length === 0) return;
    const lines = waiting.map(({ messageId, line }) => readMessageLines(db, { chatId, messageId })[line]?.text ?? "");
    await say(ctx, text.leftUnwritten(lines.map((line) => clip(line, 40))));
  }

  /** Answers a reply that cannot be applied to what it replies to. Returns false for one that stands on its own. */
  async function refuseMisplaced(turn: Turn, answered: Message, items: readonly MessageItem[]): Promise<boolean> {
    const { ctx, actor, chatId } = turn;
    const [only] = items;
    if (items.length === 1 && only?.reading.type === "command" && only.reading.name === "undo") {
      const record = conversations.settingsOf(chatId, answered.message_id, actor.user.id);
      if (record !== null) {
        await cancelSettings(turn, record);
        return true;
      }
    }
    const misplaced = misplacedChange(chatId, answered, items);
    if (misplaced !== null) await say(ctx, misplaced);
    return misplaced !== null;
  }

  /** `отмени` said about a message that has set something. */
  async function cancelSettings(turn: Turn, record: SetByMessage): Promise<void> {
    const { ctx, chatId, updateId, at } = turn;
    // At most once per update, like the undoing of an entry.
    const apply = db.sqlite.transaction(() => {
      if (isUpdateHandled(db, updateId)) return null;
      claimUpdate(db, updateId, at);
      return undoSettings(turn, record);
    });
    const result = apply();
    if (result === null) {
      await say(ctx, text.replayed);
      return;
    }
    const { undone, kept } = result;
    conversations.forgetReverted(chatId);
    const parts = [
      ...(undone.length === 0 ? [] : [text.settingsUndone(undone)]),
      ...(kept.length === 0 ? [] : [text.settingsKept(kept)]),
    ];
    const answer =
      parts.length === 0 ? (record.isTakenBack ? text.alreadyUndone : toast.nothingChanged) : parts.join("\n");
    await confirm(turn, [], () => say(ctx, answer));
    const { shownId } = record;
    if (shownId === null || undone.length === 0) return;
    // The message that had confirmed it. One that shows entries too stays as it was sent.
    const isAlone = readMessageLinks(db, { chatId, messageId: shownId }).every((link) => link.transactionId === null);
    if (isAlone) await rewrite(ctx, shownId, { text: answer });
  }

  /**
   * What to say about a reply that only makes sense for one entry, when the message it replies to is not about one.
   * Taken by itself, `удали` would remove some other entry and `450` would be written as a new one.
   */
  function misplacedChange(chatId: number, answered: Message, items: readonly MessageItem[]): string | null {
    const reading = items.length === 1 ? items[0]?.reading : undefined;
    // `верни` in reply to `Запись отменена`.
    if (reading === undefined || (reading.type === "command" && reading.name === "restore")) return null;
    const isUndo = reading.type === "command" && reading.name === "undo";
    // `повтори кофе` says itself what to repeat.
    const isRepeat = reading.type === "command" && reading.name === "repeat" && reading.query === undefined;
    const isPart = bareAmount(items) !== null || "amountMissing" in reading;
    const links = linksOf(chatId, answered);
    if (links.some((link) => link.text === WHICH_ENTRY)) {
      return isPart || isUndo || reading.type === "unclear" ? text.whichEntry : null;
    }
    if (links.length > 0) {
      const set = links.find((link) => link.role === "reply" && link.text !== "");
      const isGone = links.some(({ role }) => role !== "source");
      // The bot's own message was about an entry; a message of the person may never have become one.
      const answer = set !== undefined ? text.settingByText(set.text) : isGone ? text.alreadyUndone : text.noEntry;
      // Here `вчера` meant the day of an entry that is no longer there, not the summary of yesterday.
      return isPart || reading.type === "command" || reading.type === "unclear" ? answer : null;
    }
    const said = isPart || reading.type === "unclear";
    // The message that an entry was cancelled has no links either.
    if (said && [UNDONE, UNDONE_ALL].some((start) => answered.text?.startsWith(start))) return text.alreadyUndone;
    const isAboutMore =
      buttonsOf(answered).some(({ prefix }) => ENTRY_LISTS.has(prefix) || prefix === action.undoAll) ||
      PLAN_SAVED.test(answered.text ?? "") ||
      // What the person wrote in the previous release.
      answered.from?.is_bot === false;
    return isUndo || isRepeat || (said && isAboutMore) ? text.notAboutEntry : null;
  }

  /**
   * What a message is about. The previous release kept no links and they are removed after ninety days, but the buttons
   * under a confirmation still name its entry.
   */
  function linksOf(chatId: number, message: Message): readonly MessageLink[] {
    const links = readMessageLinks(db, { chatId, messageId: message.message_id });
    const id = links.length > 0 ? null : entryUnder(message);
    if (id === null) return links;
    return [{ role: "reply", text: "", transactionId: transactionExists(db, id) ? id : null }];
  }

  /** `answers` is the question that these items were read together with. */
  async function handleItems(turn: Turn, items: readonly MessageItem[], answers: Asked | null = null): Promise<void> {
    const { ctx, actor, at } = turn;
    const messageId = ctx.msg?.message_id;
    if (messageId !== undefined) conversations.rememberSaid(turn.chatId, messageId, { text: wordsIn(ctx), answers });
    const only = items.length === 1 ? items[0]?.reading : undefined;
    // After `вчера на карте было 45000` the bot asks what is there now.
    const isAsked = only?.type === "unclear" && (isUnfinished(only) || only.reason === "bad_balance");
    const spoken = only === undefined || isEntryText(only) || isAsked ? undefined : only;
    if (messageId !== undefined && spoken !== undefined) {
      // Remembered so that changing the message later is not taken for a new request to undo or repeat.
      const lines = items.map(({ source }) => ({ text: source, transactionId: null }));
      saveMessageLines(db, { chatId: turn.chatId, messageId }, lines, now());
    }
    if (await answerBeforeWriting(turn, items)) return;
    if (spoken !== undefined) {
      await answer(turn, spoken);
      return;
    }
    const since = latestTransaction(db, actor.user.id, actor.telegramId);
    const applied = applyMessage(db, actor, items, at, {
      updateId: turn.updateId,
      ...(messageId === undefined ? {} : { message: { chatId: turn.chatId, messageId } }),
    });
    if (applied.type === "replayed") {
      await say(ctx, text.replayed);
      return;
    }
    if (messageId !== undefined) rememberSettings(turn, messageId, settingLines(applied.outcomes), since);
    await report(turn, items, applied.outcomes, messageId ?? 0);
    for (const reading of askedBesides(items)) {
      const line = items.findIndex((item) => item.reading === reading);
      await answer(turn, reading, line);
    }
  }

  /** Answers what records nothing: a command in words, a question, a greeting. */
  async function answer(turn: Turn, reading: SpokenPhrase, line = 0): Promise<void> {
    const { ctx, actor, chatId, at } = turn;
    switch (reading.type) {
      case "command":
        await runCommand(turn, reading.name, reading.query ?? "", reading.period);
        return;
      case "question": {
        const last = reading.follows === true ? conversations.lastPeriod(chatId, at) : null;
        const asked = { ...reading, period: reading.period ?? last };
        conversations.rememberPeriod(chatId, asked.period, at);
        awaitFigure(turn, asked, line, await show(ctx, answerView(db, actor, asked, at)));
        return;
      }
      case "hello":
      case "thanks":
        await say(ctx, reading.mood === undefined ? text[reading.type] : text.moods[reading.mood]);
        return;
      case "unclear":
        await say(ctx, unclearText(reading.reason));
        return;
    }
  }

  /** `остаток карта`, then `12000`: right after the bot has said that it knows none, the number is that balance. */
  function awaitFigure({ ctx, actor, chatId, at }: Turn, asked: QuestionPhrase, line: number, shownId: number): void {
    const source = wantedFigure(db, actor, asked, at);
    // `кофе, остаток карта`: the price of the coffee was asked for first.
    if (source === null || conversations.waiting(chatId, at) !== null) return;
    const item: MessageItem = { source, reading: { type: "unclear", reason: "no_amount" } };
    const origin = { messageId: ctx.msg?.message_id ?? 0, line, userId: actor.user.id };
    const view = { text: text.askAmount(source) };
    conversations.ask(chatId, shownId, { question: { type: "words", item }, view }, origin, at);
  }

  /** A single line that is no new entry, because of what is written already. */
  async function answerBeforeWriting(turn: Turn, [item, ...more]: readonly MessageItem[]): Promise<boolean> {
    if (item === undefined || more.length > 0) return false;
    return (
      (await asksToCancelAgain(turn, item)) ||
      (await refuseRecount(turn, item)) ||
      (await explainNewPrice(turn, item)) ||
      (await explainPlan(turn, item, true)) ||
      (await correctEarlier(turn, item)) ||
      explainPlan(turn, item, false)
    );
  }

  /** `отмена` right after an entry was removed or corrected: it may be about that as well as about one more entry. */
  async function asksToCancelAgain(
    { ctx, actor, chatId, updateId, at }: Turn,
    { source, reading }: MessageItem,
  ): Promise<boolean> {
    const last = conversations.lastReverted(chatId, actor.user.id, at);
    const isCancel = reading.type === "command" && reading.name === "undo" && saysCancel(source);
    if (last === null || !isCancel) return false;
    // Delivered again after a restart, it must not remove the entry before.
    claimUpdate(db, updateId, at);
    const isOnly = latestTransaction(db, actor.user.id, actor.telegramId) === null;
    await say(ctx, isOnly ? text.undoneOnly : text.undoWhat[last.type]);
    return true;
  }

  /** `итого 1150` after `кофе 350` and `такси 800` would count them twice. */
  async function refuseRecount(turn: Turn, { source, reading }: MessageItem): Promise<boolean> {
    const { ctx, actor, chatId, at } = turn;
    if (reading.type !== "expense" && reading.type !== "unclear" && reading.type !== "balance") return false;
    const recount = readRecount(source, readingContext(db, actor, at));
    if (recount === null) return false;
    const recent = conversations.justWritten(chatId, actor.user.id, at).flat();
    const found = checkRecount(
      db,
      actor,
      recount,
      recent.flatMap((id) => id ?? []),
      at,
    );
    // `итого карта 1150` is what the account holds, unless it adds up.
    if (found === null || (reading.type === "balance" && found.written !== null)) return false;
    const sum = formatMinor(recount.amountMinor, recount.currency ?? actor.user.homeCurrency);
    const { written } = found;
    const answer =
      written === null ? text.recounted(sum) : text.recountDiffers(formatMoney(written.minor, written.currency), sum);
    await say(ctx, answer);
    return true;
  }

  /**
   * `больше не жду зарплату`, `удали аренду`: a payment that comes back every month is stopped in the app. `isSure`
   * asks only about words that cannot be about an entry.
   */
  async function explainPlan({ ctx, actor }: Turn, item: MessageItem, isSure: boolean): Promise<boolean> {
    if (item.reading.type !== "unclear" && !("amountMissing" in item.reading)) return false;
    const ended = readPlanEnd(item.source);
    if (ended === null || (isSure && !ended.isSure)) return false;
    const { name } = ended;
    if (name === "") {
      await say(ctx, text.plansStay, appKeyboard);
      return true;
    }
    const isMeant = (known: { readonly name: string; readonly active: boolean }) =>
      known.active && (mentions(known.name, wordsOf(name)) || mentions(name, wordsOf(known.name)));
    const payment = listRegularPayments(db, actor.user.id).find(isMeant);
    const plan = payment ?? listIncomePlans(db, actor.user.id).find(isMeant);
    // `не плачу за интернет` is no request to remove what was paid for it.
    if (plan === undefined && !(isSure && /(?:^|\s)не\s/iu.test(item.source))) return false;
    const answer = plan === undefined ? text.noSuchPlan(name) : text.planStays(plan.name, payment !== undefined);
    await say(ctx, answer, plan === undefined ? undefined : appKeyboard);
    return true;
  }

  /** `аренда теперь 70000`, when the rent is paid every month: that is its new price, and nothing was paid yet. */
  async function explainNewPrice({ ctx, actor, at }: Turn, { source }: MessageItem): Promise<boolean> {
    // `теперь заплатил аренду 70000` was paid.
    if (!NEW_PRICE.test(source) || /(?:^|\s)(?:за|о|у)плати/iu.test(source)) return false;
    // `подорожала до 70000`
    const [item] = readMessage(source.replace(/\sдо(?=\s\d)/iu, ""), readingContext(db, actor, at));
    const reading = item?.reading;
    if ((reading?.type !== "expense" && reading?.type !== "income") || "amountMissing" in reading) return false;
    const { id } = actor.user;
    const monthly = listIncomePlans(db, id).filter((plan) => plan.recurrence === "monthly");
    const known = [...listRegularPayments(db, id), ...monthly].find(
      ({ name, active }) => active && mentions(plainSalary(reading.note), wordsOf(plainSalary(name))),
    );
    if (known === undefined) return false;
    const amount = formatMoney(reading.amountMinor, reading.currency ?? known.currency);
    await say(ctx, text.newPrice(known.name, amount, known.dayOfMonth));
    return true;
  }

  /**
   * `нет, 450` and `кофе не 350, а 450` right after an entry: changes that entry when it is clear which one is meant,
   * and asks for a reply to it otherwise. Returns false for a message that corrects nothing.
   */
  async function correctEarlier(turn: Turn, item: MessageItem): Promise<boolean> {
    const { ctx, actor, chatId, at } = turn;
    const { reading } = item;
    const isAside: boolean = isQuestionAside(reading);
    if (isAside) return false;
    const recent = conversations
      .justWritten(chatId, actor.user.id, at)
      .map((about) => about.map((id) => recentEntry(actor, id)));
    const typed = ctx.msg?.text ?? "";
    // `* 450`: the mark of a list says something in a message of its own.
    const fix = readFix(typed.startsWith("* ") ? typed : item.source, readingContext(db, actor, at), recent);
    if (fix === null) return false;
    if (fix.type === "nothing") {
      await say(ctx, text.questionDropped);
      return true;
    }
    // A reply to something else does not mean the latest entry.
    const isReply = (ctx.message ?? ctx.editedMessage)?.reply_to_message !== undefined;
    if (fix.type === "found" && !isReply) {
      if (fix.correction.unclear !== undefined) {
        linkReply(turn, await say(ctx, text.sumNeeded), [fix.id], "about");
        return true;
      }
      await correct(turn, fix.id, fix.correction, true);
      return true;
    }
    const isNoEntry = reading.type === "command" || isPoliteness(reading) || isUnfinished(reading);
    if (isNoEntry || (fix.type === "found" && reading.type !== "unclear")) return false;
    if (await explainPlan(turn, item, false)) return true;
    const line = fix.type === "unknown" ? fix.line : null;
    const setting = line === null && !isReply ? settingBefore(turn, recent.at(-1)) : null;
    if (setting !== null) {
      await say(ctx, text.settingByText(setting));
      return true;
    }
    const which = (recent.at(-1)?.length ?? 0) > 1 ? text.whichOfSeveral : text.whichEntry;
    const asked = await say(ctx, line === null ? which : text.newOrChange(line));
    linkReply(turn, asked, [{ text: WHICH_ENTRY }], "about");
    return true;
  }

  /** The line that has set a limit, a plan or a balance, when that was the last thing said: `нет, 12000` is about it. */
  function settingBefore({ actor, chatId }: Turn, latest: readonly (RecentEntry | null)[] = []): string | null {
    const [only, ...others] = latest;
    const record = only === null && others.length === 0 ? conversations.latestSettings(chatId, actor.user.id) : null;
    const [line, ...more] = record?.lines.keys() ?? [];
    if (record === null || line === undefined || more.length > 0) return null;
    return readMessageLines(db, record)[line]?.text ?? null;
  }

  function recentEntry(actor: Actor, id: string | null): RecentEntry | null {
    const entry = id === null ? null : getTransaction(db, actor.user.id, id);
    if (entry === null) return null;
    const legs = getTransferLegs(db, actor.user.id, entry.id);
    const isExchange = legs !== null && legs[0].currency !== legs[1].currency;
    const { amountMinor, currency, description, kind } = entry;
    const hasCome = kind === "income" || kind === "refund";
    return { id: entry.id, note: description, amountMinor, currency, isExchange, hasCome };
  }

  /** Keeps the way back from what a message has set, together with what other lines of it had set before. */
  function rememberSettings(
    { actor, chatId }: Turn,
    messageId: number,
    lines: ReadonlyMap<number, SettingLine>,
    since: Transaction | null,
  ): void {
    if (lines.size === 0) return;
    const known = conversations.settingsOf(chatId, messageId, actor.user.id);
    conversations.rememberSettings(
      {
        chatId,
        messageId,
        shownId: known?.shownId ?? null,
        userId: actor.user.id,
        lines: new Map([...(known?.lines ?? []), ...lines]),
        since,
        isTakenBack: false,
      },
      true,
    );
  }

  /** The bot has told about it: from now on this message of the bot stands for the person's one. */
  function settingsShown({ actor, chatId }: Turn, messageId: number, shownId: number): void {
    const record = conversations.settingsOf(chatId, messageId, actor.user.id);
    if (record !== null) conversations.rememberSettings({ ...record, shownId }, false);
  }

  /** Says what was written, then asks about the pieces that lack something, one after another. */
  async function report(
    turn: Turn,
    items: readonly MessageItem[],
    outcomes: readonly Outcome[],
    messageId: number,
  ): Promise<void> {
    const { ctx, actor, chatId, at } = turn;
    const askable = items.flatMap((item, line): Waiting[] => {
      const result = outcomes[line]?.result;
      if (result === undefined || isWritten(result)) return [];
      const asking = questionAbout(db, actor, item, result, at);
      return asking === null ? [] : [{ ...asking, messageId, line }];
    });
    const asked = new Set(askable.map(({ line }) => line));
    // Greetings around an entry need no answer of their own, and questions get theirs after it.
    const besides: ReadonlySet<Reading> = askedBesides(items);
    const told = outcomes.filter((_, line) => {
      const reading = items[line]?.reading;
      return !asked.has(line) && (reading === undefined || !(isPoliteness(reading) || besides.has(reading)));
    });
    if (told.length > 0) {
      const entries = told.flatMap(({ result }) => entriesOf(result));
      const send = async (): Promise<number> => {
        const sent = await show(ctx, renderOutcomes(db, actor, told, at, asked.size > 0));
        if (told.some(({ result }) => isSetting(result))) settingsShown(turn, messageId, sent);
        const [first] = entries;
        if (entries.length === 1 && first !== undefined && first.kind !== "transfer" && first.description === "") {
          conversations.rememberUntitled(chatId, first.id, at);
        }
        return sent;
      };
      if (told.some(({ result }) => isWritten(result))) await confirm(turn, entries, send, told.flatMap(linkOf));
      else await send();
    }
    await ask(turn, askable, told.length > 0);
  }

  /** Asks for what the first of these lines lacks. The others wait for their turn. */
  async function ask(turn: Turn, [asking, ...next]: readonly Waiting[], hasWritten: boolean): Promise<void> {
    if (asking === undefined) return;
    const { ctx, actor, chatId, at } = turn;
    try {
      const questionId = await show(ctx, asking.view);
      const { messageId, line, replaces } = asking;
      const origin = { messageId, line, userId: actor.user.id, ...(replaces === undefined ? {} : { replaces }) };
      conversations.ask(chatId, questionId, asking, origin, at, [...next, ...setAside(turn, asking)]);
    } catch (error) {
      // With part of the message written already, "nothing was recorded" would be false.
      if (!hasWritten) throw error;
      log.error("question not sent", { updateId: turn.updateId, ...errorFields(error) });
    }
  }

  /**
   * What is asked about right now and after it, to be asked again once a question about `line` is settled. Nothing when
   * it is about the same line: the new question takes its place.
   */
  function setAside({ chatId, at }: Turn, line: AskedLine): readonly Waiting[] {
    const open = conversations.waiting(chatId, at);
    if (open === null || isSameLine(waitingAgain(open), line)) return [];
    conversations.moveOn(chatId);
    return [waitingAgain(open), ...open.next];
  }

  /**
   * Sends the confirmation of a change that is already in the ledger, then tells the others about new entries.
   * If it cannot be built or sent, a plain line goes out instead and the error stays here:
   * letting it reach the caller would produce "nothing was recorded", which would be false and invite a duplicate.
   * `about` lists what the confirmation shows when that is more than the new entries.
   */
  async function confirm(
    turn: Turn,
    created: readonly Transaction[],
    send: () => Promise<number>,
    about: readonly Link[] = created.filter(isEntry).map(({ id }) => id),
  ): Promise<void> {
    const { ctx, actor, chatId, at } = turn;
    const written = about.map((item) => (typeof item === "string" ? item : (item.transactionId ?? null)));
    if (written.length > 0) conversations.rememberWritten(chatId, actor.user.id, written, at);
    try {
      const messageId = await send();
      if (about.length > 0) linkReply(turn, messageId, about);
    } catch (error) {
      log.error("confirmation failed after a write", { updateId: turn.updateId, ...errorFields(error) });
      await say(ctx, text.doneUnconfirmed).catch(() => undefined);
    }
    announce.entries(actor, created);
  }

  /**
   * Remembers what a message is about, so that a reply to it can change the entry: the bot's confirmation, or with
   * `about` anything else that concerns one entry.
   */
  function linkReply(
    turn: Turn,
    messageId: number,
    about: readonly Link[],
    role: "about" | "reply" = "reply",
    sentAt = now(),
  ): void {
    const linked =
      role === "about"
        ? about
        : about.map((item) => (typeof item === "string" ? confirmedId(db, turn.actor.user.id, item) : item));
    try {
      linkMessage(db, { chatId: turn.chatId, messageId }, role, linked, sentAt);
    } catch (error) {
      log.warn("message link not saved", { updateId: turn.updateId, ...errorFields(error) });
    }
  }

  // Answers, replies and edits

  /** Returns false when the replied message is neither about an entry nor a question. */
  async function answerReply(turn: Turn, message: string, replied: Message): Promise<boolean> {
    const { ctx, actor, chatId, at } = turn;
    const repliedId = replied.message_id;
    const about = conversations.about(chatId, repliedId, at);
    // `удали` about a message that has become an entry means the entry, not the question about another line of it.
    const open = conversations.under(chatId, repliedId, at) ?? (dropsQuestion(message) ? null : about);
    if (open !== null && (await hear(turn, open, message)) !== null) return true;
    const links = linksOf(chatId, replied);
    const ids = links.flatMap(({ transactionId }) => transactionId ?? []);
    const besides = links.filter((link) => link.role === "reply" && link.text !== "");
    const [id] = ids;
    if (id === undefined) return about !== null && about !== open && (await hear(turn, about, message)) !== null;
    if (isReminder(ctx) && isNamedEntry(readMessage(message, readingContext(db, actor, at)))) return false;
    if (ids.some((item) => isForeign(actor, item))) await say(ctx, text.otherLedger);
    else if (ids.length + besides.length > 1) await say(ctx, text.notAnEntry);
    else {
      // From now on an old confirmation follows its entry like the others.
      if (readMessageLinks(db, { chatId, messageId: repliedId }).length === 0)
        linkReply(turn, repliedId, [id], "reply", new Date(replied.date * 1000));
      await correctInWords(turn, id, message, links);
    }
    return true;
  }

  /** The account that a question of the bot about an entry has named: `Сколько это в GBP?` */
  function movesTo(actor: Actor, links: readonly MessageLink[]): Account | null {
    const [link] = links;
    return link?.role === "about" && link.text.startsWith(MOVES_TO)
      ? accountOf(actor, link.text.slice(MOVES_TO.length))
      : null;
  }

  /** Changes one entry the way the words say. `isWhole` when they are no reply, so that they name it by themselves. */
  async function correctInWords(
    turn: Turn,
    transactionId: string,
    message: string,
    links: readonly MessageLink[] = [],
    isWhole = false,
  ): Promise<void> {
    const { ctx, actor, chatId, at } = turn;
    const entry = getTransaction(db, actor.user.id, transactionId);
    if (entry === null) {
      await say(ctx, text.alreadyUndone);
      return;
    }
    if (isReminder(ctx) && deniesDone(message)) {
      await correct(turn, transactionId, { remove: true });
      return;
    }
    if (isReminder(ctx) && saidDone(message)?.details === "") {
      await say(ctx, toast.alreadyRecorded);
      return;
    }
    const target = movesTo(actor, links);
    if (target !== null && (await answerConversion(turn, transactionId, target, message)) !== null) return;
    // `450` in reply to an entry in euros is euros.
    const context = { ...readingContext(db, actor, at), bareCurrency: entry.currency };
    const items = readMessage(message, context);
    if (items.length > 1 && message.trim().includes("\n")) {
      linkReply(turn, await say(ctx, text.severalAtOnce), [transactionId], "about");
      return;
    }
    const reading = items[0]?.reading;
    if (reading?.type === "command" && reading.name === "repeat") {
      if ((await repeat(turn, transactionId)) === toast.accountClosed) await say(ctx, text.repeatGone);
      return;
    }
    if (reading?.type === "command" && reading.name === "restore") {
      await bringBack(turn, "", transactionId);
      return;
    }
    const plain = plainAnswer(withoutYesOrNo(message), context);
    const legs = getTransferLegs(db, actor.user.id, entry.id);
    const rate = rateIn(plain);
    if (legs !== null && legs[0].currency !== legs[1].currency && rate !== null) {
      const sum = sumAtRate(legs, rate, readingContext(db, actor, at).bareCurrency);
      if (sum !== null) await correct(turn, transactionId, sum);
      else linkReply(turn, await say(ctx, text.notRate), [transactionId], "about");
      return;
    }
    const correction = changeOf(entry, withoutYesOrNo(message), context);
    const own = ctx.editedMessage?.message_id;
    // `ещё 50` was added already, and the text that is changed now does not say from what.
    if (correction?.addMinor !== undefined && own !== undefined && isLinked(chatId, own, transactionId)) {
      linkReply(turn, await say(ctx, text.sumNeeded), [transactionId], "about");
      return;
    }
    if (correction !== null && correction.unclear === undefined && Object.values(correction).some(isPresent)) {
      const isSameSide = correction.currency === undefined || correction.currency === entry.currency;
      const keepsRate = isSameSide && links.some((link) => link.text === BEFORE_RATE);
      const named = isWhole ? (onlyEntry(items)?.note ?? "") : "";
      // `11700`, the price of the euros, is changed to `такси 800`.
      if (legs !== null && namesThing(named)) {
        linkReply(turn, await say(ctx, text.editUnread), [transactionId], "about");
        return;
      }
      // `350`, the answer about `кофе`, is changed to `такси 800`: that is not only a category of the coffee.
      const isRenamed = correction.categoryId !== undefined && namesThing(named);
      const note = isRenamed ? named : correction.note;
      await correct(turn, transactionId, { ...correction, note, ...(keepsRate ? { keepsRate } : {}) });
      return;
    }
    if (reading?.type === "thanks") {
      await say(ctx, text.thanks);
      return;
    }
    linkReply(turn, await say(ctx, correctionHint(entry, correction)), [transactionId], "about");
  }

  function isLinked(chatId: number, messageId: number, transactionId: string): boolean {
    return readMessageLinks(db, { chatId, messageId }).some((link) => link.transactionId === transactionId);
  }

  /** What a reply says about its entry. `удали кофе` and `это еда` depend on what the entry is called. */
  function changeOf(entry: Transaction, message: string, context: ReadingContext): Correction | null {
    const correction = readCorrection(message, context);
    // `по 400` about `кофе и булка`.
    const each = entry.kind === "transfer" ? null : priceOfEach(plainAnswer(message, context), draftOf(entry), context);
    const priced = each === null ? null : onlyEntry(readMessage(each, context));
    if (priced !== null && noteKey(priced.note) === noteKey(entry.description))
      return { ...correction, unclear: undefined, note: undefined, amountMinor: priced.amountMinor };
    if (correction?.unclear === "no_category" && correction.categoryName !== undefined && entry.description === "")
      return { note: correction.categoryName };
    if (correction?.unclear !== "not_understood") return correction;
    const { id, amountMinor, currency, description: note } = entry;
    const fix = readFix(message, context, [[{ id, note, amountMinor, currency, isExchange: false }]]);
    return fix?.type === "found" ? fix.correction : correction;
  }

  /** Why the words changed nothing, and what would. */
  function correctionHint(entry: Transaction, correction: Correction | null): string {
    switch (correction?.unclear) {
      case undefined:
        return text.editHint;
      case "sum_needed":
        return text.sumNeeded;
      case "not_understood":
        return text.replyUnclear;
      case "no_category":
        return text.whichCategory(correction?.categoryName);
      case "returned": {
        const sum = formatMoney(correction?.amountMinor ?? entry.amountMinor, entry.currency);
        const line = ["возврат", entry.description, sum].filter((part) => part !== "").join(" ");
        return entry.kind === "expense" ? text.returned(line) : text.replyUnclear;
      }
      default:
        return unclearText(correction?.unclear ?? "not_understood");
    }
  }

  /** `isInferred` when the entry was not replied to, so the answer also says how it was. */
  async function correct(turn: Turn, transactionId: string, correction: Correction, isInferred = false): Promise<void> {
    const { ctx, actor, chatId, at } = turn;
    const existing = getTransaction(db, actor.user.id, transactionId);
    const { accountName, ...known } = correction;
    if (accountName !== undefined && existing !== null) {
      // The rest of `450 с альфы` is clear.
      if (Object.values(known).some(isPresent)) await correct(turn, transactionId, known, isInferred);
      const { candidates } = findAccountByName(listAccounts(db, actor.user.id), accountName);
      linkReply(turn, await show(ctx, askMoveTo(existing, accountName, candidates)), [transactionId], "about");
      return;
    }
    const before = existing === null ? [] : rowsOf(existing);
    const was = isInferred && existing !== null ? describeDeleted(db, actor.user.id, before).join("\n") : null;
    const shown = messagesShowing(db, actor, [transactionId]);
    const closed = expectationsClosedBy(db, actor.user.id, [transactionId]);
    const result = applyCorrection(db, actor, transactionId, correction, at, turn.updateId);
    if (result.type === "corrected") {
      const { transaction } = result;
      const view = viewEntry(db, actor, transaction, at);
      const title = was === null ? text.corrected : text.correctedFrom(was);
      const body = [title, view.text, ...savedNotes(result)].join("\n");
      const ownId = ctx.msg?.message_id;
      // Changing this answer later changes the entry again.
      const asked = correction.keepsRate === true ? BEFORE_RATE : "";
      if (ownId !== undefined) linkReply(turn, ownId, [{ text: asked, transactionId: transaction.id }], "about");
      // `купил 100 евро` cannot be read together with `11700` any more when that is changed.
      for (const messageId of listEntryMessages(db, chatId, confirmedId(db, actor.user.id, transactionId), "source"))
        conversations.forgetGiven(chatId, messageId);
      await confirm(turn, [], () => show(ctx, { ...view, text: body }), [transaction.id]);
      rememberReverted(turn, { type: "corrected", before, closed }, shown);
      announce.changed(shown);
      return;
    }
    const told = correctionText(actor, result);
    const messageId = await say(ctx, told);
    if (result.type === "removed") {
      rememberReverted(turn, { type: "removed", before: result.deleted, closed }, shown, messageId);
      announce.changed(shown);
      return;
    }
    if (result.type === "gone" || result.type === "replayed") return;
    // What is missing can be said in reply to the bot's message as well as to the entry itself.
    const asksIn = result.type === "amount_needed" ? `${MOVES_TO}${result.account.id}` : "";
    linkReply(turn, messageId, [{ text: asksIn, transactionId }], "about");
    if (result.type === "amount_needed") {
      const origin = { messageId: ctx.msg?.message_id ?? 0, line: 0, userId: actor.user.id };
      const question = { type: "converted", transactionId, account: result.account } as const;
      conversations.ask(chatId, messageId, { question, view: { text: told } }, origin, at, setAside(turn, origin));
    }
  }

  function correctionText(actor: Actor, result: Exclude<CorrectionResult, { type: "corrected" }>): string {
    switch (result.type) {
      case "removed":
        return text.undone(describeDeleted(db, actor.user.id, result.deleted).join("\n"));
      case "gone":
        return text.alreadyUndone;
      case "replayed":
        return text.replayed;
      case "no_account":
        return text.noAccount(result.currency);
      case "amount_needed":
        return text.amountNeeded(result.account.name, result.account.currency);
      case "sum_needed":
        return text.sumNeeded;
      case "rejected": {
        const reason = rejectedText(result.code);
        return reason === text.unparsed ? text.replyUnclear : reason;
      }
    }
  }

  /**
   * `2.50` said about an entry that moves to an account in another currency. A sum that cannot be in that currency
   * changes nothing. Null when the message says something else.
   */
  async function answerConversion(
    turn: Turn,
    transactionId: string,
    target: { readonly id: string; readonly currency: string },
    message: string,
  ): Promise<"answered" | "other_currency" | null> {
    const { ctx, actor, at } = turn;
    const { id: accountId, currency } = target;
    const amount = bareAmount(readMessage(message, { ...readingContext(db, actor, at), bareCurrency: currency }));
    if (amount === null) return null;
    const saidIn = amount.currency ?? accountOf(actor, amount.accountId)?.currency ?? currency;
    if (saidIn !== currency) {
      await say(ctx, text.amountIn(currency));
      return "other_currency";
    }
    const occurredAt = amount.dated === true ? amount.occurredAt : undefined;
    await correct(turn, transactionId, { amountMinor: amount.amountMinor, currency, accountId, occurredAt });
    return "answered";
  }

  /** `350`, then `кофе`: the words are the note of the number before them, or its account when they name one. */
  async function nameUntitled(
    turn: Turn,
    transactionId: string,
    message: string,
    items: readonly MessageItem[],
  ): Promise<boolean> {
    const { actor, at } = turn;
    const reading = items.length === 1 ? items[0]?.reading : undefined;
    if (reading === undefined || !("amountMissing" in reading || reading.type === "unclear")) return false;
    // It may have got its name since, in another way.
    if (getTransaction(db, actor.user.id, transactionId)?.description !== "") return false;
    const { accountId, accountName, currency, ...rest } = readCorrection(message, readingContext(db, actor, at)) ?? {};
    if (isUnfinished(reading)) {
      // `1200`, then `возврат`, while `снял наличные` is something else and lacks an amount of its own.
      const { kind, ...more } = rest;
      if (kind === undefined || Object.values(more).some(isPresent)) return false;
      await correct(turn, transactionId, { kind, accountId, accountName, currency });
      return true;
    }
    if ([accountId, accountName, currency].some(isPresent) && !Object.values(rest).some(isPresent)) {
      await correct(turn, transactionId, { accountId, accountName, currency });
      return true;
    }
    if (!("amountMissing" in reading)) return false;
    await correct(turn, transactionId, {
      note: reading.note,
      // Plain words say nothing about the kind: `+5000`, then `подарок`, is still an income.
      kind: reading.type === "expense" ? undefined : reading.type,
      accountId: reading.accountId,
      accountName: reading.accountName,
      categoryId: reading.categoryId,
      categoryName: reading.categoryName ?? undefined,
      occurredAt: reading.dated === true ? reading.occurredAt : undefined,
    });
    return true;
  }

  /**
   * Takes a message for an answer. Its update is marked even when nothing was written: the same `отмена`, delivered
   * once more, would remove an entry.
   */
  async function hear(turn: Turn, asked: Asked, message: string): Promise<Heard | null> {
    const { updateId, at } = turn;
    const heard = await answerInWords(turn, asked, message);
    if (heard !== null) claimUpdate(db, updateId, at);
    if (heard === "hinted") rememberMissed(turn, asked, message);
    return heard;
  }

  /** The message was no answer yet. When it is changed, it may become one. */
  function rememberMissed({ ctx, chatId }: Turn, missed: Asked, message: string): void {
    const messageId = ctx.msg?.message_id;
    if (messageId !== undefined)
      conversations.rememberSaid(chatId, messageId, { text: message, answers: null, missed });
  }

  /** Null when the message is not an answer to the question. */
  async function answerInWords(turn: Turn, asked: Asked, message: string): Promise<Heard | null> {
    const { ctx, actor, at } = turn;
    const { question } = asked;
    if (asked.origin.userId !== actor.user.id) return null;
    if (dropsQuestion(message)) {
      conversations.answered(asked);
      if (ctx.message !== undefined) {
        // Remembered so that changing the message later is not taken for a new `отмени`.
        const own = { chatId: turn.chatId, messageId: ctx.message.message_id };
        saveMessageLines(db, own, [{ text: message, transactionId: null }], now());
      }
      const isAboutEntry = question.type === "converted" || asked.origin.replaces !== undefined;
      if (question.type === "converted" && saysRemove(message)) {
        await correct(turn, question.transactionId, { remove: true });
      } else await say(ctx, isAboutEntry ? text.leftAsIs : text.questionDropped);
      await ask(turn, asked.next, true);
      return "settled";
    }
    const context = readingContext(db, actor, at);
    if (question.type === "account") {
      const heard = await answerWithAccount(turn, asked, message, context);
      return heard ?? answerWithMore(turn, asked, plainAnswer(message, context), context);
    }
    if (question.type === "words") {
      const item = readAnswered(question.item, plainAnswer(message, context), context);
      const items = readMessage(message, context);
      if (item === null) {
        return (await answerWithMore(turn, asked, plainAnswer(message, context), context)) ?? refuseMore(ctx, items);
      }
      const { reading } = item;
      if (reading.type !== "unclear") return finishQuestion(turn, asked, reading);
      // `снял 5000` is what the hint asks for.
      const own = items.length === 1 && bareAmount(items) === null ? items[0]?.reading : undefined;
      if (own !== undefined && isParsedPhrase(own)) return finishQuestion(turn, asked, own);
      // `купил евро`, then `100`: now the price is asked for. Otherwise the question still stands.
      const before = question.item.reading;
      const isFurther = before.type === "unclear" && before.reason !== reading.reason;
      const further = isFurther ? await askFurther(turn, asked, item) : null;
      if (further !== null) return further;
      await say(ctx, unclearText(reading.reason));
      return "hinted";
    }
    if (question.type === "converted") {
      const outcome = await answerConversion(turn, question.transactionId, question.account, message);
      if (outcome === null) return answerWithMore(turn, asked, plainAnswer(message, context), context);
      if (outcome !== "answered") return "hinted";
      conversations.answered(asked);
      await ask(turn, asked.next, true);
      return "settled";
    }
    // `по 117` is not what has arrived.
    if (question.type === "arrival" && /^(?:по|курс)\s/iu.test(message.trim()) && /\d/.test(message)) {
      await say(ctx, text.notRate);
      return "hinted";
    }
    const answerContext = contextOf(actor, question, context);
    const said = plainAnswer(message, context);
    const items = readMessage(said, answerContext);
    const amount = question.type === "amount" ? sumFor(question.draft, said, answerContext) : bareAmount(items);
    if (amount === null) {
      return (
        (await answerWithMore(turn, asked, said, answerContext)) ??
        (await refuseMore(ctx, items)) ??
        amendQuestion(turn, asked, message)
      );
    }
    if (question.type === "amount" && TWO_SUMS.test(said) && asksForSeveral(asked, question.draft)) {
      await say(ctx, text.answerAlone);
      return "hinted";
    }
    const { amountMinor, currency } = amount;
    const sum = { amountMinor, currency };
    const phrase: ParsedPhrase =
      question.type === "amount"
        ? completeDraft(question.draft, amount)
        : { ...question.phrase, ...(question.isPaid === true ? sum : { arrival: sum }) };
    return finishQuestion(turn, asked, phrase);
  }

  /** A bare number in the answer is in the currency of the account that the question is about. */
  function contextOf(actor: Actor, question: Question, context: ReadingContext): ReadingContext {
    const account = question.type === "amount" ? accountOf(actor, question.draft.accountId) : null;
    const bareCurrency = question.type === "arrival" ? question.currency : (account?.currency ?? context.bareCurrency);
    return { ...context, bareCurrency };
  }

  /** `снял наличные`, then `5000 и 3000` or `5000, комиссия 150`: an answer and more would become entries of its own. */
  async function refuseMore(ctx: Context, [first, second]: readonly MessageItem[]): Promise<Heard | null> {
    if (first === undefined) return null;
    const { reading, source } = first;
    const isUnclear = reading.type === "unclear" && reading.reason === "bad_amount" && /^\d\S*\s/.test(source);
    if (!isUnclear && (second === undefined || bareAmount([first]) === null)) return null;
    await say(ctx, text.answerAlone);
    return "hinted";
  }

  /**
   * `350, такси 800`: the answer and more entries, `350 и 120` about several things, and `булка 120` while the price
   * of the coffee above it is asked for.
   */
  async function answerWithMore(
    turn: Turn,
    asked: Asked,
    message: string,
    context: ReadingContext,
  ): Promise<Heard | null> {
    const together = readTogether(asked, message, context);
    if (together === null) return null;
    if (typeof together === "string") {
      await say(turn.ctx, together === "too_many" ? text.badAmount : text.answerAlone);
      return "hinted";
    }
    const { items, settled } = together;
    conversations.answered(asked);
    await handleItems(turn, items, asked);
    linkQuestions(turn, asked, settled);
    const left = [waitingAgain(asked), ...asked.next].filter((item) => !settled.some((done) => isSameLine(done, item)));
    // `350, такси` has led to a question of its own, and the others come after it.
    const open = conversations.waiting(turn.chatId, turn.at);
    if (open === null) await ask(turn, left, true);
    else conversations.askLater(open, left);
    return "settled";
  }

  /**
   * The asked lines of the earlier message stand for the entries that the answer has made, so that changing `кофе`
   * later changes the coffee.
   */
  function linkQuestions(turn: Turn, asked: Asked, settled: readonly Settled[]): void {
    const { ctx, chatId } = turn;
    const written = readMessageLines(db, { chatId, messageId: ctx.msg?.message_id ?? 0 });
    for (const done of settled) {
      const { messageId, line, place } = done;
      const transactionId = written[place]?.transactionId ?? null;
      if (transactionId === null) continue;
      const source = { chatId, messageId };
      const lines = readMessageLines(db, source);
      const linked = lines.map((known, index) => (index === line ? { ...known, transactionId } : known));
      saveMessageLines(db, source, linked, now());
      if (isSameLine(done, waitingAgain(asked))) linkReply(turn, asked.messageId, [transactionId], "about");
    }
    splitLine(turn, asked, written);
  }

  /** `кофе и булка`, then `350 и 120`: the line has become two, and the second one goes after all that are there. */
  function splitLine(turn: Turn, { question, origin }: Asked, written: readonly MessageLine[]): void {
    const names = question.type === "amount" ? namesIn(question.draft).map(noteKey) : [];
    const [one, ...others] = written.slice(0, names.length);
    if (one === undefined || others.length === 0) return;
    const context = readingContext(db, turn.actor, turn.at);
    if (![one, ...others].every((line, place) => nameIn(line, context) === names[place])) return;
    const source = { chatId: turn.chatId, messageId: origin.messageId };
    const rows = readMessageLines(db, source).map((line, place) =>
      place === origin.line ? { ...line, text: one.text } : line,
    );
    saveMessageLines(db, source, [...rows, ...others], now());
  }

  /** What a message says. `350, такси 800` has to be read together with the question it has answered. */
  function readSaid({ actor, at }: Turn, message: string, answers: Asked | null): readonly MessageItem[] {
    const context = readingContext(db, actor, at);
    const together =
      answers === null
        ? null
        : readTogether(answers, plainAnswer(message, context), contextOf(actor, answers.question, context));
    return together === null || typeof together === "string" ? readMessage(message, context) : together.items;
  }

  /** `это было вчера`, `картой` or `нет, чай` while the bot waits for a sum: said about what it asks for. */
  async function amendQuestion(turn: Turn, asked: Asked, message: string): Promise<Heard | null> {
    const { actor, at } = turn;
    const { question } = asked;
    if (question.type === "converted" || question.type === "words") return null;
    const change = changeOfOpen(question, message, readingContext(db, actor, at));
    if (change === null) return null;
    const { occurredAt, accountId, accountName, amountMinor, currency, note, categoryId } = change;
    if (question.type !== "amount") {
      if (occurredAt === undefined || question.phrase.type === "plan" || !("occurredAt" in question.phrase))
        return null;
      return finishQuestion(turn, asked, { ...question.phrase, occurredAt, dated: true });
    }
    const draft: DraftPhrase = {
      ...question.draft,
      ...(occurredAt === undefined ? {} : { occurredAt, dated: true }),
      ...(accountId === undefined && accountName === undefined ? {} : { accountId, accountName }),
      ...(note === undefined ? {} : { note }),
      ...(categoryId === undefined ? {} : { categoryId }),
    };
    if (amountMinor !== undefined) {
      return finishQuestion(turn, asked, completeDraft(draft, { amountMinor, currency: currency ?? null }));
    }
    const { timeZone } = actor.user;
    const day = occurredAt === undefined ? null : localDay(new Date(occurredAt), timeZone);
    const noted = [
      ...(day === null ? [] : [whenLabel(day, localDay(at, timeZone)) ?? screens.today]),
      ...(accountId === undefined ? [] : [accountOf(actor, accountId)?.name ?? ""]),
      ...(accountName === undefined ? [] : [accountName]),
    ];
    return askFurther(turn, asked, { source: "", reading: draft }, noted);
  }

  /** Puts another question in the place of the one that was answered. Null when there is nothing to ask. */
  async function askFurther(
    turn: Turn,
    asked: Asked,
    item: MessageItem,
    noted: readonly string[] = [],
  ): Promise<Heard | null> {
    const { ctx, actor, chatId, at } = turn;
    const again = questionAbout(db, actor, item, { type: "unparsed" }, at);
    if (again === null) return null;
    const body = noted.length === 0 ? again.view.text : `${text.noted(noted)}\n${again.view.text}`;
    conversations.answered(asked);
    const messageId = await show(ctx, { ...again.view, text: body });
    const next = [...asked.next, ...setAside(turn, asked.origin)];
    conversations.ask(chatId, messageId, again, asked.origin, at, next, answeredIn(ctx, asked));
    return "settled";
  }

  async function answerWithAccount(
    turn: Turn,
    asked: Asked,
    message: string,
    context: ReadingContext,
  ): Promise<Heard | null> {
    const { ctx, actor } = turn;
    if (asked.question.type !== "account") return null;
    const { create } = asked.question;
    const items = readMessage(message, context);
    const reading = items.length === 1 ? items[0]?.reading : undefined;
    if (create !== null && saysCreate(message)) {
      return finishWithAccount(turn, asked, createMissing(actor, create));
    }
    const { accounts } = readWallet(db, actor.user, actor.telegramId);
    const named = findAccountByName(accounts, message).account;
    // `карта` is the person's card, whatever it is called.
    const place = /^карт(?:а|у|очка|очку)$/iu.test(message.trim()) ? "на карте" : message;
    // `с наличных`: any form of the name, as in a correction, but not `кофе 300 с карты`, which is a new entry.
    const inForm =
      reading !== undefined && isEntryText(reading) && !("amountMissing" in reading)
        ? undefined
        : readCorrection(place, context)?.accountId;
    const account = named ?? accountOf(actor, inForm);
    if (account !== null) return finishWithAccount(turn, asked, account);
    const refused = await refuseMore(ctx, items);
    if (refused !== null) return refused;
    const { phrase } = asked.question;
    const sum = isMovement(phrase) ? sumFor(phrase, plainAnswer(message, context), context) : null;
    if (sum !== null && isMovement(phrase)) {
      // `кофе 5 евро`, then `600 динаров`: the same coffee in the money there is an account for.
      const isOther = (sum.currency ?? context.bareCurrency) !== (phrase.currency ?? context.bareCurrency);
      if (sum.currency !== null || isOther) {
        return finishQuestion(turn, asked, { ...phrase, amountMinor: sum.amountMinor, currency: sum.currency });
      }
      await say(ctx, text.askAccountAgain);
      return "hinted";
    }
    const amended = await amendQuestion(turn, asked, message);
    if (amended !== null || reading === undefined) return amended;
    // `13500` names no account either, and is not one more entry. `пришло 5000` is.
    const isSum = bareAmount(items) !== null && !(isMovement(phrase) && isOwnIncome(reading, message, phrase));
    if (!("amountMissing" in reading || reading.type === "unclear" || isSum)) return null;
    await say(ctx, text.askAccountAgain);
    return "hinted";
  }

  async function finishWithAccount(turn: Turn, asked: Asked, account: Account | null): Promise<Heard | null> {
    const { question } = asked;
    if (question.type !== "account" || account === null) return null;
    const { bareCurrency } = readWallet(db, turn.actor.user, turn.actor.telegramId);
    const phrase = withAccount(question.phrase, account, question.side, bareCurrency);
    if (phrase !== null) return finishQuestion(turn, asked, phrase);
    await say(turn.ctx, text.badAmount);
    return "hinted";
  }

  async function answerByButton(
    turn: Turn,
    prefix: string,
    accountId: string | undefined,
    argument: string | null,
  ): Promise<string | undefined> {
    const { ctx, actor, chatId, at } = turn;
    const messageId = ctx.callbackQuery?.message?.message_id;
    const asked = messageId === undefined ? null : conversations.under(chatId, messageId, at);
    if (asked === null || asked.origin.userId !== actor.user.id) return toast.questionGone;
    const { question } = asked;
    if (prefix === action.answerAmount && question.type === "amount") {
      const [minor, currency] = (argument ?? "").split(":");
      const amountMinor = Number(minor);
      if (currency === undefined || !Number.isSafeInteger(amountMinor)) return undefined;
      await finishQuestion(turn, asked, completeDraft(question.draft, { amountMinor, currency }));
      return undefined;
    }
    if (question.type !== "account") return undefined;
    const isNew = prefix === action.createMissingAccount;
    const account = isNew ? createMissing(actor, question.create) : accountOf(actor, accountId);
    if (account === null) return isNew ? toast.questionGone : toast.accountClosed;
    await finishWithAccount(turn, asked, account);
    return undefined;
  }

  /** An account that can be written to. */
  function accountOf(actor: Actor, id: string | undefined): Account | null {
    return listAccounts(db, actor.user.id).find((item) => item.id === id && !item.archived) ?? null;
  }

  function createMissing(
    actor: Actor,
    wanted: { readonly name: string; readonly currency: string } | null,
  ): Account | null {
    if (wanted === null) return null;
    const { accounts } = readWallet(db, actor.user, actor.telegramId);
    const existing = accounts.find(
      (item) => !item.archived && item.name === wanted.name && item.currency === wanted.currency,
    );
    return existing ?? createAccount(db, actor.user.id, wanted);
  }

  /** Writes the piece that was waiting for an answer. The question turns into its confirmation when it was a button. */
  async function finishQuestion(turn: Turn, asked: Asked, phrase: ParsedPhrase): Promise<Heard> {
    const { ctx, actor, chatId, at } = turn;
    const { origin } = asked;
    const { user } = actor;
    const replaced = origin.replaces === undefined ? null : getTransaction(db, user.id, origin.replaces.transactionId);
    const shown = replaced === null ? [] : messagesShowing(db, actor, [replaced.id]);
    const item: MessageItem = {
      source: origin.replaces?.source ?? "",
      reading: replaced === null ? phrase : keepDay(phrase, replaced),
    };
    const since = latestTransaction(db, user.id, actor.telegramId);
    const apply = db.sqlite.transaction(() => {
      const applied = applyMessage(db, actor, [item], at, {
        updateId: turn.updateId,
        message: { chatId, messageId: origin.messageId, line: origin.line },
      });
      const isDone = applied.type === "applied" && applied.outcomes.some(({ result }) => isWritten(result));
      if (isDone && replaced !== null) deleteTransaction(db, user.id, replaced.id);
      return applied;
    });
    const applied = apply();
    const outcome = applied.type === "replayed" ? undefined : applied.outcomes[0];
    if (outcome === undefined) return "settled";
    const { result } = outcome;
    const byButton = ctx.callbackQuery !== undefined;
    const given = answeredIn(ctx, asked);
    const reply = (view: View): Promise<number> => (byButton ? redraw(ctx, view) : show(ctx, view));
    if (isWritten(result)) {
      const written = readMessageLines(db, { chatId, messageId: origin.messageId })[origin.line]?.text ?? "";
      const source = asked.question.type === "words" ? asked.question.item.source : written;
      conversations.answered(asked);
      linkAnswers(turn, given, { source, result });
      const [line] = settingLines([outcome]).values();
      if (line !== undefined) rememberSettings(turn, origin.messageId, new Map([[origin.line, line]]), since);
      const send = async (): Promise<number> => {
        const sent = await reply(renderResult(db, actor, result, at));
        if (line !== undefined) settingsShown(turn, origin.messageId, sent);
        return sent;
      };
      await confirm(turn, entriesOf(result), send, linkOf({ source, result }));
      announce.changed(shown);
      await ask(turn, await writeSettled(turn, asked), true);
      return "settled";
    }
    const next = questionAbout(db, actor, item, result, at);
    if (next === null) {
      await say(ctx, renderResult(db, actor, result, at).text);
      return "hinted";
    }
    conversations.answered(asked);
    const questionId = await reply(next.view);
    conversations.ask(chatId, questionId, next, origin, at, [...asked.next, ...setAside(turn, origin)], given);
    return "settled";
  }

  /**
   * `кебаб 300 лир, такси 500 лир`: the account made for the first one is there for the others, so they are written
   * and only what is left is asked about.
   */
  async function writeSettled(turn: Turn, { next }: Asked): Promise<readonly Waiting[]> {
    const { ctx, actor, chatId, at } = turn;
    const { accounts } = readWallet(db, actor.user, actor.telegramId);
    const isThere = ({ name, currency }: { readonly name: string; readonly currency: string }) =>
      accounts.some((item) => !item.archived && item.name === name && item.currency === currency);
    const written = new Map<Waiting, Outcome>();
    for (const item of next) {
      const { question, messageId, line, replaces } = item;
      if (question.type !== "account" || question.create === null || !isThere(question.create)) continue;
      if (replaces !== undefined) continue;
      const source = readMessageLines(db, { chatId, messageId })[line]?.text ?? "";
      const reading = { source, reading: question.phrase };
      // The update is claimed by the answer itself.
      const message = { chatId, messageId, line };
      const applied = applyMessage(db, actor, [reading], at, { message });
      const [outcome] = applied.type === "applied" ? applied.outcomes : [];
      if (outcome !== undefined && isWritten(outcome.result)) written.set(item, outcome);
    }
    const outcomes = [...written.values()];
    if (outcomes.length === 0) return next;
    const entries = outcomes.flatMap(({ result }) => entriesOf(result));
    const send = () => show(ctx, renderOutcomes(db, actor, outcomes, at));
    await confirm(turn, entries, send, outcomes.flatMap(linkOf));
    return next.filter((item) => !written.has(item));
  }

  /**
   * The answers are part of the entry too: changing `350` later changes the amount, or what had arrived.
   * So does a second answer to the same question.
   */
  function linkAnswers(turn: Turn, given: Answered, { source, result }: Outcome): void {
    const completed: string[] = [];
    for (let step: Answered | null = given; step !== null; step = step.asked.after) {
      const { question, messageId } = step.asked;
      const isRate = rateIn(step.said) !== null;
      const about = !isRate && completed.some((later) => rateIn(later) !== null) ? BEFORE_RATE : "";
      if (question.type === "words") completed.unshift(step.said);
      const entry = result.type === "transfer" ? sideSaid(turn, step, result.transactions) : entryOf(result);
      for (const id of [messageId, step.answerId]) {
        if (id === null) continue;
        if (entry !== null) linkReply(turn, id, [{ text: about, transactionId: entry.id }], "about");
        // `90000` that has completed a plan is no entry of its own when it is changed later.
        else if (isSetting(result)) linkReply(turn, id, [{ text: source }]);
      }
    }
    const { messageId, line } = given.asked.origin;
    if (completed.length > 0) conversations.rememberGiven(turn.chatId, messageId, line, completed);
  }

  /** The side of a transfer that an answer is about: `купил евро`, then `100` for what came and `11700` for what left. */
  function sideSaid(
    { actor, at }: Turn,
    { asked: { question }, said }: Answered,
    legs: readonly [Transaction, Transaction],
  ): Transaction {
    const context = readingContext(db, actor, at);
    const isPrice =
      question.type === "words" &&
      question.item.reading.type === "unclear" &&
      question.item.reading.reason === "no_price";
    const isIncoming = isPrice
      ? legs[0].currency !== context.bareCurrency && legs[1].currency === context.bareCurrency
      : question.type === "arrival"
        ? question.isPaid !== true
        : question.type === "account" && question.side === "destination";
    const [usual, other] = isIncoming ? [legs[1], legs[0]] : legs;
    const isSaid = ({ amountMinor, currency }: Transaction) => {
      const sum = readSum(said, { ...context, bareCurrency: currency });
      return sum?.amountMinor === amountMinor && (sum.currency ?? currency) === currency;
    };
    return usual.currency !== other.currency && !isSaid(usual) && isSaid(other) ? other : usual;
  }

  /** The person changed a message they had sent: its entries follow the text. */
  async function handleEdit(ctx: Context): Promise<void> {
    const edited = ctx.editedMessage;
    const from = edited?.from;
    const message = edited?.text ?? edited?.caption;
    if (edited === undefined || from === undefined || message === undefined || message.startsWith("/")) return;
    const { actor, step } = loadSession(from.id);
    if (step !== "ready" || actor === null) return;
    const chatId = edited.chat.id;
    if (!conversations.hears(chatId, edited.message_id, message)) return;
    const source = { chatId, messageId: edited.message_id };
    // The text is read as of the day it was written, whenever it is edited.
    const at = writtenAt(ctx);
    const turn: Turn = { ctx, actor, chatId, updateId: ctx.update.update_id, at };
    const answered = conversations.answeredBy(chatId, edited.message_id);
    const heard = answered === null ? null : await hear(turn, answered.earlier, message);
    if (heard === "settled" && answered !== null) conversations.answered(answered.open);
    if (heard !== null) return;
    const waiting = conversations.dropFrom(chatId, edited.message_id);
    const links = readMessageLinks(db, source);
    const known = links.flatMap(({ transactionId }) => transactionId ?? []);
    if (known.some((id) => isForeign(actor, id))) {
      await say(ctx, text.otherLedger);
      return;
    }
    const [first] = links;
    if (first?.role === "reply") {
      await say(ctx, text.settingByText(first.text));
      return;
    }
    if (first?.role === "about") {
      const reminder = edited.reply_to_message;
      // `да`, then `ещё нет`, then `да` again.
      const isGone = first.transactionId === null && reminder !== undefined;
      if (isGone && (await answerReminder(turn, reminder, message))) return;
      await correctInWords(turn, first.transactionId ?? "", message, links, reminder === undefined);
      return;
    }
    const before = readMessageLines(db, source);
    const said = conversations.saidIn(chatId, edited.message_id);
    const answers = said?.answers ?? null;
    const { items, was } = readEdit(turn, message, before, said);
    if (said?.missed !== undefined) {
      if (said.text === message) return;
      // `35 0`, changed to `350`: the answer at last, unless the question has got another one since.
      const open = conversations.under(chatId, said.missed.messageId, at);
      if (open !== null && (await hear(turn, open, message)) !== null) return;
      if (edited.reply_to_message === undefined && bareAmount(items) !== null) {
        await say(ctx, text.noEntry);
        return;
      }
    }
    if (before.length === 0) {
      if (at < linksSince(db)) {
        await say(ctx, text.editTooOld);
        return;
      }
      const about = edited.reply_to_message;
      if (about !== undefined && (await answerReply(turn, message, about))) return;
      if (about !== undefined && (await answerReminder(turn, about, message))) return;
      if (about === undefined || !(await refuseMisplaced(turn, about, items))) await handleItems(turn, items);
      return;
    }
    const only = items.length === 1 ? items[0] : undefined;
    if (only !== undefined && known.length === 0 && !isEntryText(only.reading)) {
      const old = before.length === 1 ? readSaid(turn, before[0]?.text ?? "", null)[0]?.reading : undefined;
      // `отмени` with a word added is the same request, and must not undo one more entry.
      if (!isSameChange(old, only.reading)) await handleItems(turn, items);
      return;
    }
    // Looked up before the change: a removed entry is no longer linked to its messages.
    const record = conversations.settingsOf(chatId, edited.message_id, actor.user.id);
    const main = mainConfirmation(turn, known) ?? record?.shownId ?? undefined;
    const shown = messagesShowing(db, actor, known, main);
    const closed = expectationsClosedBy(db, actor.user.id, known);
    const since = latestTransaction(db, actor.user.id, actor.telegramId);
    const result = reviseMessage(db, actor, before, items, at, {
      updateId: turn.updateId,
      message: source,
      was,
      waiting,
      settings: record?.isTakenBack === true ? new Map() : record?.lines,
    });
    if (result.type === "replayed") return;
    conversations.rememberSaid(chatId, edited.message_id, { ...said, text: message, answers });
    if (answers !== null) shareEntries(turn, edited.message_id, answers.origin.messageId);
    for (const answerId of conversations.answersTo(chatId, edited.message_id))
      shareEntries(turn, edited.message_id, answerId);
    const { lines } = result.settings;
    const isNew = result.lines.some((line) => line.changed && isSetting(line.result));
    if (record !== null || lines.size > 0) {
      const { shownId = null } = record ?? {};
      conversations.rememberSettings(
        {
          chatId,
          messageId: edited.message_id,
          shownId,
          userId: actor.user.id,
          lines,
          since: isNew || record === null ? since : record.since,
          isTakenBack: lines.size === 0,
        },
        isNew,
      );
    }
    await reportEdit(turn, { messageId: edited.message_id, known, main }, result);
    const removed = new Set(result.removed.map(({ id }) => id));
    const gone = shown.filter(({ entryId }) => removed.has(entryId));
    rememberReverted(turn, { type: "removed", before: result.removed, closed }, gone, edited.message_id, main);
    // A question that was there before has its answer already.
    const added = new Set<Reading>(
      result.lines.flatMap(({ changed, existing, item }) => (changed && existing === null ? [item.reading] : [])),
    );
    for (const reading of askedBesides(items)) if (added.has(reading)) await answer(turn, reading);
    const touched = new Set([
      ...result.removed.map(({ id }) => id),
      ...result.lines.flatMap(({ changed, existing }) => (changed && existing !== null ? [existing.id] : [])),
    ]);
    // `кофе 350` that has become a transfer was written anew.
    const anew = new Map(
      result.lines.flatMap((line) => (line.existing === null ? [] : [[line.existing.id, entryOf(line.result)?.id]])),
    );
    announce.changed(
      shown.flatMap((item) =>
        touched.has(item.entryId) ? [{ ...item, entryId: anew.get(item.entryId) ?? item.entryId }] : [],
      ),
    );
  }

  /** What an edited message says now, `items`, and what it said before, both together with what completed them. */
  function readEdit(
    turn: Turn,
    message: string,
    before: readonly MessageLine[],
    said: Said | null,
  ): { readonly items: readonly MessageItem[]; readonly was: readonly MessageItem[] } {
    const context = readingContext(db, turn.actor, turn.at);
    const completed = (item: MessageItem, given: readonly string[] = []): MessageItem => {
      const add = (known: MessageItem, answer: string) =>
        readAnswered(known, plainAnswer(answer, context), context) ?? known;
      return { ...item, reading: given.reduce(add, item).reading };
    };
    const old = said === null ? [] : readSaid(turn, said.text, said.answers);
    const items = readSaid(turn, message, said?.answers ?? null).map((item, line) => {
      const same = old.findIndex(({ source }) => source === item.source);
      const place = same === -1 ? line : same;
      // `купил 200 евро` lacks the same thing as `купил 100 евро` did.
      const isAlike = JSON.stringify(old[place]?.reading) === JSON.stringify(item.reading);
      return isAlike ? completed(item, said?.given?.get(place)) : item;
    });
    const known = new Set(before.map((line) => nameIn(line, context)));
    return {
      items: items.flatMap((item) => apart(item, known)),
      was: old.map((item, line) => completed(item, said?.given?.get(line))),
    };
  }

  /** The lines of one message that name the same things as those of another one stand for the same entries. */
  function shareEntries({ actor, chatId, at }: Turn, fromId: number, toId: number): void {
    const context = readingContext(db, actor, at);
    const named = (messageId: number) =>
      readMessageLines(db, { chatId, messageId }).map((line) => ({ line, name: nameIn(line, context) }));
    const [from, to] = [named(fromId), named(toId)];
    const lines = to.map(({ line, name }) => {
      const [same, another] = from.filter((item) => item.name === name);
      // Of two lines about coffee nothing says which is which.
      const isOnly = another === undefined && to.filter((item) => item.name === name).length === 1;
      const entryId = name !== "" && isOnly ? same?.line.transactionId : null;
      return { ...line, transactionId: entryId ?? line.transactionId };
    });
    saveMessageLines(db, { chatId, messageId: toId }, lines, now());
  }

  /** Redraws the confirmation of an edited message, and says what the change did not do. */
  async function reportEdit(
    turn: Turn,
    edit: {
      readonly messageId: number;
      /** Entries the message had before. */
      readonly known: readonly string[];
      /** The bot's message that confirmed them. */
      readonly main: number | undefined;
    },
    { lines, removed, held, settings }: Extract<RevisionResult, { type: "revised" }>,
  ): Promise<void> {
    const { ctx, actor, at } = turn;
    const changed = lines.filter((line) => line.changed);
    const { undone, kept: later, staying } = settings;
    const linesOf = (entries: readonly Transaction[]) => describeDeleted(db, actor.user.id, entries);
    const notes = [
      ...(held.length === 0 ? [] : [text.editHeld(linesOf(held))]),
      ...(undone.length === 0 ? [] : [text.settingsUndone(undone)]),
      ...(later.length === 0 ? [] : [text.settingsKept(later)]),
      ...(staying.length === 0 ? [] : [text.settingsStay(staying)]),
    ];
    if (changed.length === 0 && removed.length === 0 && notes.length === 0) return;
    const asking = changed.flatMap(({ existing, item, result, line }): Waiting[] => {
      if (isWritten(result)) return [];
      const next = questionAbout(db, actor, item, result, at);
      const { messageId } = edit;
      if (next === null || existing === null) return next === null ? [] : [{ ...next, messageId, line }];
      const view = { ...next.view, text: `${next.view.text}\n${text.staysUntilAnswered}` };
      return [{ ...next, view, messageId, line, replaces: { transactionId: existing.id, source: item.source } }];
    });
    const asked = new Set(asking.map(({ line }) => line));
    const besides: ReadonlySet<Reading> = askedBesides(lines.map(({ item }) => item));
    // A line that could not be read leaves its entry as it was, and that has to be seen: it is still in the ledger.
    const kept = lines.filter(({ existing, result }) => existing !== null && !isWritten(result));
    const unread = kept.filter(({ line }) => !asked.has(line));
    const outcomes = lines
      .filter((line) => !kept.includes(line) && !asked.has(line.line))
      .filter(({ item: { reading } }) => !isPoliteness(reading) && !besides.has(reading))
      .map(({ item, result }) => ({ source: item.source, result }));
    const hasWritten = removed.length + undone.length > 0 || changed.some(({ result }) => isWritten(result));
    if (hasWritten) {
      const isKnown = new Set(edit.known);
      const created = outcomes.flatMap(({ result }) => entriesOf(result)).filter(({ id }) => !isKnown.has(id));
      await confirm(
        turn,
        created,
        async () => {
          const isPart = outcomes.length < lines.length;
          const view = outcomes.length === 0 ? { text: "" } : renderOutcomes(db, actor, outcomes, at, isPart);
          const parts = [
            ...(outcomes.length === 0 ? [] : [view.text]),
            ...kept.flatMap(({ existing, item, line }) => {
              if (existing === null) return [];
              const entry = linesOf(rowsOf(existing)).join("\n");
              return [asked.has(line) ? entry : text.lineStays(clip(item.source, 80), entry)];
            }),
            ...(removed.length === 0 ? [] : [text.undoneAll(linesOf(removed))]),
            ...notes,
          ];
          const next = { ...view, text: fit(parts.join("\n\n")) };
          const { main, messageId } = edit;
          const sent = main !== undefined && (await rewrite(ctx, main, next)) ? main : await show(ctx, next);
          settingsShown(turn, messageId, sent);
          return sent;
        },
        [...outcomes.flatMap(linkOf), ...kept.flatMap(({ existing }) => existing?.id ?? [])],
      );
    } else if (unread.length > 0) {
      const reasons = unread.flatMap(({ result }) => failureReason(db, actor, result, at) ?? []);
      const answer = reasons.length === 0 ? text.editUnread : [...reasons, text.entryStays].join("\n");
      await say(ctx, fit([answer, ...notes].join("\n\n")));
    } else {
      const failed = outcomes.filter(({ result }) => !isWritten(result));
      const isPart = failed.length < lines.length;
      const told = failed.length === 0 ? [] : [renderOutcomes(db, actor, failed, at, isPart).text];
      if (told.length + notes.length > 0) await say(ctx, fit([...told, ...notes].join("\n\n")));
    }
    await ask(turn, asking, hasWritten);
  }

  function rowsOf(entry: Transaction): readonly Transaction[] {
    return getTransferLegs(db, entry.userId, entry.id) ?? [entry];
  }

  /** The message that confirmed all of these entries, or else the latest one about the first of them. */
  function mainConfirmation({ chatId }: Turn, ids: readonly string[]): number | undefined {
    const [first] = ids;
    if (first === undefined) return undefined;
    const size = (messageId: number) => readMessageLinks(db, { chatId, messageId }).length;
    return [...listEntryMessages(db, chatId, first, "reply")].sort((left, right) => size(right) - size(left))[0];
  }

  function writtenAt(ctx: Context): Date {
    const sent = ctx.msg?.date;
    const current = now();
    // Never later than now: the clocks of Telegram and the server may differ by a moment.
    return sent === undefined ? current : new Date(Math.min(sent * 1000, current.getTime()));
  }

  // Commands

  async function runCommand(turn: Turn, name: CommandName, argument: string, said?: Period): Promise<void> {
    const { ctx, actor, chatId, at } = turn;
    const { user } = actor;
    const today = localDay(at, user.timeZone);
    const period = said ?? periodIn(turn, name, argument);
    const month = period === undefined ? monthContaining(at, user.timeZone) : monthOf(period.from);
    // What was written after the command and says nothing is not passed over in silence.
    const unread = argument.length > 0 && period === undefined ? argument : null;
    const isLonger = period?.unit === "year" || period?.unit === "range";
    switch (name) {
      case "help":
        await say(ctx, text.help, appKeyboard);
        return;
      case "app":
        if (appKeyboard === undefined) await say(ctx, text.appMissing);
        else await say(ctx, text.app, appKeyboard);
        return;
      case "today":
        await show(ctx, withUnread(dayView(db, actor, period?.from ?? today, at), unread));
        return;
      case "week":
        await show(ctx, withUnread(weekView(db, actor, period?.from ?? today, at), unread));
        return;
      case "month":
        // The screen shows one calendar month; a year or any other stretch is answered like a question about it.
        if (isLonger) await show(ctx, answerView(db, actor, { ...EVERYTHING_SPENT, period }, at));
        else await show(ctx, withUnread(monthScreen(db, actor, month, at, appUrl), unread));
        return;
      case "last":
        await show(ctx, lastView(db, actor, 0, at));
        return;
      case "find":
        if (argument.length === 0) await say(ctx, text.findWhat);
        else await show(ctx, findView(db, actor, argument, at));
        return;
      case "accounts":
        awaitFigure(turn, EVERYTHING_HELD, 0, await show(ctx, accountsView(db, actor)));
        return;
      case "limits":
        awaitFigure(turn, EVERY_LIMIT, 0, await show(ctx, limitsView(db, actor, at)));
        return;
      case "plans":
        await show(ctx, withUnread(plansView(db, actor, plannedMonth(turn, month), at), unread));
        return;
      case "people":
        await show(ctx, peopleView(db, actor, at));
        return;
      case "invite":
        await show(ctx, sharing.invite(ctx, actor, at));
        return;
      case "remind": {
        const minute = minuteOfDay(argument);
        if (minute !== null) updatePerson(db, actor.telegramId, eveningReminder(minute, user, at), at);
        else if (OFF.test(argument)) updatePerson(db, actor.telegramId, { reminderMinute: null }, at);
        else if (argument.length > 0) await say(ctx, text.timeUnread(clip(argument)));
        await show(ctx, remindersView(db, actor));
        return;
      }
      case "quick": {
        if (OFF.test(argument)) {
          await say(ctx, text.quickOff, { remove_keyboard: true });
          return;
        }
        const quick = quickKeyboard(db, actor, at);
        if (quick === null) await say(ctx, text.quickEmpty);
        else await say(ctx, text.quickOn, quick.keyboard);
        return;
      }
      case "repeat": {
        const last =
          argument === "" ? latestTransaction(db, user.id, actor.telegramId) : latestAbout(db, actor, argument);
        if (last === null && argument !== "") {
          await say(ctx, text.repeatWhat(clip(argument)));
          return;
        }
        const done = last === null ? toast.alreadyUndone : await repeat(turn, last.id);
        if (done !== toast.repeated) await say(ctx, done === undefined ? text.replayed : text.repeatGone);
        return;
      }
      case "undo": {
        const last = latestTransaction(db, user.id, actor.telegramId);
        const kind = KIND_SAID.get(argument.toLowerCase());
        if (kind !== undefined && last !== null && last.kind !== kind) {
          const { text: list, ...view } = lastView(db, actor, 0, at);
          await show(ctx, { ...view, text: fit(`${text.undoOther}\n\n${list}`) });
          return;
        }
        // `удали последнюю трату` is not about a limit that was set after it.
        const record = kind === undefined ? conversations.latestSettings(chatId, user.id) : null;
        if (record !== null && !isNewer(last, record.since)) {
          await cancelSettings(turn, record);
          return;
        }
        const ids = last === null ? [] : [last.id];
        const shown = messagesShowing(db, actor, ids);
        const closed = expectationsClosedBy(db, user.id, ids);
        const undone = undoLatest(turn);
        if (undone.type === "undone") {
          rememberReverted(turn, { type: "removed", before: undone.deleted, closed }, shown);
          const lines = describeDeleted(db, user.id, undone.deleted);
          await confirm(turn, [], () => say(ctx, text.undone(lines.join("\n"))));
          announce.changed(shown);
        } else await say(ctx, undone.type === "replayed" ? text.replayed : text.nothingToUndo);
        return;
      }
      case "restore":
        await bringBack(turn, argument);
        return;
      case "export": {
        if (latestTransaction(db, user.id) === null) {
          await say(ctx, text.exportEmpty);
          return;
        }
        const file = exportCsv(db, actor, period ?? null, today);
        if (unread !== null) await say(ctx, text.argumentUnread(clip(unread)));
        await ctx.replyWithDocument(new InputFile(Buffer.from(file.content, "utf8"), file.name), {
          caption: file.caption,
        });
        return;
      }
    }
  }

  /** Keeps what was removed or corrected for `верни`. `also` are more messages about it. */
  function rememberReverted(
    { actor, chatId, at }: Turn,
    reverted: Pick<Reverted, "type" | "before" | "closed">,
    shown: readonly Shown[],
    ...also: readonly (number | undefined)[]
  ): void {
    const here = shown.filter((message) => message.chatId === chatId).map(({ messageId }) => messageId);
    const messageIds = [...here, ...also.filter((messageId) => messageId !== undefined)];
    conversations.rememberReverted(chatId, { ...reverted, userId: actor.user.id, messageIds }, at);
  }

  /**
   * `верни`: puts back the entry that was removed last, or the one that is named or replied to. A correction can be
   * taken back only while nothing was written after it.
   */
  async function bringBack(turn: Turn, said: string, transactionId?: string): Promise<void> {
    const { ctx, actor, chatId, updateId, at } = turn;
    const last = conversations.lastReverted(chatId, actor.user.id, at);
    const repliedId = ctx.message?.reply_to_message?.message_id ?? 0;
    const known = conversations
      .revertedHere(chatId, actor.user.id, at)
      .filter((item) => item.type === "removed" || item === last)
      .filter(
        ({ before, messageIds }) =>
          // The confirmation of an edited message is about what is left of it, and shows what was removed.
          transactionId === undefined ||
          messageIds.includes(repliedId) ||
          before.some(({ id }) => id === transactionId),
      );
    const shownThere = known.filter(({ messageIds }) => messageIds.includes(repliedId));
    const [found] = (shownThere.length > 0 ? shownThere : known).flatMap((item) => {
      const rows = namedAmong(item.before, said);
      return rows.length === 0 ? [] : [{ item, rows }];
    });
    if (found === undefined) {
      await say(ctx, text.nothingToRestore);
      return;
    }
    const { item, rows } = found;
    const ids = new Set(rows.map(({ id }) => id));
    const shown = messagesShowing(db, actor, [...ids]);
    const apply = db.sqlite.transaction(() => {
      if (isUpdateHandled(db, updateId)) return null;
      claimUpdate(db, updateId, at);
      return putBack(db, actor, { ...item, before: rows }, at);
    });
    const restored = orRefused(apply);
    if (restored === null || restored.length === 0) {
      await say(ctx, restored === null ? text.replayed : text.notRestored);
      return;
    }
    conversations.broughtBack(chatId, item, ids);
    const entries = restored.filter(isEntry);
    const [entry] = entries;
    const isRemoved = item.type === "removed";
    const view =
      entry !== undefined && entries.length === 1 ? viewEntry(db, actor, entry, at) : { text: "", keyboard: undefined };
    const body =
      view.text === ""
        ? text.restoredAll(describeDeleted(db, actor.user.id, restored))
        : `${isRemoved ? text.restored : text.correctionUndone}\n${view.text}`;
    const about = entries.map(({ id }) => id);
    await confirm(turn, isRemoved ? restored : [], () => show(ctx, { ...view, text: fit(body) }), about);
    announce.changed(shown);
  }

  /** The period written after a command: `/month октябрь`, `/today вчера`, `/week прошлая`. */
  function periodIn(turn: Turn, name: CommandName, argument: string): Period | undefined {
    if (argument.length === 0) return undefined;
    const isBefore = /^(?:прошл|предыдущ)\S*$/iu.test(argument);
    const before = name === "week" ? "прошлую неделю" : name === "today" ? "вчера" : "прошлый месяц";
    const words = `итоги за ${isBefore ? before : argument}`;
    const reading = readMessage(words, readingContext(db, turn.actor, turn.at))[0]?.reading;
    return reading?.type === "command" ? reading.period : undefined;
  }

  /** A month without a year is the nearest one: in December, `планы на январь` looks ahead and not eleven months back. */
  function plannedMonth({ ctx, actor, at }: Turn, month: CalendarMonth): CalendarMonth {
    if (/\d{4}/.test(ctx.msg?.text ?? "")) return month;
    const isFarBack = monthsBetween(month, monthContaining(at, actor.user.timeZone)) > 6;
    return isFarBack ? { year: month.year + 1, month: month.month } : month;
  }

  function screen(turn: Turn, prefix: string, argument: string | null): View | null {
    const { actor, at } = turn;
    if (prefix === action.last) {
      const skip = Number(argument);
      return Number.isSafeInteger(skip) && skip >= 0 ? lastView(db, actor, skip, at) : null;
    }
    if (prefix === action.month || prefix === action.plans) {
      const month = readMonth(argument);
      if (month === null) return null;
      return prefix === action.month ? monthScreen(db, actor, month, at, appUrl) : plansView(db, actor, month, at);
    }
    if (argument === null || parseDay(argument) === null) return null;
    return prefix === action.day ? dayView(db, actor, argument, at) : weekView(db, actor, argument, at);
  }

  /**
   * `/undo`, applied at most once per Telegram update: the deletion and the "this update is done" mark share one
   * transaction, so a redelivered `/undo` does not go on to remove the entry before.
   * It removes the person's own latest entry, never somebody else's.
   */
  function undoLatest(
    turn: Turn,
  ): { readonly type: "replayed" | "nothing" } | { readonly type: "undone"; readonly deleted: readonly Transaction[] } {
    const { actor, updateId, at } = turn;
    const apply = db.sqlite.transaction(() => {
      if (isUpdateHandled(db, updateId)) return { type: "replayed" as const };
      const deleted = deleteLatestTransaction(db, actor.user.id, actor.telegramId);
      if (deleted.length === 0) return { type: "nothing" as const };
      claimUpdate(db, updateId, at);
      return { type: "undone" as const, deleted };
    });
    return apply();
  }

  return { bot, announce };
}

const EVERYTHING_SPENT = { type: "question", about: "spent", subject: null } as const;
const EVERY_LIMIT = { type: "question", about: "limit", subject: null, period: null } as const;
const EVERYTHING_HELD = { type: "question", about: "balance", subject: null, period: null } as const;

const OFF = /^(?:off|выкл|выключи|убери|убрать|нет|стоп)$/iu;

// Telegram has a button of its own for the app, next to the menu.
const COMMANDS: ReadonlySet<string> = new Set([...commands.map(({ command }) => command), "app"]);

function isCommand(name: string): name is CommandName {
  return COMMANDS.has(name);
}

function nameOf(ctx: Context): string {
  return [ctx.from?.first_name, ctx.from?.last_name].flatMap((part) => part ?? []).join(" ");
}

function isMiniAppUrl(url: string | undefined): url is string {
  if (url === undefined) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname !== "example.com";
  } catch {
    return false;
  }
}

function isKind(value: string | null): value is "expense" | "income" | "refund" {
  return value === "expense" || value === "income" || value === "refund";
}

function isPlansScreen(ctx: Context): boolean {
  const rows = ctx.callbackQuery?.message?.reply_markup?.inline_keyboard ?? [];
  return rows
    .flat()
    .some((item) => "callback_data" in item && readCallback(item.callback_data)?.prefix === action.plans);
}

/** True for a message that lists several entries, so that one of them does not take its place. */
function isEntryList(ctx: Context): boolean {
  const pressed = ctx.callbackQuery?.message;
  return pressed !== undefined && "text" in pressed && buttonsOf(pressed).some(({ prefix }) => ENTRY_LISTS.has(prefix));
}

/** The one entry that the buttons under a message are about. */
function entryUnder(message: Message): string | null {
  const offered = buttonsOf(message);
  if (offered.some(({ prefix }) => ENTRY_LISTS.has(prefix))) return null;
  const named = offered.flatMap(({ prefix, ids: [id] }) => (ENTRY_ACTIONS.has(prefix) ? (id ?? []) : []));
  const [only, other] = new Set(named);
  return other === undefined ? (only ?? null) : null;
}

/** The buttons under a message, as what they do. */
function buttonsOf(message: Message): readonly NonNullable<ReturnType<typeof readCallback>>[] {
  return (message.reply_markup?.inline_keyboard ?? [])
    .flat()
    .flatMap((item) => ("callback_data" in item ? (readCallback(item.callback_data) ?? []) : []));
}

/** False for the receiving leg of a transfer: the sending one stands for both. */
function isEntry(transaction: Transaction): boolean {
  return transaction.kind !== "transfer" || transaction.direction === "outflow";
}

/** What a text says when it writes nothing down. */
type SpokenPhrase = Extract<Reading, { type: "command" | "question" | "hello" | "thanks" | "unclear" }>;

/** True for a text that writes something down, or would if it had an amount. */
function isEntryText(reading: Reading): reading is Exclude<Reading, SpokenPhrase> {
  return !["command", "question", "hello", "thanks", "unclear"].includes(reading.type);
}

/** Words that are neither an entry nor an answer: `включи музыку`, `создай категорию Дети`. */
function isBesides(reading: Reading): boolean {
  return reading.type === "unclear" && ["not_understood", "new_category", "new_account"].includes(reading.reason);
}

/** No message asks more than this, and each answer is a message of its own. */
const MOST_ANSWERS = 5;

/** The questions among several lines: `кофе 350, сколько осталось на кафе?`. */
function askedBesides(items: readonly MessageItem[]): ReadonlySet<SpokenPhrase> {
  if (items.length < 2) return new Set();
  const asked = items.flatMap(({ reading }) => (isQuestionAside(reading) ? [reading] : []));
  return new Set(asked.slice(0, MOST_ANSWERS));
}

/** A command that only shows something, or a mistyped one, leaves a question of the bot open. */
function keepsQuestion(command: string): boolean {
  return !(isCommand(command) && CHANGING.has(command));
}

/** `отмена`, `отмени это`, but not `отмени последнюю трату`, which says what. */
function saysCancel(message: string): boolean {
  return /отмен/iu.test(message) && !/запис|трат|расход|покупк|доход|перевод|возврат/iu.test(message);
}

/** Nothing for a change that the rules of the ledger do not allow any more, such as an account that is gone. */
function orRefused<T>(run: () => readonly T[] | null): readonly T[] | null {
  try {
    return run();
  } catch (error) {
    if (error instanceof LedgerError) return [];
    throw error;
  }
}

/** How people call an entry of each kind: `удали последнюю трату`. */
const KIND_SAID: ReadonlyMap<string, Transaction["kind"]> = new Map([
  ["трату", "expense"],
  ["расход", "expense"],
  ["покупку", "expense"],
  ["доход", "income"],
  ["возврат", "refund"],
  ["перевод", "transfer"],
]);

/** The person's newest entry of a kind, or one that mentions the words: `повтори последний расход`, `повтори кофе`. */
function latestAbout(db: Mon22rDb, { user, telegramId }: Actor, said: string): Transaction | null {
  const kind = KIND_SAID.get(said.toLowerCase());
  const wanted = wordsOf(said);
  const isOwn = ({ createdBy }: Transaction) => createdBy === null || createdBy === telegramId;
  const isAsked = (entry: Transaction) =>
    kind === undefined ? mentions(entry.description, wanted) : entry.kind === kind;
  return listTransactions(db, user.id).find((entry) => isEntry(entry) && isOwn(entry) && isAsked(entry)) ?? null;
}

function isSameChange(was: Reading | undefined, reading: Reading): boolean {
  return was?.type === "command" && reading.type === "command" && was.name === reading.name && CHANGING.has(was.name);
}

function isPresent(value: unknown): boolean {
  return value !== undefined;
}

/** Ledger rows a result stands for: one, or both legs of a transfer. */
function entriesOf(result: Outcome["result"]): readonly Transaction[] {
  if (result.type === "transfer") return result.transactions;
  return result.type === "saved" ? [result.transaction] : [];
}

/** The question together with the message that answers it. */
function answeredIn(ctx: Context, asked: Asked): Answered {
  const answer = ctx.message ?? ctx.editedMessage;
  return { asked, answerId: answer?.message_id ?? null, said: answer?.text ?? "" };
}

/** `по 117`, `по курсу 117,5 динаров`, `курс 117` */
function rateIn(said: string): number | null {
  const rate = /^(?:по|курс)\s\D*(\d+(?:[.,]\d+)?)\D*$/iu.exec(said.trim())?.[1];
  return rate === undefined || Number(rate.replace(",", ".")) === 0 ? null : Number(rate.replace(",", "."));
}

/**
 * `по 118` about 11 700 RSD → 100 EUR: the person's own money is counted from the other one. Null when neither side
 * is in it.
 */
function sumAtRate(
  legs: readonly [Transaction, Transaction],
  rate: number,
  ownCurrency: string | undefined,
): Pick<Correction, "amountMinor" | "currency"> | null {
  const own = legs.find(({ currency }) => currency === ownCurrency);
  const other = legs.find(({ currency }) => currency !== ownCurrency);
  if (own === undefined || other === undefined) return null;
  const units = other.amountMinor / 10 ** minorExponent(other.currency);
  // Dollars for euros are quoted either way, and the sum that is there tells which way it was.
  const away = (sum: number) => Math.abs(Math.log(sum / own.amountMinor));
  const [amountMinor = 0] = [units * rate, units / rate]
    .map((sum) => Math.round(sum * 10 ** minorExponent(own.currency)))
    .sort((left, right) => away(left) - away(right));
  return amountMinor > 0 ? { amountMinor, currency: own.currency } : null;
}

/** An entry as it was before it had a sum. */
function draftOf({ description, occurredAt }: Transaction): DraftPhrase {
  return { type: "expense", note: description, occurredAt, categoryName: null, amountMissing: true };
}

/** The amount of a message that holds nothing but an amount, and maybe an account or a day. */
function bareAmount(items: readonly MessageItem[]): MovementPhrase | null {
  const reading = items.length === 1 ? items[0]?.reading : undefined;
  if (reading?.type !== "expense" && reading?.type !== "income" && reading?.type !== "refund") return null;
  return "amountMissing" in reading || reading.note.length > 0 ? null : reading;
}

/**
 * What a message says about the price of `asked`: `350`, `это 350`, `по 175 каждый`, `кофе 350`. Null for an entry of
 * its own, such as `снял 5000`.
 */
function sumFor(asked: MovementPhrase | DraftPhrase, said: string, context: ReadingContext): MovementPhrase | null {
  const each = priceOfEach(said, asked, context);
  if (each !== null) return onlyEntry(readMessage(each, context));
  const sum = sameThing(readMessage(said, context), asked) ?? readSum(said, context);
  return sum === null || isOwnIncome(sum, said, asked) ? null : sum;
}

/** `пришло 5000` is no price of a coffee, while `подарок` may have come, and `+5000` says that it did. */
function isOwnIncome({ type }: Reading, said: string, asked: MovementPhrase | DraftPhrase): boolean {
  if (type !== "income" || asked.type === "income" || /^\+|прода/iu.test(said)) return false;
  return namesThing(asked.note) && !/подар/iu.test(asked.note);
}

type Answers = {
  readonly amounts: readonly { readonly source: string; readonly reading: MovementPhrase }[];
  readonly rest: readonly MessageItem[];
  /** `по акции` in `350, по акции`: says more about what was asked. */
  readonly aside: string | null;
};

/** `350, такси 800` has no name in its first part, so it is no list. */
const FIRST_PART = /^([^\n,;]*?\d[^\n,;]*?)(?:\n|[,;]\s+(?:(?:и|а|но)\s+)?|\s+и\s+)(\S[\s\S]*)$/iu;

/** The sums one message answers with, and what else it says: `350, такси 800`. Null when a part of it is not clear. */
function answersIn(message: string, context: ReadingContext): Answers | null {
  const sumOf = (item: MessageItem) => bareAmount([item]) ?? readSum(item.source, context);
  const items = readMessage(message, context);
  const isList = items.length > 1 && items.some((item) => sumOf(item) !== null);
  const amounts: Answers["amounts"][number][] = [];
  let left = message;
  for (let cut = isList ? null : FIRST_PART.exec(left); cut !== null; cut = FIRST_PART.exec(left)) {
    const [, source = "", others = ""] = cut;
    const reading = readSum(source, context);
    if (reading === null) break;
    amounts.push({ source, reading });
    left = others;
  }
  const isCut = amounts.length > 0;
  const rest: MessageItem[] = [];
  for (const item of isCut ? readMessage(left, context) : items) {
    const reading = isList || isCut ? sumOf(item) : null;
    if (reading === null) rest.push(item);
    else amounts.push({ source: item.source, reading });
  }
  const [only] = rest;
  const isDraft = isCut && rest.length === 1 && only !== undefined && "amountMissing" in only.reading;
  if (isDraft && !namesThing(only.source)) return { amounts, rest: [], aside: only.source };
  return rest.every(({ reading }) => reading.type !== "unclear") ? { amounts, rest, aside: null } : null;
}

type AskedLine = Pick<Waiting, "messageId" | "line">;
/** A line that was asked about, and where its entry stands among the items of the answer. */
type Settled = AskedLine & { readonly place: number };

const ONLY_PLACE: ReadonlySet<string> = new Set(["occurredAt", "accountId", "accountName"]);
/**
 * `350, такси 800` with the thing that the sum is for, `350 и 120` for several lines that wait, and `булка 120` for the
 * one it names. `settled` are the lines that got a sum. Null when the message holds no answer.
 */
function readTogether(
  asked: Asked,
  message: string,
  context: ReadingContext,
): { readonly items: readonly MessageItem[]; readonly settled: readonly Settled[] } | "too_many" | "unsure" | null {
  const answers = asked.origin.replaces === undefined ? answersIn(message, context) : null;
  if (answers === null) return null;
  const { amounts, rest, aside } = answers;
  const wanted = [waitingAgain(asked), ...asked.next].flatMap(({ question, messageId, line, replaces }) =>
    question.type === "amount" && replaces === undefined ? [{ draft: question.draft, line: { messageId, line } }] : [],
  );
  const known = new Set(wanted.map(({ draft }) => noteKey(draft.note)));
  const named: { readonly item: MessageItem; readonly line: AskedLine }[] = [];
  const others: MessageItem[] = [];
  for (const item of rest) {
    const { reading } = item;
    const key = nameOfLine(reading);
    // `350, булка` when the roll is to be asked about anyway.
    if ("amountMissing" in reading && known.has(key)) continue;
    const place = wanted.findIndex(({ draft }) => noteKey(draft.note) === key);
    // `хлеб 90, 120` reads as two loaves, while the second sum may be for the kefir that waits.
    if (place === -1 && known.has(key) && wanted.length > 0) return "unsure";
    const [found] = isMovement(reading) && place !== -1 ? wanted.splice(place, 1) : [];
    if (found === undefined || !isMovement(reading) || "amountMissing" in reading) others.push(item);
    else named.push({ item: { ...item, reading: completeDraft(found.draft, reading) }, line: found.line });
  }
  const sums = amounts.length === 0 ? [] : asked.question.type === "amount" ? shareOut(amounts, wanted, aside) : null;
  if (sums === null || typeof sums === "string") return sums;
  const answered = [...sums, ...named];
  const settled = answered.flatMap(({ line }, place) => (line === null ? [] : [{ ...line, place }]));
  return settled.length === 0 ? null : { items: [...answered.map(({ item }) => item), ...others], settled };
}

/** The sums for the things that wait for one, in their order. The second one for `кофе и булка` has no line of its own. */
function shareOut(
  amounts: Answers["amounts"],
  wanted: readonly { readonly draft: DraftPhrase; readonly line: AskedLine }[],
  aside: string | null,
): readonly { readonly item: MessageItem; readonly line: AskedLine | null }[] | "too_many" | "unsure" | null {
  const [first] = wanted;
  // `кофе 350, 120` says all of it by itself.
  if (first === undefined) return null;
  const names = aside === null ? namesIn(first.draft) : [`${first.draft.note}, ${aside}`];
  const isSplit = names.length === amounts.length;
  if (!isSplit && amounts.length > wanted.length) return "too_many";
  const isShort = names.length > amounts.length || wanted.length > amounts.length;
  if (isShort && amounts.some(({ source }) => TWO_SUMS.test(source))) return "unsure";
  return amounts.map(({ source, reading }, index) => {
    const { draft, line } = (isSplit ? first : wanted[index]) ?? first;
    const phrase = isSplit ? { ...draft, note: names[index] ?? draft.note } : draft;
    const item = { source: `${phrase.note} ${source}`, reading: completeDraft(phrase, reading) };
    return { item, line: isSplit && index > 0 ? null : line };
  });
}

function waitingAgain({ question, view, origin }: Asked): Waiting {
  const { messageId, line, replaces } = origin;
  return { question, view, messageId, line, ...(replaces === undefined ? {} : { replaces }) };
}

function isSameLine(left: AskedLine, right: AskedLine): boolean {
  return left.messageId === right.messageId && left.line === right.line;
}

/** What a message says about the thing the bot asks about, before there is an entry. */
function changeOfOpen(
  question: Exclude<Question, { readonly type: "converted" | "words" }>,
  message: string,
  context: ReadingContext,
): Correction | null {
  // `2 штуки`
  if (question.type === "amount" && /\p{L}/u.test(message) && isCount(message))
    return { note: `${question.draft.note} ${message.trim()}` };
  const said = readCorrection(message, context);
  const { note: words, ...place } = said ?? {};
  const parts = Object.entries(place).flatMap(([part, value]) => (isPresent(value) ? [part] : []));
  // `вчера ездил` about `такси`.
  const isPlace = words === undefined || namesOnlyDeeds(words);
  if (parts.length > 0 && isPlace && parts.every((part) => ONLY_PLACE.has(part))) return place;
  const note = question.type === "amount" ? question.draft.note : "note" in question.phrase ? question.phrase.note : "";
  const currency = context.bareCurrency ?? "";
  const fix = readFix(message, context, [[{ id: "", note, amountMinor: null, currency, isExchange: false }]]);
  return fix?.type === "found" && fix.correction.remove !== true ? fix.correction : null;
}

function completeDraft(
  draft: DraftPhrase,
  answer: Pick<MovementPhrase, "amountMinor" | "currency"> & Partial<MovementPhrase>,
): MovementPhrase {
  const { amountMissing: _, ...rest } = draft;
  // `кофе с карты`, then `350 с альфы`: the answer says it last, by an id or by a name that several accounts share.
  const place = answer.accountId === undefined && answer.accountName === undefined ? draft : answer;
  return {
    ...rest,
    // `подарок`, then `+5000`: the sign says what the words did not.
    type: draft.type === "expense" ? (answer.type ?? draft.type) : draft.type,
    amountMinor: answer.amountMinor,
    currency: answer.currency,
    accountId: place.accountId,
    accountName: place.accountName,
    categoryId: answer.categoryId ?? draft.categoryId,
    categoryName: answer.categoryName ?? draft.categoryName,
    ...(answer.dated === true && answer.occurredAt !== undefined ? { occurredAt: answer.occurredAt, dated: true } : {}),
  };
}

/** `2026-11` */
function readMonth(value: string | null): CalendarMonth | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value ?? "");
  return match === null ? null : { year: Number(match[1]), month: Number(match[2]) };
}

function monthOf(day: string): CalendarMonth {
  return { year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)) };
}

/** `21:30`, `21`, `в 9 вечера` or `21 час` as a minute of the day. */
function minuteOfDay(value: string): number | null {
  const match = /^(?:в\s+)?(\d{1,2})(?:[:.](\d{2}))?(?:\s*ч(?:ас(?:а|ов)?)?\.?)?(?:\s+(утра|дня|вечера|ночи))?$/iu.exec(
    value,
  );
  if (match === null) return null;
  const [, hours, minutes = "0", part] = match;
  const isTwelveHour = part !== undefined && Number(hours) <= 12;
  const isLate = /^(?:дня|вечера)$/iu.test(part ?? "");
  const hour = isTwelveHour ? (Number(hours) % 12) + (isLate ? 12 : 0) : Number(hours);
  return hour < 24 && Number(minutes) < 60 ? hour * 60 + Number(minutes) : null;
}

/** What a message shows for one line: an entry, or anything else, which has no entry. */
type Link = string | { readonly text: string; readonly transactionId?: string };

function linkOf({ source, result }: Outcome): readonly Link[] {
  const entry = entryOf(result);
  if (entry !== null) return [entry.id];
  // A line that failed is told about as well, so the message is not about the entries alone.
  return [{ text: isSetting(result) ? source : "" }];
}

/** True for an answer to a message that asks whether something was paid or has come. */
function isReminder(ctx: Context): boolean {
  const about = (ctx.message ?? ctx.editedMessage)?.reply_to_message;
  return about !== undefined && buttonsOf(about).some(({ prefix }) => DUE.has(prefix));
}

/** `кофе 350`: complete by itself, whatever it replies to. */
function isNamedEntry([item, ...more]: readonly MessageItem[]): boolean {
  if (item === undefined || more.length > 0) return more.length > 0;
  const { reading } = item;
  return isMovement(reading) && !("amountMissing" in reading) && reading.note !== "";
}

/** `хлеб 90` in answer to `хлеб — сколько?` */
function sameThing(items: readonly MessageItem[], { note }: { readonly note: string }): MovementPhrase | null {
  const reading = onlyEntry(items);
  return reading !== null && noteKey(reading.note) === noteKey(note) ? reading : null;
}

function onlyEntry(items: readonly MessageItem[]): MovementPhrase | null {
  const reading = items.length === 1 ? items[0]?.reading : undefined;
  return reading === undefined || !isMovement(reading) || "amountMissing" in reading ? null : reading;
}

/** `350 120` and `90,120`, but not `12 000`: two sums as well as one number when two things were asked about. */
const TWO_SUMS = /(?<![\d.,])\d{2,3}(?:[ ,](?!000)\d{3})+(?![\d.,])/;

/** `кофе и булка`, or `кофе` with `булка` to be asked about next. */
function asksForSeveral({ next }: Asked, draft: DraftPhrase): boolean {
  return namesIn(draft).length > 1 || next.some(({ question }) => question.type === "amount");
}

/** `кофе и булка` are two things with a sum for each of them. */
function namesIn({ note }: { readonly note: string }): readonly string[] {
  return note.split(/,\s+|\s+и\s+/u);
}

/** `по 350`, `350 каждый` about `кофе и булка` as one line: `кофе и булка по 350`. Null for any other answer. */
function priceOfEach(answer: string, asked: { readonly note: string }, context: ReadingContext): string | null {
  // `каждый месяц` is a rhythm, and `10 шт 250` tells how many there were.
  const each =
    /(?<!\p{L}|(?<![\d.,])\d{1,2}\s*)(?:за\s+)?(?:кажд\p{L}+|штук[ау]|шт|об[ае](?=\s+по))(?!\p{L}|\s+(?!по\s)\p{L})\.?/giu;
  const sum = answer.replace(each, "").trim();
  if (!/^(?:по\s+)?\d/iu.test(sum) || (!/^по\s/iu.test(sum) && sum === answer.trim())) return null;
  const price = sum.replace(/^по\s+/iu, "");
  // `50 булка 1 штука` is something else.
  return bareAmount(readMessage(price, context)) === null ? null : `${namesIn(asked).join(" и ")} по ${price}`;
}

/** What a line of a message is about: `кофе` for `кофе 350`. */
function nameIn({ text: line }: MessageLine, context: ReadingContext): string {
  const [item] = readMessage(line, context);
  return item === undefined ? "" : nameOfLine(item.reading);
}

/** `кофе и булка вчера` after the two have got their own sums: each of them changes the entry it has. */
function apart(item: MessageItem, known: ReadonlySet<string>): readonly MessageItem[] {
  const { reading } = item;
  if (!isMovement(reading) || !("amountMissing" in reading)) return [item];
  const names = namesIn(reading);
  const isApart = names.length > 1 && names.some((name) => known.has(noteKey(name)));
  return isApart ? names.map((note) => ({ source: note, reading: { ...reading, note } })) : [item];
}

function nameOfLine(reading: Reading): string {
  return isMovement(reading) ? noteKey(reading.note) : "";
}

function settingLines(outcomes: readonly Outcome[]): ReadonlyMap<number, SettingLine> {
  return new Map(
    outcomes.flatMap(({ result, changes = [] }, line) =>
      isSetting(result) ? [[line, { result, changes }] as const] : [],
    ),
  );
}

/** True when the entry was written after `since` was the latest one. */
function isNewer(entry: Transaction | null, since: SetByMessage["since"]): boolean {
  if (entry === null || entry.id === since?.id) return false;
  return since === null || entry.createdAt >= since.createdAt;
}

/** The line of a confirmation that says what the entry is, without `Исправлено` above it. */
function entryIn(message: string): string {
  const lines = message.split("\n");
  return lines.find((line) => /\d/.test(line)) ?? lines[0] ?? "";
}

/** What the person wrote, also under a photo. */
function wordsIn({ msg }: Context): string {
  return msg?.text ?? msg?.caption ?? "";
}

function pressedId(ctx: Context): number | undefined {
  return ctx.callbackQuery?.message?.message_id;
}

function withUnread(view: View, argument: string | null): View {
  return argument === null ? view : { ...view, text: fit(`${text.argumentUnread(clip(argument))}\n\n${view.text}`) };
}

function closeOffer(
  db: Mon22rDb,
  { id: userId, timeZone }: User,
  transactionId: string | undefined,
  expectationId: string | undefined,
): string {
  if (transactionId === undefined || expectationId === undefined) return toast.alreadyClosed;
  const transaction = getTransaction(db, userId, transactionId);
  const expectation = getIncomeExpectation(db, userId, expectationId);
  if (transaction === null || !bringsExpected(transaction) || expectation === null) return toast.alreadyClosed;
  if (isMatchedToExpectation(db, userId, transaction.id)) return toast.alreadyClosed;
  const month = monthContaining(new Date(transaction.occurredAt), timeZone);
  const match = matchInflowToExpectation([expectation], { ...transaction, month });
  if (match === null) return toast.alreadyClosed;
  updateIncomeExpectation(db, userId, expectation.id, {
    status: match.status,
    receivedMinor: match.expectation.receivedMinor,
    matchedTransactionId: transaction.id,
  });
  return toast.closed;
}

function countOffer(
  db: Mon22rDb,
  { id: userId, timeZone }: User,
  transactionId: string | undefined,
  paymentId: string | undefined,
): string {
  const transaction = transactionId === undefined ? null : getTransaction(db, userId, transactionId);
  if (transaction === null || paymentId === undefined) return toast.alreadyClosed;
  const month = monthContaining(new Date(transaction.occurredAt), timeZone);
  return countTowardPayment(db, userId, transaction, month, paymentId) ? toast.counted : toast.alreadyClosed;
}
