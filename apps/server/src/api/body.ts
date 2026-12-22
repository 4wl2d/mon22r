import {
  assertCalendarMonth,
  type CalendarMonth,
  EXPECTATION_STATUSES,
  type ExpectationStatus,
  isKnownCurrency,
  LedgerError,
  MAX_AMOUNT_MINOR,
  PLAN_RECURRENCES,
  type PlanRecurrence,
} from "@mon22r/domain";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

import { parseDay } from "../days.js";
import { Refusal } from "./errors.js";

/** Request fields are read one by one; every reader refuses a value it does not accept. */
export type Body = Record<string, unknown>;

const BULK_LIMIT = 1000;
const MAX_NOTE_LENGTH = 500;
const EARLIEST_DAY = "2000-01-01";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * The JSON object a request carries. Handlers call this first: nothing after it waits,
 * so what a handler checks still holds when it writes.
 */
export async function readBody(c: Context): Promise<Body> {
  let value: unknown;
  try {
    value = await c.req.json();
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    throw new LedgerError("invalid_posting", "JSON body is required");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new LedgerError("invalid_posting", "JSON body is required");
  }
  return value as Body;
}

/** The field read with `read`, or undefined when the request does not mention it. */
export function optional<T>(body: Body, key: string, read: (body: Body, key: string) => T): T | undefined {
  return Object.hasOwn(body, key) ? read(body, key) : undefined;
}

/** Wraps a reader so that an explicit null passes through. */
export function nullable<T>(read: (body: Body, key: string) => T): (body: Body, key: string) => T | null {
  return (body, key) => (body[key] === null ? null : read(body, key));
}

/** Refuses a patch that names none of the known fields. */
export function requireChange<T extends object>(patch: T): T {
  if (Object.values(patch).every((value) => value === undefined)) {
    throw new LedgerError("invalid_posting", "Nothing to update");
  }
  return patch;
}

export function readString(body: Body, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || value.trim() === "" || value.trim() !== value || value.length > 200) {
    throw new LedgerError("invalid_posting", `${key} is required`);
  }
  return value;
}

/** A name: of an account, a category, a payment or a plan. Telegram refuses a button without a visible character. */
export function readText(body: Body, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || !/[^\p{C}\p{Z}\p{M}]/u.test(value) || value.trim().length > 80) {
    throw new LedgerError("invalid_posting", `${key} is required`);
  }
  return value.trim();
}

/** What an entry was for, on one line. May be empty. */
export function readNote(body: Body, key: string): string {
  const value = body[key];
  const note = typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : null;
  if (note === null || note.length > MAX_NOTE_LENGTH) {
    throw new LedgerError("invalid_posting", `${key} must be text of at most ${MAX_NOTE_LENGTH} characters`);
  }
  return note;
}

/** An id the client chose, so that sending a request twice writes once. */
export function readUuid(body: Body, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new LedgerError("invalid_posting", `${key} must be a UUID`);
  }
  // Chat buttons carry ids as bytes and read them back in lower case.
  return value.toLowerCase();
}

export function readIds(body: Body, key: string): string[] {
  const value = body[key];
  if (!Array.isArray(value) || value.length === 0 || value.length > BULK_LIMIT) {
    throw new LedgerError("invalid_posting", `${key} must list 1 to ${BULK_LIMIT} ids`);
  }
  return value.map((item: unknown) => {
    if (typeof item !== "string" || item.length === 0 || item.length > 64) {
      throw new LedgerError("invalid_posting", `${key} must list ids`);
    }
    return item;
  });
}

/** An ISO 4217 code the runtime knows, so a typo cannot become an account currency. */
export function readCurrency(body: Body, key: string): string {
  const value = readString(body, key);
  if (!/^[A-Z]{3}$/.test(value) || !isKnownCurrency(value)) {
    throw new LedgerError("invalid_currency", `${key} must be an ISO 4217 code`);
  }
  return value;
}

/** An amount in minor units. Direction and kind carry the sign. */
export function readMinor(body: Body, key: string): number {
  const value = readBalance(body, key);
  if (value <= 0) throw new LedgerError("invalid_amount", `${key} must be positive`);
  return value;
}

/** What an account holds, in minor units; below zero for a debt. */
export function readBalance(body: Body, key: string): number {
  const value = body[key];
  if (typeof value !== "number" || !Number.isInteger(value) || Math.abs(value) > MAX_AMOUNT_MINOR) {
    throw new LedgerError("invalid_amount", `${key} must be an integer in minor units`);
  }
  // JSON can spell zero as -0.
  return value === 0 ? 0 : value;
}

export function readInteger(body: Body, key: string, from: number, to: number): number {
  const value = body[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < from || value > to) {
    throw new LedgerError("invalid_posting", `${key} must be an integer from ${from} to ${to}`);
  }
  return value;
}

export function readDayOfMonth(body: Body, key: string): number {
  return readInteger(body, key, 1, 31);
}

export function readBoolean(body: Body, key: string): boolean {
  const value = body[key];
  if (typeof value !== "boolean") throw new LedgerError("invalid_posting", `${key} must be a boolean`);
  return value;
}

/** A calendar day `YYYY-MM-DD`. A half-typed year such as 0026 is refused rather than stored. */
export function readDay(body: Body, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || parseDay(value) === null || value < EARLIEST_DAY) {
    throw new Refusal(400, "invalid_posting", "Дата не распознана.");
  }
  return value;
}

export function readMonth(body: Body, key: string): CalendarMonth {
  return parseMonth(body[key]);
}

/** A calendar month `YYYY-MM`. */
export function parseMonth(value: unknown): CalendarMonth {
  const match = /^(\d{4})-(\d{2})$/.exec(typeof value === "string" ? value : "");
  if (match === null) throw new LedgerError("invalid_month", "Month must be YYYY-MM");
  return assertCalendarMonth({ year: Number(match[1]), month: Number(match[2]) });
}

export function readOneOf<T extends string>(body: Body, key: string, options: readonly T[]): T {
  const found = options.find((option) => option === body[key]);
  if (found === undefined) throw new LedgerError("invalid_posting", `${key} must be one of ${options.join(", ")}`);
  return found;
}

export function readStatus(body: Body, key: string): ExpectationStatus {
  return readOneOf(body, key, EXPECTATION_STATUSES);
}

export function readRecurrence(body: Body, key: string): PlanRecurrence {
  return readOneOf(body, key, PLAN_RECURRENCES);
}

export function readId(value: string): string {
  if (value.length === 0 || value.length > 64) throw new LedgerError("invalid_posting", "Id is required");
  return value;
}

export function readTelegramId(value: string): number {
  const id = /^\d{1,16}$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(id)) throw new LedgerError("invalid_posting", "Telegram ID is required");
  return id;
}
