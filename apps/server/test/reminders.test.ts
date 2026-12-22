import {
  createIncomePlan,
  createRegularPayment,
  createUser,
  deleteTransaction,
  leaveLedger,
  listIncomeExpectations,
  listRegularPaymentLines,
  markRegularPayment,
  materializePlanExpectation,
  type RegularPaymentInput,
  readPerson,
  recordRegularPayment,
  updateIncomeExpectation,
  updateIncomePlan,
  updatePerson,
  updateRegularPayment,
  updateStoredUser,
} from "@mon22r/db";
import { GrammyError } from "grammy";
import { describe, expect, it } from "vitest";

import { refreshOpenExpectations } from "../src/plans.js";
import { runReminders } from "../src/reminders.js";
import type { View } from "../src/view.js";
import { buttonData, buttonLabels, household, MEMBER_ID, OWNER_ID, readView, recordingLogger } from "./helpers.js";

const NOVEMBER = { year: 2026, month: 11 };

/** A ledger, a clock and a chat. `at` runs one tick at a local time in Belgrade, which is one hour ahead of UTC. */
function world() {
  const ledger = household();
  const sent: { readonly to: number; readonly view: View }[] = [];
  const logger = recordingLogger();
  const allowed = new Set([OWNER_ID]);
  let refuse: unknown = null;
  const tick = (now: Date) =>
    runReminders({
      db: ledger.db,
      allowed,
      now,
      log: logger.log,
      api: {
        sendMessage: async (chatId, text, other) => {
          expect(other?.parse_mode).toBe("HTML");
          if (refuse !== null) throw refuse;
          const keyboard = other?.reply_markup as View["keyboard"];
          sent.push({ to: Number(chatId), view: { text, keyboard } });
          return {} as never;
        },
      },
    });
  return {
    ...ledger,
    sent,
    allowed,
    lines: logger.lines,
    tick,
    at: (local: string) => tick(new Date(`${local}:00.000+01:00`)),
    refuseWith(error: unknown) {
      refuse = error;
    },
    texts: () => sent.map(({ to, view }) => `${to}: ${readView(view).split("\n")[0]}`),
    payment: (more: Partial<RegularPaymentInput> = {}) =>
      createRegularPayment(ledger.db, ledger.user.id, {
        name: "Аренда",
        amountMinor: 4_500_000,
        currency: "RSD",
        dayOfMonth: 12,
        startYear: 2026,
        startMonth: 11,
        createdBy: OWNER_ID,
        ...more,
      }),
    salary: (more: { readonly remind?: boolean; readonly dayOfMonth?: number; readonly createdBy?: number } = {}) =>
      createIncomePlan(ledger.db, ledger.user.id, {
        name: "Зарплата",
        amountMinor: 18_000_000,
        currency: "RSD",
        dayOfMonth: 12,
        recurrence: "monthly",
        startYear: 2026,
        startMonth: 11,
        remind: true,
        createdBy: OWNER_ID,
        ...more,
      }),
  };
}

function telegramError(code: number): GrammyError {
  const description = code === 403 ? "Forbidden: bot was blocked by the user" : "Internal Server Error";
  return new GrammyError("Call failed", { ok: false, error_code: code, description }, "sendMessage", {
    chat_id: OWNER_ID,
  });
}

