import { isVerb } from "./clauses.js";
import { dayAt } from "./dates.js";
import { shapeIn } from "./headings.js";
import type { Setting } from "./setting.js";
import type { Shape } from "./shapes.js";
import { cleanText, joinTokens, type Token, tokenize } from "./tokens.js";
import { PREPOSITIONS } from "./words.js";

/**
 * What stands around a line and says nothing: the full stop of `наличные 12000.`, the smile of `перекинули 5000))`, the
 * emoji of `📅 план зп 120000`. The readers expect a line to begin with its words and to end with a sum, a day or an
 * account, so it goes before any of them looks. A question mark and a colon say something and stay.
 */

type Tokens = readonly Token[];

/** The text of a message as the readers take it. */
export function plainText(text: string, setting: Setting): string {
  const lines = cleanText(text).split("\n");
  return lines.map((line) => plainLine(line, setting)).join("\n");
}

function plainLine(line: string, setting: Setting): string {
  const tokens = tokenize(line);
  // `👍`, `...`: there is nothing else.
  if (!tokens.some(says)) return line;
  let [start, end] = [0, tokens.length];
  for (let more = closing(tokens, setting); more > 0; more = closing(tokens.slice(0, end), setting)) end -= more;
  while (isOpening(tokens.slice(start, end), setting)) start += 1;
  return end - start === tokens.length ? line : joinTokens(tokens.slice(start, end));
}

function says({ kind }: Token): boolean {
  return kind !== "mark" && kind !== "emoji";
}

/** Faces, hands and ticks name nothing, unlike the cup of `☕️ 350` and the present of `🎁 3000`. */
const MOOD = /^[😀-🙏🤐-🤯🥰-🥺🫠-🫨☺☹👋-👏✌💪✅☑✔❗‼]/u;

/** How many tokens at the end say nothing. */
function closing(line: Tokens, setting: Setting): number {
  const last = line.at(-1);
  if (last?.kind === "emoji") return MOOD.test(last.text) || isDecoration(line, setting) ? 1 : 0;
  if (last?.kind !== "mark") return 0;
  if (/^[.,;!…]$/.test(last.key)) return 1;
  const count = (bracket: string) => line.filter(({ key }) => key === bracket).length;
  if (last.key !== "(" && !(last.key === ")" && count(")") > count("("))) return 0;
  // `:)`, `;-)`.
  const [eyes, nose] = [line.at(-3)?.key ?? "", line.at(-2)?.key ?? ""];
  if (last.spaced) return 1;
  return /^[:;=]$/.test(nose) ? 2 : nose === "-" && /^[:;=]$/.test(eyes) ? 3 : 1;
}

/** Whether an emoji at the end names nothing: `такси 700 🚕`, while in `такси 700, 350 ☕️` it is what 350 was for. */
function isDecoration(line: Tokens, setting: Setting): boolean {
  const parts = partsOf(line);
  const own = shapeIn(parts.at(-1) ?? "", setting);
  return !hasNumber(own) || (own.said.length > 0 && parts.some((part) => isNamed(part, setting)));
}

/** The same at the beginning: `📅 план зп 120000`, while `☕️ картой 350, такси 700` has no other name for the 350. */
function isOpening(line: Tokens, setting: Setting): boolean {
  const [first] = line;
  if (first?.kind !== "emoji") return false;
  const [own = ""] = partsOf(line);
  return MOOD.test(first.text) || !hasNumber(shapeIn(own, setting)) || isNamed(own, setting);
}

/** The entries of a line, without any emoji. */
function partsOf(line: Tokens): readonly string[] {
  const text = joinTokens(line.filter(({ kind }) => kind !== "emoji"));
  return text.split(/[,;](?: |$)/).filter((part) => part !== "");
}

function hasNumber({ amount, tokens }: Shape): boolean {
  return amount !== null || tokens.some(({ kind }) => kind === "number");
}

/** Whether something is said besides the amount, the days and the account. */
function isNamed(part: string, setting: Setting): boolean {
  const { said, payer } = shapeIn(part, setting);
  return said.some((token) => {
    const isDay = dayAt([token], 0, setting.today) !== null;
    return !isDay && !payer.includes(token) && !PREPOSITIONS.has(token.key) && !isVerb(token);
  });
}
