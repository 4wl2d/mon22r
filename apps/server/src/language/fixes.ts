import type { Correction } from "../intents.js";
import { chooseAmount, minorOf, scanAmounts } from "./amounts.js";
import { CHANGE, dropDenied, firstSaid, isOldValue, leads, readChange, secondNumber } from "./corrections.js";
import { currencyWord } from "./currencies.js";
import { dayAt } from "./dates.js";
import type { Decimal } from "./decimals.js";
import { changesWhatIsThere, differenceIn, EXTRA, pointsAtLatest } from "./differences.js";
import type { Line } from "./entries.js";
import { stemOf } from "./forms.js";
import { thingsIn } from "./goods.js";
import { affirmedLine, mendedLine, onlyParts, partsIn } from "./mending.js";
import { openingEnd, pastSeparators, withoutStar } from "./openings.js";
import { readQuestion } from "./questions.js";
import { isRemovalOrder, removalIn, saysNotToWrite } from "./removals.js";
import { type Restated, restatedIn } from "./restated.js";
import type { Setting } from "./setting.js";
import { readBalance, readLimit, readSchedule } from "./standing.js";
import { findPhrase, joinTokens, LONGEST_ENTRY, type Token, tokenize } from "./tokens.js";
import { readTransfer } from "./transfers.js";
import { CONJUNCTIONS, isSpendingVerb, PREPOSITIONS } from "./words.js";

/**
 * Corrections sent as an ordinary message instead of a reply: `нет, 450`, `кофе не 350, а 450`, `кофе 350 удали`.
 *
 * `fixIn` finds them by their form alone, so that none of them becomes one more entry, and `findFix` looks for the
 * entry among those just written. It takes one only when nothing else can be meant; the rest is for the person to say.
 */

const FORGOTTEN = /^(?:забыл[аи]?|еще|также)$/;
/** Words that point at an entry without naming it: `последняя запись 450`, `это было вчера`. */
const POINTS = /^(?:это|там|тут|было|был|была|были|последн|предыдущ|прошл|категори)/;
const ENTRY_WORD = /^(?:запис|трат|покупк|расход|операци|сумм)/;

/** `дата вчера`, `название чай`, `счёт наличные`: a part of an entry with what it should be. */
const LABELS: readonly (readonly [RegExp, keyof Correction])[] = [
  [/^дат[ауы]$/, "occurredAt"],
  [/^счет$/, "accountId"],
  [/^(?:назван|описан|комментар|заметк|примечан)/, "note"],
];

type Said =
  /** `кофе 350, ой, отмени`: the line takes itself back. */
  | { readonly type: "nothing" }
  /** `такси 800 картой, точнее 2`: it corrects itself, and it is not clear how. */
  | { readonly type: "unclear" }
  /** `ошибка`, `всё наличными`: about something written before, without saying which entry or what is wrong. */
  | { readonly type: "which" }
  /** The message corrects itself or only begins like a correction: these words are what it says. */
  | { readonly type: "itself"; readonly tokens: readonly Token[] }
  /** An earlier entry should go. */
  | { readonly type: "remove"; readonly about: readonly Token[] }
  /** `нет, с карты на наличные 6000` is whole, and may be meant instead of the entry before it or besides it. */
  | { readonly type: "whole"; readonly tokens: readonly Token[] }
  /** The same words would change it as a reply. `opened` when they follow `нет`, `ой`. */
  | {
      readonly type: "change";
      readonly tokens: readonly Token[];
      readonly about: readonly Token[];
      readonly opened: boolean;
      /** `кофе 450 вместо 350` may be a discount as well: a correction only when such an entry was just written. */
      readonly unsure?: true | Restated;
      /** What the line says when it turns out to be an entry of its own. */
      readonly whole?: readonly Token[];
    };

