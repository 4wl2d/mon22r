import { describe, expect, it } from "vitest";

import {
  addDays,
  addMonths,
  amountProblem,
  compareMonths,
  compareSpending,
  counted,
  dayHeading,
  dayKey,
  dayOfMonth,
  daysInMonth,
  formatAmount,
  formatDateTime,
  formatMinor,
  formatMinute,
  formatMonthTitle,
  formatRounded,
  formatShare,
  formatSigned,
  formatSignedAmount,
  formatUtcOffset,
  leadingBlanks,
  monthKey,
  monthOfDay,
  parseMinorInput,
  pasteAmount,
  plural,
  readAmount,
  sameMonth,
  shareWidth,
  todayIn,
  typeAmount,
} from "../src/format.js";

/** The space inside a number and before its currency does not break across lines. */
const SPACE = "\u00A0";
const spaced = (text: string) => text.replaceAll(" ", SPACE);

describe("amounts on screen", () => {
  it("shows minor units as grouped major units and never changes the stored number", () => {
    expect(formatMinor(18_000_050, "RSD")).toBe(spaced("180 000,50 RSD"));
    expect(formatMinor(1200, "JPY")).toBe(spaced("1 200 JPY"));
    expect(formatMinor(1234, "KWD")).toBe(spaced("1,234 KWD"));
    expect(formatAmount(-8_355_850, "RSD")).toBe(spaced("−83 558,50"));
    expect(formatSigned(35_050, "RSD", "outflow")).toBe(spaced("−350,50 RSD"));
  });

  it("leaves out a fraction that says nothing", () => {
    expect(formatMinor(35_000, "RSD")).toBe(spaced("350 RSD"));
    expect(formatMinor(-45_000, "EUR")).toBe(spaced("−450 EUR"));
    expect(formatSigned(250_000, "EUR", "inflow")).toBe(spaced("+2 500 EUR"));
    expect(formatMinor(5, "RSD")).toBe(spaced("0,05 RSD"));
  });

  it("signs a result by its value and leaves zero unsigned", () => {
    expect(formatSignedAmount(250_000, "EUR")).toBe(spaced("+2 500"));
    expect(formatSignedAmount(-8_355_850, "RSD")).toBe(spaced("−83 558,50"));
    expect(formatSignedAmount(0, "EUR")).toBe("0");
  });

  it("rounds an average to whole major units", () => {
    expect(formatRounded(123_456, "RSD")).toBe(spaced("1 235 RSD"));
    expect(formatRounded(1234.4, "JPY")).toBe(spaced("1 234 JPY"));
  });
});

