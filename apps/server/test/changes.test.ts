import {
  createAccount,
  createCategory,
  createRegularPayment,
  createUser,
  deleteCategory,
  deleteRegularPayment,
  linkMessage,
  listCategoryLimits,
  listIncomeExpectations,
  listRegularPaymentLines,
  listTransactions,
  pruneMessageLinks,
  readPerson,
  recordTransaction,
  setCategoryLimit,
  updateAccount,
  updatePerson,
} from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { action, callbackData } from "../src/callbacks.js";
import { text, toast } from "../src/copy.js";
import { eveningReminder } from "../src/reminders.js";
import { joinLedger } from "./api-client.js";
import { GUEST, labels, ledger, now, OWNER, open, openChat, readyOwner, type Sent, textOf } from "./chat.js";
import { memoryDatabase } from "./helpers.js";

/** What the last call answered a button press with. */
function toastOf(calls: readonly Sent[]): unknown {
  return calls.at(-1)?.payload.text;
}

describe("an edited message", () => {
  it("keeps what buttons and replies changed in the lines whose text stayed the same", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    const [list] = await chat.say("кофе 350\nтакси 900");
    const [coffee] = await chat.tap(list, "1");
    await chat.reply(coffee, "с наличных");
    await chat.edit(id, "кофе 350\nтакси 950");
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Наличные", "expense 950 RSD такси @Дебетовая"]);
  });

  it("does not bring back a line that was cancelled", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    const [list] = await chat.say("кофе 350\nтакси 900");
    const [coffee] = await chat.tap(list, "1");
    await chat.tap(coffee, "Отменить");
    await chat.edit(id, "кофе 350\nтакси 950");
    expect(ledger(db)).toEqual(["expense 950 RSD такси @Дебетовая"]);
  });

  it("stays silent when the edit changes nothing the bot reads", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say("кофе 350");
    for (const same of ["кофе  350", "350 кофе"]) expect(await chat.edit(id, same), same).toEqual([]);
    expect(ledger(db)).toHaveLength(1);
  });

  it("follows lines that changed places", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say("кофе 350\nтакси 900");
    const before = listTransactions(db, "user-a").map((row) => row.id);
    await chat.edit(id, "такси 900\nкофе 400");
    expect(ledger(db)).toEqual(["expense 400 RSD кофе @Дебетовая", "expense 900 RSD такси @Дебетовая"]);
    expect(listTransactions(db, "user-a").map((row) => row.id)).toEqual(before);
  });

  const LIST = "кофе 350\nтакси 900";

  it.each([
    [`вчера:\n${LIST}`, `позавчера:\n${LIST}`, "2026-11-10"],
    [LIST, `вчера:\n${LIST}`, "2026-11-11"],
    [`вчера:\n${LIST}`, LIST, "2026-11-12"],
    [`${LIST}\nвчера`, `${LIST}\nпозавчера`, "2026-11-10"],
    ["кофе 350, такси 900", "вчера кофе 350, такси 900", "2026-11-11"],
  ])("moves every line to the day that %j says after %j", async (before, after, day) => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say(before);
    await chat.edit(id, after);
    expect(listTransactions(db, "user-a").map((row) => row.occurredAt.slice(0, 10))).toEqual([day, day]);
  });

  it("moves every line to the account that the new heading names", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say(`с дебетовой:\n${LIST}`);
    await chat.edit(id, `с наличных:\n${LIST}`);
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Наличные", "expense 900 RSD такси @Наличные"]);
    // Only one of the lines says something new as well.
    await chat.edit(id, "с дебетовой:\nкофе 350\nтакси 950");
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Дебетовая", "expense 950 RSD такси @Дебетовая"]);
  });

  it("turns income into expenses when the heading is gone", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say("доходы:\nпроект 5000\nкурс 3000");
    await chat.edit(id, "проект 5000\nкурс 3000");
    expect(ledger(db)).toEqual(["expense 5000 RSD проект @Дебетовая", "expense 3000 RSD курс @Дебетовая"]);
  });

  it("follows a new heading after a restart too", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say(`с дебетовой:\n${LIST}`);
    await openChat(db, { from: chat.nextId }).edit(id, `с наличных:\n${LIST}`);
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Наличные", "expense 900 RSD такси @Наличные"]);
  });

  it("does not bring back a cancelled line for a new heading", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    const [list] = await chat.say(LIST);
    const [coffee] = await chat.tap(list, "1");
    await chat.tap(coffee, "Отменить");
    await chat.edit(id, `вчера:\n${LIST}`);
    expect(ledger(db)).toEqual(["expense 900 RSD такси @Дебетовая"]);
  });

  it("does not cancel an entry while a line of the new text cannot be read", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say("кофе 350\nтакси 900");
    const answer = (await chat.edit(id, "кофе 400\nтакси 900 завтра")).map(textOf).join("\n");
    expect(ledger(db)).toEqual(["expense 400 RSD кофе @Дебетовая", "expense 900 RSD такси @Дебетовая"]);
    expect(answer).toContain("400");
  });

  it("asks for the amount of a line that was added without one", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say("кофе 350");
    const calls = await chat.edit(id, "кофе 350\nтакси");
    expect(calls.map(textOf)).toContain(text.askAmount("такси"));
    await chat.say("900");
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Дебетовая", "expense 900 RSD такси @Дебетовая"]);
    // The line knows its entry now, so the next edit changes it instead of asking again.
    await chat.edit(id, "кофе 350\nтакси 950");
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Дебетовая", "expense 950 RSD такси @Дебетовая"]);
  });

  it("drops the question it had raised", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    const [question] = await chat.say("кофе");
    await chat.edit(id, "кофе 350");
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Дебетовая"]);
    await chat.say("400");
    expect(ledger(db)).toHaveLength(2);
    await chat.reply(question, "500");
    expect(ledger(db).filter((line) => line.includes("кофе"))).toEqual(["expense 350 RSD кофе @Дебетовая"]);
  });

  it("does not undo or repeat once more", async () => {
    const { db, chat } = open();
    await chat.say("кофе 350");
    await chat.say("такси 900");
    const id = chat.nextId;
    await chat.say("отмени");
    expect(await chat.edit(id, "отмени!")).toEqual([]);
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Дебетовая"]);
    const again = chat.nextId;
    await chat.say("повтори");
    expect(await chat.edit(again, "повтори последнюю")).toEqual([]);
    expect(ledger(db)).toHaveLength(2);
  });

  it("answers a question that was changed, and records a command that became an entry", async () => {
    const { db, chat } = open();
    await chat.say("кофе 350");
    const id = chat.nextId;
    await chat.say("сколько ушло на такси");
    expect(textOf((await chat.edit(id, "сколько ушло на кофе"))[0])).toContain("350");
    await chat.edit(id, "такси 900");
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Дебетовая", "expense 900 RSD такси @Дебетовая"]);
  });

  it("changes the entry again when it was a correction", async () => {
    const { db, chat } = open();
    const [saved] = await chat.say("кофе 350");
    const id = chat.nextId;
    await chat.reply(saved, "450");
    await chat.edit(id, "480");
    expect(ledger(db)).toEqual(["expense 480 RSD кофе @Дебетовая"]);
  });

  it("corrects what arrived when it was the answer about that", async () => {
    const { db, chat } = open();
    await chat.say("перевод 100 gbp на дебетовая");
    const id = chat.nextId;
    await chat.say("14000");
    await chat.edit(id, "14500");
    expect(ledger(db).map((line) => line.split(" ").slice(0, 3).join(" "))).toEqual([
      "transfer 100 GBP",
      "transfer 14500 RSD",
    ]);
  });

  it("changes a limit, a plan and a regular payment instead of adding a second one", async () => {
    const { db, user, chat } = open();
    createCategory(db, user.id, { name: "Еда" });
    createCategory(db, user.id, { name: "Кафе" });
    const limit = chat.nextId;
    await chat.say("лимит еда 30000");
    await chat.edit(limit, "лимит кафе 20000");
    expect(listCategoryLimits(db, user.id)).toMatchObject([{ amountMinor: 2_000_000 }]);
    const plan = chat.nextId;
    await chat.say("жду зарплату 180000 20-го");
    await chat.edit(plan, "жду зарплату 190000 20-го");
    expect(listIncomeExpectations(db, user.id, { year: 2026, month: 11 })).toMatchObject([
      { expectedMinor: 19_000_000 },
    ]);
  });
});

