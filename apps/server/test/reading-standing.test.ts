import { listRegularPaymentLines } from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { localDay } from "../src/days.js";
import type { Reading } from "../src/intents.js";
import { buttons, ledger, now, open, textOf } from "./chat.js";
import { CONTEXT, readAll } from "./language-context.js";
import { expectQuick, filled } from "./quick.js";

/**
 * Dates, limits, regular payments, expected income and things still ahead, as people write them.
 * Today is Thursday, 12 November 2026.
 */

const TODAY = "2026-11-12";

type Row = readonly [text: string, reading: string];

/** `expense 700 такси 2026-11-07`, `regular 45000 аренда 2026-12-05`: a day only when it is not today. */
function told(reading: Reading): string {
  switch (reading.type) {
    case "expense":
    case "income":
    case "refund": {
      const day = localDay(new Date(reading.occurredAt), CONTEXT.timeZone);
      const amount = "amountMissing" in reading ? ["?"] : [reading.amountMinor / 100, reading.currency ?? ""];
      return line(reading.type, ...amount, reading.note, day === TODAY ? "" : day);
    }
    case "plan":
    case "regular": {
      const { year, month } = reading.month;
      const day = [year, String(month).padStart(2, "0"), String(reading.dayOfMonth).padStart(2, "0")].join("-");
      const once = reading.type === "plan" && reading.once === true ? "once" : "";
      return line(reading.type, once, reading.amountMinor / 100, reading.name, day);
    }
    case "limit":
      return line("limit", reading.by ?? "", (reading.amountMinor ?? 0) / 100, reading.categoryName);
    case "unclear":
      return reading.reason;
    default:
      return reading.type;
  }
}

const line = (...parts: readonly (string | number)[]) => parts.filter((part) => part !== "").join(" ");
const tell = (text: string) => readAll(text).map(told).join(" | ");

describe("a day", () => {
  it.each<Row>([
    ["за субботу кино 1200", "expense 1200 кино 2026-11-07"],
    ["такси 700 за субботу", "expense 700 такси 2026-11-07"],
    ["за субботу: кофе 250, такси 700", "expense 250 кофе 2026-11-07 | expense 700 такси 2026-11-07"],
    ["обед 900 (пт)", "expense 900 обед 2026-11-06"],
    ["обед 900, пт", "expense 900 обед 2026-11-06"],
    ["в воскресение кино 1200", "expense 1200 кино 2026-11-08"],
    ["субота кино 1200", "expense 1200 кино 2026-11-07"],
    ["в ту пятницу бар 3400", "expense 3400 бар 2026-11-06"],
    ["в среду на прошлой неделе бар 3400", "expense 3400 бар 2026-11-04"],
    ["на прошлой неделе в среду бар 3400", "expense 3400 бар 2026-11-04"],
    ["5 числа прошлого месяца такси 700", "expense 700 такси 2026-10-05"],
    ["в прошлом месяце 5 числа такси 700", "expense 700 такси 2026-10-05"],
    ["5 ноября прошлого года такси 1200", "expense 1200 такси 2025-11-05"],
    ["дня два назад такси 700", "expense 700 такси 2026-11-10"],
    ["пятого такси 1200", "expense 1200 такси 2026-11-05"],
  ])("is named by its weekday, its number or how long ago it was: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it.each<Row>([
    ["в октябре аренда 45000 1-го", "expense 45000 аренда 2026-10-01"],
    ["аренда 45000 1-го в октябре", "expense 45000 аренда 2026-10-01"],
    [
      "в октябре аренда 45000 1-го, интернет 2500 5-го",
      "expense 45000 аренда 2026-10-01 | expense 2500 интернет 2026-10-05",
    ],
    ["октябрь: 5-го кофе 250, 6-го обед 900", "expense 250 кофе 2026-10-05 | expense 900 обед 2026-10-06"],
    ["октябрь аренда 45000 1-го", "expense 45000 аренда 2026-10-01"],
    ["октябрь аренда 45000", "expense 45000 октябрь аренда"],
    ["в декабре аренда 45000 1-го", "future_date"],
    ["зп 180000 в декабре 5-го", "plan once 180000 зп 2026-12-05"],
    // The month is of the holiday, not of the payment.
    ["отпуск в мае 50000 5-го", "expense 50000 отпуск в мае 2026-11-05"],
    ["в октябре такси 700 1-го, 5 ноября кофе 250", "expense 700 такси 2026-10-01 | expense 250 кофе 2026-11-05"],
  ])("belongs to the month said with it: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it.each<Row>([
    ["5.3 такси 1200", "expense 1200 такси 2026-03-05"],
    ["15/3 продукты 3400", "expense 3400 продукты 2026-03-15"],
    ["продукты 3400 (15.3)", "expense 3400 продукты 2026-03-15"],
    ["15.3: кофе 250, такси 700", "expense 250 кофе 2026-03-15 | expense 700 такси 2026-03-15"],
    ["15.3\nкофе 250\nтакси 700", "expense 250 кофе 2026-03-15 | expense 700 такси 2026-03-15"],
    ["такси 1200 дин 5.11", "expense 1200 RSD такси 2026-11-05"],
    ["такси 12 евро 5.11", "expense 12 EUR такси 2026-11-05"],
    ["такси 1.2к 5.11", "expense 1200 такси 2026-11-05"],
  ])("has a month of one digit and follows an amount with its currency: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it.each<Row>([
    ["кофе 3.5", "expense 3.5 кофе"],
    ["кофе 3.5 евро", "expense 3.5 EUR кофе"],
    ["молоко 1.5 л 200", "expense 200 молоко 1.5 л"],
    ["обед 12, кофе, 3.5", "expense 12 обед | expense 3.5 кофе"],
    ["подготовка к пятнице 500", "expense 500 подготовка к пятнице"],
    ["продукты к субботе 3400", "expense 3400 продукты к субботе"],
    ["ремонт до конца месяца 5000", "expense 5000 ремонт до конца месяца"],
  ])("is not made of a price, a measure or a purpose: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it.each<Row>([
    ["аренда 45000 1 декабря", "future_date"],
    ["25 ноября страховка 15000", "future_date"],
    ["20.11 такси 1200", "future_date"],
    ["20 ноября\nкино 1200\nбар 3400", "future_date | future_date"],
    ["подарок 3000 25 декабря", "future_date"],
    ["отель 28 декабря 16000", "future_date"],
    ["корпоратив 31 декабря взнос 5000", "future_date"],
    ["в декабре отель 16000 28-го", "future_date"],
    // With its year it is as it was said, and what has passed this year is nearer than the next one.
    ["подарок 3000 25 декабря 2025", "expense 3000 подарок 2025-12-25"],
    ["такси 1200 5 ноября", "expense 1200 такси 2026-11-05"],
    ["такси 1200 3 января", "expense 1200 такси 2026-01-03"],
    ["билет на концерт 25 декабря 3400", "expense 3400 билет на концерт 25 декабря"],
  ])("that is still to come is not last year's: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });
});