/** What a line without a reply says about an earlier one. Null for a line that stands on its own. */
function fixIn(tokens: readonly Token[], setting: Setting): Said | null {
  if (tokens.length > LONGEST_ENTRY) return null;
  // `#кафе`, and nothing else.
  if (tokens.length > 0 && tokens.every(({ kind }) => kind === "tag")) {
    return { type: "change", tokens, about: [], opened: false };
  }
  const starred = withoutStar(tokens);
  if (starred !== null) return openedIn(starred, 0, true, setting);
  if (takesItselfBack(tokens, setting)) return { type: "nothing" };
  const closing = closingStart(tokens, setting);
  if (closing !== -1) return openedIn(tokens.slice(0, closing), 0, true, setting);
  const mended = mendedLine(tokens, setting);
  if (mended === "unclear") return { type: "unclear" };
  // `нет, 350, точнее 450` corrects an earlier entry too.
  if (mended !== null) return fixIn(mended, setting) ?? { type: "itself", tokens: mended };
  const affirmed = affirmedLine(tokens, setting);
  // `кофе 350, хотя обычно 400` tells no other price.
  if (affirmed === "unclear" || (tokens[0]?.key === "хотя" && openingEnd(tokens, 0, setting) === 0))
    return { type: "unclear" };
  if (affirmed !== null) {
    return { type: "change", tokens: affirmed, about: [], opened: false, unsure: true, whole: affirmed };
  }
  if (saysWrong(tokens) || isAboutAll(tokens, setting)) return { type: "which" };
  const start = openingEnd(tokens, 0, setting);
  // `ой`, `хотя нет`, `прости, не то`, while `стоп` alone is about the bot.
  if (start === tokens.length && start > 0 && tokens[0]?.key !== "стоп") return { type: "which" };
  return openedIn(tokens, start, start > 0, setting);
}

function openedIn(tokens: readonly Token[], start: number, opened: boolean, setting: Setting): Said | null {
  const rest = tokens.slice(start);
  if (!rest.some((token) => token.kind === "word" || token.kind === "number")) return null;
  if (opened && isForgotten(rest)) return { type: "itself", tokens: rest };
  const said = saidIn(rest, opened, setting);
  // Most lines end here, before the slower checks.
  if (said === null && !opened) return null;
  // `ой, была у врача 6000` may be a purchase of its own.
  if (opened && isPriced(rest, setting) && tellsWhere(rest, setting)) return { type: "whole", tokens: rest };
  if (setsSomething(rest, setting)) return opened ? { type: "itself", tokens: rest } : null;
  // `увеличь лимит на кафе на 5000, такси 700`.
  if (said?.type === "change" && startsWithLimit(rest)) return opened ? { type: "itself", tokens: rest } : null;
  if (said?.type !== "change" || said.tokens !== rest || !isMoveOfMoney(rest, setting)) return said;
  return opened ? { type: "whole", tokens: rest } : null;
}

function startsWithLimit(tokens: readonly Token[]): boolean {
  const end = tokens.findIndex(({ key }) => /^[,.;]$/.test(key));
  return tokens.slice(0, end === -1 ? 0 : end).some(({ key }) => /^(?:лимит|бюджет)[ауы]?$/.test(key));
}

function saidIn(tokens: readonly Token[], opened: boolean, setting: Setting): Said | null {
  const change = { type: "change", tokens, about: [], opened } as const;
  if (isContrast(tokens, setting)) {
    // `лимит на еду не 30000, а 35000` says the whole of it.
    const settled = dropDenied(tokens, setting);
    return setsSomething(settled, setting) ? { type: "itself", tokens: settled } : change;
  }
  const removal = removedIn(tokens, setting);
  if (removal !== null) return { type: "remove", about: removal };
  const difference = differenceIn(tokens, setting);
  if (difference !== null && (difference.target.length > 0 || changesWhatIsThere(difference.said))) {
    if (difference.target.some(({ key }) => /^(?:лимит|бюджет|план)/.test(key))) return null;
    return { ...change, tokens: difference.said, about: pointsAtLatest(difference.target) ? [] : difference.target };
  }
  if (opened) return firstSaid(tokens) === -1 ? null : change;
  if (isOrder(tokens) || pointsAtPart(tokens, setting) || secondNumber(tokens) !== -1) return change;
  const instead = insteadOf(tokens);
  if (instead === null) return otherName(tokens, setting);
  return instead === "named" ? { ...change, unsure: true } : change;
}

