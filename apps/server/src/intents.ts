import type { CalendarMonth } from "@mon22r/domain";

import type { Surroundings } from "./language/entries.js";

/**
 * What a chat message asks for, before anything is checked against or written to the ledger.
 * `phrases.ts` turns text into these; `capture.ts` applies them.
 */

export type KnownAccount = { readonly id: string; readonly name: string; readonly currency: string };
export type KnownCategory = { readonly id: string; readonly name: string };

/** What the reader may know about the person: it never needs more than this, and it never writes. */
export type ReadingContext = {
  readonly now: Date;
  readonly timeZone: string;
  /** Currency of an amount written without one. It decides the decimal places. */
  readonly bareCurrency?: string;
  /** Active accounts. With them a message can name an account in any grammatical form. */
  readonly accounts?: readonly KnownAccount[];
  /** The account an entry goes to when it names none. */
  readonly usualAccountId?: string;
  readonly categories?: readonly KnownCategory[];
};

export type MovementPhrase = {
  readonly type: "expense" | "income" | "refund";
  /** What it was for, without the amount, the date, the account and the verb. Empty for a bare amount. */
  readonly note: string;
  readonly amountMinor: number;
  readonly currency: string | null;
  readonly occurredAt: string;
  /** Text of a `#category` tag, with underscores read as spaces. A tag may name a new category. */
  readonly categoryName: string | null;
  /** Existing category the text names without a tag. */
  readonly categoryId?: string;
  /** Account the text names. */
  readonly accountId?: string;
  /** Name of an account that is not there: `обед 350 с альфы`, `обед 350 наличными`. The bot asks about it. */
  readonly accountName?: string;
  /** Set when the text names a day. */
  readonly dated?: true;
};

export type TransferPhrase = {
  readonly type: "transfer";
  readonly amountMinor: number;
  readonly currency: string | null;
  /** Account named after `с` / `из`. Null picks the usual account of the amount's currency, an empty name asks for one. */
  readonly sourceName: string | null;
  /**
   * Everything after `на` / `в`: an account name, optionally followed by the amount that arrived
   * when the two accounts hold different currencies. Empty when only that amount was written, and when nothing says
   * where the money went: `вывел 5000 с карты`.
   */
  readonly destinationText: string;
  readonly occurredAt: string;
  /** Set when the text was matched to known accounts; the names above then only serve messages. */
  readonly sourceId?: string;
  readonly destinationId?: string;
  /** What arrived, when the text says so. */
  readonly arrival?: { readonly amountMinor: number; readonly currency: string | null };
  /** The currency that arrived when nothing else is said about it: `обменял 100 евро на динары`. */
  readonly arrivesIn?: string;
  readonly dated?: true;
};

/** Income that is expected, once or every month. */
export type PlanPhrase = {
  readonly type: "plan";
  readonly name: string;
  readonly amountMinor: number;
  readonly currency: string | null;
  readonly dayOfMonth: number;
  /** First month it is expected in. */
  readonly month: CalendarMonth;
  /** Set for income that comes once. */
  readonly once?: true;
  readonly accountId?: string;
};

/** An expense that comes back every month. The bot reminds about it; nothing is recorded until it is confirmed. */
export type RegularPhrase = {
  readonly type: "regular";
  readonly name: string;
  readonly amountMinor: number;
  readonly currency: string | null;
  readonly dayOfMonth: number;
  /** First month it is due in. */
  readonly month: CalendarMonth;
  readonly categoryName: string | null;
  readonly categoryId?: string;
  readonly accountId?: string;
};

export type LimitPhrase = {
  readonly type: "limit";
  /** Category as written, in the nominative when it could be matched. */
  readonly categoryName: string;
  readonly categoryId?: string;
  /** Null removes the limit. */
  readonly amountMinor: number | null;
  readonly currency: string | null;
  /** The amount is how much to add to the limit there is, or to take from it: `увеличь лимит на кафе на 5000`. */
  readonly by?: "more" | "less";
};

