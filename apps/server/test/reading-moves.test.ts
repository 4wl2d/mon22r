import { createAccount } from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { text } from "../src/copy.js";
import type { Reading, ReadingContext } from "../src/intents.js";
import { readMessage } from "../src/phrases.js";
import { labels, ledger, open, textOf } from "./chat.js";
import { CONTEXT } from "./language-context.js";
import { expectQuick, filled } from "./quick.js";

type Row = readonly [phrase: string, reading: string];

const accountsOf = (names: string) =>
  names.split(", ").map((said) => {
    const [name = "", currency = "RSD"] = said.split(":");
    return { id: name, name, currency };
  });

/** Every kind of account a person may have. */
const MANY: ReadingContext = {
  ...CONTEXT,
  accounts: accountsOf("Карта, Наличные, Кредитка, Альфа, Вклад, Евро:EUR, Тинькофф:RUB, Сбер:RUB"),
};
/** What the bot sets up: a card, whatever it is called, and cash. */
const FEW: ReadingContext = { ...CONTEXT, usualAccountId: "Дебетовая", accounts: accountsOf("Дебетовая, Наличные") };

const sum = (minor: number, currency: string | null) => `${minor / 100}${currency === null ? "" : ` ${currency}`}`;

/** A reading in one line. `?Сбер` is an account that is not there, `?` a side left open, `usual` the usual one. */
function told(reading: Reading): string {
  if (reading.type === "transfer") {
    const from = reading.sourceId ?? (reading.sourceName === null ? "usual" : `?${reading.sourceName}`);
    const to = reading.destinationId ?? `?${reading.destinationText}`;
    const { arrival, arrivesIn } = reading;
    const got = arrival === undefined ? (arrivesIn ?? "") : sum(arrival.amountMinor, arrival.currency);
    return `${sum(reading.amountMinor, reading.currency)}: ${from} → ${to}${got === "" ? "" : ` = ${got}`}`;
  }
  if (reading.type === "balance")
    return `${reading.accountId ?? `?${reading.accountName}`} holds ${reading.amountMinor / 100}`;
  if (reading.type === "unclear") return `unclear: ${reading.reason}`;
  if (reading.type !== "expense" && reading.type !== "income" && reading.type !== "refund") return reading.type;
  if ("amountMissing" in reading) return `${reading.type} without an amount`;
  const account = reading.accountId ?? (reading.accountName === undefined ? null : `?${reading.accountName}`);
  const words = [reading.type, sum(reading.amountMinor, reading.currency), reading.note];
  return [...words, account === null ? "" : `@${account}`].filter((word) => word !== "").join(" ");
}

const read = (phrase: string, context: ReadingContext) =>
  readMessage(phrase, context)
    .map((item) => told(item.reading))
    .join("; ");

function reads(title: string, rows: readonly Row[], context = MANY) {
  it.each(rows)(`${title}: %s`, (phrase, reading) => {
    expect(read(phrase, context)).toBe(reading);
  });
}

/** What the bot answered last, and what is in the ledger after all the messages. */
async function after(messages: readonly string[], ...more: readonly [name: string, currency: string][]) {
  const { db, user, chat } = open();
  for (const [name, currency] of more) createAccount(db, user.id, { name, currency });
  let answer = "";
  let buttons: readonly string[] = [];
  for (const message of messages) {
    const last = (await chat.say(message)).at(-1);
    answer = textOf(last);
    buttons = labels(last);
  }
  return { answer, buttons, entries: ledger(db) };
}

describe("cash taken out", () => {
  reads("comes from the account that is named", [
    ["снял с карты 5000", "5000: Карта → Наличные"],
    ["снял 5000 карта", "5000: Карта → Наличные"],
    ["снял карта 5000", "5000: Карта → Наличные"],
    ["снял 5000 вклад", "5000: Вклад → Наличные"],
    ["снял вклад 5000", "5000: Вклад → Наличные"],
    ["снял 5000 альфа", "5000: Альфа → Наличные"],
    ["снял 5000 в альфе", "5000: Альфа → Наличные"],
    ["снял в банкомате альфы 5000", "5000: Альфа → Наличные"],
    ["снял со своей карты 5000", "5000: Карта → Наличные"],
    ["обнал 5000 альфа", "5000: Альфа → Наличные"],
    ["достал из вклада 5000", "5000: Вклад → Наличные"],
    ["снял 5000 с карты и 3000 с альфы", "5000: Карта → Наличные; 3000: Альфа → Наличные"],
  ]);

  reads("comes from the usual one when nothing is named", [
    ["снял 5000", "5000: usual → Наличные"],
    ["снял 5000 нал", "5000: usual → Наличные"],
    ["снял бабки 10000", "10000: usual → Наличные"],
    ["снял 5000 наличных на продукты", "5000: usual → Наличные"],
    ["сразу снял 10000", "10000: usual → Наличные"],
    ["получил аванс 40000, сразу снял 10000", "income 40000 аванс; 10000: usual → Наличные"],
    ["зарплата пришла, снял 10000", "10000: usual → Наличные"],
    ["снял пенсию 15000", "income 15000 пенсия"],
    ["сразу же снял 10000", "10000: usual → Наличные"],
    ["тут же снял 10000", "10000: usual → Наличные"],
    ["снла 20000", "20000: usual → Наличные"],
  ]);

  reads("pays for what was spent right after it", [
    ["снял 10000, потратил 3000 на рынке", "10000: usual → Наличные; expense 3000 рынок @Наличные"],
    ["снял 10000 и на рынке потратил 3000", "10000: usual → Наличные; expense 3000 рынок @Наличные"],
    // The words do not say that it was that money.
    ["сняла 5000, купила цветы 2500", "5000: usual → Наличные; expense 2500 цветы"],
    ["снял 10000, потратил 3000 с карты", "10000: usual → Наличные; expense 3000 @Карта"],
    ["снял 3000, потратил 10000", "3000: usual → Наличные; expense 10000"],
  ]);

  reads("is asked about when there is no such account", [
    ["снял 5000 райф", "5000: ?райф → Наличные"],
    ["снял 5000 карта интеза", "5000: ?карта интеза → Наличные"],
    ["снял с карты интеза 5000", "5000: ?карты интеза → Наличные"],
    ["снял с карты жены 5000", "5000: ?карты жены → Наличные"],
  ]);

  reads("is not everything that was `снял`, `вывел` or `достал`", [
    ["снял квартиру 50000", "expense 50000 квартира"],
    ["вывел собаку 500", "expense 500 вывел собаку"],
    ["достал билеты 5000", "expense 5000 достал билеты"],
    ["вытащил зуб 5000", "expense 5000 вытащил зуб"],
  ]);

  reads("leaves the other side open after `вывел`", [
    ["вывел 5000 с карты", "5000: Карта → ?"],
    ["вывел на карту 5000", "5000: ? → Карта"],
    ["вывел с альфы на карту 5000", "5000: Альфа → Карта"],
  ]);
});

