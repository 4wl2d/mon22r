import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  acceptInvite,
  createAccount,
  createCategory,
  createInvite,
  createUser,
  type Mon22rDb,
  migrate,
  openDatabase,
  type RecordTransactionInput,
  recordTransaction,
  rememberPerson,
} from "@mon22r/db";
import type { Account, Transaction } from "@mon22r/domain";
import { sign } from "@tma.js/init-data-node";
import { afterEach, expect } from "vitest";

import { readCallback } from "../src/callbacks.js";
import type { Logger } from "../src/log.js";
import type { Actor, View } from "../src/view.js";

/** Shaped like a bot token so nothing treats it as malformed. It opens no real bot. */
export const TEST_TOKEN = "1000000:test-token-for-automated-checks-only";

const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

export function onCleanup(action: () => void | Promise<void>): void {
  cleanups.push(action);
}

export function memoryDatabase(): Mon22rDb {
  const db = openDatabase(":memory:");
  migrate(db);
  onCleanup(() => db.close());
  return db;
}

/** Three accounts in three currencies, the way a person who lives between countries would set them up. */
export function createWallet(db: Mon22rDb, userId: string): Account[] {
  return [
    createAccount(db, userId, { name: "Дебетовая", currency: "RSD", createdAt: "2026-11-01T00:00:01.000Z" }),
    createAccount(db, userId, { name: "Рубли", currency: "RUB", createdAt: "2026-11-01T00:00:02.000Z" }),
    createAccount(db, userId, { name: "Фунты", currency: "GBP", createdAt: "2026-11-01T00:00:03.000Z" }),
  ];
}

export function scratchDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "mon22r-test-"));
  onCleanup(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export function authHeader(telegramId: number, token: string = TEST_TOKEN, signedAt: Date = new Date()): string {
  return `tma ${sign({ user: { id: telegramId, first_name: "A" } }, token, signedAt)}`;
}

export type LogLine = { readonly level: string; readonly message: string; readonly fields: unknown };

export function recordingLogger(): { readonly log: Logger; readonly lines: LogLine[] } {
  const lines: LogLine[] = [];
  const at = (level: string) => (message: string, fields?: unknown) => {
    lines.push({ level, message, fields });
  };
  return { log: { info: at("info"), warn: at("warn"), error: at("error") }, lines };
}

export type TelegramCall = { readonly method: string; readonly body: Record<string, unknown> };

/**
 * A local stand-in for the Bot API over real HTTP: long polling with offsets, and a record of every call.
 * It lets the whole service run, start to stop, without reaching Telegram.
 */
export class FakeTelegram {
  readonly calls: TelegramCall[] = [];
  /** Method name -> status code to answer with, to simulate Telegram refusing a call. */
  readonly failures = new Map<string, number>();
  private readonly queue: { readonly update_id: number }[] = [];
  private readonly server: Server;
  private nextMessageId = 1000;

  private constructor() {
    this.server = createServer((request, response) => {
      void this.answer(request).then(
        ({ status, body }) => {
          response.writeHead(status, { "content-type": "application/json" });
          response.end(JSON.stringify(body));
        },
        () => {
          response.writeHead(500);
          response.end();
        },
      );
    });
  }

  static async start(): Promise<FakeTelegram> {
    const fake = new FakeTelegram();
    await new Promise<void>((resolve) => fake.server.listen(0, "127.0.0.1", resolve));
    onCleanup(() => fake.stop());
    return fake;
  }

  get root(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  push(update: { readonly update_id: number }): void {
    this.queue.push(update);
  }

  sent(method: string): Record<string, unknown>[] {
    return this.calls.filter((call) => call.method === method).map((call) => call.body);
  }

  /** Resolves once a call matching the predicate has arrived. */
  async waitFor(match: (call: TelegramCall) => boolean, timeoutMs = 5000): Promise<TelegramCall> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.calls.find(match);
      if (found !== undefined) return found;
      if (Date.now() > deadline) throw new Error("The expected Telegram call did not arrive");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      this.server.closeAllConnections();
      this.server.close(() => resolve());
    });
  }

  private async answer(request: IncomingMessage): Promise<{ status: number; body: unknown }> {
    const method = /\/bot[^/]+\/(\w+)/.exec(request.url ?? "")?.[1] ?? "";
    const body = await readJson(request);
    this.calls.push({ method, body });
    const failure = this.failures.get(method);
    if (failure !== undefined) {
      return { status: failure, body: { ok: false, error_code: failure, description: "Simulated failure" } };
    }
    return { status: 200, body: { ok: true, result: await this.result(method, body) } };
  }

  private async result(method: string, body: Record<string, unknown>): Promise<unknown> {
    if (method === "getMe") return { id: 1, is_bot: true, first_name: "mon22r", username: "mon22r_test_bot" };
    if (method === "getUpdates") {
      const offset = typeof body.offset === "number" ? body.offset : 0;
      // An offset confirms everything below it, exactly as Telegram does.
      while (this.queue[0] !== undefined && this.queue[0].update_id < offset) this.queue.shift();
      if (this.queue.length === 0) await new Promise((resolve) => setTimeout(resolve, 40));
      return [...this.queue];
    }
    if (method === "sendMessage" || method === "editMessageText" || method === "sendDocument") {
      this.nextMessageId += 1;
      return { message_id: this.nextMessageId, date: 1, chat: { id: body.chat_id, type: "private" }, text: body.text };
    }
    return true;
  }
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!(request.headers["content-type"] ?? "").includes("application/json")) return { raw: raw.length };
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function textUpdate(updateId: number, userId: number, text: string, chatType = "private") {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1_794_000_000,
      chat: { id: userId, type: chatType, first_name: "A" },
      from: { id: userId, is_bot: false, first_name: "A" },
      text,
    },
  };
}

