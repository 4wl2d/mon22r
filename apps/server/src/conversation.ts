import type { IncomeExpectation, Transaction } from "@mon22r/domain";

import type { AccountSide } from "./capture.js";
import type { DraftPhrase, MessageItem, ParsedPhrase, Period, TransferPhrase } from "./intents.js";
import type { SettingLine } from "./settings.js";
import type { View } from "./view.js";

/** A thing the bot asked back, with everything needed to finish the message once it is answered. */
export type Question =
  /** `кофе` → «Сколько?» */
  | { readonly type: "amount"; readonly draft: DraftPhrase }
  /** `снял наличные` → «Сколько?». The words are read again together with the answer. */
  | { readonly type: "words"; readonly item: MessageItem }
  /** A transfer between currencies → «Сколько пришло?», or how much left when only what came was said (`isPaid`). */
  | { readonly type: "arrival"; readonly phrase: TransferPhrase; readonly currency: string; readonly isPaid?: true }
  /** An entry moves to an account in another currency → «Сколько это в GBP?» */
  | {
      readonly type: "converted";
      readonly transactionId: string;
      readonly account: { readonly id: string; readonly currency: string };
    }
  /** No account fits, or several do. `create` is set when the missing one can be created. */
  | {
      readonly type: "account";
      readonly phrase: ParsedPhrase;
      readonly side: AccountSide;
      readonly create: { readonly name: string; readonly currency: string } | null;
    };

/** Where the unfinished piece came from: the person's message, its position in it, and the ledger it was meant for. */
export type Origin = {
  readonly messageId: number;
  readonly line: number;
  readonly userId: string;
  readonly replaces?: Replaced;
};

/** The entry a line had before the message was changed, and what the line says now. It stays until the answer. */
export type Replaced = { readonly transactionId: string; readonly source: string };

/** Another piece that lacks something. It is asked about once this one is settled. */
export type Waiting = {
  readonly question: Question;
  readonly view: View;
  /** The person's message that it comes from: the same one, or an earlier one that something else came in between. */
  readonly messageId: number;
  readonly line: number;
  readonly replaces?: Replaced;
};

/** A question that has been answered while the entry still lacks something else. */
export type Answered = { readonly asked: Asked; readonly answerId: number | null; readonly said: string };

export type Asked = {
  readonly question: Question;
  /** How it was asked, to ask it again. */
  readonly view: View;
  readonly chatId: number;
  /** The bot's message with the question. */
  readonly messageId: number;
  readonly origin: Origin;
  readonly next: readonly Waiting[];
  readonly at: number;
  /** What was asked about the same piece before. */
  readonly after: Answered | null;
};

/** The limits, plans and balances that one message of a person has set, with the way back. */
export type SetByMessage = {
  readonly chatId: number;
  /** The person's message. */
  readonly messageId: number;
  /** The bot's message about it, once it is sent. */
  readonly shownId: number | null;
  readonly userId: string;
  readonly lines: ReadonlyMap<number, SettingLine>;
  /** The person's latest entry when the message came: anything newer is what a plain `отмени` means. */
  readonly since: { readonly id: string; readonly createdAt: string } | null;
  readonly isTakenBack: boolean;
};

/** Long enough to look the price up, short enough that a later number is not taken for the answer. */
const ANSWER_MS = 10 * 60_000;
/** Buttons under a question name it directly, so they may be pressed much later. */
const BUTTON_MS = 24 * 60 * 60_000;
const KEEP = 200;
/** How many of the latest messages of a chat may be meant by `кофе не 350, а 450`. */
const RECENT = 10;

/** What one message has written or changed: ids of entries, and null for a limit, a plan or a balance. */
type Written = { readonly userId: string; readonly about: readonly (string | null)[]; readonly at: number };

/** What a person wrote, for reading the old text again as a whole once the message is changed. */
export type Said = {
  readonly text: string;
  /** The question that the message answered together with something more: `350, такси 800`. */
  readonly answers: Asked | null;
  /** The question that got no answer from it: `35 0`, `не помню`. */
  readonly missed?: Asked;
  /** By line, what completed it: `100` and `по 117` after `купил евро`. The words say nothing without them. */
  readonly given?: ReadonlyMap<number, readonly string[]> | undefined;
};