describe("a reply", () => {
  it("takes a bare number in the currency of the entry", async () => {
    const { db, chat } = open();
    const [saved] = await chat.say("кофе 4 gbp");
    await chat.reply(saved, "5");
    expect(ledger(db)).toEqual(["expense 5 GBP кофе @Фунты"]);
  });

  it("reaches the entry from the bot's own hint as well", async () => {
    const { db, chat } = open();
    const [saved] = await chat.say("кофе 350");
    const [hint] = await chat.reply(saved, "завтра");
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Дебетовая"]);
    await chat.reply(hint, "400");
    expect(ledger(db)).toEqual(["expense 400 RSD кофе @Дебетовая"]);
  });

  it("to a cancelled entry says so, and writes nothing", async () => {
    const { db, chat } = open();
    const [saved] = await chat.say("кофе 350");
    await chat.reply(saved, "удали");
    for (const message of ["450", "удали", "вчера"]) {
      const [answer] = await chat.reply(saved, message);
      expect(ledger(db), message).toEqual([]);
      expect(textOf(answer), message).toBe(text.alreadyUndone);
    }
  });

  it("to a message about no entry neither removes the latest one nor adds a number", async () => {
    const { db, chat } = open();
    await chat.say("кофе 350");
    const [list] = await chat.say("/last");
    expect(textOf((await chat.reply(list, "удали"))[0])).toBe(text.notAboutEntry);
    expect(textOf((await chat.reply(list, "450"))[0])).toBe(text.notAboutEntry);
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Дебетовая"]);
  });

  it("to the evening reminder records the number", async () => {
    const { db, chat } = open();
    await chat.reply({ method: "sendMessage", payload: { text: "Что потратили сегодня?" }, messageId: 4000 }, "350");
    expect(ledger(db)).toEqual(["expense 350 RSD @Дебетовая"]);
  });

  it("to a payment reminder pays it, with the amount and the account that were named", async () => {
    const { db, user, chat } = open();
    const terms = {
      currency: "RSD",
      dayOfMonth: 12,
      accountId: null,
      categoryId: null,
      startYear: 2026,
      startMonth: 11,
    };
    const rent = createRegularPayment(db, user.id, { ...terms, name: "аренда", amountMinor: 6_500_000 }, now);
    const asked = {
      method: "sendMessage",
      payload: {
        reply_markup: {
          inline_keyboard: [
            [{ text: "Оплачено", callback_data: callbackData(action.payRegular, [rent.id], "2026-11") }],
          ],
        },
      },
      messageId: 4000,
    };
    expect(textOf((await chat.reply(asked, "500 евро"))[0])).toBe(text.paymentCurrency("RSD"));
    expect(ledger(db)).toEqual([]);
    await chat.reply(asked, "67000 с наличных");
    expect(ledger(db)).toEqual(["expense 67000 RSD аренда @Наличные"]);
    expect(listRegularPaymentLines(db, user.id, { year: 2026, month: 11 })[0]?.status).toBe("recorded");
    // Saying it again does not pay twice, and anything else is an entry of its own.
    expect((await chat.reply(asked, "да")).map(textOf)).toContain(toast.alreadyRecorded);
    await chat.reply(asked, "кофе 350");
    expect(ledger(db)).toEqual(["expense 67000 RSD аренда @Наличные", "expense 350 RSD кофе @Наличные"]);
  });

  it("to a list of several entries asks which one is meant", async () => {
    const { db, chat } = open();
    const [list] = await chat.say("кофе 350\nтакси 900");
    expect(textOf((await chat.reply(list, "450"))[0])).toBe(text.notAnEntry);
    expect(ledger(db)).toHaveLength(2);
  });

  it("settles a regular payment when it turns the entry into one", async () => {
    const { db, user, chat } = open();
    createRegularPayment(
      db,
      user.id,
      {
        name: "интернет",
        amountMinor: 300_000,
        currency: "RSD",
        dayOfMonth: 20,
        accountId: null,
        categoryId: null,
        startYear: 2026,
        startMonth: 11,
      },
      now,
    );
    const [saved] = await chat.say("связь 3000");
    expect(textOf((await chat.reply(saved, "интернет"))[0])).toContain(text.settled("интернет", 11));
  });
});