describe("regular payments", () => {
  it("asks once, from ten in the morning of the day, across ticks and restarts", async () => {
    const { at, sent, payment, texts } = world();
    const { id } = payment();
    await at("2026-11-11T18:00");
    await at("2026-11-12T09:59");
    expect(sent).toEqual([]);
    await at("2026-11-12T10:00");
    // Nothing is kept in memory, so each of these is also a tick of a freshly started process.
    await at("2026-11-12T10:01");
    await at("2026-11-13T10:00");
    expect(texts()).toEqual(["1: <b>Аренда</b> · 45 000 RSD"]);
    const view = sent[0]?.view ?? { text: "" };
    expect(readView(view)).toContain("Платёж сегодня. Уже оплачено?");
    expect(buttonLabels(view)).toEqual([["Оплачено", "Пропустить"]]);
    const packed = Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url");
    expect(buttonData(view)).toEqual([`P.${packed}.~2026-11`, `S.${packed}.~2026-11`]);
    // Next month asks again.
    await at("2026-12-12T10:00");
    expect(sent).toHaveLength(2);
  });

  it("marks the payment before the message leaves, so a crash in between cannot repeat it", async () => {
    const { db, user, payment, sent, tick } = world();
    payment();
    let marked = false;
    await runReminders({
      db,
      allowed: new Set([OWNER_ID]),
      now: new Date("2026-11-12T10:00:00.000Z"),
      log: recordingLogger().log,
      api: {
        sendMessage: async () => {
          marked = listRegularPaymentLines(db, user.id, NOVEMBER)[0]?.asked ?? false;
          throw new Error("the process dies here");
        },
      },
    });
    expect(marked).toBe(true);
    await tick(new Date("2026-11-12T10:01:00.000Z"));
    expect(sent).toEqual([]);
    expect(listRegularPaymentLines(db, user.id, NOVEMBER)[0]?.status).toBe("due");
  });

  it("does not ask about what is recorded or skipped, nor again once a record is removed", async () => {
    const { db, user, accounts, at, sent, payment } = world();
    const rent = payment();
    const { transaction } = recordRegularPayment(db, user.id, {
      paymentId: rent.id,
      month: NOVEMBER,
      accountId: accounts.card.id,
      occurredAt: "2026-11-11T10:00:00.000Z",
    });
    markRegularPayment(db, user.id, payment({ name: "Связь" }).id, NOVEMBER, "skipped");
    await at("2026-11-12T12:00");
    deleteTransaction(db, user.id, transaction.id);
    await at("2026-11-12T12:01");
    expect(sent).toEqual([]);
  });

  it("notices a payment settled while the message before it was on its way", async () => {
    const { db, user, payment } = world();
    payment({ name: "Аренда" });
    const internet = payment({ name: "Интернет" });
    const seen: string[] = [];
    await runReminders({
      db,
      allowed: new Set([OWNER_ID]),
      now: new Date("2026-11-12T10:00:00.000Z"),
      log: recordingLogger().log,
      api: {
        sendMessage: async (_chat, text) => {
          seen.push(text);
          markRegularPayment(db, user.id, internet.id, NOVEMBER, "skipped");
          return {} as never;
        },
      },
    });
    expect(seen).toHaveLength(1);
  });

  it("catches up for three days after a pause, and leaves older ones alone", async () => {
    const { at, sent, payment } = world();
    payment({ name: "Старый", dayOfMonth: 8 });
    payment({ name: "Недавний", dayOfMonth: 9 });
    await at("2026-11-12T15:00");
    expect(sent.map(({ view }) => readView(view))).toEqual([
      "<b>Недавний</b> · 45 000 RSD\nПлатёж был 9 ноября. Оплачено?",
    ]);
  });

  it("moves the 31st to the last day of a short month", async () => {
    const { at, texts, payment } = world();
    payment({ dayOfMonth: 31 });
    await at("2026-11-29T12:00");
    expect(texts()).toEqual([]);
    await at("2026-11-30T12:00");
    expect(texts()).toHaveLength(1);
    await at("2027-02-28T12:00");
    expect(texts()).toHaveLength(2);
  });

  it("writes to the person who set it up, or to the owner once they have left", async () => {
    const { db, user, at, join, texts, payment } = world();
    join();
    payment({ name: "Интернет", createdBy: MEMBER_ID });
    payment({ name: "Старая запись", createdBy: null, dayOfMonth: 13 });
    payment({ name: "Садик", createdBy: MEMBER_ID, dayOfMonth: 14 });
    await at("2026-11-12T12:00");
    await at("2026-11-13T12:00");
    leaveLedger(db, MEMBER_ID);
    // They have a ledger of their own now, where this payment does not exist.
    createUser(db, { id: "user-b", telegramId: MEMBER_ID, homeCurrency: "EUR" });
    await at("2026-11-14T12:00");
    expect(texts().map((line) => line.split(" · ")[0])).toEqual([
      "2: <b>Интернет</b>",
      "1: <b>Старая запись</b>",
      "1: <b>Садик</b>",
    ]);
    expect(user.telegramId).toBe(OWNER_ID);
  });

  it("follows the time zone of each ledger", async () => {
    const { db, user, tick, sent, payment } = world();
    updateStoredUser(db, user.id, { timeZone: "Asia/Tokyo" });
    payment();
    await tick(new Date("2026-11-12T00:59:00.000Z"));
    expect(sent).toHaveLength(0);
    await tick(new Date("2026-11-12T01:00:00.000Z"));
    expect(sent).toHaveLength(1);
  });

  it("writes to nobody without access, and keeps the question for when they have it again", async () => {
    const { at, allowed, sent, payment } = world();
    payment();
    allowed.clear();
    await at("2026-11-12T12:00");
    expect(sent).toHaveLength(0);
    allowed.add(OWNER_ID);
    await at("2026-11-12T12:01");
    expect(sent).toHaveLength(1);
  });

  it("does not write to a member about a ledger whose owner has lost access", async () => {
    const { at, allowed, sent, join, payment } = world();
    join();
    payment({ createdBy: MEMBER_ID });
    allowed.clear();
    allowed.add(MEMBER_ID);
    await at("2026-11-12T12:00");
    expect(sent).toHaveLength(0);
    allowed.add(OWNER_ID);
    await at("2026-11-12T12:01");
    expect(sent.map(({ to }) => to)).toEqual([MEMBER_ID]);
  });
});

