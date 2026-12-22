import {
  createAccount,
  createCategory,
  createIncomePlan,
  createRegularPayment,
  listIncomeExpectations,
  listRegularPaymentLines,
  listTransactions,
  materializePlanExpectation,
} from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { action, callbackData } from "../src/callbacks.js";
import { text, toast } from "../src/copy.js";
import { type ledger as Ledger, ledger, now, open, openChat, type Sent, textOf } from "./chat.js";

const COFFEE = "expense 350 RSD кофе @Дебетовая";
const RENT = "expense 65000 RSD аренда @Дебетовая";
const NOVEMBER = { year: 2026, month: 11 };

type Opened = ReturnType<typeof open>;

/** `Уже оплачено?` about the rent, as the reminder asks it. */
function rentReminder({ db, user }: Opened): Sent {
  const { id } = createRegularPayment(
    db,
    user.id,
    {
      name: "аренда",
      amountMinor: 6_500_000,
      currency: "RSD",
      dayOfMonth: 12,
      accountId: null,
      categoryId: null,
      startYear: 2026,
      startMonth: 11,
    },
    now,
  );
  return asking("Оплачено", callbackData(action.payRegular, [id], "2026-11"));
}

/** `Уже пришло?` about the salary. */
function salaryReminder({ db, user }: Opened): Sent {
  const plan = createIncomePlan(db, user.id, {
    name: "зарплата",
    amountMinor: 18_000_000,
    currency: "RSD",
    dayOfMonth: 12,
    accountId: null,
    recurrence: "monthly",
    startYear: 2026,
    startMonth: 11,
    remind: true,
    active: true,
  });
  const { id } = materializePlanExpectation(db, user.id, plan.id, NOVEMBER);
  return asking("Пришло", callbackData(action.incomeArrived, [id]));
}

function asking(label: string, data: string | null): Sent {
  const payload = { reply_markup: { inline_keyboard: [[{ text: label, callback_data: data ?? "" }]] } };
  return { method: "sendMessage", payload, messageId: 4000 };
}

const isRentPaid = ({ db, user }: Opened) =>
  listRegularPaymentLines(db, user.id, NOVEMBER).some(({ status }) => status === "recorded");

