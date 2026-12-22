import { parse, validate } from "@tma.js/init-data-node";

/** The request does not carry launch data signed for this bot, or it is too old. */
export class AccessError extends Error {
  constructor() {
    super("Нет доступа.");
    this.name = "AccessError";
  }
}

/** The Telegram account a request was signed for. */
export type LaunchUser = { readonly id: number; readonly name: string };

/** Authorization: tma <raw init data>. The signature is checked with the bot token. */
export function readLaunchUser(header: string | undefined, botToken: string): LaunchUser {
  if (header === undefined) throw new AccessError();
  const trimmed = header.trim();
  const prefix = "tma ";
  if (trimmed.length <= prefix.length || trimmed.slice(0, prefix.length).toLowerCase() !== prefix)
    throw new AccessError();
  const user = signedUser(trimmed.slice(prefix.length), botToken);
  if (user === null) throw new AccessError();
  return user;
}

function signedUser(raw: string, botToken: string): LaunchUser | null {
  try {
    validate(raw, botToken, { expiresIn: 86_400 });
    const user = parse(raw).user;
    return user === undefined || !Number.isSafeInteger(user.id) ? null : { id: user.id, name: user.first_name };
  } catch {
    return null;
  }
}

export function parseAllowedIds(value: string | undefined): ReadonlySet<number> {
  if (value === undefined) throw new Error("ALLOWED_TELEGRAM_IDS is required");
  const ids = new Set<number>();
  for (const part of value.split(",")) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    if (!/^\d+$/.test(trimmed)) throw new Error(`ALLOWED_TELEGRAM_IDS contains "${trimmed}"`);
    const id = Number(trimmed);
    if (!Number.isSafeInteger(id)) throw new Error("ALLOWED_TELEGRAM_IDS is too large");
    ids.add(id);
  }
  return ids;
}