describe("payments that repeat", () => {
  it.each<Row>([
    ["аренда 45к каждое 5", "regular 45000 аренда 2026-12-05"],
    ["аренда 45000 каждого 5", "regular 45000 аренда 2026-12-05"],
    ["аренда 45000 по 5-м числам", "regular 45000 аренда 2026-12-05"],
    ["аренда 45000 каждый мес 5 числа", "regular 45000 аренда 2026-12-05"],
    ["аренда 45000 помесячно", "regular 45000 аренда 2026-11-12"],
    ["напоминание аренда 45000 5 числа", "regular 45000 аренда 2026-12-05"],
    ["напоминай об оплате интернета 2500 5 числа", "regular 2500 оплата интернета 2026-12-05"],
    ["напоминай платить 5000 за интернет", "regular 5000 интернет 2026-11-12"],
    ["напомни каждый месяц платить 2500 за интернет", "regular 2500 интернет 2026-11-12"],
    ["аренда 45000 каждый месяц пятого", "regular 45000 аренда 2026-12-05"],
    ["аренда 45000 каждый месяц с 1 по 5 число", "regular 45000 аренда 2026-12-05"],
    ["аренда 45000 каждый месяц в конце месяца", "regular 45000 аренда 2026-11-31"],
    ["аренда 45000 каждый месяц с декабря", "regular 45000 аренда 2026-12-01"],
    ["жду зп 180000 5-10 числа", "plan 180000 зп 2026-12-10"],
    ["жду 50000 к пятнице", "plan once 50000 доход 2026-11-13"],
    ["жду 50000 до конца месяца", "plan once 50000 доход 2026-11-31"],
  ])("say how often and on what day in many ways: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it.each<Row>([
    ["добавь аренду 45000 каждый месяц 5 числа", "regular 45000 аренда 2026-12-05"],
    ["создай регулярный платеж интернет 2500 15 числа", "regular 2500 интернет 2026-11-15"],
    ["поставь регулярный платеж за интернет 2500 15 числа", "regular 2500 интернет 2026-11-15"],
    ["платеж по кредиту 15000 каждый месяц 20 числа", "regular 15000 платеж по кредиту 2026-11-20"],
    ["каждый месяц надо отдавать аренду 65000 1-го", "regular 65000 аренда 2026-12-01"],
    ["каждый месяц оплачивать аренду 65000 1-го", "regular 65000 аренда 2026-12-01"],
    ["каждый месяц должен платить аренду 65000 1-го", "regular 65000 аренда 2026-12-01"],
    ["аренда каждый месяц 5 20 000", "regular 20000 аренда 2026-12-05"],
  ])("are named without the words of the command: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it.each([
    "зп 180000 5 и 20",
    "зп 5 и 20 числа по 90000",
    "зп 50000 каждый месяц 10-го и 25-го",
    "зп каждый месяц 5 и 20 100000",
    "каждый месяц 5 и 20 зп 100000",
    "интернет каждый месяц 5 и 20 2500",
    "зп каждый месяц 5, 20 100000",
    "зп каждый месяц 5/20 100000",
    "зп каждый месяц 5-20 100000",
    "зп каждый месяц 5 20 100000",
    "зп каждый месяц 5го, 20го 100000",
    "зп каждый месяц 5, 20 по 50000",
    "зп 5, 20 числа 100000",
  ])("have one day each: %s", (text) => {
    expect(tell(text)).toBe("two_days");
  });

  it.each<Row>([
    [
      "жду:\nзарплату 180000 5-го\nпремию 50000 25-го",
      "plan 180000 зарплата 2026-12-05 | plan once 50000 премия 2026-11-25",
    ],
    ["каждый месяц подписку 500 5-го", "regular 500 подписка 2026-12-05"],
    [
      "каждый месяц:\nподписку 500 5-го\nаренду 65000 1-го",
      "regular 500 подписка 2026-12-05 | regular 65000 аренда 2026-12-01",
    ],
    ["каждый месяц надо платить аренду 65000 1-го", "regular 65000 аренда 2026-12-01"],
    ["каждый месяц цветы маме 500 5-го", "regular 500 цветы маме 2026-12-05"],
    ["каждый месяц кино 500 5-го", "regular 500 кино 2026-12-05"],
  ])("are named in the first case: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  const both = "regular 45000 аренда 2026-12-05 | regular 2500 интернет 2026-11-15";
  it.each<Row>([
    ["регулярные платежи:\nаренда 45000 5 числа\nинтернет 2500 15 числа", both],
    ["каждый месяц:\nаренда 45000 5 числа\nинтернет 2500 15 числа", both],
    ["обязательные платежи: аренда 45000 5 числа, интернет 2500 15 числа", both],
    ["каждый месяц плачу:\nаренда 45000 5 числа\nинтернет 2500 15 числа", both],
    ["я плачу каждый месяц:\nаренда 45000 5 числа\nинтернет 2500 15 числа", both],
    ["каждый месяц списывают:\nаренда 45000 5 числа\nинтернет 2500 15 числа", both],
    ["каждый месяц нужно платить:\nаренда 45000 5 числа\nинтернет 2500 15 числа", both],
    ["плачу каждый месяц аренда 45000 5 числа, интернет 2500 15 числа", both],
    ["каждый месяц 5-го:\nаренда 45000\nинтернет 2500 15 числа", both],
    [
      "каждый месяц получаю:\nзарплата 120000 5 числа\nмама 5000 20 числа",
      "plan 120000 зарплата 2026-12-05 | plan 5000 мама 2026-11-20",
    ],
    [
      "мне каждый месяц приходит зарплата 120000 5 числа, аванс 60000 20 числа",
      "plan 120000 зарплата 2026-12-05 | plan 60000 аванс 2026-11-20",
    ],
    ["каждый месяц мама присылает 5000, папа 3000", "plan 5000 мама 2026-11-12 | plan 3000 папа 2026-11-12"],
    ["каждый месяц плачу маме 5000, папе 3000", "regular 5000 мама 2026-11-12 | regular 3000 папа 2026-11-12"],
    // What it says besides may change its meaning.
    ["каждый месяц Петя платит:\nинтернет 2500 5 числа", "not_understood"],
    ["каждый месяц трачу:\nпродукты 30000", "not_understood"],
    ["каждый месяц:\nвчера заплатил за интернет 2500", "expense 2500 интернет 2026-11-11"],
    [
      "интернет 2500, телефон 1200 каждый месяц 1 числа",
      "regular 2500 интернет 2026-12-01 | regular 1200 телефон 2026-12-01",
    ],
    ["жду аванс 60000 20 числа и зп 120000 5 числа", "plan 60000 аванс 2026-11-20 | plan 120000 зп 2026-12-05"],
    ["жду:\nаванс 60000 20 числа\nзп 120000 5 числа", "plan 60000 аванс 2026-11-20 | plan 120000 зп 2026-12-05"],
    ["Саша должен вернуть 5000, Петя 3000", "plan once 5000 Саша 2026-11-12 | plan once 3000 Петя 2026-11-12"],
    // A part of the list that goes its own way is left to it.
    ["жду зп 180000 5 числа, кофе 350", "plan 180000 зп 2026-12-05 | expense 350 кофе"],
    ["регулярные платежи:\nоплатил аренду 45000", "expense 45000 аренда"],
    ["подписки:\nнетфликс 999\nспотифай 500", "expense 999 нетфликс | expense 500 спотифай"],
    ["у меня каждый месяц аренда 45000 5 числа, интернет 2500 15 числа", both],
    ["каждое 5-е число аренда 45000, 15-го интернет 2500", both],
  ])("are set up by a whole list: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it.each<Row>([
    ["кредит 32000 каждое последнее число месяца", "regular 32000 кредит 2026-11-31"],
    ["кредит 32000 каждый последний день месяца", "regular 32000 кредит 2026-11-31"],
    ["каждую неделю репетитор 2500", "other_rhythm"],
    ["репетитор 2500 раз в неделю", "other_rhythm"],
    ["каждый вторник репетитор 2500, кофе 350", "other_rhythm | expense 350 кофе"],
    ["в этот вторник репетитор 2500", "expense 2500 репетитор 2026-11-10"],
  ])("keep a day of the month and no other rhythm: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it.each<Row>([
    ["оплатил ежемесячный платеж по кредиту 15000", "expense 15000 ежемесячный платеж по кредиту"],
    ["вчера ежемесячный платеж по кредиту 15000", "expense 15000 ежемесячный платеж по кредиту 2026-11-11"],
    ["автоплатеж за телефон 300 списали", "expense 300 автоплатеж за телефон"],
    ["получил ежемесячный бонус 5000", "income 5000 ежемесячный бонус"],
    ["план питания 3000", "expense 3000 план питания"],
    ["план тренировок 3000", "expense 3000 план тренировок"],
  ])("are not made of a payment that has happened: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });
});

