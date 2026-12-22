import { describe, expect, it } from "vitest";

import { localDay } from "../src/days.js";
import { guessCategory } from "../src/guess.js";
import type {
  CommandName,
  Correction,
  KnownAccount,
  KnownCategory,
  QuestionPhrase,
  Reading,
  ReadingContext,
  UnclearPhrase,
} from "../src/intents.js";
import { readCorrection, readMessage } from "../src/phrases.js";

/**
 * How people text a budget bot, and what they would insist it understood.
 * Amounts are minor units written as `350_00`: 350 with two decimal places.
 */

const ZONE = "Europe/Belgrade";
/** A Thursday, 11:00 in Belgrade. */
const NOW = new Date("2026-11-12T10:00:00.000Z");
const TODAY = "2026-11-12";
const YESTERDAY = "2026-11-11";

const ACCOUNTS: readonly KnownAccount[] = [
  { id: "card", name: "Карта", currency: "RSD" },
  { id: "personal", name: "Карта личная", currency: "RSD" },
  { id: "cash", name: "Наличные", currency: "RSD" },
  { id: "euro", name: "Евро", currency: "EUR" },
  { id: "roubles", name: "Рубли", currency: "RUB" },
];

const CATEGORIES: readonly KnownCategory[] = [
  { id: "food", name: "Еда" },
  { id: "cafe", name: "Кафе" },
  { id: "transport", name: "Транспорт" },
  { id: "home", name: "Дом" },
  { id: "health", name: "Здоровье" },
  { id: "subscriptions", name: "Подписки" },
];

const CONTEXT: ReadingContext = {
  now: NOW,
  timeZone: ZONE,
  bareCurrency: "RSD",
  accounts: ACCOUNTS,
  categories: CATEGORIES,
};

/** A reading in the terms a person would check it by: days, account and category names, money. */
type Facts = {
  readonly type: Reading["type"];
  /** Which way the money goes. A returned debt may be filed as income or as a refund, but it always comes in. */
  readonly flow: "in" | "out" | "between" | null;
  readonly draft?: boolean;
  /** Note, plan name, limited category or subject of a question. */
  readonly note?: string;
  readonly amount?: number | null;
  /** Currency the money ends up in. */
  readonly currency?: string;
  /** Currency as the text gives it, null when it gives none. */
  readonly written?: string | null;
  readonly day?: string;
  readonly dated?: boolean;
  readonly account?: string | null;
  readonly category?: string | null;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly arrived?: number | null;
  readonly arrivedIn?: string | null;
  readonly monthDay?: number;
  readonly month?: string;
  readonly once?: boolean;
  readonly about?: QuestionPhrase["about"];
  readonly start?: string | null;
  readonly end?: string | null;
  readonly command?: CommandName;
  readonly reason?: UnclearPhrase["reason"];
};

/** `has` and `lacks` look inside the note where its exact wording is a matter of taste. */
type Want = Partial<Facts> & { readonly has?: string; readonly lacks?: string };

function plain(value: string): string {
  return value.trim().toLowerCase().replaceAll("ё", "е").replace(/\s+/g, " ");
}

function currencyOf(accountId: string | null | undefined): string | null {
  return ACCOUNTS.find((account) => account.id === accountId)?.currency ?? null;
}

function categoryOf(id: string | undefined, name: string | null | undefined): string | null {
  if (id !== undefined) return id;
  if (name === undefined || name === null) return null;
  return CATEGORIES.find((category) => plain(category.name) === plain(name))?.id ?? plain(name);
}

function money(amountMinor: number | null, currency: string | null, accountId?: string) {
  return { amount: amountMinor, written: currency, currency: currency ?? currencyOf(accountId) ?? "RSD" };
}

function monthOf(month: { readonly year: number; readonly month: number }): string {
  return `${month.year}-${String(month.month).padStart(2, "0")}`;
}

function factsOf(reading: Reading): Facts {
  switch (reading.type) {
    case "expense":
    case "income":
    case "refund":
      return {
        type: reading.type,
        flow: reading.type === "expense" ? "out" : "in",
        note: plain(reading.note),
        day: localDay(new Date(reading.occurredAt), ZONE),
        dated: reading.dated === true,
        account: reading.accountId ?? null,
        category: categoryOf(reading.categoryId, reading.categoryName),
        ...("amountMissing" in reading
          ? { draft: true }
          : { draft: false, ...money(reading.amountMinor, reading.currency, reading.accountId) }),
      };
    case "transfer":
      return {
        type: "transfer",
        flow: "between",
        ...money(reading.amountMinor, reading.currency, reading.sourceId),
        day: localDay(new Date(reading.occurredAt), ZONE),
        dated: reading.dated === true,
        from: reading.sourceId ?? null,
        to: reading.destinationId ?? null,
        arrived: reading.arrival?.amountMinor ?? null,
        arrivedIn:
          reading.arrival === undefined
            ? null
            : (reading.arrival.currency ?? currencyOf(reading.destinationId) ?? "RSD"),
      };
    case "plan":
    case "regular":
      return {
        type: reading.type,
        flow: null,
        note: plain(reading.name),
        ...money(reading.amountMinor, reading.currency, reading.accountId),
        monthDay: reading.dayOfMonth,
        month: monthOf(reading.month),
        account: reading.accountId ?? null,
        ...(reading.type === "plan"
          ? { once: reading.once === true }
          : { category: categoryOf(reading.categoryId, reading.categoryName) }),
      };
    case "limit":
      return {
        type: "limit",
        flow: null,
        note: plain(reading.categoryName),
        category: categoryOf(reading.categoryId, reading.categoryName),
        ...money(reading.amountMinor, reading.currency),
      };
    case "balance":
      return {
        type: "balance",
        flow: null,
        account: reading.accountId ?? null,
        ...money(reading.amountMinor, reading.currency, reading.accountId),
      };
    case "question":
      return {
        type: "question",
        flow: null,
        about: reading.about,
        note: plain(reading.subject ?? ""),
        account: reading.accountId ?? null,
        category: reading.categoryId ?? null,
        start: reading.period?.from ?? null,
        end: reading.period?.to ?? null,
      };
    case "command":
      return {
        type: "command",
        flow: null,
        command: reading.name,
        note: plain(reading.query ?? ""),
        start: reading.period?.from ?? null,
        end: reading.period?.to ?? null,
      };
    case "unclear":
      return { type: "unclear", flow: null, reason: reading.reason };
    default:
      return { type: reading.type, flow: null };
  }
}

/** Verbs of spending say that it is an expense, not what it was for. */
const SPENDING_VERB = /(?:потрати|потраче|купил|заплати|оплати)/;

function expectReading(reading: Reading, want: Want): void {
  const { has, lacks, ...fields } = want;
  const facts = factsOf(reading);
  expect(facts).toMatchObject(fields);
  const note = facts.note ?? "";
  if (has !== undefined) expect(note).toContain(plain(has));
  if (lacks !== undefined) expect(note).not.toContain(plain(lacks));
  if (facts.flow === null) return;
  expect(note).not.toMatch(SPENDING_VERB);
  if (typeof facts.amount === "number") expect(note.split(/[^\d.,]+/)).not.toContain(String(facts.amount / 100));
  if ("occurredAt" in reading) expect(Date.parse(reading.occurredAt)).toBeLessThanOrEqual(NOW.getTime());
}

function readings(text: string): readonly Reading[] {
  return readMessage(text, CONTEXT).map((item) => item.reading);
}

function expectAll(text: string, wants: readonly Want[]): void {
  const found = readings(text);
  expect(found.map((reading) => reading.type)).toHaveLength(wants.length);
  found.forEach((reading, index) => {
    expectReading(reading, wants[index] ?? {});
  });
}

function test(text: string, run: () => void): void {
  it(text.replaceAll("\n", " / "), run);
}

/** Every wording means the same single thing. */
function same(meaning: string, want: Want, phrases: readonly string[]): void {
  describe(meaning, () => {
    for (const phrase of phrases) test(phrase, () => expectAll(phrase, [want]));
  });
}

/** Phrases that belong together but mean different things. */
function each(topic: string, cases: readonly (readonly [string, Want])[]): void {
  describe(topic, () => {
    for (const [phrase, want] of cases) test(phrase, () => expectAll(phrase, [want]));
  });
}

/** Messages that hold several entries. */
function several(topic: string, wants: readonly Want[], messages: readonly string[]): void {
  describe(topic, () => {
    for (const message of messages) test(message, () => expectAll(message, wants));
  });
}

function movement(type: "expense" | "income" | "refund", amount: number, more: Want): Want {
  return { type, draft: false, amount, currency: "RSD", day: TODAY, ...more };
}
const spent = (amount: number, more: Want = {}): Want => movement("expense", amount, more);
const received = (amount: number, more: Want = {}): Want => movement("income", amount, more);
const refunded = (amount: number, more: Want = {}): Want => movement("refund", amount, more);
const moved = (amount: number, more: Want = {}): Want => ({
  type: "transfer",
  amount,
  currency: "RSD",
  day: TODAY,
  ...more,
});
const missing = (more: Want): Want => ({ type: "expense", draft: true, day: TODAY, ...more });
const command = (name: CommandName, more: Want = {}): Want => ({ type: "command", command: name, ...more });
const asked = (about: QuestionPhrase["about"], more: Want = {}): Want => ({ type: "question", about, ...more });

describe("one expense", () => {
  same("coffee for 350", spent(350_00, { note: "кофе", account: null, dated: false }), [
    "кофе 350",
    "Кофе 350",
    "КОФЕ 350",
    " кофе  350 ",
    "350 кофе",
    "350 на кофе",
    "350 за кофе",
    "на кофе 350",
    "за кофе 350",
    "потратил 350 на кофе",
    "Потратила 350 на кофе",
    "потратили 350 на кофе",
    "потратил на кофе 350",
    "на кофе потратил 350",
    "я потратил 350 на кофе",
    "купил кофе 350",
    "купила кофе за 350",
    "взял кофе 350",
    "взяла кофе за 350",
    "заплатил 350 за кофе",
    "заплатила за кофе 350",
    "отдал 350 за кофе",
    "ушло 350 на кофе",
    "на кофе ушло 350",
    "расход 350 кофе",
    "расход кофе 350",
    "запиши кофе 350",
    "кофе - 350",
    "кофе — 350",
    "кофе: 350",
    "кофе, 350",
    "кофе -350",
    "-350 кофе",
    "минус 350 кофе",
    "кофе 350.",
    "кофе 350!",
  ]);

  same("only an amount", spent(350_00, { note: "", account: null }), [
    "350",
    "350,00",
    "350.00",
    "-350",
    "минус 350",
    "потратил 350",
    "расход 350",
    "350 динар",
  ]);

  each("what people pay for", [
    ["закинул 500 на телефон", spent(500_00, { has: "телефон", lacks: "закинул" })],
    ["положил 500 на телефон", spent(500_00, { has: "телефон" })],
    ["пополнил телефон на 500", spent(500_00, { has: "телефон" })],
    ["скинулись на подарок по 1000", spent(1000_00, { has: "подарок" })],
    ["скинулись на подарок 1000", spent(1000_00, { has: "подарок" })],
    ["чаевые 200", spent(200_00, { note: "чаевые" })],
    ["штраф 500", spent(500_00, { note: "штраф" })],
    ["комиссия 45", spent(45_00, { note: "комиссия" })],
    ["такси туда обратно 1200", spent(1200_00, { note: "такси туда обратно" })],
    ["продукты 1 234,56", spent(1234_56, { note: "продукты" })],
    ["вчера в магазе 2300", spent(2300_00, { day: YESTERDAY, has: "магаз", lacks: "вчера" })],
    ["оплатил интернет 2500", spent(2500_00, { note: "интернет" })],
    ["за интернет 2500", spent(2500_00, { note: "интернет" })],
    ["оплата интернета 2500", spent(2500_00, { has: "интернет" })],
    ["купил куртку 9000", spent(9000_00, { has: "куртк" })],
    ["купили диван 45000", spent(45_000_00, { note: "диван" })],
    ["заказал пиццу 1400", spent(1400_00, { has: "пицц" })],
    ["поел в столовой 650", spent(650_00, { has: "столов" })],
    ["сходили в кино 1800", spent(1800_00, { has: "кино" })],
    ["отдал за стрижку 1500", spent(1500_00, { has: "стрижк" })],
    ["подстригся за 1500", spent(1500_00, { has: "стри" })],
    ["заправился на 5000", spent(5000_00)],
    ["проиграл 500 в покер", spent(500_00, { has: "покер" })],
    ["детям на карманные 1000", spent(1000_00, { has: "карманные" })],
    ["погасил кредит 15000", spent(15_000_00, { has: "кредит" })],
    ["взнос по ипотеке 52000", spent(52_000_00, { has: "ипотек" })],
    ["подарок маме 5000", spent(5000_00, { note: "подарок маме" })],
    ["пожертвовал 1000", spent(1000_00)],
    ["утром кофе 200", spent(200_00, { has: "кофе" })],
    ["☕ 350", spent(350_00)],
  ]);

  same("money given to a person is spent", spent(5000_00, { has: "мам", account: null }), [
    "перевел маме 5000",
    "перевёл маме 5000",
    "перевела маме 5000",
    "перевел 5000 маме",
    "перевод маме 5000",
    "перевод 5000 маме",
    "скинул маме 5000",
    "скинула 5000 маме",
    "отправил маме 5000",
    "перекинул маме 5к",
    "дал маме 5000",
    "маме 5000",
  ]);

  each("money given to a person, with a reason or a card", [
    ["перевел Саше 1500 за билеты", spent(1500_00, { has: "билет" })],
    ["скинул Маше 900 за обед", spent(900_00, { has: "обед" })],
    ["перевел 5000 с карты маме", spent(5000_00, { has: "мам", account: "card" })],
    // The card is hers, not one of the accounts here.
    ["перевел маме на карту 5000", spent(5000_00, { has: "мам", account: null })],
    ["перевел 5000 маме на карту", spent(5000_00, { has: "мам", account: null })],
  ]);
});

