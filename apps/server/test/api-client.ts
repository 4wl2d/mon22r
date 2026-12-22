import { acceptInvite, createInvite, createUser, type Mon22rDb } from "@mon22r/db";
import type { User } from "@mon22r/domain";

import type { AppHooks } from "../src/api/context.js";
import type { Runtime } from "../src/health.js";
import { createApp } from "../src/http.js";
import { authHeader, recordingLogger, TEST_TOKEN } from "./helpers.js";

export const OWNER = 42;
export const GUEST = 77;
export const NOW = new Date("2026-11-12T10:00:00.000Z");

export type Answer = { readonly status: number; readonly json: Record<string, unknown>; readonly headers: Headers };

/** The API over an in-process server. `as` is the Telegram account a request is signed for; null sends no signature. */
export function apiClient(
  db: Mon22rDb,
  options?: AppHooks & {
    readonly allowed?: ReadonlySet<number>;
    readonly now?: () => Date;
    readonly miniAppDist?: string;
    readonly runtime?: Runtime;
  },
) {
  const logger = recordingLogger();
  const app = createApp({
    db,
    botToken: TEST_TOKEN,
    allowed: new Set([OWNER]),
    miniAppDist: "/no/such/mon22r-dist",
    now: () => NOW,
    log: logger.log,
    ...options,
  });
  const call = async (method: string, path: string, body?: unknown, as: number | null = OWNER): Promise<Answer> => {
    const headers: Record<string, string> = {};
    if (as !== null) headers.authorization = authHeader(as);
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await app.request(path, {
      method,
      headers,
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await response.text();
    let json: unknown = text;
    try {
      json = JSON.parse(text);
    } catch {
      // A page or a plain-text answer.
    }
    return { status: response.status, json: json as Record<string, unknown>, headers: response.headers };
  };
  return { app, call, lines: logger.lines };
}

/** A ledger whose owner is `telegramId`, past setup. */
export function createLedger(db: Mon22rDb, telegramId = OWNER, timeZone = "Europe/Belgrade"): User {
  return createUser(db, { telegramId, homeCurrency: "RSD", timeZone, createdAt: "2026-01-01T00:00:00.000Z" });
}

/** Brings a person into a ledger the way the bot does it. */
export function joinLedger(db: Mon22rDb, user: User, telegramId: number, name = "Боря"): void {
  if (user.telegramId === null) throw new Error("The ledger has no owner to invite from");
  const { token } = createInvite(db, user.id, user.telegramId, NOW);
  acceptInvite(db, token, { telegramId, name }, NOW);
}

/** Everything the ledgers hold, to show that a refused request changed nothing. */
export function snapshot(db: Mon22rDb): string {
  const tables = db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
    name: string;
  }[];
  return JSON.stringify(tables.map(({ name }) => [name, db.sqlite.prepare(`SELECT * FROM "${name}"`).all()]));
}