describe("thousands with a dot in a move", () => {
  reads("are no name of an account", [
    ["перевел 10 тыс. руб на тинькофф", "10000 RUB: usual → Тинькофф"],
    ["перевел 10 тыс. руб. на тинькофф", "10000 RUB: usual → Тинькофф"],
    ["перевел 10 тыс.руб на тинькофф", "10000 RUB: usual → Тинькофф"],
    ["перевел 10 т. р. на тинькофф", "10000 RUB: usual → Тинькофф"],
    ["перевел 1 млн. руб. на тинькофф", "1000000 RUB: usual → Тинькофф"],
    ["перевел десять тыс. руб. на тинькофф", "10000 RUB: usual → Тинькофф"],
    ["снял 10 тыс. руб.", "10000 RUB: usual → Наличные"],
    ["снял 10 тыс. дин. с альфы", "10000 RSD: Альфа → Наличные"],
    ["обменял 1 тыс. евро на 100 тыс. руб.", "1000 EUR: Евро → ? = 100000 RUB"],
  ]);
});

describe("two accounts without a verb", () => {
  const rows: readonly Row[] = [
    ["перевод карта-наличные 5000", "5000: Карта → Наличные"],
    ["карта-нал 5000", "5000: Карта → Наличные"],
    ["карта -> наличные 5000", "5000: Карта → Наличные"],
    ["карта → нал 5000", "5000: Карта → Наличные"],
    ["карта наличные 5000", "5000: Карта → Наличные"],
    ["наличные карта 5000", "5000: Наличные → Карта"],
    ["с карты наличные 5000", "5000: Карта → Наличные"],
    ["с карты нал 5000", "5000: Карта → Наличные"],
  ];
  reads("are a move from the first to the second", rows);
  const other = rows.map(([phrase, reading]): Row => [phrase, reading.replace("Карта", "Дебетовая")]);
  reads("may be a card with another name", other, FEW);
  reads("is not one account with two words", [["кофе 350 евро-карта", "expense 350 кофе евро-карта"]]);
});

describe("money put into an account", () => {
  reads("says in cash what it was paid in with", [
    ["пополнил карту наличными 5000", "5000: Наличные → Карта"],
    ["пополнил карту налом на 5000", "5000: Наличные → Карта"],
    ["пополнил альфу наличкой 5000", "5000: Наличные → Альфа"],
    ["внёс 5000 на карту наличными", "5000: Наличные → Карта"],
    ["с нала на карту 5000", "5000: Наличные → Карта"],
  ]);

  reads("moves between own accounts whatever the verb", [
    ["вернул на карту 5000 с вклада", "5000: Вклад → Карта"],
    ["закинул 5000 на альфу с карты", "5000: Карта → Альфа"],
    ["открыл вклад 50000", "50000: usual → Вклад"],
    ["закрыл вклад 50000", "50000: Вклад → ?"],
    ["перевёл со своей карты на свой вклад 3000", "3000: Карта → Вклад"],
  ]);

  reads(
    "knows a card that has another name",
    [
      ["пополнил карту наличными 5000", "5000: Наличные → Дебетовая"],
      ["снял 5000 карта", "5000: Дебетовая → Наличные"],
      ["перевёл на свою карту 3000", "3000: usual → Дебетовая"],
    ],
    FEW,
  );

  reads("is not a payment for something that has a card or an account", [
    ["пополнил карту бусплюс 500", "expense 500 карту бусплюс"],
    ["пополнил карту тройка 500", "expense 500 карту тройка"],
    ["пополнил транспортную карту 500", "expense 500 транспортная карта"],
    ["пополнил счёт телефона 500", "expense 500 счёт телефона"],
    ["открыл бутылку вина 500", "expense 500 открыл бутылку вина"],
  ]);
});

describe("money put aside", () => {
  reads("goes to the account for it, whatever the tense", [
    ["кладу в накопления 5000", "5000: Наличные → ?накопления"],
    ["кладу 5000 на вклад", "5000: Наличные → Вклад"],
    ["отложил 5000", "5000: usual → Вклад"],
    ["отложила 5000", "5000: usual → Вклад"],
    ["отложил деньги 5000", "5000: usual → Вклад"],
    ["откладываем 5000", "5000: usual → Вклад"],
    ["отложил 5000 с карты", "5000: Карта → Вклад"],
    ["отложила 5000 на машину", "5000: usual → ?машину"],
    ["отложил на отпуск 20000", "20000: usual → ?отпуск"],
    ["перевожу на альфу 3000", "3000: usual → Альфа"],
    ["пополняю альфу 3000", "3000: usual → Альфа"],
  ]);

  reads("is asked about when there is no account for it", [["отложил деньги 5000", "5000: usual → ?"]], FEW);

  reads("comes back to an account nobody named", [
    ["взял с вклада 5000", "5000: Вклад → ?"],
    ["взяла 5000 с вклада", "5000: Вклад → ?"],
    ["взял из накоплений 5000", "5000: ?накоплений → ?"],
    ["беру из накоплений 5000", "5000: ?накоплений → ?"],
    ["взял с вклада на карту 5000", "5000: Вклад → Карта"],
  ]);

  reads("is not what was bought or given", [
    ["взял с вклада на ремонт 5000", "expense 5000 ремонт @Вклад"],
    ["взял кофе с карты 350", "expense 350 кофе @Карта"],
    ["отложил куртку 3000", "expense 3000 куртка"],
    ["кладу на телефон 500", "expense 500 кладу на телефон"],
    ["перевожу маме 3000", "expense 3000 перевожу маме"],
    ["снимаю квартиру 50000", "expense 50000 снимаю квартиру"],
    ["перевёл на мамину карту 3000", "expense 3000 мамина карта"],
    ["отложить 5000", "unclear: not_yet"],
  ]);
});

