import { createAccount, createCategory, listCategories, listTransactions } from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { guessCategory } from "../src/guess.js";
import { STARTER_CATEGORIES } from "../src/onboarding.js";
import { open, textOf } from "./chat.js";
import { read } from "./language-context.js";

const named = (...names: readonly string[]) => names.map((name) => ({ id: name, name }));
const detailed = named(
  "Продукты",
  "Кафе",
  "Рестораны",
  "Такси",
  "Транспорт",
  "Жильё",
  "Связь",
  "Здоровье",
  "Одежда",
  "Подписки",
  "Питомцы",
  "Подарки",
  "Красота",
  "Образование",
  "Спорт",
  "Путешествия",
  "Дети",
);
const broad = named("Еда", "Транспорт", "Дом", "Здоровье", "Развлечения");

describe("guessCategory", () => {
  it.each([
    ["молоко", "Продукты"],
    ["хлеб и молоко", "Продукты"],
    ["кофе в зёрнах", "Продукты"],
    ["Maxi", "Продукты"],
    ["лидл", "Продукты"],
    ["кофе", "Кафе"],
    ["кофе с собой", "Кафе"],
    ["Wolt", "Кафе"],
    ["ресторан", "Рестораны"],
    ["яндекс такси", "Такси"],
    ["такси до аэропорта", "Такси"],
    ["такси до аптеки", "Такси"],
    ["метро", "Транспорт"],
    ["бензин", "Транспорт"],
    ["аренда", "Жильё"],
    ["интернет", "Связь"],
    ["аптека", "Здоровье"],
    ["кроссовки", "Одежда"],
    ["netflix", "Подписки"],
    ["корм коту", "Питомцы"],
    ["подарок маме", "Подарки"],
    ["маникюр", "Красота"],
    ["курсы английского", "Образование"],
    ["спортзал", "Спорт"],
    ["авиабилеты", "Путешествия"],
    ["детский сад", "Дети"],
  ])("files a common purchase: %s", (note, category) => {
    expect(guessCategory(note, { categories: detailed, notes: [] })).toBe(category);
  });

  it.each([
    ["пицца", "Еда"],
    ["обед в кафе", "Еда"],
    ["такси", "Транспорт"],
    ["аренда", "Дом"],
    ["кино", "Развлечения"],
    ["аптека", "Здоровье"],
  ])("falls back to a wider category: %s", (note, category) => {
    expect(guessCategory(note, { categories: broad, notes: [] })).toBe(category);
  });

  it.each([["xyz"], [""], ["мама"], ["билет"], ["зарплата"], ["хлеб и такси"]])(
    "leaves the category empty when unsure: «%s»",
    (note) => {
      expect(guessCategory(note, { categories: detailed, notes: [] })).toBeNull();
    },
  );

  it("does not choose between two categories that fit equally well", () => {
    const categories = named("Дом аренда", "Аренда гаража");
    expect(guessCategory("аренда", { categories, notes: [] })).toBeNull();
    expect(guessCategory("кофе", { categories: named("Прочее"), notes: [] })).toBeNull();
    expect(guessCategory("кофе", { categories: [], notes: [] })).toBeNull();
  });

  it("reads the category in the note before the dictionary", () => {
    const categories = named("Кафе", "Работа", "Еда вне дома");
    expect(guessCategory("кофе для работы", { categories, notes: [] })).toBe("Работа");
    expect(guessCategory("еда вне дома", { categories, notes: [] })).toBe("Еда вне дома");
  });

  it("prefers how a similar note was filed before", () => {
    const categories = named("Кафе", "Еда", "Прочее");
    const notes = [
      { noteKey: "плитка в ванную", categoryId: "Прочее" },
      { noteKey: "кофе", categoryId: "Еда" },
      { noteKey: "латте", categoryId: "deleted" },
    ];
    const guess = (note: string) => guessCategory(note, { categories, notes });
    expect(guess("кофе с молоком")).toBe("Еда");
    expect(guess("плитка")).toBe("Прочее");
    // The category of the earlier note is gone, so the dictionary decides.
    expect(guess("латте")).toBe("Кафе");
    // Whole words only: a coffee maker is not coffee.
    expect(guess("кофеварка")).not.toBe("Еда");
  });

  it("takes the latest of several similar notes", () => {
    const categories = named("Кафе", "Еда");
    const notes = [
      { noteKey: "пицца дома", categoryId: "Еда" },
      { noteKey: "пицца маргарита", categoryId: "Кафе" },
    ];
    expect(guessCategory("пицца", { categories, notes })).toBe("Еда");
    expect(guessCategory("пицца маргарита", { categories, notes })).toBe("Кафе");
  });
});

