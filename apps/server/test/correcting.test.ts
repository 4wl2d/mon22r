import { createAccount, createUser, listAccounts, listCategories, listTransactions } from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { text } from "../src/copy.js";
import { localDay } from "../src/days.js";
import { readCorrection, readMessage } from "../src/phrases.js";
import { createStarterSet } from "../src/starter.js";
import { GUEST, OWNER, openChat, open as openLedger, type Sent, textOf } from "./chat.js";
import { createWallet } from "./helpers.js";
import { CONTEXT } from "./language-context.js";

/** Replies that change an entry, and corrections sent as an ordinary message right after it. */

const ZONE = "Europe/Belgrade";

function open() {
  const world = openLedger();
  createStarterSet(world.db, world.user);
  return world;
}

type World = ReturnType<typeof open>;

/** Entries of the ledger, first written first, as `note amount category day account`. */
function entries({ db, user }: World): string[] {
  const names = new Map(
    [...listCategories(db, user.id), ...listAccounts(db, user.id)].map(({ id, name }) => [id, name]),
  );
  return [...listTransactions(db, user.id)]
    .reverse()
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .map((row) =>
      [
        row.description || "-",
        `${row.amountMinor / 100}${row.kind === "expense" ? "" : ` ${row.kind}`}`,
        names.get(row.categoryId ?? "") ?? "-",
        localDay(new Date(row.occurredAt), ZONE).slice(5),
        names.get(row.accountId) ?? "",
      ].join(" "),
    );
}

/** What the bot said, with the spaces inside its amounts as people type them. */
function answer(calls: readonly Sent[]): string {
  return textOf(calls.find((call) => call.method === "sendMessage")).replace(/[\u00a0\u202f]/g, " ");
}

type Extra = { readonly day?: string; readonly accountId?: string };

const LUNCH = "обед 350 Кафе 11-12 Дебетовая";
const COFFEE = "кофе 350 Кафе 11-12 Дебетовая";
const TAXI = "такси 900 Транспорт 11-12 Дебетовая";