describe("expected income", () => {
  it("asks on the day, once, and only for plans that want it", async () => {
    const { db, user, at, sent, texts, salary } = world();
    salary();
    salary({ remind: false });
    await at("2026-11-11T12:00");
    await at("2026-11-12T09:00");
    expect(sent).toEqual([]);
    await at("2026-11-12T10:00");
    await at("2026-11-12T10:01");
    await at("2026-11-13T12:00");
    expect(texts()).toEqual(["1: <b>Зарплата</b> · 180 000 RSD"]);
    expect(buttonLabels(sent[0]?.view ?? { text: "" })).toEqual([["Пришло"]]);
    expect(buttonData(sent[0]?.view ?? { text: "" })[0]).toMatch(/^g\./);
    expect(listIncomeExpectations(db, user.id, NOVEMBER)[0]?.status).toBe("expected");
  });

  it("stays quiet about income that has come, and writes to whoever expects it", async () => {
    const { db, user, at, join, texts, salary } = world();
    join();
    const own = materializePlanExpectation(db, user.id, salary().id, NOVEMBER);
    updateIncomeExpectation(db, user.id, own.id, { status: "received", receivedMinor: 18_000_000 });
    salary({ createdBy: MEMBER_ID });
    await at("2026-11-12T12:00");
    expect(texts()).toEqual(["2: <b>Зарплата</b> · 180 000 RSD"]);
  });

  it("asks again when the day is moved to a later one", async () => {
    const { db, user, at, texts, payment, salary } = world();
    const rent = payment();
    const plan = salary();
    await at("2026-11-12T12:00");
    updateRegularPayment(db, user.id, rent.id, { dayOfMonth: 20 });
    refreshOpenExpectations(db, user.id, updateIncomePlan(db, user.id, plan.id, { dayOfMonth: 20 }));
    await at("2026-11-13T12:00");
    expect(texts()).toHaveLength(2);
    await at("2026-11-20T12:00");
    expect(texts().slice(2)).toEqual(texts().slice(0, 2));
  });

  it("moves the 31st to the last day of a short month", async () => {
    const { at, sent, salary } = world();
    salary({ dayOfMonth: 31 });
    await at("2026-11-30T12:00");
    expect(sent).toHaveLength(1);
  });
});