describe("an answer to a reminder", () => {
  it.each([
    "не оплачено",
    "Не оплачено.",
    "нет, не оплачено",
    "не платил",
    "ещё не платил",
    "пока не оплатил",
    "не надо",
    "нет",
    "ещё нет",
    "завтра",
    "позже",
    "не успел сегодня",
    "ещё не перевёл",
  ])("writes nothing when it says no: %s", async (word) => {
    const opened = open();
    const [answer] = await opened.chat.reply(rentReminder(opened), word);
    expect(textOf(answer)).toBe(text.notPaidYet);
    expect(ledger(opened.db)).toEqual([]);
    expect(isRentPaid(opened)).toBe(false);
  });

  it.each([
    "да",
    "оплатил",
    "Оплатила",
    "оплатил!",
    "заплатил",
    "сегодня оплатил",
    "уже оплачено",
    "готово",
    "перевёл",
  ])("records the payment when it says yes: %s", async (word) => {
    const opened = open();
    await opened.chat.reply(rentReminder(opened), word);
    expect(ledger(opened.db)).toEqual([RENT]);
    expect(isRentPaid(opened)).toBe(true);
  });

  it.each(["пришло", "Пришла", "сегодня пришло", "получил", "поступило"])(
    "records the income when it says yes: %s",
    async (word) => {
      const opened = open();
      await opened.chat.reply(salaryReminder(opened), word);
      expect(ledger(opened.db)).toEqual(["income 180000 RSD зарплата @Дебетовая"]);
    },
  );

  it("takes the sum from the words, and nothing from words without one", async () => {
    const opened = open();
    const reminder = rentReminder(opened);
    expect((await opened.chat.reply(reminder, "спасибо")).map(textOf)).toEqual([text.thanks]);
    expect(ledger(opened.db)).toEqual([]);
    await opened.chat.reply(reminder, "не 65000, а 67000");
    expect(ledger(opened.db)).toEqual(["expense 67000 RSD аренда @Дебетовая"]);
  });

  it("can be taken back and given again, in another reply or by changing it", async () => {
    const opened = open();
    const { db, chat } = opened;
    const reminder = rentReminder(opened);
    await chat.reply(reminder, "да");
    await chat.reply(reminder, "нет, ещё не оплатил");
    expect(ledger(db)).toEqual([]);
    expect(isRentPaid(opened)).toBe(false);

    const id = chat.nextId;
    await chat.reply(reminder, "да");
    for (const word of ["ещё нет", "да", "нет", "да", "не оплачено", "оплатил"]) {
      await chat.edit(id, word);
      expect(ledger(db), word).toEqual(/^(?:да|оплатил)$/.test(word) ? [RENT] : []);
    }
    expect((await chat.reply(reminder, "да")).map(textOf)).toEqual([toast.alreadyRecorded]);
    await chat.reply(reminder, "67000");
    expect(ledger(db)).toEqual(["expense 67000 RSD аренда @Дебетовая"]);
    // Complete by itself, so it is no answer.
    await chat.reply(reminder, "кофе 350");
    expect(ledger(db)).toEqual(["expense 67000 RSD аренда @Дебетовая", COFFEE]);
    await chat.reply(reminder, "удали");
    expect(ledger(db)).toEqual([COFFEE]);
  });

  it("takes an income back as well", async () => {
    const opened = open();
    const { db, user, chat } = opened;
    const reminder = salaryReminder(opened);
    await chat.reply(reminder, "да");
    await chat.reply(reminder, "нет");
    expect(ledger(db)).toEqual([]);
    expect(listIncomeExpectations(db, user.id, NOVEMBER)).toMatchObject([{ status: "expected", receivedMinor: 0 }]);
  });

  it("does not make the bot forget what it has asked", async () => {
    const opened = open();
    const { db, chat } = opened;
    const reminder = rentReminder(opened);
    const [coffee] = await chat.say("кофе 350");
    await chat.say("хлеб\nмолоко");
    await chat.reply(reminder, "да");
    await chat.say("90");
    await chat.reply(coffee, "360");
    await chat.say("120");
    expect([...ledger(db)].sort()).toEqual([
      "expense 120 RSD молоко @Дебетовая",
      "expense 360 RSD кофе @Дебетовая",
      RENT,
      "expense 90 RSD хлеб @Дебетовая",
    ]);
  });
});

describe("a correction that begins with `не`", () => {
  it.each<[string, ReturnType<typeof Ledger>[number]]>([
    ["не с карты, а с наличных", "expense 350 RSD кофе @Наличные"],
    ["не кофе, а чай", "expense 350 RSD чай @Дебетовая"],
    ["не расход, а доход", "income 350 RSD кофе @Дебетовая"],
    ["не 350, а 450", "expense 450 RSD кофе @Дебетовая"],
    ["нет, не кофе, а чай", "expense 350 RSD чай @Дебетовая"],
    ["не, 450", "expense 450 RSD кофе @Дебетовая"],
    ["нет, 450", "expense 450 RSD кофе @Дебетовая"],
  ])("%s", async (words, entry) => {
    const { db, chat } = open();
    const [saved] = await chat.say("кофе 350");
    await chat.reply(saved, words);
    expect(ledger(db)).toEqual([entry]);
  });
});

