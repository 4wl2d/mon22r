import { describe, expect, it } from "vitest";

import {
  ANY_ENTRY,
  accountLabel,
  filterCounts,
  firstAccount,
  groupAccounts,
  groupByDay,
  matchSuggestions,
  NO_CATEGORY,
  openAccounts,
  personName,
  rankCategories,
  sameNote,
  selectEntries,
  spentByCurrency,
  usualAccount,
} from "../src/entries.js";
import { account, entry, MEMBER, OWNER, PEOPLE, suggestion, transfer, ZONE } from "./fixtures.js";

const ids = (rows: readonly { readonly id: string }[]) => rows.map((row) => row.id);

describe("entries by day", () => {
  it("puts an entry under its local day, newest first", () => {
    const groups = groupByDay(
      [
        entry("noon"),
        entry("late", { occurredAt: "2026-11-12T23:30:00.000Z" }),
        entry("morning", { occurredAt: "2026-11-12T06:00:00.000Z" }),
      ],
      ZONE,
    );
    expect(groups.map((group) => [group.day, ids(group.lines.map((line) => line.entry))])).toEqual([
      ["2026-11-13", ["late"]],
      ["2026-11-12", ["noon", "morning"]],
    ]);
  });

  it("totals a day per currency, with refunds taken off and without income or transfers", () => {
    const [group] = groupByDay(
      [
        entry("coffee"),
        entry("shoes back", { kind: "refund", direction: "inflow", amountMinor: 10_000 }),
        entry("books", { currency: "EUR", amountMinor: 1500 }),
        entry("salary", { kind: "income", direction: "inflow", amountMinor: 900_000 }),
        ...transfer("move", { amountMinor: 50_000 }, { amountMinor: 50_000 }),
      ],
      ZONE,
    );
    expect(group?.spent).toEqual([
      { currency: "RSD", minor: 25_000 },
      { currency: "EUR", minor: 1500 },
    ]);
    expect(spentByCurrency([entry("a"), entry("b", { kind: "refund" })])).toEqual([]);
  });

  it("shows both sides of a transfer as one line, and a lone side as itself", () => {
    const [outflow, inflow] = transfer("move", {}, {});
    const [group] = groupByDay([inflow, outflow], ZONE);
    expect(group?.lines).toEqual([{ entry: outflow, arrival: inflow }]);
    const [lone] = groupByDay([inflow], ZONE);
    expect(lone?.lines).toEqual([{ entry: inflow, arrival: null }]);
  });
});

describe("filters", () => {
  const list = [
    entry("coffee", { categoryId: "cafe" }),
    entry("LIDL"),
    entry("salary", { kind: "income", direction: "inflow" }),
    entry("tram", { categoryId: "ride", accountId: "cash", createdBy: MEMBER }),
    entry("old", { createdBy: null, occurredAt: "2026-11-01T10:00:00.000Z" }),
  ];
  const select = (patch: Partial<typeof ANY_ENTRY>, search = "") =>
    ids(selectEntries(list, { ...ANY_ENTRY, ...patch }, search, PEOPLE, ZONE));

  it("combines category, account, person, day and text", () => {
    expect(select({ categoryId: "cafe" })).toEqual(["coffee"]);
    expect(select({ accountId: "cash" })).toEqual(["tram"]);
    expect(select({ personId: MEMBER })).toEqual(["tram"]);
    expect(select({ day: "2026-11-01" })).toEqual(["old"]);
    expect(select({}, " lid ")).toEqual(["LIDL"]);
    // Words in any order, like the search through all months.
    const notes = [entry("a", { description: "MAXI 123  Beograd" }), entry("b", { description: "Maxi" })];
    const find = (text: string) => ids(selectEntries(notes, ANY_ENTRY, text, PEOPLE, ZONE));
    expect(find("beograd maxi")).toEqual(["a"]);
    expect(find("123 beograd")).toEqual(["a"]);
    expect(find("maxi tram")).toEqual([]);
    expect(select({ accountId: "cash", categoryId: "cafe" })).toEqual([]);
  });

  it("asks for a category only where one is missing, not for income", () => {
    expect(select({ categoryId: NO_CATEGORY })).toEqual(["LIDL", "old"]);
  });

  it("counts entries from before the budget was shared as the owner's", () => {
    expect(select({ personId: OWNER })).toEqual(["coffee", "LIDL", "salary", "old"]);
    const counts = filterCounts(list, PEOPLE);
    expect(Object.fromEntries(counts.authors)).toEqual({ [OWNER]: 4, [MEMBER]: 1 });
    expect(Object.fromEntries(counts.categories)).toEqual({ cafe: 1, [NO_CATEGORY]: 2, ride: 1 });
  });

  it("calls a person by name, by their place, or simply «вы»", () => {
    expect(personName(PEOPLE, OWNER, MEMBER)).toBe("Аня");
    expect(personName(PEOPLE, MEMBER, OWNER)).toBe("участник");
    expect(personName(PEOPLE, MEMBER, MEMBER)).toBe("вы");
  });
});