/** Entries as they were before they were removed or corrected, so that `верни` can bring them back. */
export type Reverted = {
  readonly userId: string;
  readonly type: "removed" | "corrected";
  /** Rows of the ledger: both legs of a transfer. */
  readonly before: readonly Transaction[];
  /** The expected incomes that counted them. */
  readonly closed: readonly IncomeExpectation[];
  /** The messages that showed it, for `верни` in reply to one of them. */
  readonly messageIds: readonly number[];
  readonly at: number;
};

/**
 * What the bot is waiting to hear, per chat. It lives in memory only: after a restart an unanswered question is
 * forgotten and the person writes the entry again. Nothing in the ledger depends on it.
 */
export class Conversations {
  private readonly asked = new Map<string, Asked>();
  private readonly latest = new Map<number, string>();
  /** The last entry that was only a number, so that the next words can become its note. */
  private readonly untitled = new Map<number, { readonly transactionId: string; readonly at: number }>();
  /** By chat, the latest last. */
  private readonly written = new Map<number, readonly Written[]>();
  /** By chat, the latest last. */
  private readonly reverted = new Map<number, readonly Reverted[]>();
  /** By chat, the last of these while nothing was written after it. */
  private readonly justReverted = new Map<number, Reverted>();
  /** By chat, what the last question was about: `сколько на кофе за октябрь`, then `а на такси?`. */
  private readonly periods = new Map<number, { readonly period: Period; readonly at: number }>();
  /** By the person's message. */
  private readonly said = new Map<string, Said>();
  /** By the person's message, the text it has now. */
  private readonly texts = new Map<string, string>();
  /** By the person's message, the latest change last. */
  private readonly settings = new Map<string, SetByMessage>();
  /** The person's message behind a message of the bot. */
  private readonly shownFor = new Map<string, string>();

  ask(
    chatId: number,
    messageId: number,
    { question, view }: Pick<Asked, "question" | "view">,
    origin: Origin,
    now: Date,
    next: readonly Waiting[] = [],
    after: Answered | null = null,
  ): void {
    const key = keyOf(chatId, messageId);
    this.asked.set(key, { question, view, chatId, messageId, origin, next, at: now.getTime(), after });
    this.latest.set(chatId, key);
    keepLast(this.asked);
  }

  /** The question a plain message may answer: the last one asked in this chat, if it is fresh. */
  waiting(chatId: number, now: Date): Asked | null {
    const key = this.latest.get(chatId);
    const asked = key === undefined ? undefined : this.asked.get(key);
    return asked !== undefined && now.getTime() - asked.at <= ANSWER_MS ? asked : null;
  }

  /** The question asked in this message, for a pressed button or a reply to it. */
  under(chatId: number, messageId: number, now: Date): Asked | null {
    const asked = this.asked.get(keyOf(chatId, messageId));
    return asked !== undefined && now.getTime() - asked.at <= BUTTON_MS ? asked : null;
  }

  /** The question about a message of the person, for an answer given in reply to that message. */
  about(chatId: number, messageId: number, now: Date): Asked | null {
    const asked = [...this.asked.values()].find(
      (item) => item.chatId === chatId && item.origin.messageId === messageId && now.getTime() - item.at <= BUTTON_MS,
    );
    return asked ?? null;
  }

  /** The question that this message of the person has answered, while the one after it is still open. */
  answeredBy(chatId: number, messageId: number): { readonly open: Asked; readonly earlier: Asked } | null {
    for (const open of this.asked.values()) {
      if (open.chatId !== chatId) continue;
      let then = open;
      for (let step = open.after; step !== null; step = step.asked.after) {
        if (step.answerId === messageId) return { open, earlier: withLater(step.asked, then, open) };
        then = step.asked;
      }
    }
    return null;
  }

  answered(asked: Asked): void {
    const key = keyOf(asked.chatId, asked.messageId);
    this.asked.delete(key);
    if (this.latest.get(asked.chatId) === key) this.latest.delete(asked.chatId);
  }

