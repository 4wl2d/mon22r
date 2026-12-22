import {
  createAccount,
  createIncomePlan,
  createRegularPayment,
  listIncomeExpectations,
  recordRegularPayment,
  setAccountBalance,
  setCategoryLimit,
  updateIncomeExpectation,
  upsertFxRate,
  writeDefaultAccountId,
} from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { accountsView } from "../src/views/accounts.js";
import { limitLine, limitsView, plansView } from "../src/views/budget.js";
import { quickKeyboard } from "../src/views/quick.js";
import { buttonData, buttonLabels, household, MEMBER_ID, readView } from "./helpers.js";

const NOW = new Date("2026-11-12T19:00:00.000Z");
const NOVEMBER = { year: 2026, month: 11 };

describe("limits", () => {
  it("shows what is left with a bar, the tightest first", () => {
    const { db, user, owner, categories, add } = household();
    const limit = (categoryId: string, amount: number) =>
      setCategoryLimit(db, user.id, { categoryId, currency: "RSD", amountMinor: amount * 100 });
    limit(categories.food.id, 30_000);
    limit(categories.transport.id, 1000);
    limit(categories.home.id, 5000);
    add("2026-11-02", "продукты", 27_500, { categoryId: categories.food.id });
    add("2026-11-02", "такси", 1500, { categoryId: categories.transport.id });
    add("2026-11-02", "food", 900, { categoryId: categories.food.id, currency: "GBP" });
    add("2026-10-31", "продукты", 9999, { categoryId: categories.food.id });
    expect(readView(limitsView(db, owner, NOW))).toBe(
      [
        "<b>Лимиты на ноябрь</b>",
        "",
        "Транспорт: лимит превышен на 500 RSD",
        "██████████ потрачено 1 500",
        "Еда: осталось 2 500 из 30 000 RSD",
        "█████████░ потрачено 27 500",
        "Дом: осталось 5 000 из 5 000 RSD",
        "░░░░░░░░░░ потрачено 0",
      ].join("\n"),
    );
  });

  it("shows how to set the first one", () => {
    const { db, owner, categories, add } = household();
    add("2026-11-02", "такси", 1500, { categoryId: categories.transport.id });
    expect(readView(limitsView(db, owner, NOW))).toContain("<code>лимит транспорт 30000</code>");
  });

  it("gives a confirmation one line about the entry's own limit", () => {
    const { db, user, categories, add } = household();
    const food = { categoryId: categories.food.id };
    const entry = add("2026-11-02", "продукты", 27_500, food);
    expect(limitLine(db, user.id, entry)).toBeNull();
    setCategoryLimit(db, user.id, { ...food, currency: "RSD", amountMinor: 3_000_000 });
    const line = (of: Parameters<typeof limitLine>[2]) => limitLine(db, user.id, of)?.replaceAll("\u00A0", " ");
    expect(line(entry)).toBe("Еда: осталось 2 500 из 30 000 RSD");
    expect(line(add("2026-11-03", "продукты", 3000, food))).toBe("Еда: лимит превышен на 500 RSD");
    expect(line(add("2026-11-04", "сыр", 1000, { ...food, kind: "refund" }))).toBe("Еда: осталось 500 из 30 000 RSD");
    // Neither another currency, nor an entry without a category, nor income counts toward it.
    expect(line(add("2026-11-04", "food", 10, { ...food, currency: "GBP" }))).toBeUndefined();
    expect(line(add("2026-11-04", "такси", 10))).toBeUndefined();
    expect(line(add("2026-11-04", "зарплата", 10, { ...food, kind: "income" }))).toBeUndefined();
    // Written in November about October.
    const late = add("2026-10-31", "продукты", 1000, { ...food, createdAt: "2026-11-05T10:00:00.000Z" });
    expect(line(late)).toBe("Еда в октябре: осталось 29 000 из 30 000 RSD");
  });
});