/** `чай 350, а не кофе`: another name for an entry that was just written, and a purchase of its own without one. */
function otherName(tokens: readonly Token[], setting: Setting): Said | null {
  const not = findPhrase(tokens, ["не"]);
  const [previous, denied] = [tokens[not - 1]?.key ?? "", tokens.slice(not + 1)];
  const isName = denied.length > 0 && denied.every(({ kind }) => kind === "word");
  if (not < 2 || !/^[а,]$/.test(previous) || !isName) return null;
  if (scanAmounts(tokens.slice(0, not), setting.held).length !== 1) return null;
  const end = tokens[not - 2]?.key === "," ? not - 2 : not - 1;
  const whole = previous === "а" ? { whole: tokens.slice(0, end) } : {};
  return { type: "change", tokens, about: [], opened: false, unsure: true, ...whole };
}

/** The tokens to read in place of these, `earlier` for a line that corrects another entry, null for any other line. */
export function correctedLine(tokens: readonly Token[], setting: Setting): readonly Token[] | "earlier" | null {
  const said = fixIn(tokens, setting);
  if (said === null) return null;
  if (said.type === "change" && said.unsure !== undefined) return said.whole ?? null;
  return said.type === "itself" ? said.tokens : "earlier";
}

/** `ой, забыл кофе 350`, `нет, ещё такси 500`: an entry that is not there yet. */
function isForgotten(tokens: readonly Token[]): boolean {
  return FORGOTTEN.test(tokens.find((token) => !CONJUNCTIONS.has(token.key))?.key ?? "");
}

/** A question, or a setting: `нет, лимит на еду 35000` only has to be said again. */
function setsSomething(tokens: readonly Token[], setting: Setting): boolean {
  const line: Line = { tokens, tag: null, around: {} };
  return [readQuestion, readLimit, readSchedule, readBalance].some((read) => {
    const reading = read(line, setting);
    // `поменяй лимит на кафе` lacks its amount.
    return reading !== null && (reading.type !== "unclear" || reading.reason === "no_amount");
  });
}

/** What `кофе 350 удали`, `удали кофе`, `не купил кофе 350` and `этого не было` say about the entry that should go. */
function removedIn(tokens: readonly Token[], setting: Setting): readonly Token[] | null {
  const removal = removalIn(tokens);
  if (removal === null || removal.rest.filter(({ kind }) => kind === "number").length > 1) return null;
  const { rest, opening, closing } = removal;
  if (rest.length === 0) return isAboutOne(tokens) ? rest : tokens;
  // `не ел, купил шоколад 90`.
  if (rest.some(({ key }) => isSpendingVerb(key))) return null;
  const denied = tokens[findPhrase(tokens, ["не"]) + 1]?.key ?? "";
  if (opening === "не" && !/^(?:было|надо|нужно)$/.test(denied)) return rest;
  if (opening !== null && isRemovalOrder(opening)) return rest;
  // `хлеб 90, молока не было` is a purchase, `кофе 350 вчера` is an entry, and `повтор` at the end may ask for one more.
  const number = rest.findIndex(({ kind }) => kind === "number");
  const isWhole = number < 1 || onlyParts(rest.slice(number), setting) !== null;
  return closing !== null && closing !== "повтор" && isWhole ? rest : null;
}