/** What an account holds right now. */
export type BalancePhrase = {
  readonly type: "balance";
  readonly accountName: string;
  readonly accountId?: string;
  readonly amountMinor: number;
  readonly currency: string | null;
};

/** Phrases that carry everything needed to write something down. */
export type ParsedPhrase = MovementPhrase | TransferPhrase | PlanPhrase | RegularPhrase | LimitPhrase | BalancePhrase;

/** Local calendar days, both included, as `YYYY-MM-DD`. */
export type Period = {
  readonly unit: "day" | "week" | "month" | "year" | "range";
  readonly from: string;
  readonly to: string;
};

/** Which entries to show, for a question about the entries themselves: `траты больше 5000`, `за что списали 990`. */
export type EntryList = {
  readonly by: "latest" | "largest" | "smallest" | "category";
  readonly count?: number;
  /** Bounds of the amount in minor units of `currency`, in hundredths without one. Equal, they ask for that amount. */
  readonly from?: number;
  readonly to?: number;
  /** `больше 5000` leaves out 5000 itself, `от 5000` does not. */
  readonly strict?: true;
  /** Null for an exact amount with no currency written: it may be in any. */
  readonly currency?: string | null;
};

/** `сколько потратил на кофе в октябре` */
export type QuestionPhrase = {
  readonly type: "question";
  /** `moved` is money in either direction. */
  readonly about: "spent" | "received" | "returned" | "moved" | "balance" | "limit";
  /** What it is about, in the words of the note. Null asks about everything. */
  readonly subject: string | null;
  readonly categoryId?: string;
  readonly accountId?: string;
  /** Null when the text names none; the answer then covers the current month, and a list of the latest everything. */
  readonly period: Period | null;
  readonly list?: EntryList;
  /** `а на такси?` goes on about the period asked about before. */
  readonly follows?: true;
  /** `сколько я трачу в день` asks how much that makes a day. */
  readonly perDay?: true;
};

export type CommandName =
  | "today"
  | "week"
  | "month"
  | "last"
  | "find"
  | "accounts"
  | "limits"
  | "plans"
  | "quick"
  | "repeat"
  | "remind"
  | "invite"
  | "people"
  | "export"
  | "undo"
  | "restore"
  | "help"
  | "app";

/** A command said in words: `отмени`, `итоги за октябрь`, `покажи последние`. */
export type CommandPhrase = {
  readonly type: "command";
  readonly name: CommandName;
  readonly period?: Period;
  /** What was said after the command: what to look for, the time of a reminder, which entry to repeat. */
  readonly query?: string;
};

/** Commands in words that change the ledger each time they are said. */
export const CHANGING: ReadonlySet<CommandName> = new Set(["undo", "repeat", "restore"]);

/** An entry that lacks only its amount: `кофе`, `вчера такси`. The bot asks how much. */
export type DraftPhrase = Omit<MovementPhrase, "amountMinor" | "currency"> & { readonly amountMissing: true };