  /** The person changed that message, so what was asked about it is void. Returns the lines that were waiting. */
  dropFrom(chatId: number, messageId: number): ReadonlySet<number> {
    const lines = new Set<number>();
    for (const [key, asked] of this.asked) {
      if (asked.chatId !== chatId) continue;
      const waiting = asked.next.filter((item) => item.messageId === messageId);
      for (const { line } of waiting) lines.add(line);
      if (waiting.length > 0)
        this.asked.set(key, { ...asked, next: asked.next.filter((item) => !waiting.includes(item)) });
      if (asked.origin.messageId !== messageId) continue;
      lines.add(asked.origin.line);
      this.answered(asked);
    }
    return lines;
  }

  /**
   * The person moved on to something else: a later number or word is no longer an answer.
   * Returns the question that was open. The lines that were to be asked about after it will not be.
   */
  moveOn(chatId: number): Asked | null {
    const key = this.latest.get(chatId);
    const asked = key === undefined ? undefined : this.asked.get(key);
    this.latest.delete(chatId);
    this.untitled.delete(chatId);
    if (key === undefined || asked === undefined) return null;
    this.asked.set(key, { ...asked, next: [] });
    return asked;
  }

  /** Asks about these too, once the open question is settled. */
  askLater(open: Asked, more: readonly Waiting[]): void {
    this.asked.set(keyOf(open.chatId, open.messageId), { ...open, next: [...open.next, ...more] });
  }

  /** Whether the message says something new. Telegram reports an edit for a link preview as well. */
  hears(chatId: number, messageId: number, text: string): boolean {
    const key = keyOf(chatId, messageId);
    const isNew = this.texts.get(key) !== text;
    this.texts.set(key, text);
    keepLast(this.texts);
    return isNew;
  }

  rememberSaid(chatId: number, messageId: number, said: Said): void {
    this.said.set(keyOf(chatId, messageId), said);
    keepLast(this.said);
  }

  saidIn(chatId: number, messageId: number): Said | null {
    return this.said.get(keyOf(chatId, messageId)) ?? null;
  }

  /** What has completed a line of the message, one answer after another. */
  rememberGiven(chatId: number, messageId: number, line: number, given: readonly string[]): void {
    const said = this.saidIn(chatId, messageId);
    if (said === null) return;
    this.rememberSaid(chatId, messageId, { ...said, given: new Map([...(said.given ?? []), [line, given]]) });
  }

  /** The entry was changed since, so those answers do not say what it is any more. */
  forgetGiven(chatId: number, messageId: number): void {
    const said = this.saidIn(chatId, messageId);
    if (said?.given !== undefined) this.rememberSaid(chatId, messageId, { ...said, given: undefined });
  }

  /** The messages that have answered several questions about this one at once: `90 и 120`. */
  answersTo(chatId: number, messageId: number): readonly number[] {
    return [...this.said].flatMap(([key, { answers }]) =>
      answers?.chatId === chatId && answers.origin.messageId === messageId ? [Number(key.split(":")[1])] : [],
    );
  }

  /** `isNew` for a change made just now. Otherwise the record keeps its place among the others. */
  rememberSettings(record: SetByMessage, isNew: boolean): void {
    const key = keyOf(record.chatId, record.messageId);
    if (isNew) this.settings.delete(key);
    this.settings.set(key, record);
    if (record.shownId !== null) this.shownFor.set(keyOf(record.chatId, record.shownId), key);
    keepLast(this.settings);
    keepLast(this.shownFor);
  }

  /** What was set by this message, or by the message this one confirms. Only for the ledger the person is in now. */
  settingsOf(chatId: number, messageId: number, userId: string): SetByMessage | null {
    const key = keyOf(chatId, messageId);
    const record = this.settings.get(this.shownFor.get(key) ?? key);
    return record?.userId === userId ? record : null;
  }

  /** The latest message that has set something and was not taken back. */
  latestSettings(chatId: number, userId: string): SetByMessage | null {
    const open = [...this.settings.values()].filter(
      (record) => record.chatId === chatId && record.userId === userId && !record.isTakenBack,
    );
    return open.at(-1) ?? null;
  }

