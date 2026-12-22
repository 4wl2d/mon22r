import { describe, expect, it } from "vitest";

import type { Reading } from "../src/intents.js";
import { readMessage } from "../src/phrases.js";
import { CONTEXT, expense, income, on, read, readAll, transfer } from "./language-context.js";

type Row = readonly [text: string, reading: Reading];

const toCash = { destinationText: "Наличные", destinationId: "cash" };
const toCard = { destinationText: "Карта", destinationId: "card" };
const fromCard = { sourceName: "Карта", sourceId: "card" };
const fromCash = { sourceName: "Наличные", sourceId: "cash" };
const fromEuro = { sourceName: "Евро", sourceId: "euro" };
const toEuro = { destinationText: "Евро", destinationId: "euro" };

describe("transfers between own accounts", () => {
  it.each<Row>([
    ["перевод 5000 на наличные", transfer(500_000, toCash)],
    ["перевёл себе на наличные 5000", transfer(500_000, toCash)],
    ["перевел 5000 с карты на наличные", transfer(500_000, { ...fromCard, ...toCash })],
    ["переведи 5000 с карты на наличные", transfer(500_000, { ...fromCard, ...toCash })],
    ["с карты на наличные 5000", transfer(500_000, { ...fromCard, ...toCash })],
    ["с карты 5000 на наличные", transfer(500_000, { ...fromCard, ...toCash })],
    ["5000 с карты на наличку", transfer(500_000, { ...fromCard, ...toCash })],
    ["карта → наличные 5000", transfer(500_000, { ...fromCard, ...toCash })],
    ["карта -> наличные 5000", transfer(500_000, { ...fromCard, ...toCash })],
    ["5000 карта → наличные", transfer(500_000, { ...fromCard, ...toCash })],
    ["с карты личной на наличные 5000", transfer(500_000, { ...fromCard, ...toCash })],
    ["с кредитки на наличные 5000", transfer(500_000, { ...toCash, sourceName: "кредитки" })],
    ["перевод с наличных на карту 5000", transfer(500_000, { ...fromCash, ...toCard })],
    ["перевод 5000 с наличные на карта", transfer(500_000, { ...fromCash, ...toCard })],
    ["перекинул 5000 на евро", transfer(500_000, toEuro)],
    ["скинул на карту 5000", transfer(500_000, toCard)],
    ["5000 на карту", transfer(500_000, toCard)],
    ["пополнил карту на 5000", transfer(500_000, toCard)],
    ["пополнение карты 5000", transfer(500_000, toCard)],
    ["положил 5000 на карту", transfer(500_000, { ...fromCash, ...toCard })],
    ["внёс 5000 на карту", transfer(500_000, { ...fromCash, ...toCard })],
    [
      "отложил 5000 на сберегательный счет",
      transfer(500_000, { destinationText: "Сберегательный счёт", destinationId: "savings" }),
    ],
    [
      "перевод с карты на наличные 5000 вчера",
      transfer(500_000, { ...fromCard, ...toCash, dated: true, occurredAt: on("2026-11-11") }),
    ],
  ])("reads any order of the words: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it.each<Row>([
    ["снял 5000", transfer(500_000, toCash)],
    ["снял 5к", transfer(500_000, toCash)],
    ["снял деньги 5000", transfer(500_000, toCash)],
    ["снял наличные 5000", transfer(500_000, toCash)],
    ["снял в банкомате 5000", transfer(500_000, toCash)],
    ["сняла с карты 5000", transfer(500_000, { ...fromCard, ...toCash })],
    ["снял 5000 с карты", transfer(500_000, { ...fromCard, ...toCash })],
    ["снял с карты 5000 наличными", transfer(500_000, { ...fromCard, ...toCash })],
    ["снял 5000 рублей", transfer(500_000, { ...toCash, currency: "RUB" })],
    ["вчера снял 5000", transfer(500_000, { ...toCash, dated: true, occurredAt: on("2026-11-11") })],
  ])("takes a withdrawal to cash: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it.each<Row>([
    [
      "обменял 500 евро на 58600 динар",
      transfer(50_000, {
        ...fromEuro,
        currency: "EUR",
        destinationText: "",
        arrival: { amountMinor: 5_860_000, currency: "RSD" },
      }),
    ],
    [
      "поменял 500 евро 58600 динар",
      transfer(50_000, {
        ...fromEuro,
        currency: "EUR",
        destinationText: "",
        arrival: { amountMinor: 5_860_000, currency: "RSD" },
      }),
    ],
    [
      "обмен 500 евро на 58600",
      transfer(50_000, {
        ...fromEuro,
        currency: "EUR",
        destinationText: "",
        arrival: { amountMinor: 5_860_000, currency: null },
      }),
    ],
    [
      "обменял 500 евро на динары 58600",
      transfer(50_000, {
        ...fromEuro,
        currency: "EUR",
        destinationText: "",
        arrival: { amountMinor: 5_860_000, currency: "RSD" },
      }),
    ],
    [
      "продал 100 евро за 11700 динар",
      transfer(10_000, {
        ...fromEuro,
        currency: "EUR",
        destinationText: "",
        arrival: { amountMinor: 1_170_000, currency: "RSD" },
      }),
    ],
    [
      "купил 100 евро за 11700 динар",
      transfer(1_170_000, { ...toEuro, currency: "RSD", arrival: { amountMinor: 10_000, currency: "EUR" } }),
    ],
    [
      "обменял 11700 динар на 100 евро",
      transfer(1_170_000, { ...toEuro, currency: "RSD", arrival: { amountMinor: 10_000, currency: "EUR" } }),
    ],
    [
      "перевод 500 eur с евро на карта 58600",
      transfer(50_000, {
        ...fromEuro,
        ...toCard,
        currency: "EUR",
        arrival: { amountMinor: 5_860_000, currency: null },
      }),
    ],
    [
      "перевёл 11700 с карты на евро 100 евро",
      transfer(1_170_000, { ...fromCard, ...toEuro, arrival: { amountMinor: 10_000, currency: "EUR" } }),
    ],
  ])("keeps both amounts of an exchange: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it("takes a purchase of money for an exchange even without an account for it", () => {
    const arrival = { amountMinor: 10_000, currency: "USD" };
    const reading = transfer(1_100_000, { destinationText: "", arrival });
    expect(read("купил 100 долларов за 11000")).toEqual(reading);
  });

  it("does not take a purchase for an exchange", () => {
    expect(read("с карты 5000 на бензин")).toEqual(expense("бензин", 500_000, { accountId: "card" }));
    expect(read("купил 2 сома за 900")).not.toMatchObject({ type: "transfer" });
    expect(read("купил евробилет за 900")).toEqual(expense("евробилет", 90_000));
  });

  it("keeps the name of an account it does not know", () => {
    const withoutAccounts = { ...CONTEXT, accounts: [] };
    expect(read("перевод 500 rsd на wise", withoutAccounts)).toEqual(
      transfer(50_000, { currency: "RSD", destinationText: "wise" }),
    );
    expect(read("снял 5000", withoutAccounts)).toEqual(transfer(500_000, { destinationText: "наличные" }));
    expect(read("перевёл 5000 на вклад")).toEqual(transfer(500_000, { destinationText: "вклад" }));
  });

  it("leaves two equally likely accounts to the caller", () => {
    const accounts = [
      { id: "own", name: "Карта личная", currency: "RSD" },
      { id: "shared", name: "Карта общая", currency: "RSD" },
      { id: "euro", name: "Карта евро", currency: "EUR" },
    ];
    const readWith = (text: string) => read(text, { ...CONTEXT, accounts });
    expect(readWith("перевод 5000 с личной на общую")).toMatchObject({ sourceId: "own", destinationId: "shared" });
    expect(readWith("перевод 5000 с карты личной на карту общую")).toMatchObject({
      sourceId: "own",
      destinationId: "shared",
    });
    expect(readWith("перевод 100 евро на карту")).toMatchObject({ destinationId: "euro" });
    const open = readWith("перевод 5000 на карту");
    expect(open).toMatchObject({ type: "transfer", destinationText: "Карта" });
    expect(open).not.toHaveProperty("destinationId");
  });

  it.each<Row>([
    ["перевёл маме 5000", expense("перевод маме", 500_000)],
    ["перевод маме 5000", expense("перевод маме", 500_000)],
    ["перевод Пете 3000", expense("перевод Пете", 300_000)],
    ["перевёл 3000 Пете", expense("перевод Пете", 300_000)],
    ["скинула Ане 500", expense("перевод Ане", 50_000)],
    ["скинул Ане 500 за пиццу", expense("перевод Ане за пиццу", 50_000)],
    ["отправил брату 5000", expense("перевод брату", 500_000)],
    ["перевёл маме 5000 с карты", expense("перевод маме", 500_000, { accountId: "card" })],
    ["перевёл за квартиру 65000", expense("квартира", 6_500_000)],
    ["мама перевела 5000", income("мама", 500_000)],
  ])("takes money sent to a person for an expense: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it("asks when an arriving amount or the amount itself cannot be read", () => {
    expect(read("купил 100 евро")).toEqual({ type: "unclear", reason: "no_price" });
    expect(read("обменял евро на динары 11700")).toEqual({ type: "unclear", reason: "bad_exchange" });
    expect(read("обменял 500 динар")).toEqual({ type: "unclear", reason: "bad_exchange" });
    expect(read("перевод 0 на наличные")).toEqual({ type: "unclear", reason: "bad_amount" });
    expect(read("завтра перевод 5000 на наличные")).toEqual({ type: "unclear", reason: "future_date" });
  });
});

