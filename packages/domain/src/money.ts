import { LedgerError } from "./errors.js";

/** ISO 4217 alphabetic code. Amounts are stored separately as integer minor units. */
export type CurrencyCode = string;

export type Money = {
  readonly minor: number;
  readonly currency: CurrencyCode;
};

export type ParsedAmount = {
  readonly minor: number;
  /** Null when the text has no currency hint. The amount then uses the fallback currency's decimal places. */
  readonly currency: CurrencyCode | null;
};

const ZERO_DECIMAL = new Set(["CLP", "ISK", "JPY", "KRW", "UGX", "VND", "XAF", "XOF"]);
const THREE_DECIMAL = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

const NAMED_CURRENCIES: Readonly<Record<string, CurrencyCode>> = {
  rur: "RUB",
  din: "RSD",
  дин: "RSD",
  р: "RUB",
  руб: "RUB",
  евро: "EUR",
  "₽": "RUB",
  "£": "GBP",
  "€": "EUR",
  $: "USD",
};

/** Longer words first, so `руб` is not read as `р` followed by letters. */
export const CURRENCY_TOKEN = "£|₽|€|\\$|евро|руб|дин|[A-Za-z]{3}|р";

const ISO_CURRENCIES: ReadonlySet<string> = new Set(Intl.supportedValuesOf("currency"));

/** True for an ISO 4217 code the runtime knows. `BUS` or `BAR` in a note is not a currency. */
export function isKnownCurrency(code: string): boolean {
  return ISO_CURRENCIES.has(code);
}

export function assertCurrency(value: string): CurrencyCode {
  if (!/^[A-Z]{3}$/.test(value)) {
    throw new LedgerError("invalid_currency", `Currency must be a 3-letter ISO code, received "${value}"`);
  }
  return value;
}

/** Minor-unit exponent. RSD, RUB, and GBP are 2. Unknown ISO codes default to 2. */
export function minorExponent(currency: CurrencyCode): number {
  const code = assertCurrency(currency);
  if (ZERO_DECIMAL.has(code)) return 0;
  if (THREE_DECIMAL.has(code)) return 3;
  return 2;
}

export function money(minor: number, currency: CurrencyCode): Money {
  assertSafeInteger(minor, "invalid_amount");
  return { minor, currency: assertCurrency(currency) };
}

/**
 * Parse a magnitude such as `1 200,50`, `4.50`, or `1200`.
 * Currency hints include ISO codes, `р`, `руб`, `дин`, `евро`, `£`, `€`, `₽`, and `$`.
 * Without a hint the decimal places come from `fallbackCurrency` (2 when it is not given).
 * The result is integer minor units. It does not round extra fractional digits.
 */
export function parseAmount(input: string, fallbackCurrency?: CurrencyCode): ParsedAmount {
  if (typeof input !== "string") {
    throw new LedgerError("invalid_amount", "Amount must be a string");
  }
  const normalized = input.replace(/[\u00A0\u202F\u2009]/g, " ").trim();
  if (normalized.length === 0) {
    throw new LedgerError("invalid_amount", "Amount is empty");
  }
  const peeled = peelCurrency(normalized);
  const hint = peeled.currency ?? fallbackCurrency;
  const exponent = hint === undefined ? 2 : minorExponent(hint);
  return {
    minor: parseNumericToMinor(peeled.numeric, exponent),
    currency: peeled.currency,
  };
}

/** Largest single amount somebody can enter. Hundreds of such amounts still add up exactly in a JavaScript number. */
export const MAX_AMOUNT_MINOR = 10_000_000_000_000;

/** For an amount on its way into the ledger. What is stored already is read whatever its size. */
export function assertEnteredMinor(minor: number): number {
  assertPositiveMinor(minor);
  if (minor > MAX_AMOUNT_MINOR) throw new LedgerError("invalid_amount", "Amount is too large");
  return minor;
}

export function assertPositiveMinor(minor: number): number {
  assertSafeInteger(minor, "invalid_amount");
  if (minor <= 0) {
    throw new LedgerError("invalid_amount", "Amount must be a positive number of minor units");
  }
  return minor;
}

function assertSafeInteger(minor: number, code: "invalid_amount" | "invalid_fx_rate"): void {
  if (typeof minor !== "number" || !Number.isSafeInteger(minor)) {
    throw new LedgerError(code, "Amount must be a safe integer");
  }
}