export const OWNER_ID = 1;
export const MEMBER_ID = 2;

/** A ledger in dinars with three accounts, three categories and an owner. Amounts are given in whole units. */
export function household(db: Mon22rDb = memoryDatabase()) {
  const user = createUser(db, {
    id: "user-a",
    telegramId: OWNER_ID,
    homeCurrency: "RSD",
    timeZone: "Europe/Belgrade",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  rememberPerson(db, OWNER_ID, "Аня");
  const account = (name: string, currency: string, second: number) =>
    createAccount(db, user.id, { name, currency, createdAt: `2026-01-01T00:00:0${second}.000Z` });
  const accounts = {
    card: account("Карта", "RSD", 1),
    cash: account("Наличные", "RSD", 2),
    pounds: account("Фунты", "GBP", 3),
  };
  const categories = {
    food: createCategory(db, user.id, { name: "Еда" }),
    transport: createCategory(db, user.id, { name: "Транспорт" }),
    home: createCategory(db, user.id, { name: "Дом" }),
  };
  const owner: Actor = { telegramId: OWNER_ID, role: "owner", user };
  const member: Actor = { telegramId: MEMBER_ID, role: "member", user };
  return {
    db,
    user,
    accounts,
    categories,
    owner,
    member,
    join(telegramId = MEMBER_ID, name = "Боря", now = new Date("2026-11-01T10:00:00.000Z")): void {
      acceptInvite(db, createInvite(db, user.id, OWNER_ID, now).token, { telegramId, name }, now);
    },
    /** `at` is a UTC instant, or a day that then means noon UTC. The entry is written at that moment too. */
    add(at: string, note: string, amount: number, more: Partial<RecordTransactionInput> = {}): Transaction {
      const instant = at.length === 10 ? `${at}T12:00:00.000Z` : at;
      return recordTransaction(db, user.id, {
        accountId: more.currency === "GBP" ? accounts.pounds.id : accounts.card.id,
        kind: "expense",
        amountMinor: Math.round(amount * 100),
        currency: "RSD",
        occurredAt: instant,
        createdAt: instant,
        description: note,
        createdBy: OWNER_ID,
        ...more,
      }).transaction;
    },
  };
}

/** Text of a view with ordinary spaces, after checking what every message must keep to. */
export function readView(view: View): string {
  expect(view.text.length).toBeLessThanOrEqual(4096);
  const open: string[] = [];
  for (const [, slash, tag = ""] of view.text.matchAll(/<(\/?)([^>]*)>/g)) {
    expect(["b", "code"]).toContain(tag);
    if (slash === "") open.push(tag);
    else expect(open.pop()).toBe(tag);
  }
  expect(open).toEqual([]);
  expect(view.text.replace(/&(?:amp|lt|gt);/g, "")).not.toContain("&");
  for (const data of buttonData(view)) {
    expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
    expect(readCallback(data)).not.toBeNull();
  }
  return view.text.replaceAll("\u00A0", " ");
}

export function buttonLabels(view: View): readonly (readonly string[])[] {
  return (view.keyboard?.inline_keyboard ?? []).map((row) => row.map((item) => item.text));
}

export function buttonData(view: View): readonly string[] {
  return (view.keyboard?.inline_keyboard ?? [])
    .flat()
    .flatMap((item) => ("callback_data" in item ? [item.callback_data] : []));
}