describe("one income", () => {
  // The note has to be bare: entries are recognized as the same thing by their notes.
  same("salary, in short", received(180_000_00, { note: "зп", account: null }), [
    "+зп 180000",
    "+ зп 180000",
    "+180000 зп",
    "зп 180000",
    "ЗП 180000",
    "зп 180 000",
    "зп +180000",
    "зп 180к",
    "зп 180 тыс",
    "зп 180 тысяч",
    "зп пришла 180к",
    "пришла зп 180000",
    "получил зп 180000",
  ]);

  same("salary, in slang", received(180_000_00, { has: "зп", account: null }), ["упала зп 180к", "капнула зп 180к"]);

  same("salary, in full", received(180_000_00, { has: "зарплат", account: null }), [
    "зарплата 180000",
    "Зарплата 180 000",
    "+зарплата 180000",
    "зарплата пришла 180000",
    "пришла зарплата 180к",
    "получила зарплату 180000",
    "дали зарплату 180000",
    "перечислили зарплату 180000",
  ]);

  same("money from a person", received(5000_00, { has: "мам", account: null }), [
    "+5к от мамы",
    "+5000 от мамы",
    "от мамы 5000",
    "5000 от мамы",
    "мама дала 5000",
    "мама скинула 5000",
    "мама перевела 5000",
    "мама прислала 5к",
    "мама подарила 5000",
    "получил 5000 от мамы",
    "пришло 5000 от мамы",
    "перевод от мамы 5000",
    "перевод 5000 от мамы",
  ]);

  same("income without a reason", received(5000_00, { account: null }), [
    "+5000",
    "+5к",
    "+ 5000",
    "плюс 5000",
    "доход 5000",
    "пришло 5000",
    "получил 5000",
    "заработал 5000",
    "мне перевели 5000",
    "поступление 5000",
  ]);

  each("other income", [
    ["премия 20000", received(20_000_00, { note: "премия" })],
    ["стипендия 15000", received(15_000_00, { note: "стипендия" })],
    ["пенсия 25000", received(25_000_00, { note: "пенсия" })],
    ["гонорар 30000", received(30_000_00, { note: "гонорар" })],
    ["аванс пришёл 60000", received(60_000_00, { has: "аванс" })],
    ["доход фриланс 5000", received(5000_00, { has: "фриланс" })],
    ["проценты по вкладу 1200", received(1200_00, { has: "процент" })],
    ["продал велик 15000", received(15_000_00, { has: "велик" })],
    ["продал диван за 8000", received(8000_00, { has: "диван" })],
    ["продал 2 стула за 5000", received(5000_00, { has: "стул" })],
    ["подарили на др 10000", received(10_000_00, { has: "др" })],
    ["выиграл 1000 в лотерею", received(1000_00, { has: "лотере" })],
    ["кэшбэк 350", { flow: "in", amount: 350_00, day: TODAY }],
    ["пришел кешбек 350", { flow: "in", amount: 350_00, day: TODAY }],
    ["вернули налог 13000", { flow: "in", amount: 13_000_00, day: TODAY, has: "налог" }],
  ]);
});

describe("one refund", () => {
  same("shoes went back to the shop", refunded(5000_00, { has: "кроссов", account: null }), [
    "возврат кроссовки 5000",
    "Возврат кроссовок 5000",
    "возврат 5000 кроссовки",
    "возврат 5000 за кроссовки",
    "возврат за кроссовки 5000",
    "кроссовки возврат 5000",
    "вернули 5000 за кроссовки",
    "вернули за кроссовки 5000",
    "вернули деньги за кроссовки 5000",
    "деньги за кроссовки вернули 5000",
    "мне вернули 5000 за кроссовки",
    "пришел возврат за кроссовки 5000",
    "оформил возврат кроссовок 5000",
    "магазин вернул 5000 за кроссовки",
    "вернул кроссовки в магазин 5000",
  ]);
});

describe("one transfer", () => {
  same("from the card to cash", moved(10_000_00, { from: "card", to: "cash" }), [
    "перевод 10000 с карты на наличные",
    "перевел 10000 с карты на наличные",
    "перевёл с карты на наличные 10000",
    "перевела 10 000 с карты в наличные",
    "с карты на нал 10 000",
    "с карты на наличные 10000",
    "с карты в наличку 10000",
    "10000 с карты на наличные",
    "10к с карты на наличку",
    "перекинул 10к с карты на нал",
    "перекинула с карты 10000 на наличные",
    "карта -> наличные 10000",
    "карта → наличные 10000",
  ]);

  same("from cash to the card", moved(10_000_00, { from: "cash", to: "card" }), [
    "положил 10000 с наличных на карту",
    "переложил 10000 с наличных на карту",
    "внес 10000 наличных на карту",
    "с наличных на карту 10000",
    "наличные на карту 10000",
  ]);

  same("between two cards with similar names", moved(3000_00, { from: "personal", to: "card" }), [
    "с личной на карту 3000",
    "перевел 3000 с личной на карту",
    "перевод 3000 с личной карты на карту",
    "перекинул с личной карты 3000 на карту",
  ]);

  same("only the destination is named", moved(5000_00, { to: "personal" }), [
    "перевод 5000 на личную",
    "перевел 5000 на личную карту",
    "закинул 5к на личную",
    "закинул 5000 на личную карту",
    "перекинула 5000 на личную",
  ]);

  each("transfers with a day or another currency", [
    ["вчера перевел 5000 на наличные", moved(5000_00, { to: "cash", day: YESTERDAY, dated: true })],
    ["перевод 5000 на наличные 5.11", moved(5000_00, { to: "cash", day: "2026-11-05", dated: true })],
    [
      "перевод 500 eur с евро на карту 58600",
      moved(500_00, { currency: "EUR", from: "euro", to: "card", arrived: 58_600_00, arrivedIn: "RSD" }),
    ],
    [
      "перевел 500 евро с евро на личную карту, пришло 58600",
      moved(500_00, { currency: "EUR", from: "euro", to: "personal", arrived: 58_600_00, arrivedIn: "RSD" }),
    ],
  ]);
});

describe("one withdrawal", () => {
  same("cash from a machine", moved(5000_00, { to: "cash" }), [
    "снял 5к",
    "снял 5000",
    "сняла 5000",
    "снял деньги 5000",
    "снял наличные 5000",
    "снял 5000 наличных",
    "снял 5000 наличными",
    "снял налички 5000",
    "снял нал 5000",
    "снял 5000 в банкомате",
    "снял в банкомате 5000",
    "снятие наличных 5000",
    "обналичил 5000",
  ]);

  same("cash from the card", moved(5000_00, { from: "card", to: "cash" }), [
    "снял 5000 с карты",
    "снял с карты 5000",
    "снял с карты 5к наличными",
    "с карты снял 5000",
  ]);

  same("cash from the personal card", moved(5000_00, { from: "personal", to: "cash" }), [
    "снял 5000 с личной",
    "снял с личной карты 5000",
  ]);
});

describe("one exchange", () => {
  same("euros into dinars", moved(200_00, { currency: "EUR", arrived: 23_400_00, arrivedIn: "RSD" }), [
    "обменял 200 евро на 23400",
    "обменяла 200 евро на 23400 динар",
    "поменял 200 евро на 23400",
    "поменял 200€ на 23 400 дин",
    "разменял 200 евро на 23400",
    "обмен 200 евро на 23400",
    "обмен 200 eur на 23400 rsd",
    "200 евро поменял на 23400",
    "продал 200 евро за 23400",
    "обменял 200 евро, получил 23400",
  ]);

  same("euros into dinars by the rate", moved(200_00, { currency: "EUR", arrived: 23_400_00, arrivedIn: "RSD" }), [
    "обменял 200 евро по 117",
    "обменял 200 евро по курсу 117",
  ]);

  same("dinars into euros", moved(23_400_00, { currency: "RSD", arrived: 200_00, arrivedIn: "EUR" }), [
    "купил 200 евро за 23400",
    "купила 200 евро за 23400 динар",
    "поменял 23400 на 200 евро",
    "обменял 23400 динар на 200 €",
  ]);

  each("exchanges that name the accounts", [
    [
      "обменял 10000 рублей на 100 евро",
      moved(10_000_00, { currency: "RUB", arrived: 100_00, arrivedIn: "EUR", day: TODAY }),
    ],
    [
      "вчера поменял 200 евро на 23400 наличными",
      moved(200_00, { currency: "EUR", to: "cash", arrived: 23_400_00, arrivedIn: "RSD", day: YESTERDAY }),
    ],
  ]);
});

describe("expected income", () => {
  const plan = (amount: number, monthDay: number, month: string, more: Want = {}): Want => ({
    type: "plan",
    amount,
    currency: "RSD",
    monthDay,
    month,
    ...more,
  });

  // The 5th has passed in November, so the first one to wait for is in December.
  same("salary on the 5th, every month", plan(180_000_00, 5, "2026-12", { has: "зп", lacks: "числ", once: false }), [
    "план зп 180000 5",
    "План зп 180 000 5",
    "план зп 180к 5 числа",
    "зп 180000 каждый месяц 5 числа",
    "зп 180к каждый месяц 5-го",
    "каждый месяц 5 числа зп 180000",
    "зп 180000 каждое 5 число",
    "зп каждое 5 число 180000",
    "зп 180000 5 числа каждого месяца",
    "ежемесячно зп 180000 5 числа",
  ]);

  same("salary somebody waits for", plan(180_000_00, 5, "2026-12", { has: "зп", lacks: "числ" }), [
    "жду зп 180000 5 числа",
    "жду 5 числа зп 180000",
    "ожидаю зп 180к 5 числа",
    "зп придет 5 числа 180000",
  ]);

  // The 20th is still ahead.
  same("an advance on the 20th", plan(60_000_00, 20, "2026-11", { has: "аванс", lacks: "числ" }), [
    "план аванс 60000 20",
    "аванс 60000 каждое 20 число",
    "каждый месяц 20 числа аванс 60000",
    "аванс 60к 20 числа каждого месяца",
    "жду аванс 60000 20 числа",
  ]);

  same("a bonus that comes once", plan(50_000_00, 25, "2026-11", { has: "преми", once: true }), [
    "жду премию 50000 25 ноября",
    "ожидаю премию 50000 25 ноября",
    "25 ноября придет премия 50000",
  ]);

  each("the first month and the details", [
    ["план зп 180000 11", plan(180_000_00, 11, "2026-12")],
    ["план зп 180000 12", plan(180_000_00, 12, "2026-11")],
    ["план зп 180000 13", plan(180_000_00, 13, "2026-11")],
    ["план зп 180000 1", plan(180_000_00, 1, "2026-12")],
    ["жду премию 50000 3 декабря", plan(50_000_00, 3, "2026-12", { once: true })],
    ["жду 50000 от клиента 20 ноября", plan(50_000_00, 20, "2026-11", { once: true, has: "клиент" })],
    ["план зп 2000 евро 10", plan(2000_00, 10, "2026-12", { currency: "EUR" })],
    ["зп 180000 каждый месяц 5 числа на карту", plan(180_000_00, 5, "2026-12", { account: "card" })],
    ["пенсия 25000 каждый месяц 15 числа", plan(25_000_00, 15, "2026-11", { note: "пенсия" })],
  ]);
});

