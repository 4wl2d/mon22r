import {
  createCategory,
  createIncomePlan,
  createRegularPayment,
  markRegularPayment,
  recordTransfer,
  setCategoryLimit,
  upsertFxRate,
} from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { monthSummary } from "../src/month-summary.js";
import { compareLine, dayView, monthScreen, weekView } from "../src/views/periods.js";
import { buttonData, buttonLabels, household, MEMBER_ID, readView } from "./helpers.js";

/** Thursday, 20:00 in Belgrade. */
const NOW = new Date("2026-11-12T19:00:00.000Z");
const NOVEMBER = { year: 2026, month: 11 };
const OCTOBER = { year: 2026, month: 10 };

describe("comparison with another period", () => {
  it("says the difference as a rounded percent, and nothing when there is nothing to compare", () => {
    const than = "в октябре к этому дню";
    expect(compareLine(8800, 10_000, than)).toBe("на 12% меньше, чем в октябре к этому дню");
    expect(compareLine(30_000, 10_000, than)).toBe("на 200% больше, чем в октябре к этому дню");
    expect(compareLine(10_000, 10_000, than)).toBe("столько же, сколько в октябре к этому дню");
    expect(compareLine(100_001, 100_000, than)).toBe("почти столько же, сколько в октябре к этому дню");
    // 1.5% rounds up, and large sums stay exact.
    expect(compareLine(9_000_000_000_000_000, 6_000_000_000_000_000, than)).toContain("на 50% больше");
    expect(compareLine(10_150, 10_000, than)).toContain("на 2% больше");
    expect(compareLine(0, 10_000, than)).toBeNull();
    expect(compareLine(10_000, 0, than)).toBeNull();
    expect(compareLine(10_000, -500, than)).toBeNull();
  });
});

describe("day", () => {
  it("shows totals per currency and one line for each entry, a transfer included", () => {
    const { db, owner, user, accounts, categories, add } = household();
    add("2026-11-12", "кофе", 350, { categoryId: categories.food.id });
    add("2026-11-12", "coffee", 4.5, { currency: "GBP" });
    add("2026-11-12", "кроссовки", 5000, { kind: "refund" });
    recordTransfer(db, user.id, {
      fromAccountId: accounts.card.id,
      toAccountId: accounts.cash.id,
      from: { minor: 1_000_000, currency: "RSD" },
      to: { minor: 1_000_000, currency: "RSD" },
      occurredAt: "2026-11-12T08:00:00.000Z",
    });
    const view = dayView(db, owner, "2026-11-12", NOW);
    const text = readView(view);
    const [totals = "", entries = ""] = text.split("\n\n");
    expect(totals.split("\n")).toEqual([
      "<b>Сегодня, 12 ноября</b>",
      "Расходы <b>−4 650 RSD</b>",
      "Расходы <b>4,50 GBP</b>",
    ]);
    expect(entries.split("\n").sort()).toEqual(
      [
        "+5 000 RSD · кроссовки · возврат",
        "−350 RSD · кофе · Еда",
        "−4,50 GBP · coffee",
        "перевод 10 000 RSD · Карта → Наличные",
      ].sort(),
    );
    // Nothing can be ahead of today.
    expect(buttonLabels(view)).toEqual([["‹ 11 ноября"], ["Месяц"]]);
    expect(buttonData(view)).toEqual(["D.~2026-11-11", "t.~2026-11"]);
  });

  it("follows the ledger's own midnight", () => {
    const { db, owner, add } = household();
    add("2026-11-11T23:30:00.000Z", "ночное такси", 900);
    expect(readView(dayView(db, owner, "2026-11-12", NOW))).toContain("ночное такси");
    const yesterday = dayView(db, owner, "2026-11-11", NOW);
    expect(readView(yesterday)).toBe(
      "<b>Вчера, 11 ноября</b>\nЗаписей нет. Добавить задним числом: <code>11.11 такси 1200</code>",
    );
    expect(buttonLabels(yesterday)[0]).toEqual(["‹ 10 ноября", "12 ноября ›"]);
  });

  it("names the year of an old day and says what to write on an empty one", () => {
    const { db, owner } = household();
    expect(readView(dayView(db, owner, "2025-03-05", NOW))).toBe(
      "<b>5 марта 2025</b>\nЗаписей нет. Добавить задним числом: <code>5.03.2025 такси 1200</code>",
    );
    expect(readView(dayView(db, owner, "2026-11-12", NOW))).toContain("<code>кофе 350</code>");
  });

  it("stops at twenty entries and counts the rest", () => {
    const { db, owner, add } = household();
    for (let index = 0; index < 23; index += 1) add("2026-11-12", `покупка ${index}`, 100);
    const text = readView(dayView(db, owner, "2026-11-12", NOW));
    expect(text.match(/покупка/g)).toHaveLength(20);
    expect(text.endsWith("и ещё 3")).toBe(true);
  });
});

