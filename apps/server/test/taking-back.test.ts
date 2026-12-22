import {
  createRegularPayment,
  listAccounts,
  listCategories,
  listCategoryLimits,
  listIncomeExpectations,
  listIncomePlans,
  listRegularPaymentLines,
  listRegularPayments,
  readPerson,
  recordTransaction,
  setCategoryLimit,
  updateAccount,
} from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { action, callbackData } from "../src/callbacks.js";
import { text, toast } from "../src/copy.js";
import { dataOf, labels, ledger, now, OWNER, open, openChat, readyOwner, type Sent, textOf } from "./chat.js";
import { memoryDatabase } from "./helpers.js";

const COFFEE = "expense 350 RSD кофе @Дебетовая";
const FOOD_UNDONE = text.settingsUndone(["лимит «Еда»"]);
const FOOD_KEPT = text.settingsKept(["лимит «Еда»"]);

/** Limits of a ledger as `category amount currency`. */
function limits({ db, user }: ReturnType<typeof open>): string[] {
  const names = new Map(listCategories(db, user.id).map(({ id, name }) => [id, name]));
  return listCategoryLimits(db, user.id).map(
    ({ categoryId, amountMinor, currency }) => `${names.get(categoryId)} ${amountMinor / 100} ${currency}`,
  );
}

const redrawn = (calls: readonly Sent[]) => calls.filter(({ method }) => method === "editMessageText");