describe("typing an amount", () => {
  /** Types character by character at the end of the field, the way a keypad does. */
  function typed(keys: string, currency = "RSD", signed = false): string {
    let text = "";
    for (const key of keys) text = typeAmount(`${text}${key}`, text.length + 1, currency, signed).text;
    return text;
  }

  it("groups thousands as they are typed and takes a comma and a dot for the decimals", () => {
    expect(typed("1234567")).toBe(spaced("1 234 567"));
    expect(typed("1234,5")).toBe(spaced("1 234,5"));
    expect(typed("1234.56")).toBe(spaced("1 234,56"));
    expect(typed(",5")).toBe("0,5");
  });

  it("drops what the currency has no place for", () => {
    expect(typed("12,345")).toBe("12,34");
    expect(typed("12,3,4")).toBe("12,34");
    expect(typed("12.345", "KWD")).toBe("12,345");
    expect(typed("12.5", "JPY")).toBe("125");
    expect(typed("007")).toBe("7");
    expect(typed("12р")).toBe("12");
    expect(typed("123456789012345")).toBe(spaced("12 345 678 901"));
  });

  it("keeps a minus only where an amount can be below zero", () => {
    expect(typed("-150", "RSD", true)).toBe("−150");
    expect(typed("-150")).toBe("150");
  });

  it("keeps the caret after the same digits when the groups move", () => {
    // "1 234" with a 9 put after the 1: the caret stays right behind the 9.
    expect(typeAmount(`19${SPACE}234`, 2, "RSD")).toEqual({ text: spaced("19 234"), caret: 2 });
    // The digit before the caret was removed from "12 345".
    expect(typeAmount(`1${SPACE}345`, 1, "RSD")).toEqual({ text: spaced("1 345"), caret: 1 });
    expect(typeAmount("1234", 4, "RSD")).toEqual({ text: spaced("1 234"), caret: 5 });
    expect(typeAmount("", 0, "RSD")).toEqual({ text: "", caret: 0 });
  });

  it("reads back exactly what it shows, for every number of decimals", () => {
    for (const currency of ["RSD", "JPY", "KWD"]) {
      for (const minor of [1, 99, 100, 1010, 18_000_050, 999_999_999, 1_999_999_999_999]) {
        expect(readAmount(formatAmount(minor, currency), currency)).toBe(minor);
      }
    }
    expect(readAmount(spaced("−1 200,5"), "EUR")).toBe(-120_050);
    // 0.1 + 0.2 and 1.005 are the classic ways to lose a unit.
    expect(readAmount("1,1", "EUR")).toBe(110);
    expect(readAmount("4,35", "EUR")).toBe(435);
    expect(readAmount("1,005", "KWD")).toBe(1005);
    expect(readAmount("12,", "RSD")).toBe(1200);
    expect(readAmount("", "RSD")).toBeNull();
  });

  it("says what is wrong with an amount in one sentence", () => {
    expect(amountProblem("", "RSD")).toBe("Укажите сумму.");
    expect(amountProblem("0", "RSD")).toBe("Сумма должна быть больше нуля.");
    // Left over from an account in another currency.
    expect(amountProblem("12,5", "JPY")).toBe("В JPY сумма без дробной части.");
    expect(amountProblem("12,345", "RSD")).toBe("В RSD не больше 2 знаков после запятой.");
    expect(amountProblem("12,34", "RSD")).toBe("");
  });

  it("understands an amount copied from elsewhere", () => {
    expect(pasteAmount("1.234,56 €", "EUR")).toBe(spaced("1 234,56"));
    expect(pasteAmount("Итого: 1,234.56", "USD")).toBe(spaced("1 234,56"));
    expect(pasteAmount("12.345", "RSD")).toBe(spaced("12 345"));
    expect(pasteAmount("кофе", "RSD")).toBeNull();
    expect(parseMinorInput("180 000,50", "RSD")).toBe(18_000_050);
    expect(parseMinorInput("12,3456", "RSD")).toBeNull();
    expect(parseMinorInput("-5", "RSD")).toBeNull();
  });
});

