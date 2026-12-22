import {
  createAccount,
  createCategory,
  listAccounts,
  listCategoryLimits,
  listIncomePlans,
  listRegularPaymentLines,
  listRegularPayments,
  listTransactions,
  type Mon22rDb,
  recordTransaction,
} from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { commands, text, toast } from "../src/copy.js";
import { buttons, dataOf, labels, now, OWNER, openChat, readyOwner, textOf } from "./chat.js";
import { memoryDatabase, textUpdate } from "./helpers.js";

/** What the ledger holds, oldest first, as short lines. */
function ledger(db: Mon22rDb): string[] {
  const names = new Map(listAccounts(db, "user-a").map((account) => [account.id, account.name]));
  return [...listTransactions(db, "user-a")]
    .reverse()
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .map(
      (row) => `${row.kind} ${row.amountMinor / 100} ${row.currency} ${row.description} @${names.get(row.accountId)}`,
    );
}

function open(db = memoryDatabase()) {
  const user = readyOwner(db);
  let minutes = 0;
  const chat = openChat(db, { clock: () => new Date(now.getTime() + minutes * 60_000) });
  return {
    db,
    user,
    chat,
    pass(count: number) {
      minutes += count;
    },
  };
}

describe("several entries in one message", () => {
  it("writes each one, lists them, and takes them back together", async () => {
    const { db, chat } = open();
    const [list] = await chat.say("кофе 350, булка 120\nтакси 900");
    expect(ledger(db)).toEqual([
      "expense 350 RSD кофе @Дебетовая",
      "expense 120 RSD булка @Дебетовая",
      "expense 900 RSD такси @Дебетовая",
    ]);
    expect(textOf(list)).toContain(text.written(3));
    expect(labels(list)).toEqual(["1", "2", "3", "Отменить всё"]);

    const [opened] = await chat.tap(list, "2");
    expect(opened?.method).toBe("sendMessage");
    expect(textOf(opened)).toContain("булка");

    const [undone] = await chat.tap(list, "Отменить всё");
    expect(textOf(undone)).toContain(text.undoneAll([]).split("\n")[0]);
    expect(ledger(db)).toEqual([]);
    expect((await chat.tap(list, "Отменить всё")).at(-1)?.payload.text).toBe(toast.alreadyUndone);
  });

  it("keeps what it understood and asks about the piece that lacks an amount", async () => {
    const { db, chat } = open();
    const [saved, question] = await chat.say("такси 900\nкофе");
    expect(textOf(saved)).toContain("такси");
    expect(textOf(question)).toBe(text.askAmount("кофе"));
    await chat.say("350");
    expect(ledger(db)).toEqual(["expense 900 RSD такси @Дебетовая", "expense 350 RSD кофе @Дебетовая"]);
  });
});

