import type { Transaction } from "@mon22r/domain";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EntryPatch, NewEntry, NewTransfer } from "../src/api.js";
import {
  checkDraft,
  type Draft,
  draftOf,
  entryPatch,
  saveEntry,
  saveTransfer,
  type WantedEntry,
} from "../src/draft.js";
import { account, entry, transfer, ZONE } from "./fixtures.js";

/** The server as the sheet sees it: a repeated id returns what the first attempt wrote. */
const server = vi.hoisted(() => ({ rows: new Map<string, unknown>(), calls: [] as string[], loseAnswer: false }));

vi.mock("../src/api.js", () => {
  function answer<T>(value: T): T {
    if (!server.loseAnswer) return value;
    server.loseAnswer = false;
    throw new Error("Нет соединения.");
  }
  return {
    createTransaction: async (input: NewEntry) => {
      server.calls.push(`create ${input.id}`);
      if (!server.rows.has(input.id)) {
        const { day, ...rest } = input;
        server.rows.set(input.id, entry(input.id, { ...rest, occurredAt: `${day}T12:00:00.000Z` }));
      }
      return answer(server.rows.get(input.id));
    },
    createTransfer: async (input: NewTransfer) => {
      server.calls.push(`transfer ${input.fromAccountId} ${input.toAccountId}`);
      if (!server.rows.has(input.id)) {
        const shared = { occurredAt: `${input.day}T12:00:00.000Z`, description: input.description ?? "" };
        server.rows.set(
          input.id,
          transfer(
            input.id,
            { ...shared, accountId: input.fromAccountId, amountMinor: input.amountMinor },
            { ...shared, accountId: input.toAccountId, amountMinor: input.arrivalMinor ?? input.amountMinor },
          ),
        );
      }
      return answer(server.rows.get(input.id));
    },
    updateTransaction: async (id: string, patch: EntryPatch) => {
      server.calls.push(`update ${id} ${Object.keys(patch).join(",")}`);
      return answer(entry(id, { ...(server.rows.get(id) as Transaction), ...(patch as Partial<Transaction>) }));
    },
    deleteTransaction: async (id: string) => {
      server.calls.push(`delete ${id}`);
      server.rows.delete(id.replace(/-(out|in)$/, ""));
      return answer([id]);
    },
  };
});

const card = account("card");
const cash = account("cash");
const euro = account("euro", { currency: "EUR" });
const accounts = [card, cash, euro];
const DAY = "2026-11-12";

function draft(patch: Partial<Draft> = {}): Draft {
  return {
    mode: "expense",
    refund: false,
    amount: "350",
    arrival: "",
    note: "кофе",
    categoryId: null,
    accountId: "card",
    toAccountId: null,
    day: DAY,
    ...patch,
  };
}

function wanted(patch: Partial<WantedEntry> = {}): WantedEntry {
  return {
    kind: "expense",
    amountMinor: 35_000,
    accountId: "card",
    categoryId: null,
    description: "кофе",
    day: DAY,
    ...patch,
  };
}

beforeEach(() => {
  server.rows.clear();
  server.calls.length = 0;
  server.loseAnswer = false;
});

describe("reading the form", () => {
  it("turns the text into an entry in the currency of its account", () => {
    expect(checkDraft(draft({ amount: "1 200,5", note: "  кофе  с собой " }), accounts)).toEqual({
      type: "entry",
      wanted: wanted({ amountMinor: 120_050, description: "кофе с собой" }),
    });
    const refund = checkDraft(draft({ mode: "income", refund: true }), accounts);
    expect(refund).toMatchObject({ wanted: { kind: "refund" } });
    // The switch belongs to an income: it means nothing after going back to an expense.
    expect(checkDraft(draft({ refund: true }), accounts)).toMatchObject({ wanted: { kind: "expense" } });
  });

  it("names each problem for its own field", () => {
    expect(checkDraft(draft({ amount: "" }), accounts)).toEqual({
      type: "problems",
      problems: { amount: "Укажите сумму." },
    });
    expect(checkDraft(draft({ mode: "transfer", amount: "0" }), accounts)).toEqual({
      type: "problems",
      problems: { amount: "Сумма должна быть больше нуля.", toAccount: "Выберите, куда перевести." },
    });
    expect(checkDraft(draft({ mode: "transfer", toAccountId: "euro" }), accounts)).toEqual({
      type: "problems",
      problems: { arrival: "Укажите сумму." },
    });
  });

  it("asks what arrived only between currencies, and names a transfer after its accounts", () => {
    expect(checkDraft(draft({ mode: "transfer", toAccountId: "cash", arrival: "9", note: "" }), accounts)).toEqual({
      type: "transfer",
      wanted: {
        fromAccountId: "card",
        toAccountId: "cash",
        amountMinor: 35_000,
        arrivalMinor: 35_000,
        day: DAY,
        description: "card → cash",
      },
    });
    const exchange = checkDraft(draft({ mode: "transfer", toAccountId: "euro", arrival: "2,99" }), accounts);
    expect(exchange).toMatchObject({ wanted: { amountMinor: 35_000, arrivalMinor: 299 } });
  });

  it("opens a saved entry the way it would have been typed", () => {
    const saved = entry("one", { amountMinor: 120_050, description: "кофе", occurredAt: "2026-11-11T23:30:00.000Z" });
    expect(draftOf(saved, null, ZONE)).toEqual(draft({ amount: "1\u00A0200,50", day: DAY }));
    const [outflow, inflow] = transfer("move", {}, { currency: "EUR", accountId: "euro", amountMinor: 299 });
    expect(draftOf(outflow, inflow, ZONE)).toMatchObject({
      mode: "transfer",
      note: "",
      arrival: "2,99",
      toAccountId: "euro",
    });
  });
});