/** `null` is an empty category: the person settles it with one tap. */
type Case = readonly [note: string, category: string | null];
const starter = named(...STARTER_CATEGORIES);

describe("a guess by words that only look alike", () => {
  const cases: readonly Case[] = [
    // People. The dictionary has `макси`, `свет` and `лук`.
    ["Макс", null],
    ["перевод Максу", null],
    ["долг Максу", null],
    ["Максу за билеты", null],
    ["Максим", null],
    ["Света", null],
    ["за Свету", null],
    ["перевод свете", null],
    ["Свете за концерт", "Развлечения"],
    ["цветы Свете", "Подарки"],
    ["Лука", null],
    ["Луке", null],
    ["перевод Луке", null],
    ["перевод Заре", null],
    // The things themselves.
    ["макси", "Продукты"],
    ["свет", "Дом"],
    ["оплата света", "Дом"],
    ["счёт за свет", "Дом"],
    ["лук и картошка", "Продукты"],
    ["2 кг лука", "Продукты"],
    // People who are paid for what they do.
    ["врачу", "Здоровье"],
    ["перевод психологу", "Здоровье"],
    // Adjectives.
    ["зеленая карта", null],
    ["зелёный чай", null],
    ["зелень", "Продукты"],
    ["сырая вода", null],
    ["сыра и хлеба", "Продукты"],
    ["мороженого", "Продукты"],
    // Words that never change.
    ["билет на матч", "Развлечения"],
    ["билеты на матчи", "Развлечения"],
    ["футбольный матч", "Развлечения"],
    ["матча", "Кафе"],
    ["3 метра ткани", null],
    ["метро", "Транспорт"],
    ["каска", null],
    ["такса", null],
    ["СТО", null],
    ["стим", "Развлечения"],
    // Shops.
    ["магниты", null],
    ["атласные ленты", null],
    ["магнит", "Продукты"],
    ["в Магните", "Продукты"],
    ["доставка из Ленты", "Продукты"],
  ];
  it.each(cases)("%s → %s", (note, category) => {
    expect(guessCategory(note, { categories: starter, notes: [] })).toBe(category);
  });
});