describe("a regular payment", () => {
  const regular = (amount: number, monthDay: number, month: string, more: Want = {}): Want => ({
    type: "regular",
    amount,
    currency: "RSD",
    monthDay,
    month,
    ...more,
  });

  // An expense settles the payment of the same name, so the name has to be bare too.
  same("rent on the 1st", regular(45_000_00, 1, "2026-12", { note: "аренда" }), [
    "аренда 45000 каждый месяц 1 числа",
    "аренда 45000 каждый месяц 1го",
    "каждый месяц 1 числа аренда 45000",
    "аренда 45000 каждое 1 число",
    "каждое 1 число аренда 45000",
    "каждое 1-е число аренда 45000",
    "аренда 45000 1 числа каждого месяца",
    "аренда 45к ежемесячно 1 числа",
    "ежемесячно аренда 45000 1 числа",
    "раз в месяц 1 числа аренда 45000",
    "регулярный платеж аренда 45000 1 числа",
  ]);

  same("rent, in a sentence", regular(45_000_00, 1, "2026-12", { has: "аренд", lacks: "месяц" }), [
    "плачу за аренду 45000 каждый месяц 1 числа",
    "напоминай про аренду 45000 каждое 1 число",
    "напоминай платить аренду 45000 каждый месяц 1 числа",
  ]);

  each("other payments that come back", [
    ["интернет 2500 каждый месяц 15 числа", regular(2500_00, 15, "2026-11", { note: "интернет" })],
    ["спортзал 3500 каждое 25 число", regular(3500_00, 25, "2026-11", { note: "спортзал" })],
    ["кредит 15000 каждый месяц 20-го", regular(15_000_00, 20, "2026-11", { note: "кредит" })],
    ["нетфликс 10 евро каждый месяц 7 числа", regular(10_00, 7, "2026-12", { currency: "EUR", note: "нетфликс" })],
    ["музыка 299 р каждый месяц 28 числа", regular(299_00, 28, "2026-11", { currency: "RUB", note: "музыка" })],
    ["облако 999 каждый месяц 3 числа #подписки", regular(999_00, 3, "2026-12", { category: "subscriptions" })],
    ["аренда 45000 каждый месяц 1 числа с карты", regular(45_000_00, 1, "2026-12", { account: "card" })],
    ["зарплата няне 30000 каждый месяц 10 числа", regular(30_000_00, 10, "2026-12", { has: "нян" })],
  ]);
});

describe("a limit", () => {
  const limit = (category: string, amount: number | null, more: Want = {}): Want => ({
    type: "limit",
    category,
    amount,
    ...more,
  });

  same("30000 a month on food", limit("food", 30_000_00, { currency: "RSD" }), [
    "лимит еда 30000",
    "Лимит еда 30 000",
    "лимит еда 30к",
    "еда лимит 30000",
    "лимит на еду 30000",
    "лимит на еду: 30000",
    "лимит 30000 на еду",
    "лимит на еду 30000 в месяц",
    "поставь лимит на еду 30000",
    "установи лимит 30000 на еду",
    "бюджет на еду 30000",
    "на еду не больше 30000",
    "не больше 30000 на еду",
    "не больше 30000 в месяц на еду",
    "хочу тратить на еду не больше 30000",
    "максимум 30000 на еду в месяц",
  ]);

  same("no limit on food any more", limit("food", null), [
    "убери лимит на еду",
    "удали лимит на еду",
    "удалить лимит еда",
    "сними лимит на еду",
    "сними лимит с еды",
    "отмени лимит на еду",
  ]);

  each("limits on other categories", [
    ["лимит кафе 10к", limit("cafe", 10_000_00)],
    ["лимит на транспорт 5000", limit("transport", 5000_00)],
    ["лимит на здоровье 8000", limit("health", 8000_00)],
    ["лимит дом 15000", limit("home", 15_000_00)],
    ["лимит на подписки 20 евро", limit("subscriptions", 20_00, { currency: "EUR" })],
    ["лимит на одежду 10000", { type: "limit", amount: 10_000_00, has: "одежд" }],
  ]);
});

describe("a balance", () => {
  const holds = (account: string, amount: number, currency = "RSD"): Want => ({
    type: "balance",
    account,
    amount,
    currency,
  });

  same("the card holds 45000", holds("card", 45_000_00), [
    "на карте 45000",
    "На карте 45 000",
    "на карте 45к",
    "на карте сейчас 45000",
    "сейчас на карте 45000",
    "у меня на карте 45000",
    "на карте осталось 45000",
    "осталось на карте 45000",
    "остаток на карте 45000",
    "баланс карта 45000",
    "баланс карты 45000",
    "баланс карты: 45 000",
    "карта баланс 45000",
  ]);

  same("12000 in cash", holds("cash", 12_000_00), [
    "баланс наличные 12000",
    "баланс наличных 12000",
    "остаток наличных 12000",
    "наличных осталось 12000",
    "сейчас наличных 12000",
  ]);

  each("other accounts and unusual amounts", [
    ["на личной 8000", holds("personal", 8000_00)],
    ["на личной карте 8000", holds("personal", 8000_00)],
    ["баланс личной карты 8000", holds("personal", 8000_00)],
    ["баланс евро 350", holds("euro", 350_00, "EUR")],
    ["на счете евро 350", holds("euro", 350_00, "EUR")],
    ["баланс рубли 5000", holds("roubles", 5000_00, "RUB")],
    ["баланс карты 45 320,10", holds("card", 45_320_10)],
    ["на карте 0", holds("card", 0)],
    // A card with an overdraft owes money.
    ["баланс карты -3000", holds("card", -3000_00)],
    ["на карте минус 3000", holds("card", -3000_00)],
  ]);
});

describe("a question", () => {
  same("how much went on coffee", asked("spent", { has: "коф", start: null, end: null }), [
    "сколько потратил на кофе",
    "Сколько потратила на кофе?",
    "сколько я потратил на кофе",
    "сколько мы потратили на кофе?",
    "сколько на кофе потратил",
    "сколько ушло на кофе",
    "сколько на кофе ушло",
    "сколько денег ушло на кофе",
  ]);

  const october = { start: "2026-10-01", end: "2026-10-31" };
  same("how much went in October", asked("spent", { note: "", category: null, ...october }), [
    "сколько потратил в октябре",
    "сколько потратила за октябрь?",
    "сколько я потратил за октябрь",
    "сколько ушло в октябре",
    "сколько в октябре потратили",
    "сколько потратил в прошлом месяце",
    "сколько потратил за прошлый месяц",
    "сколько потратил в октябре 2026",
  ]);

  same("how much went on food in October", asked("spent", { category: "food", ...october }), [
    "сколько потратил на еду в октябре",
    "сколько в октябре ушло на еду",
    "сколько за октябрь потратили на еду?",
    "сколько на еду потратил в прошлом месяце",
  ]);

  same("how much came in October", asked("received", october), [
    "сколько заработал в октябре",
    "сколько заработала за октябрь?",
    "сколько получил в октябре",
    "сколько пришло в октябре",
  ]);

  each("other periods and subjects", [
    ["сколько потратил сегодня", asked("spent", { start: TODAY, end: TODAY })],
    ["сколько потратил вчера", asked("spent", { start: YESTERDAY, end: YESTERDAY })],
    ["сколько потратил 5 ноября", asked("spent", { start: "2026-11-05", end: "2026-11-05" })],
    ["сколько потратил на этой неделе", asked("spent", { note: "", start: "2026-11-09" })],
    ["сколько потратил на прошлой неделе", asked("spent", { note: "", start: "2026-11-02", end: "2026-11-08" })],
    ["сколько потратил в этом месяце", asked("spent", { note: "", start: "2026-11-01" })],
    ["сколько потратил в этом году", asked("spent", { note: "", start: "2026-01-01" })],
    ["сколько потратил в прошлом году", asked("spent", { note: "", start: "2025-01-01", end: "2025-12-31" })],
    ["сколько потратил в 2025 году", asked("spent", { note: "", start: "2025-01-01", end: "2025-12-31" })],
    ["сколько потратил в октябре 2025", asked("spent", { note: "", start: "2025-10-01", end: "2025-10-31" })],
    // This December has not come yet.
    ["сколько потратил в декабре", asked("spent", { note: "", start: "2025-12-01", end: "2025-12-31" })],
    ["сколько потратил с 1 по 10 ноября", asked("spent", { note: "", start: "2026-11-01", end: "2026-11-10" })],
    ["сколько потратил с 1 по 15 октября", asked("spent", { note: "", start: "2026-10-01", end: "2026-10-15" })],
    ["сколько ушло на такси в сентябре", asked("spent", { has: "такси", start: "2026-09-01", end: "2026-09-30" })],
    ["сколько ушло на такси за неделю", asked("spent", { has: "такси", lacks: "недел" })],
    ["сколько потратил на кафе", asked("spent", { category: "cafe" })],
    ["сколько потратил на транспорт в этом месяце", asked("spent", { category: "transport", start: "2026-11-01" })],
  ]);

  same("what is on the card", asked("balance", { account: "card" }), [
    "сколько на карте",
    "сколько на карте?",
    "сколько денег на карте",
    "сколько у меня на карте",
    "сколько осталось на карте",
    "сколько сейчас на карте",
    "какой баланс карты",
    "баланс карты",
  ]);

  same("how much cash there is", asked("balance", { account: "cash" }), [
    "сколько наличных",
    "сколько у меня наличных",
    "сколько осталось наличных",
    "сколько налички осталось",
  ]);

  same("what is left of the food limit", asked("limit", { category: "food" }), [
    "сколько осталось по лимиту на еду",
    "сколько осталось от лимита на еду",
    "сколько осталось на еду",
    "сколько еще можно потратить на еду",
    "какой лимит на еду",
    "что с лимитом на еду",
  ]);
});

describe("a command in words", () => {
  same("the month", command("month"), ["итоги", "Итоги", "итоги месяца", "итоги за месяц", "отчет за месяц"]);
  same("October", command("month", { start: "2026-10-01", end: "2026-10-31" }), [
    "итоги за октябрь",
    "итоги октября",
    "покажи итоги за октябрь",
    "отчёт за октябрь",
    "покажи октябрь",
    "итоги прошлого месяца",
    "итоги за прошлый месяц",
  ]);
  same("the week", command("week"), ["итоги недели", "итоги за неделю", "отчет за неделю"]);
  same("last week", command("week", { start: "2026-11-02", end: "2026-11-08" }), [
    "итоги прошлой недели",
    "итоги за прошлую неделю",
  ]);
  same("today", command("today"), ["итоги дня", "итоги за день", "итоги за сегодня", "покажи за сегодня"]);
  same("the latest entries", command("last"), [
    "последние",
    "последние записи",
    "последние операции",
    "покажи последние",
    "покажи последние записи",
  ]);
  same("a search", command("find", { has: "кофе", lacks: "най" }), ["найди кофе", "найти кофе", "поиск кофе"]);
  same("accounts", command("accounts"), ["счета", "мои счета", "покажи счета", "список счетов", "балансы"]);
  same("limits", command("limits"), ["лимиты", "мои лимиты", "покажи лимиты"]);
  same("plans", command("plans"), ["планы", "мои планы", "покажи планы"]);
  same("once more", command("repeat"), [
    "повтори",
    "повтори последнюю",
    "повтори последнюю запись",
    "ещё раз",
    "еще раз",
  ]);
  same("reminders", command("remind"), ["напоминания", "напоминание", "напоминай вечером", "напоминай каждый вечер"]);
  same("an invitation", command("invite"), ["пригласить", "пригласи жену", "пригласить мужа", "приглашение"]);
  same("an export", command("export"), ["экспорт", "экспорт в csv", "выгрузка", "выгрузи в csv", "скачать csv"]);
  same("taking it back", command("undo"), [
    "отмени",
    "Отмена",
    "отменить",
    "отмени последнюю",
    "отмени последнюю запись",
    "удали последнюю",
    "удали последнюю запись",
    "убери последнюю запись",
  ]);
  same("help", command("help"), ["помощь", "помоги", "справка", "что ты умеешь", "что ты умеешь?", "как записывать"]);
  same("the app", command("app"), ["приложение", "открой приложение", "открыть приложение"]);
});

