import type { EntryList } from "../intents.js";
import { type Candidate, minorOf, scanAmounts } from "./amounts.js";
import { compare, whole } from "./decimals.js";
import type { Setting } from "./setting.js";
import type { Token } from "./tokens.js";

/** Which entries a question wants to see: above or below an amount, the largest, the latest, or by category. */

/** Words for the sum of many entries. `расходы 5000` is still an entry, `траты больше 5000` is not. */
export const TOTAL = /^(?:трат(?:ы|ам|ах)?|расход(?:ы|ов|ам|ах)|затраты?|доход(?:ы|ов|ам)|потрачено|поступлени[яй])$/;
export const ENTRIES = /^(?:запис(?:и|ей|ям)|операци[ийя])$/;
export const PURCHASES = /^(?:покупки|покупок|списани[яй]|возврат(?:ы|ов))$/;
/** The same about a single entry: `самая большая трата`, `трата больше 5000`. */
export const ONE_OF = /^(?:трат[ау]|расхода?|дохода?|покупк[ау]|запись|операци[юя]|списание|поступление)$/;
const CATEGORIES = /^категори(?:и|й|ям|ях)$/;

export function isTotal(key: string): boolean {
  return [TOTAL, ENTRIES, PURCHASES, ONE_OF].some((pattern) => pattern.test(key));
}

/** What to show, and the words that say nothing about it. */
type Asked<List> = { readonly list: List; readonly rest: readonly Token[] };
type Bound = {
  readonly side: "from" | "to";
  readonly strict: boolean;
  readonly item: Candidate;
  readonly start: number;
  readonly end: number;
};

const ABOVE = /^(?:больше|более|выше|свыше|дороже)$/;
const BELOW = /^(?:меньше|менее|ниже|дешевле)$/;
/** `чуть больше 300` and `не больше 30000` say how much one entry was or may be. */
const ROUGHLY = /^(?:не|чуть|немного|почти|намного|гораздо|еще)$/;

/**
 * `больше 5000`, `от 1000 до 5000`, `между 1000 и 5000`, `1000-5000`. `от`, `до` and a dash bound an amount only
 * where entries are asked for: `такси до дома 500` has none of that.
 */
export function comparisonIn(
  said: readonly Token[],
  asksForEntries: boolean,
  setting: Setting,
): Asked<Omit<EntryList, "by">> | null {
  const tokens = said.flatMap(apart);
  const amounts = scanAmounts(tokens, setting.held);
  const single = tokens.flatMap((_, index) => boundAt(tokens, index, amounts) ?? []);
  const bounds = single.length > 0 ? single : spanIn(tokens, setting);
  const isPlain = bounds.every(({ strict }) => strict);
  if (bounds.length === 0 || bounds.length > 2 || (!isPlain && !asksForEntries)) return null;
  if (bounds.some(({ start }) => ROUGHLY.test(tokens[start - 1]?.key ?? ""))) return null;
  const rest = tokens.filter((_, index) => !bounds.some(({ start, end }) => index >= start && index < end));
  const currency = bounds.find(({ item }) => item.currency !== null)?.item.currency ?? setting.bareCurrency ?? null;
  const list: { from?: number; to?: number } = {};
  for (const { side, item } of bounds) {
    const minor = minorOf(item.value, currency, undefined);
    if (minor === null || item.unknownCurrency) return null;
    list[side] = minor;
  }
  return { list: { ...list, currency, ...(isPlain ? { strict: true } : {}) }, rest };
}

/** The tokenizer keeps `1000-5000` whole. */
function apart(token: Token): readonly Token[] {
  const span = /^(\d+)-(\d+)$/.exec(token.key);
  if (span === null) return [token];
  return [span[1], "-", span[2]].map((key = "") => ({
    ...token,
    key,
    text: key,
    kind: key === "-" ? "mark" : "number",
  }));
}

function boundAt(tokens: readonly Token[], start: number, amounts: readonly Candidate[]): Bound | null {
  const key = tokens[start]?.key ?? "";
  const strict = ABOVE.test(key) || BELOW.test(key);
  if (!strict && !/^(?:от|до)$/.test(key)) return null;
  let at = start + 1;
  while (/^(?:чем|на|за|сумм[аыу]|суммой)$/.test(tokens[at]?.key ?? "")) at += 1;
  const item = amounts.find((amount) => amount.start === at);
  if (item === undefined) return null;
  return { side: BELOW.test(key) || key === "до" ? "to" : "from", strict, item, start, end: item.end };
}

