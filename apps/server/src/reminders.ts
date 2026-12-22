import {
  claimExpectationReminder,
  getUser,
  hasAccess,
  latestTransaction,
  listIncomePlans,
  listLedgerPeople,
  listRegularPaymentLines,
  listUserIds,
  type Mon22rDb,
  markRegularPayment,
  materializePlanExpectation,
  openLedger,
  type PersonPatch,
  readPerson,
  readPlanAuthor,
  updatePerson,
} from "@mon22r/db";
import {
  type CalendarMonth,
  expectationFromPlan,
  type IncomeExpectation,
  type RegularPaymentLine,
  type User,
} from "@mon22r/domain";
import { type Api, GrammyError } from "grammy";

import { action } from "./callbacks.js";
import { dayLabel, screenButtons, screens } from "./copy.js";
import { addDays, dayOf, daysBetween, localClock, mondayOf } from "./days.js";
import { formatMoney } from "./format.js";
import { errorFields, type Logger } from "./log.js";
import type { View } from "./view.js";
import { weekView } from "./views/periods.js";
import { button, clip, monthKey, screen } from "./views/shared.js";

/** Minutes of the local day. */
const ASK_FROM = 10 * 60;
const DIGEST_FROM = 9 * 60;
/** After this long the evening reminder is dropped: it would wake somebody up. */
const EVENING_LASTS = 90;
/** A payment that has been due for longer is not asked about; it stays on the plans screen. */
const PAYMENT_ASK_DAYS = 3;

export type RemindersInput = {
  readonly db: Mon22rDb;
  readonly api: Pick<Api, "sendMessage">;
  /** People the server's settings list. Those they invited have access through them. */
  readonly allowed: ReadonlySet<number>;
  readonly now: Date;
  readonly log: Logger;
};

/** One ledger at this moment. */
type Moment = RemindersInput & {
  readonly user: User;
  readonly today: string;
  readonly month: CalendarMonth;
  readonly minute: number;
};

/**
 * Sends what is due now. It runs once a minute and keeps no state of its own: each reminder is marked in the
 * database first and sent after, so neither the next tick nor a restart in between can send it twice.
 * A message Telegram did not take is not repeated; what it was about stays on the plans screen.
 */
export async function runReminders(input: RemindersInput): Promise<void> {
  for (const id of listUserIds(input.db)) {
    try {
      const user = getUser(input.db, id);
      // A ledger whose owner has lost access is closed for the people in it too.
      if (user?.telegramId == null || !input.allowed.has(user.telegramId)) continue;
      const clock = localClock(input.now, user.timeZone);
      const moment: Moment = {
        ...input,
        user,
        today: dayOf(clock.year, clock.month, clock.day),
        month: { year: clock.year, month: clock.month },
        minute: clock.hour * 60 + clock.minute,
      };
      if (moment.minute >= ASK_FROM) {
        await askAboutPayments(moment);
        await askAboutIncome(moment);
      }
      await remindPeople(moment);
    } catch (error) {
      // One ledger that cannot be read must not silence the others.
      input.log.error("reminders failed", errorFields(error));
    }
  }
}

/**
 * What to store when somebody picks a time for the evening reminder. A time that has passed today starts
 * tomorrow, so that choosing it does not bring the reminder at once. One still ahead comes today, even when
 * an earlier one has come already.
 */
export function eveningReminder(minute: number | null, user: User, now: Date): PersonPatch {
  if (minute === null) return { reminderMinute: null };
  const clock = localClock(now, user.timeZone);
  const passed = clock.hour * 60 + clock.minute >= minute;
  return { reminderMinute: minute, reminderSentOn: passed ? dayOf(clock.year, clock.month, clock.day) : null };
}

async function askAboutPayments(moment: Moment): Promise<void> {
  const { db, user, month, now } = moment;
  const unasked = () => listRegularPaymentLines(db, user.id, month).filter((line) => isUnasked(moment, line));
  for (const { payment } of unasked()) {
    // Read again: while the message before was on its way, somebody may have recorded or skipped this one.
    const line = unasked().find((item) => item.payment.id === payment.id);
    const recipient = recipientFor(moment, payment.createdBy);
    if (line === undefined || recipient === null) continue;
    markRegularPayment(db, user.id, payment.id, month, "asked", now);
    await send(moment, recipient, paymentView(line, moment.today));
  }
}

function isUnasked(moment: Moment, line: RegularPaymentLine & { readonly asked: boolean }): boolean {
  const late = daysBetween(dayOf(line.year, line.month, line.dayOfMonth), moment.today);
  return line.status === "due" && !line.asked && late >= 0 && late <= PAYMENT_ASK_DAYS;
}