export type UnclearPhrase = {
  readonly type: "unclear";
  readonly reason:
    | "future_date"
    | "no_such_day"
    /** `куплю телефон 45000`: nothing has been paid. */
    | "not_yet"
    /** `зп каждый месяц 5 и 20`: a plan has one day. */
    | "two_days"
    /** `напомни завтра заплатить`: only months repeat. */
    | "one_reminder"
    /** `каждую неделю репетитор 2500`. */
    | "other_rhythm"
    /** `план на кафе 10000`: what is to be spent is a limit or a payment. */
    | "spending_plan"
    /** `лимит 5000`: there is no limit for everything at once. */
    | "no_category"
    /** `Петя должен 700`: nothing was paid, and the bot keeps no debts. */
    | "owed"
    /** `снял наличные`, `жду зарплату`, and `купил 100 евро` without what was paid for them. */
    | "no_amount"
    | "no_price"
    | "bad_amount"
    /** Several prices with names of their own in one entry: `шуруп 40 дрель 5000`. */
    | "several"
    | "bad_exchange"
    /** `вчера на карте было 45000`, `долг по кредитке 15000`: it says what there is, but not what an account holds now. */
    | "bad_balance"
    | "currency"
    /** `итого 950` under entries that make 850, and an amount equal to the sum of the entries under it. */
    | "total_differs"
    | "total"
    /** `итого 900` under entries in different currencies or without a price: it cannot be checked. */
    | "total_unknown"
    /** `скидка 50`, `сдача 300`. */
    | "not_paid"
    /** `Лена заплатила за меня 900`: no account of the person has changed. */
    | "paid_by_other"
    /** `алименты 15000`: they are received as often as paid. */
    | "either_way"
    /** `из них алкоголь 1200` after `лидл 3400`. */
    | "part"
    /** `создай категорию Дети`, `новый счёт вклад`: there is another way to do that. */
    | "new_category"
    | "new_account"
    | "not_understood";
};

export type SocialPhrase = {
  readonly type: "hello" | "thanks";
  /** What the usual answer does not fit: `до завтра`, `классный бот`, `всё верно`, `сегодня ничего не тратил`. */
  readonly mood?: "bye" | "praise" | "agreed" | "no_spending";
};

export type Reading = ParsedPhrase | QuestionPhrase | CommandPhrase | DraftPhrase | UnclearPhrase | SocialPhrase;

const PARSED: ReadonlySet<Reading["type"]> = new Set<ParsedPhrase["type"]>([
  "expense",
  "income",
  "refund",
  "transfer",
  "plan",
  "regular",
  "limit",
  "balance",
]);

export function isParsedPhrase(reading: Reading): reading is ParsedPhrase {
  return PARSED.has(reading.type) && !("amountMissing" in reading);
}

/** An expense, an income or a refund, even when it lacks its amount. */
export function isMovement(reading: Reading): reading is MovementPhrase | DraftPhrase {
  return reading.type === "expense" || reading.type === "income" || reading.type === "refund";
}

export function isPoliteness(reading: Reading): reading is SocialPhrase {
  return reading.type === "hello" || reading.type === "thanks";
}

/** A question next to an entry is answered after the entry is written. `отмени` could mean either side of it. */
export function isQuestionAside(reading: Reading): reading is QuestionPhrase | CommandPhrase {
  return reading.type === "question" || (reading.type === "command" && !CHANGING.has(reading.name));
}

/** One message, cut into the entries it holds. A message with a single line has one item. */
export type MessageItem = {
  /** The piece of the message this was read from, for quoting it back. */
  readonly source: string;
  readonly reading: Reading;
  /** Set for a piece that lacks its amount: what the lines around say when it is read again with the answer. */
  readonly around?: Surroundings;
};

/** What to change in an entry, read from a reply to its confirmation: `450`, `вчера`, `с наличных`, `еда`. */
export type Correction = {
  readonly remove?: true;
  readonly kind?: "expense" | "income" | "refund";
  readonly amountMinor?: number;
  /** How much the amount grows, or shrinks when it is negative: `ещё 50`, `на 100 дешевле`. */
  readonly addMinor?: number;
  /** The other side of the exchange was counted from this one, at a rate, and changes along with it. */
  readonly keepsRate?: true;
  readonly currency?: string;
  readonly note?: string;
  readonly occurredAt?: string;
  readonly accountId?: string;
  /** What several accounts are called: `альфа`. It has to be asked which of them is meant. */
  readonly accountName?: string;
  readonly categoryId?: string;
  readonly categoryName?: string;
  /**
   * Set when the reply cannot be applied: a day ahead, an amount that cannot be read, `sum_needed` for `+10%`. Of the
   * other fields it leaves the sum that came back with `returned`, and with `no_category` the words no single category
   * stands for.
   */
  readonly unclear?: UnclearPhrase["reason"] | "returned" | "no_category" | "sum_needed";
};
