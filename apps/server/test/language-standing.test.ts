import { describe, expect, it } from "vitest";

import type { LimitPhrase, PlanPhrase, Reading, RegularPhrase } from "../src/intents.js";
import { CONTEXT, draft, expense, read, readAll } from "./language-context.js";

type Row = readonly [text: string, reading: Reading];

const month = (year: number, month: number) => ({ year, month });
const november = month(2026, 11);
const december = month(2026, 12);

function plan(
  name: string,
  amountMinor: number,
  dayOfMonth: number,
  month: PlanPhrase["month"],
  extra: Partial<PlanPhrase> = {},
): PlanPhrase {
  return { type: "plan", name, amountMinor, currency: null, dayOfMonth, month, ...extra };
}

function regular(
  name: string,
  amountMinor: number,
  dayOfMonth: number,
  month: RegularPhrase["month"],
  extra: Partial<RegularPhrase> = {},
): RegularPhrase {
  return { type: "regular", name, amountMinor, currency: null, dayOfMonth, month, categoryName: null, ...extra };
}

describe("expected income", () => {
  it.each<Row>([
    ["план зп 180000 5", plan("зп", 18_000_000, 5, december)],
    ["план зп 180000 25", plan("зп", 18_000_000, 25, november)],
    ["план зп 180000 12", plan("зп", 18_000_000, 12, november)],
    ["план 5 зп 180000", plan("зп", 18_000_000, 5, december)],
    ["план зарплата 180к 5-го числа", plan("зарплата", 18_000_000, 5, december)],
    ["план зп 1500 eur 5", plan("зп", 150_000, 5, december, { currency: "EUR" })],
    ["план зп 1500 на евро 5", plan("зп", 150_000, 5, december, { accountId: "euro" })],
    ["жду зп 180000 5-го", plan("зп", 18_000_000, 5, december)],
    ["5-го придёт зарплата 180000", plan("зарплата", 18_000_000, 5, december)],
    ["зп будет 5-го 180000", plan("зп", 18_000_000, 5, december)],
    ["каждый месяц 5-го приходит зп 180000", plan("зп", 18_000_000, 5, december)],
    ["зп 180000 каждое 5-е", plan("зп", 18_000_000, 5, december)],
    ["зп 180к по 5 числам", plan("зп", 18_000_000, 5, december)],
    ["зарплата 180000 5-го числа каждого месяца", plan("зарплата", 18_000_000, 5, december)],
    ["ежемесячно пенсия 30000 10", plan("пенсия", 3_000_000, 10, december)],
  ])("repeats every month from the first day that has not passed: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it.each<Row>([
    ["10 декабря должны прислать 50000 от заказчика", plan("от заказчика", 5_000_000, 10, december, { once: true })],
    ["план премия 50000 10 января", plan("премия", 5_000_000, 10, month(2027, 1), { once: true })],
    ["ожидаю премию 30000 20 ноября", plan("премия", 3_000_000, 20, november, { once: true })],
    ["ожидается доход 5000 25.12", plan("доход", 500_000, 25, december, { once: true })],
    ["завтра придёт 5000", plan("доход", 500_000, 13, november, { once: true })],
    ["в пятницу вернут 5000", plan("доход", 500_000, 13, november, { once: true })],
    ["Петя должен вернуть 5000 15 декабря", plan("Петя", 500_000, 15, december, { once: true })],
    ["жду 5000 от Пети", plan("от Пети", 500_000, 12, november, { once: true })],
  ])("comes once when the text names one day: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it("refuses a day no month has", () => {
    expect(read("план зп 180000 32")).toMatchObject({ type: "unclear" });
    expect(read("план зп 180000 0")).toMatchObject({ type: "unclear" });
  });
});