describe("a reply to `обед 350`", () => {
  async function reply(message: string) {
    const world = open();
    const [confirmation] = await world.chat.say("обед 350");
    const calls = await world.chat.reply(confirmation, message);
    return { world, confirmation, said: answer(calls), left: entries(world) };
  }

  it.each([
    // A difference is added to the sum or taken from it.
    ["ещё 50", "обед 400 Кафе 11-12 Дебетовая"],
    ["и ещё 50", "обед 400 Кафе 11-12 Дебетовая"],
    ["и еще 50 чаевые", "обед 400 Кафе 11-12 Дебетовая"],
    ["ещё 200 чаевых", "обед 550 Кафе 11-12 Дебетовая"],
    ["увеличь на 100", "обед 450 Кафе 11-12 Дебетовая"],
    ["на 100 больше", "обед 450 Кафе 11-12 Дебетовая"],
    ["уменьши на 100", "обед 250 Кафе 11-12 Дебетовая"],
    ["на 49,50 дешевле", "обед 300.5 Кафе 11-12 Дебетовая"],
    // A number that belongs to the name is not a price.
    ["это 2 кофе", "2 кофе 350 Кафе 11-12 Дебетовая"],
    ["это айфон 15", "айфон 15 350 Кафе 11-12 Дебетовая"],
    ["айфон 15", "айфон 15 350 Кафе 11-12 Дебетовая"],
    ["не айфон 14, а айфон 15", "айфон 15 350 Кафе 11-12 Дебетовая"],
    // The words of the request do not get into the note.
    ["получилось 450", "обед 450 Кафе 11-12 Дебетовая"],
    ["поправь на 500", "обед 500 Кафе 11-12 Дебетовая"],
    ["с чаевыми 500", "обед 500 Кафе 11-12 Дебетовая"],
    ["в итоге 450", "обед 450 Кафе 11-12 Дебетовая"],
    ["давай 450", "обед 450 Кафе 11-12 Дебетовая"],
    ["450 с доставкой", "обед 450 Кафе 11-12 Дебетовая"],
    ["450 на двоих", "обед 450 Кафе 11-12 Дебетовая"],
    ["450 за всех", "обед 450 Кафе 11-12 Дебетовая"],
    ["моя часть 175", "обед 175 Кафе 11-12 Дебетовая"],
    ["450 за чай", "чай 450 Кафе 11-12 Дебетовая"],
    ["тогда 450", "обед 450 Кафе 11-12 Дебетовая"],
    ["нет - 450", "обед 450 Кафе 11-12 Дебетовая"],
    // What it was before is not what it should be.
    ["продукты, не кафе", "обед 350 Продукты 11-12 Дебетовая"],
    ["из кафе в продукты", "обед 350 Продукты 11-12 Дебетовая"],
    ["поменяй с кафе на продукты", "обед 350 Продукты 11-12 Дебетовая"],
    ["чай, не кофе", "чай 350 Кафе 11-12 Дебетовая"],
    ["замени кофе на чай", "чай 350 Кафе 11-12 Дебетовая"],
    ["ужин вместо обеда", "ужин 350 Кафе 11-12 Дебетовая"],
    ["наличные, не такси", "обед 350 Кафе 11-12 Наличные"],
    ["перекинь на наличные", "обед 350 Кафе 11-12 Наличные"],
    ["скорее продукты", "обед 350 Продукты 11-12 Дебетовая"],
    ["продукты, пожалуйста", "обед 350 Продукты 11-12 Дебетовая"],
    ["продукты плиз", "обед 350 Продукты 11-12 Дебетовая"],
    ["такси с вокзала на дачу", "такси с вокзала на дачу 350 Кафе 11-12 Дебетовая"],
    // A day said by its number.
    ["перенеси на 10", "обед 350 Кафе 11-10 Дебетовая"],
    ["перенеси на пятое", "обед 350 Кафе 11-05 Дебетовая"],
    ["шестого", "обед 350 Кафе 11-06 Дебетовая"],
    ["это было пятого", "обед 350 Кафе 11-05 Дебетовая"],
    // A category is what stands after the word, and a kind of purchase stands for the category that covers it.
    ["создай категорию спорт", "обед 350 спорт 11-12 Дебетовая"],
    ["новая категория спорт", "обед 350 спорт 11-12 Дебетовая"],
    ["перенеси в новую категорию спорт", "обед 350 спорт 11-12 Дебетовая"],
    ["не та категория, нужно продукты", "обед 350 Продукты 11-12 Дебетовая"],
    ["в категорию продукты пожалуйста", "обед 350 Продукты 11-12 Дебетовая"],
    ["обувь", "обед 350 Одежда 11-12 Дебетовая"],
    ["это одежда, а не еда", "обед 350 Одежда 11-12 Дебетовая"],
    ["спорт", "обед 350 Здоровье 11-12 Дебетовая"],
  ])("%s", async (message, expected) => {
    expect((await reply(message)).left).toEqual([expected]);
  });

  it.each([
    "этого не было",
    "такого не было",
    "не записывай это",
    "я это не покупал",
    "не заказывала",
    "передумал",
    "заказ отменили",
    "покупка отменена",
    "это повтор",
    "это дубль",
    "записал два раза",
    "забудь",
    "удали плиз",
    "удали обед",
  ])("%s takes it back", async (message) => {
    const { left, said } = await reply(message);
    expect(left).toEqual([]);
    expect(said).toContain("Запись отменена");
  });

  it.each([
    ["+50", "Не могу посчитать новую сумму"],
    ["плюс 50", "Не могу посчитать новую сумму"],
    ["минус 50", "Не могу посчитать новую сумму"],
    ["+10%", "Не могу посчитать новую сумму"],
    // The sign with a space after it, a currency, or what the difference is for.
    ["+ 50", "Не могу посчитать новую сумму"],
    ["- 50", "Не могу посчитать новую сумму"],
    ["+50 рсд", "Не могу посчитать новую сумму"],
    ["+5 евро", "Не могу посчитать новую сумму"],
    ["плюс 50 рсд", "Не могу посчитать новую сумму"],
    ["+ чаевые 50", "Не могу посчитать новую сумму"],
    ["+ 100 чаевых", "Не могу посчитать новую сумму"],
    ["+ доставка 200", "Не могу посчитать новую сумму"],
    ["+ такси 800", "Не понял, что исправить"],
    ["увеличь на 10%", "Не могу посчитать новую сумму"],
    ["на 10% дешевле", "Не могу посчитать новую сумму"],
    ["в два раза больше", "Не могу посчитать новую сумму"],
    ["ещё такси 200", "Не понял, что исправить"],
    ["на 400 дешевле", "Не могу посчитать новую сумму"],
    ["ещё 2 евро", "Не могу посчитать новую сумму"],
    ["не удаляй", "Не понял, что исправить"],
    ["это не я", "Не понял, что исправить"],
    ["удали кофе", "Не понял, что исправить"],
    ["перенеси на 45", "Не понял, что исправить"],
    ["вернул", "<code>возврат обед 350 RSD</code>"],
    ["вернула в магазин", "<code>возврат обед 350 RSD</code>"],
    ["вернули 200", "<code>возврат обед 200 RSD</code>"],
    ["не та категория", "<code>категория кафе</code>"],
    ["неверная категория", "<code>категория кафе</code>"],
    ["это еда", "Не нашёл одну категорию для «еда»"],
    ["еда", "Не нашёл одну категорию для «еда»"],
  ])("%s changes nothing and says what to write", async (message, hint) => {
    const { left, said, world } = await reply(message);
    expect(left).toEqual([LUNCH]);
    expect(said).toContain(hint);
    expect(listCategories(world.db, world.user.id)).toHaveLength(9);
  });

  it("says that a tag has made a new category, also in a list and in a changed message", async () => {
    const added = text.newCategory("кафэ");
    const { said, world } = await reply("#кафэ");
    expect(said).toContain(added);
    expect(answer(await world.chat.say("обед 900 #кафэ, такси 500"))).not.toContain("Новая категория");
    const other = open();
    const id = other.chat.nextId;
    expect(answer(await other.chat.say("хлеб 90, обед 900 #кафэ"))).toContain(`Дебетовая · кафэ\n${added}`);
    const [edited] = await other.chat.edit(id, "хлеб 90, обед 900 #кафе2");
    expect(textOf(edited)).toContain(text.newCategory("кафе2"));
  });

  it("offers a refund that can be sent as it is written", async () => {
    const { world, said } = await reply("вернул");
    await world.chat.say(/<code>(возврат.*?)<\/code>/.exec(said)?.[1] ?? "");
    expect(entries(world)).toEqual([LUNCH, "обед 350 refund Кафе 11-12 Дебетовая"]);
  });

  it("names an entry without a name", async () => {
    const world = open();
    const [confirmation] = await world.chat.say("350");
    await world.chat.reply(confirmation, "еда");
    expect(entries(world)).toEqual(["еда 350 - 11-12 Дебетовая"]);
  });

  it("does not add a difference twice when the reply is edited", async () => {
    const { world, confirmation } = await reply("завтра");
    const id = world.chat.nextId;
    await world.chat.reply(confirmation, "ещё 50");
    const calls = await world.chat.edit(id, "ещё 100");
    expect(entries(world)).toEqual(["обед 400 Кафе 11-12 Дебетовая"]);
    expect(answer(calls)).toContain("Не могу посчитать новую сумму");
    await world.chat.edit(id, "450");
    expect(entries(world)).toEqual(["обед 450 Кафе 11-12 Дебетовая"]);
  });
});