describe("questions", () => {
  it("asks how much, and offers the amounts this note had before", async () => {
    const { db, chat } = open();
    await chat.say("кофе 350");
    await chat.say("кофе 420");
    const [question] = await chat.say("кофе");
    expect(textOf(question)).toBe(text.askAmount("кофе"));
    expect(labels(question)).toEqual(["420\u00A0RSD", "350\u00A0RSD"]);
    const [saved] = await chat.tap(question, "420\u00A0RSD");
    // The question turns into the confirmation.
    expect(saved).toMatchObject({ method: "editMessageText", messageId: question?.messageId });
    expect(textOf(saved)).toContain("<b>−420\u00A0RSD</b> · кофе");
    expect(ledger(db)).toHaveLength(3);
    // The same button again has nothing left to answer.
    expect((await chat.tap(question, "420\u00A0RSD")).at(-1)?.payload.text).toBe(toast.questionGone);
    expect(ledger(db)).toHaveLength(3);
  });

  it("does not take a number for an answer once the talk has moved on or time has passed", async () => {
    const { db, chat, pass } = open();
    await chat.say("кофе");
    await chat.say("хлеб 90");
    await chat.say("500");
    expect(ledger(db)).toEqual(["expense 90 RSD хлеб @Дебетовая", "expense 500 RSD  @Дебетовая"]);
    await chat.say("чай");
    pass(30);
    await chat.say("700");
    expect(ledger(db).at(-1)).toBe("expense 700 RSD  @Дебетовая");
  });

  const COFFEE = "expense 350 RSD кофе @Дебетовая";
  const TAXI = "expense 800 RSD такси @Дебетовая";
  const ROLL = "expense 120 RSD булка @Дебетовая";
  const BOTH = "expense 350 RSD кофе и булка @Дебетовая";
  it.each<[string, readonly string[], readonly string[]]>([
    ["the first number of a list", ["кофе", "350\nтакси 800"], [COFFEE, TAXI]],
    ["the same in one line", ["кофе", "350, такси 800"], [COFFEE, TAXI]],
    ["a sum for each", ["кофе и булка", "350 и 120"], [COFFEE, "expense 120 RSD булка @Дебетовая"]],
    ["thousands without the word", ["обед", "полторы"], ["expense 1500 RSD обед @Дебетовая"]],
    ["more sums than it asked for", ["кофе", "350 и 120"], []],
    ["a question in between", ["кофе", "сколько осталось?", "350"], [COFFEE]],
    ["a command in between", ["кофе", "/today", "350"], [COFFEE]],
    ["the first command in between", ["кофе", "/start", "350"], [COFFEE]],
    ["a mistyped command in between", ["кофе", "/tooday", "350"], [COFFEE]],
    ["thanks in between", ["кофе", "спасибо", "350"], [COFFEE]],
    ["a request in between", ["кофе", "создай категорию Дети", "350"], [COFFEE]],
    ["another entry in between", ["кофе", "такси 800", "350"], [TAXI, "expense 350 RSD  @Дебетовая"]],
    ["another name first", ["кофе", "нет, чай", "350"], ["expense 350 RSD чай @Дебетовая"]],
    ["one more thing without a sum", ["кофе", "чай", "120"], ["expense 120 RSD чай @Дебетовая"]],
    ["a sum and one more thing", ["кофе", "350, такси", "800"], [COFFEE, TAXI]],
    ["the same with `и`", ["кофе", "350 и такси", "800"], [COFFEE, TAXI]],
    ["the next thing named with the first sum", ["кофе\nтакси", "350, такси", "800"], [COFFEE, TAXI]],
    ["a sum with more about it", ["кофе", "350, вкусный"], ["expense 350 RSD кофе, вкусный @Дебетовая"]],
    ["one sum for both", ["кофе и булка", "350 вместе"], [BOTH]],
    ["the same in other words", ["кофе и булка", "350 за всё"], [BOTH]],
    ["one number with a space", ["кофе и булка", "12 000"], ["expense 12000 RSD кофе и булка @Дебетовая"]],
    ["two numbers with a space between them", ["кофе и булка", "350 120"], []],
    ["the same for a list", ["кофе\nтакси", "350 800"], []],
    ["a price of each", ["кофе и булка", "по 175"], [BOTH]],
    ["the same with `каждый`", ["кофе и булка", "по 175 каждый"], [BOTH]],
    ["the same without `по`", ["кофе и булка", "175 каждый"], [BOTH]],
    ["the same in another order", ["кофе и булка", "каждый по 175"], [BOTH]],
    ["a price of the only thing", ["кофе", "по 350"], [COFFEE]],
    ["a column of sums", ["кофе\nтакси", "350\n800"], [COFFEE, TAXI]],
    ["the same with an empty line", ["кофе\nтакси", "350\n\n800"], [COFFEE, TAXI]],
    ["the same for one line", ["кофе и такси", "350\n800"], [COFFEE, TAXI]],
    ["a column that is too long", ["кофе", "350\n120"], []],
    ["sums with a comma and no space", ["кофе\nтакси", "350,800"], []],
    ["thousands with a comma", ["кофе", "12,500"], ["expense 12500 RSD кофе @Дебетовая"]],
    ["two sums and one more thing", ["кофе\nбулка", "350, 120, такси 800"], [COFFEE, ROLL, TAXI]],
    ["a sum with words and one more thing", ["кофе", "это 350, такси 800"], [COFFEE, TAXI]],
    ["one more thing after `но`", ["кофе", "350, но такси 800"], [COFFEE, TAXI]],
    ["an account after `но`", ["кофе", "350, но с фунтов"], ["expense 350 GBP кофе @Фунты"]],
    ["a doubt", ["кофе", "не помню, где-то 350"], [COFFEE]],
    ["a doubt with a question mark", ["кофе", "350?"], [COFFEE]],
  ])("takes %s", async (_, messages, left) => {
    const { db, chat } = open();
    for (const message of messages) await chat.say(message);
    expect(ledger(db)).toEqual(left);
  });

  it.each([
    "это 350",
    "вместе 350",
    "350 вместе, картой",
    "вышло 350",
    "думаю, 350",
    "точно 350",
    "350 за двоих с чаевыми",
    "350 с человека",
    "350 без сахара",
    "350 как обычно",
    "моя часть 350",
    "2 шт 350",
    "2 шт. 350",
    "2 штуки 350",
    "10 шт 350 дин",
    "две штуки 350",
    "3 порции 350",
    "350, 2 шт",
    "2 шт по 175",
  ])("takes the sum from words that only go with it: %s", async (answer) => {
    const { db, chat } = open();
    await chat.say("кофе");
    await chat.say(answer);
    expect(ledger(db)).toEqual([COFFEE]);
  });

  it("takes a count for no price", async () => {
    const { db, chat } = open();
    await chat.say("кофе");
    expect(textOf((await chat.say("2 штуки")).at(-1))).toBe(text.askAmount("кофе 2 штуки"));
    await chat.say("500");
    expect(ledger(db)).toEqual(["expense 500 RSD кофе 2 штуки @Дебетовая"]);
  });

  it.each(["350, но вчера", "350, но это было вчера", "350, только вчера", "350 вместе вчера"])(
    "takes the day with the sum: %s",
    async (answer) => {
      const { db, user, chat } = open();
      await chat.say("кофе");
      await chat.say(answer);
      const [row] = listTransactions(db, user.id);
      expect([row?.description, row?.occurredAt.slice(0, 10)]).toEqual(["кофе", "2026-11-11"]);
    },
  );

  describe.each([["кофе"], ["кофе 5 евро"], ["кофе\nбулка"], ["снял деньги"], ["жду зарплату"]])(
    "while %j waits for an answer",
    (question) => {
      const CASH = "transfer 5000 RSD Дебетовая → Наличные";
      it.each<[message: string, entries: readonly string[]]>([
        ["снял 5000", [`${CASH} @Дебетовая`, `${CASH} @Наличные`]],
        ["от мамы 5000", ["income 5000 RSD от мамы @Дебетовая"]],
        ["5000 от мамы", ["income 5000 RSD от мамы @Дебетовая"]],
        ["у брата занял 5000", ["income 5000 RSD в долг у брата @Дебетовая"]],
        ["в лидле 3400", ["expense 3400 RSD в лидле @Дебетовая"]],
        ["была у врача 6000", ["expense 6000 RSD была у врача @Дебетовая"]],
        ["такси 800", [TAXI]],
      ])("takes what is said in full for an entry of its own: %s", async (message, entries) => {
        const { db, user, chat } = open();
        createAccount(db, user.id, { name: "Наличные", currency: "RSD" });
        await chat.say(question);
        await chat.say(message);
        expect(ledger(db)).toEqual(entries);
      });
    },
  );

  it("takes an income for no price of a purchase", async () => {
    for (const [question, note] of [
      ["кофе", ""],
      ["кофе 5 евро", ""],
      // It may have been a present.
      ["подарок", "подарок"],
    ] as const) {
      const { db, chat } = open();
      await chat.say(question);
      await chat.say("пришло 5000");
      expect(ledger(db), question).toEqual([`income 5000 RSD ${note} @Дебетовая`]);
    }
  });

  it("takes the day of what it asks about, and leaves the entry before it alone", async () => {
    for (const messages of [
      ["кофе 350", "такси", "это было вчера", "800"],
      ["кофе 350\nтакси", "это было вчера", "800"],
      ["кофе 350", "такси", "вчера ездил", "800"],
      ["кофе 350", "такси", "ездил вчера", "800"],
      ["кофе 350", "такси", "кстати, это было вчера", "800"],
    ]) {
      const { db, user, chat } = open();
      for (const message of messages) await chat.say(message);
      const days = listTransactions(db, user.id).map((row) => `${row.description} ${row.occurredAt.slice(0, 10)}`);
      expect(days.sort()).toEqual(["кофе 2026-11-12", "такси 2026-11-11"]);
    }
  });

  it.each([
    "600 динаров",
    "это 600 динаров",
    "это было 600 динаров",
    "тогда 600 динаров",
    "значит 600 динаров",
    "нет, 600 динаров",
    "ой, 600 динаров",
  ])("takes the price in another currency when it asks for an account: %s", async (message) => {
    const { db, chat } = open();
    await chat.say("кофе 5 евро");
    await chat.say(message);
    expect(ledger(db)).toEqual(["expense 600 RSD кофе @Дебетовая"]);
  });

  it("takes only the price then", async () => {
    const { db, chat } = open();
    await chat.say("кофе 5 евро");
    expect(textOf((await chat.say("600 динаров, такси 800"))[0])).toBe(text.answerAlone);
    expect(ledger(db)).toEqual([]);
  });

  it("gives a bare number the note that follows it", async () => {
    const { db, chat } = open();
    const [first] = await chat.say("350");
    const [named, refreshed] = await chat.say("кофе");
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Дебетовая"]);
    expect(textOf(named)).toContain("кофе");
    // The first confirmation is brought up to date too.
    expect(refreshed).toMatchObject({ method: "editMessageText", messageId: first?.messageId });
  });

  it("asks what arrived when a transfer crosses currencies", async () => {
    const { db, chat } = open();
    const [question] = await chat.say("перевод 100 gbp на дебетовая");
    expect(textOf(question)).toBe(text.askArrival("Фунты", "Дебетовая", "RSD"));
    const [saved] = await chat.say("14000");
    expect(textOf(saved)).toBe("<b>100\u00A0GBP → 14\u00A0000\u00A0RSD</b> · перевод\nФунты → Дебетовая");
    expect(ledger(db)).toHaveLength(2);
  });

  it("creates a missing account from the question and finishes the entry", async () => {
    const { db, user, chat } = open();
    const [question] = await chat.say("кофе 5 usd");
    expect(textOf(question)).toBe(text.askNewCurrency("USD"));
    const [saved] = await chat.press(dataOf(question, "Создать «Счёт USD» · USD"), OWNER, question);
    expect(textOf(saved)).toContain("−5\u00A0USD");
    expect(listAccounts(db, user.id).map((account) => account.name)).toContain("Счёт USD");
    expect(ledger(db)).toEqual(["expense 5 USD кофе @Счёт USD"]);
  });

  it("writes everything that waited for the account it creates", async () => {
    const { db, chat } = open();
    const [question] = await chat.say("лиры:\nкебаб 300\nтакси 500");
    expect(textOf(question)).toContain(text.askNewCurrency("TRY"));
    await chat.press(dataOf(question, "Создать «Счёт TRY» · TRY"), OWNER, question);
    expect(ledger(db)).toEqual(["expense 300 TRY кебаб @Счёт TRY", "expense 500 TRY такси @Счёт TRY"]);
    // Nothing is waiting any more.
    await chat.say("350");
    expect(ledger(db).at(-1)).toBe("expense 350 RSD  @Дебетовая");
  });

  it("lets the person pick when an account name fits several", async () => {
    const { db, user, chat } = open();
    createAccount(db, user.id, { name: "Банк зелёный", currency: "RSD" });
    createAccount(db, user.id, { name: "Банк синий", currency: "RSD" });
    const [question] = await chat.say("перевод 500 на банк");
    expect(textOf(question)).toBe(text.askAccount("Банк"));
    expect(labels(question)).toEqual(["Банк зелёный", "Банк синий"]);
    await chat.tap(question, "Банк синий");
    expect(ledger(db).at(-1)).toContain("@Банк синий");
  });
});

