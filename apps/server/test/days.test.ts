import { describe, expect, it } from "vitest";

import {
  addDays,
  atDay,
  dayRange,
  daysBetween,
  localClock,
  localDay,
  mondayOf,
  monthDays,
  parseDay,
} from "../src/days.js";

const zone = "Europe/Belgrade";

describe("calendar days", () => {
  it("belongs to the time zone, not to UTC", () => {
    expect(localDay(new Date("2026-11-30T23:30:00.000Z"), zone)).toBe("2026-12-01");
    expect(localClock(new Date("2026-11-30T23:30:00.000Z"), zone)).toMatchObject({ day: 1, hour: 0, minute: 30 });
  });

  it("counts across months, leap days and clock changes", () => {
    expect(addDays("2026-10-24", 2)).toBe("2026-10-26");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(daysBetween("2026-10-31", "2026-11-02")).toBe(2);
    expect(monthDays({ year: 2026, month: 2 })).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    // 25 October 2026 has 25 hours in Belgrade.
    const range = dayRange("2026-10-25", "2026-10-25", zone);
    expect(Date.parse(range.toExclusive) - Date.parse(range.fromInclusive)).toBe(25 * 3_600_000);
  });

  it("starts the week on Monday", () => {
    expect(mondayOf("2026-11-12")).toBe("2026-11-09");
    expect(mondayOf("2026-11-09")).toBe("2026-11-09");
    expect(mondayOf("2026-11-15")).toBe("2026-11-09");
  });

  it("keeps the time of day when an entry moves to another day", () => {
    const evening = new Date("2026-11-12T19:45:10.000Z");
    expect(atDay("2026-07-01", zone, evening).toISOString()).toBe("2026-07-01T18:45:10.000Z");
    expect(() => atDay("2026-02-30", zone, evening)).toThrow();
    expect(parseDay("2026-02-30")).toBeNull();
    expect(parseDay("12.11.2026")).toBeNull();
  });
});