describe("a list with missing amounts", () => {
  const own = (chat: Opened["chat"]): Sent => ({ method: "sendMessage", payload: {}, messageId: chat.nextId });

  it("is finished by answers in reply to the list itself", async () => {
    const { db, chat } = open();
    const list = own(chat);
    await chat.say("кофе 350\nхлеб\nмолоко");
    await chat.reply(list, "90");
    await chat.reply(list, "120");
    expect(ledger(db)).toEqual([COFFEE, "expense 90 RSD хлеб @Дебетовая", "expense 120 RSD молоко @Дебетовая"]);
    // Nothing is asked any more, so the words are about the entries.
    expect((await chat.reply(list, "500")).map(textOf)).toEqual([text.notAnEntry]);
  });

  it("keeps the question when the list has an entry to remove", async () => {
    const { db, chat } = open();
    const list = own(chat);
    await chat.say("кофе 350\nхлеб");
    await chat.reply(list, "удали");
    expect(ledger(db)).toEqual([]);
    await chat.say("90");
    expect(ledger(db)).toEqual(["expense 90 RSD хлеб @Дебетовая"]);
  });

  it("takes an answer that names the thing again", async () => {
    const { db, chat } = open();
    await chat.say("кофе 350\nхлеб\nмолоко");
    const next = await chat.say("хлеб 90");
    expect(textOf(next.at(-1))).toBe(text.askAmount("молоко"));
    await chat.say("120");
    expect(ledger(db)).toEqual([COFFEE, "expense 90 RSD хлеб @Дебетовая", "expense 120 RSD молоко @Дебетовая"]);
  });

  it("names what is left when the person goes on to something else", async () => {
    const { db, chat } = open();
    const [question] = await chat.say("хлеб\nмолоко\nсыр");
    const calls = await chat.say("такси 900");
    expect(textOf(calls.at(-1))).toBe(text.leftUnwritten(["хлеб", "молоко", "сыр"]));
    // Said once.
    expect((await chat.say("чай 90")).map(textOf)).toHaveLength(1);
    await chat.reply(question, "80");
    expect(ledger(db)).toHaveLength(3);
  });

  it("is not named again when the next message says it all", async () => {
    const { db, chat } = open();
    const [question] = await chat.say("хлеб\nмолоко");
    const calls = await chat.say("хлеб 90\nмолоко 120");
    expect(calls).toHaveLength(1);
    expect(ledger(db)).toHaveLength(2);
    await chat.reply(question, "500");
    expect(ledger(db).filter((line) => line.includes("хлеб"))).toHaveLength(1);
  });

  const BREAD = "expense 90 RSD хлеб @Дебетовая";
  const KEFIR = "expense 120 RSD кефир @Дебетовая";
  const CHEESE = "expense 300 RSD сыр @Дебетовая";
  it.each<[answers: readonly string[], entries: readonly string[]]>([
    [["90\n120\n300"], [BREAD, KEFIR, CHEESE]],
    [["90, кефир 120, сыр 300"], [BREAD, KEFIR, CHEESE]],
    [["90\nкефир 120\nсыр 300"], [BREAD, KEFIR, CHEESE]],
    [
      ["90, сыр 300", "120"],
      [BREAD, CHEESE, KEFIR],
    ],
    [
      ["кефир 120", "90", "300"],
      [KEFIR, BREAD, CHEESE],
    ],
    [
      ["сыр 300", "90 и 120"],
      [CHEESE, BREAD, KEFIR],
    ],
    [
      ["хлеб 90, сыр 300", "120"],
      [BREAD, CHEESE, KEFIR],
    ],
  ])("asks only about what has no sum yet: %j", async (answers, entries) => {
    const { db, chat } = open();
    await chat.say("хлеб\nкефир\nсыр");
    for (const answer of answers) await chat.say(answer);
    expect(ledger(db)).toEqual(entries);
    // Nothing is waiting any more.
    await chat.say("500");
    expect(ledger(db).at(-1)).toBe("expense 500 RSD @Дебетовая");
  });

  it("does not guess which of them a second sum is for", async () => {
    const { db, chat } = open();
    await chat.say("хлеб\nкефир");
    expect((await chat.say("хлеб 90, 120")).map(textOf)).toEqual([text.answerAlone]);
    expect(ledger(db)).toEqual([]);
  });

  it("asks about a new thing in the answer first", async () => {
    const { db, chat } = open();
    await chat.say("хлеб\nкефир");
    for (const answer of ["90, такси", "800", "120"]) await chat.say(answer);
    expect(ledger(db)).toEqual([BREAD, "expense 800 RSD такси @Дебетовая", KEFIR]);
  });

  it("keeps the day that stands above it", async () => {
    const { db, user, chat } = open();
    await chat.say("вчера:\nхлеб\nкефир");
    await chat.say("90, кефир 120");
    const days = listTransactions(db, user.id).map((row) => row.occurredAt.slice(0, 10));
    expect(days).toEqual(["2026-11-11", "2026-11-11"]);
  });

  it.each([
    ["2.50", "expense 2.5 GBP хлеб @Фунты"],
    ["отмена", BREAD],
  ])("comes back to its question once a change in between is settled with %j", async (answer, bread) => {
    const { db, chat } = open();
    await chat.say("хлеб\nкефир");
    const [saved] = await chat.say("90");
    await chat.reply(saved, "с фунтов");
    expect(textOf((await chat.say(answer)).at(-1))).toBe(text.askAmount("кефир"));
    await chat.say("120");
    expect(ledger(db)).toEqual([bread, KEFIR]);
  });

  it("fits into a message however long it is", async () => {
    const { chat } = open();
    const [asked] = await chat.say("ы".repeat(4090));
    expect(textOf(asked).length).toBeLessThan(4096);
    await chat.say("баня\n".repeat(800));
    const told = textOf((await chat.say("такси 500")).at(-1));
    expect(told).toContain("«баня» и ещё ");
    expect(told.length).toBeLessThan(4096);
  });

  it("does not take a changed `отмени` for a new one", async () => {
    const { db, chat } = open();
    await chat.say("кофе 350");
    await chat.say("хлеб");
    const id = chat.nextId;
    await chat.say("отмени");
    expect(await chat.edit(id, "отмени!")).toEqual([]);
    expect(ledger(db)).toEqual([COFFEE]);
  });
});