describe("a reply to a confirmation without links: one of the previous release, or older than ninety days", () => {
  const COFFEE = "expense 350 RSD кофе @Дебетовая";
  const BREAD = "expense 120 RSD хлеб @Дебетовая";

  /** Sends some messages, forgets what every message was about, and answers the first confirmation. */
  async function answered(answer: string, ...messages: readonly [string, ...string[]]) {
    const { db, chat } = open();
    const [first] = await chat.say(messages[0]);
    for (const message of messages.slice(1)) await chat.say(message);
    pruneMessageLinks(db, new Date("2027-03-01T00:00:00Z"));
    const id = chat.nextId;
    const calls = await chat.reply(first, answer);
    return { db, chat, first, id, calls, said: textOf(calls[0]) };
  }

  it.each([
    ["400", ["expense 400 RSD кофе @Дебетовая", BREAD]],
    ["нет, 400", ["expense 400 RSD кофе @Дебетовая", BREAD]],
    ["ещё 50", ["expense 400 RSD кофе @Дебетовая", BREAD]],
    ["400 с наличных", ["expense 400 RSD кофе @Наличные", BREAD]],
    ["400 чай", ["expense 400 RSD чай @Дебетовая", BREAD]],
    ["наличные", ["expense 350 RSD кофе @Наличные", BREAD]],
    ["повтори", [COFFEE, BREAD, COFFEE]],
    ["/repeat", [COFFEE, BREAD, COFFEE]],
    ["удали", [BREAD]],
    ["/undo", [BREAD]],
  ])("is about the entry that its buttons name: %s", async (answer, entries) => {
    expect(ledger((await answered(answer, "кофе 350", "хлеб 120")).db)).toEqual(entries);
  });

  it("makes the message follow its entry again, and can be changed itself", async () => {
    const { db, chat, first, id, calls } = await answered("400", "кофе 350");
    expect(calls.map(({ method, messageId }) => [method, messageId])).toContainEqual([
      "editMessageText",
      first?.messageId,
    ]);
    await chat.edit(id, "450");
    expect(ledger(db)).toEqual(["expense 450 RSD кофе @Дебетовая"]);
  });

  it("changes a transfer as a whole", async () => {
    const { db } = await answered("6000", "перевод 5000 на наличные");
    expect(ledger(db).map((line) => line.split(" ")[1])).toEqual(["6000", "6000"]);
  });

  it("says that the entry is cancelled, also under the message that said so", async () => {
    const { db, chat } = open();
    const [saved] = await chat.say("кофе 350");
    const [undone] = await chat.say("удали");
    pruneMessageLinks(db, new Date("2027-03-01T00:00:00Z"));
    for (const message of [saved, undone]) {
      expect(textOf((await chat.reply(message, "400"))[0])).toBe(text.alreadyUndone);
    }
    expect(ledger(db)).toEqual([]);
  });

  it("writes nothing when the message is not about one entry", async () => {
    for (const [answer, message] of [
      ["400", "кофе 350, хлеб 120"],
      ["повтори", "кофе 350, хлеб 120"],
      ["12000", "лимит на кафе 10000"],
      ["120000", "жду зарплату 100000 15 ноября"],
    ] as const) {
      const { db, said } = await answered(answer, message);
      expect(said, message).toBe(text.notAboutEntry);
      expect(ledger(db).length, message).toBe(message.startsWith("кофе") ? 2 : 0);
    }
    // The previous release put no button under a plan.
    const { db, chat } = open();
    const plan = { text: "<b>План «зп»</b> сохранён\n180 000 RSD · каждый месяц 5-го числа · с ноября 2026" };
    const [answer] = await chat.reply({ method: "sendMessage", payload: plan, messageId: 4000 }, "190000");
    expect(textOf(answer)).toBe(text.notAboutEntry);
    // Nor did it remember what the person wrote.
    const own = { text: "кофе 350", from: { id: OWNER, is_bot: false, first_name: "Аня" } };
    const [refused] = await chat.reply({ method: "sendMessage", payload: own, messageId: 4001 }, "400");
    expect(textOf(refused)).toBe(text.notAboutEntry);
    expect(ledger(db)).toEqual([]);
  });

  it("leaves a message that was an entry of its own alone when that is edited", async () => {
    const { db, chat } = open();
    const [saved] = await chat.say("кофе 350");
    pruneMessageLinks(db, new Date("2027-03-01T00:00:00Z"));
    const body = {
      message_id: 900,
      date: Date.parse("2026-10-20T10:00:00Z") / 1000,
      chat: { id: OWNER, type: "private", first_name: "A" },
      from: { id: OWNER, is_bot: false, first_name: "A" },
      reply_to_message: { message_id: saved?.messageId, reply_markup: saved?.payload.reply_markup },
      text: "хлеб 130",
    };
    const [answer] = await chat.deliver({ update_id: 900, edited_message: body });
    expect(textOf(answer)).toBe(text.editTooOld);
    expect(ledger(db)).toEqual([COFFEE]);
  });
});