/** `кофе 350, не записывай`, `кофе 350, ой, отмени`, while `кофе 350, отмени` may be about an entry made before. */
function takesItselfBack(tokens: readonly Token[], setting: Setting): boolean {
  const written = scanAmounts(tokens, setting.held).at(-1)?.end ?? tokens.length;
  const closing = closingStart(tokens, setting);
  // `кофе 350, хотя нет`.
  if (closing !== -1 && tokens.slice(closing).some(({ key }) => /^(?:нет|неа|стоп)$/.test(key))) return true;
  return tokens.slice(written).some((_, offset) => {
    const start = pastSeparators(tokens, written + offset);
    const order = tokens.slice(openingEnd(tokens, start, setting));
    const isBack = order.length < tokens.length - start || saysNotToWrite(order);
    return isBack && removalIn(order)?.rest.length === 0;
  });
}

/** `360, ошиблась`, `кофе 360 точнее`: where the words that take something back end the line, or -1. */
function closingStart(tokens: readonly Token[], setting: Setting): number {
  const end = scanAmounts(tokens, setting.held).at(-1)?.end ?? tokens.length;
  const start = pastSeparators(tokens, end);
  return start < tokens.length && openingEnd(tokens, start, setting) === tokens.length ? end : -1;
}

const WRONG =
  /^(?:ошиб(?:ка|очка|ся|л[аи]сь)|опечат(?:ка|ался|алась)|не(?:правильн|верн|т[ао]?$|так).*|(?:пере|на)путал[аи]?)$/;
/** What of an entry may be wrong. */
const PART_OF_ENTRY =
  /^(?:это|тут|там|здесь|был[аои]?|в|во|с|со|и|а|ой|упс|блин|сумм\S+|цен\S+|дат\S+|день|дне|числ\S+|счет\S*|категори\S+|назван\S+|запис\S+)$/;

/** `ошибка`, `не та сумма`, `неверная дата`: says that something is wrong, and not what it should be. */
function saysWrong(tokens: readonly Token[]): boolean {
  const words = tokens.filter(({ kind }) => kind !== "mark");
  const not = findPhrase(words, ["не"]);
  const isNot = not !== -1 && /^(?:то|та|тот|те|так|такая|такой|такое)$/.test(words[not + 1]?.key ?? "");
  const said = isNot ? [...words.slice(0, not), ...words.slice(not + 2)] : words;
  const isWrong = isNot || said.some(({ key }) => WRONG.test(key));
  return isWrong && said.every(({ key }) => WRONG.test(key) || PART_OF_ENTRY.test(key));
}

/** `всё наличными`, `обе записи вчера`: several entries at once, never something called `всё`. */
function isAboutAll(tokens: readonly Token[], setting: Setting): boolean {
  const words = tokens.filter(({ key, kind }) => kind !== "mark" && !/^(?:а|и|это|был[аои]?)$/.test(key));
  if (!/^(?:все|всю|оба|обе|эти)$/.test(words[0]?.key ?? "")) return false;
  const said = words.slice(1).filter(({ key }) => !ENTRY_WORD.test(key) && !/^(?:все|эти)$/.test(key));
  return said.length > 0 && onlyParts(said, setting)?.includes("amount") === false;
}

/**
 * `удали`, `этого не было`. Without a reply `удали всё` asks for more than one entry, and a bare `не покупал` may be
 * about anything: the words themselves are then looked for among the names, and nothing is called so.
 */
function isAboutOne(tokens: readonly Token[]): boolean {
  if (tokens.some(({ key }) => /^(?:все|всю|всех)$/.test(key))) return false;
  const denied = tokens[findPhrase(tokens, ["не"]) + 1]?.key ?? "";
  const isPast = findPhrase(tokens, ["не"]) !== -1 && /л[аои]?$/.test(denied);
  const points = (key: string) => /^(?:эт|тако|его$|ее$|их$)/.test(key) || ENTRY_WORD.test(key);
  return !isPast || tokens.some(({ key }) => key !== denied && points(key));
}