describe("an answer with more in it", () => {
  const TAXI = "expense 800 RSD такси @Дебетовая";

  it("belongs to the message that was asked about", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say("кофе");
    await chat.say("350, такси 800");
    expect(await chat.edit(id, "чай")).toHaveLength(1);
    expect(ledger(db)).toEqual(["expense 350 RSD чай @Дебетовая", TAXI]);
  });

  it("gives every line its own entry", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say("хлеб\nмолоко\nсыр");
    await chat.say("90 и 120");
    await chat.edit(id, "хлеб\nкефир\nсыр");
    expect(ledger(db)).toEqual(["expense 90 RSD хлеб @Дебетовая", "expense 120 RSD кефир @Дебетовая"]);
  });

  it.each([
    ["350, такси 900", ["expense 350 RSD кофе @Дебетовая", "expense 900 RSD такси @Дебетовая"]],
    ["400, такси 800", ["expense 400 RSD кофе @Дебетовая", TAXI]],
    ["кофе 400, такси 800", ["expense 400 RSD кофе @Дебетовая", TAXI]],
    ["400", ["expense 400 RSD кофе @Дебетовая"]],
  ])("changes its entries when it is edited to %j", async (after, entries) => {
    const { db, chat } = open();
    await chat.say("кофе");
    const id = chat.nextId;
    await chat.say("350, такси 800");
    await chat.edit(id, after);
    expect(ledger(db)).toEqual(entries);
  });
});

