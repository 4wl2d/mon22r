import {
  createAccount,
  createIncomePlan,
  listIncomeExpectations,
  listTransactions,
  type Mon22rDb,
  matchInflowAndSave,
  materializePlanExpectation,
  updateIncomePlan,
} from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { correctEntry, recordEntry } from "../src/entries.js";
import { receiveExpectedIncome, refreshOpenExpectations } from "../src/plans.js";
import type { Actor } from "../src/view.js";
import { household, OWNER_ID } from "./helpers.js";

const NOVEMBER = { year: 2026, month: 11 };
const now = new Date("2026-11-12T10:00:00.000Z");

function world() {
  const { db, user } = household();
  const actor: Actor = { telegramId: OWNER_ID, role: "owner", user };
  const card = createAccount(db, user.id, { name: "Зарплатная", currency: "RSD" });
  return {
    db,
    user,
    actor,
    card,
    expected: (name: string, amount: number) =>
      materializePlanExpectation(
        db,
        user.id,
        createIncomePlan(db, user.id, {
          ...{ name, amountMinor: amount * 100, currency: "RSD", dayOfMonth: 10, recurrence: "monthly" as const },
          ...{ startYear: 2026, startMonth: 11, remind: true },
        }).id,
        NOVEMBER,
      ),
    income: (description: string, amount: number) =>
      recordEntry(
        db,
        actor,
        {
          ...{ accountId: card.id, kind: "income" as const, amountMinor: amount * 100, currency: "RSD" },
          ...{ occurredAt: now.toISOString(), description },
        },
        now,
      ).transaction,
  };
}

function incomes(db: Mon22rDb, userId: string): string[] {
  return listTransactions(db, userId)
    .map((row) => `${row.description} ${row.amountMinor / 100} ${row.currency}`)
    .sort();
}

function lines(db: Mon22rDb, userId: string): string[] {
  return listIncomeExpectations(db, userId, NOVEMBER).map(
    (line) => `${line.name} ${line.status} ${line.receivedMinor / 100}/${line.expectedMinor / 100} ${line.currency}`,
  );
}

describe("an expected income that has come", () => {
  it("does not take other money of a similar size for itself", () => {
    const { db, user, actor, expected, income } = world();
    const salary = expected("зарплата", 50_000);
    income("аванс", 50_000);
    income("продал велосипед", 47_000);
    expect(receiveExpectedIncome(db, actor, salary.id, now)).toMatchObject({ type: "received", created: true });
    expect(incomes(db, user.id)).toEqual(["аванс 50000 RSD", "зарплата 50000 RSD", "продал велосипед 47000 RSD"]);
  });

  it.each(["Зарплата", "зп за ноябрь", ""])("is closed by the entry already written as «%s»", (note) => {
    const { db, user, actor, expected, income } = world();
    const salary = expected("зарплата", 50_000);
    income("аванс", 50_000);
    const written = income(note, 48_000);
    expect(receiveExpectedIncome(db, actor, salary.id, now)).toMatchObject({
      created: false,
      transaction: { id: written.id },
    });
    expect(lines(db, user.id)).toEqual(["зарплата received 48000/50000 RSD"]);
  });

  it("stays closed when the smaller amount it was closed with is corrected", () => {
    const { db, user, actor, expected } = world();
    const salary = expected("зарплата", 100_000);
    const result = receiveExpectedIncome(db, actor, salary.id, now, { amountMinor: 9_500_000 });
    if (result.type !== "received") throw new Error("nothing was received");
    correctEntry(db, actor, result.transaction.id, { amountMinor: 9_550_000 }, now);
    expect(lines(db, user.id)).toEqual(["зарплата received 95500/100000 RSD"]);
  });

  it("is partly open again when the full amount turns out to be smaller", () => {
    const { db, user, actor, expected, income } = world();
    expected("зарплата", 100_000);
    const written = income("зарплата", 100_000);
    matchInflowAndSave(db, user.id, written.id);
    correctEntry(db, actor, written.id, { amountMinor: 4_000_000 }, now);
    expect(lines(db, user.id)).toEqual(["зарплата partial 40000/100000 RSD"]);
  });

  it("follows its plan to an account in another currency", () => {
    const { db, user, actor, expected } = world();
    const salary = expected("зарплата", 100_000);
    const pounds = createAccount(db, user.id, { name: "Фунты", currency: "GBP" });
    const patch = { amountMinor: 90_000, currency: "GBP", accountId: pounds.id };
    refreshOpenExpectations(db, user.id, updateIncomePlan(db, user.id, salary.planId ?? "", patch));
    expect(lines(db, user.id)).toEqual(["зарплата expected 0/900 GBP"]);
    receiveExpectedIncome(db, actor, salary.id, now);
    expect(incomes(db, user.id)).toEqual(["зарплата 900 GBP"]);
  });
});