describe("an entry that lacks its amount", () => {
  each("what is known already", [
    ["кофе", missing({ note: "кофе" })],
    ["Такси", missing({ note: "такси" })],
    ["кофе с молоком", missing({ note: "кофе с молоком", account: null })],
    ["купил хлеб", missing({ note: "хлеб" })],
    ["оплатил интернет", missing({ note: "интернет" })],
    ["обед в столовой", missing({ has: "обед" })],
    ["планшет", missing({ note: "планшет" })],
    ["вчера такси", missing({ note: "такси", day: YESTERDAY, dated: true })],
    ["такси вчера", missing({ note: "такси", day: YESTERDAY, dated: true })],
    ["5 ноября такси", missing({ note: "такси", day: "2026-11-05", dated: true })],
    ["кофе с наличных", missing({ note: "кофе", account: "cash" })],
    ["обед #еда", missing({ note: "обед", category: "food" })],
    ["зп", missing({ type: "income", has: "зп" })],
    ["+зп", missing({ type: "income", has: "зп" })],
    ["зарплата", missing({ type: "income", has: "зарплата" })],
    ["возврат кроссовки", missing({ type: "refund", has: "кроссов" })],
  ]);
});

describe("several entries at once", () => {
  const coffee = spent(350_00, { note: "кофе" });
  const taxi = spent(1200_00, { note: "такси" });

  several(
    "coffee and a taxi",
    [coffee, taxi],
    [
      "кофе 350\nтакси 1200",
      "кофе 350\n\nтакси 1200\n",
      "кофе 350, такси 1200",
      "кофе 350,такси 1200",
      "кофе 350; такси 1200",
      "кофе 350 и такси 1200",
      "кофе 350 такси 1200",
      "350 кофе, 1200 такси",
      "350 кофе 1200 такси",
      "потратил 350 на кофе и 1200 на такси",
      "Кофе 350. Такси 1200.",
      "- кофе 350\n- такси 1200",
      "• кофе 350\n• такси 1200",
      "1. кофе 350\n2. такси 1200",
      "1) кофе 350\n2) такси 1200",
    ],
  );

  several(
    "a day said once for all of them",
    [
      { ...coffee, day: YESTERDAY },
      { ...taxi, day: YESTERDAY },
    ],
    [
      "вчера кофе 350, такси 1200",
      "вчера кофе 350 и такси 1200",
      "вчера: кофе 350, такси 1200",
      "вчера\nкофе 350\nтакси 1200",
      "вчера:\nкофе 350\nтакси 1200",
      "11.11\nкофе 350\nтакси 1200",
    ],
  );

  const mixed: readonly (readonly [string, readonly Want[]])[] = [
    ["вчера кофе 350\nсегодня такси 1200", [{ ...coffee, day: YESTERDAY }, taxi]],
    [
      "5.11 кофе 350\n6.11 такси 1200",
      [
        { ...coffee, day: "2026-11-05" },
        { ...taxi, day: "2026-11-06" },
      ],
    ],
    ["+5000 от мамы\nкофе 350", [received(5000_00, { has: "мам" }), coffee]],
    ["кофе 350, +5000 от мамы", [coffee, received(5000_00, { has: "мам" })]],
    ["зп 180 000\nаренда 45 000", [received(180_000_00, { has: "зп" }), spent(45_000_00, { note: "аренда" })]],
    ["кофе 350\nснял 5000", [coffee, moved(5000_00, { to: "cash" })]],
    ["кофе 350\nобед 12 евро", [coffee, spent(12_00, { note: "обед", currency: "EUR" })]],
    [
      "кофе 350 наличными, такси 1200 картой",
      [
        { ...coffee, account: "cash" },
        { ...taxi, account: "card" },
      ],
    ],
    [
      "кофе 350 нал\nтакси 1200 карта",
      [
        { ...coffee, account: "cash" },
        { ...taxi, account: "card" },
      ],
    ],
    [
      "хлеб 120, молоко 150, сыр 480",
      [spent(120_00, { note: "хлеб" }), spent(150_00, { note: "молоко" }), spent(480_00, { note: "сыр" })],
    ],
    ["кофе 350,булочка 120,сок 90", [coffee, spent(120_00, { note: "булочка" }), spent(90_00, { note: "сок" })]],
    // A comma is a decimal mark and a separator in the same line.
    ["кофе 3,50, такси 12,30", [spent(3_50, { note: "кофе" }), spent(12_30, { note: "такси" })]],
    ["хлеб 120,50, молоко 150", [spent(120_50, { note: "хлеб" }), spent(150_00, { note: "молоко" })]],
    ["молоко 150,50 хлеб 90,30", [spent(150_50, { note: "молоко" }), spent(90_30, { note: "хлеб" })]],
    ["сыр 1 234,56, хлеб 90", [spent(1234_56, { note: "сыр" }), spent(90_00, { note: "хлеб" })]],
  ];
  describe("different things in one message", () => {
    for (const [message, wants] of mixed) test(message, () => expectAll(message, wants));
  });

  each("one entry that looks like several", [
    ["молоко, хлеб, сыр 890", spent(890_00, { has: "сыр" })],
    ["кофе, булочка 450", spent(450_00, { has: "кофе" })],
    ["кофе и булочка 450", spent(450_00, { note: "кофе и булочка" })],
    ["кофе + булочка 450", spent(450_00, { has: "булочка" })],
    ["кофе плюс булочка 450", spent(450_00, { has: "булочка" })],
    ["продукты 2300 (хлеб, молоко, сыр)", spent(2300_00, { has: "продукты" })],
    ["красное и белое 1300", spent(1300_00, { note: "красное и белое" })],
    ["ужин, на двоих, 4500", spent(4500_00, { has: "ужин" })],
  ]);

  it("quotes the piece of the message each entry was read from", () => {
    const items = readMessage("кофе 350\nтакси 1200", CONTEXT);
    expect(items.map((item) => item.source)).toEqual(["кофе 350", "такси 1200"]);
  });
});

describe("dates", () => {
  const taxiOn = (day: string): Want => spent(1200_00, { note: "такси", day, dated: true });

  same("today", taxiOn(TODAY), [
    "сегодня такси 1200",
    "такси сегодня 1200",
    "такси 1200 сегодня",
    "сегодня утром такси 1200",
    "12 ноября такси 1200",
    "12.11 такси 1200",
  ]);

  same("yesterday", taxiOn(YESTERDAY), [
    "вчера такси 1200",
    "Вчера такси 1200",
    "вчера 1200 такси",
    "вчера на такси 1200",
    "такси вчера 1200",
    "такси 1200 вчера",
    "1200 такси вчера",
    "такси 1200, вчера",
    "такси 1200 (вчера)",
    "такси 1200 за вчера",
    "вчера вечером такси 1200",
    "вчера потратил 1200 на такси",
    "потратил вчера 1200 на такси",
    "11.11 такси 1200",
    "такси 1200 11.11",
    "11 ноября такси 1200",
    "11 числа такси 1200",
    "в среду такси 1200",
    "такси в среду 1200",
    "такси 1200 в среду",
    "ср такси 1200",
  ]);

  same("a week ago, 5 November", taxiOn("2026-11-05"), [
    "5.11 такси 1200",
    "05.11 такси 1200",
    "5/11 такси 1200",
    "такси 5.11 1200",
    "такси 1200 5.11",
    "такси 1200 05.11",
    "5.11.26 такси 1200",
    "05.11.2026 такси 1200",
    "2026-11-05 такси 1200",
    "5 ноября такси 1200",
    "5 Ноября такси 1200",
    "5 ноя такси 1200",
    "5 ноября 2026 такси 1200",
    "за 5 ноября такси 1200",
    "такси 5 ноября 1200",
    "такси 1200 5 ноября",
    "1200 такси 5 ноября",
    "5-го такси 1200",
    "5го такси 1200",
    "5 числа такси 1200",
    "такси 1200 5 числа",
    "неделю назад такси 1200",
    "такси 1200 неделю назад",
    "7 дней назад такси 1200",
    "в прошлый четверг такси 1200",
  ]);

  each("weekdays, distances and other months", [
    ["позавчера такси 1200", taxiOn("2026-11-10")],
    ["такси 1200 позавчера", taxiOn("2026-11-10")],
    ["2 дня назад такси 1200", taxiOn("2026-11-10")],
    ["два дня назад такси 1200", taxiOn("2026-11-10")],
    ["во вторник такси 1200", taxiOn("2026-11-10")],
    ["вт такси 1200", taxiOn("2026-11-10")],
    ["3 дня назад такси 1200", taxiOn("2026-11-09")],
    ["в понедельник такси 1200", taxiOn("2026-11-09")],
    ["в пн такси 1200", taxiOn("2026-11-09")],
    ["в воскресенье такси 1200", taxiOn("2026-11-08")],
    ["в прошлое воскресенье такси 1200", taxiOn("2026-11-08")],
    ["в субботу такси 1200", taxiOn("2026-11-07")],
    ["такси 1200 в сб", taxiOn("2026-11-07")],
    ["в пятницу такси 1200", taxiOn("2026-11-06")],
    ["в прошлую пятницу такси 1200", taxiOn("2026-11-06")],
    ["1 ноября такси 1200", taxiOn("2026-11-01")],
    ["31 числа такси 1200", taxiOn("2026-10-31")],
    ["28 октября такси 1200", taxiOn("2026-10-28")],
    ["28.10 такси 1200", taxiOn("2026-10-28")],
    ["месяц назад такси 1200", taxiOn("2026-10-12")],
    ["1 сентября такси 1200", taxiOn("2026-09-01")],
    ["3 мая такси 1200", taxiOn("2026-05-03")],
    ["1 января такси 1200", taxiOn("2026-01-01")],
    ["вчерв такси 1200", taxiOn(YESTERDAY)],
    ["позвчера такси 1200", taxiOn("2026-11-10")],
    ["05.11.2025 такси 1200", taxiOn("2025-11-05")],
    ["5 ноября 2025 такси 1200", taxiOn("2025-11-05")],
    ["29.02.2024 такси 1200", taxiOn("2024-02-29")],
    ["1200 вчера", spent(1200_00, { note: "", day: YESTERDAY })],
    ["вчера 1200", spent(1200_00, { note: "", day: YESTERDAY })],
    ["5 ноября 350", spent(350_00, { note: "", day: "2026-11-05" })],
  ]);

  same("a day that has not come", { type: "unclear", reason: "future_date" }, [
    "завтра такси 1200",
    "такси 1200 завтра",
    "послезавтра такси 1200",
    "13.11.2026 такси 1200",
    "15 ноября 2026 такси 1200",
    "01.01.2027 такси 1200",
    "31 декабря такси 1200",
    "24.12 такси 1200",
  ]);

  same("a day that does not exist", { type: "unclear", reason: "no_such_day" }, [
    "31.02 такси 1200",
    "30 февраля такси 1200",
    "31 ноября такси 1200",
    "31.11 такси 1200",
    "29.02.2026 такси 1200",
  ]);
});