describe("an answer that led to another question", () => {
  it("still changes the entry when it is edited", async () => {
    const { db, chat } = open();
    await chat.say("кофе");
    const id = chat.nextId;
    await chat.say("10 евро");
    await chat.say("да");
    expect(ledger(db)).toEqual(["expense 10 EUR кофе @Счёт EUR"]);
    await chat.edit(id, "12 евро");
    expect(ledger(db)).toEqual(["expense 12 EUR кофе @Счёт EUR"]);
  });

  it("can be edited before the second one is answered", async () => {
    const { db, chat } = open();
    await chat.say("кофе");
    const id = chat.nextId;
    await chat.say("10 евро");
    await chat.edit(id, "12 евро");
    await chat.say("да");
    expect(ledger(db)).toEqual(["expense 12 EUR кофе @Счёт EUR"]);
  });

  it.each(["5 и 3", "5 5"])("leaves that question open when the change to %j is not understood", async (after) => {
    const { db, chat } = open();
    await chat.say("кофе");
    const id = chat.nextId;
    await chat.say("5 евро");
    await chat.edit(id, after);
    await chat.say("да");
    expect(ledger(db)).toEqual(["expense 5 EUR кофе @Счёт EUR"]);
  });

  it("can change the day it has named", async () => {
    const { db, user, chat } = open();
    await chat.say("хлеб");
    const id = chat.nextId;
    await chat.say("вчера");
    await chat.edit(id, "позавчера");
    await chat.say("90");
    expect(listTransactions(db, user.id).map((row) => row.occurredAt.slice(0, 10))).toEqual(["2026-11-10"]);
  });

  it("keeps what was said after it", async () => {
    const { db, user, chat } = open();
    await chat.say("кофе");
    const id = chat.nextId;
    await chat.say("вчера");
    await chat.say("наличными");
    await chat.edit(id, "позавчера");
    await chat.say("350");
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Наличные"]);
    expect(listTransactions(db, user.id).map((row) => row.occurredAt.slice(0, 10))).toEqual(["2026-11-10"]);
  });

  it("changes its own side of a transfer", async () => {
    const { db, user, chat } = open();
    createAccount(db, user.id, { name: "Карта Альфа", currency: "RSD" });
    createAccount(db, user.id, { name: "Карта Бета", currency: "RSD" });
    await chat.say("с фунтов на карту 40");
    const id = chat.nextId;
    await chat.say("альфа");
    await chat.say("5400");
    expect(ledger(db)).toContain("transfer 5400 RSD Фунты → Карта Альфа @Карта Альфа");
    await chat.edit(id, "бета");
    expect(ledger(db).filter((line) => line.includes("@Карта Бета"))).toHaveLength(1);
    expect(ledger(db)).toHaveLength(2);
  });
});

/** Says the messages one after another and then changes one of them. The first one is 1. */
async function changed(messages: readonly string[], number: number, after: string, { restart = false } = {}) {
  const { db, user, chat } = open();
  createAccount(db, user.id, { name: "Евро", currency: "EUR" });
  createCategory(db, user.id, { name: "Такси" });
  const first = chat.nextId;
  for (const message of messages) await chat.say(message);
  const again = restart ? openChat(db, { from: chat.nextId }) : chat;
  const calls = await again.edit(first + number - 1, after);
  return { db, user, chat: again, first, calls, said: textOf(calls[0]) };
}

/** `11700 RSD → 100 EUR` */
function exchange({ db, user }: Pick<Opened, "db" | "user">): string {
  const legs = [...listTransactions(db, user.id)].sort((left, right) => (left.direction < right.direction ? 1 : -1));
  return legs.map(({ amountMinor, currency }) => `${amountMinor / 100} ${currency}`).join(" → ");
}

