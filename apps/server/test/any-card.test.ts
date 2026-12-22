import { createAccount, listAccounts, setAccountBalance, writeDefaultAccountId } from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { screens, text } from "../src/copy.js";
import { labels, ledger, OWNER, open, openChat, readyOwner, textOf } from "./chat.js";
import { memoryDatabase } from "./helpers.js";

const LUNCH = "expense 1200 RSD обед";

/** Accounts with names of their own: `Дебетовая` is the usual one, and nothing is called a card. */
function opened(...more: [name: string, currency: string][]) {
  const chatting = open();
  for (const [name, currency] of more) createAccount(chatting.db, chatting.user.id, { name, currency });
  return chatting;
}

describe("a card when no account is called one", () => {
  it.each([
    "обед 1200 с карты",
    "обед 1200 картой",
    "с карты обед 1200",
    "оплатил картой обед 1200",
    "обед 1200 по карте",
    "обед 1200 со счёта",
    "обед 1200 безналом",
  ])("is the usual account: %s", async (message) => {
    const { db, chat } = opened(["Альфа", "RSD"]);
    await chat.say(message);
    expect(ledger(db)).toEqual([`${LUNCH} @Дебетовая`]);
  });

  it("is never cash, and holds the currency that is written", async () => {
    const { db, user, chat, cash } = opened(["Евро", "EUR"]);
    writeDefaultAccountId(db, user.id, cash.id, OWNER);
    await chat.say("обед 1200 картой");
    await chat.say("кофе 5 евро с карты");
    expect(ledger(db)).toEqual([`${LUNCH} @Дебетовая`, "expense 5 EUR кофе @Евро"]);
  });

  it.each<[string, string]>([
    ["снял с карты 5000", "Дебетовая → Наличные"],
    ["с карты на наличные 5000", "Дебетовая → Наличные"],
    ["положил на карту 5000", "Наличные → Дебетовая"],
    ["положил 5000 на счёт", "Наличные → Дебетовая"],
  ])("moves money: %s", async (message, route) => {
    const { db, chat } = opened();
    await chat.say(message);
    expect(ledger(db)[0]).toContain(`transfer 5000 RSD ${route}`);
  });

  it("is asked about when it can be any of several", async () => {
    const { db, chat } = opened(["Альфа", "RSD"]);
    const [question] = await chat.say("перевёл с карты на карту 5000");
    expect(textOf(question)).toBe(text.askWhich.destination);
    expect(labels(question)).not.toContain("Дебетовая");
    await chat.say("альфа");
    expect(ledger(db)[0]).toBe("transfer 5000 RSD Дебетовая → Альфа @Дебетовая");
  });

  it.each(["на карте 12000", "остаток карта 12000", "остаток на карте 12000", "на счёте 12000"])(
    "is told what it holds: %s",
    async (message) => {
      const { db, chat } = opened();
      expect(textOf((await chat.say(message))[0])).toContain("<b>Дебетовая</b> — 12\u00A0000\u00A0RSD");
      expect(ledger(db)).toEqual([]);
    },
  );

  it.each(["остаток карта", "баланс карты", "сколько на карте?"])("says what it holds: %s", async (message) => {
    const { db, user, chat } = opened();
    const [account] = db.sqlite.prepare("select id from accounts where name = 'Дебетовая'").all() as { id: string }[];
    setAccountBalance(db, user.id, account?.id ?? "", 1_200_000);
    expect(textOf((await chat.say(message))[0])).toContain("«Дебетовая»: сейчас <b>12\u00A0000\u00A0RSD</b>");
  });

  it.each<[string, string]>([
    ["карта памяти 2000", "expense 2000 RSD карта памяти @Дебетовая"],
    ["купил карту метро 500", "expense 500 RSD карту метро @Дебетовая"],
    ["карта 500", "expense 500 RSD карта @Дебетовая"],
    ["подарочная карта 3000", "expense 3000 RSD подарочная карта @Дебетовая"],
    ["проиграл в карты 1000", "expense 1000 RSD проиграл в карты @Дебетовая"],
    ["счёт за воду 1200", "expense 1200 RSD счёт за воду @Дебетовая"],
    ["на счёт телефона 500", "expense 500 RSD счёт телефона @Дебетовая"],
  ])("may also be what was bought or paid: %s", async (message, entry) => {
    const { db, chat } = opened();
    await chat.say(message);
    expect(ledger(db)).toEqual([entry]);
  });
});

