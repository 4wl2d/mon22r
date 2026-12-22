import { createCategory, listCategories, listCategoryLimits } from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { screens, text } from "../src/copy.js";
import type { CommandName, Period, Reading } from "../src/intents.js";
import { readMessage } from "../src/phrases.js";
import { createStarterSet } from "../src/starter.js";
import { buttons, ledger, open, type Sent, textOf } from "./chat.js";
import { CONTEXT, read, readAll } from "./language-context.js";
import { expectQuick } from "./quick.js";

/** Everything a person asks for in words. None of it may end up in the ledger. */

const WRITTEN = [
  "аренда 45000 1 октября",
  "кофе 350 5 октября",
  "такси 900 20 октября",
  "подписка 990 2 ноября",
  "перевел маме 5000 3 ноября",
  "зп 180000 5 ноября",
  "мама перевела 3000 7 ноября",
  "ресторан 6500 8 ноября",
  "вернули за кроссовки 5000 8 ноября",
  "продукты 2300 вчера",
  "такси 700 вчера",
  "кофе 320",
  "лимит на кафе 10000",
];

/** A ledger with two months of entries. */
async function filled() {
  const chatting = open();
  for (const name of ["Кафе", "Продукты", "Такси"]) createCategory(chatting.db, chatting.user.id, { name });
  for (const message of WRITTEN) await chatting.chat.say(message);
  return chatting;
}

/** The texts of the bot's messages without tags and with plain spaces. */
function said(calls: readonly Sent[]): string {
  const texts = calls.filter(({ method }) => method === "sendMessage").map(textOf);
  return texts
    .join("\n===\n")
    .replace(/<[^>]+>/g, "")
    .replace(/[\u00A0\u202F]/g, " ");
}

