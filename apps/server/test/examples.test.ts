import { readFileSync } from "node:fs";

import {
  createAccount,
  createUser,
  listAccounts,
  listCategories,
  listCategoryLimits,
  listIncomePlans,
  listRegularPayments,
  type Mon22rDb,
} from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { text } from "../src/copy.js";
import { STARTER_ACCOUNTS } from "../src/onboarding.js";
import { createStarterSet } from "../src/starter.js";
import { ledger, OWNER, openChat, textOf } from "./chat.js";
import { memoryDatabase } from "./helpers.js";

const [card, cash] = STARTER_ACCOUNTS;

/** A ledger in dinars as the first questions leave it, with an account in euros besides. */
function open() {
  const db = memoryDatabase();
  const user = createUser(db, { id: "user-a", telegramId: OWNER, homeCurrency: "RSD", timeZone: "Europe/Belgrade" });
  createStarterSet(db, user);
  createAccount(db, user.id, { name: "Евро", currency: "EUR" });
  return { db, chat: openChat(db) };
}

/** Everything a message can leave in the ledger, in words. */
function state(db: Mon22rDb): string[] {
  const userId = "user-a";
  const categories = new Map(listCategories(db, userId).map(({ id, name }) => [id, name]));
  return [
    ...ledger(db),
    ...listIncomePlans(db, userId).map((plan) => `plan ${plan.amountMinor / 100} ${plan.name} ${plan.dayOfMonth}`),
    ...listRegularPayments(db, userId).map((row) => `regular ${row.amountMinor / 100} ${row.name} ${row.dayOfMonth}`),
    ...listCategoryLimits(db, userId).map((row) => `limit ${row.amountMinor / 100} ${categories.get(row.categoryId)}`),
    ...listAccounts(db, userId)
      .filter(({ openingMinor }) => openingMinor !== null)
      .map(({ name, openingMinor }) => `balance ${(openingMinor ?? 0) / 100} ${name}`),
  ];
}

/** The examples of the README: a column of messages, some with a remark after a wide gap. */
const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
const [same = [], other = []] = [...readme.matchAll(/```text\n([\s\S]*?)```/g)].map((block) =>
  (block[1] ?? "").trim().split("\n"),
);
const examples = other.flatMap((line) => (line.split(/\s{3,}/)[0] ?? "").split(" · "));

const LEAVES: Readonly<Record<string, readonly string[]>> = {
  "вчера взял кофе за 350 с карты": [`expense 350 RSD кофе @${card}`],
  "продукты 2300, хлеб 90, такси 1,2к": [
    `expense 2300 RSD продукты @${card}`,
    `expense 90 RSD хлеб @${card}`,
    `expense 1200 RSD такси @${card}`,
  ],
  "обед 900 #кафе": [`expense 900 RSD обед @${card}`],
  "зарплата 180000": [`income 180000 RSD зарплата @${card}`],
  "пришёл аванс 40к": [`income 40000 RSD аванс @${card}`],
  "вернули за кроссовки 5000": [`refund 5000 RSD кроссовки @${card}`],
  "с карты на наличные 5000": [
    `transfer 5000 RSD ${card} → ${cash} @${cash}`,
    `transfer 5000 RSD ${card} → ${cash} @${card}`,
  ],
  "обменял 500 евро на 58600 динар": [
    `transfer 58600 RSD Евро → ${card} @${card}`,
    `transfer 500 EUR Евро → ${card} @Евро`,
  ],
  "жду зарплату 180000 5-го": ["plan 180000 зарплата 5"],
  "каждый месяц аренда 65000 1-го": ["regular 65000 аренда 1"],
  "лимит на кафе 15000": ["limit 15000 Кафе"],
  "на карте 45200": [`balance 45200 ${card}`],
  "сколько ушло на кофе в октябре": [],
};

describe("the examples of the README", () => {
  it("that are said to be one entry are one entry", async () => {
    expect(same.length).toBeGreaterThan(2);
    for (const example of same) {
      const { db, chat } = open();
      await chat.say(example);
      expect(state(db), example).toEqual([`expense 350 RSD кофе @${card}`]);
    }
  });

  it("do what stands next to them", async () => {
    expect(examples).toEqual(Object.keys(LEAVES));
    for (const example of examples) {
      const { db, chat } = open();
      const calls = await chat.say(example);
      expect([...state(db)].sort(), example).toEqual([...(LEAVES[example] ?? [])].sort());
      expect(calls.map(textOf), example).not.toContain(text.unparsed);
    }
  });
});

describe("the examples of /help", () => {
  it("are all understood without a question", async () => {
    const written = text.help.split("<b>Исправить</b>")[0] ?? "";
    const standing = text.help.split("<b>На каждый месяц</b>")[1]?.split("<b>Команды</b>")[0] ?? "";
    const messages = [...`${written}${standing}`.matchAll(/<code>(.*?)<\/code>/g)].map((match) => match[1] ?? "");
    expect(messages.length).toBeGreaterThan(10);
    for (const message of messages) {
      const { db, chat } = open();
      const calls = await chat.say(message);
      expect(calls, message).toHaveLength(1);
      if (!message.startsWith("сколько")) expect(state(db), message).not.toEqual([]);
      expect(textOf(calls[0]), message).not.toContain("?");
    }
  });

  it("correct an entry when sent as a reply", async () => {
    const replies = text.help.split("\n").find((said) => said.includes("ответьте на моё")) ?? "";
    const left: Record<string, readonly string[]> = {};
    for (const [, reply = ""] of replies.matchAll(/<code>(.*?)<\/code>/g)) {
      const { db, chat } = open();
      const [saved] = await chat.say("кофе 350");
      await chat.reply(saved, reply);
      left[reply] = state(db);
    }
    expect(left).toEqual({
      "450": [`expense 450 RSD кофе @${card}`],
      вчера: [`expense 350 RSD кофе @${card}`],
      наличные: [`expense 350 RSD кофе @${cash}`],
      удали: [],
    });
  });

  it("correct the latest entry without a reply where the help says so", async () => {
    const line = text.help.split("\n").find((said) => said.includes("без ответа")) ?? "";
    const { db, chat } = open();
    await chat.say("кофе 350");
    const left: Record<string, readonly string[]> = {};
    for (const [, message = ""] of line.matchAll(/<code>(.*?)<\/code>/g)) {
      await chat.say(message);
      left[message] = state(db);
    }
    const corrected = [`expense 450 RSD кофе @${card}`];
    expect(left).toEqual({ "нет, 450": corrected, удали: [], верни: corrected });
  });
});