describe("money sent to somebody", () => {
  reads("is spent, though it went to a card", [
    ["перевел на карту жены 5000", "expense 5000 карта жены"],
    ["перевел на карту Пети 5000", "expense 5000 карта Пети"],
    ["перевод на мамину карту 5000", "expense 5000 мамина карта"],
    ["перевел на карту продавцу 5000", "expense 5000 перевод продавцу на карту"],
    ["перевел за аренду на карту 45000", "expense 45000 аренда"],
    ["перевел за куртку на карту 5000", "expense 5000 куртка"],
  ]);

  reads("is given away, and no account is called so", [
    ["перевел в фонд 1000", "expense 1000 фонд"],
    ["перевел на храм 1000", "expense 1000 храм"],
    ["перевел в благотворительный фонд 1000", "expense 1000 благотворительный фонд"],
  ]);

  reads("came in when others sent it", [
    ["скинули на карту 3000", "income 3000 @Карта"],
    ["на карту перевели 5000", "income 5000 @Карта"],
    ["перевели зп 150к на карту", "income 150000 зп @Карта"],
    ["премию перевели на карту 20к", "income 20000 премия @Карта"],
    ["скинули на альфу 3000", "income 3000 @Альфа"],
  ]);

  reads("still moves between own accounts", [
    ["перевел на карту 5000", "5000: usual → Карта"],
    ["мы перевели на карту 5000", "5000: usual → Карта"],
    ["перевели с карты на вклад 5000", "5000: Карта → Вклад"],
    ["перевел на карту альфа 5000", "5000: usual → Альфа"],
    ["перевел на карту райф 5000", "5000: usual → ?карту райф"],
  ]);
});

describe("the debt of a credit card", () => {
  reads("gets smaller when it is paid off", [
    ["погасил кредитку 5000", "5000: usual → Кредитка"],
    ["оплатил кредитку 5000", "5000: usual → Кредитка"],
    ["платеж по кредитке 5000", "5000: usual → Кредитка"],
    ["погасил кредитку 5000 с альфы", "5000: Альфа → Кредитка"],
    ["закрыл кредитку 5000", "5000: usual → Кредитка"],
  ]);

  reads("is not every loan and every payment with it", [
    ["погасил кредит 15000", "expense 15000 кредит"],
    ["оплатил кредиткой обед 500", "expense 500 обед @Кредитка"],
    ["закрыл долг 5000", "expense 5000 закрыл долг"],
  ]);

  reads("is a payment when the card is not an account", [["погасил кредитку 5000", "expense 5000 кредитка"]], FEW);
});