describe("taking back a limit, a plan or a balance", () => {
  it("goes back over everything that one message said about the same thing", async () => {
    const opened = open();
    const [list] = await opened.chat.say("лимит на еду 20000\nлимит на еду 25000\nлимит на еду 30000");
    expect(limits(opened)).toEqual(["Еда 30000 RSD"]);
    await opened.chat.tap(list, "Отменить всё");
    expect(limits(opened)).toEqual([]);
  });

  it("is what a plain `отмени` right after it means, and the entry before it stays", async () => {
    const opened = open();
    const { db, user, chat } = opened;
    await chat.say("кофе 350");
    await chat.say("лимит еда 30000");
    await chat.say("лимит еда 40000");
    expect(textOf((await chat.say("отмени"))[0])).toBe(text.settingsUndone(["лимит «Еда»"]));
    expect(limits(opened)).toEqual(["Еда 30000 RSD"]);

    await chat.say("аренда 45000 каждый месяц 5 числа");
    await chat.say("/undo");
    expect(listRegularPayments(db, user.id)).toEqual([]);

    await chat.say("жду зарплату 180000 5-го");
    await chat.say("отмени");
    expect(listIncomePlans(db, user.id).filter(({ active }) => active)).toEqual([]);

    await chat.say("остаток наличные 5000");
    await chat.say("отмени");
    expect(listAccounts(db, user.id).find(({ name }) => name === "Наличные")?.openingMinor).toBeNull();
    expect(ledger(db)).toEqual([COFFEE]);
    // The first limit is still newer than the entry. With nothing of the kind left, the word means the entry again.
    await chat.say("отмени");
    expect(limits(opened)).toEqual([]);
    expect(ledger(db)).toEqual([COFFEE]);
    await chat.say("отмени");
    expect(ledger(db)).toEqual([]);
  });

  it("works from the button, from a reply and together with the entries of the same message", async () => {
    const opened = open();
    const { db, chat } = opened;
    const [saved] = await chat.say("лимит еда 30000");
    expect(labels(saved)).toEqual(["Отменить"]);
    await chat.say("кофе 350");
    await chat.tap(saved, "Отменить");
    expect(limits(opened)).toEqual([]);
    const [again] = await chat.say("лимит еда 30000");
    await chat.say("чай 90");
    await chat.reply(again, "отмени");
    expect(limits(opened)).toEqual([]);
    expect(ledger(db)).toHaveLength(2);

    const [list] = await chat.say("такси 900\nлимит еда 30000");
    const [answer] = await chat.tap(list, "Отменить всё");
    expect(textOf(answer)).toContain("лимит «Еда»");
    expect(limits(opened)).toEqual([]);
    expect(ledger(db)).toHaveLength(2);
  });

  it("leaves alone what was changed again since", async () => {
    const opened = open();
    const { chat } = opened;
    const [first] = await chat.say("лимит еда 30000");
    await chat.say("лимит еда 40000");
    await chat.say("кофе 350");
    expect((await chat.tap(first, "Отменить")).map(textOf)).toContain(FOOD_KEPT);
    expect(limits(opened)).toEqual(["Еда 40000 RSD"]);
    // The same for a message that had more to it.
    const [list] = await chat.say("такси 900\nлимит транспорт 7000");
    await chat.say("лимит транспорт 8000");
    expect(textOf((await chat.tap(list, "Отменить всё"))[0])).toContain(text.settingsKept(["лимит «Транспорт»"]));
    expect(limits(opened).sort()).toEqual(["Еда 40000 RSD", "Транспорт 8000 RSD"]);
  });

  it("works for an earlier message once the later change is taken back", async () => {
    const opened = open();
    const { chat } = opened;
    const [first] = await chat.say("лимит еда 30000");
    const [second] = await chat.say("лимит еда 40000");
    expect((await chat.tap(first, "Отменить")).map(textOf)).toContain(FOOD_KEPT);
    await chat.tap(second, "Отменить");
    expect(limits(opened)).toEqual(["Еда 30000 RSD"]);
    await chat.tap(first, "Отменить");
    expect(limits(opened)).toEqual([]);
  });

  it("is not mixed up by a limit in another currency", async () => {
    const opened = open();
    const { db, user, chat } = opened;
    const [saved] = await chat.say("лимит еда 30000");
    const food = listCategories(db, user.id).find(({ name }) => name === "Еда")?.id ?? "";
    setCategoryLimit(db, user.id, { categoryId: food, currency: "GBP", amountMinor: 20_000 });
    await chat.tap(saved, "Отменить");
    expect(limits(opened)).toEqual(["Еда 200 GBP"]);
  });

  it("does not claim to have undone what was the same before", async () => {
    const opened = open();
    const { db, chat } = opened;
    await chat.say("лимит еда 30000");
    await chat.say("кофе 350");
    const [again] = await chat.say("лимит еда 30000");
    expect(textOf((await chat.tap(again, "Отменить")).at(-1))).toBe(toast.nothingChanged);
    expect(limits(opened)).toEqual(["Еда 30000 RSD"]);
    await chat.say("отмени");
    expect(ledger(db)).toEqual([]);
  });

  it("goes back one message at a time, and to an entry written later first", async () => {
    const opened = open();
    const { db, user, chat } = opened;
    await chat.say("кофе 350");
    await chat.say("лимит еда 30000");
    await chat.say("лимит транспорт 7000");
    await chat.say("/undo");
    await chat.say("/undo");
    expect(limits(opened)).toEqual([]);
    expect(ledger(db)).toEqual([COFFEE]);

    await chat.say("лимит еда 30000");
    // Written in the app, not in the chat.
    recordTransaction(db, user.id, {
      accountId: opened.cash.id,
      kind: "expense",
      amountMinor: 99_900,
      currency: "RSD",
      occurredAt: now.toISOString(),
      description: "обувь",
      createdBy: OWNER,
      createdAt: new Date(now.getTime() + 60_000).toISOString(),
    });
    await chat.say("/undo");
    expect(ledger(db)).toEqual([COFFEE]);
    expect(limits(opened)).toEqual(["Еда 30000 RSD"]);
  });

  it("takes back a payment made from the plans before a limit set earlier", async () => {
    const opened = open();
    const { db, chat, pass } = opened;
    await chat.say("аренда 45000 каждый месяц 20 числа");
    pass(1);
    await chat.say("лимит еда 30000");
    pass(1);
    const [plans] = await chat.say("/plans");
    await chat.tap(plans, "Оплачено: аренда");
    expect(ledger(db)).toHaveLength(1);
    await chat.say("/undo");
    expect(ledger(db)).toEqual([]);
    expect(limits(opened)).toEqual(["Еда 30000 RSD"]);
  });

  it("shows on the message that had confirmed it", async () => {
    const { chat } = open();
    const [saved] = await chat.say("лимит еда 30000");
    const calls = await chat.say("/undo");
    expect(redrawn(calls)).toMatchObject([{ messageId: saved?.messageId, payload: { text: FOOD_UNDONE } }]);
    expect(textOf((await chat.tap(saved, "Отменить")).at(-1))).toBe(toast.alreadyUndone);
  });

  it("does not ask to send it again when only the answer was lost", async () => {
    let isLost = false;
    const db = memoryDatabase();
    readyOwner(db);
    const chat = openChat(db, {
      reject: (method, payload) => isLost && method === "sendMessage" && payload.text === FOOD_UNDONE,
    });
    await chat.say("кофе 350");
    await chat.say("лимит еда 30000");
    isLost = true;
    expect((await chat.say("/undo")).map(textOf)).toContain(text.doneUnconfirmed);
    expect(ledger(db)).toEqual([COFFEE]);
  });

  it("brings the lines of a plan back with it", async () => {
    const { db, user, chat } = open();
    const lines = (month: number) =>
      listIncomeExpectations(db, user.id, { year: 2026, month }).map(
        ({ name, dayOfMonth, expectedMinor }) => `${name} ${dayOfMonth} ${expectedMinor / 100}`,
      );
    // Today is 12 November, so the 5th comes in December and the 20th in November.
    await chat.say("жду зарплату 180000 каждый месяц 5-го");
    await chat.say("жду зарплату 200000 каждый месяц 20-го");
    expect(lines(11)).toEqual(["зарплата 20 200000"]);
    await chat.say("отмени");
    expect([lines(11), lines(12)]).toEqual([[], ["зарплата 5 180000"]]);

    await chat.say("жду зарплату 180000 каждый месяц 20-го");
    await chat.say("жду зарплату 200000 каждый месяц 5-го");
    await chat.say("отмени");
    expect(lines(11)).toEqual(["зарплата 20 180000"]);
  });

  it("expects nothing from a plan that was taken back after its income came", async () => {
    const { db, user, chat } = open();
    const [plan] = await chat.say("жду зарплату 180000 каждый месяц 20-го");
    const [income] = await chat.say("зарплата +180000");
    const close = labels(income).find((label) => label.startsWith("Засчитать"));
    await chat.tap(income, close ?? "");
    await chat.tap(plan, "Отменить");
    await chat.tap(income, "Отменить");
    expect(ledger(db)).toEqual([]);
    expect(listIncomeExpectations(db, user.id, { year: 2026, month: 11 })).toEqual([]);
  });
});