describe("accounts", () => {
  const card = account("card", { entries: 5, balanceMinor: 100_000 });
  const cash = account("cash", { entries: 9, balanceMinor: -20_000 });
  const euro = account("euro", { currency: "EUR", entries: 1 });
  const old = account("old", { archived: true, balanceMinor: 500 });
  const all = [euro, card, old, cash];

  it("offers this person's default first, then the busiest, and never an archived one", () => {
    expect(ids(openAccounts(all, "euro"))).toEqual(["euro", "cash", "card"]);
    expect(firstAccount(all, "card", "EUR")?.id).toBe("card");
    expect(firstAccount(all, "old", "EUR")?.id).toBe("euro");
    expect(firstAccount(all, null, "USD")?.id).toBe("cash");
    expect(firstAccount([old], null, "RSD")).toBeNull();
    expect(usualAccount(all, "card", "RSD")?.id).toBe("card");
    expect(usualAccount(all, "card", "USD")).toBeNull();
  });

  it("adds a currency up only when every account in it has a balance", () => {
    const { groups, archived } = groupAccounts(all, "card");
    expect(groups.map(({ currency, totalMinor }) => [currency, totalMinor])).toEqual([
      ["RSD", 80_000],
      ["EUR", null],
    ]);
    expect(ids(archived)).toEqual(["old"]);
  });

  it("names the currency of an account only when there is a choice and the name does not say it", () => {
    expect(accountLabel(card, [card, cash])).toBe("card");
    expect(accountLabel(card, all)).toBe("card · RSD");
    expect(accountLabel(account("Счёт EUR", { currency: "EUR" }), all)).toBe("Счёт EUR");
  });
});

describe("likely answers", () => {
  const known = [
    suggestion("кофе", { categoryId: "cafe", uses: 6 }),
    suggestion("такси", { categoryId: "ride", uses: 9 }),
    suggestion("зарплата", { kind: "income", categoryId: "work", uses: 3 }),
  ];
  const categories = ["cafe", "home", "ride", "work"].map((id) => ({
    id,
    userId: "user",
    name: id,
    createdAt: "2026-01-01T09:00:00.000Z",
  }));

  it("orders categories by how often each goes with this kind of entry", () => {
    const expense = rankCategories(categories, known, "expense");
    expect(ids(expense.ordered)).toEqual(["ride", "cafe", "home", "work"]);
    expect(expense.likely).toBe(2);
    const income = rankCategories(categories, known, "income");
    expect(income.ordered[0]?.id).toBe("work");
    expect(income.likely).toBe(1);
  });

  it("narrows frequent entries to the text, and offers them all again once one is taken", () => {
    const shown = (note: string) => matchSuggestions(known, "expense", note).map((item) => item.description);
    expect(shown("")).toEqual(["кофе", "такси"]);
    expect(shown("ТАК")).toEqual(["такси"]);
    expect(shown("аренда")).toEqual([]);
    expect(shown("кофе")).toEqual(["кофе", "такси"]);
  });

  it("recognizes the same note whatever its case and spaces", () => {
    expect(sameNote(known, "expense", " Кофе ")?.categoryId).toBe("cafe");
    expect(sameNote(known, "income", "кофе")).toBeUndefined();
    expect(sameNote(known, "expense", "")).toBeUndefined();
  });
});