describe("an exchange", () => {
  reads("is one with a place, a noun or no word at all", [
    ["поменял 100 евро в менячнице 11700", "100 EUR: Евро → ? = 11700"],
    ["в обменнике поменял 100 евро на 11700", "100 EUR: Евро → ? = 11700"],
    ["обменник 100 евро 11700", "100 EUR: Евро → ? = 11700"],
    ["обменял 200 евро на карте на 23400", "200 EUR: Евро → ? = 23400"],
    ["конвертация 100 евро в 11700 динар", "100 EUR: Евро → ? = 11700 RSD"],
    ["100 евро на 11700 динар", "100 EUR: Евро → ? = 11700 RSD"],
    ["100 евро = 11700 динар", "100 EUR: Евро → ? = 11700 RSD"],
    ["100 евро по 117", "100 EUR: Евро → ? = 11700"],
  ]);

  reads("may have its second amount or its rate in words", [
    ["обменял сто евро на одиннадцать тысяч семьсот", "100 EUR: Евро → ? = 11700"],
    ["обменял двести евро по сто семнадцать", "200 EUR: Евро → ? = 23400"],
    ["купил сто евро за одиннадцать тысяч семьсот", "11700: usual → Евро = 100 EUR"],
  ]);

  reads("may say its rate instead of the second amount", [
    ["перевел 100 евро в динары по 117", "100 EUR: Евро → ? = 11700 RSD"],
    ["перевел 100 евро на карту по 117", "100 EUR: Евро → Карта = 11700"],
    ["перевел 100 евро на карту по курсу 117", "100 EUR: Евро → Карта = 11700"],
    ["перевел с евро на карту 100 евро по 117,5", "100 EUR: Евро → Карта = 11750"],
    ["перевел 100 евро в динары, курс 117", "100 EUR: Евро → ? = 11700 RSD"],
    ["вывел 100 евро на карту по 117", "100 EUR: Евро → Карта = 11700"],
    ["100 евро по курсу 117", "100 EUR: Евро → ? = 11700"],
    ["перевел с евро на карту 100 по 117", "100: Евро → Карта = 11700"],
    ["снял с евро 100 по 117", "100: Евро → Наличные = 11700"],
    ["100 евро → карта по 117", "100 EUR: Евро → Карта = 11700"],
    ["купил 100 евро по 117", "11700: usual → Евро = 100 EUR"],
    ["купил евро на 11700 по 117", "11700: usual → Евро = 100 EUR"],
    ["обменял 11700 динар на евро по 117", "11700 RSD: usual → Евро = 100 EUR"],
    // The euros would not be a whole number of cents, so the bot asks how many came.
    ["обменял 10000 динар на евро по 117", "10000 RSD: usual → ? = EUR"],
    // Not a rate.
    ["снял 2 раза по 5000", "10000: usual → Наличные"],
    ["снял с евро 2 раза по 100", "200: Евро → Наличные"],
    ["с карты на наличные 2 по 5000", "10000: Карта → Наличные"],
    ["купил 2 кофе по 200", "expense 400 2 кофе"],
    ["3 урока по 20 евро", "expense 60 EUR 3 урока"],
  ]);

  reads("may be a sale or a purchase in any verb", [
    ["сдал 100 евро по 117", "100 EUR: Евро → ? = 11700"],
    ["сдал 50 евро в обменник по 117", "50 EUR: Евро → ? = 5850"],
    ["продала 100 евро за 11700", "100 EUR: Евро → ? = 11700"],
    ["взял 100 евро по 117", "11700: usual → Евро = 100 EUR"],
    ["взяла 100 евро за 11800", "11800: usual → Евро = 100 EUR"],
    ["получил 5850 за 50 евро", "50 EUR: Евро → ? = 5850"],
    ["пришло за 50 евро 5850", "50 EUR: Евро → ? = 5850"],
    ["покупка 100 евро за 11750", "11750: usual → Евро = 100 EUR"],
    ["продажа 100 евро 11650", "100 EUR: Евро → ? = 11650"],
    ["перевёл 100 евро, получил 11700", "100 EUR: Евро → ? = 11700"],
    // The same verbs without money for money.
    ["покупка 100 евро", "expense 100 EUR"],
    ["купил на 100 евро", "expense 100 EUR"],
    ["сдал анализы 3400", "expense 3400 анализы"],
    ["сдал бутылки 200", "income 200 бутылки"],
    ["взял кофе 350", "expense 350 кофе"],
    ["взял у мамы 100 евро", "income 100 EUR в долг у мамы"],
    ["получил 500 евро за 3 урока", "income 500 EUR 3 урока"],
    // Not yet, and not clear.
    ["обменяю 100 евро по 117", "unclear: not_yet"],
    ["100 евро 11700", "unclear: bad_exchange"],
    ["обменял 100 евро на 11700 такси 700", "unclear: bad_exchange"],
    ["обменял 100 евро, такси 700", "unclear: bad_exchange"],
  ]);

  reads("says what was given and what was got", [
    ["купил 100 евро отдал 11800", "11800: usual → Евро = 100 EUR"],
    ["купил 100 евро, отдал 11800", "11800: usual → Евро = 100 EUR"],
    ["взял 100 евро отдал 11800", "11800: usual → Евро = 100 EUR"],
    ["купил 100 евро заплатил 11800", "11800: usual → Евро = 100 EUR"],
    ["купил евро 100 отдал 11800", "11800: usual → Евро = 100 EUR"],
    ["купил 100 евро отдал 11800 динар", "11800 RSD: usual → Евро = 100 EUR"],
    ["получил 100 евро, отдал 11700", "11700: usual → Евро = 100 EUR"],
    ["отдал 100 евро, получил 11700", "100 EUR: Евро → ? = 11700"],
    ["отдал 100 евро получил 11700", "100 EUR: Евро → ? = 11700"],
    ["отдал 100 евро и получил 11700", "100 EUR: Евро → ? = 11700"],
    ["отдала 200 евро, получила 23400 динар", "200 EUR: Евро → ? = 23400 RSD"],
    ["обменяла: отдала 200 евро, получила 23400", "200 EUR: Евро → ? = 23400"],
    ["отдала 100 евро, взяла 11700 динар", "100 EUR: Евро → ? = 11700 RSD"],
    ["отдал 100 евро, дали 11700", "100 EUR: Евро → ? = 11700"],
    ["отдал 23400 динар получил 200 евро", "23400 RSD: usual → Евро = 200 EUR"],
    ["100 евро отдал, 11700 получил", "100 EUR: Евро → ? = 11700"],
    ["отдал 100 евро, получил 11700 на карту", "100 EUR: Евро → Карта = 11700"],
    // The price stands after `за`.
    ["за 100 евро дали 11700", "100 EUR: Евро → ? = 11700"],
    ["дали 11700 за 100 евро", "100 EUR: Евро → ? = 11700"],
    ["мне дали 11700 за 100 евро", "100 EUR: Евро → ? = 11700"],
    ["за 100 евро получил 11700", "100 EUR: Евро → ? = 11700"],
    ["отдал 11800 за 100 евро", "11800: usual → Евро = 100 EUR"],
    // Without a verb it may be a sale as well as a purchase.
    ["11700 динар за 100 евро", "unclear: bad_exchange"],
    ["100 евро за 11700", "unclear: bad_exchange"],
    ["100 евро за 11700 динар", "unclear: bad_exchange"],
    ["отдал 100 евро 11700", "unclear: bad_exchange"],
    // Something else was paid for, or came in.
    ["отдал 100 евро за ремонт, получил 11700 зарплату", "expense 100 EUR ремонт; income 11700 зарплата"],
    ["дал Пете 100 евро, получил 11700", "unclear: several"],
    ["получил 120000, отдал 100 евро", "income 120000; expense 100 EUR"],
    ["купил билеты 100 евро отдал 11800 динар", "expense 11800 RSD билеты 100 евро"],
    ["дал 5000, получил 3000", "expense 5000; income 3000"],
  ]);

  reads("takes the name of a currency for no account", [
    ["перевел 100 евро в динары", "100 EUR: usual → ? = RSD"],
    ["перевел 100 евро в рсд", "100 EUR: usual → ? = RSD"],
    ["перекинул 100 евро в динары", "100 EUR: usual → ? = RSD"],
    ["перевел 5000 на евро", "5000: usual → Евро"],
  ]);

  reads("asks for what did not arrive yet", [
    ["купил евро на 11750", "11750: usual → ? = EUR"],
    ["купил доллары на 9000", "9000: usual → ? = USD"],
  ]);

  reads("asks for what is not said", [
    ["купил 100 евро", "unclear: no_price"],
    ["купил 100 евро в обменнике", "unclear: no_price"],
    ["купил евро", "unclear: no_amount"],
    ["обменял евро", "unclear: no_amount"],
    ["сдал евро", "unclear: no_amount"],
    ["обменял деньги", "unclear: no_amount"],
    ["перевел евро в динары", "unclear: no_amount"],
    ["купил 100 грамм сыра", "expense without an amount"],
  ]);

  reads("is not every purchase", [
    ["поменял масло 6500", "expense 6500 поменял масло"],
    ["поменял экран 120 евро", "expense 120 EUR поменял экран"],
    ["обменник 500", "expense 500 обменник"],
    ["продал велосипед за 100 евро", "income 100 EUR велосипед"],
    ["купил 2 сома за 900", "expense 2 KGS 900"],
  ]);

  reads("does not swallow the purchases after it", [
    [
      "обменял 100 евро на 11700 динар, такси 700, обед 900",
      "100 EUR: Евро → ? = 11700 RSD; expense 700 такси; expense 900 обед",
    ],
    ["обменял 100 евро на 11700, такси 700", "100 EUR: Евро → ? = 11700; expense 700 такси"],
    ["обменял 100 евро на 11700 динар. такси 700", "100 EUR: Евро → ? = 11700 RSD; expense 700 такси"],
    ["конвертация 100 евро в 11700, такси 700", "100 EUR: Евро → ? = 11700; expense 700 такси"],
    [
      "обменял 100 евро на 11700, такси 700, поменял 50 евро на 5850",
      "100 EUR: Евро → ? = 11700; expense 700 такси; 50 EUR: Евро → ? = 5850",
    ],
    ["обменял 200 евро, получил 23400", "200 EUR: Евро → ? = 23400"],
  ]);
});

