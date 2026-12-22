/** An exact decimal: `units` divided by ten to the power of `scale`. Amounts are never held as floating point. */
export type Decimal = { readonly units: bigint; readonly scale: number };

export function whole(value: number | bigint): Decimal {
  return { units: BigInt(value), scale: 0 };
}

export function add(left: Decimal, right: Decimal): Decimal {
  const scale = Math.max(left.scale, right.scale);
  return { units: widen(left, scale) + widen(right, scale), scale };
}

export function multiply(left: Decimal, right: Decimal): Decimal {
  return { units: left.units * right.units, scale: left.scale + right.scale };
}

/** Null when the quotient has more than three decimals: no currency holds it. */
export function divide(value: Decimal, by: bigint): Decimal | null {
  const units = value.units * 1000n;
  return units % by === 0n ? { units: units / by, scale: value.scale + 3 } : null;
}

export function compare(left: Decimal, right: Decimal): number {
  const scale = Math.max(left.scale, right.scale);
  const [a, b] = [widen(left, scale), widen(right, scale)];
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Integer minor units. Null when the value has more decimals than the currency, or does not fit an exact integer. */
export function toMinor(value: Decimal, exponent: number): number | null {
  const surplus = value.scale - exponent;
  let units = value.units;
  if (surplus > 0) {
    const unit = 10n ** BigInt(surplus);
    if (units % unit !== 0n) return null;
    units /= unit;
  } else {
    units = widen(value, exponent);
  }
  const minor = Number(units);
  return Number.isSafeInteger(minor) ? minor : null;
}

/** `2500`, `12.50`: as the readers take it. */
export function written({ units, scale }: Decimal): string {
  const digits = units.toString().padStart(scale + 1, "0");
  return scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/\.?0+$/, "");
}

/** Close enough to compare sizes, never to record. */
export function roughly(value: Decimal): number {
  return Number(value.units) / 10 ** value.scale;
}

/** The value of a whole number up to 9999, for dates and counts. */
export function smallWhole(value: Decimal): number | null {
  const plain = toMinor(value, 0);
  return plain !== null && plain <= 9999 ? plain : null;
}

/**
 * Reads `1200`, `12,5`, `1.200`, `1.200,50`. A separator before exactly three digits groups thousands,
 * the same way `parseAmount` reads statements; `0.500` is a half.
 */
export function parseNumeral(text: string): Decimal | null {
  if (/^\d+$/.test(text)) return whole(BigInt(text));
  if (/^[1-9]\d{0,2}(?:\.\d{3})+$|^[1-9]\d{0,2}(?:,\d{3})+$/.test(text))
    return whole(BigInt(text.replace(/[.,]/g, "")));
  const parts = /^(\d{1,3}(?:\.\d{3})+|\d{1,3}(?:,\d{3})+|\d+)([.,])(\d+)$/.exec(text);
  const [, major, mark, fraction] = parts ?? [];
  if (major === undefined || mark === undefined || fraction === undefined || major.includes(mark)) return null;
  return { units: BigInt(major.replace(/[.,]/g, "") + fraction), scale: fraction.length };
}

function widen(value: Decimal, scale: number): bigint {
  return value.units * 10n ** BigInt(scale - value.scale);
}
