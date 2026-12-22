import { LedgerError, parseAmount } from "@mon22r/domain";
import { describe, expect, it } from "vitest";

describe("parseAmount", () => {
  it("parses spaced comma decimals, dotted decimals, and whole amounts", () => {
    expect(parseAmount("1 200,50")).toEqual({ minor: 120_050, currency: null });
    expect(parseAmount("4.50")).toEqual({ minor: 450, currency: null });
    expect(parseAmount("1200")).toEqual({ minor: 120_000, currency: null });
    expect(parseAmount("1\u00A0200,50")).toEqual({ minor: 120_050, currency: null });
    expect(parseAmount("1.200")).toEqual({ minor: 120_000, currency: null });
    expect(parseAmount("1.200,50")).toEqual({ minor: 120_050, currency: null });
  });

  it("reads a leading zero as decimals, not as a group of thousands", () => {
    expect(parseAmount("0.500")).toEqual({ minor: 50, currency: null });
    expect(parseAmount("0,125 kwd")).toEqual({ minor: 125, currency: "KWD" });
    expect(() => parseAmount("0.125")).toThrow(LedgerError);
  });

  it("reads rsd, rub, Cyrillic р, gbp, and £", () => {
    expect(parseAmount("1 200,50 rsd")).toEqual({ minor: 120_050, currency: "RSD" });
    expect(parseAmount("4.50 gbp")).toEqual({ minor: 450, currency: "GBP" });
    expect(parseAmount("1200 rub")).toEqual({ minor: 120_000, currency: "RUB" });
    expect(parseAmount("1200 р")).toEqual({ minor: 120_000, currency: "RUB" });
    expect(parseAmount("£4.50")).toEqual({ minor: 450, currency: "GBP" });
    expect(parseAmount("4.50 £")).toEqual({ minor: 450, currency: "GBP" });
    expect(parseAmount("1200р")).toEqual({ minor: 120_000, currency: "RUB" });
  });

  it("knows no currency called like a property of every object", () => {
    expect(() => parseAmount("500 constructor")).toThrow(LedgerError);
  });

  it("uses a zero exponent for yen and refuses extra fraction digits", () => {
    expect(parseAmount("1200 jpy")).toEqual({ minor: 1200, currency: "JPY" });
    expect(() => parseAmount("4.50 jpy")).toThrow(LedgerError);
    expect(() => parseAmount("12.3456")).toThrow(LedgerError);
  });
});