describe("a payment from two accounts", () => {
  reads("is the same purchase twice", [
    ["продукты 500 налом 700 картой", "expense 500 продукты @Наличные; expense 700 продукты @Карта"],
    ["продукты 500 картой 700 наличными", "expense 500 продукты @Карта; expense 700 продукты @Наличные"],
    ["обед 500 нал 700 карта", "expense 500 обед @Наличные; expense 700 обед @Карта"],
    ["обед 1000 нал и 700 картой", "expense 1000 обед @Наличные; expense 700 обед @Карта"],
    ["продукты налом 500 картой 700", "expense 500 продукты @Наличные; expense 700 продукты @Карта"],
    [
      "подарок маме 3000 с карты и 2000 наличными",
      "expense 3000 подарок маме @Карта; expense 2000 подарок маме @Наличные",
    ],
    ["500 налом 700 картой", "expense 500 @Наличные; expense 700 @Карта"],
  ]);

  reads("may say the total first", [
    ["обед 1200: 500 налом, 700 картой", "expense 500 обед @Наличные; expense 700 обед @Карта"],
    ["обед 1200, из них 500 налом и 700 картой", "expense 500 обед @Наличные; expense 700 обед @Карта"],
  ]);

  reads("is not two purchases, each with its account", [
    ["кофе 350 наличными, такси 1200 картой", "expense 350 кофе @Наличные; expense 1200 такси @Карта"],
    ["кофе 350 картой обед 700 наличными", "expense 350 кофе @Карта; expense 700 обед @Наличные"],
    ["картой кофе 350 налом обед 700", "expense 350 кофе @Карта; expense 700 обед @Наличные"],
  ]);
});

describe("two different sums", () => {
  reads("are two entries when they are of the same money", [
    ["зп 120000 отложил 20000", "income 120000 зп; 20000: usual → Вклад"],
    ["кофе 350 перевел на вклад 5000", "expense 350 кофе; 5000: usual → Вклад"],
    ["обед 900 перекинул на вклад 10000", "expense 900 обед; 10000: usual → Вклад"],
    ["перекинул на вклад 10000 обед 900", "10000: usual → Вклад; expense 900 обед"],
    ["кофе 350, снял наличные", "expense 350 кофе; unclear: no_amount"],
    ["зп 120000, перевёл на вклад", "income 120000 зп; unclear: no_amount"],
    // The letter belongs to the number before it.
    ["зп 120к отложил 20к", "income 120000 зп; 20000: usual → Вклад"],
    ["зп 120т отложил 20т", "income 120000 зп; 20000: usual → Вклад"],
    ["зп 120к отложил 20000", "income 120000 зп; 20000: usual → Вклад"],
    ["пришла зп 120к отложил 20к", "income 120000 зп; 20000: usual → Вклад"],
    ["зп 120к перевел на вклад 20к", "income 120000 зп; 20000: usual → Вклад"],
    ["зп 120к положил 20к на вклад", "income 120000 зп; 20000: Наличные → Вклад"],
    ["зп 120к снял 20к", "income 120000 зп; 20000: usual → Наличные"],
    ["премия 50к отложил 10к", "income 50000 премия; 10000: usual → Вклад"],
    ["кафе 2к перевел на вклад 5к", "expense 2000 кафе; 5000: usual → Вклад"],
    // The verb of the first sum says nothing about the second one.
    ["получил 120000 перевел 20000 на вклад", "income 120000; 20000: usual → Вклад"],
    ["получил 120000 отложил 20000", "income 120000; 20000: usual → Вклад"],
    ["пришло 120000 перевел на вклад 20000", "income 120000; 20000: usual → Вклад"],
    ["вчера получил 5000 перевел 3000 на вклад", "income 5000; 3000: usual → Вклад"],
  ]);

  reads("are two moves when both say where the money went", [
    ["перевел 5000 на вклад и 3000 на наличные", "5000: usual → Вклад; 3000: usual → Наличные"],
    ["перевел на вклад 5000 и на наличные 3000", "5000: usual → Вклад; 3000: usual → Наличные"],
    ["перекинул на вклад 5000, на наличные 3000", "5000: usual → Вклад; 3000: usual → Наличные"],
    ["перевел 5000 на вклад и 3000 в наличные", "5000: usual → Вклад; 3000: usual → Наличные"],
    ["перевел 3000 на наличные и 5000 на вклад", "3000: usual → Наличные; 5000: usual → Вклад"],
    ["кофе 350 и 3000 на наличные", "expense 350 кофе; 3000: usual → Наличные"],
    ["3000 на наличные", "3000: usual → Наличные"],
    ["3000 в наличных", "Наличные holds 3000"],
    ["на наличные сейчас 3000", "Наличные holds 3000"],
  ]);

  reads("are one move when the second one arrived", [
    ["перевёл 5000 на вклад, дошло 4950", "5000: usual → Вклад = 4950"],
    ["перевёл с карты на вклад 5000 дошло 4950", "5000: Карта → Вклад = 4950"],
    ["перевёл 100 евро на карту 11700", "100 EUR: Евро → Карта = 11700"],
    ["наличные 5000, положил на карту", "5000: Наличные → Карта"],
  ]);

  reads("are refused when it is not said", [["перевёл 5000 на вклад 4950", "unclear: bad_amount"]]);
});

