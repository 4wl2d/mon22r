import type {
  Correction,
  DraftPhrase,
  MovementPhrase,
  Reading,
  ReadingContext,
  TransferPhrase,
} from "../src/intents.js";
import { readCorrection, readMessage } from "../src/phrases.js";

/** Thursday, 12 November 2026, 16:30 in Belgrade. */
export const NOW = new Date("2026-11-12T15:30:00.000Z");

/** A person with a card, cash and a euro account who thinks in dinars. */
export const CONTEXT: ReadingContext = {
  now: NOW,
  timeZone: "Europe/Belgrade",
  bareCurrency: "RSD",
  accounts: [
    { id: "card", name: "Карта", currency: "RSD" },
    { id: "cash", name: "Наличные", currency: "RSD" },
    { id: "euro", name: "Евро", currency: "EUR" },
    { id: "savings", name: "Сберегательный счёт", currency: "RSD" },
  ],
  categories: [
    { id: "food", name: "Еда" },
    { id: "groceries", name: "Продукты" },
    { id: "cafe", name: "Кафе" },
    { id: "taxi", name: "Такси" },
    { id: "home", name: "Дом" },
  ],
};

/** The instant of an entry for a local day: 16:30, which is an hour earlier in UTC during summer time. */
export function on(day: string): string {
  return `${day}T${day.slice(5) > "03-28" && day.slice(5) < "10-25" ? "14" : "15"}:30:00.000Z`;
}

type Extra<T> = Partial<Omit<T, "type" | "amountMinor">>;

function movement(type: MovementPhrase["type"]) {
  return (note: string, amountMinor: number, extra: Extra<MovementPhrase> = {}): MovementPhrase => ({
    type,
    note,
    amountMinor,
    currency: null,
    occurredAt: NOW.toISOString(),
    categoryName: null,
    ...extra,
  });
}

export const expense = movement("expense");
export const income = movement("income");
export const refund = movement("refund");

export function draft(note: string, extra: Partial<DraftPhrase> = {}): DraftPhrase {
  const base = { type: "expense", note, occurredAt: NOW.toISOString(), categoryName: null } as const;
  return { ...base, amountMissing: true, ...extra };
}

export function transfer(amountMinor: number, extra: Extra<TransferPhrase> & { destinationText: string }): Reading {
  return {
    type: "transfer",
    amountMinor,
    currency: null,
    sourceName: null,
    occurredAt: NOW.toISOString(),
    ...extra,
  };
}

/** Everything a message holds. */
export function readAll(text: string, context: ReadingContext = CONTEXT): readonly Reading[] {
  return readMessage(text, context).map((item) => item.reading);
}

/** The only entry of a message. */
export function read(text: string, context: ReadingContext = CONTEXT): Reading | undefined {
  const readings = readAll(text, context);
  if (readings.length !== 1) throw new Error(`Expected one entry in «${text}», read ${readings.length}`);
  return readings[0];
}

export function correct(text: string, context: ReadingContext = CONTEXT): Correction | null {
  return readCorrection(text, context);
}
