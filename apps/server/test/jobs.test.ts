import { writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  acceptInvite,
  claimUpdate,
  correctTransaction,
  createAccount,
  createCategory,
  createIncomePlan,
  createInvite,
  createRegularPayment,
  createUser,
  deleteTransaction,
  insertImportPreview,
  linkMessage,
  listFxRates,
  migrate,
  openDatabase,
  readMessageLinks,
  recordTransaction,
  setAccountBalance,
  setCategoryLimit,
  updatePerson,
} from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { listBackupNames } from "../src/backup.js";
import { text } from "../src/copy.js";
import { readRates, toFxRate } from "../src/fx.js";
import { createRuntime, POLL_STALE_MS } from "../src/health.js";
import { type JobsInput, startJobs } from "../src/jobs.js";
import { buildMonthView } from "../src/month-view.js";
import { onCleanup, recordingLogger, scratchDirectory } from "./helpers.js";

const start = new Date("2026-11-12T03:00:00.000Z");
const DAY = 86_400_000;

function setup(overrides?: Partial<JobsInput>) {
  const directory = scratchDirectory();
  const db = openDatabase(join(directory, "mon22r.sqlite"));
  migrate(db);
  const user = createUser(db, { id: "user-a", telegramId: 7, homeCurrency: "EUR", timeZone: "Europe/Belgrade" });
  const card = createAccount(db, user.id, { id: "card", name: "Дебетовая", currency: "RSD" });
  let clock = start.getTime();
  const runtime = createRuntime("test", () => clock);
  runtime.lastPollAt = clock;
  const sent: { method: string; chatId: number; caption?: string; text?: string }[] = [];
  const stalled: string[] = [];
  const logger = recordingLogger();
  const requests: string[] = [];
  const jobs = startJobs({
    db,
    log: logger.log,
    runtime,
    backupDir: join(directory, "backups"),
    backupKeep: 2,
    ownerChatId: 42,
    backupChatId: 42,
    fxRefresh: true,
    api: {
      sendDocument: async (chatId, _file, other) => {
        sent.push({ method: "sendDocument", chatId: Number(chatId), caption: other?.caption });
        return {} as never;
      },
      sendMessage: async (chatId, message) => {
        sent.push({ method: "sendMessage", chatId: Number(chatId), text: message });
        return {} as never;
      },
    },
    now: () => new Date(clock),
    fetch: async (url) => {
      requests.push(String(url));
      return Response.json({
        result: "success",
        base_code: "EUR",
        time_last_update_unix: Math.floor(clock / 1000),
        rates: { EUR: 1, RSD: 117.58486, RUB: 91.981104 },
      });
    },
    onStalled: () => stalled.push("stalled"),
    ...overrides,
  });
  onCleanup(() => {
    jobs.stop();
    db.close();
  });
  const spend = (id: string) =>
    recordTransaction(db, user.id, {
      id,
      accountId: card.id,
      kind: "expense",
      amountMinor: 1_175_849,
      currency: "RSD",
      occurredAt: new Date(clock).toISOString(),
      createdAt: new Date(clock).toISOString(),
    });
  return {
    db,
    user,
    jobs,
    runtime,
    sent,
    stalled,
    requests,
    lines: logger.lines,
    directory,
    spend,
    advance(ms: number) {
      clock += ms;
      runtime.lastPollAt = clock;
    },
    freezePolling(ms: number) {
      clock += ms;
    },
  };
}