describe("a message that set something, after its text was changed", () => {
  const opening = ({ db, user }: ReturnType<typeof open>, name: string) =>
    listAccounts(db, user.id).find((account) => account.name === name)?.openingMinor;

  it("goes back to what was before the message", async () => {
    const opened = open();
    const { db, user, chat } = opened;
    await chat.say("лимит еда 5000");
    const limit = chat.nextId;
    const [saved] = await chat.say("лимит еда 30000");
    await chat.edit(limit, "лимит еда 35000");
    expect(limits(opened)).toEqual(["Еда 35000 RSD"]);
    await chat.tap(saved, "Отменить");
    expect(limits(opened)).toEqual(["Еда 5000 RSD"]);

    await chat.say("остаток наличные 1000");
    const balance = chat.nextId;
    await chat.say("остаток наличные 5000");
    await chat.edit(balance, "остаток наличные 7000");
    await chat.say("отмени");
    expect(opening(opened, "Наличные")).toBe(100_000);

    const rent = chat.nextId;
    await chat.say("аренда 45000 каждый месяц 20 числа");
    await chat.edit(rent, "аренда 46000 каждый месяц 20 числа");
    await chat.say("отмени");
    expect(listRegularPayments(db, user.id)).toEqual([]);
  });

  it("gives back what the old text had set elsewhere", async () => {
    const opened = open();
    const { db, user, chat } = opened;
    await chat.say("лимит еда 5000");
    const limit = chat.nextId;
    await chat.say("лимит еда 30000");
    await chat.edit(limit, "лимит транспорт 30000");
    expect(limits(opened).sort()).toEqual(["Еда 5000 RSD", "Транспорт 30000 RSD"]);
    await chat.say("отмени");
    expect(limits(opened)).toEqual(["Еда 5000 RSD"]);

    const balance = chat.nextId;
    await chat.say("остаток наличные 5000");
    await chat.edit(balance, "остаток дебетовая 5000");
    expect([opening(opened, "Наличные"), opening(opened, "Дебетовая")]).toEqual([null, 500_000]);

    await chat.say("аренда 40000 каждый месяц 20 числа");
    const net = chat.nextId;
    await chat.say("интернет 3000 каждый месяц 20 числа");
    await chat.edit(net, "аренда 3000 каждый месяц 20 числа");
    expect(listRegularPayments(db, user.id).map(({ name, amountMinor }) => `${name} ${amountMinor / 100}`)).toEqual([
      "аренда 3000",
    ]);
  });

  it("keeps the way back of the lines that did not change", async () => {
    const opened = open();
    const { db, chat } = opened;
    const id = chat.nextId;
    const [list] = await chat.say("такси 900\nлимит еда 30000");
    const calls = await chat.edit(id, "такси 950\nлимит еда 30000");
    expect(redrawn(calls)).toHaveLength(1);
    expect(textOf(calls[0])).toContain("Еда");
    await chat.tap(list, "Отменить всё");
    expect(ledger(db)).toEqual([]);
    expect(limits(opened)).toEqual([]);
  });

  it("takes back a line that is gone", async () => {
    const opened = open();
    const { db, chat } = opened;
    const id = chat.nextId;
    await chat.say("кофе 350\nлимит еда 30000");
    const calls = await chat.edit(id, "кофе 350");
    expect(calls.map(textOf).join("\n")).toContain(FOOD_UNDONE);
    expect(limits(opened)).toEqual([]);
    expect(ledger(db)).toEqual([COFFEE]);
  });

  it("says what stays when the way back is not known any more", async () => {
    const opened = open();
    const { db, chat } = opened;
    const id = chat.nextId;
    const [list] = await chat.say("кофе 350\nлимит еда 30000");
    const restarted = openChat(db);
    const edited = await restarted.deliver({
      update_id: 900,
      edited_message: {
        message_id: id,
        date: Math.floor(now.getTime() / 1000),
        edit_date: Math.floor(now.getTime() / 1000) + 60,
        chat: { id: OWNER, type: "private", first_name: "A" },
        from: { id: OWNER, is_bot: false, first_name: "A" },
        text: "кофе 360",
      },
    });
    const stays = text.settingsStay(["лимит еда 30000"]);
    expect(edited.map(textOf).join("\n")).toContain(stays);
    expect(limits(opened)).toEqual(["Еда 30000 RSD"]);

    // What is no longer there is not said to stay.
    await chat.say("убери лимит на еду");
    const [answer] = await openChat(db).tap(list, "Отменить всё");
    expect(textOf(answer)).not.toContain(stays);
  });

  it("does not say that a limit stays which was taken back already", async () => {
    const opened = open();
    const { chat } = opened;
    const id = chat.nextId;
    const [saved] = await chat.say("лимит еда 30000");
    await chat.tap(saved, "Отменить");
    const calls = await chat.edit(id, "еда 300");
    expect(calls.map(textOf).join("\n")).not.toContain("Осталось");
  });
});

