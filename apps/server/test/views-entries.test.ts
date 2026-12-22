import { createCategory, recordTransfer, setAccountBalance, setCategoryLimit } from "@mon22r/db";
import { describe, expect, it } from "vitest";

import type { Period, QuestionPhrase } from "../src/intents.js";
import { answerView } from "../src/views/answer.js";
import { findView, lastView } from "../src/views/entries.js";
import { exportCsv } from "../src/views/export.js";
import { buttonData, buttonLabels, household, MEMBER_ID, readView } from "./helpers.js";

const NOW = new Date("2026-11-12T19:00:00.000Z");
const OCTOBER: Period = { unit: "month", from: "2026-10-01", to: "2026-10-31" };

const TODAY = "2026-11-20";

function ask(question: Partial<QuestionPhrase>): QuestionPhrase {
  return { type: "question", about: "spent", subject: null, period: null, ...question };
}

describe("latest entries", () => {
  it("numbers a page, opens each entry, and pages both ways", () => {
    const { db, owner, add } = household();
    const ids = Array.from(
      { length: 12 },
      (_, index) => add(`2026-11-${String(index + 1).padStart(2, "0")}`, `покупка ${index + 1}`, 100).id,
    );
    const first = lastView(db, owner, 0, NOW);
    const text = readView(first);
    expect(text).toContain("Сегодня, 12 ноября\n1. −100 RSD · покупка 12\nВчера, 11 ноября\n2. −100 RSD · покупка 11");
    expect(text).toContain("10. −100 RSD · покупка 3");
    expect(text).not.toContain("покупка 2\n");
    expect(buttonLabels(first)).toEqual([["1", "2", "3", "4", "5"], ["6", "7", "8", "9", "10"], ["‹ Раньше"]]);
    expect(buttonData(first).at(-1)).toBe("l.~10");
    expect(buttonData(first)[0]).toMatch(/^V\./);

    const second = lastView(db, owner, 10, NOW);
    expect(readView(second)).toContain("1. −100 RSD · покупка 2");
    expect(buttonLabels(second)).toEqual([["1", "2"], ["Позже ›"]]);
    expect(buttonData(second).at(-1)).toBe("l.~0");
    // The entries that were there may be gone by the time the button is pressed.
    expect(readView(lastView(db, owner, 40, NOW))).toBe(text);
    expect(ids).toHaveLength(12);
  });

  it("counts a transfer as one entry", () => {
    const { db, owner, user, accounts, add } = household();
    for (let day = 1; day <= 6; day += 1) {
      add(`2026-11-0${day}`, "кофе", 100);
      recordTransfer(db, user.id, {
        fromAccountId: accounts.card.id,
        toAccountId: accounts.pounds.id,
        from: { minor: 13_500, currency: "RSD" },
        to: { minor: 100, currency: "GBP" },
        occurredAt: `2026-11-0${day}T15:00:00.000Z`,
      });
    }
    const first = lastView(db, owner, 0, NOW);
    expect(readView(first)).toContain("1. перевод 135 RSD → 1 GBP · Карта → Фунты\n2. −100 RSD · кофе");
    expect(readView(first).match(/перевод/g)).toHaveLength(5);
    expect(readView(lastView(db, owner, 10, NOW)).match(/^\d+\./gm)).toHaveLength(2);
  });

  it("shows how to write the first entry", () => {
    const { db, owner } = household();
    const view = lastView(db, owner, 0, NOW);
    expect(readView(view)).toBe(
      "<b>Последние записи</b>\nЗаписей пока нет. Напишите, что и сколько: <code>кофе 350</code>",
    );
    expect(view.keyboard).toBeUndefined();
  });
});