describe("background jobs", () => {
  it("backs up daily, keeps the newest files, and sends a copy only weekly and only after changes", async () => {
    const world = setup();
    world.spend("a");
    await world.jobs.tick();
    expect(await listBackupNames(join(world.directory, "backups"))).toEqual([
      "mon22r-daily-20261112T030000Z.sqlite.gz",
    ]);
    expect(world.sent).toEqual([{ method: "sendDocument", chatId: 42, caption: text.backupCaption(1) }]);
    expect(world.runtime.lastBackupAt).toBe("2026-11-12T03:00:00.000Z");

    // Within the same day nothing repeats, however often the timer fires.
    world.advance(60_000);
    await world.jobs.tick();
    expect(await listBackupNames(join(world.directory, "backups"))).toHaveLength(1);

    world.advance(DAY);
    world.spend("b");
    await world.jobs.tick();
    world.advance(DAY);
    await world.jobs.tick();
    expect(await listBackupNames(join(world.directory, "backups"))).toEqual([
      "mon22r-daily-20261113T030100Z.sqlite.gz",
      "mon22r-daily-20261114T030100Z.sqlite.gz",
    ]);
    // Still one file in the chat: the week has not passed.
    expect(world.sent).toHaveLength(1);

    world.advance(6 * DAY);
    await world.jobs.tick();
    expect(world.sent.at(-1)).toEqual({ method: "sendDocument", chatId: 42, caption: text.backupCaption(2) });
    expect(world.sent).toHaveLength(2);

    // A quiet week sends nothing: the chat already has this exact state.
    world.advance(8 * DAY);
    await world.jobs.tick();
    expect(world.sent).toHaveLength(2);
  });

  it("sends the weekly copy after any change in the ledger, not only after new entries", async () => {
    const world = setup();
    const { db, user } = world;
    const { transaction } = world.spend("a");
    const food = createCategory(db, user.id, { name: "Еда" });
    const monthly = {
      amountMinor: 1_000_000,
      currency: "RSD",
      dayOfMonth: 5,
      startYear: 2026,
      startMonth: 11,
    } as const;
    const copies = async () => {
      world.advance(8 * DAY);
      await world.jobs.tick();
      return world.sent.length;
    };
    expect(await copies()).toBe(1);
    const changes = [
      () => correctTransaction(db, user.id, transaction.id, { amountMinor: 50_000 }),
      () => setAccountBalance(db, user.id, "card", 4_520_000),
      () => setCategoryLimit(db, user.id, { categoryId: food.id, currency: "RSD", amountMinor: 3_000_000 }),
      () => createRegularPayment(db, user.id, { name: "Аренда", ...monthly }),
      () => createIncomePlan(db, user.id, { name: "Зарплата", recurrence: "monthly", ...monthly }),
      () => acceptInvite(db, createInvite(db, user.id, 7).token, { telegramId: 8, name: "Боря" }),
      () => deleteTransaction(db, user.id, transaction.id),
    ];
    for (const [index, change] of changes.entries()) {
      change();
      expect(await copies(), String(change)).toBe(index + 2);
    }
  });

  it("does not send a copy for what the service writes by itself", async () => {
    const world = setup({ allowed: new Set([7]) });
    const { db, user } = world;
    const { transaction } = world.spend("a");
    const monthly = {
      amountMinor: 1_000_000,
      currency: "RSD",
      dayOfMonth: 31,
      startYear: 2026,
      startMonth: 11,
    } as const;
    createRegularPayment(db, user.id, { name: "Аренда", ...monthly });
    createIncomePlan(db, user.id, { name: "Зарплата", recurrence: "monthly", remind: true, ...monthly });
    updatePerson(db, 7, { reminderMinute: 1200, weeklyDigest: true });
    // Five weeks of evenings: both are due once, every Monday has its digest, and every day its rates.
    world.advance(16 * 3_600_000);
    for (let day = 0; day < 35; day += 1) {
      await world.jobs.tick();
      claimUpdate(db, day);
      world.advance(DAY);
    }
    linkMessage(db, { chatId: 7, messageId: 1 }, "reply", [transaction.id]);
    insertImportPreview(db, user.id, { source: "bank", accountId: null, linesJson: "[]" });
    await world.jobs.tick();
    const reminders = world.sent.filter((call) => call.method === "sendMessage").map((call) => call.text ?? "");
    for (const about of ["Аренда", "Зарплата"]) expect(reminders.some((line) => line.includes(about))).toBe(true);
    expect(world.sent.filter((call) => call.method === "sendDocument")).toHaveLength(1);
  });

  it("reports a failed backup to the owner, also when copies stay on the server, and tries again later", async () => {
    // A regular file where the backup directory should be: creating the directory fails on every platform.
    const blocked = join(scratchDirectory(), "not-a-directory");
    writeFileSync(blocked, "");
    const world = setup({ backupDir: blocked, backupChatId: null });
    await world.jobs.tick();
    expect(world.sent).toEqual([{ method: "sendMessage", chatId: 42, text: text.backupFailed }]);
    expect(world.lines.some((line) => line.level === "error" && line.message === "backup failed")).toBe(true);
    // Not again a minute later, but again after the retry pause.
    world.advance(60_000);
    await world.jobs.tick();
    expect(world.sent).toHaveLength(1);
    world.advance(31 * 60_000);
    await world.jobs.tick();
    expect(world.sent).toHaveLength(2);
  });

  it("refreshes rates once a day and makes the home-currency estimate appear", async () => {
    const world = setup();
    world.spend("a");
    expect(buildMonthView(world.db, world.user, { year: 2026, month: 11 }).estimateInHomeCurrency).toBeNull();
    await world.jobs.tick();
    expect(world.requests).toEqual(["https://open.er-api.com/v6/latest/EUR"]);
    expect(listFxRates(world.db)).toEqual([toFxRate("EUR", "RSD", 117.58486, "2026-11-12")]);
    // 11 758,49 RSD at 117.58486 is 100.00 EUR.
    expect(buildMonthView(world.db, world.user, { year: 2026, month: 11 }).estimateInHomeCurrency).toMatchObject({
      minor: -10_000,
      currency: "EUR",
      asOf: "2026-11-12",
      usedConversion: true,
    });
    world.advance(60_000);
    await world.jobs.tick();
    expect(world.requests).toHaveLength(1);
    world.advance(DAY);
    await world.jobs.tick();
    expect(world.requests).toHaveLength(2);
    // One row per pair: yesterday's rate is replaced, not kept.
    expect(listFxRates(world.db).map((rate) => rate.asOf)).toEqual(["2026-11-13"]);
  });

  it("keeps the old rates when the rate service fails or answers nonsense", async () => {
    let healthy = true;
    const world = setup({
      fetch: async () =>
        healthy
          ? Response.json({
              result: "success",
              base_code: "EUR",
              time_last_update_unix: 1_794_441_600,
              rates: { RSD: 117 },
            })
          : new Response("busy", { status: 503 }),
    });
    world.spend("a");
    await world.jobs.tick();
    const before = listFxRates(world.db);
    expect(before).toHaveLength(1);
    healthy = false;
    world.advance(DAY);
    await world.jobs.tick();
    expect(listFxRates(world.db)).toEqual(before);
    expect(world.lines.some((line) => line.level === "warn" && line.message === "rates not refreshed")).toBe(true);
    expect(() => readRates({ result: "error" }, "EUR", new Set(["RSD"]))).toThrow();
    expect(() =>
      readRates({ result: "success", base_code: "USD", time_last_update_unix: 1, rates: {} }, "EUR", new Set()),
    ).toThrow();
    expect(
      readRates(
        { result: "success", base_code: "EUR", time_last_update_unix: 1_794_441_600, rates: { RSD: -1, RUB: "x" } },
        "EUR",
        new Set(["RSD", "RUB"]),
      ),
    ).toEqual([]);
  });

  it("keeps watching the poll loop while a slow job is still running", async () => {
    let release: () => void = () => undefined;
    let started: () => void = () => undefined;
    const requested = new Promise<void>((resolve) => (started = resolve));
    const world = setup({
      // A rate request that does not come back for a long time.
      fetch: () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(new Response("late", { status: 503 }));
          started();
        }),
    });
    const slow = world.jobs.tick();
    await requested;
    world.freezePolling(POLL_STALE_MS + 1000);
    await world.jobs.tick();
    expect(world.stalled).toEqual(["stalled"]);
    release();
    await slow;
  });

  it("sends reminders on its ticks, once, and only when told who is served", async () => {
    const world = setup({ allowed: new Set([7]) });
    createRegularPayment(world.db, world.user.id, {
      name: "Аренда",
      amountMinor: 4_500_000,
      currency: "RSD",
      dayOfMonth: 12,
      startYear: 2026,
      startMonth: 11,
    });
    await world.jobs.tick();
    expect(world.sent.filter((call) => call.method === "sendMessage")).toEqual([]);
    // 13:00 in Belgrade.
    world.advance(9 * 3_600_000);
    await world.jobs.tick();
    world.advance(60_000);
    await world.jobs.tick();
    const reminders = world.sent.filter((call) => call.method === "sendMessage");
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({ chatId: 7, text: expect.stringContaining("Аренда") });
  });

  it("forgets which entry a message was about after ninety days", async () => {
    const world = setup();
    const { transaction } = world.spend("a");
    const old = { chatId: 7, messageId: 1 };
    const recent = { chatId: 7, messageId: 2 };
    linkMessage(world.db, old, "reply", [transaction.id], new Date(start.getTime() - 91 * DAY));
    linkMessage(world.db, recent, "reply", [transaction.id], new Date(start.getTime() - 89 * DAY));
    await world.jobs.tick();
    expect(readMessageLinks(world.db, old)).toEqual([]);
    expect(readMessageLinks(world.db, recent)).toHaveLength(1);
    expect(world.lines).toContainEqual({
      level: "info",
      message: "cleanup",
      fields: { handledUpdates: 0, importPreviews: 0, messageLinks: 1 },
    });
  });

  it("asks for a restart when polling has stalled, and does no other work first", async () => {
    const world = setup();
    world.freezePolling(POLL_STALE_MS + 1000);
    await world.jobs.tick();
    expect(world.stalled).toEqual(["stalled"]);
    expect(await listBackupNames(join(world.directory, "backups"))).toEqual([]);
  });
});