describe("an answer to a question", () => {
  it("can take the question back", async () => {
    for (const word of ["отмена", "не надо", "нет", "удали"]) {
      const { db, chat } = open();
      await chat.say("хлеб 90");
      const [question] = await chat.say("кофе");
      expect(textOf((await chat.reply(question, word))[0]), word).toBe(text.questionDropped);
      await chat.reply(question, "350");
      expect(ledger(db).filter((line) => line.includes("кофе"))).toEqual([]);
      expect(ledger(db)).toContain("expense 90 RSD хлеб @Дебетовая");
    }
  });

  it("is read in the currency of the account that was named", async () => {
    const { db, chat } = open();
    await chat.say("кофе с фунтов");
    await chat.say("4.50");
    expect(ledger(db)).toEqual(["expense 4.5 GBP кофе @Фунты"]);
  });

  it("may say that it was an income", async () => {
    const { db, chat } = open();
    await chat.say("подарок");
    await chat.say("+5000");
    expect(ledger(db)).toEqual(["income 5000 RSD подарок @Дебетовая"]);
  });

  it("keeps an income an income when its name comes second", async () => {
    const { db, chat } = open();
    await chat.say("+5000");
    await chat.say("подарок");
    expect(ledger(db)).toEqual(["income 5000 RSD подарок @Дебетовая"]);
  });

  it("names an account in any form, and asks again about one that does not exist", async () => {
    const { db, user, chat } = open();
    createAccount(db, user.id, { name: "Банк зелёный", currency: "RSD" });
    createAccount(db, user.id, { name: "Банк синий", currency: "RSD" });
    await chat.say("перевод 500 на банк");
    expect(textOf((await chat.say("красный"))[0])).toBe(text.askAccountAgain);
    expect(ledger(db)).toEqual([]);
    await chat.say("синий");
    expect(ledger(db).at(-1)).toContain("@Банк синий");
  });

  it("lets a new entry through while the question waits", async () => {
    const { db, user, chat } = open();
    createAccount(db, user.id, { name: "Банк зелёный", currency: "RSD" });
    createAccount(db, user.id, { name: "Банк синий", currency: "RSD" });
    await chat.say("перевод 500 на банк");
    await chat.say("кофе 300 наличными");
    expect(ledger(db)).toEqual(["expense 300 RSD кофе @Наличные"]);
  });
});

