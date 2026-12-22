import { describe, expect, it } from "vitest";

import { mentions, sameWords, wordsOf } from "../src/views/match.js";

const finds = (subject: string, note: string) => mentions(note, wordsOf(subject));

describe("matching words of a question to notes", () => {
  it.each([
    ["кофе", "Кофе с собой"],
    ["такси", "такси до вокзала"],
    ["продукты", "продуктов на неделю"],
    ["продуктов", "Продукты"],
    ["продуктами", "продукты"],
    ["еду", "еда"],
    ["чая", "чай"],
    ["подарки", "подарок маме"],
    ["подарок для мамы", "подарок маме"],
    ["скидок", "скидки"],
    ["аптеку", "аптека"],
    ["елку", "ёлка"],
    ["овощей", "овощи, фрукты"],
    ["связь", "оплата связи"],
    ["netflix", "Netflix"],
  ])("«%s» finds «%s»", (subject, note) => {
    expect(finds(subject, note)).toBe(true);
  });

  it.each([
    ["кофе", "кофта"],
    ["чай", "чаевые"],
    ["сок", "песок"],
    ["еда", "беседа"],
    ["бар", "баня"],
    ["банка", "баня"],
    ["марки", "маркет"],
    ["стол", "столовая"],
    ["подарок маме", "подарок"],
    ["", "кофе"],
  ])("«%s» does not find «%s»", (subject, note) => {
    expect(finds(subject, note)).toBe(false);
  });

  it("takes the beginning of a word only where a search asks for it", () => {
    expect(mentions("кофейня", wordsOf("кофе"))).toBe(false);
    expect(mentions("кофейня", wordsOf("кофе"), { prefix: true })).toBe(true);
    expect(mentions("кофейня", wordsOf("ко"), { prefix: true })).toBe(false);
  });

  it("tells a full name from a part of it", () => {
    expect(sameWords("Кафе и рестораны", "рестораны кафе")).toBe(true);
    expect(sameWords("Кафе и рестораны", "кафе")).toBe(false);
  });
});