describe("a question is answered from the ledger and writes nothing", () => {
  it.each<[string, ...string[]]>([
    // What an amount was.
    ["за что списали 990", "Расходы на 990 · 1 запись", "2 ноября · −990 RSD · подписка"],
    ["за что сняли 990?", "−990 RSD · подписка"],
    ["за что это 990", "−990 RSD · подписка"],
    ["с чего списалось 990", "−990 RSD · подписка"],
    ["почему списали 990", "−990 RSD · подписка"],
    ["что за списание 990", "−990 RSD · подписка"],
    ["990?", "−990 RSD · подписка"],
    ["найди 990", "−990 RSD · подписка"],
    ["кому я перевел 5000", "Расходы на 5 000", "−5 000 RSD · перевод маме"],
    ["кому перевёл 5000 3 ноября", "−5 000 RSD · перевод маме"],
    ["кому я отдал 5000", "−5 000 RSD · перевод маме"],
    ["5000 кому я перевел", "−5 000 RSD · перевод маме"],
    ["куда ушли 5000", "−5 000 RSD · перевод маме"],
    ["на что 5000", "−5 000 RSD · перевод маме", "+5 000 RSD · кроссовки · возврат"],
    ["за что я заплатил 2300 вчера", "Расходы на 2 300 вчера", "−2 300 RSD · продукты"],
    ["от кого пришло 3000", "Доходы на 3 000", "+3 000 RSD · мама"],
    ["от кого я получил 3000", "+3 000 RSD · мама"],
    ["за что мне пришло 180000", "+180 000 RSD · зп"],
    ["кто перевел мне 3000", "+3 000 RSD · мама"],
    // Not on that day, but there is such an amount.
    ["кому перевел 5000 вчера", "Расходы на 5 000 вчера: не нашлось", "3 ноября · −5 000 RSD · перевод маме"],
    ["за что сняли 555", "Расходы на 555: не нашлось", "траты больше 5000 за октябрь"],
    // No example of what was just asked.
    ["траты больше 70000", "Расходы больше 70 000 RSD: не нашлось.\n\nПоследние записи — /last"],
    ["траты больше 5000 за сентябрь", "в сентябре: не нашлось.\n\nПоследние записи — /last"],
    // Bounds.
    ["траты больше 5000", "Расходы больше 5 000 RSD · 2 записи", "−6 500 RSD", "−45 000 RSD"],
    ["все траты больше 5000", "Расходы больше 5 000 RSD · 2 записи"],
    ["какие траты были больше 5000", "Расходы больше 5 000 RSD · 2 записи"],
    ["расходы выше 10000", "Расходы больше 10 000 RSD · 1 запись"],
    ["траты от 5000", "Расходы от 5 000 RSD · 3 записи"],
    ["траты до 800", "Расходы до 800 RSD · 3 записи"],
    ["траты от 700 до 990", "Расходы от 700 RSD до 990 RSD · 3 записи"],
    ["траты между 700 и 990", "Расходы от 700 RSD до 990 RSD · 3 записи"],
    ["траты больше 5000 за октябрь", "Расходы больше 5 000 RSD в октябре · 1 запись"],
    ["такси больше 800", "Расходы на категорию «Такси» больше 800 RSD · 1 запись"],
    ["найди траты больше 5000", "Расходы больше 5 000 RSD · 2 записи"],
    ["траты больше 100 евро", "Расходы больше 100 EUR: не нашлось", "нет курса"],
    // The largest and the latest.
    ["топ 3 траты", "Самые крупные расходы в ноябре", "1. 8 ноября · −6 500 RSD", "3. 11 ноября · −2 300 RSD"],
    ["топ 2 расходов за октябрь", "Самые крупные расходы в октябре", "1. 1 октября · −45 000 RSD · аренда"],
    ["самая большая трата", "1. 8 ноября · −6 500 RSD · ресторан"],
    ["самая маленькая трата", "1. 12 ноября · −320 RSD · кофе"],
    ["топ 2 категории", "Расходы по категориям в ноябре", "Кафе · 6 820 RSD"],
    ["10 последних записей", "Последние записи", "10. 20 октября · −900 RSD · такси"],
    ["последние 2 траты", "Последние расходы", "1. 12 ноября · −320 RSD · кофе"],
    ["когда я последний раз покупал кофе", "12 ноября · −320 RSD · кофе"],
    // By category.
    ["расходы по категориям", "Расходы по категориям в ноябре", "Продукты · 2 300 RSD", "Такси · 700 RSD"],
    ["категории", "Расходы по категориям в ноябре"],
    ["на что я трачу больше всего", "Расходы по категориям в ноябре"],
    // Verbs the questions are asked with.
    ["сколько перевел маме", "На «мама» в ноябре ушло 5 000 RSD"],
    ["сколько мне перевели", "В ноябре пришло 183 000 RSD"],
    ["сколько мама перевела", "По «мама» в ноябре пришло 3 000 RSD"],
    ["сколько вернули", "В ноябре вернули 5 000 RSD"],
    ["сколько зп", "По «зп» в ноябре пришло 180 000 RSD"],
    ["сколько зарплата", "пришло 180 000 RSD"],
    ["сколько выходит в месяц на кофе", "На «кофе» в ноябре ушло 320 RSD"],
    ["сколько в среднем трачу на кофе", "На «кофе» в ноябре ушло 320 RSD"],
    ["сколько раз я пил кофе", "На «кофе» в ноябре ушло 320 RSD · 1 запись"],
    ["сколько я проел за месяц", "В ноябре ушло"],
    ["сколько оставил в ресторане", "На «ресторан» в ноябре ушло 6 500 RSD"],
    ["сколько было расходов в октябре", "В октябре ушло 46 250 RSD"],
    ["сколько потратил на кофе и такси", "ушло 1 020 RSD", "На «кофе»: 320 RSD", "На категорию «Такси»: 700 RSD"],
    ["скажи сколько я потратил вчера", "Вчера ушло 3 000 RSD"],
    ["слушай, сколько я потратил на кофе", "На «кофе» в ноябре ушло 320 RSD"],
    ["напомни сколько я потратил вчера", "Вчера ушло 3 000 RSD"],
    ["скоко я потратил вчера", "Вчера ушло 3 000 RSD"],
    ["я много трачу на кофе", "На «кофе» в ноябре ушло 320 RSD"],
    ["доходы и расходы", "Ноябрь 2026", "доходы 183 000"],
    // Limits and balances.
    ["подскажи, сколько осталось на кафе", "Кафе: осталось 3 180 из 10 000 RSD"],
    ["сколько осталось в лимите на кафе", "Кафе: осталось 3 180 из 10 000 RSD"],
    ["сколько осталось на кафе до конца месяца", "Кафе: осталось 3 180 из 10 000 RSD"],
    ["сколько ещё могу потратить на кафе", "Кафе: осталось 3 180 из 10 000 RSD"],
    ["сколько можно потратить на кафе", "Кафе: осталось 3 180 из 10 000 RSD"],
    ["сколько осталось до лимита", "Лимиты на ноябрь"],
    ["я превысил лимит?", "Лимиты на ноябрь"],
    ["как там бюджет", "Лимиты на ноябрь"],
    ["покажи лимит на кафе", "Кафе: осталось 3 180 из 10 000 RSD"],
    ["напомни лимит на кафе", "Кафе: осталось 3 180 из 10 000 RSD"],
    ["сколько осталось денег до зарплаты", "Остатки на счетах"],
    ["сколько осталось до конца месяца", "Остатки на счетах"],
    ["сколько бабок осталось", "Остатки на счетах"],
    ["сколько осталось в кошельке", "Остатки на счетах"],
    // The ledger does not know.
    ["100 евро сколько в динарах", "Не понял"],
    ["сколько стоит евро", "Не понял"],
    // Debts are written when the money moves.
    ["сколько я должен Пете", "Долги не веду"],
    ["сколько я должен", "Долги не веду"],
    ["кто мне должен", "Долги не веду", "Коля вернул 2000"],
    ["Коля должен 2000", "Долги не веду", "дал Коле в долг 2000"],
    ["Лена должна мне 800", "Долги не веду"],
    ["я должен Коле 2000", "Долги не веду"],
    ["мне должны 5000", "Долги не веду"],
    ["если потратить 5000 сколько останется", "Не понял"],
  ])("%s", async (message, ...parts) => {
    const { db, chat } = await filled();
    const before = ledger(db);
    const answer = said(await chat.say(message));
    for (const part of parts) expect(answer).toContain(part);
    expect(ledger(db)).toEqual(before);
  });

  it("gives a button for every entry it lists", async () => {
    const { chat } = await filled();
    const [answer] = await chat.say("траты больше 5000");
    expect(buttons(answer).map((item) => item.text)).toEqual(["1", "2"]);
  });
});