describe("week", () => {
  it("compares the current week with the same days of the week before", () => {
    const { db, owner, categories, add } = household();
    add("2026-11-02", "продукты", 1000);
    // Friday of last week lies after the day that today is compared with.
    add("2026-11-06", "ремонт", 90_000);
    add("2026-11-09", "продукты", 700, { categoryId: categories.food.id });
    add("2026-11-11", "такси", 180, { categoryId: categories.transport.id });
    add("2026-11-11", "зп", 5000, { kind: "income" });
    const view = weekView(db, owner, "2026-11-11", NOW);
    expect(readView(view)).toBe(
      [
        "<b>Эта неделя, 9–15 ноября</b>",
        "",
        "Расходы <b>880 RSD</b> · доходы 5 000 RSD",
        "Еда 700 · Транспорт 180",
        "На 12% меньше, чем на прошлой неделе к этому дню",
        "",
        "пн 9 · 700 RSD",
        "вт 10 · —",
        "ср 11 · 180 RSD",
        "чт 12 · —",
      ].join("\n"),
    );
    expect(buttonLabels(view)).toEqual([["‹ 2–8 ноября"]]);
  });

  it("shows a past week whole and lets one go forward", () => {
    const { db, owner, add } = household();
    add("2026-10-27", "продукты", 1000);
    add("2026-11-08", "продукты", 1500);
    const last = weekView(db, owner, "2026-11-08", NOW);
    expect(readView(last)).toContain("<b>Прошлая неделя, 2–8 ноября</b>");
    expect(readView(last)).toContain("На 50% больше, чем неделей раньше");
    expect(readView(last)).toContain("вс 8 · 1 500 RSD");
    const older = weekView(db, owner, "2026-11-01", NOW);
    expect(readView(older)).toContain("<b>26 октября – 1 ноября</b>");
    expect(buttonLabels(older)).toEqual([["‹ 19–25 октября", "2–8 ноября ›"]]);
    expect(buttonData(older)).toEqual(["w.~2026-10-19", "w.~2026-11-02"]);
  });

  it("keeps currencies apart and labels their estimate", () => {
    const { db, owner, add } = household();
    add("2026-11-10", "coffee", 10, { currency: "GBP" });
    add("2026-11-10", "кофе", 350);
    expect(readView(weekView(db, owner, "2026-11-10", NOW))).not.toContain("≈");
    upsertFxRate(db, {
      baseCurrency: "GBP",
      quoteCurrency: "RSD",
      numerator: 135,
      denominator: 1,
      asOf: "2026-11-11",
      source: "ecb",
    });
    const text = readView(weekView(db, owner, "2026-11-10", NOW));
    expect(text).toContain("Расходы <b>350 RSD</b>");
    expect(text).toContain("Расходы <b>10 GBP</b>");
    expect(text).toContain("Всего расходов ≈ <b>1 700 RSD</b> по курсу на 11 ноября");
    expect(text).toContain("вт 10 · 350 RSD · 10 GBP");
  });
});

