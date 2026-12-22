import { deleteTransaction, listTransactions } from "@mon22r/db";
import { Api } from "grammy";
import { describe, expect, it } from "vitest";
import { correctEntry } from "../src/entries.js";
import { createAnnouncer } from "../src/sharing.js";
import { messagesShowing } from "../src/shown.js";
import { now, OWNER, open } from "./chat.js";
import { recordingLogger, TEST_TOKEN } from "./helpers.js";

type Reply = { readonly retryAfter: number } | { readonly code: number } | "ok";

/** The owner's ledger with a confirmed entry, and an announcer whose edits are answered with `replies` in turn. */
async function announcer(replies: Reply[]) {
  const { db, user, chat } = open();
  await chat.say("кофе 350");
  const actor = { telegramId: OWNER, role: "owner" as const, user };
  const [coffee] = listTransactions(db, user.id);
  const [entry] = messagesShowing(db, actor, [coffee?.id ?? ""]);
  if (entry === undefined) throw new Error("nothing shows the entry");
  const edits: string[] = [];
  const pauses: number[] = [];
  const during: (() => void)[] = [];
  const api = new Api(TEST_TOKEN);
  api.config.use(async (_prev, _method, payload) => {
    const reply = replies.shift() ?? "ok";
    edits.push((payload as { text: string }).text);
    if (reply === "ok") return { ok: true, result: true } as never;
    const isFlood = "retryAfter" in reply;
    return {
      ok: false,
      error_code: isFlood ? 429 : reply.code,
      description: "simulated",
      ...(isFlood ? { parameters: { retry_after: reply.retryAfter } } : {}),
    } as never;
  });
  const announce = createAnnouncer({
    db,
    api,
    allowed: new Set([OWNER]),
    log: recordingLogger().log,
    now: () => now,
    sleep: async (ms) => {
      pauses.push(ms);
      during.shift()?.();
    },
  });
  const change = (patch: { readonly amountMinor: number }) => {
    const shown = messagesShowing(db, actor, [entry.entryId]);
    correctEntry(db, actor, entry.entryId, patch, now);
    announce.changed(shown);
  };
  const remove = () => {
    const shown = messagesShowing(db, actor, [entry.entryId]);
    deleteTransaction(db, user.id, entry.entryId);
    announce.changed(shown);
  };
  return { announce, change, remove, edits, pauses, during };
}

describe("messages that follow an entry", () => {
  it("do not hold up whoever changed it", async () => {
    const { change, edits, announce } = await announcer([]);
    change({ amountMinor: 45_000 });
    expect(edits).toEqual([]);
    await announce.idle();
    expect(edits).toEqual([expect.stringContaining("450")]);
  });

  it("show the latest state after a delay, whatever was to be shown before it", async () => {
    const { change, remove, edits, pauses, during, announce } = await announcer([{ retryAfter: 2 }]);
    during.push(() => change({ amountMinor: 50_000 }));
    change({ amountMinor: 45_000 });
    await announce.idle();
    expect(pauses).toEqual([2000]);
    expect(edits.at(-1)).toContain("500");
    during.push(remove);
    change({ amountMinor: 60_000 });
    remove();
    await announce.idle();
    expect(edits.at(-1)).toContain("Запись отменена");
  });

  it("are redrawn once for several changes in a row", async () => {
    const { change, edits, announce } = await announcer([]);
    for (const amountMinor of [40_000, 41_000, 42_000]) change({ amountMinor });
    await announce.idle();
    expect(edits).toHaveLength(1);
    expect(edits[0]).toContain("420");
  });

  it("are left alone when Telegram asks to wait for long or keeps refusing", async () => {
    const long = await announcer([{ retryAfter: 300 }]);
    long.change({ amountMinor: 45_000 });
    await long.announce.idle();
    expect(long.pauses).toEqual([]);
    const twice = await announcer([{ retryAfter: 1 }, { retryAfter: 1 }]);
    twice.change({ amountMinor: 45_000 });
    await twice.announce.idle();
    expect(twice.edits).toHaveLength(2);
    const gone = await announcer([{ code: 400 }]);
    gone.change({ amountMinor: 45_000 });
    await gone.announce.idle();
    expect(gone.edits).toHaveLength(1);
    const down = await announcer([{ code: 502 }, { code: 502 }, { code: 502 }]);
    down.change({ amountMinor: 45_000 });
    await down.announce.idle();
    expect(down.edits).toHaveLength(3);
  });
});