describe("the days a question is about", () => {
  const range = (from: string, to: string): Period => ({ unit: "range", from, to });
  it.each<[string, Period]>([
    ["траты 1-10 ноября", range("2026-11-01", "2026-11-10")],
    ["траты 1–10 ноября", range("2026-11-01", "2026-11-10")],
    ["траты 1 - 10 ноября", range("2026-11-01", "2026-11-10")],
    ["траты с 1 по 10 ноября", range("2026-11-01", "2026-11-10")],
    ["сколько потратил с октября", range("2026-10-01", "2026-11-12")],
    ["расходы с июня", range("2026-06-01", "2026-11-12")],
    ["сколько потратил с понедельника", range("2026-11-09", "2026-11-12")],
    ["сколько потратил вчера и сегодня", range("2026-11-11", "2026-11-12")],
    ["сколько потратил до 10 ноября", range("2026-11-01", "2026-11-10")],
    ["сколько потратил после 5 ноября", range("2026-11-06", "2026-11-12")],
    ["сколько потратил за полгода", range("2026-05-13", "2026-11-12")],
    ["сколько потратил за квартал", range("2026-10-01", "2026-12-31")],
    ["сколько потратил в октябре прошлого года", { unit: "month", from: "2025-10-01", to: "2025-10-31" }],
    ["сколько потратил в позапрошлом месяце", { unit: "month", from: "2026-09-01", to: "2026-09-30" }],
    ["расходы 2025", { unit: "year", from: "2025-01-01", to: "2025-12-31" }],
  ])("%s", (message, period) => {
    expect(read(message)).toEqual({ type: "question", about: "spent", subject: null, period });
  });
});