describe("a guess by a general word", () => {
  const changed: readonly Case[] = [
    ["аренда самоката", null],
    ["аренда велосипеда", null],
    ["аренда корта", null],
    ["аренда лыж", null],
    ["аренда сервера", null],
    ["ремонт часов", null],
    ["ремонт двигателя", null],
    ["ремонт велосипеда", null],
    ["ремонт стиральной машины", null],
    ["моторное масло", "Транспорт"],
    ["масло в двигатель", "Транспорт"],
    ["поменял масло", "Транспорт"],
    ["масло 5w30", null],
    ["эфирное масло", null],
    ["масло для волос", null],
    ["масло чёрного тмина", null],
    ["мойка окон", null],
    ["заправка картриджа", null],
    ["колесо обозрения", "Развлечения"],
    ["колесо на велосипед", null],
    ["светодиодная лента", null],
    ["магнит на холодильник", null],
    ["резиновые перчатки", null],
    ["ремень ГРМ", null],
    ["соль для ванны", null],
    // What a thing is for is not the thing.
    ["горшок для цветов", null],
    ["шкаф для одежды", null],
    ["нож для хлеба", null],
    ["булочка с сыром", null],
    ["блины с мясом и сыром", null],
  ];
  const kept: readonly Case[] = [
    ["аренда", "Дом"],
    ["аренда квартиры", "Дом"],
    ["аренда однокомнатной квартиры", "Дом"],
    ["аренда 1к квартиры", "Дом"],
    ["аренда за октябрь", "Дом"],
    ["аренда октябрь", "Дом"],
    ["аренда 2 месяца", "Дом"],
    ["аренда Пете", "Дом"],
    ["оплата аренды", "Дом"],
    ["ремонт на кухне", "Дом"],
    ["ремонт входной двери", "Дом"],
    ["масло", "Продукты"],
    ["сливочное масло", "Продукты"],
    ["масло 2 пачки", "Продукты"],
    ["хлеб масло молоко", "Продукты"],
    ["мойка", "Транспорт"],
    ["мойка машины", "Транспорт"],
    ["заправка на 40 литров", "Транспорт"],
    ["магнит на неделю", "Продукты"],
    ["магнит на Ленина", "Продукты"],
    ["лента доставка", "Продукты"],
    ["зимние перчатки", "Одежда"],
    ["цветы для мамы", "Подарки"],
    ["шаурма с сыром", "Кафе"],
    ["кофе с молоком и сахаром", "Кафе"],
    ["доставка с рынка", "Продукты"],
    ["обедали с коллегами в ресторане", "Кафе"],
    ["колёса r17 4 шт", "Транспорт"],
    ["аренда оплачена", "Дом"],
    ["коврики для машины", "Транспорт"],
  ];
  it.each([...changed, ...kept])("%s → %s", (note, category) => {
    expect(guessCategory(note, { categories: starter, notes: [] })).toBe(category);
  });

  it("does not look for a category inside a phrase that means something else", () => {
    const categories = named("Машина", "Образование", "Дом", "Здоровье");
    const guess = (note: string) => guessCategory(note, { categories, notes: [] });
    expect(guess("стиральная машина")).toBeNull();
    expect(guess("мойка машины")).toBe("Машина");
    expect(guess("курс массажа")).toBe("Здоровье");
    expect(guess("курсы массажа")).toBe("Образование");
    expect(guess("курс английского")).toBe("Образование");
    expect(guess("детский дом")).toBeNull();
    // The person's own name for it stays.
    expect(guessCategory("ремонт часов", { categories: named("Ремонт", "Дом"), notes: [] })).toBe("Ремонт");
  });
});

describe("a guess beside a place", () => {
  const cases: readonly Case[] = [
    ["магазин у дома", null],
    ["магазин рядом с домом", null],
    ["ларек возле нашего дома", null],
    ["шава у дома", null],
    ["шава у метро", null],
    ["магазин у школы", null],
    ["доставка до дома", null],
    ["доставка на дом", null],
    ["подвезли до дома", null],
    ["подвезли до аптеки", null],
    ["вечеринка дома", null],
    ["ужин дома", null],
    ["парк у дома", null],
    ["дом отдыха", null],
    ["дом культуры", null],
    ["шаурма возле метро", "Кафе"],
    ["у метро шаурма", "Кафе"],
    ["кофе после театра", "Кафе"],
    ["стоянка возле дома", "Транспорт"],
    ["интернет дома", "Связь"],
    // About the home itself.
    ["дом", "Дом"],
    ["для дома", "Дом"],
    ["расходы по дому", "Дом"],
    ["налог на дом", "Дом"],
    ["ковёр в дом", "Дом"],
    ["ремонт дома", "Дом"],
    // The one who was visited was paid.
    ["к врачу", "Здоровье"],
    ["приём у стоматолога", "Здоровье"],
  ];
  it.each(cases)("%s → %s", (note, category) => {
    expect(guessCategory(note, { categories: starter, notes: [] })).toBe(category);
  });

  it("knows that a meal at home is food and no café", () => {
    expect(guessCategory("ужин дома", { categories: broad, notes: [] })).toBe("Еда");
    expect(guessCategory("дом отдыха", { categories: detailed, notes: [] })).toBe("Путешествия");
  });
});