describe("an answer about an exchange, once it is changed", () => {
  it.each([
    // The first answer was about the euros and the second one about the dinars.
    [["купил евро", "100", "11700"], 2, "200", "11700 RSD → 200 EUR"],
    [["купил евро", "100", "11700"], 3, "11800", "11800 RSD → 100 EUR"],
    // A rate says what the other sum is, whichever of the two is changed.
    [["купил евро", "100", "по 117"], 2, "200", "23400 RSD → 200 EUR"],
    [["купил 100 евро", "по 117"], 2, "по 118", "11800 RSD → 100 EUR"],
    [["купил 100 евро", "по курсу 117"], 2, "курс 118,5", "11850 RSD → 100 EUR"],
    [["купил 100 евро", "11800"], 2, "по 117", "11700 RSD → 100 EUR"],
    [["купил 100 евро", "по 117"], 2, "11900", "11900 RSD → 100 EUR"],
    // The question itself lacks the same thing as before, and its answers still count.
    [["купил 100 евро", "11700"], 1, "купил 200 евро", "11700 RSD → 200 EUR"],
    [["купил 100 евро", "по 117"], 1, "купил 200 евро", "23400 RSD → 200 EUR"],
    [["купил 100 евро", "11700"], 1, "купил 200 евро за 23400", "23400 RSD → 200 EUR"],
    // That is no sum of this exchange.
    [["купил 100 евро", "11700"], 2, "такси 800", "11700 RSD → 100 EUR"],
  ])("%j, message %d changed to `%s`", async (messages, number, after, expected) => {
    expect(exchange(await changed(messages, number, after))).toBe(expected);
  });

  it("keeps to its side and to the rate after a restart", async () => {
    const restart = true;
    expect(exchange(await changed(["купил евро", "100", "11700"], 2, "200", { restart }))).toBe("11700 RSD → 200 EUR");
    expect(exchange(await changed(["купил евро", "100", "по 117"], 2, "200", { restart }))).toBe("23400 RSD → 200 EUR");
    expect(exchange(await changed(["купил 100 евро", "по 117"], 2, "по 118", { restart }))).toBe("11800 RSD → 100 EUR");
  });

  it("takes a rate in a reply to the confirmation as well", async () => {
    const { db, user, chat } = open();
    createAccount(db, user.id, { name: "Евро", currency: "EUR" });
    const [saved] = await chat.say("купил 100 евро за 11700");
    await chat.reply(saved, "по 118");
    expect(exchange({ db, user })).toBe("11800 RSD → 100 EUR");
  });

  it("follows the question about another account, and forgets an answer that was corrected", async () => {
    const moved = await changed(["перевод на наличные", "5000"], 1, "перевод на евро");
    expect(ledger(moved.db).some((line) => line.includes("Дебетовая → Евро"))).toBe(false);
    expect(moved.calls).not.toEqual([]);

    const { db, user, chat } = open();
    createAccount(db, user.id, { name: "Евро", currency: "EUR" });
    const id = chat.nextId;
    await chat.say("купил 100 евро");
    const [saved] = await chat.say("11700");
    await chat.reply(saved, "11900");
    await chat.edit(id, "купил 200 евро");
    expect(exchange({ db, user })).not.toContain("11700");
  });
});

describe("an answer about a purchase, once it is changed", () => {
  const coffee = (note: string, amount: number) => [`expense ${amount} RSD ${note} @Дебетовая`];

  it.each([
    // A price of each is counted for all of them, like the first time.
    [["кофе и булка", "по 350"], "по 400", coffee("кофе и булка", 800)],
    [["кофе и булка", "350 каждый"], "400 каждый", coffee("кофе и булка", 800)],
    [["кофе и булка", "по 350"], "750", coffee("кофе и булка", 750)],
    [["кофе", "по 350"], "по 400", coffee("кофе", 400)],
    // What is said about the sum is no name.
    [["кофе", "общая сумма 1150"], "общая сумма 1200", coffee("кофе", 1200)],
    [["кофе", "1150"], "полная стоимость 1200", coffee("кофе", 1200)],
    [["кофе", "1150"], "сумма чека 1200", coffee("кофе", 1200)],
    [["кофе", "1150"], "итого 1200", coffee("кофе", 1200)],
    [["кофе", "1150"], "с чаевыми 1200", coffee("кофе", 1200)],
    // While this is another purchase, also when a category is called the same.
    [["кофе", "350"], "такси 800", coffee("такси", 800)],
    [["кофе", "350"], "чай 400", coffee("чай", 400)],
  ])("%j, changed to `%s`", async (messages, after, expected) => {
    expect(ledger((await changed(messages, 2, after)).db)).toEqual(expected);
  });

  it("takes the category from a reply and leaves the name", async () => {
    const { db, user, chat } = open();
    createCategory(db, user.id, { name: "Такси" });
    const [saved] = await chat.say("кофе 350");
    await chat.reply(saved, "такси 800");
    expect(ledger(db)).toEqual(coffee("кофе", 800));
  });
});