/** `не 350, а 450`, `кофе не 350`, `не кофе, а чай`, `чай, а не кофе`, `кафе, не продукты`. */
function isContrast(tokens: readonly Token[], setting: Setting): boolean {
  // `это не кофе, а чай`.
  const start = tokens.findIndex(({ key }) => !/^(?:это|там|тут|был[аои]?)$/.test(key));
  if (start > 0 && tokens[start]?.key === "не") return isContrast(tokens.slice(start), setting);
  const not = findPhrase(tokens, ["не"]);
  const [previous, next] = [tokens[not - 1], tokens[not + 1]];
  if (not === -1 || next === undefined || isSpendingVerb(next.key)) return false;
  if (next.kind === "number") return true;
  const denied = deniedAt(tokens, not + 1);
  const isKnown = isOldValue(denied, setting) || dayAt(denied, 0, setting.today) !== null;
  const after = tokens.slice(not + 1 + denied.length).filter((token) => token.key !== ",");
  if (not === 0) return after.length > 0 && (after[0]?.key === "а" || isKnown);
  if (tokens.some((token) => token.kind === "number")) return false;
  // `кофе не вчера, а позавчера`.
  if (after.length > 0) return after[0]?.key === "а" && after.length > 1 && isKnown;
  return previous?.key === "а" || (previous?.key === "," && isKnown && isOldValue(tokens.slice(0, not - 1), setting));
}

/** What stands after `не` up to a comma or `а`, without its preposition. */
function deniedAt(tokens: readonly Token[], start: number): readonly Token[] {
  const end = tokens.findIndex((token, index) => index > start && (token.key === "," || token.key === "а"));
  return tokens.slice(start, end === -1 ? tokens.length : end);
}

/**
 * `исправь на 450`, `поменяй категорию на кафе`, `замени кофе на чай`. `замени масло 3000` is a purchase, and
 * `перенеси 5000 на наличные` moves money.
 */
function isOrder(tokens: readonly Token[]): boolean {
  const key = (tokens[0]?.key ?? "").replace(/те$/, "");
  if (/^(?:исправь|измени|назови|увеличь|уменьши|прибавь|отними|вычти|убавь|раздели|подели|умножь)$/.test(key))
    return true;
  if (!CHANGE.test(key)) return false;
  const isNamed = tokens.some((token) => token.kind === "word" && !leads(token) && !PREPOSITIONS.has(token.key));
  const number = tokens.findIndex((token) => token.kind === "number");
  if (number !== -1) return !isNamed || tokens[number - 1]?.key === "на";
  return !isNamed || tokens.some((token) => /^(?:на|в|во)$/.test(token.key));
}

/** `это было вчера`, `там было 450`, `последняя запись 450`: a part of an entry is said and nothing is named. */
function pointsAtPart(tokens: readonly Token[], setting: Setting): boolean {
  const first = tokens.find((token) => !/^(?:в|во|у|для)$/.test(token.key));
  const label = LABELS.find(([word]) => word.test(first?.key ?? ""));
  if (label !== undefined) {
    const { amountMinor, [label[1]]: value } = readChange(joinTokens(tokens), setting) ?? {};
    return value !== undefined && amountMinor === undefined;
  }
  if (first === undefined || !POINTS.test(first.key)) return false;
  const change = readChange(joinTokens(withoutPointer(tokens)), setting);
  if (change === null || change.unclear !== undefined || change.note !== undefined) return false;
  const { amountMinor, occurredAt, accountId, ...others } = change;
  if (amountMinor !== undefined && tellsWhere(tokens, setting)) return false;
  // `был в кафе 900` and `это возврат 350` are entries.
  const said = [amountMinor, occurredAt, accountId].some((value) => value !== undefined);
  const files = Object.values(others).some((value) => value !== undefined);
  return files ? amountMinor === undefined : said;
}