function peelCurrency(input: string): { numeric: string; currency: CurrencyCode | null } {
  const prefix = new RegExp(`^(${CURRENCY_TOKEN})(?=\\s|\\d)`, "iu");
  const suffix = new RegExp(`(?:\\s|(?<=\\d))(${CURRENCY_TOKEN})$`, "iu");
  let currency: CurrencyCode | null = null;
  let numeric = input;
  const leading = prefix.exec(numeric);
  if (leading !== null) {
    const token = leading[1];
    const matched = leading[0];
    if (token === undefined || matched === undefined) {
      throw new LedgerError("invalid_amount", "Amount is empty");
    }
    currency = currencyFromToken(token);
    numeric = numeric.slice(matched.length).trimStart();
  }
  const trailing = suffix.exec(numeric);
  if (trailing !== null) {
    const token = trailing[1];
    if (token === undefined) throw new LedgerError("invalid_amount", "Amount is empty");
    const next = currencyFromToken(token);
    if (currency !== null && currency !== next) {
      throw new LedgerError("invalid_amount", "Amount has two currencies");
    }
    currency = next;
    numeric = numeric.slice(0, trailing.index).trimEnd();
  }
  return { numeric, currency };
}

function currencyFromToken(token: string): CurrencyCode {
  const name = token.toLowerCase();
  const mapped = Object.hasOwn(NAMED_CURRENCIES, name) ? NAMED_CURRENCIES[name] : undefined;
  if (mapped !== undefined) return mapped;
  const code = token.toUpperCase();
  if (/^[A-Z]{3}$/.test(code) && isKnownCurrency(code)) return code;
  throw new LedgerError("invalid_currency", `Unknown currency "${token}"`);
}

function parseNumericToMinor(raw: string, exponent: number): number {
  let compact = raw.trim();
  if (compact.startsWith("+")) compact = compact.slice(1).trim();
  compact = compact.replace(/ /g, "");
  if (!/^\d[\d.,]*$/.test(compact)) {
    throw new LedgerError("invalid_amount", `Cannot parse amount "${raw}"`);
  }
  const digits = majorFractionDigits(compact, exponent);
  const minor = Number(digits);
  if (!Number.isSafeInteger(minor)) {
    throw new LedgerError("invalid_amount", "Amount is too large");
  }
  return minor;
}

function majorFractionDigits(compact: string, exponent: number): string {
  const comma = compact.lastIndexOf(",");
  const dot = compact.lastIndexOf(".");
  let major: string;
  let fraction: string;
  if (comma !== -1 && dot !== -1) {
    const decimalIndex = Math.max(comma, dot);
    const decimalChar = compact[decimalIndex];
    const grouping = decimalChar === "," ? "." : ",";
    major = compact.slice(0, decimalIndex).replaceAll(grouping, "");
    fraction = compact.slice(decimalIndex + 1);
    if (major.includes(",") || major.includes(".") || fraction.includes(",") || fraction.includes(".")) {
      throw new LedgerError("invalid_amount", `Cannot parse amount "${compact}"`);
    }
  } else if (/^[1-9]\d{0,2}([.,])\d{3}(?:\1\d{3})*$/.test(compact)) {
    // Thousands never start with a zero: `0.500` is a half.
    major = compact.replaceAll(/[.,]/g, "");
    fraction = "";
  } else if (comma !== -1 || dot !== -1) {
    const decimalIndex = Math.max(comma, dot);
    major = compact.slice(0, decimalIndex);
    fraction = compact.slice(decimalIndex + 1);
    if (major.includes(",") || major.includes(".") || fraction.includes(",") || fraction.includes(".")) {
      throw new LedgerError("invalid_amount", `Cannot parse amount "${compact}"`);
    }
  } else {
    major = compact;
    fraction = "";
  }
  if (!/^\d+$/.test(major) || (fraction.length > 0 && !/^\d+$/.test(fraction))) {
    throw new LedgerError("invalid_amount", `Cannot parse amount "${compact}"`);
  }
  if (/[1-9]/.test(fraction.slice(exponent))) {
    throw new LedgerError("invalid_amount", "Amount has more decimal places than the currency allows");
  }
  return `${major}${fraction.slice(0, exponent).padEnd(exponent, "0")}`.replace(/^0+(?=\d)/, "");
}