describe("buttons that outlived what they were about", () => {
  it("say that the account is closed or the category is gone, and show the entry as it is", async () => {
    const { db, user, chat, cash } = open();
    const category = createCategory(db, user.id, { name: "Досуг" });
    const [saved] = await chat.say("рынок 900");
    const [menu] = await chat.tap(saved, "Изменить");
    updateAccount(db, user.id, cash.id, { archived: true });
    const moved = await chat.tap(menu, "→ Наличные");
    expect(toastOf(moved)).toBe(toast.accountClosed);
    expect(labels(moved[0])).not.toContain("→ Наличные");
    deleteCategory(db, user.id, category.id);
    const filed = await chat.tap(menu, "Досуг");
    expect(toastOf(filed)).toBe(toast.categoryGone);
    expect(labels(filed[0])).not.toContain("Досуг");
    expect(ledger(db)).toEqual(["expense 900 RSD рынок @Дебетовая"]);
  });

  it("say that a regular payment is gone or paid already", async () => {
    const { db, user, chat } = open();
    const terms = {
      currency: "RSD",
      dayOfMonth: 20,
      accountId: null,
      categoryId: null,
      startYear: 2026,
      startMonth: 11,
    };
    const rent = createRegularPayment(db, user.id, { ...terms, name: "аренда", amountMinor: 6_500_000 }, now);
    const [plans] = await chat.say("/plans");
    const pay = labels(plans).find((label) => /аренда/iu.test(label)) ?? "";
    await chat.tap(plans, pay);
    const skip = callbackData(action.skipRegular, [rent.id], "2026-11") ?? "";
    expect(toastOf(await chat.press(skip))).toBe(toast.alreadyRecorded);
    deleteRegularPayment(db, user.id, rent.id);
    expect(toastOf(await chat.tap(plans, pay))).toBe(toast.paymentGone);
    expect(ledger(db)).toEqual(["expense 65000 RSD аренда @Дебетовая"]);
  });
});