describe("a message that was no answer", () => {
  it("becomes one when it is changed while the question is open", async () => {
    for (const refused of ["35 0", "не помню"]) {
      const { db, chat } = await changed(["кофе", refused], 2, "350");
      expect(ledger(db), refused).toEqual([COFFEE]);
      await chat.say("400");
      expect(ledger(db), refused).toEqual([COFFEE, "expense 400 RSD @Дебетовая"]);
    }
  });

  it("writes nothing by itself once the question has its answer", async () => {
    const { db, said } = await changed(["кофе", "35 0", "350"], 2, "360");
    expect(said).toBe(text.noEntry);
    expect(ledger(db)).toEqual([COFFEE]);
  });

  it.each([
    ["чаевых", "5000, 5000, 5000"],
    ["лимит", "11.25"],
    ["кофе", "35 0"],
  ])("%s, then `%s`: changes nothing when its text is the same", async (question, refused) => {
    const { db, calls } = await changed([question, refused], 2, refused);
    expect(calls).toEqual([]);
    expect(ledger(db)).toEqual([]);
  });
});

describe("a list and the answer that has completed it", () => {
  it.each([
    ["кофе и булка 500", ["expense 500 RSD кофе и булка @Дебетовая"]],
    ["кофе и булка вчера", [COFFEE, "expense 120 RSD булка @Дебетовая"]],
    ["кофе и пирожок", [COFFEE, "expense 120 RSD пирожок @Дебетовая"]],
    ["кофе 350\nбулка 130", [COFFEE, "expense 130 RSD булка @Дебетовая"]],
    ["кофе 400", ["expense 400 RSD кофе @Дебетовая"]],
  ])("two sums for `кофе и булка`, changed to %j", async (after, expected) => {
    for (const restart of [false, true]) {
      const { db } = await changed(["кофе и булка", "350 и 120"], 1, after, { restart });
      expect(ledger(db)).toEqual(expected);
    }
  });

  it("share their entries, whichever of them has written one anew", async () => {
    const { db, chat, first } = await changed(["хлеб\nкефир", "90 и 120", "удали хлеб"], 2, "95 и 125");
    await chat.edit(first, "хлеб 95\nкефир 126");
    const sums = () => ledger(db).map((line) => line.replace(/^expense | @.+$/g, ""));
    expect(sums().sort()).toEqual(["126 RSD кефир", "95 RSD хлеб"]);
    await chat.say("удали кефир");
    await chat.edit(first, "хлеб 96\nкефир 127");
    await chat.edit(first + 1, "97 и 128");
    expect(sums().sort()).toEqual(["128 RSD кефир", "97 RSD хлеб"]);
  });

  it("keep two lines of one name apart", async () => {
    const { db, chat, first } = await changed(["кофе\nкофе", "350 и 400"], 2, "360 и 410");
    await chat.edit(first, "кофе 370\nкофе 420");
    expect(ledger(db)).toEqual(["expense 370 RSD кофе @Дебетовая", "expense 420 RSD кофе @Дебетовая"]);
  });
});

describe("a question about a changed message", () => {
  it("replaces the entry once it is answered", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    const [saved] = await chat.say("с фунтов на наличные 100");
    await chat.say("13500");
    const calls = await chat.edit(id, "с фунтов на наличные 120");
    expect(textOf(calls.at(-1))).toContain(text.staysUntilAnswered);
    expect(ledger(db)).toContain("transfer 100 GBP Фунты → Наличные @Фунты");
    const answers = await chat.say("16000");
    expect([...ledger(db)].sort()).toEqual([
      "transfer 120 GBP Фунты → Наличные @Фунты",
      "transfer 16000 RSD Фунты → Наличные @Наличные",
    ]);
    expect(answers.length).toBeGreaterThan(0);
    expect(saved).toBeDefined();
    // The message now stands for the new entry.
    expect(await chat.edit(id, "с фунтов на наличные 120")).toEqual([]);
  });

  it("changes nothing when the old text comes back or the question is dropped", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say("с фунтов на наличные 100");
    await chat.say("13500");
    const before = ledger(db);
    await chat.edit(id, "с фунтов на наличные 120");
    await chat.edit(id, "с фунтов на наличные 100");
    expect(ledger(db)).toEqual(before);
    await chat.edit(id, "с фунтов на наличные 120");
    expect((await chat.say("не надо")).map(textOf)).toEqual([text.leftAsIs]);
    expect(ledger(db)).toEqual(before);
  });

  it("does not hold back a line that was taken out", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say("кофе 350\nхлеб 90\nмолоко");
    const calls = await chat.edit(id, "кофе 350\nмолоко");
    expect(calls.map(textOf).join("\n")).toContain("Запись отменена");
    await chat.say("120");
    expect(ledger(db)).toEqual([COFFEE, "expense 120 RSD молоко @Дебетовая"]);
  });

  it("names what it did hold back", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say("кофе 350\nхлеб 90\nмолоко 120");
    const [answer] = await chat.edit(id, "кофе 350\nмолоко 31.02 120");
    expect(textOf(answer)).toContain("хлеб");
    expect(ledger(db)).toHaveLength(3);
  });
});