describe("an amount asked for", () => {
  function withCash() {
    const opened = open();
    createAccount(opened.db, opened.user.id, { name: "Наличные", currency: "RSD" });
    createAccount(opened.db, opened.user.id, { name: "Вклад", currency: "RSD" });
    createAccount(opened.db, opened.user.id, { name: "Евро", currency: "EUR" });
    return opened;
  }
  /** The last answer to each message, without tags. */
  async function talk(...messages: readonly string[]) {
    const { db, chat } = withCash();
    const answers: string[] = [];
    for (const message of messages) answers.push(plain((await chat.say(message)).at(-1)));
    return { db, answers, last: answers.at(-1) ?? "" };
  }
  const plain = (call: Parameters<typeof textOf>[0]) =>
    textOf(call)
      .replace(/<[^>]+>/g, "")
      .replace(/\s/g, " ");
  const moved = (amount: string, from: string, to: string) => [
    `transfer ${amount} RSD ${from} → ${to} @${from}`,
    `transfer ${amount} RSD ${from} → ${to} @${to}`,
  ];

  it.each<[question: string, answer: string, entries: readonly string[]]>([
    ["снял наличные", "5000", moved("5000", "Дебетовая", "Наличные")],
    ["снял с карты", "пять тысяч", moved("5000", "Дебетовая", "Наличные")],
    ["перевёл с карты на наличные", "+5000", moved("5000", "Дебетовая", "Наличные")],
    ["перевела на вклад", "5к", moved("5000", "Дебетовая", "Вклад")],
    ["пополнил карту наличными", "5000", moved("5000", "Наличные", "Дебетовая")],
    ["снял наличные", "вроде 5000", moved("5000", "Дебетовая", "Наличные")],
    ["снял наличные", "5000 в банкомате", moved("5000", "Дебетовая", "Наличные")],
    ["вернули деньги", "5000", ["refund 5000 RSD  @Дебетовая"]],
  ])("completes a move: %s >> %s", async (question, answer, entries) => {
    const asked = await talk(question);
    expect(asked.last).toBe(`${question} — сколько?`);
    expect(ledger(asked.db)).toEqual([]);
    expect(ledger((await talk(question, answer)).db)).toEqual(entries);
  });

  it("asks next where the money for the usual account came from", async () => {
    const asked = await talk("пополнил карту", "5000");
    expect(asked.last).toBe(text.askSource("Дебетовая"));
    expect(ledger(asked.db)).toEqual([]);
    expect(ledger((await talk("пополнил карту", "5000", "наличные")).db)).toEqual(
      moved("5000", "Наличные", "Дебетовая"),
    );
  });

  it.each([
    ["купил 100 евро", "11700"],
    ["купил 100 евро", "за 11700"],
    ["купил 100 евро", "по 117"],
  ])("completes an exchange with what was paid or with the rate: %s >> %s", async (question, answer) => {
    const { db, answers } = await talk(question, answer);
    expect(answers[0]).toBe("купил 100 евро — сколько отдали?");
    expect(ledger(db)).toEqual([
      "transfer 11700 RSD Дебетовая → Евро @Дебетовая",
      "transfer 100 EUR Дебетовая → Евро @Евро",
    ]);
  });

  it.each<[messages: readonly string[], from: string, to: string]>([
    [["купил евро", "100", "11700"], "11700 RSD Дебетовая", "100 EUR Дебетовая → Евро @Евро"],
    [["купил евро", "100 евро", "за 11700"], "11700 RSD Дебетовая", "100 EUR Дебетовая → Евро @Евро"],
    [["обменял евро", "100", "11700"], "100 EUR Евро", "11700 RSD Евро → Дебетовая @Дебетовая"],
    [["сдал евро", "100 евро", "11700"], "100 EUR Евро", "11700 RSD Евро → Дебетовая @Дебетовая"],
    [["обменял евро на динары", "100", "11700"], "100 EUR Евро", "11700 RSD Евро → Дебетовая @Дебетовая"],
    [["перевел 100 евро в динары", "11700"], "100 EUR Евро", "11700 RSD Евро → Дебетовая @Дебетовая"],
    [["перевел евро в динары", "100", "11700"], "100 EUR Евро", "11700 RSD Евро → Дебетовая @Дебетовая"],
    [["100 евро на карту", "11700"], "100 EUR Евро", "11700 RSD Евро → Дебетовая @Дебетовая"],
    [["перевел 100 евро с дебетовой на евро", "11700"], "11700 RSD Дебетовая", "100 EUR Дебетовая → Евро @Евро"],
  ])("asks for one sum of an exchange after the other: %j", async (messages, from, to) => {
    const [name = ""] = from.split(" ").slice(2);
    const { db } = await talk(...messages);
    expect(ledger(db)).toEqual([`transfer ${from} → ${to.split(" ")[4]} @${name}`, `transfer ${to}`]);
  });

  it("asks what a sum is in the money of the account", async () => {
    const { answers, db } = await talk("сняла 200 евро с дебетовой", "по 117", "23400");
    expect(answers.slice(0, 2)).toEqual([text.amountNeeded("Дебетовая", "RSD"), text.notRate]);
    expect(ledger(db)).toEqual(moved("23400", "Дебетовая", "Наличные"));
  });

  it("writes nothing for an answer that does not complete an exchange", async () => {
    const { db } = await talk("обменял деньги", "5000", "5000");
    expect(ledger(db)).toEqual([]);
  });

  it.each([
    ["жду зарплату", "180000", "План «зарплата» сохранён 180 000 RSD · каждый месяц 12-го числа"],
    ["жду зарплату 5-го", "180 000", "План «зарплата» сохранён 180 000 RSD · каждый месяц 5-го числа"],
    ["жду зарплату", "180000 5-го", "План «зарплата» сохранён 180 000 RSD · каждый месяц 5-го числа"],
    ["жду зарплату 25 ноября", "90000", "План «зарплата» сохранён 90 000 RSD"],
    ["зп каждый месяц 5", "500", "План «зп» сохранён 500 RSD · каждый месяц 5-го числа"],
    ["каждый месяц аренда 1-го", "65000", "Регулярный платёж «аренда» 65 000 RSD · каждый месяц 1-го числа"],
    ["интернет каждый месяц 15 числа", "2500", "Регулярный платёж «интернет» 2 500 RSD · каждый месяц 15-го"],
    ["поставь лимит на кафе", "5000", "Лимит «Кафе» 5 000 RSD в месяц"],
    // The answer to these has told how to set them.
    ["лимит кафе", "5000", "Лимит «Кафе» 5 000 RSD в месяц"],
    ["остаток карта", "12000", "Дебетовая — 12 000 RSD"],
    ["остаток карта", "0", "Дебетовая — 0 RSD"],
    ["остаток карта", "минус 500", "Дебетовая — −500 RSD"],
    ["сколько осталось на карте", "12000", "Дебетовая — 12 000 RSD"],
    ["вчера на карте было 45000", "40000", "Дебетовая — 40 000 RSD"],
    ["пересчитала кошелек 12300", "12300", "Какой счёт?"],
    ["где деньги", "12000", "Какой счёт?"],
    ["в кошельке осталось 5000", "наличные", "Наличные — 5 000 RSD"],
  ])("completes what is not an entry: %s >> %s", async (question, answer, told) => {
    const { db, last } = await talk(question, answer);
    expect(last).toContain(told);
    expect(ledger(db)).toEqual([]);
  });

  it.each(["лимиты", "лимит", "какие лимиты", "/limits"])(
    "takes a number for no entry when there are no limits yet: %s",
    async (question) => {
      const { db, last } = await talk(question, "5000");
      expect(last).toBe(text.limitOfWhat.replace(/<[^>]+>/g, ""));
      expect(ledger(db)).toEqual([]);
    },
  );

  it.each(["карта", "на карте", "карточка", "дебетовая"])("takes the usual card for an answer: %s", async (answer) => {
    expect((await talk("где деньги", "12000", answer)).last).toContain("Дебетовая — 12 000 RSD");
  });

  it("asks for each piece of a message in turn, with what stands above it", async () => {
    const { db, answers } = await talk("жду:\nзарплату 5-го\nпремию 25-го", "180000", "50000");
    expect(answers[0]).toContain("зарплату 5-го — сколько?");
    expect(listIncomePlans(db, "user-a").map(({ name, amountMinor }) => [name, amountMinor])).toEqual([
      ["зарплата", 18_000_000],
      ["премия", 5_000_000],
    ]);
  });

  it.each<[message: string, first: string, second: string]>([
    ["кофе, снял наличные", "350", "5000"],
    ["снял наличные, кофе", "5000", "350"],
    // The way to write it that a hint has shown.
    ["снял наличные, кофе", "снял 5000", "350"],
  ])("asks about a purchase and a move one after another: %s >> %s >> %s", async (message, first, second) => {
    const { db } = await talk(message, first, second);
    const entries = [...moved("5000", "Дебетовая", "Наличные"), "expense 350 RSD кофе @Дебетовая"];
    expect(new Set(ledger(db))).toEqual(new Set(entries));
  });

  it("asks nothing about an offer", async () => {
    const { db, answers } = await talk("Скидка 20% на всё до 15 ноября", "450");
    expect(answers[0]).not.toContain("сколько?");
    expect(ledger(db)).toEqual(["expense 450 RSD  @Дебетовая"]);
  });

  it("waits for a number, and only until something else is written", async () => {
    // Nothing else to go on with.
    expect(ledger((await talk("снял наличные", "не помню", "5000")).db)).toEqual(
      moved("5000", "Дебетовая", "Наличные"),
    );
    expect(ledger((await talk("снял наличные", "0", "5000")).db)).toEqual(moved("5000", "Дебетовая", "Наличные"));
    const other = await talk("снял наличные", "кофе 350", "5000");
    expect(ledger(other.db)).toEqual(["expense 350 RSD кофе @Дебетовая", "expense 5000 RSD  @Дебетовая"]);
    // What is known already is told, so a number after it is an entry.
    const known = await talk("остаток карта 12000", "остаток карта", "300");
    expect(ledger(known.db)).toEqual(["expense 300 RSD  @Дебетовая"]);
  });

  it.each(["5000 и 3000", "5000\n3000", "5000, комиссия 150", "5000\nкофе 350"])(
    "takes one number at a time: %s",
    async (answer) => {
      const { db, last } = await talk("снял наличные", answer);
      expect(last).toBe(text.answerAlone);
      expect(ledger(db)).toEqual([]);
      expect(ledger((await talk("снял наличные", answer, "5000")).db)).toEqual(moved("5000", "Дебетовая", "Наличные"));
    },
  );

  it("goes on with the next question about the same move", async () => {
    const { db, answers } = await talk("перевёл 100 фунтов на карту", "13500");
    expect(answers[0]).toBe("«Фунты» и «Дебетовая» в разных валютах. Сколько пришло в RSD?");
    expect(ledger(db)).toEqual([
      "transfer 100 GBP Фунты → Дебетовая @Фунты",
      "transfer 13500 RSD Фунты → Дебетовая @Дебетовая",
    ]);
    // A rate is not what has arrived.
    expect((await talk("перевёл 100 фунтов на карту", "по 135")).last).toBe(text.notRate);
    // A number names no account.
    const account = await talk("вывел 5000", "13500");
    expect(account.last).toContain("Такого счёта не нашёл");
    expect(ledger(account.db)).toEqual([]);
  });

  it("names a nameless entry by what it was, but not by the next move", async () => {
    expect(ledger((await talk("1200", "возврат")).db)).toEqual(["refund 1200 RSD  @Дебетовая"]);
    const next = await talk("1200", "снял наличные", "5000");
    expect(ledger(next.db)).toEqual(["expense 1200 RSD  @Дебетовая", ...moved("5000", "Дебетовая", "Наличные")]);
  });

  it("lets the answer be changed later", async () => {
    const { db, chat } = withCash();
    await chat.say("снял наличные");
    const moveId = chat.nextId;
    await chat.say("5000");
    await chat.edit(moveId, "6000");
    expect(ledger(db)).toEqual(moved("6000", "Дебетовая", "Наличные"));

    const [asked] = await chat.say("жду зарплату");
    const planId = chat.nextId;
    await chat.reply(asked, "180000");
    const [refused] = await chat.edit(planId, "190000");
    expect(textOf(refused)).toBe(text.settingByText("жду зарплату"));
    expect(ledger(db)).toEqual(moved("6000", "Дебетовая", "Наличные"));
  });
});

