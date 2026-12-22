import { beforeEach, describe, expect, it, vi } from "vitest";

import { onceDay, savePlan, saveRegular } from "../src/plans.js";

const api = vi.hoisted(() => ({
  createRegular: vi.fn(),
  updateRegular: vi.fn(),
  createPlan: vi.fn(),
  updatePlan: vi.fn(),
}));
vi.mock("../src/api.js", () => api);

beforeEach(() => vi.resetAllMocks());

describe("plans", () => {
  const rent = {
    name: "аренда",
    amountMinor: 6_500_000,
    currency: "RSD",
    dayOfMonth: 1,
    accountId: "card",
    categoryId: "home",
  };
  const saved = { ...rent, id: "rent", userId: "user", startMonth: "2026-01", active: true, createdAt: "" };

  it("sends only the changed terms of a payment, and nothing when none changed", async () => {
    await saveRegular("new", rent, saved as never);
    expect(api.updateRegular).not.toHaveBeenCalled();
    await saveRegular("new", { ...rent, amountMinor: 7_000_000 }, saved as never);
    expect(api.updateRegular).toHaveBeenCalledWith("rent", { amountMinor: 7_000_000 });
    expect(api.createRegular).not.toHaveBeenCalled();
  });

  it("creates an income plan once and does not ask to change how often it repeats", async () => {
    const { categoryId: _, ...terms } = rent;
    const wanted = { ...terms, recurrence: "monthly", remind: true } as const;
    api.createPlan.mockResolvedValue({ ...wanted, id: "new", recurrence: "once" });
    await savePlan("new", wanted, null);
    expect(api.createPlan).toHaveBeenCalledWith({ ...wanted, id: "new" });
    expect(api.updatePlan).not.toHaveBeenCalled();
  });

  it("keeps the whole date of a one-time income, and moves it when the date is another one", async () => {
    const { categoryId: _, ...terms } = rent;
    const wanted = { ...terms, dayOfMonth: 20, recurrence: "once", remind: true, startMonth: "2026-12" } as const;
    const plan = { ...wanted, id: "bonus", userId: "user", startYear: 2026, startMonth: 12, active: true };
    api.createPlan.mockResolvedValue(plan);
    await savePlan("bonus", wanted, null);
    expect(api.createPlan).toHaveBeenCalledWith({ ...wanted, id: "bonus" });
    expect(api.updatePlan).not.toHaveBeenCalled();
    await savePlan("bonus", { ...wanted, startMonth: "2027-01" }, plan);
    expect(api.updatePlan).toHaveBeenCalledWith("bonus", { startMonth: "2027-01" });
    expect(onceDay({ ...plan, startYear: 2027, startMonth: 2, dayOfMonth: 31 })).toBe("2027-02-28");
  });
});