describe("an entry that moves to another currency", () => {
  it("is removed, kept or converted by the answer", async () => {
    const { db, chat } = open();
    const [first] = await chat.say("кофе 350");
    await chat.reply(first, "с фунтов");
    await chat.say("удали");
    expect(ledger(db)).toEqual([]);

    const [second] = await chat.say("кофе 350");
    const [question] = await chat.reply(second, "с фунтов");
    expect((await chat.say("нет")).map(textOf)).toEqual([text.leftAsIs]);
    expect(ledger(db)).toEqual([COFFEE]);
    // Also much later, and after a restart.
    await openChat(db, { from: 900 }).reply(question, "2.50");
    expect(ledger(db)).toEqual(["expense 2.5 GBP кофе @Фунты"]);
  });

  it("takes no sum in the wrong currency", async () => {
    const { db, user, chat } = open();
    createAccount(db, user.id, { name: "Рубли", currency: "RUB" });
    const [saved] = await chat.say("кофе 350");
    await chat.reply(saved, "с фунтов");
    for (const answer of ["350 динар", "300 рублей"]) {
      expect((await chat.say(answer)).map(textOf), answer).toEqual([text.amountIn("GBP")]);
      expect(ledger(db), answer).toEqual([COFFEE]);
    }
    await chat.say("2.50");
    expect(ledger(db)).toEqual(["expense 2.5 GBP кофе @Фунты"]);
  });

  it("keeps the converted sum when only the name in the message is changed", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    const [saved] = await chat.say("кофе 2 фунта");
    await chat.reply(saved, "с наличных");
    await chat.say("300");
    await chat.edit(id, "капучино 2 фунта");
    expect(ledger(db)).toEqual(["expense 300 RSD капучино @Наличные"]);
    // A new number in the message is still in pounds, so it is not taken for dinars.
    const [answer] = await chat.edit(id, "капучино 3 фунта");
    expect(textOf(answer)).toContain(text.entryStays);
    expect(ledger(db)).toEqual(["expense 300 RSD капучино @Наличные"]);
  });
});

describe("a reply with more in it than one entry", () => {
  it("changes nothing and says so", async () => {
    const { db, chat } = open();
    const [saved] = await chat.say("такси 900");
    expect((await chat.reply(saved, "кофе 350\nчай 90")).map(textOf)).toEqual([text.severalAtOnce]);
    expect(ledger(db)).toEqual(["expense 900 RSD такси @Дебетовая"]);
    await chat.say("хлеб");
    const id = chat.nextId;
    await chat.say("90");
    await chat.edit(id, "90\nмолоко 120");
    expect(ledger(db)).toEqual(["expense 900 RSD такси @Дебетовая", "expense 90 RSD хлеб @Дебетовая"]);
  });
});

describe("a number and then a currency", () => {
  it("moves the number into it", async () => {
    const { db, user, chat } = open();
    createAccount(db, user.id, { name: "Дорожный", currency: "EUR" });
    await chat.say("350");
    await chat.say("евро");
    expect(ledger(db)).toEqual(["expense 350 EUR @Дорожный"]);
    await chat.say("40");
    await chat.say("фунты");
    expect(ledger(db)).toContain("expense 40 GBP @Фунты");
  });
});