describe("a command is asked for in words", () => {
  const october: Period = { unit: "month", from: "2026-10-01", to: "2026-10-31" };
  it.each<[CommandName, ...(string | [string, Partial<Extract<Reading, { type: "command" }>>])[]]>([
    ["export", ["экспорт за октябрь", { period: october }], ["выгрузи траты за октябрь", { period: october }]],
    ["export", "скачать записи", "отчет в excel", "выгрузи все", ["выгрузи траты на кафе", { query: "траты на кафе" }]],
    ["plans", "список платежей", "предстоящие платежи", "какие у меня планы", "что нужно оплатить", "когда зп"],
    ["remind", ["отключи напоминания", { query: "выключи" }], ["не напоминай", { query: "выключи" }]],
    ["remind", ["напоминай в 21:00", { query: "21:00" }], ["поставь напоминание на 21:00", { query: "21:00" }]],
    ["remind", ["напоминай в 9 вечера", { query: "9 вечера" }], "напомни заплатить за интернет"],
    ["people", "кто ведет бюджет", "участники", "у кого есть доступ", "кто видит мои записи", "удали жену из бюджета"],
    ["invite", "поделиться бюджетом", "пригласи человека", "как пригласить жену", "добавить мужа в бюджет"],
    ["last", "последняя трата", "история трат", "последние записи", "исправь последнюю запись"],
    [
      "last",
      "удали последние 2 записи",
      "удали последние две записи",
      "удали две последние записи",
      "отмени обе записи",
    ],
    ["accounts", "мои деньги", "проверь баланс", "общий баланс", "че по деньгам", "баланс по счетам", "покажи счета"],
    ["limits", "что с бюджетом", "что по бюджету", "остаток по лимитам", "какие у меня лимиты"],
    ["help", "меню", "список команд", "какие есть команды", "помогите", "как записать расход", "расскажи что умеешь"],
    ["app", "настройки", "приложение", "покажи графики"],
    ["quick", "включи кнопки", ["убери кнопки", { query: "выключи" }]],
    [
      "month",
      "кто сколько тратит",
      ["отчет за октябрь", { period: october }],
      ["кто сколько потратил за октябрь", { period: october }],
    ],
    ["month", ["итоги 2025", { period: { unit: "year", from: "2025-01-01", to: "2025-12-31" } }]],
    ["month", "сравни с прошлым месяцем", "сравни траты с прошлым месяцем", "сравнение месяцев"],
    ["month", "сравни этот месяц с прошлым"],
    ["week", "сравни с прошлой неделей", "сравнить эту неделю с прошлой"],
    ["find", ["найди все такси", { query: "такси" }], ["найди траты на кофе", { query: "кофе" }]],
    ["undo", "удали запись", "отмени последнюю операцию", ["удали последнюю трату", { query: "трату" }]],
    ["repeat", "повтори последнюю запись", ["повтори кофе", { query: "кофе" }]],
  ])("%s", (name, ...phrases) => {
    for (const phrase of phrases) {
      const [message, extra] = typeof phrase === "string" ? [phrase, {}] : phrase;
      expect(read(message), message).toEqual({ type: "command", name, ...extra });
    }
  });

  it("does what was asked, with its period or time", async () => {
    const { chat } = await filled();
    const [file] = await chat.say("экспорт за октябрь");
    expect(file?.payload.caption).toBe("Октябрь 2026 · 3 записи");
    expect(said(await chat.say("планы на декабрь"))).toContain("Планы на декабрь");
    expect(said(await chat.say("напоминай в 21:00"))).toContain("Каждый день в 21:00");
    expect(said(await chat.say("отключи напоминания"))).toContain("Вечернее напоминание выключено");
    expect(said(await chat.say("кто ведет бюджет"))).toContain("Общий бюджет");
  });

  it("removes the latest entry only when it is of the kind that was named", async () => {
    const { db, chat } = open();
    await chat.say("кофе 350");
    await chat.say("доход 5000");
    expect(said(await chat.say("удали последнюю трату"))).toContain(text.undoOther);
    expect(ledger(db)).toHaveLength(2);
    await chat.say("удали последний доход");
    await chat.say("лимит на кафе 10000");
    await chat.say("удали последнюю трату");
    expect(ledger(db)).toEqual([]);
  });

  it("repeats the entry that was named", async () => {
    const { db, chat } = open();
    await chat.say("кофе 350");
    await chat.say("такси 700");
    await chat.say("повтори кофе");
    await chat.say("доход 5000");
    await chat.say("повтори последний расход");
    const added = ["expense 350 RSD кофе @Дебетовая", "income 5000 RSD доход @Дебетовая"];
    expect(ledger(db).slice(2)).toEqual([...added, "expense 350 RSD кофе @Дебетовая"]);
    expect(said(await chat.say("повтори аптеку"))).toContain("Не нашёл запись «аптеку»");
    expect(ledger(db)).toHaveLength(5);
  });
});

