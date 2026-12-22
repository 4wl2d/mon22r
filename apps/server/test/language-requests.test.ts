import { describe, expect, it } from "vitest";

import type { Correction, Period, QuestionPhrase, Reading } from "../src/intents.js";
import { readCorrection, readMessage } from "../src/phrases.js";
import { CONTEXT, correct, draft, expense, on, read } from "./language-context.js";
import { expectQuick, filled } from "./quick.js";

type Row = readonly [text: string, reading: Reading];

const period = (unit: Period["unit"], from: string, to = from): Period => ({ unit, from, to });
const today = period("day", "2026-11-12");
const yesterday = period("day", "2026-11-11");
const thisWeek = period("week", "2026-11-09", "2026-11-15");
const lastWeek = period("week", "2026-11-02", "2026-11-08");
const november = period("month", "2026-11-01", "2026-11-30");
const october = period("month", "2026-10-01", "2026-10-31");
const thisYear = period("year", "2026-01-01", "2026-12-31");

function question(about: QuestionPhrase["about"], extra: Partial<QuestionPhrase> = {}): QuestionPhrase {
  return { type: "question", about, subject: null, period: null, ...extra };
}

const food = { subject: "Еда", categoryId: "food" };
const taxi = { subject: "Такси", categoryId: "taxi" };
const cafe = { subject: "Кафе", categoryId: "cafe" };
const card = { subject: "Карта", accountId: "card" };

describe("questions", () => {
  it.each<Row>([
    ["сколько потратил", question("spent")],
    ["сколько я потратила вчера", question("spent", { period: yesterday })],
    ["Сколько мы потратили сегодня?", question("spent", { period: today })],
    ["сколько потратил на кофе в октябре", question("spent", { subject: "кофе", period: october })],
    ["сколько ушло на такси за неделю", question("spent", { ...taxi, period: thisWeek })],
    ["сколько потратил на еду за прошлую неделю", question("spent", { ...food, period: lastWeek })],
    ["траты на кафе за октябрь", question("spent", { ...cafe, period: october })],
    ["расходы за вчера?", question("spent", { period: yesterday })],
    ["расходы за месяц", question("spent", { period: november })],
    ["на что ушли деньги в октябре", question("spent", { period: october })],
    ["куда уходят деньги", question("spent")],
    ["сколько потратил за 7 дней", question("spent", { period: period("range", "2026-11-06", "2026-11-12") })],
    ["сколько потратил с 1 по 15 ноября", question("spent", { period: period("range", "2026-11-01", "2026-11-15") })],
    [
      "сколько потратил с 28 октября по 3 ноября",
      question("spent", { period: period("range", "2026-10-28", "2026-11-03") }),
    ],
    ["сколько ушло в декабре", question("spent", { period: period("month", "2025-12-01", "2025-12-31") })],
    ["сколько потратил в прошлом году", question("spent", { period: period("year", "2025-01-01", "2025-12-31") })],
    ["сколько потратил с карты", question("spent", { accountId: "card" })],
  ])("asks what was spent: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it.each<Row>([
    ["сколько заработал в этом году", question("received", { period: thisYear })],
    ["сколько пришло в ноябре", question("received", { period: november })],
    ["доходы за октябрь", question("received", { period: october })],
    ["сколько на карте", question("balance", card)],
    ["сколько денег на карте", question("balance", card)],
    ["сколько осталось на карте?", question("balance", card)],
    ["остаток на карте", question("balance", card)],
    ["сколько наличных", question("balance", { subject: "Наличные", accountId: "cash" })],
    ["сколько у меня денег", question("balance")],
    ["сколько осталось", question("balance")],
    ["сколько осталось на еду", question("limit", food)],
    ["сколько осталось лимита на еду", question("limit", food)],
    ["какой лимит на еду", question("limit", food)],
    ["лимит на еду", question("limit", food)],
  ])("asks about income, balances and limits: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });
});