/** `между 1000 и 5000`, `1000 - 5000`. */
function spanIn(tokens: readonly Token[], setting: Setting): readonly Bound[] {
  const joint = tokens.findIndex(
    ({ key }) => key === "-" || (key === "и" && tokens.some((token) => token.key === "между")),
  );
  if (joint === -1) return [];
  const [low] = scanAmounts(tokens.slice(0, joint), setting.held).filter(({ end }) => end === joint);
  const [high] = scanAmounts(tokens.slice(joint + 1), setting.held).filter(({ start }) => start === 0);
  if (low === undefined || high === undefined || compare(low.value, high.value) >= 0) return [];
  const start = tokens[low.start - 1]?.key === "между" ? low.start - 1 : low.start;
  return [
    { side: "from", strict: false, item: low, start, end: joint + 1 },
    { side: "to", strict: false, item: high, start: joint + 1, end: joint + 1 + high.end },
  ];
}

const LARGE = /^(?:крупн|крупнейш|больш|дорог|наибольш|максимальн)(?:[аы]я|[ио]е|ы[ейх]|и[йх]|[ое]й|ую)$/;
const SMALL = /^(?:маленьк|мелк|дешев|наименьш|минимальн)(?:[аы]я|[ио]е|ы[ейх]|и[йх]|[ое]й|ую)$/;
/** More than a message can list. */
const MANY = whole(100);

/** `топ 5 трат`, `самая большая трата`, `3 крупнейшие покупки`, `расходы по категориям`, `последние траты на кофе`. */
export function rankIn(tokens: readonly Token[], setting: Setting): Asked<EntryList> | null {
  const has = (pattern: RegExp) => tokens.some(({ key }) => pattern.test(key));
  // `без категории` and `из категории кафе` speak of one.
  const isByCategory = tokens.some(
    ({ key }, index) => CATEGORIES.test(key) && !/^(?:без|из|в|от|для)$/.test(tokens[index - 1]?.key ?? ""),
  );
  if (!isByCategory && !tokens.some(({ key }) => isTotal(key))) return null;
  const by = isByCategory ? "category" : orderIn(tokens, has);
  if (by === null) return null;
  const [amount, other] = scanAmounts(tokens, setting.held);
  if (other !== undefined || (amount !== undefined && !isCount(amount))) return null;
  // `самая большая трата` is one of them.
  const isOne = has(/^(?:сам(?:ый|ая|ое|ую)|последн(?:ий|яя|ее|юю))$/) || (has(ONE_OF) && !isByCategory);
  const count = amount !== undefined ? Number(amount.value.units) : isOne ? 1 : undefined;
  const rest = tokens.filter(({ key }, index) => {
    if (amount !== undefined && index >= amount.start && index < amount.end) return false;
    // The word for the entries stays: it says whether they are expenses.
    return !(
      key === "топ" ||
      CATEGORIES.test(key) ||
      /^(?:сам[ыаоу]|последн)/.test(key) ||
      LARGE.test(key) ||
      SMALL.test(key)
    );
  });
  return { list: { by, ...(count === undefined ? {} : { count }) }, rest };
}

function orderIn(tokens: readonly Token[], has: (pattern: RegExp) => boolean): EntryList["by"] | null {
  const first = tokens.find(({ kind }) => kind === "word")?.key ?? "";
  if (first === "топ") return "largest";
  const superlative = has(/^(?:сам(?:ый|ая|ое|ые|ых|ую|ой)$|крупнейш|наибольш|максимальн|наименьш|минимальн)/);
  if (superlative && has(SMALL)) return "smallest";
  if (superlative ? has(LARGE) : /^(?:крупн|больш)/.test(first) && LARGE.test(first)) return "largest";
  return has(/^последн/) ? "latest" : null;
}

function isCount({ value, currency, inWords }: Candidate): boolean {
  return currency === null && !inWords && value.scale === 0 && value.units > 0n && compare(value, MANY) <= 0;
}