describe("what is left or left out", () => {
  it.each([
    ["сколько осталось от зарплаты", "balance"],
    ["сколько денег осталось с зп", "balance"],
    ["осталось от зарплаты", "balance"],
    ["сколько осталось от лимита на кафе", "limit"],
    ["сколько потратил с зарплаты", "spent"],
    ["сколько ушло из зарплаты", "spent"],
    ["сколько пришло зарплаты", "received"],
    ["траты без категории", "spent"],
    ["сколько потратил на кофе без кофеина", "spent"],
  ])("%s is about the %s", (message, about) => {
    expect(read(message)).toMatchObject({ type: "question", about });
  });

  // The opposite would be answered otherwise.
  it.each([
    "сколько без кофе",
    "сколько потратил кроме кофе",
    "траты за октябрь без аренды",
    "сколько ушло не считая такси",
  ])("nothing is answered to %s", (message) => {
    expect(read(message)).toMatchObject({ type: "unclear", reason: "not_understood" });
  });
});

describe("food without a category of its own", () => {
  /** A ledger as the first questions leave it, with its nine categories. */
  async function started(...messages: readonly string[]) {
    const chatting = open();
    createStarterSet(chatting.db, chatting.user);
    for (const message of messages) await chatting.chat.say(message);
    return chatting;
  }
  const limitsIn = ({ db, user }: ReturnType<typeof open>) => {
    const names = new Map(listCategories(db, user.id).map(({ id, name }) => [id, name]));
    return listCategoryLimits(db, user.id).map((limit) => `${names.get(limit.categoryId)} ${limit.amountMinor / 100}`);
  };

  it.each(["сколько на еду", "сколько ушло на еду", "траты на питание", "сколько я трачу на еду"])(
    "%s adds up the categories it is filed under",
    async (question) => {
      const { chat } = await started("лидл 3400", "обед 1250", "такси 800");
      const answer = said(await chat.say(question));
      for (const part of ["ушло 4 650 RSD · 2 записи", "«Продукты»: 3 400 RSD", "«Кафе»: 1 250 RSD"]) {
        expect(answer).toContain(part);
      }
    },
  );

  it("is what was called so when something was", async () => {
    const { db, user, chat } = await started("лидл 3400", "корм и еда 500");
    expect(said(await chat.say("сколько на еду"))).toContain("ушло 500 RSD · 1 запись");
    createCategory(db, user.id, { name: "Еда" });
    await chat.say("обед 900 #еда");
    expect(said(await chat.say("сколько на еду"))).toContain("На категорию «Еда» в ноябре ушло 900 RSD · 1 запись");
  });

  it.each([
    "лимит на еду 30000",
    "бюджет на питание 30000",
    "не больше 30000 на еду в месяц",
    "лимит на еду и такси 9000",
  ])("%s names the categories instead of adding an empty one", async (message) => {
    const chatting = await started();
    const answer = said(await chatting.chat.say(message));
    for (const part of ["«Кафе», «Продукты»", "лимит кафе 30000"]) expect(answer).toContain(part);
    expect(limitsIn(chatting)).toEqual([]);
    expect(listCategories(chatting.db, chatting.user.id)).toHaveLength(9);
  });

  it("sets a limit for a category that is there, and for a new thing", async () => {
    const chatting = await started("лимит на продукты и кафе 30000", "лимит на кафе 15000", "лимит на такси 5000");
    expect(limitsIn(chatting)).toEqual(["Кафе 15000", "Такси 5000"]);
    expect(said(await chatting.chat.say("сколько осталось на еду"))).toContain("Кафе: осталось 15 000 из 15 000 RSD");
  });

  it("offers a category that is there when food has no limit", async () => {
    const chatting = await started();
    expect(said(await chatting.chat.say("сколько осталось на еду"))).toContain("лимит кафе 30000");
    // The number is still about the limit, so it is no entry.
    await chatting.chat.say("20000");
    expect([ledger(chatting.db), limitsIn(chatting)]).toEqual([[], []]);
  });

  it("keeps a limit whose text was changed to it", async () => {
    const chatting = await started();
    const id = chatting.chat.nextId;
    await chatting.chat.say("лимит кафе 5000");
    await chatting.chat.edit(id, "лимит еда 5000");
    expect(limitsIn(chatting)).toEqual(["Кафе 5000"]);
  });
});