describe("a confirmation of an entry and a limit", () => {
  it("is not redrawn as if it were only about the entry", async () => {
    const opened = open();
    const { db, chat } = opened;
    const [list] = await chat.say("кофе 350\nлимит еда 30000");
    const calls = await chat.say("/undo");
    expect(redrawn(calls)).toEqual([]);
    expect(ledger(db)).toEqual([]);
    await chat.tap(list, "Отменить всё");
    expect(limits(opened)).toEqual([]);
  });

  it("asks to change the limit by its text", async () => {
    const { chat } = open();
    const [saved] = await chat.say("лимит еда 30000");
    expect((await chat.reply(saved, "35000")).map(textOf)).toEqual([text.settingByText("лимит еда 30000")]);
  });
});

describe("bringing back what was removed or corrected", () => {
  async function after(...messages: readonly string[]) {
    const { db, chat } = open();
    let calls: Sent[] = [];
    for (const message of messages) calls = await chat.say(message);
    return { said: textOf(calls[0]), left: ledger(db) };
  }

  it.each([
    "верни",
    "верни обратно",
    "верни кофе",
    "верни 350",
    "восстанови",
    "восстанови запись",
    "отмени удаление",
    "я передумал, верни кофе",
    "ошиблась, верни",
    "зря удалил, верни",
    "ой, не то удалила",
    "случайно стёр кофе",
  ])("%s after `удали`", async (message) => {
    const { said, left } = await after("кофе 350", "удали", message);
    expect(said).toContain(text.restored);
    expect(left).toEqual([COFFEE]);
  });

  it.each(["верни", "верни как было", "отмени исправление"])("%s after `нет, 450`", async (message) => {
    const { said, left } = await after("кофе 350", "нет, 450", message);
    expect(said).toContain(text.correctionUndone);
    expect(left).toEqual([COFFEE]);
  });

  it("asks what `отмена` is about right after something was taken back", async () => {
    const removed = await after("кофе 350", "такси 800", "удали", "отмена");
    expect(removed.said).toBe(text.undoWhat.removed);
    expect(removed.left).toEqual([COFFEE]);
    const only = await after("кофе 350", "удали", "отмена");
    expect(only.said).toBe(text.undoneOnly);
    expect(only.left).toEqual([]);
    const corrected = await after("кофе 350", "нет, 450", "отмена");
    expect(corrected.said).toBe(text.undoWhat.corrected);
    expect(corrected.left).toEqual(["expense 450 RSD кофе @Дебетовая"]);
    // `удали` says it plainly, and so does the command.
    expect((await after("кофе 350", "такси 800", "удали", "удали")).left).toEqual([]);
    expect((await after("кофе 350", "такси 800", "/undo", "/undo")).left).toEqual([]);
    // Something new was written since.
    expect((await after("кофе 350", "удали", "такси 800", "отмена")).left).toEqual([]);
  });

  it.each([
    [["верни"], 0],
    [["верни долг 500"], 0],
    [["кофе 350", "верни"], 1],
    [["кофе 350", "удали", "верни чай"], 0],
    [["кофе 350", "удали", "верни", "верни"], 1],
  ])("has nothing to bring back: %j", async (messages, count) => {
    const { said, left } = await after(...messages);
    expect(said).toBe(text.nothingToRestore);
    expect(left).toHaveLength(count);
  });

  it("leaves `вернули 500` and a deleted application alone", async () => {
    expect((await after("вернули долг 500")).left).toEqual(["income 500 RSD долг @Дебетовая"]);
    expect((await after("случайно удалил фото, восстановление 500")).left).toHaveLength(1);
  });

  it("brings back both sides of a transfer, a whole list, and the payment an entry had closed", async () => {
    const moved = await after("с карты на наличные 5000", "удали", "верни");
    expect(moved.left).toEqual([
      "transfer 5000 RSD Дебетовая → Наличные @Дебетовая",
      "transfer 5000 RSD Дебетовая → Наличные @Наличные",
    ]);

    const { db, user, chat } = open();
    const [list] = await chat.say("кофе 350, такси 800");
    await chat.tap(list, "Отменить всё");
    expect(ledger(db)).toEqual([]);
    await chat.say("верни");
    expect(ledger(db)).toHaveLength(2);

    await chat.say("аренда 45000 каждый месяц 20 числа");
    const status = () => listRegularPaymentLines(db, user.id, { year: 2026, month: 11 })[0]?.status;
    await chat.say("аренда 45000");
    await chat.say("удали");
    expect(status()).toBe("due");
    await chat.say("верни");
    expect(status()).toBe("recorded");
  });

  it.each([["удали"], ["отмени"], ["это расход"]])("counts it in the plan again after %j", async (message) => {
    const { db, user, chat } = open();
    await chat.say("жду зарплату 120000 12-го");
    const [income] = await chat.say("зарплата 120000");
    await chat.tap(income, labels(income).find((label) => label.startsWith("Засчитать")) ?? "");
    const lines = () =>
      listIncomeExpectations(db, user.id, { year: 2026, month: 11 }).map((line) => [line.status, line.receivedMinor]);
    await chat.reply(income, message);
    expect(lines()).toEqual([["expected", 0]]);
    await chat.say("верни");
    expect(lines()).toEqual([["received", 12_000_000]]);
  });

  it("finds a removed entry for a day, and a correction only while it is the last thing done", async () => {
    const { db, chat, pass } = open();
    const [confirmation] = await chat.say("кофе 350");
    const [other] = await chat.say("чай 120");
    await chat.reply(confirmation, "удали");
    await chat.reply(other, "удали");
    pass(60);
    await chat.say("такси 800");
    // The latest one was the tea.
    expect(textOf((await chat.reply(confirmation, "верни"))[0])).toContain("кофе");
    expect(ledger(db)).toHaveLength(2);
    pass(24 * 60);
    expect(textOf((await chat.say("верни"))[0])).toBe(text.nothingToRestore);

    const corrected = await after("кофе 350", "нет, 450", "такси 800", "верни");
    expect(corrected.said).toBe(text.nothingToRestore);
    expect(corrected.left).toEqual(["expense 450 RSD кофе @Дебетовая", "expense 800 RSD такси @Дебетовая"]);
  });
});