describe("a total sent after the entries", () => {
  const PAIR = ["кофе 350", "такси 800"];
  it.each([
    "итого 1150",
    "всего 1150",
    "всего за сегодня 1150",
    "итого за день 1150",
    "потратил 1150",
    "вышло 1150",
    "за сегодня 1150",
    "общая сумма 1150",
    "= 1150",
    "получается 1150",
    "итого получается 1150",
    "всего с карты 1150",
    "итого карта 1150",
  ])("%s is not written", async (message) => {
    const { db, chat } = open();
    for (const entry of PAIR) await chat.say(entry);
    expect(textOf((await chat.say(message))[0])).toBe(text.recounted("1\u00A0150"));
    expect(ledger(db)).toHaveLength(2);
  });

  it("says what it is by the ledger when it differs", async () => {
    const { db, chat } = open();
    for (const entry of PAIR) await chat.say(entry);
    for (const message of ["итого 1200", "за сегодня потратила 1200", "за неделю 1200"]) {
      const [answer] = await chat.say(message);
      expect(textOf(answer)).toBe(text.recountDiffers("1\u00A0150\u00A0RSD", "1\u00A0200"));
    }
    expect(ledger(db)).toHaveLength(2);
  });

  it.each([
    [["итого 1150"], "итого 1150"],
    [PAIR, "потратил 500"],
    [PAIR, "заплатил всего 1200"],
    [PAIR, "1150"],
    [PAIR, "всего за продукты 1150"],
    [["кофе 350"], "потратил 350"],
    [PAIR, "вчера 500"],
  ])("%j, then %s is an entry", async (before, message) => {
    const { db, chat } = open();
    for (const entry of before) await chat.say(entry);
    const { length } = ledger(db);
    if (before[0] === message) expect(length).toBe(1);
    else {
      await chat.say(message);
      expect(ledger(db)).toHaveLength(length + 1);
    }
  });
});