describe("how much a day", () => {
  it.each(["сколько я трачу в день", "сколько в среднем в день", "средний расход в день", "средние траты"])(
    "%s",
    async (question) => {
      const { db, chat } = open();
      await chat.say("аренда 45000 1 ноября");
      await chat.say("кофе 1800");
      expect(said(await chat.say(question))).toContain("ушло 46 800 RSD · 2 записи\nВ среднем за день 3 900 RSD");
      expect(ledger(db)).toHaveLength(2);
    },
  );

  it.each(["сколько я трачу в месяц", "сколько ушло", "сколько потратил вчера в день рождения"])(
    "is not what %s asks",
    async (question) => {
      const { chat } = await filled();
      expect(said(await chat.say(question))).not.toContain("В среднем");
    },
  );
});

describe("what is added elsewhere", () => {
  it.each<[string, readonly string[]]>([
    [
      text.newCategoryHow,
      [
        "создай категорию Дети",
        "добавь категорию дети",
        "новая категория",
        "как добавить категорию",
        "хочу новую категорию",
      ],
    ],
    [text.newAccountHow, ["создай счет сбер", "новый счёт вклад", "добавь карту тинькофф", "как создать счёт"]],
  ])("%s", async (hint, messages) => {
    const { db, user, chat } = open();
    for (const message of messages) expect((await chat.say(message)).map(textOf), message).toEqual([hint]);
    expect([ledger(db), listCategories(db, user.id)]).toEqual([[], []]);
  });

  it("leaves a bill, a purchase and a transfer alone", () => {
    expect(readAll("новый счётчик 900")).toMatchObject([{ type: "expense", note: "новый счётчик" }]);
    expect(readAll("добавь на карту 500")).toMatchObject([{ type: "transfer" }]);
    expect(readAll("новый счёт за свет")).toMatchObject([{ amountMissing: true }]);
  });
});

describe("small talk", () => {
  it.each<[string, string]>([
    ["привет, как дела?", text.hello],
    ["всем привет", text.hello],
    ["спокойной ночи", text.moods.bye],
    ["пока", text.moods.bye],
    ["до свидания", text.moods.bye],
    ["спасибо, до завтра", text.moods.bye],
    ["классный бот", text.moods.praise],
    ["ты лучший", text.moods.praise],
    ["сегодня ничего не тратил", text.moods.no_spending],
    ["сегодня трат не было", text.moods.no_spending],
    ["вчера не тратил", text.moods.no_spending],
    ["стоп", text.unparsed],
    ["хватит", text.unparsed],
    ["блин", text.unparsed],
    ["это всё, спасибо", text.thanks],
    ["всё верно", text.moods.agreed],
    ["всё правильно", text.moods.agreed],
    ["включи музыку", text.unparsed],
  ])("%s", async (message, answer) => {
    const { db, chat } = open();
    const calls = await chat.say(message);
    expect(calls.map(textOf)).toEqual([answer]);
    expect(ledger(db)).toEqual([]);
  });
});