describe("month", () => {
  it("adds the comparison, tight limits, what is due and who spent to the summary", () => {
    const ledger = household();
    const { db, user, owner, categories, add } = ledger;
    ledger.join();
    add("2026-10-05", "продукты", 10_000);
    // After the 12th, so outside the comparison.
    add("2026-10-20", "ремонт", 90_000);
    add("2026-11-03", "продукты", 8000, { categoryId: categories.food.id });
    add("2026-11-04", "такси", 800, { categoryId: categories.transport.id, createdBy: MEMBER_ID });
    const limit = (categoryId: string, amount: number) =>
      setCategoryLimit(db, user.id, { categoryId, currency: "RSD", amountMinor: amount * 100 });
    limit(categories.food.id, 9000);
    limit(categories.transport.id, 1000);
    limit(categories.home.id, 500);
    const plan = { currency: "RSD", startYear: 2026, startMonth: 11 };
    createRegularPayment(db, user.id, { ...plan, name: "Аренда", amountMinor: 4_500_000, dayOfMonth: 31 });
    const paid = createRegularPayment(db, user.id, { ...plan, name: "Интернет", amountMinor: 250_000, dayOfMonth: 3 });
    markRegularPayment(db, user.id, paid.id, NOVEMBER, "skipped");
    createIncomePlan(db, user.id, {
      ...plan,
      name: "Зарплата",
      amountMinor: 18_000_000,
      dayOfMonth: 15,
      recurrence: "monthly",
    });

    const view = monthScreen(db, owner, NOVEMBER, NOW, "https://example.test/app");
    const text = readView(view);
    expect(text).toBe(
      [
        "<b>Ноябрь 2026</b>",
        "",
        "<b>RSD</b> · расходы 8 800",
        "Еда 8 000 · Транспорт 800",
        "",
        "Расходы на 12% меньше, чем в октябре к этому дню",
        "",
        "<b>Лимиты</b>",
        "Еда: осталось 1 000 из 9 000 RSD",
        "",
        "<b>Осталось в этом месяце</b>",
        "15 ноября · Зарплата · +180 000 RSD",
        "30 ноября · Аренда · −45 000 RSD",
        "",
        "<b>Кто сколько потратил</b>",
        "Аня · 8 000 RSD",
        "Боря · 800 RSD",
      ].join("\n"),
    );
    // The summary itself keeps its shape for whoever uses it alone.
    expect(view.text.startsWith(monthSummary(db, user, NOVEMBER))).toBe(true);
    expect(buttonLabels(view)).toEqual([["‹ октябрь"], ["Открыть mon22r"]]);
  });

  it("compares a finished month with the whole month before and does not call its payments due", () => {
    const { db, user, owner, add } = household();
    add("2026-09-30", "продукты", 1000);
    add("2026-10-30", "продукты", 1500);
    createRegularPayment(db, user.id, {
      name: "Аренда",
      amountMinor: 100,
      currency: "RSD",
      dayOfMonth: 1,
      startYear: 2026,
      startMonth: 9,
    });
    const view = monthScreen(db, owner, OCTOBER, NOW);
    expect(readView(view)).toContain("Расходы на 50% больше, чем в сентябре");
    expect(readView(view)).not.toContain("к этому дню");
    expect(readView(view)).not.toContain("Аренда");
    expect(buttonLabels(view)).toEqual([["‹ сентябрь", "ноябрь ›"]]);
    expect(buttonLabels(monthScreen(db, owner, { year: 2026, month: 1 }, NOW))).toEqual([
      ["‹ декабрь 2025", "февраль ›"],
    ]);
  });

  it("compares the last day of a long month with all of a shorter one", () => {
    const { db, owner, add } = household();
    add("2026-09-30", "продукты", 1000);
    add("2026-10-31", "продукты", 2000);
    const text = readView(monthScreen(db, owner, OCTOBER, new Date("2026-10-31T20:00:00.000Z")));
    expect(text).toContain("Расходы на 100% больше, чем в сентябре к этому дню");
  });

  it("says what to write when a month is empty", () => {
    const { db, owner } = household();
    expect(readView(monthScreen(db, owner, NOVEMBER, NOW))).toBe(
      "<b>Ноябрь 2026</b>\nВ этом месяце записей нет.\nНапишите, что и сколько: <code>кофе 350</code>",
    );
    expect(readView(monthScreen(db, owner, OCTOBER, NOW))).toContain("<code>1.10 такси 1200</code>");
  });

  it("counts entries without an author as the owner's", () => {
    const ledger = household();
    ledger.join();
    ledger.add("2026-11-03", "продукты", 100, { createdBy: null });
    ledger.add("2026-11-03", "продукты", 200);
    expect(readView(monthScreen(ledger.db, ledger.owner, NOVEMBER, NOW))).not.toContain("Кто сколько");
    ledger.add("2026-11-03", "продукты", 50, { createdBy: MEMBER_ID });
    expect(readView(monthScreen(ledger.db, ledger.owner, NOVEMBER, NOW))).toContain("Аня · 300 RSD\nБоря · 50 RSD");
  });

  it("stays a valid message whatever the names and notes hold", () => {
    const { db, user, owner, add } = household();
    const long = `<b>&"${"очень длинное название ".repeat(20)}`;
    for (let index = 0; index < 60; index += 1) {
      const category = createCategory(db, user.id, { name: `${index} ${long}` });
      add("2026-11-12", `${long}\n${index}`, 100 + index, { categoryId: category.id });
      setCategoryLimit(db, user.id, { categoryId: category.id, currency: "RSD", amountMinor: 1 });
      createRegularPayment(db, user.id, {
        name: long,
        amountMinor: 100,
        currency: "RSD",
        dayOfMonth: 20,
        startYear: 2026,
        startMonth: 1,
      });
    }
    for (const view of [
      dayView(db, owner, "2026-11-12", NOW),
      weekView(db, owner, "2026-11-12", NOW),
      monthScreen(db, owner, NOVEMBER, NOW),
    ]) {
      expect(readView(view).split("\n").length).toBeLessThanOrEqual(25);
    }
  });
});