describe("corrections", () => {
  it("changes an entry by a reply to its confirmation", async () => {
    const { db, user, chat } = open();
    createAccount(db, user.id, { name: "Наличные", currency: "RSD" });
    createCategory(db, user.id, { name: "Кафе" });
    const [saved] = await chat.say("кофе 350");
    await chat.reply(saved, "450");
    expect(ledger(db)).toEqual(["expense 450 RSD кофе @Дебетовая"]);
    const [moved] = await chat.reply(saved, "наличные");
    expect(ledger(db)).toEqual(["expense 450 RSD кофе @Наличные"]);
    // The answer is a confirmation as well: replying to it works the same way.
    await chat.reply(moved, "вчера");
    expect(listTransactions(db, user.id)[0]?.occurredAt.slice(0, 10)).toBe("2026-11-11");
    await chat.reply(saved, "кафе");
    expect(listTransactions(db, user.id)[0]?.categoryId).not.toBeNull();
    const [removed] = await chat.reply(saved, "удали");
    expect(textOf(removed)).toContain(text.undone("").split("\n")[0]);
    expect(ledger(db)).toEqual([]);
    expect(textOf((await chat.reply(saved, "500"))[0])).not.toContain("Исправлено");
  });

  it("offers everything else a button can change", async () => {
    const { db, user, chat } = open();
    createCategory(db, user.id, { name: "Еда" });
    const [saved] = await chat.say("рынок 900");
    const [menu] = await chat.tap(saved, "Изменить");
    expect(textOf(menu)).toContain(text.editHint);
    expect(labels(menu)).toEqual([
      "✓ Еда",
      "✓ Сегодня",
      "Вчера",
      "Позавчера",
      "Это доход",
      "Это возврат",
      "Повторить",
      "Отменить",
      "Готово",
    ]);
    await chat.tap(menu, "Вчера");
    expect(listTransactions(db, user.id)[0]?.occurredAt.slice(0, 10)).toBe("2026-11-11");
    await chat.tap(menu, "Это доход");
    expect(ledger(db)).toEqual(["income 900 RSD рынок @Дебетовая"]);
    const repeated = await chat.tap(menu, "Повторить");
    expect(repeated.at(-1)?.payload.text).toBe(toast.repeated);
    expect(ledger(db)).toHaveLength(2);
    expect(listTransactions(db, user.id)[0]?.occurredAt.slice(0, 10)).toBe("2026-11-12");
  });
});