describe("an entry with a question after it", () => {
  const COFFEE = "expense 350 RSD кофе @Дебетовая";
  it.each<[string, string]>([
    ["кофе 350, сколько осталось на кафе", "Кафе: осталось 9 650 из 10 000 RSD"],
    ["кофе 350. сколько за день?", "Сегодня ушло 350 RSD"],
    ["кофе 350, сколько всего за сегодня", "Сегодня ушло 350 RSD"],
    ["кофе 350 сколько осталось", "Остатки на счетах"],
    ["кофе 350 и сколько сегодня потратил", "Сегодня ушло 350 RSD"],
    ["кофе 350, подскажи сколько я потратил за неделю, спасибо", "На этой неделе ушло 350 RSD"],
    ["кофе 350, покажи лимиты", "Лимиты на ноябрь"],
    ["кофе 350, на что я трачу больше всего?", "Расходы по категориям в ноябре"],
    ["кофе 350, на что ушли деньги", "В ноябре ушло 350 RSD"],
    ["кофе 350, какой лимит на кафе", "Кафе: осталось 9 650 из 10 000 RSD"],
    ["кофе 350, какой остаток", "Дебетовая · остаток не указан"],
    ["кофе 350, какие у меня лимиты", "Лимиты на ноябрь"],
    ["кофе 350, лимит на кафе?", "Кафе: осталось 9 650 из 10 000 RSD"],
    ["кофе 350, покажи лимит на кафе", "Кафе: осталось 9 650 из 10 000 RSD"],
    ["кофе 350, как там лимит на кафе", "Кафе: осталось 9 650 из 10 000 RSD"],
    ["кофе 350, лимит?", "Лимиты на ноябрь"],
    ["кофе 350, напомни лимит", "Лимиты на ноябрь"],
    ["кофе 350, уложился в лимит?", "Лимиты на ноябрь"],
    ["кофе 350\nсколько сегодня?", "Сегодня ушло 350 RSD"],
    ["привет\nкофе 350, сколько сегодня?", "Сегодня ушло 350 RSD"],
  ])("%s", async (message, answer) => {
    const { db, user, chat } = open();
    createCategory(db, user.id, { name: "Кафе" });
    await chat.say("лимит на кафе 10000");
    const [entry, ...more] = await chat.say(message);
    expect(ledger(db)).toEqual([COFFEE]);
    expect(textOf(entry)).toContain("кофе");
    expect(textOf(entry)).not.toContain("Не понял");
    expect(said(more)).toContain(answer);
  });

  it("answers after several entries, and when the question is added later", async () => {
    const { db, chat } = open();
    const at = chat.nextId;
    await chat.say("кофе 350, такси 200");
    const calls = await chat.edit(at, "кофе 350, такси 200, сколько сегодня?");
    expect(said(calls)).toContain("Сегодня ушло 550 RSD · 2 записи");
    expect(said(calls)).not.toContain("Не понял");
    expect(ledger(db)).toHaveLength(2);
    // The same question is not answered again.
    expect(said(await chat.edit(at, "кофе 400, такси 200, сколько сегодня?"))).toBe("");
    expect(ledger(db)).toContain("expense 400 RSD кофе @Дебетовая");
  });

  it("goes on about the same days when only the thing is another one", async () => {
    const { db, chat } = await filled();
    const count = ledger(db).length;
    await chat.say("сколько потратил на кофе за октябрь");
    expect(said(await chat.say("а на такси?"))).toContain("900");
    expect(said(await chat.say("а кафе?"))).toContain("в октябре");
    expect(said(await chat.say("а на такси вчера?"))).toContain("700");
    expect(said(await chat.say("а на что?"))).toContain("Не понял");
    expect(ledger(db)).toHaveLength(count);
  });

  it("answers several questions one after another, and not without end", async () => {
    const { chat } = open();
    expect(await chat.say("сколько за вчера?\nсколько за сегодня?")).toHaveLength(2);
    expect((await chat.say("сколько за вчера?\n".repeat(12))).length).toBeLessThan(7);
  });

  it.each(["на еду 30000 сколько осталось", "если потратить 5000 сколько останется", "100 евро сколько это в динарах"])(
    "writes nothing that was only supposed: %s",
    async (message) => {
      const { db, chat } = open();
      await chat.say(message);
      expect(ledger(db)).toEqual([]);
    },
  );
});