describe("a plan to spend", () => {
  it.each<Row>([
    ["план на декабрь:\nпродукты 30000\nкафе 10000", "spending_plan | spending_plan"],
    ["план расходов на ноябрь 100000", "spending_plan"],
    ["расходы на декабрь:\nпродукты 30000", "spending_plan"],
    ["расходы на октябрь:\nпродукты 30000", "expense 30000 продукты 2026-10-31"],
    ["доходы на декабрь:\nзп 180000 5-го", "plan once 180000 зп 2026-12-05"],
    ["план трат 100000", "spending_plan"],
    ["план на кафе 10000", "spending_plan"],
    ["выделил на кафе 10000", "spending_plan"],
    ["запланирована покупка 45000", "not_yet"],
    ["запланировал отпуск 100000", "not_yet"],
    // Money to come is a plan, whatever else is a purchase.
    ["план зп 180000 5-го", "plan 180000 зп 2026-12-05"],
    ["план от мамы 5000", "plan 5000 от мамы 2026-11-12"],
    ["план доходов 200000", "plan 200000 доход 2026-11-12"],
    [
      "план на декабрь:\nзп 180000 5-го\nаванс 50000 20-го",
      "plan once 180000 зп 2026-12-05 | plan once 50000 аванс 2026-12-20",
    ],
    ["план питания 3000", "expense 3000 план питания"],
    ["выделил маме 5000", "expense 5000 выделил маме"],
    ["прогноз на декабрь:\nпродукты 30000\nкафе 10000", "spending_plan | spending_plan"],
    ["прогноз трат на декабрь:\nпродукты 30000", "spending_plan"],
    ["планы на декабрь: продукты 30000", "spending_plan"],
    ["план на месяц 100000", "spending_plan"],
    ["заложил на кафе 10000", "spending_plan"],
    // Without such a category it may be a payment as well.
    ["на учебники в месяц 20000", "spending_plan"],
    ["на продукты в месяц 20000", "limit 20000 Продукты"],
    ["в план 500", "expense 500 план"],
  ])("is written nowhere: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });
});

describe("a plan without its amount", () => {
  it.each<Row>([
    ["жду зарплату", "no_amount"],
    ["жду зарплату 25 ноября", "no_amount"],
    ["жду деньги", "no_amount"],
    ["скоро зарплата", "no_amount"],
    ["зп каждый месяц 5", "no_amount"],
    ["зп каждый месяц 5 180000", "plan 180000 зп 2026-12-05"],
    ["каждый месяц аренда 1-го", "no_amount"],
    ["аренда каждый месяц до 5", "no_amount"],
    ["аренда каждый месяц до 5 45000", "regular 45000 аренда 2026-12-05"],
    ["интернет каждый месяц 15 числа", "no_amount"],
    ["жду:\nзарплату\nпремию 50000 25-го", "no_amount | plan once 50000 премия 2026-11-25"],
    // Nothing is named, or nothing is expected.
    ["каждый месяц", "not_understood"],
    ["жду", "not_understood"],
    ["жду посылку", "not_understood"],
    ["айфон 15 90000", "expense 90000 айфон 15"],
  ])("is asked about: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });
});

describe("the reminder", () => {
  it.each<Row>([
    ["кофе 350\nнапоминай в 9 вечера", "expense 350 кофе | command"],
    ["напоминай в 9 вечера", "command"],
    ["кофе 350, напоминай в 9 вечера", "expense 350 кофе | command"],
    ["кофе 350 и напоминай в 9 вечера", "expense 350 кофе | command"],
    ["такси 700, напоминай вечером", "expense 700 такси | command"],
    ["напоминай вечером, такси 700", "command | expense 700 такси"],
    ["кофе 350\nвыключи напоминания", "expense 350 кофе | command"],
    // A payment has its day of the month.
    ["кофе 350\nнапоминай платить за интернет 2500 15 числа", "expense 350 кофе | regular 2500 интернет 2026-11-15"],
    ["напоминай 15 числа платить 2500 за интернет", "regular 2500 интернет 2026-11-15"],
  ])("is no payment: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });
});

describe("money others will bring", () => {
  it.each<Row>([
    ["Саша вернет 5000 в пятницу", "plan once 5000 Саша 2026-11-13"],
    ["мама пришлет 5000 в пятницу", "plan once 5000 мама 2026-11-13"],
    ["обещали вернуть 5000 в пятницу", "plan once 5000 доход 2026-11-13"],
    ["заказчик заплатит 50000 в понедельник", "plan once 50000 заказчик 2026-11-16"],
    ["премия 50000 в декабре", "plan once 50000 премия 2026-12-12"],
    ["мама присылает 5000 каждый месяц", "plan 5000 мама 2026-11-12"],
    ["за сдачу квартиры 40000 каждый месяц 1 числа", "plan 40000 сдача квартиры 2026-12-01"],
    ["Саша вернул 5000", "income 5000 Саша"],
    ["зп 180000 в октябре", "income 180000 зп 2026-10-31"],
    ["заработаю 50000", "plan once 50000 доход 2026-11-12"],
    ["буду получать 120000 каждый месяц", "plan 120000 доход 2026-11-12"],
    ["буду получать 120000 в месяц", "plan 120000 доход 2026-11-12"],
    ["буду получать стипендию 15000 каждый месяц", "plan 15000 стипендия 2026-11-12"],
    ["зарабатываю 120000 в месяц", "plan 120000 доход 2026-11-12"],
    ["хочу зарабатывать 200000 в месяц", "not_yet"],
    ["буду платить 5000 каждый месяц", "regular 5000 платёж 2026-11-12"],
    ["ужин 4500, Саша вернет 2000", "expense 4500 ужин | plan once 2000 Саша 2026-11-12"],
    // Said to be off, it is no plan.
    ["премии не будет 30000", "not_understood"],
    ["зп не придет 120000", "not_understood"],
    ["Петя не вернет 5000", "not_understood"],
    // And after pay the card holds this much.
    ["на карте 45000 после зарплаты", "balance"],
  ])("is expected: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  const pay = "plan 120000 зарплата 2026-12-05 | plan 60000 аванс 2026-11-20";
  it.each<Row>([
    ["планы:\nзарплата 120000 5 числа\nаванс 60000 20 числа", pay],
    ["планы: зарплата 120000 5 числа, аванс 60000 20 числа", pay],
    ["должны прийти:\nзарплата 120000 5 числа\nаванс 60000 20 числа", pay],
    ["скоро придут:\nзарплата 120000 5 числа\nаванс 60000 20 числа", pay],
    [
      "планы на декабрь:\nзарплата 120000 5 числа\nпремия 50000",
      "plan once 120000 зарплата 2026-12-05 | plan once 50000 премия 2026-12-12",
    ],
    ["мне должны вернуть:\nПетя 5000 5 числа", "plan once 5000 Петя 2026-12-05"],
    ["в планах:\nзарплата 120000 5 числа\nаванс 60000 20 числа", pay],
    ["в плане:\nзарплата 120000 5 числа\nаванс 60000 20 числа", pay],
    ["планы по доходам:\nзарплата 120000 5 числа\nаванс 60000 20 числа", pay],
    ["план доходов: зарплата 120000 5 числа, аванс 60000 20 числа", pay],
    ["в планах зарплата 120000 5 числа", "plan 120000 зарплата 2026-12-05"],
    ["должна прийти зарплата 120000 5-го", "plan 120000 зарплата 2026-12-05"],
    ["зарплата 120000 должна прийти 5-го", "plan 120000 зарплата 2026-12-05"],
    ["должен прийти аванс 60000 20-го", "plan 60000 аванс 2026-11-20"],
    // These numbers are days.
    ["аванс 20 числа, зарплата 5", "two_days"],
    ["мы должны вернуть:\nПете 5000", "not_understood"],
    ["обещали:\nПетя 5000", "not_understood"],
    ["пришло:\nзарплата 120000 5 числа", "income 120000 зарплата 2026-11-05"],
  ])("is expected by a whole list: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });
});

describe("what is still ahead", () => {
  it.each<Row>([
    ["куплю телефон 45000", "not_yet"],
    ["заплачу за интернет 2500", "not_yet"],
    ["заплатить интернет 2500 15 числа", "not_yet"],
    ["оплатить аренду 45000 до 20 числа", "not_yet"],
    ["отдать Саше 5000 в пятницу", "not_yet"],
    ["снять 5000", "not_yet"],
    ["муж заплатит за интернет 2500", "not_yet"],
    ["обещал вернуть Пете 5000", "not_yet"],
    ["надо купить хлеб 90, молоко 150", "not_yet | not_yet"],
    ["надо купить:\nхлеб 90\nмолоко 150", "not_yet | not_yet"],
    ["напомни завтра заплатить 5000 за интернет", "one_reminder"],
    ["напомни заплатить 2500 за интернет", "one_reminder"],
    ["к оплате:\nаренда 65000 1-го\nинтернет 2500 5-го", "not_yet | not_yet"],
    ["к уплате:\nаренда 65000\nинтернет 2500", "not_yet | not_yet"],
    ["к оплате аренда 65000 1-го", "not_yet"],
    // The day only says when it is due.
    ["надо заплатить:\nаренда 45000 5 числа\nинтернет 2500 10 числа", "not_yet | not_yet"],
    ["надо заплатить: аренда 45000 5 числа, интернет 2500 10 числа", "not_yet | not_yet"],
    ["надо заплатить аренда 45000 1-го, интернет 2500 5-го", "not_yet | not_yet"],
    ["не забыть заплатить:\nаренда 45000 5 числа", "not_yet"],
    ["предстоящие платежи:\nаренда 45000 5 числа", "not_yet"],
    ["запланировано:\nаренда 45000 5 числа", "not_yet"],
    ["запланированные траты:\nтелефон 45000", "not_yet"],
    ["планы:\nаренда 45000 5 числа", "spending_plan"],
    ["план на декабрь:\nпродукты 30000\nкафе 10000", "spending_plan | spending_plan"],
    ["план расходов на ноябрь 100000", "spending_plan"],
    ["план трат 100000", "spending_plan"],
    ["план на кафе 10000", "spending_plan"],
    ["выделил на кафе 10000", "spending_plan"],
    ["запланирована покупка 45000", "not_yet"],
    ["предстоящий отпуск 90000", "not_yet"],
  ])("is not written: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it.each<Row>([
    ["пришлось заплатить штраф 500", "expense 500 пришлось заплатить штраф"],
    ["дал Саше 500 купить хлеб", "expense 500 хлеб Саше"],
    ["забыл записать кофе 350", "expense 350 кофе"],
    ["купил:\nхлеб 90\nмолоко 150", "expense 90 хлеб | expense 150 молоко"],
    ["надо купить хлеб 90, вчера купил молоко 150", "not_yet | expense 150 молоко 2026-11-11"],
    ["надо заплатить:\nаренда 45000 5 числа\nвчера интернет 2500", "not_yet | expense 2500 интернет 2026-11-11"],
    ["надо заплатить:\nаренда 45000\nпотратил:\nкофе 350", "not_yet | expense 350 кофе"],
    ["купил билеты на предстоящий отпуск 30000", "expense 30000 билеты на предстоящий отпуск"],
    ["выделил время и сходил в кино 1200", "expense 1200 выделил время и сходил в кино"],
    ["мне выделили премию 5000", "income 5000 выделили премию"],
    ["план зп 120000 5 числа", "plan 120000 зп 2026-12-05"],
    ["план аренда 40000 5 числа", "plan 40000 аренда 2026-12-05"],
  ])("is told from what is done: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it.each<Row>([
    ["занял у Пети 5000, верну в пятницу", "income 5000 в долг у Пети"],
    ["взял в долг:\nПетя 5000\nКоля 3000", "income 5000 Петя | income 3000 Коля"],
    ["в долг взял:\nу Пети 5000\nу Коли 3000", "income 5000 у Пети | income 3000 у Коли"],
    ["одолжил у:\nПети 5000\nКоли 3000", "income 5000 Пети | income 3000 Коли"],
    ["дал в долг:\nПетя 5000\nКоля 3000", "expense 5000 Петя | expense 3000 Коля"],
    ["взяла у мамы 5000, отдам с зарплаты", "income 5000 в долг у мамы"],
    ["дал Пете 5000, вернет в пятницу", "expense 5000 Петя"],
    ["дал Пете 5000 он вернёт завтра", "expense 5000 Петя"],
    ["дал в долг Пете 5000, вернет 20 числа", "expense 5000 в долг Пете"],
    ["обед 900, Петя вернет половину", "expense 900 обед | no_amount"],
    ["обед 900, Петя вернет 450", "expense 900 обед | plan once 450 Петя 2026-11-12"],
    ["купил хлеб 90, надо еще молоко", "expense 90 хлеб"],
    ["купил хлеб 90, надо еще молоко 120", "expense 90 хлеб | not_yet"],
    ["зп пришла 100000, аванс придет 20-го", "income 100000 зп"],
    ["зп 100000, аванс придет 20-го", "income 100000 зп"],
    // Nothing of it has happened.
    ["верну Пете 5000 в пятницу", "not_yet"],
    ["отдам Пете 5000 завтра", "not_yet"],
    ["дам Пете 5000", "not_yet"],
    ["Петя вернет 5000 в пятницу", "plan once 5000 Петя 2026-11-13"],
    ["долг 900, Петя вернет", "plan once 900 долг, Петя 2026-11-12"],
    // Said before it, what is ahead hides nothing either.
    ["скоро отпуск, купил билеты 30000", "expense 30000 билеты"],
    ["скоро отпуск купил билеты 30000", "expense 30000 билеты"],
    ["скоро придут гости, продукты 5400", "expense 5400 продукты"],
    ["завтра зп, обед 900", "expense 900 обед"],
    ["скоро аванс, 50000", "plan 50000 аванс 2026-11-12"],
    ["скоро куплю телефон 45000", "not_yet"],
  ])("does not hide what has happened before it: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it.each<Row>([
    ["в субботу пойдем в кино 1200", "not_yet"],
    ["пойдем в субботу в кино 1200", "not_yet"],
    ["кино 1200, пойдем в субботу", "not_yet"],
    ["в пятницу пойду к стоматологу 7000", "not_yet"],
    ["в воскресенье поедем в икею 10000", "not_yet"],
    ["поеду в отпуск 100000", "not_yet"],
    ["скоро поедем в отпуск 100000", "not_yet"],
    ["схожу к врачу 2500", "not_yet"],
    ["сходить к врачу 2500", "not_yet"],
    ["пойду в бар 3000", "not_yet"],
    ["слетаем в Сочи 60000", "not_yet"],
    ["в субботу едем в икею 10000", "not_yet"],
    ["в субботу идем в кино 1200", "not_yet"],
    // On the way, or there already.
    ["едем на такси 700", "expense 700 едем на такси"],
    ["в субботу ходили в кино 1200", "expense 1200 ходили в кино 2026-11-07"],
    ["пришлось сходить к врачу 2500", "expense 2500 пришлось сходить к врачу"],
    // Something else was paid for.
    ["кофе 350, пойду домой", "expense 350 кофе"],
    ["кофе 350, в субботу пойдем в кино", "expense 350 кофе"],
    ["кофе 350, в субботу едем на дачу", "expense 350 кофе"],
    ["пойдем в кино, купил билеты 1200", "expense 1200 билеты"],
    ["в субботу едем на дачу, мясо 2000", "expense 2000 мясо"],
    // `еду` is food as well.
    ["в субботу на еду 3000", "expense 3000 еда 2026-11-07"],
    ["еду в субботу 3000", "expense 3000 еда 2026-11-07"],
    ["в субботу еду для кота 900", "expense 900 еду для кота 2026-11-07"],
  ])("may be a way somewhere: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it("is said once for a whole list, with how to go on", async () => {
    const { db, chat } = open();
    const [answer] = await chat.say("надо купить: хлеб 90, молоко 150");
    expect(textOf(answer)).toMatch(/^«надо купить: хлеб 90»\n«молоко 150»\n/);
    expect(textOf(answer).match(/Это ещё впереди/g)).toHaveLength(1);
    expect(ledger(db)).toEqual([]);
  });
});

describe("limits", () => {
  it.each<Row>([
    ["лимит на кафе теперь 15000", "limit 15000 Кафе"],
    ["лимит на кафе 10000 на ноябрь", "limit 10000 Кафе"],
    ["лимиты на ноябрь: продукты 30000, кафе 10000", "limit 30000 Продукты | limit 10000 Кафе"],
    ["подними лимит на кафе до 15000", "limit 15000 Кафе"],
    ["увеличь лимит на кафе на 5000", "limit more 5000 Кафе"],
    ["снизь лимит кафе на 2000", "limit less 2000 Кафе"],
    ["добавь 5000 к лимиту на кафе", "limit more 5000 Кафе"],
    ["поставь лимит на кафе на 5000", "limit 5000 Кафе"],
    // A change is about one limit.
    ["добавь 5000 к лимиту на кафе, такси 700", "limit more 5000 Кафе | expense 700 такси"],
    ["снизь лимит на кафе на 2000, такси 700", "limit less 2000 Кафе | expense 700 такси"],
    ["добавь 5000 к лимиту на кафе, 2000 на такси", "limit more 5000 Кафе | not_understood"],
    ["лимит на кафе 10000, такси 7000", "limit 10000 Кафе | limit 7000 Такси"],
    ["подними лимит на кафе до 25000, такси 700", "limit 25000 Кафе | expense 700 такси"],
    ["подними лимит на кафе до 25000. Такси 700", "limit 25000 Кафе | expense 700 Такси"],
    ["увеличь лимит на кафе на 5000, такси 700", "limit more 5000 Кафе | expense 700 такси"],
    ["уменьши лимит на кафе на 2000, такси 700", "limit less 2000 Кафе | expense 700 такси"],
    ["измени лимит на кафе на 25000, такси 700", "limit 25000 Кафе | expense 700 такси"],
    ["добавь 5000 к лимиту на кафе. такси 700", "limit more 5000 Кафе | expense 700 такси"],
    ["подними лимит на кафе до 15000, на такси до 7000", "limit 15000 Кафе | limit 7000 Такси"],
  ])("are set, raised and lowered: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it.each<Row>([
    ["лимит на категорию кафе 15000", "limit 15000 Кафе"],
    ["лимит на категорию продукты 30000", "limit 30000 Продукты"],
    ["лимит категория кафе 15000", "limit 15000 Кафе"],
    ["лимит по категории продукты 30000", "limit 30000 Продукты"],
    ["лимит для категории такси 5000", "limit 5000 Такси"],
    ["установи лимит 10000 на категорию кафе", "limit 10000 Кафе"],
    ["лимит на категорию «Кафе» 15000", "limit 15000 Кафе"],
    ["категория кафе лимит 15000", "limit 15000 Кафе"],
    ["увеличь лимит на категорию кафе на 5000", "limit more 5000 Кафе"],
    ["лимит на категорию кафе", "question"],
    // A new one is called by its name alone.
    ["лимит на категорию рыбалка 15000", "limit 15000 рыбалка"],
    ["лимит на категорию 15000", "no_category"],
  ])("name a category with or without the word: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it("are kept for the category that is there, not for a new one", async () => {
    const { chat } = open();
    await chat.say("лимит на кафе 10000");
    const [set] = await chat.say("лимит на категорию кафе 15000");
    expect(textOf(set)).not.toContain("Новая категория");
    await chat.say("кафе 900");
    const limits = textOf((await chat.say("/limits"))[0]).replace(/\s/g, " ");
    expect(limits).toContain("Кафе: осталось 14 100 из 15 000 RSD");
    expect(limits).not.toContain("атегорию");
  });

  it.each<Row>([
    ["поменяй лимит на кафе на 12000", "limit 12000 Кафе"],
    ["обнови лимит на кафе 12000", "limit 12000 Кафе"],
    ["лимит на кафе поменять на 12000", "limit 12000 Кафе"],
    ["ограничение на кафе поменяй на 12000", "limit 12000 Кафе"],
    ["лимит на кафе был 5000 стал 12000", "limit 12000 Кафе"],
    ["лимит на кафе не 5000, а 8000", "limit 8000 Кафе"],
    ["кафе до 10000 в месяц", "limit 10000 Кафе"],
    ["замени лимит на кафе на 12000", "limit 12000 Кафе"],
    ["смени лимит на кафе на 12000", "limit 12000 Кафе"],
    ["лимит кафе сменить на 12000", "limit 12000 Кафе"],
    ["давай лимит на кафе 12000", "limit 12000 Кафе"],
    ["переделай лимит на кафе на 12000", "limit 12000 Кафе"],
    ["лимит на кафе ставим 12000", "limit 12000 Кафе"],
    ["лимит на кафе мало, поставь 12000", "limit 12000 Кафе"],
    // What has happened to a limit sets none, and an order may lack its amount.
    ["лимит на кафе перерасход 500", "not_understood"],
    ["перебрал лимит на кафе на 500", "not_understood"],
    ["лимит на кафе остаток 500", "not_understood"],
    ["смени лимит на кафе", "no_amount"],
    ["лимит на кафе превышен на 500", "not_understood"],
    ["лимит на кафе был 5000", "not_understood"],
    ["потратил весь лимит 5000", "not_understood"],
    ["поменяй лимит на кафе", "no_amount"],
    ["лимит на кафе", "question"],
    ["поменял масло 6500", "expense 6500 поменял масло"],
  ])("are changed by any verb: %s", (text, reading) => {
    expect(tell(text)).toBe(reading);
  });

  it("change by an amount from what they are", async () => {
    const { chat } = open();
    const answers = async (text: string) => textOf((await chat.say(text))[0]).replace(/\s/g, " ");
    expect(await answers("увеличь лимит на кафе на 5000")).not.toContain("5 000");
    await chat.say("лимит на кафе 10000");
    const id = chat.nextId;
    expect(await answers("увеличь лимит на кафе на 5000")).toContain("15 000 RSD");
    const edited = await chat.edit(id, "увеличь лимит на кафе на 2000");
    expect(edited.map((call) => textOf(call).replace(/\s/g, " ")).join()).toContain("12 000 RSD");
    expect(await answers("снизь лимит на кафе на 2000")).toContain("10 000 RSD");
  });
});