describe("a move without its amount", () => {
  reads("is asked about", [
    ["снял наличные", "unclear: no_amount"],
    ["снял с карты", "unclear: no_amount"],
    ["перевел на вклад", "unclear: no_amount"],
    ["пополнила карту", "unclear: no_amount"],
    ["хлеб 90\nснял наличные", "expense 90 хлеб; unclear: no_amount"],
    ["снял наличные\nкофе 350", "unclear: no_amount; expense 350 кофе"],
    // How it was paid, and what it was paid for.
    ["хлеб 90\nснял с карты", "expense 90 хлеб @Карта"],
    ["хлеб 90\nвсё купил наличными", "expense 90 хлеб @Наличные"],
    ["снял квартиру", "expense without an amount"],
    ["пополнил телефон", "expense without an amount"],
  ]);

  reads("is asked about when money came, but not when somebody did", [
    ["вернули деньги", "unclear: no_amount"],
    ["вчера возврат", "unclear: no_amount"],
    ["мама вернулась", "expense without an amount"],
    ["вернулся", "unclear: not_understood"],
    ["спасибо, получил", "unclear: not_understood"],
  ]);
});

describe("foreign money moved to a card", () => {
  const POUNDS = { ...FEW, accounts: accountsOf("Дебетовая, Наличные, Фунты:GBP") };
  reads(
    "leaves the account that holds it",
    [
      ["перевёл 100 фунтов на карту", "100 GBP: Фунты → Дебетовая"],
      ["перевёл 100 фунтов на дебетовую", "100 GBP: usual → Дебетовая"],
      ["перевёл 5000 на карту", "5000: usual → Дебетовая"],
      ["перевёл 100 фунтов на вклад", "100 GBP: usual → ?вклад"],
      ["100 фунтов на карту", "100 GBP: Фунты → Дебетовая"],
      ["вывел 100 фунтов на карту", "100 GBP: Фунты → Дебетовая"],
      ["вывел 5000 на карту", "5000: ? → Дебетовая"],
    ],
    POUNDS,
  );
  const CARD = { ...FEW, accounts: accountsOf("Дебетовая, Наличные, Карта GBP:GBP") };
  reads("stays when it is on a card itself", [["перевёл 100 фунтов на карту", "100 GBP: usual → Карта GBP"]], CARD);
});

describe("what several accounts hold, in one line", () => {
  reads("is told without a comma", [
    ["карта 45000 наличные 12000", "Карта holds 45000; Наличные holds 12000"],
    ["нал 12000 карта 45000", "Наличные holds 12000; Карта holds 45000"],
    ["наличные: 12000 карта: 45000", "Наличные holds 12000; Карта holds 45000"],
    ["остатки карта 45000 наличные 12000", "Карта holds 45000; Наличные holds 12000"],
    ["у меня на карте 45000 и наличными 12000", "Карта holds 45000; Наличные holds 12000"],
    ["карта 45000 нал 12000 евро 300", "Карта holds 45000; Наличные holds 12000; Евро holds 300"],
    ["карта 45000 нал 12000 райф 3000", "Карта holds 45000; Наличные holds 12000; ?райф holds 3000"],
  ]);

  reads(
    "needs no account called a card",
    [
      ["карта 45000 наличные 12000", "Дебетовая holds 45000; Наличные holds 12000"],
      ["карта 45000, наличные 12000", "Дебетовая holds 45000; Наличные holds 12000"],
    ],
    FEW,
  );

  reads("needs two accounts", [
    ["300 евро и 12000 нал", "Евро holds 300; Наличные holds 12000"],
    ["350 евро и 200 евро", "expense 350 EUR; expense 200 EUR"],
    ["350 евро\n200 евро", "expense 350 EUR; expense 200 EUR"],
  ]);

  reads("is not a move", [
    ["с карты на наличные 5000", "5000: Карта → Наличные"],
    ["карта → наличные 5000", "5000: Карта → Наличные"],
    ["перевод карта наличные 5000", "5000: Карта → Наличные"],
  ]);

  reads(
    "is not a move, whatever the card is called",
    [
      ["перевод карта наличные 5000", "5000: Дебетовая → Наличные"],
      ["перевод карта нал 5000", "5000: Дебетовая → Наличные"],
      ["перекинул карта наличные 5000", "5000: Дебетовая → Наличные"],
      ["перевод наличные карта 5000", "5000: Наличные → Дебетовая"],
      ["пополнил карту наличными 5000", "5000: Наличные → Дебетовая"],
      ["перевод с наличных на карту 5000", "5000: Наличные → Дебетовая"],
    ],
    FEW,
  );
});

