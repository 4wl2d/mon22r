import { beforeEach, expect, it, vi } from "vitest";

import { addAccount, addCategory } from "../src/accounts.js";
import { account } from "./fixtures.js";

const api = vi.hoisted(() => ({
  createAccount: vi.fn(),
  updateAccount: vi.fn(),
  deleteAccount: vi.fn(),
  createCategory: vi.fn(),
  renameCategory: vi.fn(),
}));
vi.mock("../src/api.js", () => api);

beforeEach(() => vi.resetAllMocks());

const wanted = { name: "Копилка", currency: "RSD", balanceMinor: 500 };
/** What an earlier attempt has written; an entry has come in since. */
const written = account("new", { name: "Копилка", openingMinor: 500, balanceMinor: 400, entries: 1 });

it("adds an account under the id of its form and leaves it alone when it is as wanted", async () => {
  api.createAccount.mockResolvedValue(written);
  expect(await addAccount("new", wanted)).toBe(written);
  expect(api.createAccount).toHaveBeenCalledWith({ ...wanted, id: "new" });
  expect(api.updateAccount).not.toHaveBeenCalled();
});

it("brings what an earlier attempt has written in line with the form", async () => {
  api.createAccount.mockResolvedValue(written);
  api.updateAccount.mockResolvedValue({ account: { ...written, name: "Отпуск" }, defaultAccountId: null });
  expect((await addAccount("new", { ...wanted, name: "Отпуск" })).name).toBe("Отпуск");
  expect(api.updateAccount).toHaveBeenCalledWith("new", { name: "Отпуск", balanceMinor: 500 });

  const euro = { ...written, currency: "EUR" };
  api.createAccount.mockResolvedValueOnce(written).mockResolvedValueOnce(euro);
  expect(await addAccount("new", { ...wanted, currency: "EUR" })).toBe(euro);
  expect(api.deleteAccount).toHaveBeenCalledWith("new");

  api.createCategory.mockResolvedValue({ id: "sport", userId: "user", name: "Спорт", createdAt: "" });
  await addCategory("sport", "Спорт");
  expect(api.renameCategory).not.toHaveBeenCalled();
  await addCategory("sport", "Бассейн");
  expect(api.renameCategory).toHaveBeenCalledWith("sport", "Бассейн");
});