describe("amounts", () => {
  same("five thousand", spent(5000_00, { note: "продукты" }), [
    "продукты 5000",
    "продукты 5 000",
    "продукты 5.000",
    "продукты 5000,00",
    "продукты 5000.00",
    "продукты 5к",
    "продукты 5К",
    "продукты 5 к",
    "продукты 5k",
    "продукты 5тыс",
    "продукты 5 тыс",
    "продукты 5 тыс.",
    "продукты 5 тысяч",
    "продукты 5 тыщ",
    "продукты 5 косарей",
    "5к продукты",
    "5к на продукты",
    "5 тысяч на продукты",
  ]);

  same("one and a half thousand", spent(1500_00, { note: "продукты" }), [
    "продукты 1500",
    "продукты 1 500",
    "продукты 1,5к",
    "продукты 1.5к",
    "продукты 1,5 тыс",
    "продукты 1.5 тысячи",
    "1,5к продукты",
  ]);

  same("with a fraction", spent(1234_56, { note: "продукты" }), [
    "продукты 1234,56",
    "продукты 1234.56",
    "продукты 1 234,56",
    "продукты 1 234.56",
    "продукты 1\u00A0234,56",
    "продукты 1\u202F234,56",
    "продукты 1.234,56",
    "продукты 1,234.56",
    "1 234,56 продукты",
  ]);

  each("small, large and rounded", [
    ["пакет 0,99", spent(99, { note: "пакет" })],
    ["хлеб 99,90", spent(99_90, { note: "хлеб" })],
    ["хлеб 99,9", spent(99_90, { note: "хлеб" })],
    ["ремонт 12,5к", spent(12_500_00, { note: "ремонт" })],
    ["ремонт 120 тыс", spent(120_000_00, { note: "ремонт" })],
    ["машина 1 200 000", spent(1_200_000_00, { note: "машина" })],
    ["машина 1.200.000", spent(1_200_000_00, { note: "машина" })],
    ["машина 1,2 млн", spent(1_200_000_00, { note: "машина" })],
    ["машина 2 миллиона", spent(2_000_000_00, { note: "машина" })],
    ["12.50 кофе", spent(12_50, { note: "кофе" })],
    ["кофе 12.50", spent(12_50, { note: "кофе" })],
  ]);

  // Dictation writes some numbers out.
  each("in words", [
    ["такси пятьсот", spent(500_00, { note: "такси" })],
    ["кофе двести пятьдесят", spent(250_00, { note: "кофе" })],
    ["обед тысяча двести", spent(1200_00, { note: "обед" })],
    ["подарок две тысячи", spent(2000_00, { note: "подарок" })],
    ["продукты полторы тысячи", spent(1500_00, { note: "продукты" })],
    ["пять тысяч на продукты", spent(5000_00, { note: "продукты" })],
  ]);

  it("takes the decimal places of a bare amount from the currency it will be booked in", () => {
    const yen: ReadingContext = { ...CONTEXT, bareCurrency: "JPY", accounts: [] };
    expect(readMessage("суши 1200", yen).map((item) => item.reading)).toMatchObject([
      { type: "expense", note: "суши", amountMinor: 1200, currency: null },
    ]);
    expect(readMessage("суши 12.5", yen).map((item) => item.reading)).toMatchObject([{ type: "unclear" }]);
  });

  it("refuses an amount no ledger can hold", () => {
    expectAll("кофе 99999999999999999999", [{ type: "unclear", reason: "bad_amount" }]);
  });
});

describe("currencies", () => {
  const lunch = spent(12_00, { note: "обед", currency: "EUR", written: "EUR" });
  same("12 euros", lunch, [
    "обед 12 евро",
    "обед 12евро",
    "обед 12 eur",
    "обед 12 EUR",
    "обед 12eur",
    "обед 12€",
    "обед 12 €",
    "обед €12",
    "обед €12,00",
    "12 евро обед",
    "€12 обед",
    "12€ на обед",
    "обед за 12 евро",
    "потратил 12 евро на обед",
  ]);

  same("1200 roubles", spent(1200_00, { note: "такси", currency: "RUB", written: "RUB" }), [
    "такси 1200р",
    "такси 1200 р",
    "такси 1200р.",
    "такси 1200 руб",
    "такси 1200 руб.",
    "такси 1200руб",
    "такси 1200 рублей",
    "такси 1200₽",
    "такси 1200 ₽",
    "такси 1200 rub",
    "такси 1 200 р",
    "такси 1,2к рублей",
    "1200р такси",
    "1200 рублей на такси",
    "такси за 1200 рублей",
  ]);

  same("350 dinars", spent(350_00, { note: "кофе", currency: "RSD", written: "RSD" }), [
    "кофе 350 дин",
    "кофе 350 дин.",
    "кофе 350дин",
    "кофе 350 динар",
    "кофе 350 динаров",
    "кофе 350 динара",
    "кофе 350 rsd",
    "кофе 350 RSD",
    "кофе 350 рсд",
    "кофе 350 din",
    "350 динар кофе",
  ]);

  same("20 dollars", spent(20_00, { note: "книга", currency: "USD", written: "USD" }), [
    "книга $20",
    "книга 20$",
    "книга 20 $",
    "книга 20 usd",
    "книга 20 долларов",
    "книга 20 долл",
    "книга 20 баксов",
    "20 долларов книга",
  ]);

  each("other currencies", [
    ["кофе 4.50 gbp", spent(4_50, { note: "кофе", currency: "GBP" })],
    ["кофе £4.50", spent(4_50, { note: "кофе", currency: "GBP" })],
    ["кофе 4,50 фунтов", spent(4_50, { note: "кофе", currency: "GBP" })],
    ["кофе 3.50 евро", spent(3_50, { note: "кофе", currency: "EUR" })],
    ["обед 21 доллар", spent(21_00, { note: "обед", currency: "USD" })],
    ["обед 3000 тенге", spent(3000_00, { note: "обед", currency: "KZT" })],
    ["обед 500 гривен", spent(500_00, { note: "обед", currency: "UAH" })],
    ["обед 30 лари", spent(30_00, { note: "обед", currency: "GEL" })],
    ["обед 50 злотых", spent(50_00, { note: "обед", currency: "PLN" })],
    ["обед 300 лир", spent(300_00, { note: "обед", currency: "TRY" })],
    ["продукты 5 т.р.", spent(5000_00, { note: "продукты", currency: "RUB" })],
    ["продукты 5тр", spent(5000_00, { note: "продукты", currency: "RUB" })],
    ["такси 350 рублей 50 копеек", spent(350_50, { note: "такси", currency: "RUB" })],
    ["350р", spent(350_00, { note: "", currency: "RUB" })],
    ["+500 евро от мамы", received(500_00, { has: "мам", currency: "EUR" })],
    ["возврат билеты 80 евро", refunded(80_00, { has: "билет", currency: "EUR" })],
  ]);

  // The bot picks the account by this difference, so silence must stay silence.
  same("no currency in the text", spent(350_00, { written: null }), ["кофе 350", "350 кофе", "350", "евроспин 350"]);
});

describe("an account named in the entry", () => {
  const coffeeFrom = (account: string): Want => spent(350_00, { note: "кофе", account });

  same("cash", coffeeFrom("cash"), [
    "кофе 350 наличными",
    "кофе 350 наличные",
    "кофе 350 наличка",
    "кофе 350 наличкой",
    "кофе 350 налом",
    "кофе 350 нал",
    "кофе 350 (нал)",
    "кофе 350, наличные",
    "кофе 350 с наличных",
    "кофе 350 с налички",
    "кофе 350 из наличных",
    "кофе 350 за наличные",
    "кофе наличными 350",
    "наличными кофе 350",
    "наличкой 350 кофе",
    "с наличных кофе 350",
    "потратил 350 наличными на кофе",
    "потратил 350 с наличных на кофе",
    "заплатил наличными 350 за кофе",
  ]);

  same("the card", coffeeFrom("card"), [
    "кофе 350 картой",
    "кофе 350 карта",
    "кофе 350, карта",
    "кофе 350 с карты",
    "кофе 350 по карте",
    "кофе картой 350",
    "кофе с карты 350",
    "картой 350 кофе",
    "с карты кофе 350",
    "заплатил картой 350 за кофе",
    "с карты 350 на кофе",
  ]);

  same("the personal card", coffeeFrom("personal"), [
    "кофе 350 с личной",
    "кофе 350 с личной карты",
    "кофе 350 личной картой",
    "кофе 350 карта личная",
    "кофе 350 личная карта",
    "с личной кофе 350",
    "с личной карты кофе 350",
  ]);

  each("other accounts and other entries", [
    // The account gives a bare amount its currency.
    ["обед 12 с евро", spent(12_00, { note: "обед", account: "euro", currency: "EUR" })],
    ["обед 12 евро с евро", spent(12_00, { note: "обед", account: "euro", currency: "EUR" })],
    ["такси 500 с рублей", spent(500_00, { note: "такси", account: "roubles", currency: "RUB" })],
    ["с карты на такси 1200", spent(1200_00, { note: "такси", account: "card" })],
    ["с наличных на продукты 2300", spent(2300_00, { note: "продукты", account: "cash" })],
    ["с карты за интернет 2500", spent(2500_00, { note: "интернет", account: "card" })],
    ["закинул 500 на телефон с карты", spent(500_00, { has: "телефон", account: "card" })],
    ["вчера такси 1200 наличными", spent(1200_00, { note: "такси", account: "cash", day: YESTERDAY })],
    ["зп 180000 на карту", received(180_000_00, { has: "зп", account: "card" })],
    ["зп пришла на карту 180к", received(180_000_00, { has: "зп", account: "card" })],
    ["+5000 от мамы на личную", received(5000_00, { has: "мам", account: "personal" })],
    ["мама скинула 5000 на карту", received(5000_00, { has: "мам", account: "card" })],
    ["пришло 5000 на личную карту", received(5000_00, { account: "personal" })],
    ["получил 3000 наличными", received(3000_00, { account: "cash" })],
    ["продал велик 15000 наличными", received(15_000_00, { has: "велик", account: "cash" })],
    ["вернули 5000 за кроссовки на карту", refunded(5000_00, { has: "кроссов", account: "card" })],
  ]);
});

describe("a category named in the entry", () => {
  same("lunch under food", spent(1200_00, { note: "обед", category: "food" }), [
    "обед 1200 #еда",
    "обед 1200 #Еда",
    "#еда обед 1200",
    "обед #еда 1200",
    "обед 1200 еда",
    "обед 1200, еда",
    "обед 1200 (еда)",
    "обед 1200 категория еда",
    "обед 1200 в категорию еда",
    "обед 1200, категория: еда",
  ]);

  each("other categories", [
    ["такси 1200 транспорт", spent(1200_00, { note: "такси", category: "transport" })],
    ["аптека 900 здоровье", spent(900_00, { note: "аптека", category: "health" })],
    ["музыка 299 р #подписки", spent(299_00, { note: "музыка", category: "subscriptions", currency: "RUB" })],
    ["вчера обед 1200 #кафе", spent(1200_00, { note: "обед", category: "cafe", day: YESTERDAY })],
    ["возврат билет 900 #транспорт", refunded(900_00, { has: "билет", category: "transport" })],
    // A tag may name a category that does not exist yet.
    ["обед 1200 #еда_вне_дома", spent(1200_00, { note: "обед", category: "еда вне дома" })],
    ["куртка 9000 #одежда", spent(9000_00, { note: "куртка", category: "одежда" })],
  ]);

  describe("the note is the category itself", () => {
    const cases = [
      ["еда 1200", "food"],
      ["кафе 1200", "cafe"],
      ["транспорт 1200", "transport"],
      ["подписки 1200", "subscriptions"],
      ["на еду 1200", "food"],
      ["потратил 1200 на транспорт", "transport"],
    ] as const;
    for (const [phrase, category] of cases) {
      // Naming it and guessing it end in the same place, so either will do.
      test(phrase, () => {
        expectAll(phrase, [spent(1200_00)]);
        const [reading] = readings(phrase);
        if (reading?.type !== "expense") throw new Error("expected an expense");
        const filed = reading.categoryId ?? guessCategory(reading.note, { categories: CATEGORIES, notes: [] });
        expect(filed).toBe(category);
      });
    }
  });
});