describe("search", () => {
  it("counts every match, totals them per currency, and lists the newest ten", () => {
    const { db, owner, categories, add } = household();
    for (let day = 1; day <= 11; day += 1) add(`2026-10-${10 + day}`, "Кофе", 300);
    add("2026-09-01", "coffee", 5, { currency: "GBP", categoryId: categories.food.id });
    const view = findView(db, owner, "кофе", NOW);
    const text = readView(view);
    expect(text.startsWith("<b>«кофе»</b> · 11 записей\nРасходы <b>3 300 RSD</b>\n\n21 октября\n1. ")).toBe(true);
    expect(text.endsWith("Показаны последние 10.")).toBe(true);
    expect(buttonData(view)).toHaveLength(10);
    expect(readView(findView(db, owner, "еду", NOW))).toContain("<b>«еду»</b> · 1 запись\nРасходы <b>5 GBP</b>");
  });

  it("escapes what was asked and says when there is nothing", () => {
    const { db, owner } = household();
    expect(readView(findView(db, owner, "<b>кофе", NOW))).toContain(
      "Записей с такой заметкой или категорией нет: «&lt;b&gt;кофе»",
    );
    // One word is as short as it gets.
    expect(readView(findView(db, owner, "такси", NOW))).toMatch(/«такси»\.\nПоследние записи — \/last$/);
    expect(readView(findView(db, owner, "торт наполеон", NOW))).toContain("Попробуйте одно слово");
    expect(readView(findView(db, owner, "  ", NOW))).toContain("Что найти?");
  });
});

