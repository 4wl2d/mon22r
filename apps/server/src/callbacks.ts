/**
 * What a button does. The value is the first letter of its callback data, so a letter, once released,
 * keeps its meaning: buttons stay in the chat for years.
 *
 * After the letter come the ids the action needs and, for some, one short plain argument.
 */
export const action = {
  // Setup. The currency button carries `h:EUR` and is read separately.
  keepTimeZone: "z",
  createAccounts: "y",
  skipAccounts: "n",
  // One entry: [transaction], and what else is listed.
  undo: "u",
  /** [transaction, category] */
  setCategory: "c",
  /** [transaction, account] */
  setAccount: "a",
  /** [transaction, expectation] counts an income toward an expected one. */
  closePlan: "m",
  /** [transaction, payment] counts an expense toward a regular payment that is still due. */
  countPayment: "M",
  /** [transaction] redraws the entry with its usual buttons. */
  showEntry: "v",
  /** [transaction] sends the entry as a message of its own, for lists that should stay as they are. */
  openEntry: "V",
  /** [transaction] shows everything that can be changed about the entry. */
  editEntry: "e",
  /** [transaction] argument: `expense`, `income` or `refund`. */
  setKind: "k",
  /** [transaction] argument: days back from today, `0`, `1` or `2`. */
  setDay: "d",
  /** Removes every entry of the message the button belongs to. */
  undoAll: "U",
  /** [transaction] records the same thing again, today. */
  repeat: "r",
  // Answers to a question the bot asked about a message it could not finish. The question is kept in memory.
  /** Argument `<minor>:<currency>`: the amount for a note written without one. */
  answerAmount: "q",
  /** [account] */
  answerAccount: "A",
  /** Creates the account the message needs, then finishes it. */
  createMissingAccount: "C",
  // Statement import: [preview], or [preview, account].
  commitImport: "i",
  cancelImport: "x",
  importAccount: "b",
  // Screens. Each redraws its own message.
  /** Argument `YYYY-MM`. */
  month: "t",
  /** Argument `YYYY-MM-DD`: any day of the week. */
  week: "w",
  /** Argument `YYYY-MM-DD`. */
  day: "D",
  /** Argument: how many entries to skip. */
  last: "l",
  /** Argument `YYYY-MM`. */
  plans: "p",
  /** [payment] argument `YYYY-MM`. */
  payRegular: "P",
  skipRegular: "S",
  /** [expectation] records the expected income as received today. */
  incomeArrived: "g",
  // People. The invitation's token is the argument.
  joinLedger: "j",
  declineInvite: "J",
  /** Owner: a new invitation. */
  invite: "I",
  /** [invite] */
  revokeInvite: "R",
  /** Argument: the member's Telegram ID. The first press asks, the second removes. */
  askRemoveMember: "o",
  removeMember: "O",
  askLeave: "f",
  leave: "F",
  /** No argument: the list of people. */
  people: "s",
  // Reminders. Argument: `shared`, `digest`, `off`, or the minute of the day.
  reminders: "N",
} as const;

export type Action = (typeof action)[keyof typeof action];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Marks the plain argument, which is always last. */
const ARGUMENT = "~";

/** Packs a button's data. Null when it does not fit into Telegram's 64 bytes or an id is not a UUID. */
export function callbackData(prefix: string, ids: readonly string[], argument?: string): string | null {
  const parts = [prefix];
  for (const id of ids) {
    const value = packUuid(id);
    if (value === null) return null;
    parts.push(value);
  }
  if (argument !== undefined) parts.push(`${ARGUMENT}${argument}`);
  const data = parts.join(".");
  return Buffer.byteLength(data) > 64 ? null : data;
}

export function readCallback(
  data: string,
): { readonly prefix: string; readonly ids: readonly string[]; readonly argument: string | null } | null {
  const mark = data.indexOf(`.${ARGUMENT}`);
  const argument = mark === -1 ? null : data.slice(mark + 2);
  const parts = (mark === -1 ? data : data.slice(0, mark)).split(".");
  const prefix = parts[0];
  if (prefix === undefined || prefix.length !== 1) return null;
  const ids: string[] = [];
  for (const part of parts.slice(1)) {
    const id = unpackUuid(part);
    if (id === null) return null;
    ids.push(id);
  }
  return { prefix, ids, argument };
}

function packUuid(id: string): string | null {
  if (!UUID.test(id)) return null;
  return Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url");
}

function unpackUuid(packed: string): string | null {
  const bytes = Buffer.from(packed, "base64url");
  if (bytes.length !== 16) return null;
  const hex = bytes.toString("hex");
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