describe("an entry of another ledger", () => {
  /** Somebody with a ledger of their own who has joined another one since writing there. */
  async function moved() {
    const db = memoryDatabase();
    const owner = readyOwner(db);
    createUser(db, { id: "user-b", telegramId: GUEST, homeCurrency: "RSD" });
    const own = createAccount(db, "user-b", { name: "Свой", currency: "RSD" });
    const { transaction } = recordTransaction(db, "user-b", {
      accountId: own.id,
      kind: "expense",
      amountMinor: 35_000,
      currency: "RSD",
      occurredAt: now.toISOString(),
      description: "кофе",
      createdBy: GUEST,
    });
    joinLedger(db, owner, GUEST);
    return { db, owner, chat: openChat(db), transaction };
  }

  it("is neither changed nor called cancelled", async () => {
    const { db, chat, transaction } = await moved();
    const confirmation = { method: "sendMessage", payload: { text: "кофе" }, messageId: 4000 };
    linkMessage(db, { chatId: GUEST, messageId: confirmation.messageId }, "reply", [transaction.id], now);
    for (const prefix of [action.undo, action.editEntry, action.openEntry, action.showEntry, action.repeat]) {
      const calls = await chat.press(callbackData(prefix, [transaction.id]) ?? "", GUEST, confirmation);
      expect(
        calls.map((call) => call.method),
        prefix,
      ).toEqual(["answerCallbackQuery"]);
      expect(toastOf(calls), prefix).toBe(toast.otherLedger);
    }
    expect(toastOf(await chat.press(action.undoAll, GUEST, confirmation))).toBe(toast.otherLedger);
    expect(textOf((await chat.reply(confirmation, "450", GUEST))[0])).toBe(text.otherLedger);
    // The same for a confirmation that is known by its buttons only.
    const button = { text: "Отменить", callback_data: callbackData(action.undo, [transaction.id]) };
    const payload = { text: "кофе", reply_markup: { inline_keyboard: [[button]] } };
    for (const answer of ["450", "удали", "повтори"]) {
      const [refused] = await chat.reply({ method: "sendMessage", payload, messageId: 4001 }, answer, GUEST);
      expect(textOf(refused), answer).toBe(text.otherLedger);
    }
    expect(ledger(db, "user-b")).toEqual(["expense 350 RSD кофе @Свой"]);
    expect(ledger(db)).toEqual([]);
  });
});

describe("the evening reminder", () => {
  it("still comes today when it is moved to a time that is ahead", () => {
    const db = memoryDatabase();
    const user = readyOwner(db);
    updatePerson(db, OWNER, { reminderMinute: 600, reminderSentOn: "2026-11-12" }, now);
    updatePerson(db, OWNER, eveningReminder(1260, user, now), now);
    expect(readPerson(db, OWNER)).toMatchObject({ reminderMinute: 1260, reminderSentOn: null });
    updatePerson(db, OWNER, eveningReminder(600, user, now), now);
    expect(readPerson(db, OWNER)).toMatchObject({ reminderMinute: 600, reminderSentOn: "2026-11-12" });
  });
});

describe("limits", () => {
  it("are all removed when no currency is named, and a missing one is said to be missing", async () => {
    const { db, user, chat } = open();
    const food = createCategory(db, user.id, { name: "Еда" });
    setCategoryLimit(db, user.id, { categoryId: food.id, currency: "RSD", amountMinor: 100 }, now);
    setCategoryLimit(db, user.id, { categoryId: food.id, currency: "GBP", amountMinor: 100 }, now);
    await chat.say("убери лимит на еду");
    expect(listCategoryLimits(db, user.id)).toEqual([]);
    expect(textOf((await chat.say("убери лимит на еду"))[0])).not.toBe(text.limitRemoved("Еда"));
  });
});