describe("traps: numbers that are not the amount", () => {
  each("quantities", [
    ["2 кофе 700", spent(700_00, { has: "кофе" })],
    ["кофе 2 шт 700", spent(700_00, { has: "кофе" })],
    ["за 2 кофе 700", spent(700_00, { has: "кофе" })],
    ["1.5 литра молока 200", spent(200_00, { note: "1.5 литра молока" })],
    ["молоко 2 литра 240", spent(240_00, { note: "молоко 2 литра" })],
    ["яйца 10 шт 250", spent(250_00, { has: "яйца" })],
    ["яблоки 2 кг 340", spent(340_00, { note: "яблоки 2 кг" })],
    ["яблоки 1,5кг 340", spent(340_00, { has: "яблоки" })],
    ["500 г сыра 780", spent(780_00, { has: "сыр" })],
    ["сыр 500г 780", spent(780_00, { has: "сыр" })],
    ["кола 0,5 120", spent(120_00, { has: "кола" })],
    ["бензин 40 л 7200", spent(7200_00, { has: "бензин" })],
    ["бензин 30л 5700", spent(5700_00, { has: "бензин" })],
    ["пеленки 60 шт 1100", spent(1100_00, { has: "пеленки" })],
    ["такси 12 км 980", spent(980_00, { has: "такси" })],
    ["парковка 2 часа 300", spent(300_00, { has: "парковка" })],
    ["отель 3 ночи 24000", spent(24_000_00, { has: "отель" })],
    ["интернет за 3 месяца 7500", spent(7500_00, { has: "интернет" })],
    ["абонемент на 12 занятий 9600", spent(9600_00, { has: "абонемент" })],
    ["скидка 20% куртка 8000", spent(8000_00, { has: "куртка" })],
    ["чаевые 10% 350", spent(350_00, { has: "чаевые" })],
    ["1+1 пицца 1200", spent(1200_00, { has: "пицца" })],
  ]);

  each("a quantity and the price of one", [
    ["2 кофе по 350", spent(700_00, { has: "кофе" })],
    ["3 билета по 500", spent(1500_00, { has: "билет" })],
    ["такси 2 раза по 600", spent(1200_00, { has: "такси" })],
  ]);

  each("models, sizes and names with digits", [
    ["айфон 15 90000", spent(90_000_00, { note: "айфон 15" })],
    ["iphone 15 pro 120000", spent(120_000_00, { note: "iphone 15 pro" })],
    ["чехол для iphone 14 1500", spent(1500_00, { note: "чехол для iphone 14" })],
    ["ps5 60000", spent(60_000_00, { note: "ps5" })],
    ["наушники wh-1000xm5 32000", spent(32_000_00, { note: "наушники wh-1000xm5" })],
    ["кроссовки 42 размер 9000", spent(9000_00, { note: "кроссовки 42 размер" })],
    ["кроссовки нб 574 9800", spent(9800_00, { note: "кроссовки нб 574" })],
    ["лампочка е27 250", spent(250_00, { note: "лампочка е27" })],
    ["масло 5w30 3200", spent(3200_00, { note: "масло 5w30" })],
    ["бензин 95 7200", spent(7200_00, { note: "бензин 95" })],
    ["витамин b12 900", spent(900_00, { note: "витамин b12" })],
    ["витамин д3 1200", spent(1200_00, { note: "витамин д3" })],
    ["омега 3 1400", spent(1400_00, { note: "омега 3" })],
    ["кофе 3в1 120", spent(120_00, { note: "кофе 3в1" })],
    ["7up 120", spent(120_00, { note: "7up" })],
    ["кино 3d 900", spent(900_00, { note: "кино 3d" })],
    ["фильм 1917 450", spent(450_00, { note: "фильм 1917" })],
    ["5ка 890", spent(890_00, { note: "5ка" })],
    ["1000 мелочей 450", spent(450_00, { note: "1000 мелочей" })],
    ["1с курсы 5000", spent(5000_00, { note: "1с курсы" })],
    // `к` and `м` after a digit are not always thousands and millions.
    ["4к монитор 35000", spent(35_000_00, { has: "монитор" })],
    ["монитор 4к 35000", spent(35_000_00, { has: "монитор" })],
    ["рулетка 5м 600", spent(600_00, { has: "рулетка" })],
    ["кабель 2 м 450", spent(450_00, { has: "кабель" })],
  ]);

  each("addresses, times, phones and order numbers", [
    ["такси до ленина 15 1450", spent(1450_00, { has: "ленина" })],
    ["дом 5 квартира 12 уборка 3000", spent(3000_00, { has: "уборка" })],
    ["вчера в 18:30 такси 1200", spent(1200_00, { has: "такси", day: YESTERDAY })],
    ["вчера такси 1200 в 18:30", spent(1200_00, { has: "такси", day: YESTERDAY })],
    ["в 9:40 кофе 350", spent(350_00, { has: "кофе" })],
    ["кофе 350 9:40", spent(350_00, { has: "кофе" })],
    ["закинул 500 на 89990000000", spent(500_00)],
    ["мтс +79990000000 500", spent(500_00, { has: "мтс" })],
    ["телефон 8 999 000-00-00 500", spent(500_00, { has: "телефон" })],
    ["заказ №123456 2300", spent(2300_00, { has: "заказ" })],
  ]);

  each("dates that are not the day of the entry", [
    ["квартплата 8900 за октябрь", spent(8900_00, { has: "квартплата" })],
    ["интернет за ноябрь 2500", spent(2500_00, { has: "интернет" })],
    ["коммуналка за сентябрь 7600", spent(7600_00, { has: "коммуналка" })],
    ["налог за 2025 год 12000", spent(12_000_00, { has: "налог" })],
    ["подарок на 8 марта 3000", spent(3000_00, { has: "подарок" })],
    ["билеты на завтра 1800", spent(1800_00, { has: "билеты" })],
    ["билеты на 15 ноября 4200", spent(4200_00, { has: "билеты" })],
    ["билеты на 24 декабря 6800", spent(6800_00, { has: "билеты" })],
    ["7 пятниц 2300", spent(2300_00, { note: "7 пятниц" })],
    ["2 майки 2400", spent(2400_00, { note: "2 майки" })],
    ["майка 1200", spent(1200_00, { note: "майка" })],
    ["средство для посуды 350", spent(350_00, { note: "средство для посуды" })],
    ["воскресная школа 2000", spent(2000_00, { note: "воскресная школа" })],
  ]);

  each("dates next to amounts", [
    ["10.11 рынок 1500", spent(1500_00, { note: "рынок", day: "2026-11-10" })],
    ["рынок 1500 10.11", spent(1500_00, { note: "рынок", day: "2026-11-10" })],
    ["рынок 12.50 10.11", spent(12_50, { note: "рынок", day: "2026-11-10" })],
    ["25 мая 900 цветы", spent(900_00, { note: "цветы", day: "2026-05-25" })],
    ["20 такси", spent(20_00, { note: "такси" })],
  ]);

  each("slips of a hurried thumb", [
    ["кофе350", spent(350_00, { note: "кофе" })],
    ["350кофе", spent(350_00, { note: "кофе" })],
    ["кофе,350", spent(350_00, { note: "кофе" })],
    ["кофе 350 .", spent(350_00, { note: "кофе" })],
  ]);
});

describe("traps: who gave and who took", () => {
  same("lent", spent(5000_00), [
    "дал в долг 5000",
    "дал в долг Саше 5000",
    "дал Саше 5000 в долг",
    "дала взаймы Саше 5000",
    "одолжил Саше 5000",
  ]);

  same("borrowed", received(5000_00), [
    "взял в долг 5000",
    "взял в долг у Саши 5000",
    "взяла взаймы у Саши 5000",
    "занял у Саши 5000",
    "занял 5000 у Саши",
    "одолжил у Саши 5000",
  ]);

  same("paid back", spent(5000_00, { has: "саш" }), [
    "вернул Саше 5000",
    "вернул долг Саше 5000",
    "вернула Саше долг 5000",
    "отдал Саше 5000",
    "отдал долг Саше 5000",
  ]);

  same("was paid back", { flow: "in", draft: false, amount: 5000_00, day: TODAY, has: "саш" }, [
    "Саша вернул 5000",
    "Саша вернул долг 5000",
    "Саша отдал долг 5000",
    "Саша отдал 5000",
  ]);

  same("pays the nanny", spent(30_000_00, { has: "нян" }), [
    "зарплата няне 30000",
    "зп няне 30000",
    "няне зарплата 30000",
    "выдал зарплату няне 30000",
    "заплатил няне 30000",
    "няня 30000",
  ]);

  each("one verb, two directions", [
    ["мама дала 5000", received(5000_00, { has: "мам" })],
    ["дал маме 5000", spent(5000_00, { has: "мам" })],
    ["на карту 5000 от мамы", received(5000_00, { has: "мам", account: "card" })],
    ["дал аванс рабочим 20000", spent(20_000_00, { has: "рабочим" })],
    ["мне вернули долг 5000", { flow: "in", amount: 5000_00 }],
    ["Маша вернула 1500 за обед", { flow: "in", amount: 1500_00, has: "обед" }],
    ["получил штраф 500", spent(500_00, { has: "штраф" })],
    ["снял квартиру 45000", spent(45_000_00, { has: "квартир" })],
    ["снял номер в отеле 8000", spent(8000_00, { has: "отел" })],
    ["сдал квартиру 45000", received(45_000_00, { has: "квартир" })],
    ["поменял масло 6500", spent(6500_00, { has: "масло" })],
    ["поменял замок 3500", spent(3500_00, { has: "замок" })],
    ["отправил посылку 800", spent(800_00, { has: "посылк" })],
  ]);
});

describe("traps: words of the bot inside a note", () => {
  each("they stay in the note", [
    ["планшет 25000", spent(25_000_00, { note: "планшет" })],
    ["планетарий 900", spent(900_00, { note: "планетарий" })],
    ["плановый осмотр 5000", spent(5000_00, { note: "плановый осмотр" })],
    ["печать плана квартиры 600", spent(600_00, { has: "план" })],
    ["книга план побега 900", spent(900_00, { note: "книга план побега" })],
    ["журнал итоги 350", spent(350_00, { note: "журнал итоги" })],
    ["корпоратив итоги года 3000", spent(3000_00, { has: "корпоратив" })],
    ["продукты итого 3400", spent(3400_00, { has: "продукты" })],
    ["итого 3400 продукты", spent(3400_00, { has: "продукты" })],
    ["лимитированная фигурка 5000", spent(5000_00, { note: "лимитированная фигурка" })],
    ["тариф без лимита 900", spent(900_00, { note: "тариф без лимита" })],
    ["штраф за превышение лимита 2000", spent(2000_00, { has: "штраф" })],
    ["абонемент в зал 3500 на месяц", spent(3500_00, { has: "абонемент" })],
    ["проездной на месяц 3000", spent(3000_00, { has: "проездной" })],
    ["аренда за месяц 45000", spent(45_000_00, { has: "аренда" })],
    ["подписка на год 3990", spent(3990_00, { has: "подписка" })],
    ["перевод документов 4500", spent(4500_00, { has: "документ" })],
    ["переводчик 3000", spent(3000_00, { note: "переводчик" })],
    ["счета за свет 3400", spent(3400_00, { has: "свет" })],
    ["счет в ресторане 5600", spent(5600_00, { has: "ресторан" })],
    ["помощь маме 5000", spent(5000_00, { has: "маме" })],
    ["удалил зуб 6000", spent(6000_00, { has: "зуб" })],
    ["уборка 3000", spent(3000_00, { note: "уборка" })],
    ["штраф за отмену такси 300", spent(300_00, { has: "такси" })],
    ["повторный прием 2500", spent(2500_00, { note: "повторный прием" })],
    ["последний платеж за диван 5000", spent(5000_00, { has: "диван" })],
    ["приглашения на свадьбу 4000", spent(4000_00, { has: "свадьб" })],
    ["приложение для бега 500", spent(500_00, { note: "приложение для бега" })],
    ["балансировка колес 1600", spent(1600_00, { note: "балансировка колес" })],
    ["таблетки от головы 350", spent(350_00, { note: "таблетки от головы" })],
    ["ключ от дома 500", spent(500_00, { note: "ключ от дома" })],
  ]);

  each("small words belong to the note", [
    ["кофе с молоком 350", spent(350_00, { note: "кофе с молоком" })],
    ["блины с икрой 800", spent(800_00, { note: "блины с икрой" })],
    ["билет на поезд 2400", spent(2400_00, { note: "билет на поезд" })],
    ["ужин на двоих 4500", spent(4500_00, { note: "ужин на двоих" })],
    ["такси из аэропорта в центр 1800", spent(1800_00, { note: "такси из аэропорта в центр" })],
    ["такси с вокзала на дачу 1800", spent(1800_00, { note: "такси с вокзала на дачу" })],
    ["кофе с собой 250", spent(250_00, { note: "кофе с собой" })],
    ["сок 150", spent(150_00, { note: "сок" })],
    ["настолка 2500", spent(2500_00, { note: "настолка" })],
    ["заправка 5000", spent(5000_00, { note: "заправка" })],
  ]);

  each("nothing here is an account", [
    ["картошка 120", spent(120_00, { note: "картошка", account: null })],
    ["пирог с картошкой 300", spent(300_00, { note: "пирог с картошкой", account: null })],
    ["картина 5000", spent(5000_00, { note: "картина", account: null })],
    ["карта памяти 1500", spent(1500_00, { note: "карта памяти", account: null })],
    ["карта памяти 1500 с наличных", spent(1500_00, { note: "карта памяти", account: "cash" })],
    ["подарочная карта 3000", spent(3000_00, { note: "подарочная карта", account: null })],
    ["транспортная карта 1000", spent(1000_00, { has: "транспортная", account: null })],
    ["налог 12000", spent(12_000_00, { note: "налог", account: null })],
    ["наливка 900", spent(900_00, { note: "наливка", account: null })],
    ["личный врач 5000", spent(5000_00, { note: "личный врач", account: null })],
  ]);

  each("nothing here is a category", [
    ["такси до дома 900", spent(900_00, { note: "такси до дома", category: null })],
    ["такси домой 900", spent(900_00, { note: "такси домой", category: null })],
    ["домашний сыр 450", spent(450_00, { note: "домашний сыр", category: null })],
    ["кафельная плитка 8000", spent(8000_00, { note: "кафельная плитка", category: null })],
  ]);

  each("shops and services", [
    ["вкусвилл 1200", spent(1200_00, { note: "вкусвилл", account: null })],
    ["пятерочка 890", spent(890_00, { note: "пятерочка", account: null })],
    ["перекресток 2300", spent(2300_00, { note: "перекресток", account: null })],
    ["азбука вкуса 3200", spent(3200_00, { note: "азбука вкуса", account: null })],
    ["яндекс плюс 399", spent(399_00, { note: "яндекс плюс" })],
    ["м видео 15000", spent(15_000_00, { note: "м видео" })],
    ["h&m 4500", spent(4500_00, { note: "h&m" })],
    ["евроспин 1500", spent(1500_00, { note: "евроспин", currency: "RSD" })],
    ["евроремонт 50000", spent(50_000_00, { note: "евроремонт", currency: "RSD" })],
    ["динамо билет 1500", spent(1500_00, { note: "динамо билет", currency: "RSD", written: null })],
    ["city bus 150", spent(150_00, { note: "city bus", currency: "RSD", written: null })],
  ]);
});