async function askAboutIncome(moment: Moment): Promise<void> {
  const { db, user, month, today } = moment;
  const plans = listIncomePlans(db, user.id).filter(
    (plan) => plan.remind && expectationFromPlan(plan, month, plan.id) !== null,
  );
  for (const plan of plans) {
    const expected = materializePlanExpectation(db, user.id, plan.id, month);
    if (dayOf(expected.year, expected.month, expected.dayOfMonth) !== today) continue;
    const recipient = recipientFor(moment, readPlanAuthor(db, user.id, plan.id));
    if (recipient === null || !claimExpectationReminder(db, user.id, expected.id, moment.now)) continue;
    await send(moment, recipient, incomeView(expected));
  }
}

/** The evening reminder and the Monday digest of each person who works with this ledger. */
async function remindPeople(moment: Moment): Promise<void> {
  const { db, user, today, minute, now } = moment;
  const monday = mondayOf(today);
  for (const { telegramId, role } of listLedgerPeople(db, user.id)) {
    if (!isReachable(moment, telegramId)) continue;
    const settings = readPerson(db, telegramId);
    if (settings.weeklyDigest && today === monday && minute >= DIGEST_FROM && !wasSent(settings.digestSentOn, today)) {
      updatePerson(db, telegramId, { digestSentOn: today }, now);
      await send(moment, telegramId, weekView(db, { telegramId, role, user }, addDays(monday, -7), now));
    }
    const { reminderMinute } = settings;
    if (
      reminderMinute !== null &&
      minute >= reminderMinute &&
      minute <= reminderMinute + EVENING_LASTS &&
      !wasSent(settings.reminderSentOn, today) &&
      !wroteToday(moment, telegramId)
    ) {
      updatePerson(db, telegramId, { reminderSentOn: today }, now);
      await send(moment, telegramId, eveningView());
    }
  }
}

function wroteToday(moment: Moment, telegramId: number): boolean {
  const latest = latestTransaction(moment.db, moment.user.id, telegramId);
  if (latest === null) return false;
  const clock = localClock(new Date(latest.createdAt), moment.user.timeZone);
  return dayOf(clock.year, clock.month, clock.day) === moment.today;
}

/**
 * True when today's message has gone out. A mark one day ahead counts too: the ledger moved to a time zone
 * further west. A mark further ahead comes from a clock that was wrong, and must not keep the bot silent.
 */
function wasSent(sentOn: string | null, today: string): boolean {
  if (sentOn === null) return false;
  const ahead = daysBetween(today, sentOn);
  return ahead === 0 || ahead === 1;
}

/** The person who set the thing up, or the owner once that person is gone. Null when nobody can be written to. */
function recipientFor(moment: Moment, authorId: number | null): number | null {
  const { telegramId: ownerId } = moment.user;
  if (authorId !== null && isReachable(moment, authorId)) return authorId;
  return ownerId !== null && isReachable(moment, ownerId) ? ownerId : null;
}

/** Only people with access who work with this very ledger: the buttons act on the one a person has open. */
function isReachable(moment: Moment, telegramId: number): boolean {
  return (
    hasAccess(moment.db, moment.allowed, telegramId) && openLedger(moment.db, telegramId)?.user.id === moment.user.id
  );
}

async function send(moment: Moment, telegramId: number, view: View): Promise<void> {
  try {
    await moment.api.sendMessage(telegramId, view.text, { parse_mode: "HTML", reply_markup: view.keyboard });
  } catch (error) {
    if (error instanceof GrammyError && error.error_code === 403) {
      moment.log.warn("reminder not delivered: the bot is blocked");
      return;
    }
    moment.log.warn("reminder not delivered", errorFields(error));
  }
}

function paymentView(line: RegularPaymentLine, today: string): View {
  const { payment } = line;
  const day = dayOf(line.year, line.month, line.dayOfMonth);
  const month = monthKey(line);
  return screen(
    [
      [
        screens.payment(
          clip(payment.name),
          formatMoney(payment.amountMinor, payment.currency),
          day === today ? null : dayLabel(day),
        ),
      ],
    ],
    [
      [
        button(screenButtons.paid, action.payRegular, [payment.id], month),
        button(screenButtons.skip, action.skipRegular, [payment.id], month),
      ],
    ],
  );
}

function incomeView(expected: IncomeExpectation): View {
  return screen(
    [[screens.income(clip(expected.name), formatMoney(expected.expectedMinor, expected.currency))]],
    [[button(screenButtons.arrived, action.incomeArrived, [expected.id])]],
  );
}

function eveningView(): View {
  return screen([[screens.evening]], [[button(screenButtons.noReminder, action.reminders, [], "off")]]);
}