describe("months and days", () => {
  it("moves between months across year ends and compares them", () => {
    expect(addMonths({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(addMonths({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(addMonths({ year: 2026, month: 11 }, -14)).toEqual({ year: 2025, month: 9 });
    expect(monthKey({ year: 2026, month: 3 })).toBe("2026-03");
    expect(formatMonthTitle({ year: 2026, month: 11 })).toBe("Ноябрь 2026");
    expect(sameMonth({ year: 2026, month: 11 }, { year: 2026, month: 11 })).toBe(true);
    expect(compareMonths({ year: 2026, month: 12 }, { year: 2027, month: 1 })).toBeLessThan(0);
  });

  it("lays a month out in weeks that start on Monday", () => {
    expect(daysInMonth({ year: 2028, month: 2 })).toBe(29);
    expect(daysInMonth({ year: 2026, month: 2 })).toBe(28);
    // 1 November 2026 is a Sunday, 1 June 2026 a Monday.
    expect(leadingBlanks({ year: 2026, month: 11 })).toBe(6);
    expect(leadingBlanks({ year: 2026, month: 6 })).toBe(0);
    expect(dayOfMonth({ year: 2026, month: 6 }, 9)).toBe("2026-06-09");
    expect(monthOfDay("2026-06-09")).toEqual({ year: 2026, month: 6 });
  });

  it("uses the ledger's time zone for today and for day boundaries", () => {
    const lateEvening = new Date("2026-11-30T23:30:00.000Z");
    expect(todayIn("Europe/Belgrade", lateEvening)).toBe("2026-12-01");
    expect(todayIn("UTC", lateEvening)).toBe("2026-11-30");
    expect(todayIn("Not/AZone", lateEvening)).toBe("2026-11-30");
    expect(dayKey("2026-11-30T23:30:00.000Z", "Europe/Belgrade")).toBe("2026-12-01");
    expect(formatDateTime("2026-11-10T11:14:00.000Z", "Europe/Belgrade")).toBe("10 ноября, 12:14");
    expect(formatUtcOffset("Europe/Belgrade", lateEvening)).toBe("UTC+1");
  });

  it("steps over month ends and over the days when clocks change", () => {
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-28", 1)).toBe("2026-03-29");
    expect(addDays("2026-03-29", 1)).toBe("2026-03-30");
  });

  it("names a day relative to today, and tells the year when it is another one", () => {
    const today = "2026-11-12";
    expect(dayHeading("2026-11-12", today)).toEqual({ name: "Сегодня", detail: "12 ноября" });
    expect(dayHeading("2026-11-11", today)).toEqual({ name: "Вчера", detail: "11 ноября" });
    expect(dayHeading("2026-11-10", today)).toEqual({ name: "10 ноября", detail: "вт" });
    expect(dayHeading("2025-11-10", today)).toEqual({ name: "10 ноября", detail: "2025, пн" });
    expect(formatMinute(1265)).toBe("21:05");
  });
});

describe("counts, shares and comparisons", () => {
  it("picks the Russian plural form", () => {
    const forms = (count: number) => plural(count, "запись", "записи", "записей");
    expect([1, 2, 5, 11, 12, 21, 22, 25, 101, 111].map(forms)).toEqual([
      "запись",
      "записи",
      "записей",
      "записей",
      "записей",
      "запись",
      "записи",
      "записей",
      "запись",
      "записей",
    ]);
    expect(counted(1200, "запись", "записи", "записей")).toBe(spaced("1 200 записей"));
  });

  it("rounds shares without hiding a sliver, as a number and as a bar", () => {
    expect(formatShare(6_500_000, 8_355_850)).toBe("78%");
    expect(formatShare(1, 8_355_850)).toBe("<1%");
    expect(formatShare(-500, 8_355_850)).toBe("");
    expect(formatShare(500, 0)).toBe("");
    expect(shareWidth(50, 200)).toBe(25);
    expect(shareWidth(1, 8_355_850)).toBeGreaterThan(1);
    expect(shareWidth(300, 200)).toBe(100);
    expect(shareWidth(-5, 200)).toBe(0);
  });

  it("compares spending with the month before in words", () => {
    const line = (nowMinor: number, beforeMinor: number, partial = true) =>
      compareSpending({ nowMinor, beforeMinor, beforeMonth: 11, partial });
    expect(line(88_000, 100_000)).toBe("На 12% меньше, чем в ноябре к этому дню");
    expect(line(116_000, 100_000, false)).toBe("На 16% больше, чем в ноябре");
    expect(line(100_000, 100_000)).toBe("Столько же, сколько в ноябре к этому дню");
    expect(line(100_100, 100_000)).toBe("Почти столько же, сколько в ноябре к этому дню");
    expect(line(200_000, 100_000)).toBe("В 2 раза больше, чем в ноябре к этому дню");
    expect(line(250_000, 100_000)).toBe("В 2,5 раза больше, чем в ноябре к этому дню");
    expect(line(500_000, 100_000)).toBe("В 5 раз больше, чем в ноябре к этому дню");
    expect(line(5000, 0)).toBe("В ноябре к этому дню расходов не было");
    // Nothing spent yet is not an achievement worth a line.
    expect(line(0, 100_000)).toBe("");
  });
});