describe("answers", () => {
  function october() {
    const ledger = household();
    const { add, categories } = ledger;
    add("2026-10-02", "кофе", 350);
    add("2026-10-09", "Кофе с собой", 450, { categoryId: categories.food.id });
    add("2026-10-10", "продукты", 5000, { categoryId: categories.food.id });
    add("2026-10-11", "такси", 1200, { categoryId: categories.transport.id });
    add("2026-10-12", "продукты", 500, { categoryId: categories.food.id, kind: "refund" });
    add("2026-10-05", "зарплата", 180_000, { kind: "income" });
    add("2026-11-10", "кофта", 7000);
    return ledger;
  }

  it("puts the figure first and shows what was counted", () => {
    const { db, owner } = october();
    const view = answerView(db, owner, ask({ subject: "кофе", period: OCTOBER }), NOW);
    expect(readView(view)).toBe(
      [
        "На «кофе» в октябре ушло <b>800 RSD</b> · 2 записи",
        "",
        "9 октября · −450 RSD · Кофе с собой · Еда",
        "2 октября · −350 RSD · кофе",
      ].join("\n"),
    );
    expect(buttonLabels(view)).toEqual([["Октябрь"]]);
    expect(buttonData(view)).toEqual(["t.~2026-10"]);
  });

  it("answers about a category when the words name one, refunds taken off", () => {
    const { db, owner, categories } = october();
    const first = (question: Partial<QuestionPhrase>) =>
      readView(answerView(db, owner, ask({ period: OCTOBER, ...question }), NOW)).split("\n")[0];
    const food = "На категорию «Еда» в октябре ушло <b>4 950 RSD</b> · 3 записи";
    expect(first({ subject: "еду" })).toBe(food);
    expect(first({ subject: null, categoryId: categories.food.id })).toBe(food);
    // «Транспорт» holds the taxi, but the word itself is only in the note.
    expect(first({ subject: "такси" })).toBe("На «такси» в октябре ушло <b>1 200 RSD</b> · 1 запись");
  });

  it("prefers a note to a part of a category's name, and the part to nothing", () => {
    const { db, user, owner, add } = october();
    const cafes = createCategory(db, user.id, { name: "Кофе и рестораны" });
    add("2026-10-20", "ужин", 3000, { categoryId: cafes.id });
    const first = (subject: string) =>
      readView(answerView(db, owner, ask({ subject, period: OCTOBER }), NOW)).split("\n")[0];
    expect(first("кофе")).toContain("На «кофе» в октябре ушло <b>800 RSD</b>");
    expect(first("рестораны")).toContain("На категорию «Кофе и рестораны» в октябре ушло <b>3 000 RSD</b>");
  });

  it("covers the current month when no period is named, and everything when no subject is", () => {
    const { db, owner } = october();
    expect(readView(answerView(db, owner, ask({}), NOW))).toBe(
      "В ноябре ушло <b>7 000 RSD</b> · 1 запись\n\nбез категории 7 000",
    );
    expect(readView(answerView(db, owner, ask({ about: "received", period: OCTOBER }), NOW))).toContain(
      "В октябре пришло <b>180 000 RSD</b> · 1 запись",
    );
  });

  it("says plainly that nothing was found, and where the last one is", () => {
    const { db, owner } = october();
    expect(readView(answerView(db, owner, ask({ subject: "кофе" }), NOW))).toBe(
      "На «кофе» в ноябре расходов нет.\n\nПоследняя такая запись: 9 октября · −450 RSD · Кофе с собой · Еда",
    );
    expect(readView(answerView(db, owner, ask({ subject: "самолёт", period: OCTOBER }), NOW))).toBe(
      "На «самолёт» в октябре расходов нет.\n\nПоискать среди всех записей: <code>найди самолёт</code>",
    );
  });

  it("offers the last expense or a first line when a question about everything finds nothing", () => {
    const { db, owner } = october();
    const yesterday: Period = { unit: "day", from: "2026-11-11", to: "2026-11-11" };
    expect(readView(answerView(db, owner, ask({ period: yesterday }), NOW))).toBe(
      "Вчера расходов нет.\n\nПоследняя такая запись: 10 ноября · −7 000 RSD · кофта",
    );
    const { db: empty, owner: newcomer } = household();
    expect(readView(answerView(empty, newcomer, ask({}), NOW))).toContain("<code>кофе 350</code>");
    expect(readView(answerView(empty, newcomer, ask({ about: "received" }), NOW))).toContain(
      "<code>зарплата 180000</code>",
    );
  });

  it("names every kind of period", () => {
    const { db, owner, accounts } = october();
    const first = (period: Period, more: Partial<QuestionPhrase> = {}) =>
      readView(answerView(db, owner, ask({ period, ...more }), NOW)).split("\n")[0];
    expect(first({ unit: "day", from: "2026-11-10", to: "2026-11-10" })).toMatch(/^10 ноября ушло/);
    expect(first({ unit: "day", from: "2026-11-11", to: "2026-11-11" })).toBe("Вчера расходов нет.");
    expect(first({ unit: "week", from: "2026-11-09", to: "2026-11-15" })).toMatch(/^На этой неделе ушло/);
    expect(first({ unit: "year", from: "2026-01-01", to: "2026-12-31" })).toMatch(/^В 2026 году ушло/);
    expect(first({ unit: "range", from: "2026-10-28", to: "2026-11-12" })).toMatch(/^За 28 октября – 12 ноября ушло/);
    expect(first({ unit: "month", from: "2025-10-01", to: "2025-10-31" })).toBe("В октябре 2025 расходов нет.");
    expect(first(OCTOBER, { accountId: accounts.card.id, subject: "кофе" })).toMatch(
      /^На «кофе» со счёта «Карта» в октябре ушло <b>800 RSD/,
    );
    expect(first(OCTOBER, { accountId: accounts.cash.id })).toBe("Со счёта «Наличные» в октябре расходов нет.");
  });

  it("lists currencies side by side instead of adding them", () => {
    const { db, owner, add } = october();
    add("2026-10-15", "кофе", 4.5, { currency: "GBP" });
    expect(readView(answerView(db, owner, ask({ subject: "кофе", period: OCTOBER }), NOW))).toContain(
      "ушло <b>800 RSD</b> и <b>4,50 GBP</b> · 3 записи",
    );
  });

  it("answers about balances", () => {
    const { db, user, owner, accounts } = october();
    const balance = (question: Partial<QuestionPhrase>) =>
      readView(answerView(db, owner, ask({ about: "balance", ...question }), NOW));
    expect(balance({ accountId: accounts.card.id })).toBe(
      "«Карта»: остаток не указан\n\nЧтобы указать остаток, напишите, сколько сейчас на счёте: <code>остаток карта 12000</code>",
    );
    expect(balance({})).toContain("Остатки на счетах ещё не указаны.");
    setAccountBalance(db, user.id, accounts.card.id, 1_200_000);
    // One of three is known, and the answer says so.
    expect(balance({})).toMatch(/^Сейчас <b>12 000 RSD<\/b>\nЭто без счетов, где остаток не указан\.\n/);
    setAccountBalance(db, user.id, accounts.cash.id, -50_000);
    expect(balance({ subject: "карте" })).toBe("«Карта»: сейчас <b>12 000 RSD</b>");
    expect(balance({})).toMatch(/^Сейчас <b>11 500 RSD<\/b>\n/);
    setAccountBalance(db, user.id, accounts.pounds.id, 10_000);
    expect(balance({})).toContain("и <b>100 GBP</b>");
    expect(balance({})).not.toContain("Это без счетов");
    expect(balance({ subject: "вклад" })).toMatch(/^Счёта «вклад» нет\./);
  });

  it("answers about limits", () => {
    const { db, user, owner, categories, add } = october();
    add("2026-11-02", "продукты", 7500, { categoryId: categories.food.id });
    setCategoryLimit(db, user.id, { categoryId: categories.food.id, currency: "RSD", amountMinor: 1_000_000 });
    const limit = (subject: string | null) => readView(answerView(db, owner, ask({ about: "limit", subject }), NOW));
    expect(limit("еду")).toBe("<b>Еда: осталось 2 500 из 10 000 RSD</b>\n███████░░░ потрачено 7 500");
    expect(limit("транспорт")).toBe(
      "Лимита на «Транспорт» нет.\nПоставить на месяц: <code>лимит транспорт 30000</code>",
    );
    expect(limit(null)).toContain("<b>Лимиты на ноябрь</b>");
  });
});