/** What follows a preposition and is no place: `там в чеке 450`, `было у нас 450`, `450 с чаевыми`. */
const NO_PLACE =
  /^(?:меня|нас|не[мйе]|них|эт\S+|то[мтй]|чек\S*|счет\S*|сумм\S*|цел\S*|общ\S*|средн\S*|район\S*|скидк\S*)$/;

/** `была у врача`, `это в лидле`, `были с детьми в кино`: where somebody was, which is no word about an entry. */
function tellsWhere(tokens: readonly Token[], setting: Setting): boolean {
  const lead = tokens.some(({ key }) => /^был[аи]?$/.test(key)) ? /^(?:во?|у|ко?|со?)$/ : /^(?:во?|у)$/;
  const parts = partsIn(tokens, setting);
  return tokens.some(({ key }, index) => {
    const next = tokens[index + 1];
    if (!lead.test(key) || next?.kind !== "word" || parts.some(({ start, end }) => index >= start && index < end))
      return false;
    return ![NO_PLACE, EXTRA, ENTRY_WORD, POINTS].some((word) => word.test(next.key)) && currencyWord(next) === null;
  });
}

function isPriced(tokens: readonly Token[], setting: Setting): boolean {
  return scanAmounts(tokens, setting.held).length > 0;
}

function withoutPointer(tokens: readonly Token[]): readonly Token[] {
  const isPointer = (token: Token | undefined) =>
    /^(?:последн|предыдущ|прошл)/.test(token?.key ?? "") || ENTRY_WORD.test(token?.key ?? "");
  return tokens.filter(
    (token, index) => !isPointer(token) && !(/^(?:в|во|у|для)$/.test(token.key) && isPointer(tokens[index + 1])),
  );
}

/** `450 вместо 350`, and `named` for `кофе 450 вместо 350`. */
function insteadOf(tokens: readonly Token[]): "bare" | "named" | null {
  const instead = findPhrase(tokens, ["вместо"]);
  const isPrice = tokens[instead + 1]?.kind === "number";
  if (instead < 1 || !isPrice || !tokens.slice(0, instead).some(({ kind }) => kind === "number")) return null;
  const change = tokens.slice(0, instead).filter((token) => token.kind === "word" && !leads(token));
  return change.every((token) => PREPOSITIONS.has(token.key)) ? "bare" : "named";
}

/** `поменяй 100 евро на динары`. */
function isMoveOfMoney(tokens: readonly Token[], setting: Setting): boolean {
  return readTransfer({ tokens, tag: null, around: {} }, setting)?.type === "transfer";
}

/** An entry of this chat that a message may be about. */
export type RecentEntry = {
  readonly id: string;
  readonly note: string;
  /** Null while the bot still waits for the sum. */
  readonly amountMinor: number | null;
  readonly currency: string;
  /** Two sums in different currencies: a bare number does not say which. */
  readonly isExchange: boolean;
  /** An income or a refund. */
  readonly hasCome?: boolean;
};

export type Fix =
  | { readonly type: "found"; readonly id: string; readonly correction: Correction }
  /** The message took back what it said itself. */
  | { readonly type: "nothing" }
  /** `line` is what to send when it was meant as a new entry. */
  | { readonly type: "unknown"; readonly line: string | null };

/**
 * The entry a message corrects, and how. `recent` holds what this person has just written or changed here, message by
 * message with the latest last, and null for anything that is no entry. An entry that is named, or whose old sum is
 * said, may be any of them, but only one; otherwise it is the latest, when that message has one entry. Null for a
 * message that corrects nothing.
 */