describe("several entries in one message", () => {
  const coffee = expense("кофе", 35_000);
  const bun = expense("булка", 12_000);
  const taxi = expense("такси", 90_000, { categoryId: "taxi" });

  it.each<readonly [string, readonly Reading[]]>([
    ["кофе 350\nбулка 120\nтакси 900", [coffee, bun, taxi]],
    ["кофе 350\r\n\r\nтакси 900\n", [coffee, taxi]],
    ["кофе 350; булка 120; такси 900", [coffee, bun, taxi]],
    ["кофе 350, булка 120, такси 900", [coffee, bun, taxi]],
    ["кофе 350,булка 120", [coffee, bun]],
    ["кофе 350 и булка 120", [coffee, bun]],
    ["кофе 350, булка 120 и такси 900", [coffee, bun, taxi]],
    ["кофе 350. Такси 900", [coffee, { ...taxi, note: "Такси" }]],
    ["кофе 350 булка 120 такси 900", [coffee, bun, taxi]],
    ["350 кофе, 120 булка", [coffee, bun]],
    ["купил кофе за 350 и булку за 120", [coffee, bun]],
    ["- кофе 350\n- булка 120", [coffee, bun]],
    ["1. кофе 350\n2. булка 120", [coffee, bun]],
    ["1) кофе 350\n2) булка 120", [coffee, bun]],
    ["• кофе 350\n• булка 120", [coffee, bun]],
    ["привет\nкофе 350\nбулка 120\nспасибо", [coffee, bun]],
    ["кофе 350\nбулка 120\nитого 470", [coffee, bun]],
    ["кофе 350, булка 120 = 470", [coffee, bun]],
    ["кофе\n350", [coffee]],
    ["снял 5000, кофе 350", [transfer(500_000, toCash), coffee]],
    ["Продукты:\nкофе 350\nбулка 120", [coffee, bun].map((entry) => ({ ...entry, categoryId: "groceries" }))],
  ])("reads each of them: %s", (text, readings) => {
    expect(readAll(text)).toEqual(readings);
  });

  it.each<readonly [string, string, readonly string[]]>([
    ["вчера:\nкофе 350\nтакси 900", "2026-11-11", ["кофе", "такси"]],
    ["вчера\nкофе 350\nтакси 900", "2026-11-11", ["кофе", "такси"]],
    ["5 ноября:\n- кофе 350\n- такси 900", "2026-11-05", ["кофе", "такси"]],
    ["5.11\nкофе 350\nтакси 900", "2026-11-05", ["кофе", "такси"]],
    ["вчера кофе 350, такси 900", "2026-11-11", ["кофе", "такси"]],
    ["вчера: кофе 350, такси 900", "2026-11-11", ["кофе", "такси"]],
    ["вчера потратил 350 на кофе и 900 на такси", "2026-11-11", ["кофе", "такси"]],
    ["кофе 350, такси 900, вчера", "2026-11-11", ["кофе", "такси"]],
    ["2 дня назад: кофе 350, такси 900", "2026-11-10", ["кофе", "такси"]],
  ])("applies a shared day: %s", (text, day, notes) => {
    const readings = readAll(text);
    expect(readings).toMatchObject(notes.map((note) => ({ note, occurredAt: on(day), dated: true })));
  });

  it("changes the day at the next heading and lets an entry name its own", () => {
    expect(readAll("вчера:\nкофе 350\nсегодня:\nбулка 120\nтакси 900 5.11")).toMatchObject([
      { note: "кофе", occurredAt: on("2026-11-11") },
      { note: "булка", occurredAt: on("2026-11-12") },
      { note: "такси", occurredAt: on("2026-11-05") },
    ]);
  });

  it.each<Row>([
    ["кофе, булка 470", expense("кофе, булка", 47_000)],
    ["кофе и булка 470", expense("кофе и булка", 47_000)],
    ["кофе + булка 470", expense("кофе + булка", 47_000)],
    ["магазин 2300 (хлеб, молоко, сыр)", expense("магазин (хлеб, молоко, сыр)", 230_000)],
    ["магазин: хлеб, молоко, сыр 2300", expense("магазин: хлеб, молоко, сыр", 230_000)],
    ["2 кофе, 3 булки 900", expense("2 кофе, 3 булки", 90_000)],
    ["iphone 15 и чехол 90000", expense("iphone 15 и чехол", 9_000_000)],
    ["обед 12,50", expense("обед", 1_250)],
    ["обед 1 250,50", expense("обед", 125_050)],
  ])("does not cut one purchase: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it("keeps the text each entry came from", () => {
    const items = readMessage("- кофе 350, булка 120\nтакси 900", CONTEXT);
    expect(items.map((item) => item.source)).toEqual(["кофе 350", "булка 120", "такси 900"]);
  });

  it("reads good entries around one that is unclear", () => {
    expect(readAll("кофе 350\nбулка 0\nтакси 900")).toEqual([coffee, { type: "unclear", reason: "bad_amount" }, taxi]);
  });

  it("leaves nothing out of a list as long as a message can be", () => {
    expect(readAll("кофе 350\n".repeat(400))).toHaveLength(400);
    expect(readAll("кофе 350, ".repeat(400))).toHaveLength(400);
  });
});