describe("export", () => {
  it("writes exact amounts, local time, both sides of a transfer, and nothing a spreadsheet would run", () => {
    const ledger = household();
    const { db, user, owner, accounts, categories, add } = ledger;
    ledger.join();
    add("2026-10-01T22:30:00.000Z", '=1+1, "кофе"', 350.05, { categoryId: categories.food.id });
    add("2026-10-03", "-скидка", 0.05, { kind: "refund", createdBy: MEMBER_ID });
    add("2026-11-01", "не тот месяц", 1);
    recordTransfer(db, user.id, {
      fromAccountId: accounts.card.id,
      toAccountId: accounts.pounds.id,
      from: { minor: 1_350_000, currency: "RSD" },
      to: { minor: 10_000, currency: "GBP" },
      occurredAt: "2026-10-04T08:00:00.000Z",
      description: "обмен",
    });
    const file = exportCsv(db, owner, { unit: "month", from: "2026-10-01", to: "2026-10-31" }, TODAY);
    expect(file.name).toBe("mon22r-2026-10.csv");
    expect(file.caption).toBe("Октябрь 2026 · 3 записи");
    expect(file.content.charCodeAt(0)).toBe(0xfeff);
    const lines = file.content.slice(1).split("\r\n");
    expect(lines.slice(0, 3)).toEqual([
      "date,time,kind,amount,currency,account,category,note,author",
      `2026-10-02,00:30,расход,350.05,RSD,Карта,Еда,"'=1+1, ""кофе""",Аня`,
      "2026-10-03,14:00,возврат,0.05,RSD,Карта,,'-скидка,Боря",
    ]);
    expect(lines.slice(3).sort()).toEqual([
      "",
      "2026-10-04,10:00,перевод на счёт,100.00,GBP,Фунты,,обмен,Аня",
      "2026-10-04,10:00,перевод со счёта,13500.00,RSD,Карта,,обмен,Аня",
    ]);
  });

  it("covers the whole ledger without a month", () => {
    const { db, owner, add } = household();
    expect(exportCsv(db, owner, null, TODAY)).toMatchObject({
      name: "mon22r-all.csv",
      caption: "Все записи · записей нет",
    });
    add("2025-01-05", "кофе", 1);
    add("2026-11-05", "кофе", 2);
    expect(exportCsv(db, owner, null, TODAY).content.match(/кофе/g)).toHaveLength(2);
  });

  it("covers exactly the days that were asked for", () => {
    const { db, owner, add } = household();
    for (const day of ["2026-10-31", "2026-11-02", "2026-11-08", "2026-11-09"]) add(day, "кофе", 1);
    const week = exportCsv(db, owner, { unit: "week", from: "2026-11-02", to: "2026-11-08" }, TODAY);
    expect(week).toMatchObject({ name: "mon22r-2026-11-02_2026-11-08.csv", caption: "2–8 ноября · 2 записи" });
    const day = exportCsv(db, owner, { unit: "day", from: "2026-11-09", to: "2026-11-09" }, TODAY);
    expect(day).toMatchObject({ name: "mon22r-2026-11-09.csv", caption: "9 ноября · 1 запись" });
  });
});
