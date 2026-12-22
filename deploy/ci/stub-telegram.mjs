// A stand-in for the Bot API over real HTTP, so the built application can run without reaching Telegram.
// It plays Telegram's part of a conversation: it queues what people send and press, serves it through long
// polling, and keeps every message the bot sends or edits. It also refuses what Telegram would refuse.
// `scenario.mjs` drives it.
import { once } from "node:events";
import { createServer } from "node:http";

/** An empty poll is held for this long at most, so the application never waits for a real 30-second poll. */
const EMPTY_POLL_MS = 300;
const BOT = { id: 1, is_bot: true, first_name: "mon22r", username: "mon22r_pipeline_bot" };
const BOT_MESSAGES = new Set(["sendMessage", "editMessageText"]);
const HTML_TAGS = new Set("a b blockquote code del em i ins pre s span strike strong tg-spoiler u".split(" "));

export class StubTelegram {
  username = BOT.username;
  /** Every call in order: `{ method, body }`. */
  calls = [];
  /** Calls the real Bot API would have answered with an error. */
  refusals = [];
  /** Highest offset the application asked for: every update below it is confirmed. */
  confirmed = 0;

  #queue = [];
  #delivered = [];
  #lastUpdateId = 0;
  #lastMessageId = 0;
  #server = createServer((request, response) => void this.#answer(request, response));

  /** `host` is 0.0.0.0 when the application runs in a container and calls back through the host. */
  async start(host = "127.0.0.1") {
    this.#server.listen(0, host);
    await once(this.#server, "listening");
    return this.#server.address().port;
  }

  stop() {
    this.#server.closeAllConnections();
    this.#server.close();
  }

  /** A person writes to the bot. */
  say(person, text) {
    this.#push({ message: { ...this.#message(person.id), from: { ...person, is_bot: false }, text } });
  }

  /** A person presses an inline button under one of the bot's messages. */
  press(person, message, data) {
    const press = { id: String(this.#lastUpdateId + 1), chat_instance: "1", from: { ...person, is_bot: false }, data };
    this.#push({ callback_query: { ...press, message: { ...message, from: BOT } } });
  }

  /** Queues a handled message once more, as Telegram does when its confirmation got lost. Returns the update's id. */
  deliverAgain(text) {
    const update = this.#delivered.findLast((item) => item.message?.text === text);
    if (update === undefined) throw new Error(`Nobody has sent «${text}»`);
    this.#queue.unshift(update);
    this.confirmed = 0;
    return update.update_id;
  }

  /** What the bot sent or changed in one chat since the given call, oldest first. */
  answers(chatId, since = 0) {
    return this.calls
      .slice(since)
      .filter((call) => BOT_MESSAGES.has(call.method) && call.accepted && call.body.chat_id === chatId);
  }

  get lastUpdateId() {
    return this.#lastUpdateId;
  }

  #push(update) {
    this.#lastUpdateId += 1;
    this.#queue.push({ update_id: this.#lastUpdateId, ...update });
    this.#server.emit("update");
  }

  #message(chatId) {
    this.#lastMessageId += 1;
    return {
      message_id: this.#lastMessageId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: chatId, type: "private" },
    };
  }

  async #answer(request, response) {
    const method = /\/bot[^/]+\/(\w+)/.exec(request.url ?? "")?.[1] ?? "";
    const body = await readJson(request);
    const problem = refusal(method, body);
    const call = { method, body, accepted: problem === null };
    this.calls.push(call);
    if (problem !== null) this.refusals.push(`${method}: ${problem}`);
    const result = problem === null ? await this.#result(call) : undefined;
    response.writeHead(problem === null ? 200 : 400, { "content-type": "application/json" });
    response.end(
      JSON.stringify(
        problem === null
          ? { ok: true, result }
          : { ok: false, error_code: 400, description: `Bad Request: ${problem}` },
      ),
    );
  }

  async #result(call) {
    const { method, body } = call;
    if (method === "getMe") return BOT;
    if (method === "getUpdates") return this.#updates(body);
    if (BOT_MESSAGES.has(method) || method === "sendDocument") {
      const message = { ...this.#message(body.chat_id), text: body.text };
      if (method === "editMessageText") message.message_id = body.message_id;
      call.message = message;
      return message;
    }
    return true;
  }

  async #updates({ offset = 0, timeout = 0 }) {
    // An offset confirms everything below it, exactly as Telegram does.
    this.confirmed = Math.max(this.confirmed, offset);
    this.#queue = this.#queue.filter((update) => update.update_id >= offset);
    if (this.#queue.length === 0 && timeout > 0) {
      await once(this.#server, "update", { signal: AbortSignal.timeout(EMPTY_POLL_MS) }).catch(() => undefined);
    }
    for (const update of this.#queue) if (!this.#delivered.includes(update)) this.#delivered.push(update);
    return [...this.#queue];
  }
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    return {};
  }
}

/** Why Telegram would answer 400, or null. Only the mistakes a message built from ledger data can make. */
function refusal(method, body) {
  if (!BOT_MESSAGES.has(method)) return null;
  const text = typeof body.text === "string" ? body.text : "";
  if (text.trim() === "") return "message text is empty";
  if (text.length > 4096) return "message is too long";
  if (body.parse_mode === "HTML" && !isBalanced(text)) return `can't parse entities in «${text}»`;
  for (const button of (body.reply_markup?.inline_keyboard ?? []).flat()) {
    if (!button.text) return "button text is empty";
    if (button.callback_data !== undefined) {
      const bytes = Buffer.byteLength(button.callback_data);
      if (bytes < 1 || bytes > 64) return `callback data of «${button.text}» takes ${bytes} bytes`;
    }
  }
  return null;
}

function isBalanced(html) {
  const open = [];
  for (const [, tag] of html.matchAll(/<([^>]*)>?/g)) {
    const [, closing, name = ""] = /^(\/?)([a-z-]*)/.exec(tag) ?? [];
    if (!HTML_TAGS.has(name)) return false;
    if (closing === "") open.push(name);
    else if (open.pop() !== name) return false;
  }
  return open.length === 0;
}