describe("plans", () => {
  function planned() {
    const ledger = household();
    const { db, user, accounts } = ledger;
    const base = { currency: "RSD", startYear: 2026, startMonth: 11 };
    const rent = createRegularPayment(db, user.id, { ...base, name: "Аренда", amountMinor: 4_500_000, dayOfMonth: 31 });
    const internet = createRegularPayment(db, user.id, {
      ...base,
      name: "Интернет",
      amountMinor: 250_000,
      dayOfMonth: 10,
    });
    const phone = createRegularPayment(db, user.id, { ...base, name: "Связь", amountMinor: 80_000, dayOfMonth: 5 });
    recordRegularPayment(db, user.id, {
      paymentId: phone.id,
      month: NOVEMBER,
      accountId: accounts.card.id,
      occurredAt: "2026-11-05T10:00:00.000Z",
    });
    createIncomePlan(db, user.id, {
      ...base,
      name: "Зарплата",
      amountMinor: 18_000_000,
      dayOfMonth: 12,
      recurrence: "monthly",
    });
    return { ...ledger, rent, internet };
  }

  it("lists a month in day order with what became of each line, and settles what is open", () => {
    const { db, owner } = planned();
    const view = plansView(db, owner, NOVEMBER, NOW);
    expect(readView(view)).toBe(
      [
        "<b>Планы на ноябрь</b>",
        "Осталось оплатить <b>47 500 RSD</b>",
        "",
        "5 ноября · Связь · −800 RSD · оплачено",
        "10 ноября · Интернет · −2 500 RSD · не оплачено",
        "12 ноября · Зарплата · +180 000 RSD · ещё не пришло",
        "30 ноября · Аренда · −45 000 RSD · впереди",
      ].join("\n"),
    );
    expect(buttonLabels(view)).toEqual([
      ["Оплачено: Интернет"],
      ["Пришло: Зарплата"],
      ["Оплачено: Аренда"],
      ["‹ октябрь", "декабрь ›"],
    ]);
    expect(buttonData(view)[0]).toMatch(/^P\..+\.~2026-11$/);
    expect(buttonData(view)[1]).toMatch(/^g\.[^~]+$/);
  });

  it("shows the missing part of an income that came in pieces", () => {
    const { db, user, owner } = planned();
    plansView(db, owner, NOVEMBER, NOW);
    const [salary] = listIncomeExpectations(db, user.id, NOVEMBER);
    updateIncomeExpectation(db, user.id, salary?.id ?? "", { status: "partial", receivedMinor: 5_000_000 });
    expect(readView(plansView(db, owner, NOVEMBER, NOW))).toContain(
      "12 ноября · Зарплата · +130 000 RSD · пришло 50 000 RSD",
    );
  });

  it("shows what was really paid and what really came", () => {
    const { db, user, owner, internet, accounts } = planned();
    recordRegularPayment(db, user.id, {
      paymentId: internet.id,
      month: NOVEMBER,
      accountId: accounts.card.id,
      occurredAt: "2026-11-10T10:00:00.000Z",
      amountMinor: 270_000,
    });
    plansView(db, owner, NOVEMBER, NOW);
    const [salary] = listIncomeExpectations(db, user.id, NOVEMBER);
    updateIncomeExpectation(db, user.id, salary?.id ?? "", { status: "received", receivedMinor: 17_500_000 });
    const shown = readView(plansView(db, owner, NOVEMBER, NOW));
    expect(shown).toContain("10 ноября · Интернет · −2 700 RSD · оплачено");
    expect(shown).toContain("12 ноября · Зарплата · +175 000 RSD · пришло");
    expect(shown).toContain("Осталось оплатить <b>45 000 RSD</b>");
  });

  it("only looks at a later month, and shortens its days", () => {
    const { db, owner } = planned();
    const view = plansView(db, owner, { year: 2027, month: 2 }, NOW);
    expect(readView(view)).toContain("28 февраля 2027 · Аренда · −45 000 RSD · впереди");
    expect(buttonLabels(view)).toEqual([["‹ январь 2027", "март 2027 ›"]]);
  });

  it("shows how to add the first payment", () => {
    const { db, owner } = household();
    expect(readView(plansView(db, owner, NOVEMBER, NOW))).toContain("<code>аренда 45000 каждый месяц 5 числа</code>");
  });
});