describe("bringing back a line that an edit has removed", () => {
  const KEFIR = "expense 120 RSD кефир @Дебетовая";
  const BREAD = "expense 90 RSD хлеб @Дебетовая";

  /** `хлеб 90⏎кефир 120`, changed to `after`. An older entry was removed before that. */
  async function edited(after: string) {
    const { db, chat } = open();
    await chat.say("такси 800");
    await chat.say("удали");
    const id = chat.nextId;
    const [saved] = await chat.say("хлеб 90\nкефир 120");
    await chat.edit(id, after);
    return { db, chat, saved };
  }

  it("takes that one, not what was removed before", async () => {
    const { db, chat } = await edited("хлеб 90");
    expect(ledger(db)).toEqual([BREAD]);
    expect(textOf((await chat.say("верни"))[0])).toContain("кефир");
    expect(ledger(db)).toEqual([BREAD, KEFIR]);
    // The other one is still there for the next request.
    await chat.say("верни такси");
    expect(ledger(db)).toHaveLength(3);
  });

  it("works in reply to the confirmation, and next to a line that was changed", async () => {
    const { db, chat, saved } = await edited("хлеб 95");
    await chat.reply(saved, "верни");
    expect(ledger(db)).toEqual(["expense 95 RSD хлеб @Дебетовая", KEFIR]);
  });

  it("asks what `отмена` is about then", async () => {
    const { db, chat } = await edited("хлеб 90");
    expect(textOf((await chat.say("отмена"))[0])).toBe(text.undoWhat.removed);
    expect(ledger(db)).toEqual([BREAD]);
  });

  it("brings back both sides of a transfer, and the payment that a line had closed", async () => {
    const { db, user, chat } = open();
    const id = chat.nextId;
    await chat.say("хлеб 90\nс карты на наличные 5000");
    await chat.edit(id, "хлеб 90");
    expect(ledger(db)).toEqual([BREAD]);
    await chat.say("верни");
    expect(ledger(db)).toHaveLength(3);

    await chat.say("аренда 45000 каждый месяц 20 числа");
    const status = () => listRegularPaymentLines(db, user.id, { year: 2026, month: 11 })[0]?.status;
    const rent = chat.nextId;
    await chat.say("чай 60\nаренда 45000");
    expect(status()).toBe("recorded");
    await chat.edit(rent, "чай 60");
    expect(status()).toBe("due");
    await chat.say("верни");
    expect(status()).toBe("recorded");
  });
});