describe("edited messages", () => {
  it("follow the text: change, add and remove entries, and redraw the confirmation", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    const [saved] = await chat.say("кофе 350");
    const [redrawn] = await chat.edit(id, "кофе 450");
    expect(redrawn).toMatchObject({ method: "editMessageText", messageId: saved?.messageId });
    expect(ledger(db)).toEqual(["expense 450 RSD кофе @Дебетовая"]);
    await chat.edit(id, "кофе 450\nбулка 120");
    expect(ledger(db)).toEqual(["expense 450 RSD кофе @Дебетовая", "expense 120 RSD булка @Дебетовая"]);
    await chat.edit(id, "булка 120");
    expect(ledger(db)).toEqual(["expense 120 RSD булка @Дебетовая"]);
  });

  it("change nothing when the new text cannot be read", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say("кофе 350");
    expect(textOf((await chat.edit(id, "???"))[0])).toBe(text.editUnread);
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Дебетовая"]);
  });

  it("turn an expense into a transfer, on the same day", async () => {
    const { db, user, chat } = open();
    createAccount(db, user.id, { name: "Наличные", currency: "RSD" });
    const id = chat.nextId;
    await chat.say("наличные 5000");
    await chat.edit(id, "перевод 5000 на наличные");
    expect(listTransactions(db, user.id).map((row) => row.kind)).toEqual(["transfer", "transfer"]);
  });

  it("are read as a new message when the first text gave nothing", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say("???");
    await chat.edit(id, "кофе 350");
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Дебетовая"]);
  });

  it("change the amount that answered a question, and keep the note", async () => {
    const { db, chat } = open();
    await chat.say("кофе");
    const id = chat.nextId;
    await chat.say("350");
    await chat.edit(id, "380");
    expect(ledger(db)).toEqual(["expense 380 RSD кофе @Дебетовая"]);
  });

  it("leave entries alone that were made before messages were linked", async () => {
    const { db, chat } = open();
    const { message } = textUpdate(1, OWNER, "кофе 450");
    const old = { ...message, date: Date.parse("2026-10-20T10:00:00Z") / 1000 };
    expect(textOf((await chat.deliver({ update_id: 900, edited_message: old }))[0])).toBe(text.editTooOld);
    expect(ledger(db)).toEqual([]);
  });

  it("mean nothing when the text is the same, as after a link preview", async () => {
    const { db, chat } = open();
    await chat.say("бассейн");
    const id = chat.nextId;
    await chat.say("2x50 900");
    expect(ledger(db)).toEqual(["expense 900 RSD бассейн @Дебетовая"]);
    expect(await chat.edit(id, "2x50 900")).toEqual([]);
    expect(ledger(db)).toEqual(["expense 900 RSD бассейн @Дебетовая"]);
  });

  it("leave entries alone that the previous release has written after a rollback", async () => {
    const { db, user, chat } = open();
    const { message } = textUpdate(1, OWNER, "кофе 400");
    const sent = Date.parse("2026-11-12T09:00:00Z");
    // It neither says who has written an entry nor links it.
    recordTransaction(db, user.id, {
      accountId: listAccounts(db, user.id)[0]?.id ?? "",
      kind: "expense",
      amountMinor: 35_100,
      currency: "RSD",
      occurredAt: new Date(sent).toISOString(),
      createdAt: new Date(sent + 1000).toISOString(),
      description: "кофе",
    });
    const [answer] = await chat.deliver({ update_id: 900, edited_message: { ...message, date: sent / 1000 } });
    expect(textOf(answer)).toBe(text.editTooOld);
    expect(ledger(db)).toHaveLength(1);
    // What was sent since then can be changed like before.
    const id = chat.nextId;
    await chat.say("чай 90");
    await chat.edit(id, "чай 100");
    expect(ledger(db)).toHaveLength(2);
  });
});