describe("bank messages", () => {
  const rsd = { currency: "RSD" };
  const rub = { currency: "RUB" };

  it.each<Row>([
    ["Покупка 1 250,00 RSD MAXI 123 Карта *1234. Баланс: 53 200,00 RSD", expense("MAXI", 125_000, rsd)],
    ["Покупка 1 250,00 RSD\nMAXI 123\nКарта *1234\nБаланс: 53 200,00 RSD", expense("MAXI", 125_000, rsd)],
    ["Списание 350р. Кофейня. Доступно 12 000р", expense("Кофейня", 35_000, rub)],
    ["Pokupka 350.00RSD MAXI. Dostupno 1200.00RSD", expense("MAXI", 35_000, rsd)],
    ["Kupovina 1.250,00 RSD MAXI Raspolozivo: 53.200,00 RSD", expense("MAXI", 125_000, rsd)],
    ["Покупка. Карта *1234. 1250р. MAGNIT. Доступно 5000р", expense("MAGNIT", 125_000, rub)],
    ["MIR-1234 14:05 Покупка 1250р MAGNIT Остаток: 5000р", expense("MAGNIT", 125_000, rub)],
    [
      "VISA1234 05.11.26 12:30 покупка 350.50р MAGNIT 1234 Баланс: 12000р",
      expense("MAGNIT", 35_050, { ...rub, dated: true, occurredAt: on("2026-11-05") }),
    ],
    ["Оплата 350р Netflix *1234", expense("Netflix", 35_000, rub)],
    ["Zachislenie 5000 RUB. Balans 12000 RUB", income("", 500_000, rub)],
    ["Зачисление 180000р Зарплата. Баланс: 200000р", income("Зарплата", 18_000_000, rub)],
    ["Входящий перевод 3000р. Баланс: 45000р", income("", 300_000, rub)],
    ["Входящий платеж 3000р. Баланс: 45000р", income("", 300_000, rub)],
    ["Зачислен перевод 3000р. Баланс: 45000р", income("", 300_000, rub)],
    ["Вам перевод 3000р от Александр И. Баланс: 45000р", income("от Александр И", 300_000, rub)],
    ["Перевод 3000р Александр И. Баланс: 45000р", expense("Александр И", 300_000, rub)],
    ["Возврат 1250р MAGNIT Карта *1234 Баланс: 5000р", { ...expense("MAGNIT", 125_000, rub), type: "refund" }],
  ])("reads the payment and drops the rest: %s", (text, reading) => {
    expect(read(text)).toEqual(reading);
  });

  it("reads several forwarded at once", () => {
    const text = "Покупка 100 RSD MAXI. Баланс: 900 RSD\nПокупка 200 RSD IDEA. Баланс: 700 RSD";
    expect(readAll(text)).toEqual([expense("MAXI", 10_000, rsd), expense("IDEA", 20_000, rsd)]);
  });
});