describe("a name that several accounts share", () => {
  const banks = () =>
    opened(["Альфа дебет", "RSD"], ["Альфа кредит", "RSD"], ["Сбер карта", "RSD"], ["Сбер вклад", "RSD"]);

  it.each<[message: string, account: string, entry: string]>([
    ["кофе 350 с альфы", "Альфа кредит", "expense 350 RSD кофе"],
    ["с альфы кофе 350", "Альфа дебет", "expense 350 RSD кофе"],
    ["кофе 350 альфа", "Альфа дебет", "expense 350 RSD кофе"],
    ["зарплата 180000 на альфу", "Альфа дебет", "income 180000 RSD зарплата"],
    ["аванс 40000 на альфу", "Альфа дебет", "income 40000 RSD аванс"],
    ["вернули 500 на альфу", "Альфа кредит", "refund 500 RSD"],
    ["кофе 350 со сбера", "Сбер карта", "expense 350 RSD кофе"],
    ["зарплата 180000 на сбер", "Сбер вклад", "income 180000 RSD зарплата"],
  ])("is asked about: %s", async (message, account, entry) => {
    const { db, chat } = banks();
    const [question] = await chat.say(message);
    expect(textOf(question)).toBe(text.askAccount(account.split(" ")[0] ?? ""));
    expect(ledger(db)).toEqual([]);
    await chat.tap(question, account);
    expect(ledger(db)).toEqual([expect.stringContaining(entry)]);
    expect(ledger(db)[0]).toContain(`@${account}`);
  });

  it.each([
    ["Альфа-зп", "Альфа-дом"],
    ["Альфабанк", "Альфакарта"],
    ["Альфа_дебет", "Альфа_кредит"],
    ["АЛЬФА-дебет", "альфа-кредит"],
  ])("is asked about when it is only the beginning of a word: %s, %s", async (one, other) => {
    for (const [message, entry] of [
      ["такси 800 с альфы", `expense 800 RSD такси @${other}`],
      ["зп 100000 на альфу", `income 100000 RSD зп @${other}`],
      ["такси 800 альфа", `expense 800 RSD такси @${other}`],
      ["перевел 500 с альфы на наличные", `transfer 500 RSD ${other} → Наличные @${other}`],
      ["на альфе 5000", null],
    ] as const) {
      const { db, chat } = opened([one, "RSD"], [other, "RSD"]);
      const [question] = await chat.say(message);
      expect(textOf(question).toLowerCase(), message).toBe(text.askAccount("Альфа").toLowerCase());
      expect(ledger(db)).toEqual([]);
      await chat.tap(question, other);
      if (entry !== null) expect(ledger(db)).toContain(entry);
    }
  });

  it("is not made of a letter or two", async () => {
    const { db, chat } = opened(["Дом", "EUR"], ["Дача", "EUR"]);
    await chat.say("кофе 350");
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Дебетовая"]);
  });

  it("is asked about for every entry of a list", async () => {
    const { db, chat } = banks();
    await chat.say("обед 900, хлеб 120 со сбера");
    await chat.say("сбер карта");
    await chat.say("с альфы\nкофе 350\nтакси 700");
    await chat.say("альфа дебет");
    await chat.say("альфа кредит");
    expect([...ledger(db)].sort()).toEqual([
      "expense 120 RSD хлеб @Сбер карта",
      "expense 350 RSD кофе @Альфа дебет",
      "expense 700 RSD такси @Альфа кредит",
      "expense 900 RSD обед @Дебетовая",
    ]);
  });

  it("is asked about when it comes with the amount, or before it", async () => {
    for (const messages of [
      ["кофе", "350 с альфы"],
      ["кофе", "с альфы", "350"],
      ["кофе с наличных", "350 с альфы"],
    ]) {
      const { db, chat } = banks();
      const said = [];
      for (const message of messages) said.push(...(await chat.say(message)));
      expect(textOf(said.at(-1)), messages.join()).toBe(text.askAccount("Альфа"));
      expect(ledger(db)).toEqual([]);
    }
  });

  it("is the usual account when that is one of them", async () => {
    const { db, user, chat } = banks();
    const debit = listAccounts(db, user.id).find(({ name }) => name === "Альфа дебет");
    writeDefaultAccountId(db, user.id, debit?.id ?? "", OWNER);
    await chat.say("кофе 350 с альфы");
    expect(ledger(db)).toEqual(["expense 350 RSD кофе @Альфа дебет"]);
  });

  it("is asked about when it corrects an entry, and the rest is changed at once", async () => {
    const { db, chat } = banks();
    const [entry] = await chat.say("кофе 350");
    const answers = await chat.reply(entry, "450 с альфы");
    expect(ledger(db)).toEqual(["expense 450 RSD кофе @Дебетовая"]);
    const question = answers.at(-1);
    expect(textOf(question)).toBe(text.askAccount("Альфа"));
    await chat.tap(question, "→ Альфа кредит");
    expect(ledger(db)).toEqual(["expense 450 RSD кофе @Альфа кредит"]);
  });
});

describe("an exchange that does not say what arrived", () => {
  it.each(["обменял 500 евро на динары", "обменял 500 евро", "поменяла 500 евро в динары"])(
    "is asked about: %s",
    async (message) => {
      const { db, chat } = opened(["Евро", "EUR"], ["Альфа", "RSD"]);
      expect(textOf((await chat.say(message))[0])).toBe(text.askArrival("Евро", "Дебетовая", "RSD"));
      await chat.say("58600");
      expect([...ledger(db)].sort()).toEqual([
        "transfer 500 EUR Евро → Дебетовая @Евро",
        "transfer 58600 RSD Евро → Дебетовая @Дебетовая",
      ]);
    },
  );

  it("is not taken for a purchase when it says too little", async () => {
    const { db, chat } = opened(["Евро", "EUR"]);
    for (const message of ["обменял 500 динар", "обменял евро на динары 11700"]) {
      expect(textOf((await chat.say(message))[0]), message).toBe(text.badExchange);
    }
    expect(textOf((await chat.say("купил 100 евро"))[0])).toBe(text.askPrice("купил 100 евро"));
    expect(ledger(db)).toEqual([]);
  });
});

it.each(["на наличных 5000", "наличных 5000", "остаток наличных 5000"])(
  "offers to add cash when there is none: %s",
  async (message) => {
    const db = memoryDatabase();
    readyOwner(db);
    const chat = openChat(db);
    const [question] = await chat.say(message);
    expect(textOf(question)).toBe(text.askNewAccount("наличные"));
    expect(ledger(db)).toEqual([]);
    const label = labels(question).find((item) => item.includes("Наличные"));
    const calls = await chat.tap(question, label ?? "");
    expect(calls.map(textOf).join("\n")).toContain("<b>Наличные</b> — 5\u00A0000\u00A0RSD");
  },
);

it("says that there is no such account when asked for its balance", async () => {
  const { chat } = opened();
  expect(textOf((await chat.say("баланс рокет"))[0])).toContain(screens.noSuchAccount("рокет"));
});