describe("commands in words", () => {
  const command = (name: string, extra: object = {}) => ({ type: "command", name, ...extra });

  it.each([
    ["отмени", command("undo")],
    ["Отмена.", command("undo")],
    ["Отмени, пожалуйста!", command("undo")],
    ["удали последнее", command("undo")],
    ["убери последнюю запись", command("undo")],
    ["итоги", command("month", { period: november })],
    ["месяц", command("month", { period: november })],
    ["итоги за октябрь", command("month", { period: october })],
    ["октябрь", command("month", { period: october })],
    ["Октябрь?", command("month", { period: october })],
    ["прошлый месяц", command("month", { period: october })],
    ["сегодня", command("today", { period: today })],
    ["что сегодня", command("today", { period: today })],
    ["вчера", command("today", { period: yesterday })],
    ["покажи вчера", command("today", { period: yesterday })],
    ["неделя", command("week", { period: thisWeek })],
    ["прошлая неделя", command("week", { period: lastWeek })],
    ["итоги за неделю", command("week", { period: thisWeek })],
    ["последние", command("last")],
    ["история", command("last")],
    ["найди кофе", command("find", { query: "кофе" })],
    ["поиск кофе", command("find", { query: "кофе" })],
    ["счета", command("accounts")],
    ["остатки", command("accounts")],
    ["баланс", command("accounts")],
    ["покажи счета", command("accounts")],
    ["лимиты", command("limits")],
    ["бюджет", command("limits")],
    ["планы", command("plans")],
    ["ещё раз", command("repeat")],
    ["еще раз", command("repeat")],
    ["повтори", command("repeat")],
    ["то же самое", command("repeat")],
    ["напоминания", command("remind")],
    ["напоминай в 9 вечера", command("remind", { query: "9 вечера" })],
    ["напоминай в 9 часов вечера", command("remind", { query: "9 вечера" })],
    ["напоминай вечером в 9", command("remind", { query: "9 вечера" })],
    ["напоминай каждый вечер в 9", command("remind", { query: "9 вечера" })],
    ["напоминай по вечерам в 8", command("remind", { query: "8 вечера" })],
    ["напоминай в 8 вечером", command("remind", { query: "8 вечера" })],
    ["напоминай в 9 утра", command("remind", { query: "9 утра" })],
    ["пригласи", command("invite")],
    ["пригласить жену", command("invite")],
    ["добавить человека", command("invite")],
    ["экспорт", command("export")],
    ["выгрузка", command("export")],
    ["помощь", command("help")],
    ["что ты умеешь?", command("help")],
    ["Help", command("help")],
    ["приложение", command("app")],
    ["кнопки", command("quick")],
  ])("stands for a command: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it.each<Row>([
    ["привет", { type: "hello" }],
    ["Добрый день!", { type: "hello" }],
    ["Здравствуйте", { type: "hello" }],
    ["спасибо", { type: "thanks" }],
    ["Спасибо большое!", { type: "thanks" }],
    ["спс", { type: "thanks" }],
  ])("answers in kind: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it.each<Row>([
    ["помощь на дороге 3000", expense("помощь на дороге", 300_000)],
    ["последние билеты 3000", expense("последние билеты", 300_000)],
    ["приложение для спорта", draft("приложение для спорта")],
  ])("is not a command when it says more: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });
});

describe("a reply to a confirmation", () => {
  it.each<readonly [string, Correction]>([
    ["450", { amountMinor: 45_000 }],
    ["450 евро", { amountMinor: 45_000, currency: "EUR" }],
    ["нет, 450", { amountMinor: 45_000 }],
    ["было 450", { amountMinor: 45_000 }],
    ["не 350, а 450", { amountMinor: 45_000 }],
    ["450 вместо 350", { amountMinor: 45_000 }],
    ["исправь сумму на 450", { amountMinor: 45_000 }],
    ["12.50", { amountMinor: 1_250 }],
    ["в евро", { currency: "EUR" }],
    ["вчера", { occurredAt: on("2026-11-11") }],
    ["это было вчера", { occurredAt: on("2026-11-11") }],
    ["не вчера, а позавчера", { occurredAt: on("2026-11-10") }],
    ["5 ноября", { occurredAt: on("2026-11-05") }],
    ["с наличных", { accountId: "cash" }],
    ["наличные", { accountId: "cash" }],
    ["картой", { accountId: "card" }],
    ["еда", { categoryId: "food" }],
    ["категория еда", { categoryId: "food" }],
    ["поменяй категорию на еду", { categoryId: "food" }],
    ["#еда", { categoryName: "еда" }],
    ["это доход", { kind: "income" }],
    ["это расход", { kind: "expense" }],
    ["возврат", { kind: "refund" }],
    ["удали", { remove: true }],
    ["отмени", { remove: true }],
    ["ошибка, удали", { remove: true }],
    ["кофе с собой", { note: "кофе с собой" }],
    ["не кофе, а чай", { note: "чай" }],
    ["такси 500 вчера", { amountMinor: 50_000, occurredAt: on("2026-11-11"), categoryId: "taxi" }],
    ["450 с карты", { amountMinor: 45_000, accountId: "card" }],
    ["обед #еда", { note: "обед", categoryName: "еда" }],
  ])("changes only what it names: %s", (text, correction) => {
    expect(correct(text)).toEqual(correction);
  });

  it("says why it cannot be applied", () => {
    expect(correct("завтра")).toEqual({ unclear: "future_date" });
    expect(correct("50 крон")).toEqual({ unclear: "currency" });
    expect(correct("3.5055")).toEqual({ unclear: "bad_amount" });
  });

  it("leaves commands and empty replies alone", () => {
    for (const text of ["", "   ", "/start", "/undo 5"]) expect(correct(text)).toBeNull();
    expect(correct("да")).toEqual({});
  });
});

describe("a long message", () => {
  it.each([
    ["lines", "кофе 350\n"],
    ["a list", "кофе 350, "],
    ["words", "слово "],
    ["digits", "1"],
    ["grouped digits", "1 200 "],
    ["number words", "сто тысяч "],
    ["dates", "5.11 "],
    ["arithmetic", "1+"],
    ["brackets", "("],
    ["emoji", "👩‍👩‍👧"],
    ["words that take back", "нет а ой "],
    ["the same one", "нет "],
    ["corrections", "нет, кофе не 350, а 450 вчера, точнее 500\n"],
    ["everything at once", "вчера с карты на наличные 5000 руб, за кофе 3 x 450 и "],
  ])("is read quickly: %s", (_name, piece) => {
    expectQuick(() => {
      readMessage(filled(piece), CONTEXT);
      readCorrection(filled(piece), CONTEXT);
    });
  });
});