describe("what an account holds now", () => {
  reads(
    "is told in many ways",
    [
      ["остаток по карте 45000", "Дебетовая holds 45000"],
      ["обнови баланс карты 45000", "Дебетовая holds 45000"],
      ["скорректируй баланс карты до 45000", "Дебетовая holds 45000"],
      ["баланс карты не 40000, а 45000", "Дебетовая holds 45000"],
      ["на карте оказалось 45000", "Дебетовая holds 45000"],
      ["на карте на самом деле 45000", "Дебетовая holds 45000"],
      ["по факту на карте 45000", "Дебетовая holds 45000"],
      ["в реальности на карте 45000", "Дебетовая holds 45000"],
      ["в итоге на карте 45000", "Дебетовая holds 45000"],
      ["оказалось что на карте 45000", "Дебетовая holds 45000"],
      ["на карте вышло 45000", "Дебетовая holds 45000"],
      ["на карте получилось 45000", "Дебетовая holds 45000"],
      ["фактический остаток на карте 45000", "Дебетовая holds 45000"],
      ["сверил карту 45000", "Дебетовая holds 45000"],
      ["наличные по факту 12300", "Наличные holds 12300"],
      ["наличка на самом деле 12300", "Наличные holds 12300"],
      ["на карте было 45000, стало 40000", "Дебетовая holds 40000"],
      ["пересчитал наличные 12300", "Наличные holds 12300"],
      ["остаток карта 0", "Дебетовая holds 0"],
      ["на карте щас 45к", "Дебетовая holds 45000"],
      ["карта в минусе на 5000", "Дебетовая holds -5000"],
      ["накопили 100000", "? holds 100000"],
      // The bot asks which account it is.
      ["в кошельке осталось 5000", "? holds 5000"],
      ["было 45000 стало 40000", "? holds 40000"],
      ["реальный остаток 45000", "? holds 45000"],
      ["правильный остаток 45000", "? holds 45000"],
      ["на балансе 45000", "? holds 45000"],
    ],
    FEW,
  );

  reads(
    "is told of an account by its currency",
    [
      ["на долларовом счете 300", "Доллары holds 300"],
      ["на долларовой карте 300", "Доллары holds 300"],
      ["в долларовом кошельке 300", "Доллары holds 300"],
      ["на долларовом счету осталось 300", "Доллары holds 300"],
      ["на евро счету 200", "Евро holds 200"],
      // The bot asks which account it is.
      ["на валютном счете 300", "? holds 300"],
      ["на зарплатной карте 5000", "? holds 5000"],
      ["на карте жены 5000", "unclear: bad_balance"],
      ["комиссия на долларовом счете 300", "expense 300 комиссия на долларовом счете"],
      ["игры на карте памяти 500", "expense 500 игры на карте памяти"],
    ],
    { ...MANY, accounts: accountsOf("Карта, Наличные, Доллары:USD, Евро:EUR") },
  );

  reads(
    "is not what it held once, and not a debt",
    [
      ["вчера на карте было 45000", "unclear: bad_balance"],
      ["на карте было 45000", "unclear: bad_balance"],
      ["долг по кредитке 15000", "unclear: bad_balance"],
      ["по кредитке долг 15000", "unclear: bad_balance"],
      ["долг кредитка 15000", "unclear: bad_balance"],
      ["остаток по кредиту 300000", "unclear: bad_balance"],
      ["остаток долга 5000", "unclear: bad_balance"],
      ["остаток на 1 ноября 45000", "unclear: bad_balance"],
      ["остаток на начало месяца 45000", "unclear: bad_balance"],
      ["остаток от зарплаты 5000", "unclear: bad_balance"],
      ["всего на картах 50000 дин", "unclear: bad_balance"],
      ["у жены на карте 5000", "unclear: bad_balance"],
      ["накопила на отпуск 100000", "unclear: bad_balance"],
    ],
    FEW,
  );

  reads(
    "is not a payment with such words",
    [
      ["остаток за ремонт 5000", "expense 5000 остаток за ремонт"],
      ["остаток за диван 5000 картой 2 платежа", "expense 5000 остаток за диван 2 платежа @Дебетовая"],
      ["вернул долг 5000", "expense 5000 долг"],
      ["отдал долг по кредитке 15000", "expense 15000 долг по кредитке"],
      ["пополнил баланс телефона 300", "expense 300 баланс телефона"],
      ["кофе был 350, стал 400", "expense 400 кофе был 350, стал"],
      ["чехлы на картах 500", "expense 500 чехлы на картах"],
      ["минус 5000", "expense 5000"],
      ["картой в итоге 1500", "expense 1500 в итоге @Дебетовая"],
      ["ужин с карты вышло 4500", "expense 4500 ужин @Дебетовая"],
      ["кофе по факту 350", "expense 350 кофе по факту"],
      ["на балансе телефона 300", "expense 300 на балансе телефона"],
    ],
    FEW,
  );
});

describe("the name of an account", () => {
  reads("may be short, long or in other letters", [
    ["зп на тиньк 150к", "income 150000 зп @Тинькофф"],
    ["со сбера на тиньк 5000", "5000: Сбер → Тинькофф"],
    ["обед 350 с тинькова", "expense 350 обед @Тинькофф"],
    ["обед 350 сбербанк", "expense 350 обед @Сбер"],
    ["обед 350 альфабанк", "expense 350 обед @Альфа"],
    ["обед 350 альфа банк", "expense 350 обед @Альфа"],
    ["обед 350 с t-bank", "expense 350 обед @Тинькофф"],
    ["ОБЕД 350 Т БАНК", "expense 350 ОБЕД @Тинькофф"],
    ["обед 350 T-BANK", "expense 350 обед @Тинькофф"],
  ]);

  reads("may be made of the name of its bank", [
    ["обед 450 со сберкарты", "expense 450 обед @Сбер"],
    ["обед 450 сберкартой", "expense 450 обед @Сбер"],
    ["зарплата 100000 на сберкарту", "income 100000 зарплата @Сбер"],
    ["обед 450 со сберовской карты", "expense 450 обед @Сбер"],
    ["обед 450 с альфовской карты", "expense 450 обед @Альфа"],
    ["обед 450 тинькоффской картой", "expense 450 обед @Тинькофф"],
    ["обед 450 т-банковской картой", "expense 450 обед @Тинькофф"],
    ["снял со сберовской карты 5000", "5000: Сбер → Наличные"],
    ["перевел 500 со сберкарты на альфу", "500: Сбер → Альфа"],
    ["на сберкарте 5000", "Сбер holds 5000"],
    // The adjective is about something else.
    ["сберовская ипотека 30000", "expense 30000 сберовская ипотека"],
    ["московская карта 500", "expense 500 московская карта"],
  ]);

  reads(
    "is that of the account itself when there is one",
    [
      ["обед 450 с альфакарты", "expense 450 обед @Альфакарта"],
      ["обед 450 с альфабанка", "expense 450 обед @Альфабанк"],
      ["обед 450 втбшной картой", "expense 450 обед @ВТБ"],
    ],
    { ...CONTEXT, accounts: accountsOf("Альфабанк, Альфакарта, ВТБ, Наличные") },
  );

  reads(
    "may be written in Latin letters in the ledger",
    [
      ["обед 12 с вайза", "expense 12 обед @Wise"],
      ["обед 12 с революта", "expense 12 обед @Revolut"],
      ["с райфа на вайз 50", "50: Raiffeisen → Wise"],
    ],
    { ...CONTEXT, accounts: accountsOf("Wise:EUR, Revolut:EUR, Raiffeisen:EUR, Наличные") },
  );

  reads("may stand on either side of the word for a card", [
    ["обед с карты тинькофф 350", "expense 350 обед @Тинькофф"],
    ["обед 350 тинькофф карта", "expense 350 обед @Тинькофф"],
    ["обед 350 с тинькофф карта", "expense 350 обед @Тинькофф"],
    ["обед с карты 350", "expense 350 обед @Карта"],
    ["обед 350 с моей карты", "expense 350 обед @Карта"],
  ]);

  reads("for cash has every form", [
    ["продукты 2300 с нала", "expense 2300 продукты @Наличные"],
    ["продукты 2300 кешом", "expense 2300 продукты @Наличные"],
    ["продукты 2300 кэшом", "expense 2300 продукты @Наличные"],
  ]);

  reads(
    "is kept when there is no such account",
    [
      ["обед 350 с альфы", "expense 350 обед @?альфы"],
      ["обед с карты тинькофф 350", "expense 350 обед @?карты тинькофф"],
      ["обед 350 кредиткой", "expense 350 обед @?кредиткой"],
      ["зп на тиньк 150к", "income 150000 зп @?тиньк"],
      ["интеза на райф 5000", "5000: ?интеза → ?райф"],
    ],
    FEW,
  );

  reads(
    "is not looked for in what was bought",
    [
      ["карта тинькофф 500", "expense 500 карта тинькофф"],
      ["вино с сыром 900", "expense 900 вино с сыром"],
      ["подарочная карта 3000", "expense 3000 подарочная карта"],
    ],
    FEW,
  );
});