const unclear = (reason: UnclearPhrase["reason"]): Want => ({ type: "unclear", reason });

describe("a list without clear marks", () => {
  const coffee = spent(350_00, { note: "кофе" });
  const ride = spent(900_00, { note: "такси" });

  several(
    "two purchases",
    [coffee, ride],
    [
      "кофе 350 такси 900",
      "350 кофе 900 такси",
      "кофе350такси900",
      "кофе-350, такси-900",
      "кофе - 350, такси - 900",
      "кофе: 350 такси: 900",
      "кофе, 350, такси, 900",
      "кофе 350,такси 900",
      "кофе 350. Такси 900.",
      "кофе 350! такси 900!",
      "кофе 350 + такси 900",
      "кофе 350 | такси 900",
      "кофе 350 а еще такси 900",
      "кофе 350, потом такси 900",
      "кофе\n350\nтакси\n900",
      "кофе 350\nтакси 900\nитого 1250",
      "кофе 350, такси 900 = 1250",
      "привет\nкофе 350\nтакси 900",
    ],
  );

  several(
    "the day of the whole list",
    [
      { ...coffee, day: YESTERDAY },
      { ...ride, day: YESTERDAY },
    ],
    [
      "вчера кофе 350 такси 900",
      "вчера: кофе 350, такси 900",
      "вчера потратил: кофе 350, такси 900",
      "кофе 350, такси 900, всё вчера",
      "кофе 350\nтакси 900\nвсё вчера",
      "траты за вчера:\nкофе 350\nтакси 900",
    ],
  );

  several(
    "the account of the whole list",
    [
      { ...coffee, account: "cash" },
      { ...ride, account: "cash" },
    ],
    [
      "наличными: кофе 350, такси 900",
      "наличными кофе 350, такси 900",
      "с наличных кофе 350, такси 900",
      "кофе 350, такси 900, всё наличными",
      "с наличных:\nкофе 350\nтакси 900",
      "кофе 350 нал, такси 900 нал",
    ],
  );

  describe("a part that leaves out what was said before", () => {
    const rows: readonly (readonly [string, readonly Want[]])[] = [
      ["такси 500, 600", [spent(500_00, { note: "такси" }), spent(600_00, { note: "такси" })]],
      ["такси туда 500, обратно 600", [spent(500_00, { has: "туда" }), spent(600_00, { note: "такси обратно" })]],
      ["перевел маме 5000, Саше 3000", [spent(5000_00, { has: "маме" }), spent(3000_00, { note: "перевод саше" })]],
      ["мама дала 3000, папа 2000", [received(3000_00, { has: "мам" }), received(2000_00, { has: "пап" })]],
      ["такси 700, но вернули 200", [spent(700_00, { note: "такси" }), refunded(200_00, { note: "такси" })]],
      ["кофе 3,5 евро, круассан 2", [spent(3_50, { currency: "EUR" }), spent(2_00, { currency: "EUR" })]],
      ["обед 12 евро, такси 700", [spent(12_00, { currency: "EUR" }), spent(700_00, { currency: "RSD" })]],
      ["перевел маме 5000 с комиссией 50", [spent(5000_00, { has: "маме" }), spent(50_00, { note: "комиссия" })]],
    ];
    for (const [text, wants] of rows) test(text, () => expectAll(text, wants));
  });

  describe("different kinds in one message", () => {
    const rows: readonly (readonly [string, readonly Want[]])[] = [
      ["снял 5000 и купил сыр 900", [moved(5000_00, { to: "cash" }), spent(900_00, { note: "сыр" })]],
      [
        "с карты на наличные 5000, такси 700",
        [moved(5000_00, { from: "card", to: "cash" }), spent(700_00, { account: null })],
      ],
      [
        "вернул куртку 5000 и купил джинсы 4500",
        [refunded(5000_00, { note: "куртка" }), spent(4500_00, { note: "джинсы" })],
      ],
      [
        "зп пришла 180000, отдал долг 5000 Пете",
        [received(180_000_00, { note: "зп" }), spent(5000_00, { has: "пете" })],
      ],
      [
        "карта 45000\nналичные 12000",
        [
          { type: "balance", account: "card" },
          { type: "balance", account: "cash" },
        ],
      ],
      [
        "на карте 5000 а наличных 3000",
        [
          { type: "balance", amount: 5000_00 },
          { type: "balance", amount: 3000_00 },
        ],
      ],
      [
        "бюджет еда 30000 кафе 10000",
        [
          { type: "limit", category: "food" },
          { type: "limit", category: "cafe" },
        ],
      ],
    ];
    for (const [text, wants] of rows) test(text, () => expectAll(text, wants));
  });
});

describe("two numbers and one price", () => {
  same("nothing says which was paid", unclear("bad_amount"), [
    "мангал 3400 с углями 1200",
    "обед 1200 с чаевыми 200",
    "такси 700 со скидкой 200",
    "обед 50% от 2400",
    "кофе 3 50",
    "кофе три пятьдесят",
  ]);

  each("one of them is the price", [
    ["куртка 12000 со скидкой 9000", spent(9000_00)],
    ["обед 1200, включая чаевые 200", spent(1200_00)],
    ["потратил в кафе 5400, из них 1200 на вино", spent(5400_00)],
    ["книга «1984» 900", spent(900_00)],
    ["фильм 1917 450", spent(450_00)],
    ['монитор 27" 25000', spent(25_000_00)],
    ["очки +1 2500", spent(2500_00)],
    ["витамин b12 700", spent(700_00)],
    ["теле2 500", spent(500_00, { note: "теле2" })],
    ["парковка с 9 до 12 300", spent(300_00)],
    ["щебень 5 т 20000", spent(20_000_00)],
    ["2 пачки по 200 г 500", spent(500_00)],
  ]);

  each("they make the price together", [
    ["такси 700 минус 200", spent(500_00, { note: "такси" })],
    ["обед 1200 плюс 200 чаевых", spent(1400_00, { has: "обед" })],
    ["ужин 1200/2", spent(600_00, { note: "ужин" })],
    ["чай и булка по 120", spent(240_00, { note: "чай и булка" })],
    ["перевел Пете и Маше по 2000", spent(4000_00, { has: "пете и маше" })],
    ["3 билета 1200 каждый", spent(3600_00, { has: "билета" })],
    ["проезд 2 раза по 65", spent(130_00, { has: "проезд" })],
    ["такси 2 с половиной тысячи", spent(2500_00, { note: "такси" })],
    ["аренда 45т", spent(45_000_00, { note: "аренда" })],
    ["такси тысяча двести рублей", spent(1200_00, { currency: "RUB", account: null })],
    ["обед 50 белорусских рублей", spent(50_00, { currency: "BYN" })],
    ["кофе рублей 300", spent(300_00, { currency: "RUB", note: "кофе" })],
  ]);
});

describe("who paid whom", () => {
  each("money that came in", [
    ["папа положил на карту 5000", received(5000_00, { account: "card" })],
    ["мне положили на карту 5000", received(5000_00, { account: "card" })],
    ["взял у мамы 5000 до зарплаты", received(5000_00, { has: "у мамы" })],
    ["страховая выплатила 15000", received(15_000_00)],
    ["возместили такси 1500", received(1500_00, { note: "такси" })],
    ["выплата по страховке 15000", received(15_000_00)],
    ["у нас купили машину 500000", received(500_000_00, { note: "машина" })],
    ["провел урок 2000", received(2000_00, { has: "урок" })],
    ["клиент 5000", received(5000_00, { note: "клиент" })],
    ["Жора вернул 700", received(700_00, { has: "жора" })],
    ["сдал машину в аренду 15000", received(15_000_00, { has: "машина" })],
    ["проценты по вкладу 300", received(300_00)],
    ["вернулась предоплата 1500", refunded(1500_00, { note: "предоплата" })],
    ["отменил бронь 5600", refunded(5600_00, { has: "бронь" })],
  ]);

  each("money that went out", [
    ["сосед занял 1000", spent(1000_00, { has: "сосед" })],
    ["зарплата няни 30000", spent(30_000_00, { has: "няни" })],
    ["выплата по кредиту 15000", spent(15_000_00, { has: "кредиту" })],
    ["проценты по кредиту 1500", spent(1500_00, { has: "кредиту" })],
    ["сдал куртку в химчистку 1500", spent(1500_00, { note: "куртка в химчистку" })],
    ["взял у Пети велосипед 5000", spent(5000_00, { has: "велосипед" })],
    ["взял в кредит холодильник 60000", spent(60_000_00, { note: "холодильник в кредит" })],
    ["муж положил на телефон 500", spent(500_00, { has: "телефон" })],
    ["пришла посылка 3400", spent(3400_00, { has: "посылка" })],
    ["закинул маме на карту 5000", spent(5000_00, { note: "перевод маме на карту" })],
  ]);

  same("it did not happen", unclear("not_understood"), [
    "не купил кофе 350",
    "чуть не купил телефон за 45000",
    "сегодня ничего не купил",
  ]);

  same("nobody has paid yet", unclear("owed"), ["Петя должен мне 700", "должен Пете 5000", "мне должны 5000"]);

  same("it is still ahead", unclear("not_yet"), [
    "хочу купить телефон 45000",
    "надо заплатить за интернет 1500",
    "надо заплатить 3000",
    "запланируй страховку 15000 на 15 декабря",
  ]);
});

describe("what else a day and a rhythm can be", () => {
  each("a stretch of time", [
    ["на прошлой неделе бар 4000", spent(4000_00, { note: "бар", day: "2026-11-08", dated: true })],
    ["в прошлом месяце ремонт 8000", spent(8000_00, { note: "ремонт", day: "2026-10-31" })],
    ["полгода назад ремонт 8000", spent(8000_00, { note: "ремонт", day: "2026-05-12" })],
    ["час назад кофе 350", spent(350_00, { note: "кофе", day: TODAY })],
    ["билеты на следующую неделю 5000", spent(5000_00, { note: "билеты на следующую неделю" })],
    ["аванс 40000 в следующем месяце", { type: "plan", month: "2026-12", once: true }],
  ]);

  same("a day of the coming week is a slip or a plan", unclear("future_date"), [
    "кофе 350 13 ноября",
    "через неделю страховка 15000",
    "в следующем месяце ремонт 20000",
    "на следующей неделе врач 5000",
  ]);

  same("a rhythm the bot does not keep", unclear("other_rhythm"), [
    "каждую пятницу бар 4000",
    "зал 4500 каждые 2 недели",
    "страховка 15000 раз в год",
  ]);

  same("a plan has one day", unclear("two_days"), ["зарплата каждый месяц 10 и 25"]);

  each("a month in other words", [
    ["нетфликс 999/мес", { type: "regular", amount: 999_00, note: "нетфликс" }],
    ["нетфликс 999 раз в месяц", { type: "regular", amount: 999_00, note: "нетфликс" }],
    ["плачу за квартиру 45000 каждого 5 числа", { type: "regular", monthDay: 5, note: "квартира" }],
    ["лимит на кафе 15000 вместо 10000", { type: "limit", category: "cafe", amount: 15_000_00 }],
    ["не тратить на кафе больше 10000", { type: "limit", category: "cafe", amount: 10_000_00 }],
    ["на евро счете 200", { type: "balance", account: "euro", amount: 200_00 }],
    ["баланс карты стал 5000", { type: "balance", account: "card", amount: 5000_00 }],
  ]);
});