describe("undo and repeat", () => {
  it("in reply to an entry are about that entry", async () => {
    const { db, chat } = open();
    const [coffee] = await chat.say("кофе 350");
    await chat.say("такси 900");
    await chat.reply(coffee, "/undo");
    expect(ledger(db)).toEqual(["expense 900 RSD такси @Дебетовая"]);
    const [taxi] = await chat.say("чай 90");
    await chat.say("хлеб 80");
    await chat.reply(taxi, "/repeat");
    await chat.reply(taxi, "повтори");
    expect(ledger(db).filter((line) => line.includes("чай"))).toHaveLength(3);
    const [list] = await chat.say("/last");
    expect((await chat.reply(list, "/undo")).map(textOf)).toEqual([text.notAboutEntry]);
  });

  it("let the message `повтори` be changed into what was meant", async () => {
    const { db, chat } = open();
    await chat.say("кофе 350");
    const id = chat.nextId;
    await chat.say("повтори");
    await chat.edit(id, "кофе 420");
    expect(ledger(db)).toEqual([COFFEE, "expense 420 RSD кофе @Дебетовая"]);
  });

  it("answer a second press without touching what the first one said", async () => {
    const { chat } = open();
    const [saved] = await chat.say("кофе 350");
    const [undone] = await chat.tap(saved, "Отменить");
    const data = dataOf(saved, "Отменить");
    const second = await chat.press(data, OWNER, undone);
    expect(redrawn(second)).toEqual([]);
    expect(textOf(second.at(-1))).toBe(toast.alreadyUndone);
    // A message that still showed the entry says that it is gone, and what it was.
    expect(textOf((await chat.press(data, OWNER, saved))[0])).toBe(text.undone("−350\u00A0RSD · кофе"));
  });

  it("say that the account is closed", async () => {
    const { db, user, chat, cash } = open();
    const { transaction } = recordTransaction(db, user.id, {
      accountId: cash.id,
      kind: "expense",
      amountMinor: 35_000,
      currency: "RSD",
      occurredAt: now.toISOString(),
      description: "кофе",
      createdBy: OWNER,
    });
    updateAccount(db, user.id, cash.id, { archived: true });
    const data = callbackData(action.repeat, [transaction.id]) ?? "";
    expect(textOf((await chat.press(data)).at(-1))).toBe(toast.accountClosed);
  });

  it("keep a long list within one message", async () => {
    const { db, chat } = open();
    const [list] = await chat.say(Array.from({ length: 45 }, (_, item) => `кофе ${item + 100}`).join("\n"));
    const [answer] = await chat.tap(list, "Отменить всё");
    expect(textOf(answer)).toContain(text.andMore(25));
    expect(ledger(db)).toEqual([]);
  });
});