describe("a payment made", () => {
  const RENT = "аренда 45000 каждый месяц 20 числа";

  /** A chat with one payment set up, and the state of its month. */
  async function paying(setUp: string) {
    const world = open();
    await world.chat.say(setUp);
    const status = (month = 11) =>
      listRegularPaymentLines(world.db, world.user.id, { year: 2026, month }).map((item) => item.status);
    return { ...world, status };
  }

  it.each([
    [RENT, "аренда 45000"],
    [RENT, "заплатил аренду за ноябрь 45000"],
    [RENT, "оплата аренды 45000"],
    [RENT, "аренда квартиры 45000"],
    [RENT, "перевел хозяйке за аренду 45000"],
    [RENT, "аренда 47000"],
    [RENT, "оплата аренды 60000"],
    ["кредит 15000 каждый месяц 20 числа", "платеж по кредиту 15000"],
    ["платеж по кредиту 15000 каждый месяц 20 числа", "погасил кредит 15000"],
    ["интернет 2500 каждый месяц 20 числа", "оплата интернета 2500"],
    ["создай регулярный платеж интернет 2500 15 числа", "интернет 2500"],
    ["подписка на нетфликс 999 каждый месяц 20 числа", "нетфликс 999"],
  ])("closes the month in ordinary words: %s, then %s", async (setUp, paid) => {
    const { chat, db, status } = await paying(setUp);
    expect(textOf((await chat.say(paid))[0])).toContain("за ноябрь отмечен");
    expect(status()).toEqual(["recorded"]);
    expect(ledger(db)).toHaveLength(1);
  });

  it.each([
    [RENT, "перевел хозяйке 45000", "аренда"],
    [RENT, "аренда машины 20000", "аренда"],
    [RENT, "аренда за октябрь 45000", "аренда"],
    ["интернет 2500 каждый месяц 20 числа", "вай фай 2500", "интернет"],
  ])("only may be it, and then is counted with a button: %s, then %s", async (setUp, paid, name) => {
    const { chat, db, status } = await paying(setUp);
    const [entry] = await chat.say(paid);
    expect(status()).toEqual(["due"]);
    const pressed = await chat.tap(entry, `Засчитать в платёж «${name}»`);
    expect(status()).toEqual(["recorded"]);
    expect(ledger(db)).toHaveLength(1);
    const redrawn = pressed.find((call) => call.method === "editMessageText");
    expect(buttons(redrawn).some(({ text }) => text.startsWith("Засчитать"))).toBe(false);
  });

  it.each([
    [RENT, "аренда машины 3000"],
    [RENT, "кофе 350"],
    [RENT, "аренда 400 евро"],
    ["кредит 15000 каждый месяц 20 числа", "кредитка 900"],
  ])("is not every expense: %s, then %s", async (setUp, paid) => {
    const { chat, status } = await paying(setUp);
    const [entry] = await chat.say(paid);
    expect(buttons(entry).some(({ text }) => text.startsWith("Засчитать"))).toBe(false);
    expect(status()).toEqual(["due"]);
  });

  it("closes the month it names", async () => {
    const { chat, status } = await paying(RENT);
    await chat.say("аренда за декабрь 45000");
    expect([status(), status(12)]).toEqual([["due"], ["recorded"]]);
    await chat.say("аренда 45000");
    expect([status(), status(12)]).toEqual([["recorded"], ["recorded"]]);
  });

  it("is due again when the entry turns out to be something else", async () => {
    const { chat, status } = await paying(RENT);
    const [entry] = await chat.say("аренда квартиры 45000");
    await chat.reply(entry, "диван");
    expect(status()).toEqual(["due"]);
    await chat.reply(entry, "аренда");
    expect(status()).toEqual(["recorded"]);
  });

  it("is not written twice when it was there before the payment was set up", async () => {
    const { db, chat, status } = await paying("кофе 350");
    await chat.say("аренда квартиры 45000");
    await chat.say(RENT);
    const [plans] = await chat.say("/plans");
    await chat.tap(plans, "Оплачено: аренда");
    expect(status()).toEqual(["recorded"]);
    expect(ledger(db)).toHaveLength(2);
  });

  it("is told and offered in a list as well", async () => {
    const { chat, status } = await paying(RENT);
    expect(textOf((await chat.say("аренда 45000, кофе 250"))[0])).toContain("Платёж «аренда» за ноябрь отмечен");
    await chat.say("интернет 2500 каждый месяц 20 числа");
    const [list] = await chat.say("вай фай 2500, такси 700");
    const [pressed] = await chat.tap(list, "Засчитать в платёж «интернет»");
    // The list stays, only the button goes.
    expect(pressed?.method).toBe("editMessageReplyMarkup");
    expect(buttons(pressed).map(({ text }) => text)).toEqual(["1", "2", "Отменить всё"]);
    expect(status()).toEqual(["recorded", "recorded"]);
  });

  it.each(["заплатил аренду", "аренда оплачена"])("offers the amount it knows: %s", async (text) => {
    const { chat, db, status } = await paying(RENT);
    const [question] = await chat.say(text);
    const [known] = buttons(question);
    expect(known?.text.replace(/\s/g, " ")).toBe("45 000 RSD");
    await chat.tap(question, known?.text ?? "");
    expect(ledger(db)).toHaveLength(1);
    expect(status()).toEqual(["recorded"]);
  });
});