describe("regular expenses", () => {
  it.each<Row>([
    ["каждый месяц аренда 65000 1-го", regular("аренда", 6_500_000, 1, december)],
    ["аренда 65000 каждый месяц 1 числа", regular("аренда", 6_500_000, 1, december)],
    ["1-го числа каждого месяца аренда 65000", regular("аренда", 6_500_000, 1, december)],
    ["каждого 1-го числа плачу 65000 за квартиру", regular("квартира", 6_500_000, 1, december)],
    ["ежемесячно интернет 3000 15", regular("интернет", 300_000, 15, november)],
    ["каждый месяц плачу за интернет 3000 5-го", regular("интернет", 300_000, 5, december)],
    ["регулярно интернет 3000", regular("интернет", 300_000, 12, november)],
    ["интернет 3000 раз в месяц", regular("интернет", 300_000, 12, november)],
    ["интернет 3000 в месяц", regular("интернет", 300_000, 12, november)],
    ["кредит 20000 каждого 25 числа", regular("кредит", 2_000_000, 25, november)],
    ["подписка netflix 10 eur каждое 5-е число", regular("подписка netflix", 1_000, 5, december, { currency: "EUR" })],
    ["спортзал 5000 каждый месяц с карты 10-го", regular("спортзал", 500_000, 10, december, { accountId: "card" })],
    ["аренда 65000 каждый месяц 1 #дом", regular("аренда", 6_500_000, 1, december, { categoryName: "дом" })],
    ["еда 30000 каждый месяц 1", regular("еда", 3_000_000, 1, december, { categoryId: "food" })],
    ["каждый месяц перевод маме 5000 1-го", regular("перевод маме", 500_000, 1, december)],
  ])("reads the day and the first month: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it("reads a list of them", () => {
    expect(readAll("каждый месяц зп 180000 и аренда 65000")).toEqual([
      plan("зп", 18_000_000, 12, november),
      regular("аренда", 6_500_000, 12, november),
    ]);
  });

  it("does not promise a rhythm it cannot keep", () => {
    for (const text of ["каждую неделю кофе 350", "каждый день кофе 350"]) {
      expect(read(text)).toEqual({ type: "unclear", reason: "other_rhythm" });
    }
  });

  it("keeps an ordinary payment for a month", () => {
    expect(read("проездной на месяц 3000")).toEqual(expense("проездной на месяц", 300_000));
  });
});

describe("limits", () => {
  const food = (amountMinor: number | null, currency: string | null = null): LimitPhrase => ({
    type: "limit",
    categoryName: "Еда",
    categoryId: "food",
    amountMinor,
    currency,
  });

  it.each<Row>([
    ["лимит еда 30000", food(3_000_000)],
    ["лимит: еда 30000", food(3_000_000)],
    ["лимит #еда 30000", food(3_000_000)],
    ["еда лимит 30000", food(3_000_000)],
    ["лимит на еду 30 тысяч", food(3_000_000)],
    ["лимит на еду 30000 в месяц", food(3_000_000)],
    ["поставь лимит 30000 на еду", food(3_000_000)],
    ["не больше 30000 на еду в месяц", food(3_000_000)],
    ["на еду не больше 30000", food(3_000_000)],
    ["бюджет на еду 300 eur", food(30_000, "EUR")],
    ["лимит еда 0", food(null)],
    ["лимит еда нет", food(null)],
    ["убери лимит на еду", food(null)],
    ["удали лимит еда", food(null)],
    ["сними лимит с еды", food(null)],
    ["без лимита на еду", food(null)],
  ])("sets and removes a limit: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it("keeps the name of a category that does not exist yet", () => {
    expect(read("лимит на кофе 5000")).toEqual({
      type: "limit",
      categoryName: "кофе",
      amountMinor: 500_000,
      currency: null,
    });
  });
});

describe("balances", () => {
  const balance = (accountName: string, accountId: string, amountMinor: number, currency: string | null = null) =>
    ({ type: "balance", accountName, accountId, amountMinor, currency }) as const;

  it.each<Row>([
    ["остаток наличные 5000", balance("Наличные", "cash", 500_000)],
    ["наличных осталось 5000", balance("Наличные", "cash", 500_000)],
    ["баланс наличные 0", balance("Наличные", "cash", 0)],
    ["баланс карта 53200", balance("Карта", "card", 5_320_000)],
    ["баланс карта 53200 rsd", balance("Карта", "card", 5_320_000, "RSD")],
    ["баланс карта -500", balance("Карта", "card", -50_000)],
    ["баланс карта минус 500", balance("Карта", "card", -50_000)],
    ["на карте 12000", balance("Карта", "card", 1_200_000)],
    ["на карте сейчас 12000", balance("Карта", "card", 1_200_000)],
    ["у меня на карте 12000", balance("Карта", "card", 1_200_000)],
    ["на карте осталось 12 000,50", balance("Карта", "card", 1_200_050)],
    ["осталось 5000 на карте", balance("Карта", "card", 500_000)],
    ["на сберегательном счёте 100000", balance("Сберегательный счёт", "savings", 10_000_000)],
    ["баланс евро 500", balance("Евро", "euro", 50_000)],
  ])("sets what an account holds: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it("needs an account for a purse and a minus only for a balance", () => {
    // Nameless, so the bot asks which account it is.
    expect(read("в кошельке осталось 5000")).toMatchObject({ type: "balance", accountName: "", amountMinor: 500_000 });
    const accounts = [{ id: "purse", name: "Кошелёк", currency: "RSD" }];
    expect(read("в кошельке осталось 5000", { ...CONTEXT, accounts })).toEqual(balance("Кошелёк", "purse", 500_000));
    expect(read("баланс виза 5000")).toMatchObject({ type: "balance", accountName: "виза", amountMinor: 500_000 });
  });

  it("tells a balance from a transfer by the grammatical case", () => {
    expect(read("на карту 5000")).toMatchObject({ type: "transfer", destinationId: "card" });
    expect(read("карта")).toEqual(draft("карта"));
  });
});