describe("messages about an entry", () => {
  it("all follow it, whichever of them it was changed from", async () => {
    const { chat } = open();
    const id = chat.nextId;
    const [saved] = await chat.say("кофе 350");
    const [corrected] = await chat.reply(saved, "450");
    const calls = await chat.edit(id, "кофе 500");
    expect(redrawn(calls).map(({ messageId }) => messageId)).toEqual(
      expect.arrayContaining([saved?.messageId, corrected?.messageId]),
    );
    const removed = await chat.reply(corrected, "удали");
    const about = redrawn(removed).filter(({ payload }) => String(payload.text).includes("Запись отменена"));
    expect(about.map(({ messageId }) => messageId)).toEqual(expect.arrayContaining([saved?.messageId]));
  });

  it("show an entry that a line of the new text no longer describes", async () => {
    const { db, chat } = open();
    const id = chat.nextId;
    await chat.say("кофе 350\nтакси 900");
    const calls = await chat.edit(id, "кофе 400\nтакси 31.02 900");
    const shown = calls.map(textOf).join("\n");
    expect(shown).toContain("400");
    expect(shown).toContain("запись осталась прежней");
    expect(ledger(db)).toEqual(["expense 400 RSD кофе @Дебетовая", "expense 900 RSD такси @Дебетовая"]);
  });

  it("say why a changed text was not taken", async () => {
    const { chat } = open();
    const id = chat.nextId;
    await chat.say("кофе 350");
    const [answer] = await chat.edit(id, "кофе 350 31.02");
    expect(textOf(answer)).toBe(`${text.noSuchDay}\n${text.entryStays}`);
  });
});