describe("talk that is not an entry", () => {
  same("nobody can answer that", unclear("not_understood"), [
    "как удалить запись",
    "сколько будет 2+2",
    "курс евро 117",
    "ничего не работает",
    "удали кофе 350",
  ]);

  each("small talk around an entry", [
    ["добрый день, такси 700", spent(700_00, { note: "такси" })],
    ["запиши что я потратил 700 на такси", spent(700_00, { note: "такси" })],
    ["новый расход: такси 700", spent(700_00, { note: "такси" })],
    ["новый телефон 45000", spent(45_000_00, { note: "новый телефон" })],
  ]);
});

describe("a forwarded bank message", () => {
  each("the operation counts, the balance after it does not", [
    [
      "Покупка 1 250,00 RSD MAXI BEOGRAD Карта *1234 Доступно 45 320,10 RSD",
      spent(1250_00, { written: "RSD", has: "maxi", lacks: "доступно" }),
    ],
    [
      "Покупка\nMAXI BEOGRAD\n1 250,00 RSD\nДоступно: 45 320,10 RSD",
      spent(1250_00, { written: "RSD", has: "maxi", lacks: "доступно" }),
    ],
    ["Списание 890.00 RUB, PRODUKTY 24. Баланс: 12 340.55 RUB", spent(890_00, { currency: "RUB", has: "produkty" })],
    ["Карта *1234: покупка 3 400 р. LENTA. Доступно: 20 500 р.", spent(3400_00, { currency: "RUB", has: "lenta" })],
    ["Оплата 9,99 EUR NETFLIX.COM. Остаток 340,12 EUR", spent(9_99, { currency: "EUR", has: "netflix" })],
    ["11.11.2026 18:05 Покупка 540,00 RSD PEKARA CENTAR", spent(540_00, { day: YESTERDAY, has: "pekara" })],
    ["Зачисление 180 000,00 RSD. Заработная плата. Баланс 225 320,10 RSD", received(180_000_00, { written: "RSD" })],
    ["Перевод от Ивана И. 5 000 р. Баланс 17 340 р.", received(5000_00, { currency: "RUB", has: "иван" })],
    ["Возврат 2 300,00 RSD MAXI. Доступно 47 620,10 RSD", refunded(2300_00, { written: "RSD", has: "maxi" })],
    ["Снятие наличных 10 000,00 RSD ATM BEOGRAD. Доступно 35 320,10 RSD", moved(10_000_00, { to: "cash" })],
    ["Доступно 45 320,10 RSD. Покупка 1 250,00 RSD MAXI", spent(1250_00, { written: "RSD", has: "maxi" })],
    ["Снятие наличных 5000 р. ATM 123", moved(5000_00, { currency: "RUB" })],
    ["Вы перевели 5000 р. Анна П.", spent(5000_00, { currency: "RUB", has: "анна" })],
  ]);

  describe("nothing happened, so nothing is written", () => {
    for (const message of [
      "Код подтверждения 482193. Никому его не сообщайте",
      "Отказ: недостаточно средств. Покупка 1 250,00 RSD MAXI",
    ]) {
      test(message, () => {
        const written = readings(message).filter((reading) => "amountMinor" in reading);
        expect(written).toEqual([]);
      });
    }
  });
});

describe("a greeting is not an entry", () => {
  same("hello", { type: "hello" }, ["привет", "Привет!", "здравствуйте", "добрый день", "доброе утро"]);
  same("thanks", { type: "thanks" }, ["спасибо", "Спасибо!", "спасибо большое", "спс", "благодарю"]);
});

/** A correction in the same terms as an entry. What it leaves alone is absent. */
type Change = {
  readonly remove?: true;
  readonly kind?: Correction["kind"];
  readonly amount?: number;
  readonly currency?: string;
  readonly note?: string;
  readonly day?: string;
  readonly account?: string;
  readonly category?: string;
};

function changeOf(text: string): Change {
  const found = readCorrection(text, CONTEXT);
  if (found === null) return {};
  const category = categoryOf(found.categoryId, found.categoryName);
  return {
    ...(found.remove === true ? { remove: true } : {}),
    ...(found.kind === undefined ? {} : { kind: found.kind }),
    ...(found.amountMinor === undefined ? {} : { amount: found.amountMinor }),
    ...(found.currency === undefined ? {} : { currency: found.currency }),
    ...(found.note === undefined ? {} : { note: plain(found.note) }),
    ...(found.occurredAt === undefined ? {} : { day: localDay(new Date(found.occurredAt), ZONE) }),
    ...(found.accountId === undefined ? {} : { account: found.accountId }),
    ...(category === null ? {} : { category }),
  };
}

/** Every wording changes exactly this and nothing else. */
function changes(meaning: string, want: Change, phrases: readonly string[]): void {
  describe(meaning, () => {
    for (const phrase of phrases) test(phrase, () => expect(changeOf(phrase)).toEqual(want));
  });
}

describe("a correction", () => {
  changes("the amount", { amount: 450_00 }, [
    "450",
    "450,00",
    "сумма 450",
    "должно быть 450",
    "там было 450",
    "не 350, а 450",
    "не 350 а 450",
    "450, а не 350",
    "450 а не 350",
    "450, не 350",
    "не 350 450",
    "350 → 450",
    "350 на 450",
    "с 350 до 450",
    "цена 450",
    "400 + 50",
  ]);
  changes("the amount, in short", { amount: 1500_00 }, ["1500", "1 500", "1,5к", "1.5 тыс"]);
  changes("the amount with its currency", { amount: 12_00, currency: "EUR" }, ["12 евро", "12€", "это 12 евро"]);
  changes("the day", { day: YESTERDAY }, [
    "вчера",
    "Вчера",
    "это было вчера",
    "это вчера",
    "11.11",
    "11 ноября",
    "в среду",
    "не сегодня, а вчера",
  ]);
  changes("another day", { day: "2026-11-05" }, ["5.11", "5 ноября", "дата 5 ноября", "05.11.2026", "неделю назад"]);
  changes("the account, cash", { account: "cash" }, [
    "наличные",
    "наличными",
    "с наличных",
    "налом",
    "это с наличных",
    "это наличные",
    "не с карты, а с наличных",
  ]);
  changes("the account, the card", { account: "card" }, ["карта", "картой", "с карты", "это с карты"]);
  changes("the account, the personal card", { account: "personal" }, ["с личной", "с личной карты", "личная карта"]);
  changes("the category", { category: "food" }, [
    "еда",
    "Еда",
    "#еда",
    "это еда",
    "категория еда",
    "в еду",
    "не кафе, а еда",
  ]);
  changes("another category", { category: "transport" }, ["транспорт", "категория транспорт", "#транспорт"]);
  changes("a new category", { category: "одежда" }, ["#одежда"]);
  changes("the note", { note: "чай" }, ["чай", "это чай", "это был чай", "не кофе, а чай", "не кофе а чай"]);
  changes("a longer note", { note: "кофе с молоком" }, ["кофе с молоком", "это кофе с молоком"]);
  changes("it was income", { kind: "income" }, ["это доход", "доход", "это был доход", "не расход, а доход"]);
  changes("it was a refund", { kind: "refund" }, ["это возврат", "возврат"]);
  changes("it was an expense", { kind: "expense" }, ["это расход", "расход", "не доход, а расход"]);
  changes("it should not be there", { remove: true }, ["удали", "удалить", "удали это", "отмени", "отмена", "убери"]);

  changes("the amount and the day", { amount: 450_00, day: YESTERDAY }, ["450 вчера", "вчера 450", "450, вчера"]);
  changes("the amount and the account", { amount: 450_00, account: "cash" }, ["450 наличными", "450 с наличных"]);
  changes("the amount and the note", { amount: 450_00, note: "чай" }, ["чай 450", "450 чай"]);
  changes("the day and the account", { day: YESTERDAY, account: "cash" }, ["вчера с наличных", "вчера, наличными"]);

  changes("the kind and the note", { kind: "income", note: "зарплата" }, ["это зарплата", "зарплата"]);
  changes("the note, with a word for it", { note: "обед с аней" }, [
    "описание: обед с Аней",
    "комментарий обед с Аней",
    "подпиши обед с Аней",
    "обед с Аней, а не с Петей",
  ]);
  changes("the category, with a verb", { category: "transport" }, [
    "перенеси в транспорт",
    "перенеси в категорию транспорт",
    "отнеси к транспорту",
  ]);
  changes("the currency", { currency: "EUR" }, ["в евро", "поменяй валюту на евро", "валюта евро"]);

  it("says that it cannot do what was asked", () => {
    for (const text of ["убери категорию", "это перевод", "не расход", "это не еда", "всё не так"]) {
      expect(readCorrection(text, CONTEXT)).toEqual({ unclear: "not_understood" });
    }
  });

  it("asks for the whole sum instead of counting it", () => {
    for (const text of ["+100", "раздели пополам"]) {
      expect(readCorrection(text, CONTEXT)).toEqual({ unclear: "sum_needed" });
    }
  });

  changes("small talk changes nothing", {}, ["спасибо", "ок", "👍"]);

  it("never moves an entry into the future", () => {
    expect(changeOf("завтра").day).toBeUndefined();
    expect(changeOf("13.11.2026").day).toBeUndefined();
  });
});

describe("a category guessed from the note", () => {
  type Note = { readonly noteKey: string; readonly categoryId: string };
  const guess = (note: string, notes: readonly Note[] = [], categories = CATEGORIES): string | null =>
    guessCategory(note, { categories, notes }) ?? null;

  const familiar: readonly (readonly [string, readonly string[]])[] = [
    ["food", ["еда", "продукты", "хлеб", "молоко", "хлеб и молоко", "супермаркет"]],
    ["cafe", ["кафе", "кофе", "Кофе", "кофе с молоком", "ресторан"]],
    ["transport", ["такси", "такси туда обратно", "метро", "автобус", "бензин", "парковка"]],
    ["home", ["квартплата", "коммуналка", "аренда квартиры"]],
    ["health", ["аптека", "лекарства", "врач", "стоматолог", "таблетки от головы"]],
    ["subscriptions", ["нетфликс", "подписка на музыку", "яндекс плюс"]],
  ];
  for (const [category, notes] of familiar) {
    describe(category, () => {
      for (const note of notes) it(note, () => expect(guess(note)).toBe(category));
    });
  }

  it("prefers what this person chose before", () => {
    const notes = [
      { noteKey: "кофе", categoryId: "food" },
      { noteKey: "корм коту", categoryId: "home" },
    ];
    expect(guess("кофе", notes)).toBe("food");
    expect(guess("Кофе", notes)).toBe("food");
    expect(guess("корм коту", notes)).toBe("home");
    expect(guess("корм", notes)).toBe("home");
    expect(guess("такси", notes)).toBe("transport");
  });

  it("follows the person's own category names", () => {
    const own = [
      { id: "groceries", name: "Продукты" },
      { id: "taxi", name: "Такси" },
    ];
    expect(guess("хлеб", [], own)).toBe("groceries");
    expect(guess("такси до дома", [], own)).toBe("taxi");
    expect(guess("аптека", [], own)).toBeNull();
  });

  it("looks at what was bought, not at where or for whom", () => {
    expect(guess("такси до дома")).toBe("transport");
    expect(guess("такси домой")).toBe("transport");
    expect(guess("кафе у дома")).toBe("cafe");
    expect(guess("еда для кота")).toBe("food");
    expect(guess("кофе в зернах")).toBe("food");
    expect(guess("такси и кофе")).toBeNull();
  });

  it("stays silent rather than guessing at random", () => {
    for (const note of ["", "подарок маме", "кроссовки", "1000"]) expect(guess(note)).toBeNull();
    expect(guess("такси", [], [])).toBeNull();
    // The category was deleted since.
    expect(guess("кроссовки", [{ noteKey: "кроссовки", categoryId: "gone" }])).toBeNull();
  });

  it("is not fooled by the beginning of a word", () => {
    expect(guess("молоток")).not.toBe("food");
    expect(guess("кафельная плитка")).not.toBe("cafe");
    expect(guess("метроном")).not.toBe("transport");
  });
});