describe("in the chat", () => {
  it("asks for an account that is not there, and can add it", async () => {
    const asked = await after(["обед 350 с тинькова"]);
    expect(asked.answer).toBe(text.askNewAccount("тинькофф"));
    expect(asked.entries).toEqual([]);
    const added = await after(["обед 350 с тинькова", "создать"]);
    expect(added.entries).toEqual(["expense 350 RSD обед @Тинькофф"]);
    const chosen = await after(["обед 350 с тинькова", "наличные"]);
    expect(chosen.entries).toEqual(["expense 350 RSD обед @Наличные"]);
  });

  it("asks for each side that was left open", async () => {
    const first = await after(["вывел 5000"]);
    expect(first.answer).toBe(text.askWhich.source);
    expect(first.buttons).toContain("Дебетовая");
    expect((await after(["вывел 5000", "дебетовая"])).answer).toBe(text.askWhich.destination);
    expect((await after(["вывел 5000", "дебетовая", "наличные"])).entries).toEqual([
      "transfer 5000 RSD Дебетовая → Наличные @Дебетовая",
      "transfer 5000 RSD Дебетовая → Наличные @Наличные",
    ]);
  });

  it.each([
    "пополнил карту 3000",
    "перевел на карту 3000",
    "закинул на карту 3000",
    "пополнение карты 3000",
    "на карту 3000",
  ])("asks where the money for the usual account came from: %s", async (message) => {
    const asked = await after([message], ["Вклад", "RSD"]);
    expect(asked.answer).toBe(text.askSource("Дебетовая"));
    expect(asked.buttons).toEqual(expect.arrayContaining(["Наличные", "Вклад"]));
    expect(asked.entries).toEqual([]);
    expect((await after([message, "вклад"], ["Вклад", "RSD"])).entries).toEqual([
      "transfer 3000 RSD Вклад → Дебетовая @Вклад",
      "transfer 3000 RSD Вклад → Дебетовая @Дебетовая",
    ]);
  });

  it("does not ask when the money for the usual account can come from one account only", async () => {
    const { entries } = await after(["пополнил карту 3000"]);
    expect(entries).toEqual([
      "transfer 3000 RSD Наличные → Дебетовая @Наличные",
      "transfer 3000 RSD Наличные → Дебетовая @Дебетовая",
    ]);
  });

  it("adds the account where the exchanged money arrives, not the one it came from", async () => {
    const { entries } = await after(["купил 100 евро за 11700", "создать"]);
    expect(entries).toEqual([
      "transfer 11700 RSD Дебетовая → Счёт EUR @Дебетовая",
      "transfer 100 EUR Дебетовая → Счёт EUR @Счёт EUR",
    ]);
  });

  it("asks how much arrived when only the price was written", async () => {
    const asked = await after(["купил евро на 11750"], ["Евро", "EUR"]);
    expect(asked.answer).toBe(text.askArrival("Дебетовая", "Евро", "EUR"));
    const { entries } = await after(["купил евро на 11750", "100"], ["Евро", "EUR"]);
    expect(entries).toEqual([
      "transfer 11750 RSD Дебетовая → Евро @Дебетовая",
      "transfer 100 EUR Дебетовая → Евро @Евро",
    ]);
  });

  it.each<[string, readonly string[]]>([
    [
      "зарплата 90000 на карту, 30000 наличными",
      ["income 90000 RSD зарплата @Дебетовая", "income 30000 RSD зарплата @Наличные"],
    ],
    [
      "купил кофе 350, получил зп 100000 на карту и 20000 наличными",
      ["expense 350 RSD кофе @Дебетовая", "income 100000 RSD зп @Дебетовая", "income 20000 RSD зп @Наличные"],
    ],
    ["пришло 20000 на карту и 10000 наличными", ["income 20000 RSD @Дебетовая", "income 10000 RSD @Наличные"]],
    ["вернули 5000 на карту, 3000 наличными", ["refund 5000 RSD @Дебетовая", "refund 3000 RSD @Наличные"]],
    [
      "зп 90000 на карту, продукты 3000 наличными",
      ["income 90000 RSD зп @Дебетовая", "expense 3000 RSD продукты @Наличные"],
    ],
    ["продукты 500 налом 700 картой", ["expense 500 RSD продукты @Наличные", "expense 700 RSD продукты @Дебетовая"]],
    ["перевел за аренду на карту 45000", ["expense 45000 RSD аренда @Дебетовая"]],
    ["скинули на карту 3000", ["income 3000 RSD @Дебетовая"]],
    ["карта 45000 наличные 12000", []],
    ["снял с карты жены 5000", []],
  ])("writes what was meant: %s", async (message, entries) => {
    expect((await after([message])).entries).toEqual(entries);
  });
});

it.each([
  "поменял 100 евро на 11700, ",
  "500 налом ",
  "с моей карты ",
  "карта 45000 наличные 12000 ",
  "снял наличные, ",
  "кофе 350, снял наличные, ",
  "100 евро по 117 ",
  "зп 120т отложил 20т ",
  "получил 100 евро, отдал 11700, ",
])("reads a long message of moves quickly: %s", (phrase) => {
  expectQuick(() => readMessage(filled(phrase), MANY));
});