describe("answers in words", () => {
  it("ask about every line that lacks something, one after another", async () => {
    const { db, chat } = open();
    const calls = await chat.say("кофе 350\nхлеб\nмолоко");
    expect(calls.map(textOf).at(-1)).toBe(text.askAmount("хлеб"));
    const next = await chat.say("90");
    expect(next.map(textOf).at(-1)).toBe(text.askAmount("молоко"));
    await chat.say("120");
    expect(ledger(db)).toEqual([COFFEE, "expense 90 RSD хлеб @Дебетовая", "expense 120 RSD молоко @Дебетовая"]);
  });

  it("can be given in reply to the person's own message, and changed in reply to the question", async () => {
    const { db, chat } = open();
    const own: Sent = { method: "sendMessage", payload: {}, messageId: chat.nextId };
    const [question] = await chat.say("кофе");
    await chat.reply(own, "350");
    expect(ledger(db)).toEqual([COFFEE]);
    await chat.reply(question, "400");
    expect(ledger(db)).toEqual(["expense 400 RSD кофе @Дебетовая"]);
  });

  it("convert an entry that moves to an account in another currency", async () => {
    const { db, chat } = open();
    const [saved] = await chat.say("кофе 350");
    expect(textOf((await chat.reply(saved, "с фунтов"))[0])).toBe(text.amountNeeded("Фунты", "GBP"));
    await chat.say("2.50");
    expect(ledger(db)).toEqual(["expense 2.5 GBP кофе @Фунты"]);
  });

  it("name the account of a number written before them", async () => {
    const { db, chat } = open();
    await chat.say("350");
    await chat.say("наличные");
    expect(ledger(db)).toEqual(["expense 350 RSD @Наличные"]);
  });

  it("begin with yes or no", async () => {
    const { db, chat } = open();
    const [saved] = await chat.say("кофе 350");
    await chat.reply(saved, "нет, 450");
    expect(ledger(db)).toEqual(["expense 450 RSD кофе @Дебетовая"]);
  });

  it("answer a payment reminder with more than yes", async () => {
    const pay = async (...answers: readonly string[]) => {
      const { db, user, chat } = open();
      const rent = createRegularPayment(
        db,
        user.id,
        {
          name: "аренда",
          amountMinor: 6_500_000,
          currency: "RSD",
          dayOfMonth: 12,
          accountId: null,
          categoryId: null,
          startYear: 2026,
          startMonth: 11,
        },
        now,
      );
      const payload = {
        reply_markup: {
          inline_keyboard: [
            [{ text: "Оплачено", callback_data: callbackData(action.payRegular, [rent.id], "2026-11") }],
          ],
        },
      };
      const said: string[] = [];
      for (const answer of answers) {
        const [call] = await chat.reply({ method: "sendMessage", payload, messageId: 4000 }, answer);
        said.push(textOf(call));
      }
      const [line] = listRegularPaymentLines(db, user.id, { year: 2026, month: 11 });
      return { said, line, entries: ledger(db) };
    };
    for (const word of ["да!", "Да, оплатил", "уже оплачено", "готово."]) {
      expect((await pay(word)).entries, word).toEqual(["expense 65000 RSD аренда @Дебетовая"]);
    }
    expect((await pay("да, 67000 с наличных")).entries).toEqual(["expense 67000 RSD аренда @Наличные"]);
    expect((await pay("оплатил 67000")).entries).toEqual(["expense 67000 RSD аренда @Дебетовая"]);
    for (const word of ["нет", "ещё нет", "пока не оплатил", "потом"]) {
      const { said, line, entries } = await pay(word);
      expect(said, word).toEqual([text.notPaidYet]);
      expect(line?.status, word).not.toBe("recorded");
      expect(entries, word).toEqual([]);
    }
    expect(await pay("да, за квартиру и гараж")).toMatchObject({ said: [text.dueHint], entries: [] });
  });
});

describe("what is written after a command", () => {
  it("names a time in words", async () => {
    const { db, chat } = open();
    for (const [said, minute] of [
      ["9 вечера", 21 * 60],
      ["21 час", 21 * 60],
      ["в 8:30 утра", 8 * 60 + 30],
      ["12 ночи", 0],
    ] as const) {
      await chat.say(`/remind ${said}`);
      expect(readPerson(db, OWNER)?.reminderMinute, said).toBe(minute);
    }
    expect((await chat.say("/remind кофе")).map(textOf)).toContain(text.timeUnread("кофе"));
    expect(readPerson(db, OWNER)?.reminderMinute).toBe(0);
  });

  it("names a period, and says when it does not", async () => {
    const { chat } = open();
    expect(textOf((await chat.say("/month прошлый"))[0])).toContain("ктябрь");
    expect(textOf((await chat.say("/plans январь"))[0])).toContain("2027");
    expect(textOf((await chat.say("/plans октябрь"))[0])).toMatch(/октябрь(?! 2027)/);
    expect(textOf((await chat.say("/week прошлая"))[0])).not.toContain(text.argumentUnread("прошлая"));
    expect(textOf((await chat.say("/week мяу"))[0])).toContain(text.argumentUnread("мяу"));
  });
});