describe("saving", () => {
  it("sends only what changed, and the amount together with another account", () => {
    const saved = entry("one", { description: "кофе" });
    expect(entryPatch(saved, wanted(), ZONE)).toBeNull();
    expect(entryPatch(saved, wanted({ day: "2026-11-10", categoryId: "cafe" }), ZONE)).toEqual({
      day: "2026-11-10",
      categoryId: "cafe",
    });
    expect(entryPatch(saved, wanted({ accountId: "euro" }), ZONE)).toEqual({ accountId: "euro", amountMinor: 35_000 });
  });

  it("writes an entry once when the answer is lost and the form is sent again", async () => {
    server.loseAnswer = true;
    await expect(saveEntry("one", wanted(), null, ZONE)).rejects.toThrow("Нет соединения.");
    await saveEntry("one", wanted(), null, ZONE);
    expect(server.calls).toEqual(["create one", "create one"]);
    expect(server.rows.size).toBe(1);
  });

  it("corrects what the first attempt wrote when the form has changed since", async () => {
    server.loseAnswer = true;
    await expect(saveEntry("one", wanted(), null, ZONE)).rejects.toThrow();
    const result = await saveEntry("one", wanted({ amountMinor: 36_000 }), null, ZONE);
    expect(result.amountMinor).toBe(36_000);
    expect(server.calls.at(-1)).toBe("update one amountMinor");
  });

  const move = {
    fromAccountId: "card",
    toAccountId: "cash",
    amountMinor: 35_000,
    arrivalMinor: 35_000,
    day: DAY,
    description: "card → cash",
  };

  it("changes a transfer in place while its accounts stay", async () => {
    const saved = transfer("move", {}, {});
    await saveTransfer("new", move, saved, ZONE);
    expect(server.calls).toEqual([]);
    await saveTransfer("new", { ...move, amountMinor: 40_000, arrivalMinor: 40_000 }, saved, ZONE);
    expect(server.calls).toEqual(["update move-out amountMinor"]);
  });

  it("corrects the arrived amount on its own side when the currencies differ", async () => {
    const saved = transfer("move", {}, { currency: "EUR", accountId: "euro", amountMinor: 299 });
    await saveTransfer("new", { ...move, toAccountId: "euro", arrivalMinor: 300 }, saved, ZONE);
    expect(server.calls).toEqual(["update move-in amountMinor"]);
  });

  it("writes the new transfer before it removes the old one when an account changes", async () => {
    const saved = transfer("move", {}, {});
    await saveTransfer("new", { ...move, toAccountId: "euro", arrivalMinor: 299 }, saved, ZONE);
    expect(server.calls).toEqual(["transfer card euro", "delete move-out"]);
  });

  it("replaces a lost transfer when the accounts were changed before trying again", async () => {
    server.loseAnswer = true;
    await expect(saveTransfer("new", move, null, ZONE)).rejects.toThrow();
    await saveTransfer("new", { ...move, fromAccountId: "cash", toAccountId: "card" }, null, ZONE);
    expect(server.calls).toEqual(["transfer card cash", "transfer cash card", "delete new-out", "transfer cash card"]);
    expect(server.rows.size).toBe(1);
  });
});