describe("plans, limits and balances in words", () => {
  it("sets a limit and shows what is left of it under the next entry", async () => {
    const { db, user, chat } = open();
    createCategory(db, user.id, { name: "Еда" });
    const [saved] = await chat.say("лимит на еду 30000");
    expect(textOf(saved)).toBe(text.limitSaved("Еда", "30\u00A0000\u00A0RSD"));
    expect(listCategoryLimits(db, user.id)).toMatchObject([{ amountMinor: 3_000_000, currency: "RSD" }]);
    const [entry] = await chat.say("рынок 10000 #еда");
    expect(textOf(entry).split("\n").at(-1)).toContain("Еда");
    expect(textOf(entry)).toContain("20\u00A0000");
    expect(textOf((await chat.say("убери лимит на еду"))[0])).toBe(text.limitRemoved("Еда"));
    expect(listCategoryLimits(db, user.id)).toEqual([]);
  });

  it("keeps a regular payment and settles it when it is paid by hand", async () => {
    const { db, user, chat } = open();
    await chat.say("каждый месяц аренда 65000 20-го");
    expect(listRegularPayments(db, user.id)).toMatchObject([{ name: "аренда", dayOfMonth: 20, startMonth: 11 }]);
    // The same name again changes the payment instead of adding a second one.
    await chat.say("каждый месяц аренда 70000 20-го");
    expect(listRegularPayments(db, user.id)).toMatchObject([{ amountMinor: 7_000_000 }]);
    const [paid] = await chat.say("аренда 70000");
    expect(textOf(paid)).toContain(text.settled("аренда", 11));
    expect(listRegularPaymentLines(db, user.id, { year: 2026, month: 11 })[0]?.status).toBe("recorded");
    // The month that the words name.
    const [ahead] = await chat.say("аренда за декабрь 70000");
    expect(textOf(ahead)).toContain(text.settled("аренда", 12));
    expect(listRegularPaymentLines(db, user.id, { year: 2026, month: 12 })[0]?.status).toBe("recorded");
  });

  it("says where a payment or an expected income is stopped", async () => {
    const { db, user, chat } = open();
    await chat.say("каждый месяц аренда 65000 20-го");
    await chat.say("жду зарплату 180000 5-го");
    await chat.say("кофе 350");
    for (const message of ["удали аренду", "удали регулярный платёж аренда", "больше не плачу за аренду"]) {
      expect(textOf((await chat.say(message))[0]), message).toBe(text.planStays("аренда", true));
    }
    for (const message of ["больше не жду зарплату", "удали зарплату"]) {
      expect(textOf((await chat.say(message))[0]), message).toBe(text.planStays("зарплата", false));
    }
    expect(textOf((await chat.say("удали регулярные платежи"))[0])).toBe(text.plansStay);
    expect(ledger(db)).toHaveLength(1);
    expect(listRegularPayments(db, user.id)).toHaveLength(1);

    // An entry with this name goes first, unless the words are about every month.
    await chat.say("аренда 65000");
    expect(textOf((await chat.say("не плачу больше за аренду"))[0])).toBe(text.planStays("аренда", true));
    expect(ledger(db)).toHaveLength(2);
    await chat.say("удали аренду");
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Дебетовая"]);
  });

  it.each(["аренда теперь 70000", "подорожала аренда 70000", "аренду подняли до 70000", "аренда выросла до 70000"])(
    "tells how to change what a payment costs: %s",
    async (message) => {
      const { db, user, chat } = open();
      await chat.say("каждый месяц аренда 65000 1-го");
      expect(textOf((await chat.say(message))[0])).toBe(text.newPrice("аренда", "70\u00A0000\u00A0RSD", 1));
      expect(ledger(db)).toEqual([]);
      await chat.say("аренда 70\u00A0000\u00A0RSD каждый месяц 1 числа");
      expect(listRegularPayments(db, user.id)).toMatchObject([{ amountMinor: 7_000_000, dayOfMonth: 1 }]);
    },
  );

  it.each(["зп теперь 200000", "зарплату подняли до 200000"])(
    "tells how to change an expected income: %s",
    async (message) => {
      const { db, chat } = open();
      await chat.say("жду зарплату 180000 5-го");
      expect(textOf((await chat.say(message))[0])).toBe(text.newPrice("зарплата", "200\u00A0000\u00A0RSD", 5));
      expect(ledger(db)).toEqual([]);
    },
  );

  it("pays or skips a regular payment with a button, once", async () => {
    const { db, user, chat } = open();
    await chat.say("каждый месяц аренда 65000 20-го");
    const plans = (await chat.say("/plans"))[0];
    const pay = labels(plans).find((label) => label.includes("аренда") || label.includes("Аренда")) ?? "";
    const [screen] = await chat.tap(plans, pay);
    // The screen stays a screen.
    expect(screen).toMatchObject({ method: "editMessageText", messageId: plans?.messageId });
    expect(ledger(db)).toEqual(["expense 65000 RSD аренда @Дебетовая"]);
    expect((await chat.tap(plans, pay)).at(-1)?.payload.text).toBe(toast.alreadyRecorded);
    expect(listTransactions(db, user.id)).toHaveLength(1);
  });

  it("records an expected income when it arrives", async () => {
    const { db, user, chat } = open();
    await chat.say("жду зарплату 180000 20-го");
    expect(listIncomePlans(db, user.id)).toHaveLength(1);
    const plans = (await chat.say("/plans"))[0];
    const arrived = labels(plans).find((label) => /зарплат/iu.test(label)) ?? "";
    await chat.tap(plans, arrived);
    expect(ledger(db)).toHaveLength(1);
    expect(ledger(db)[0]).toMatch(/^income 180000 RSD/);
    expect((await chat.tap(plans, arrived)).at(-1)?.payload.text).toBe(toast.alreadyClosed);
    expect(ledger(db)).toHaveLength(1);
  });

  it("sets what an account holds, and shows it", async () => {
    const { chat } = open();
    await chat.say("рынок 1000");
    expect(textOf((await chat.say("на дебетовой 45200"))[0])).toBe(
      text.balanceSaved("Дебетовая", "45\u00A0200\u00A0RSD"),
    );
    await chat.say("хлеб 200");
    expect(textOf((await chat.say("/accounts"))[0])).toContain("45\u00A0000");
  });
});