describe("accounts", () => {
  it("totals a currency only when every account in it has a balance", () => {
    const ledger = household();
    const { db, user, owner, member, accounts, add } = ledger;
    ledger.join();
    setAccountBalance(db, user.id, accounts.card.id, 5_000_000);
    writeDefaultAccountId(db, user.id, accounts.card.id);
    writeDefaultAccountId(db, user.id, accounts.cash.id, MEMBER_ID);
    add("2026-11-12", "кофе", 350);
    expect(readView(accountsView(db, owner))).toBe(
      [
        "<b>Счета</b>",
        "",
        "<b>RSD</b>",
        "Карта · 49 650 RSD · основной",
        "Наличные · остаток не указан",
        "",
        "<b>GBP</b>",
        "Фунты · остаток не указан",
        "",
        "Чтобы указать остаток, напишите, сколько сейчас на счёте: <code>остаток наличные 12000</code>",
      ].join("\n"),
    );
    setAccountBalance(db, user.id, accounts.cash.id, -65_000);
    const text = readView(accountsView(db, member));
    expect(text).toContain("<b>RSD</b> · всего <b>49 000</b>");
    expect(text).toContain("Наличные · −650 RSD · основной");
    expect(text).toContain("Карта · 49 650 RSD\n");
  });

  it("cuts a long name, and keeps the example something the bot can read", () => {
    const { db, user, owner } = household();
    createAccount(db, user.id, {
      name: "Накопительный счёт на большое путешествие",
      currency: "EUR",
      createdAt: "2025-01-01T00:00:00.000Z",
    });
    const text = readView(accountsView(db, owner));
    expect(text).toContain("Накопительный счёт на б… · остаток не указан");
    expect(text).toContain("<code>остаток накопительный счёт на б 12000</code>");
  });

  it("estimates the whole only when all of it is known", () => {
    const { db, user, owner, accounts } = household();
    upsertFxRate(db, {
      baseCurrency: "GBP",
      quoteCurrency: "RSD",
      numerator: 135,
      denominator: 1,
      asOf: "2026-11-11",
      source: "ecb",
    });
    setAccountBalance(db, user.id, accounts.card.id, 100_000);
    setAccountBalance(db, user.id, accounts.pounds.id, 1000);
    expect(readView(accountsView(db, owner))).not.toContain("≈");
    setAccountBalance(db, user.id, accounts.cash.id, 0);
    expect(readView(accountsView(db, owner))).toContain("Всего ≈ <b>2 350 RSD</b> по курсу на 11 ноября");
  });
});

describe("quick entries", () => {
  it("offers this person's own frequent lines in a form that can be read back", () => {
    const ledger = household();
    const { db, owner, member, add } = ledger;
    ledger.join();
    expect(quickKeyboard(db, owner, NOW)).toBeNull();
    add("2026-11-01", "кофе", 300);
    add("2026-11-02", "кофе", 350);
    add("2026-11-03", "coffee", 4.5, { currency: "GBP" });
    add("2026-11-04", "зп", 180_000, { kind: "income" });
    // Read as something else when typed: a transfer, and an amount inside the note.
    add("2026-11-05", "перевод на вклад", 5000);
    add("2026-11-06", "ремонт 150", 150);
    add("2026-11-07", "такси", 900, { createdBy: MEMBER_ID });
    const quick = quickKeyboard(db, owner, NOW);
    expect(quick?.lines[0]).toBe("кофе 350");
    expect([...(quick?.lines ?? [])].sort()).toEqual(["+зп 180000", "coffee 4.50 GBP", "кофе 350"]);
    expect(quick?.keyboard.is_persistent).toBe(true);
    expect(quick?.keyboard.resize_keyboard).toBe(true);
    expect(quickKeyboard(db, member, NOW)?.lines).toEqual(["такси 900"]);
  });

  it("keeps to nine", () => {
    const { db, owner, add } = household();
    for (const note of "абвгдежзик") add("2026-11-01", `покупка ${note}`, 100);
    const quick = quickKeyboard(db, owner, NOW);
    expect(quick?.lines).toHaveLength(9);
    expect(quick?.keyboard.keyboard.map((row) => row.length)).toEqual([3, 3, 3]);
  });
});