describe("a correction sent right after `кофе 350`", () => {
  async function after(...messages: readonly string[]) {
    const world = open();
    let calls: Sent[] = [];
    for (const message of messages) calls = await world.chat.say(message);
    return { said: answer(calls), left: entries(world) };
  }

  it.each([
    ["нет, 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["нет 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["хотя нет, 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["ой, 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["упс, 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["ошибся, 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["точнее 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["вернее 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["то есть 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["на самом деле 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["должно быть 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["там было 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["последняя запись 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["450 вместо 350", "кофе 450 Кафе 11-12 Дебетовая"],
    ["не 350, а 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["не 350 а 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["блин, не 350, а 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["450, а не 350", "кофе 450 Кафе 11-12 Дебетовая"],
    ["с 350 на 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["кофе не 350, а 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["кофе 450 вместо 350", "кофе 450 Кафе 11-12 Дебетовая"],
    ["ой, кофе 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["исправь на 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["на 100 больше", "кофе 450 Кафе 11-12 Дебетовая"],
    ["добавь 50 к последней", "кофе 400 Кафе 11-12 Дебетовая"],
    ["добавь 50 к кофе", "кофе 400 Кафе 11-12 Дебетовая"],
    ["это было вчера", "кофе 350 Кафе 11-11 Дебетовая"],
    ["нет, вчера", "кофе 350 Кафе 11-11 Дебетовая"],
    ["ой, наличными", "кофе 350 Кафе 11-12 Наличные"],
    ["нет, продукты", "кофе 350 Продукты 11-12 Дебетовая"],
    ["поменяй категорию на продукты", "кофе 350 Продукты 11-12 Дебетовая"],
    ["нет, чай", "чай 350 Кафе 11-12 Дебетовая"],
    ["не кофе, а чай", "чай 350 Кафе 11-12 Дебетовая"],
    ["не кофе, а чай 450", "чай 450 Кафе 11-12 Дебетовая"],
    // The sign people correct their own message with.
    ["*450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["450*", "кофе 450 Кафе 11-12 Дебетовая"],
    ["кофе 450*", "кофе 450 Кафе 11-12 Дебетовая"],
    ["чай*", "чай 350 Кафе 11-12 Дебетовая"],
    ["* 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["кофе *450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["блин, 450", "кофе 450 Кафе 11-12 Дебетовая"],
    // Neither a face nor a mark says anything.
    ["😅 нет, 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["нет, 450!", "кофе 450 Кафе 11-12 Дебетовая"],
    ["ой, 450))", "кофе 450 Кафе 11-12 Дебетовая"],
    ["это было вчера 🙈", "кофе 350 Кафе 11-11 Дебетовая"],
    ["не кофе, а чай.", "чай 350 Кафе 11-12 Дебетовая"],
    ["🙏 кофе не 350, а 450.", "кофе 450 Кафе 11-12 Дебетовая"],
    // The words of a correction after the sum.
    ["450, ошиблась", "кофе 450 Кафе 11-12 Дебетовая"],
    ["450 точнее", "кофе 450 Кафе 11-12 Дебетовая"],
    ["кофе 450 точнее", "кофе 450 Кафе 11-12 Дебетовая"],
    ["в смысле 450", "кофе 450 Кафе 11-12 Дебетовая"],
    // What it came to.
    ["оказалось 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["сумма 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["по чеку 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["кофе стоил 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["вышло дороже, 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["было 350, стало 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["кофе был 350, а стал 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["с чаевыми 400", "кофе 400 Кафе 11-12 Дебетовая"],
    ["кофе с чаевыми 400", "кофе 400 Кафе 11-12 Дебетовая"],
    ["всё-таки 400", "кофе 400 Кафе 11-12 Дебетовая"],
    ["оказывается 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["а кофе стоил 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["за кофе вышло 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["цена кофе 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["с чаевыми 400 наличными", "кофе 400 Кафе 11-12 Наличные"],
    ["со скидкой 300", "кофе 300 Кафе 11-12 Дебетовая"],
    ["моя половина 175", "кофе 175 Кафе 11-12 Дебетовая"],
    // What it was.
    ["это не кофе, а чай", "чай 350 Кафе 11-12 Дебетовая"],
    ["это был чай", "чай 350 Кафе 11-12 Дебетовая"],
    ["это был чай за 350", "чай 350 Кафе 11-12 Дебетовая"],
    ["перепутал, это чай", "чай 350 Кафе 11-12 Дебетовая"],
    ["чай 450, а не кофе", "чай 450 Кафе 11-12 Дебетовая"],
    ["название чай", "чай 350 Кафе 11-12 Дебетовая"],
    ["категория продукты", "кофе 350 Продукты 11-12 Дебетовая"],
    ["#продукты", "кофе 350 Продукты 11-12 Дебетовая"],
    ["в продукты", "кофе 350 Продукты 11-12 Дебетовая"],
    // The day and the account.
    ["кофе вчера", "кофе 350 Кафе 11-11 Дебетовая"],
    ["кофе был вчера", "кофе 350 Кафе 11-11 Дебетовая"],
    ["кофе не вчера, а позавчера", "кофе 350 Кафе 11-10 Дебетовая"],
    ["350 было вчера", "кофе 350 Кафе 11-11 Дебетовая"],
    ["дата 10.11", "кофе 350 Кафе 11-10 Дебетовая"],
    ["кофе наличными", "кофе 350 Кафе 11-12 Наличные"],
    ["наличными", "кофе 350 Кафе 11-12 Наличные"],
    ["счёт наличные", "кофе 350 Кафе 11-12 Наличные"],
    ["а кофе наличными", "кофе 350 Кафе 11-12 Наличные"],
    ["платила наличкой", "кофе 350 Кафе 11-12 Наличные"],
    ["я платил наличными", "кофе 350 Кафе 11-12 Наличные"],
    ["оплата налом", "кофе 350 Кафе 11-12 Наличные"],
    ["кофе 350 наличными, а не картой", "кофе 350 Кафе 11-12 Наличные"],
  ])("%s", async (message, expected) => {
    const { left, said } = await after("кофе 350", message);
    expect(left).toEqual([expected]);
    expect(said).toContain("Исправлено. Было: −350 RSD · кофе");
  });

  it.each(["кофе 350 удали", "кофе 350 отмена", "удали кофе", "ой, удали", "я это не покупал", "передумал"])(
    "%s takes it back",
    async (message) => {
      const { left, said } = await after("кофе 350", message);
      expect(left).toEqual([]);
      expect(said).toContain("Запись отменена");
    },
  );

  it.each([
    // Another name, another old sum, a sum that is no answer.
    ["ой, такси 450", "отправьте <code>такси 450</code>"],
    ["нет, с карты на наличные 6000", "отправьте <code>с карты на наличные 6000</code>"],
    ["такси не 350, а 450", "Не понял, какую запись исправить"],
    ["не 340, а 450", "Не понял, какую запись исправить"],
    ["не чай, а кофе", "Не понял, какую запись исправить"],
    ["добавь 50 к чаю", "Не понял, какую запись исправить"],
    ["удали чай", "Не понял, какую запись исправить"],
    ["удали все записи", "Не понял, какую запись исправить"],
    // These may be about the day as well as about the entry.
    ["не было", "Не понял, какую запись исправить"],
    ["больше ничего не покупал", "Не понял, какую запись исправить"],
    ["сегодня трат не было", "записывать нечего"],
    ["нет, всё сложно", "Не понял, какую запись исправить"],
    ["нет, завтра", "Не понял, какую запись исправить"],
    ["нет, в евро", "Не понял, какую запись исправить"],
    // Something is wrong, and nothing says what.
    ["ошибка", "Не понял, какую запись исправить"],
    ["хотя нет", "Не понял, какую запись исправить"],
    ["ой", "Не понял, какую запись исправить"],
    ["всё наличными", "Не понял, какую запись исправить"],
    // It would cost less with the tip than without it.
    ["с чаевыми 300", "отправьте <code>300</code>"],
    // Nor more with a discount, and a share is less than the whole.
    ["со скидкой 400", "отправьте <code>400</code>"],
    ["наша часть 900", "отправьте <code>900</code>"],
    // Another name with another sum is another purchase as well.
    ["это был чай за 400", "отправьте <code>чай 400</code>"],
    ["это чай 400", "отправьте <code>чай 400</code>"],
    ["это такси 800", "отправьте <code>такси 800</code>"],
    ["ой, была у врача 6000", "отправьте <code>была у врача 6000</code>"],
    ["нет, в лидле 3400", "отправьте <code>в лидле 3400</code>"],
    ["вышло 9000", "отправьте <code>9000</code>"],
    ["увеличь на 10%", "Не могу посчитать новую сумму"],
    ["раздели пополам", "Не могу посчитать новую сумму"],
  ])("%s is asked about", async (message, hint) => {
    const { left, said } = await after("кофе 350", message);
    expect(left).toEqual([COFFEE]);
    expect(said).toContain(hint);
  });

  it.each([
    ["450", "- 450 - 11-12 Дебетовая"],
    ["ещё 50", "- 50 - 11-12 Дебетовая"],
    ["ой, забыл такси 900", TAXI],
    ["нет, ещё такси 900", TAXI],
    ["чай 450 вместо 500", "чай вместо 500 450 - 11-12 Дебетовая"],
    ["блин 150", "блин 150 - 11-12 Дебетовая"],
    ["кофе 450", "кофе 450 Кафе 11-12 Дебетовая"],
    ["доставка 450", "доставка 450 - 11-12 Дебетовая"],
    ["такси вышло 900", TAXI],
    ["билет был 500, стал 450", "билет был 500, стал 450 - 11-12 Дебетовая"],
    ["такси 900, а не метро", TAXI],
    ["счёт за воду 450", "счёт за воду 450 Дом 11-12 Дебетовая"],
    // Where somebody was, and what it came to there.
    ["была у врача 6000", "была у врача 6000 Здоровье 11-12 Дебетовая"],
    ["был в лидле 3400", "был в лидле 3400 Продукты 11-12 Дебетовая"],
    ["была сегодня в магазине 4300", "была в магазине 4300 - 11-12 Дебетовая"],
    ["был с детьми в кино 1400", "был с детьми в кино 1400 Развлечения 11-12 Дебетовая"],
    ["там в магазине 4300", "там в магазине 4300 - 11-12 Дебетовая"],
    ["куртка со скидкой 1300", "куртка со скидкой 1300 Одежда 11-12 Дебетовая"],
    ["блин 360", "блин 360 - 11-12 Дебетовая"],
  ])("%s is one more entry", async (message, second) => {
    expect((await after("кофе 350", message)).left).toEqual([COFFEE, second]);
  });

  it("takes the latest entry, or the only one that is named", async () => {
    const pair = ["кофе 350", "такси 900"] as const;
    expect((await after(...pair, "нет, 950")).left).toEqual([COFFEE, "такси 950 Транспорт 11-12 Дебетовая"]);
    expect((await after(...pair, "кофе не 350, а 450")).left).toEqual(["кофе 450 Кафе 11-12 Дебетовая", TAXI]);
    expect((await after(...pair, "не 350, а 450")).left).toEqual(["кофе 450 Кафе 11-12 Дебетовая", TAXI]);
    expect((await after(...pair, "кофе удали")).left).toEqual([TAXI]);
    for (const first of [pair, [pair.join("\n")]]) {
      expect((await after(...first, "такси было вчера")).left).toEqual(["такси 900 Транспорт 11-11 Дебетовая", COFFEE]);
      expect((await after(...first, "кофе наличными")).left).toEqual(["кофе 350 Кафе 11-12 Наличные", TAXI]);
    }
  });

  it("asks when the message before has several entries, or two are called the same", async () => {
    const both = await after("кофе 350, такси 900", "нет, 950");
    expect(both.left).toEqual([COFFEE, TAXI]);
    expect(both.said).toContain("Не понял, какую запись исправить");
    expect((await after("кофе 350, такси 900", "такси не 900, а 950")).left).toEqual([
      COFFEE,
      "такси 950 Транспорт 11-12 Дебетовая",
    ]);
    for (const message of ["всё вчера", "всё наличными", "наличными", "*950"]) {
      const asked = await after("кофе 350, такси 900", message);
      expect(asked.left).toEqual([COFFEE, TAXI]);
      expect(asked.said).toContain("Не понял, какую запись исправить");
    }
    for (const message of ["это всё вчера", "оба наличными", "удали всё", "удали оба", "платил наличными"]) {
      expect(await after("кофе 350, такси 900", message)).toEqual({ said: text.whichOfSeveral, left: [COFFEE, TAXI] });
    }
    expect((await after("кофе 350", "кофе 350", "удали кофе")).left).toEqual([COFFEE, COFFEE]);
  });

  it("writes all of them again as it says", async () => {
    const world = open();
    const [list] = await world.chat.say("кофе 350, такси 900");
    await world.chat.tap(list, "Отменить всё");
    await world.chat.say("кофе 350, такси 900, всё вчера");
    expect(entries(world)).toEqual(["кофе 350 Кафе 11-11 Дебетовая", "такси 900 Транспорт 11-11 Дебетовая"]);
  });

  it.each(["из них алкоголь 1200", "из них 1200 алкоголь", "в том числе вино 900", "там был алкоголь на 1200"])(
    "%s is a part of what is written",
    async (message) => {
      const { left, said } = await after("обед 3400", message);
      expect(left).toEqual(["обед 3400 Кафе 11-12 Дебетовая"]);
      expect(said).toBe(text.partOfEntry);
      expect((await after(`обед 3400\n${message}`)).left).toEqual(left);
    },
  );

  it("can be corrected again", async () => {
    expect((await after("кофе 350", "нет, 450", "нет, 500")).left).toEqual(["кофе 500 Кафе 11-12 Дебетовая"]);
    expect((await after("кофе 350", "нет, 450", "нет, 350")).left).toEqual([COFFEE]);
  });

  it("follows its own message when that is edited", async () => {
    const world = open();
    await world.chat.say("кофе 350");
    const id = world.chat.nextId;
    await world.chat.say("нет, 450");
    await world.chat.edit(id, "нет, 550");
    expect(entries(world)).toEqual(["кофе 550 Кафе 11-12 Дебетовая"]);
  });

  it("does not reach past a setting or an entry that was taken back", async () => {
    const limited = await after("кофе 350", "лимит на кафе 5000", "нет, 6000");
    expect(limited.left).toEqual([COFFEE]);
    expect((await after("кофе 350", "такси 900", "отмени", "нет, 450")).left).toEqual([COFFEE]);
  });

  it.each([
    ["лимит на кафе 10000", "нет, 12000"],
    ["на карте 45000", "нет, 46000"],
    ["аренда 50000 каждый месяц 5 числа", "нет, 6 числа"],
    ["жду зарплату 100000 15 ноября", "нет, 120000"],
  ])("tells how to change what `%s` has set: %s", async (setting, message) => {
    const { left, said } = await after("кофе 350", setting, message);
    expect(said).toBe(text.settingByText(setting));
    expect(left).toEqual([COFFEE]);
    // An entry written since is what a correction is about again.
    expect((await after(setting, "кофе 350", "нет, 450")).left).toEqual(["кофе 450 Кафе 11-12 Дебетовая"]);
  });

  it.each([
    "на наличные",
    "пришла на наличные",
    "пришло наличными",
    "получил наличными",
    "упала на наличные",
    "зарплата пришла на наличные",
    "деньги пришли на наличные",
    "это на наличные",
  ])("moves an income that has just come: %s", async (message) => {
    const { left, said } = await after("зарплата 100000", message);
    expect(left).toEqual(["зарплата 100000 income - 11-12 Наличные"]);
    expect(said).toContain("Исправлено. Было: +100 000 RSD · зарплата");
  });

  it("does not take the same words for a correction of a purchase or for one with a sum", async () => {
    expect((await after("кофе 350", "на наличные")).left).toEqual([COFFEE]);
    expect((await after("кофе 350", "пришла на наличные")).left).toEqual([COFFEE]);
    const [salary, bonus] = (await after("зарплата 100000", "премия 5000 на наличные")).left;
    expect(salary).toBe("зарплата 100000 income - 11-12 Дебетовая");
    expect(bonus).toContain("5000 income");
  });

  it("answers an open question first", async () => {
    expect((await after("кофе", "нет, 350")).left).toEqual([COFFEE]);
    expect((await after("кофе", "наличными", "350")).left).toEqual(["кофе 350 Кафе 11-12 Наличные"]);
    expect((await after("такси 900", "кофе", "ой, 350")).left).toEqual([TAXI, COFFEE]);
    const dropped = await after("такси 900", "кофе", "передумал");
    expect(dropped.left).toEqual([TAXI]);
    expect(dropped.said).toBe(text.questionDropped);
  });

  it("changes a transfer, and asks which sum of an exchange is meant", async () => {
    const moved = await after("с карты на наличные 5000", "нет, 6000");
    expect(moved.said).toContain("Было: перевод 5 000 RSD");
    expect(moved.left.map((entry) => entry.includes(" 6000 "))).toEqual([true, true]);

    const world = open();
    createAccount(world.db, world.user.id, { name: "Евро", currency: "EUR" });
    await world.chat.say("обменял 100 евро на 11700 динар");
    const before = entries(world);
    expect(answer(await world.chat.say("нет, 11800"))).toContain("Не понял, какую запись исправить");
    expect(entries(world)).toEqual(before);
    await world.chat.say("нет, 11800 динар");
    expect(entries(world).join()).toContain(" 11800 ");
  });

  it("knows only what the same person wrote", async () => {
    const world = open();
    const guest = createUser(world.db, { telegramId: GUEST, homeCurrency: "RSD", timeZone: ZONE });
    createWallet(world.db, guest.id);
    const chat = openChat(world.db, { allowed: new Set([OWNER, GUEST]) });
    await chat.say("кофе 350");
    expect(answer(await chat.say("нет, 450", GUEST))).toContain("Не понял, какую запись исправить");
    expect(entries(world)).toEqual([COFFEE]);
    expect(listTransactions(world.db, guest.id)).toEqual([]);
  });

  it("writes nothing when no entry was made here lately", async () => {
    for (const message of ["нет, 450", "не 350, а 450", "кофе не 350, а 450", "450 вместо 350", "кофе 350 удали"]) {
      const { left, said } = await after(message);
      expect(left).toEqual([]);
      expect(said).toContain("Не понял, какую запись исправить");
    }
    const world = open();
    await world.chat.say("кофе 350");
    world.pass(11);
    expect(answer(await world.chat.say("нет, 450"))).toContain("Не понял, какую запись исправить");
    expect(entries(world)).toEqual([COFFEE]);
  });

  it("does not guess after a restart", async () => {
    const world = open();
    await world.chat.say("кофе 350");
    const restarted = openChat(world.db, { from: world.chat.nextId });
    expect(answer(await restarted.say("нет, 450"))).toContain("Не понял, какую запись исправить");
    expect(entries(world)).toEqual([COFFEE]);
  });

  it("takes no answer to its own question for an entry", async () => {
    const world = open();
    await world.chat.say("кофе 350");
    const [question] = await world.chat.say("ой, такси 450");
    await world.chat.reply(question, "450");
    expect(entries(world)).toEqual([COFFEE]);
    await world.chat.reply(question, "такси 900");
    expect(entries(world)).toEqual([COFFEE, TAXI]);
  });
});

describe("a line that corrects itself", () => {
  it.each([
    "кофе 350, точнее 450",
    "кофе 350, ой, 450",
    "кофе 350 нет, 450",
    "ой, забыл кофе 450",
    "кофе 350, то есть 450",
  ])("%s", (message) => {
    expect(readMessage(message, CONTEXT).map(({ reading }) => reading)).toMatchObject([
      { type: "expense", note: "кофе", amountMinor: 450_00 },
    ]);
  });

  it.each<[string, number, string, Extra?]>([
    ["кофе 350 вчера, точнее позавчера", 350, "кофе", { day: "2026-11-10" }],
    ["вчера, нет, позавчера кофе 350", 350, "кофе", { day: "2026-11-10" }],
    ["кофе 350 не вчера, а позавчера", 350, "кофе", { day: "2026-11-10" }],
    ["кофе 350 позавчера, а не вчера", 350, "кофе", { day: "2026-11-10" }],
    ["кофе 350 5 ноября, точнее 6", 350, "кофе", { day: "2026-11-06" }],
    ["такси 800 картой, точнее наличными", 800, "такси", { accountId: "cash" }],
    ["такси 800 картой, нет, наличными", 800, "такси", { accountId: "cash" }],
    ["такси 800 не с карты, а наличными", 800, "такси", { accountId: "cash" }],
    ["кофе 350, ой, 450 вчера", 450, "кофе", { day: "2026-11-11" }],
    ["кофе 350, всё-таки 400", 400, "кофе"],
    ["кофе 350, хотя 400", 400, "кофе"],
    ["кофе 350, точнее чай", 350, "чай"],
    ["чай 350, а не кофе", 350, "чай"],
    // These only look like it.
    ["кофе 350, хотя дорого", 350, "кофе, хотя дорого"],
    ["кофе 350, не вкусный", 350, "кофе, не вкусный"],
    ["кофе 350, ой, сахар забыл", 350, "кофе, ой, сахар забыл"],
    ["всё-таки купил куртку 5000", 5000, "всё-таки купил куртку"],
    ["вчера не доехал, такси 500", 500, "не доехал", { day: "2026-11-11" }],
    ["*кофе* 350", 350, "кофе"],
  ])("%s", (message, amount, note, { day = "2026-11-12", ...extra } = {}) => {
    const [item, ...others] = readMessage(message, CONTEXT);
    expect(others).toEqual([]);
    expect(item?.reading).toMatchObject({ type: "expense", note, amountMinor: amount * 100, ...extra });
    expect(item?.reading).toHaveProperty("occurredAt", expect.stringContaining(day));
  });

  it("corrects one entry of a list, and a transfer", () => {
    const amounts = (message: string) =>
      readMessage(message, CONTEXT).map(({ reading }) => ("amountMinor" in reading ? reading.amountMinor : null));
    expect(amounts("молоко 90, сыр 450, точнее 470")).toEqual([90_00, 470_00]);
    expect(amounts("молоко 90, точнее 95, сыр 450")).toEqual([95_00, 450_00]);
    expect(amounts("с карты на наличные 5000, точнее 6000")).toEqual([6000_00]);
    expect(readMessage("перевёл 5000 не на карту, а на наличные", CONTEXT)[0]?.reading).toMatchObject({
      type: "transfer",
      destinationId: "cash",
    });
  });

  it.each(["кофе 350 не картой", "хотя обычно 400", "кофе 350 или 450"])("%s says too little", (message) => {
    expect(readMessage(message, CONTEXT)).toMatchObject([{ reading: { type: "unclear" } }]);
  });

  it.each([
    "кофе 350, хотя нет, не записывай",
    "кофе 350, хотя нет, отмени",
    "кофе 350, ой, удали",
    "кофе 350, не записывай пока",
    "кофе 350, хотя нет",
    "кофе 350, нет",
    "кофе 350, такси 800, нет",
  ])("%s writes nothing", async (message) => {
    const world = open();
    expect(answer(await world.chat.say(message))).toBe(text.questionDropped);
    expect(entries(world)).toEqual([]);
  });

  it("says a limit or a balance again", () => {
    const read = (message: string) => readMessage(message, CONTEXT)[0]?.reading;
    expect(read("нет, лимит на кафе 6000")).toMatchObject({ type: "limit", amountMinor: 6000_00 });
    expect(read("лимит на кафе не 5000, а 6000")).toMatchObject({ type: "limit", amountMinor: 6000_00 });
    expect(read("ой, на карте 45200")).toMatchObject({ type: "balance", amountMinor: 45200_00 });
  });
});

describe("an entry that only looks like a correction", () => {
  it.each([
    ["нет молока 90", 90],
    ["нет молока, купил 90", 90],
    ["не наш чек 500", 500],
    ["ошибка в чеке 500", 500],
    ["был в кафе 900", 900],
    ["это такси 500", 500],
    ["отмена брони 500", 500],
    ["штраф за отмену такси 300", 300],
    ["лишний билет 900", 900],
    ["повтор анализа 1200", 1200],
    ["удалил зуб 6000", 6000],
    ["замени масло 3000", 3000],
    ["поправь причёску 500", 500],
    ["последний звонок цветы 2000", 2000],
    ["билет не в Москву, а в Питер 5000", 5000],
    ["кофе с молоком, не горячий 200", 200],
    ["хлеб 90, молока не было", 90],
    ["не ел, купил шоколад 90", 90],
    ["молоко 90, хлеба нет", 90],
    ["больше молока 90", 90],
    ["билет на 10 больше 500", 500],
    ["чай вместо кофе 350", 350],
    ["кофе за 450 вместо 500", 450],
    ["добавь 50", 50],
  ])("%s", (message, amount) => {
    expect(readMessage(message, CONTEXT).map(({ reading }) => reading)).toMatchObject([
      { type: "expense", amountMinor: amount * 100 },
    ]);
  });
});

describe("a difference", () => {
  it("is exact and has a sign", () => {
    expect(readCorrection("ещё 0,1", CONTEXT)).toEqual({ addMinor: 10 });
    expect(readCorrection("на 49,50 дешевле", CONTEXT)).toEqual({ addMinor: -49_50 });
    expect(readCorrection("ещё 2 евро", CONTEXT)).toEqual({ addMinor: 2_00, currency: "EUR" });
  });

  it("is not a new sum", () => {
    expect(readCorrection("увеличь до 500", CONTEXT)).toEqual({ amountMinor: 500_00 });
    for (const reply of ["+50", "минус 50", "на 10% больше", "раздели пополам"]) {
      expect(readCorrection(reply, CONTEXT)).toEqual({ unclear: "sum_needed" });
    }
    for (const reply of ["ещё такси 200", "ещё 50 вчера", "убери 10%"]) {
      expect(readCorrection(reply, CONTEXT)).toEqual({ unclear: "not_understood" });
    }
  });
});