describe("commands", () => {
  it("answers every command in the menu, and each one is in /help", async () => {
    const { chat } = open();
    await chat.say("кофе 350");
    await chat.say("кофе 350");
    for (const { command } of commands) {
      const answer = (await chat.say(`/${command}`))[0];
      expect(["sendMessage", "sendDocument"], command).toContain(answer?.method);
      const body = answer?.payload.text ?? answer?.payload.caption;
      expect(body, command).toBeTruthy();
      expect([text.unparsed, text.failed, text.unknownCommand], command).not.toContain(body);
      if (command !== "help") expect(text.help).toContain(`/${command} — `);
    }
    expect(chat.lines.filter((line) => line.level === "error")).toEqual([]);
    expect(textOf((await chat.say("/nosuch"))[0])).toBe(text.unknownCommand);
  });

  it("understands commands said in words, and periods after a command", async () => {
    const { chat } = open();
    await chat.say("кофе 350");
    expect(textOf((await chat.say("итоги за октябрь"))[0])).toContain("Октябрь 2026");
    expect(textOf((await chat.say("/month октябрь"))[0])).toContain("Октябрь 2026");
    expect(textOf((await chat.say("сколько ушло на кофе"))[0])).toContain("350");
    expect(textOf((await chat.say("отмени"))[0])).toContain("кофе");
    expect(textOf((await chat.say("отмени"))[0])).toBe(text.undoneOnly);
  });

  it("repeats the last entry once per message", async () => {
    const { db, chat } = open();
    expect(textOf((await chat.say("/repeat"))[0])).toBe(text.repeatGone);
    await chat.say("кофе 350");
    const again = textUpdate(700, OWNER, "/repeat");
    await chat.deliver(again);
    await chat.deliver(again);
    expect(ledger(db)).toHaveLength(2);
  });

  it("offers frequent entries as keys that the bot reads back", async () => {
    const { db, user, chat } = open();
    expect(textOf((await chat.say("/quick"))[0])).toBe(text.quickEmpty);
    for (let index = 0; index < 3; index += 1) {
      recordTransaction(db, user.id, {
        accountId: listAccounts(db, user.id)[0]?.id ?? "",
        kind: "expense",
        amountMinor: 35_000,
        currency: "RSD",
        occurredAt: now.toISOString(),
        createdAt: new Date(now.getTime() - index * 1000).toISOString(),
        description: "кофе",
      });
    }
    const keyboard = (await chat.say("/quick"))[0]?.payload.reply_markup as { keyboard?: { text: string }[][] };
    const line = keyboard.keyboard?.flat()[0]?.text ?? "";
    expect(line).toContain("кофе");
    await chat.say(line);
    expect(ledger(db)).toHaveLength(4);
    expect((await chat.say("/quick off"))[0]?.payload.reply_markup).toEqual({ remove_keyboard: true });
  });

  it("sets the evening reminder by time and switches it with buttons", async () => {
    const { chat } = open();
    const [set] = await chat.say("/remind 20:30");
    expect(textOf(set)).toContain("Каждый день в 20:30, если за день нет записей");
    expect(textOf((await chat.say("/remind 9:00"))[0])).toContain("Каждый день в 9:00");
    expect(textOf(set)).toContain("О регулярных платежах и ожидаемых доходах");
    const off = buttons(set).find((button) => button.callback_data === "N.~off");
    if (off?.callback_data === undefined) throw new Error("no way to switch the reminder off");
    const [without] = await chat.press(off.callback_data, OWNER, set);
    expect(textOf(without)).not.toContain("20:30");
  });
});