describe("what only looks like a question stays an entry", () => {
  it.each<[string, string, number]>([
    ["расходы 5000", "", 5000],
    ["потратил больше 5000 на еду", "больше на еду", 5000],
    ["500 не помню на что", "не помню на что", 500],
    ["такси 500, не помню сколько", "не помню сколько", 500],
    ["топ 1500", "топ", 1500],
    ["такси до дома 500", "такси до дома", 500],
    ["кофе как обычно 350", "кофе как обычно", 350],
    ["подарок кому то 500", "подарок кому то", 500],
    ["подарок 5000, что купил маме", "подарок, что купил маме", 5000],
    ["большая пицца 1200", "большая пицца", 1200],
    ["меню детское 900", "меню детское", 900],
    ["экспорт товара 5000", "экспорт товара", 5000],
    ["классный обед 1200", "классный обед", 1200],
    ["пока ехал кофе 350", "пока ехал кофе", 350],
    ["повтори кофе 350", "кофе", 350],
    ["список продуктов 2300", "список продуктов", 2300],
    ["когда гуляли купили мороженое 260", "мороженое", 260],
    ["когда ехали домой заправились на 5000", "заправка", 5000],
    ["когда гуляли мороженое 260", "мороженое", 260],
    ["когда ходили в парк мороженое 260", "мороженое", 260],
    ["когда ездили в город такси 900", "такси", 900],
    ["когда был на работе кофе 180", "кофе", 180],
    ["вчера, когда гуляли, купили мороженое 260", "мороженое", 260],
    ["когда были в кино потратили 1200", "кино", 1200],
    ["как обычно кофе 180", "кофе", 180],
    ["вчера как всегда кофе 180", "кофе", 180],
  ])("%s", (message, note, amount) => {
    expect(read(message)).toMatchObject({ type: "expense", note, amountMinor: amount * 100 });
  });

  it.each([
    "когда купил телефон за 45000",
    "когда гуляли купили мороженое 260?",
    "когда последний раз были в кино и потратили 1200",
    "когда Петя вернул 5000",
    "когда гуляли купили мороженое",
  ])("and a question about the past stays a question: %s", (message) => {
    expect(read(message)).toMatchObject({ type: "question" });
  });

  it.each(["как обычно", "как кофе 180", "когда гуляли, не купили мороженое 260"])("%s is neither", (message) => {
    expect(read(message)).toMatchObject({ type: "unclear", reason: "not_understood" });
  });

  it("keeps a limit, a regular payment and a missing amount", () => {
    expect(read("не больше 30000 на еду")).toMatchObject({ type: "limit", amountMinor: 3_000_000 });
    expect(read("напоминай платить 5000 за интернет")).toMatchObject({ type: "regular", name: "интернет" });
    expect(read("добавь маме подарок")).toMatchObject({ type: "expense", amountMissing: true });
    expect(read("подписка")).toMatchObject({ type: "expense", amountMissing: true });
  });
});

it("reads the longest message in a moment, with a question in every line or at the end", () => {
  readAll("кофе 350, сколько осталось на кафе");
  const lines = "кофе 350\n".repeat(430);
  for (const message of [
    `${lines}такси 200, сколько осталось на кафе`,
    "сколько потратил на кофе и такси за октябрь\n".repeat(90),
    "кофе 350, такси 200, сколько осталось? ".repeat(100),
  ]) {
    expectQuick(() => readMessage(message.slice(0, 4000), CONTEXT));
  }
});

it("suggests a question the bot can answer", () => {
  const [, example = ""] = /<code>([^<]+)<\/code>/.exec(screens.tryList) ?? [];
  expect(read(example)).toMatchObject({ type: "question", list: { from: 500_000 } });
});