export function findFix(
  text: string,
  recent: readonly (readonly (RecentEntry | null)[])[],
  settingIn: (currency?: string) => Setting,
): Fix | null {
  const setting = settingIn();
  const tokens = tokenize(text);
  const said = fixIn(tokens, setting) ?? againIn(tokens, setting);
  if (said === null || said.type === "itself" || said.type === "unclear") return null;
  if (said.type === "nothing") return said;
  if (said.type === "which") return UNKNOWN;
  const group = recent.at(-1) ?? [];
  const latest = group.length === 1 ? (group[0] ?? null) : null;
  const known = new Map(recent.flat().flatMap((entry) => (entry === null ? [] : [[entry.id, entry] as const])));
  const named = (about: Pointer) => [...known.values()].filter((entry) => isMeant(entry, about));
  const find = (about: Pointer): RecentEntry | null => {
    if (about.name.length === 0 && about.was === null) return latest;
    const [only, other] = named(about);
    return only !== undefined && other === undefined ? only : null;
  };
  if (said.type === "whole") return { type: "unknown", line: joinTokens(said.tokens) };
  if (said.type === "remove") {
    const entry = find(pointerIn(said.about, setting));
    return entry === null ? UNKNOWN : { type: "found", id: entry.id, correction: { remove: true } };
  }
  const words = joinTokens(withoutPointer(said.tokens));
  const draft = readChange(words, setting);
  const { note, ...parts } = draft ?? {};
  const isNamed = Object.values(parts).some((value) => value !== undefined);
  const denied = oldValue(said.tokens, setting);
  const { name, was } = pointerIn(said.about, setting);
  const old = said.about.length > 0 ? name : keysOf(denied.name);
  // `ой, кофе 450` names the entry, and `не кофе, а чай 450` has a new name for it.
  const isNew = old.length > 0 || !isNamed || (typeof said.unsure === "object" && said.unsure.renames === true);
  const pointer = { name: isNew || note === undefined ? old : keysOf(tokenize(note)), was: was ?? denied.was };
  const entry = find(pointer);
  const failed: Fix | null =
    said.unsure === undefined
      ? { type: "unknown", line: entryLine(said, note, parts) }
      : // `оказалось 450` is about something when there is anything to be about.
        said.unsure !== true && said.unsure.came !== true && named(pointer).length > 0
        ? { type: "unknown", line: said.unsure.line }
        : null;
  if (entry === null) return failed;
  const { note: renamed, ...rest } = readChange(words, settingIn(entry.currency)) ?? {};
  // `увеличь на 10%`: the answer asks for the whole sum.
  if (rest.unclear === "sum_needed") return { type: "found", id: entry.id, correction: rest };
  if (!isCertain(rest, entry) || (typeof said.unsure === "object" && !isLikely(rest, entry, said.unsure)))
    return failed;
  const isRename = isNew && renamed !== undefined && said.about.length === 0;
  // `нет, чай` is another name when it is one; `нет, всё сложно` is not.
  if (isRename && old.length === 0 && thingsIn(keysOf(tokenize(renamed))).length === 0) return failed;
  if (!isRename && !Object.values(rest).some((value) => value !== undefined)) return failed;
  return { type: "found", id: entry.id, correction: isRename ? { ...rest, note: renamed } : rest };
}

const UNKNOWN: Fix = { type: "unknown", line: null };

function againIn(tokens: readonly Token[], setting: Setting): Said | null {
  const unsure = tokens.length > LONGEST_ENTRY ? null : restatedIn(tokens, setting);
  return unsure === null ? null : { type: "change", tokens: unsure.tokens, about: unsure.about, opened: false, unsure };
}

/** `с чаевыми 400` after `кофе 350`, but not after `обед 900`, and `вышло 450` after no salary. */
function isLikely({ amountMinor }: Correction, entry: RecentEntry, { sum, came }: Restated): boolean {
  if (came === true && entry.hasCome !== true) return false;
  if (amountMinor === undefined || entry.amountMinor === null) return true;
  const least = sum === "more" ? entry.amountMinor + 1 : entry.amountMinor / MOST_TIMES;
  const most = sum === "less" ? entry.amountMinor - 1 : entry.amountMinor * MOST_TIMES;
  return sum === "same" ? amountMinor === entry.amountMinor : amountMinor >= least && amountMinor <= most;
}
/** A price told anew differs from the one before by less than this many times. */
const MOST_TIMES = 5;