  /** Null for a question about no period in particular. */
  rememberPeriod(chatId: number, period: Period | null, now: Date): void {
    if (period === null) this.periods.delete(chatId);
    else this.periods.set(chatId, { period, at: now.getTime() });
  }

  lastPeriod(chatId: number, now: Date): Period | null {
    const last = this.periods.get(chatId);
    return last !== undefined && now.getTime() - last.at <= ANSWER_MS ? last.period : null;
  }

  rememberUntitled(chatId: number, transactionId: string, now: Date): void {
    this.untitled.set(chatId, { transactionId, at: now.getTime() });
  }

  /** What a correction without a reply, `нет, 450`, may be about. */
  rememberWritten(chatId: number, userId: string, about: Written["about"], now: Date): void {
    const known = this.written.get(chatId) ?? [];
    this.written.set(chatId, [...known, { userId, about, at: now.getTime() }].slice(-RECENT));
    this.justReverted.delete(chatId);
  }

  justWritten(chatId: number, userId: string, now: Date): readonly Written["about"][] {
    const known = this.written.get(chatId) ?? [];
    return known
      .filter((item) => item.userId === userId && now.getTime() - item.at <= ANSWER_MS)
      .map(({ about }) => about);
  }

  rememberReverted(chatId: number, reverted: Omit<Reverted, "at">, now: Date): void {
    if (reverted.before.length === 0) return;
    const item = { ...reverted, at: now.getTime() };
    this.reverted.set(chatId, [...(this.reverted.get(chatId) ?? []), item].slice(-RECENT));
    this.justReverted.set(chatId, item);
  }

  /** The removal or the correction that was the last thing done here, so that `отмена` may mean it. */
  lastReverted(chatId: number, userId: string, now: Date): Reverted | null {
    const item = this.justReverted.get(chatId);
    return item?.userId === userId && now.getTime() - item.at <= ANSWER_MS ? item : null;
  }

  /** What `верни` may bring back, the latest first. */
  revertedHere(chatId: number, userId: string, now: Date): readonly Reverted[] {
    const known = this.reverted.get(chatId) ?? [];
    return known.filter((item) => item.userId === userId && now.getTime() - item.at <= BUTTON_MS).reverse();
  }

  /** These rows of it are in the ledger again. Others of the same message may follow. */
  broughtBack(chatId: number, item: Reverted, ids: ReadonlySet<string>): void {
    const before = item.type === "removed" ? item.before.filter(({ id }) => !ids.has(id)) : [];
    const others = (this.reverted.get(chatId) ?? []).flatMap((other) =>
      other !== item ? [other] : before.length === 0 ? [] : [{ ...item, before }],
    );
    this.reverted.set(chatId, others);
    this.justReverted.delete(chatId);
  }

  /** Something else was taken back, so `верни` is not about the entries before it. */
  forgetReverted(chatId: number): void {
    this.reverted.delete(chatId);
    this.justReverted.delete(chatId);
  }

  /** The bare number entered just before, waiting for a note. */
  takeUntitled(chatId: number, now: Date): string | null {
    const entry = this.untitled.get(chatId);
    this.untitled.delete(chatId);
    return entry !== undefined && now.getTime() - entry.at <= ANSWER_MS ? entry.transactionId : null;
  }
}

/**
 * `кофе`, `вчера`, `наличными`, and then `вчера` is changed: the coffee as it was before that word, but still paid in
 * cash. `then` is the question as the word had left it.
 */
function withLater(earlier: Asked, then: Asked, open: Asked): Asked {
  const [was, set, now] = [earlier.question, then.question, open.question];
  if (then === open || was.type !== "amount" || set.type !== "amount" || now.type !== "amount") return earlier;
  const [before, after] = [new Map(Object.entries(was.draft)), new Map(Object.entries(set.draft))];
  const later = Object.entries(now.draft).filter(([part]) => before.get(part) === after.get(part));
  return { ...earlier, question: { ...was, draft: { ...was.draft, ...Object.fromEntries(later) } } };
}

function keepLast(items: Map<string, unknown>): void {
  for (const old of items.keys()) {
    if (items.size <= KEEP) break;
    items.delete(old);
  }
}

function keyOf(chatId: number, messageId: number): string {
  return `${chatId}:${messageId}`;
}