describe("expected money that came", () => {
  it.each([
    ["жду возврат за куртку 5000 20 ноября", "вернули за куртку 5000", "Засчитать в план «возврат за ку…"],
    ["вернут 5000 за куртку 20 ноября", "возврат куртка 5000", "Засчитать в план «куртка»"],
  ])("may be a refund: %s, then %s", async (setUp, came, label) => {
    const { chat, db } = open();
    await chat.say(setUp);
    const [entry] = await chat.say(came);
    await chat.tap(entry, label);
    const [plans] = await chat.say("/plans");
    expect(buttons(plans).some(({ text }) => text.startsWith("Пришло"))).toBe(false);
    expect(ledger(db)).toEqual(["refund 5000 RSD куртка @Дебетовая"]);
  });

  it("closes with the refund already written, not with a second one", async () => {
    const { chat, db } = open();
    await chat.say("жду возврат за куртку 5000 20 ноября");
    await chat.say("вернули за куртку 5000");
    const [plans] = await chat.say("/plans");
    const came = buttons(plans).find(({ text }) => text.startsWith("Пришло"));
    await chat.tap(plans, came?.text ?? "");
    expect(ledger(db)).toEqual(["refund 5000 RSD куртка @Дебетовая"]);
  });

  it("is offered in a list, and its amount when only the name is said", async () => {
    const { chat } = open();
    await chat.say("жду зп 180000 12 числа");
    const [question] = await chat.say("пришла зп");
    expect(buttons(question)[0]?.text.replace(/\s/g, " ")).toBe("180 000 RSD");
    const [list] = await chat.say("зп пришла 180000, кофе 250");
    await chat.tap(list, "Засчитать в план «зп»");
    const [entry] = await chat.say("зп 180000");
    expect(buttons(entry).some(({ text }) => text.startsWith("Засчитать"))).toBe(false);
  });
});

it("reads a message of 4000 characters at once", () => {
  for (const part of [
    "аренда 45000 каждый месяц 5 числа, ",
    "надо купить хлеб 90 в среду на прошлой неделе и ",
    "зп 5 и 20 числа прошлого месяца ",
  ]) {
    expectQuick(() => readAll(filled(part)));
  }
  expect(localDay(now, CONTEXT.timeZone)).toBe(TODAY);
});