describe("evening reminder", () => {
  it("comes at the person's time when they wrote nothing that day", async () => {
    const { db, at, sent } = world();
    updatePerson(db, OWNER_ID, { reminderMinute: 1260 });
    await at("2026-11-12T20:59");
    expect(sent).toHaveLength(0);
    await at("2026-11-12T21:00");
    await at("2026-11-12T21:01");
    expect(sent).toHaveLength(1);
    expect(readView(sent[0]?.view ?? { text: "" })).toContain("<code>кофе 350</code>");
    expect(buttonData(sent[0]?.view ?? { text: "" })).toEqual(["N.~off"]);
    await at("2026-11-13T21:00");
    expect(sent).toHaveLength(2);
  });

  it("is skipped when the person already wrote today, even about yesterday, but not for what others wrote", async () => {
    const { db, at, join, add, texts } = world();
    join();
    for (const id of [OWNER_ID, MEMBER_ID]) updatePerson(db, id, { reminderMinute: 1260 });
    add("2026-11-11", "такси", 900, { createdAt: "2026-11-12T08:00:00.000Z", createdBy: OWNER_ID });
    // Written yesterday, although it is about today.
    add("2026-11-12", "кофе", 350, { createdAt: "2026-11-11T08:00:00.000Z", createdBy: MEMBER_ID });
    await at("2026-11-12T21:00");
    expect(texts()).toEqual(["2: Сегодня вы ещё ничего не записали."]);
  });

  it("is dropped when the bot was down for too long", async () => {
    const { db, at, sent } = world();
    updatePerson(db, OWNER_ID, { reminderMinute: 1260 });
    await at("2026-11-12T22:31");
    expect(sent).toHaveLength(0);
    await at("2026-11-13T22:30");
    expect(sent).toHaveLength(1);
  });

  it("comes once when the clock goes back an hour, and not twice after a move west", async () => {
    const { db, user, tick, sent } = world();
    // Belgrade left summer time on 25 October 2026 at 03:00: 02:30 happened twice.
    updatePerson(db, OWNER_ID, { reminderMinute: 150 });
    await tick(new Date("2026-10-25T00:30:00.000Z"));
    await tick(new Date("2026-10-25T01:30:00.000Z"));
    expect(sent).toHaveLength(1);
    updateStoredUser(db, user.id, { timeZone: "America/New_York" });
    updatePerson(db, OWNER_ID, { reminderMinute: 1260 });
    await tick(new Date("2026-10-25T01:31:00.000Z"));
    expect(sent).toHaveLength(1);
  });

  it("recovers from a mark left by a clock that was far ahead", async () => {
    const { db, at, sent } = world();
    updatePerson(db, OWNER_ID, { reminderMinute: 1260, reminderSentOn: "2031-01-01" });
    await at("2026-11-12T21:00");
    expect(sent).toHaveLength(1);
  });
});

describe("weekly digest", () => {
  it("brings last week on Monday morning, once, to those who asked for it", async () => {
    const { db, at, join, add, sent } = world();
    join();
    updatePerson(db, MEMBER_ID, { weeklyDigest: true });
    add("2026-11-04", "продукты", 1500);
    // Sunday, Monday before nine, then Monday.
    await at("2026-11-08T12:00");
    await at("2026-11-09T08:59");
    expect(sent).toHaveLength(0);
    await at("2026-11-09T09:00");
    await at("2026-11-09T09:01");
    await at("2026-11-10T09:00");
    expect(sent.map(({ to }) => to)).toEqual([MEMBER_ID]);
    const text = readView(sent[0]?.view ?? { text: "" });
    expect(text).toContain("<b>Прошлая неделя, 2–8 ноября</b>");
    expect(text).toContain("Расходы <b>1 500 RSD</b>");
    expect(readPerson(db, MEMBER_ID).digestSentOn).toBe("2026-11-09");
    await at("2026-11-16T18:00");
    expect(sent).toHaveLength(2);
  });
});

describe("delivery", () => {
  it("logs a blocked bot without saying whose chat it was, does not retry, and goes on with the others", async () => {
    const { db, at, join, lines, sent, refuseWith, payment } = world();
    join();
    payment();
    refuseWith(telegramError(403));
    await at("2026-11-12T12:00");
    expect(lines).toEqual([
      { level: "warn", message: "reminder not delivered: the bot is blocked", fields: undefined },
    ]);
    refuseWith(null);
    await at("2026-11-12T12:01");
    expect(sent).toHaveLength(0);
    updatePerson(db, MEMBER_ID, { reminderMinute: 1260 });
    await at("2026-11-12T21:00");
    expect(sent.map(({ to }) => to)).toEqual([MEMBER_ID]);
  });

  it("logs any other failure without the message", async () => {
    const { at, lines, refuseWith, payment } = world();
    payment();
    refuseWith(telegramError(500));
    await at("2026-11-12T12:00");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: "warn", message: "reminder not delivered" });
    expect(JSON.stringify(lines[0])).not.toContain("Аренда");
  });

  it("keeps serving other ledgers when one cannot be read", async () => {
    const { db, user, at, lines, texts, payment, allowed } = world();
    const other = createUser(db, { id: "user-0", telegramId: 7, homeCurrency: "RSD", timeZone: "Europe/Belgrade" });
    allowed.add(7);
    db.sqlite.prepare("UPDATE users SET time_zone = 'Nowhere/None' WHERE id = ?").run(other.id);
    payment();
    await at("2026-11-12T12:00");
    expect(lines.map((line) => line.message)).toEqual(["reminders failed"]);
    expect(texts()).toEqual(["1: <b>Аренда</b> · 45 000 RSD"]);
    expect(user.id).toBe("user-a");
  });
});