/** A currency alone, and one sum of an exchange, need the entry itself to answer to. */
function isCertain(change: Correction, entry: RecentEntry): boolean {
  if (change.unclear !== undefined) return false;
  const isSum = change.amountMinor !== undefined || change.addMinor !== undefined;
  return isSum ? !entry.isExchange || change.currency !== undefined : change.currency === undefined;
}

/** `ой, кофе 450` may be a purchase of its own. */
function entryLine(
  said: Extract<Said, { type: "change" }>,
  note: string | undefined,
  parts: Correction,
): string | null {
  const isEntry = said.opened && note !== undefined && parts.amountMinor !== undefined;
  return isEntry ? joinTokens(said.tokens) : null;
}

/** What is said about an entry to tell it from the others. */
type Pointer = { readonly name: readonly string[]; readonly was: Decimal | null };

function isMeant(entry: RecentEntry, { name, was }: Pointer): boolean {
  if (was !== null && minorOf(was, null, entry.currency) !== entry.amountMinor) return false;
  const [said, own] = [name, keysOf(tokenize(entry.note))].map((keys) => ` ${keys.map(stemOf).join(" ")} `);
  return name.length === 0 || (own ?? "").includes(said ?? "");
}

function keysOf(tokens: readonly Token[]): readonly string[] {
  return tokens.filter((token) => token.kind === "word").map((token) => token.key);
}

/** `кофе 350` in `кофе 350 удали`. */
function pointerIn(tokens: readonly Token[], setting: Setting): Pointer {
  const choice = chooseAmount(tokens, scanAmounts(tokens, setting.held));
  if (choice.type !== "amount") return { name: keysOf(tokens), was: null };
  const { start, end, value } = choice.candidate;
  return { name: keysOf([...tokens.slice(0, start), ...tokens.slice(end)]), was: value };
}

/** What stands for the old value, and nothing when only the new one is said. */
function oldTokens(tokens: readonly Token[]): readonly Token[] {
  const second = secondNumber(tokens);
  // `с 350 на 450`, `не 350 450`.
  if (second !== -1)
    return tokens.slice(
      tokens.findIndex(({ kind }) => kind === "number"),
      second,
    );
  const denial = Math.max(findPhrase(tokens, ["не"]), findPhrase(tokens, ["вместо"]));
  if (denial !== -1) return deniedAt(tokens, denial + 1);
  if (!CHANGE.test(tokens[0]?.key ?? "")) return [];
  const to = tokens.findIndex(({ key }) => /^(?:на|в|во)$/.test(key));
  return tokens.slice(1, Math.max(to, 1)).filter((token) => !leads(token));
}

/** The old sum or name in `не 350, а 450`, `450 вместо 350`, `с 350 на 450`, `не кофе, а чай`, `замени кофе на чай`. */
function oldValue(tokens: readonly Token[], setting: Setting): { name: readonly Token[]; was: Decimal | null } {
  const old = oldTokens(tokens);
  const [price] = scanAmounts(old, setting.held);
  if (price?.start === 0) return { name: [], was: price.value };
  const isPart = old.length === 0 || isPartOfEntry(old, setting);
  return { name: isPart ? [] : old, was: null };
}

/** `не с карты`, `не вчера`, `не кафе`: these say nothing about which entry it is. */
function isPartOfEntry(tokens: readonly Token[], setting: Setting): boolean {
  const { note } = readChange(joinTokens(tokens), setting) ?? {};
  return note === undefined;
}

/** A message without `нет,`, `ой,` before what it says. */
export function withoutOpening(text: string, setting: Setting): string {
  const typed = tokenize(text);
  const tokens = withoutStar(typed) ?? typed;
  const start = tokens.length > LONGEST_ENTRY ? 0 : openingEnd(tokens, 0, setting);
  return start === 0 && tokens === typed ? text : joinTokens(tokens.slice(start));
}