describe("a guess from an earlier note that is not the same", () => {
  it.each([
    // The words say something else than the earlier note did.
    ["такси и кофе", "кофе", "Кафе", null],
    ["хлеб и такси", "хлеб", "Продукты", null],
    ["кофе и лекарства", "кофе", "Кафе", null],
    ["ремонт машины", "ремонт", "Дом", "Транспорт"],
    ["ремонт", "ремонт машины", "Транспорт", "Дом"],
    ["аренда машины", "аренда", "Дом", null],
    ["билеты на поезд", "билеты", "Развлечения", "Транспорт"],
    ["магазин одежды", "магазин", "Продукты", "Одежда"],
    ["доставка мебели", "доставка", "Кафе", "Дом"],
    ["такси с друзьями", "друзья", "Подарки", "Транспорт"],
    ["шава у дома", "дом", "Дом", null],
    ["мама", "подарок маме", "Подарки", null],
    // A general word or a person says too little about a longer note.
    ["билеты в Москву", "билеты", "Развлечения", null],
    ["магазин инструментов", "магазин", "Продукты", null],
    ["Максу за билеты", "Максу", "Кафе", null],
    // The same thing goes where this person put it, whatever the dictionary says.
    ["такси с друзьями", "такси", "Подарки", "Подарки"],
    ["кофе с собой", "кофе", "Продукты", "Продукты"],
    ["кофе у дома", "кофе", "Продукты", "Продукты"],
    ["магазин у дома", "магазин", "Продукты", "Продукты"],
    ["перевод Максу", "Максу", "Подарки", "Подарки"],
    ["шпаклёвка белая", "шпаклёвка", "Дом", "Дом"],
    ["кофе и такси", "кофе и такси", "Развлечения", "Развлечения"],
  ])("%s after %s in %s → %s", (note, earlier, filed, category) => {
    const notes = [{ noteKey: earlier.toLowerCase(), categoryId: filed }];
    expect(guessCategory(note, { categories: starter, notes })).toBe(category);
  });

  it("does not take a note without words for the same as nothing", () => {
    const notes = [{ noteKey: "№ 5", categoryId: "Дом" }];
    expect(guessCategory("кофе и", { categories: starter, notes })).toBe("Кафе");
    expect(guessCategory("5", { categories: starter, notes })).toBeNull();
  });

  it("reads each thing of a list by its own history", () => {
    const notes = [
      { noteKey: "кофе", categoryId: "Продукты" },
      { noteKey: "шпаклёвка", categoryId: "Дом" },
    ];
    const guess = (note: string) => guessCategory(note, { categories: starter, notes });
    expect(guess("кофе и хлеб")).toBe("Продукты");
    expect(guess("кофе и шпаклёвка")).toBeNull();
  });
});

describe("the reader and words that look alike", () => {
  it.each([
    ["Лука вернул 500", { type: "income" }],
    ["вернул Луке 500", { type: "expense", note: "долг Луке" }],
    ["купил 2 кг лука 200", { type: "expense", note: "2 кг лука" }],
    ["за сосиской 200", { type: "expense", note: "сосиски" }],
  ])("%s", (text, expected) => {
    expect(read(text)).toMatchObject(expected);
  });
});

describe("the category of an entry in the chat", () => {
  it.each([
    [["перевел Максу 5000"], "перевод Максу", null],
    [["Луке 1000"], "Лука", null],
    [["зеленая карта 5000"], "зеленая карта", null],
    [["билет на матч 3000"], "билет на матч", "Развлечения"],
    [["аренда самоката 400"], "аренда самоката", null],
    [["магазин у дома 1500"], "магазин у дома", null],
    [["поужинал дома 1200"], "ужин дома", null],
    [["кофе 350", "такси и кофе 1000"], "такси и кофе", null],
    [["ремонт 5000", "ремонт машины 9000"], "ремонт машины", "Транспорт"],
  ])("%j", async (messages, note, category) => {
    const { db, user, chat } = open();
    createAccount(db, user.id, { name: "Карта", currency: "RSD" });
    for (const name of STARTER_CATEGORIES) createCategory(db, user.id, { name });
    let answer = "";
    for (const message of messages) answer = textOf((await chat.say(message)).at(-1));
    expect(answer).toContain(category ?? "без категории");
    const names = new Map(listCategories(db, user.id).map((item) => [item.id, item.name]));
    const entry = listTransactions(db, user.id).find((row) => row.description === note);
    expect(entry).toBeDefined();
    expect(names.get(entry?.categoryId ?? "") ?? null).toBe(category);
  });
});
