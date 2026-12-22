import {
  createInvite,
  createUser,
  deleteTransaction,
  listAccounts,
  listLedgerPeople,
  listTransactions,
  type Mon22rDb,
  openLedger,
  readInvite,
  updatePerson,
} from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { text, toast } from "../src/copy.js";
import { joinLedger } from "./api-client.js";
import { buttons, dataOf, GUEST, labels, now, OWNER, openChat, readyOwner, type Sent, textOf } from "./chat.js";
import { memoryDatabase } from "./helpers.js";

const STRANGER = 99;

/** The token a person carries when they open the link from an invitation message. */
function tokenIn(call: Sent | undefined): string {
  const token = /start=join_([\w-]{32})/.exec(decodeURIComponent(JSON.stringify(call?.payload)))?.[1];
  if (token === undefined) throw new Error("no invitation link in the message");
  return token;
}

async function shared(db: Mon22rDb = memoryDatabase()) {
  const user = readyOwner(db);
  let minutes = 0;
  const chat = openChat(db, { clock: () => new Date(now.getTime() + minutes * 60_000) });
  await chat.say("кофе 350");
  const token = tokenIn((await chat.say("/invite"))[0]);
  return {
    db,
    user,
    chat,
    token,
    pass: (count: number) => {
      minutes += count;
    },
    async join(from = GUEST) {
      const [offer] = await chat.say(`/start join_${token}`, from);
      return chat.press(`j.~${token}`, from, offer);
    },
  };
}

describe("shared ledger", () => {
  it("lets an invited person in, and both write to and see the same ledger", async () => {
    const { db, user, chat, token, join } = await shared();
    const [offer] = await chat.say(`/start join_${token}`, GUEST);
    expect(textOf(offer)).toContain("Аня");
    // Opening the link changes nothing yet.
    expect(openLedger(db, GUEST)).toBeNull();

    const joined = await join();
    expect(textOf(joined[0])).toBe(text.joined("Аня"));
    const notice = joined.find((call) => call.payload.chat_id === OWNER);
    expect(textOf(notice)).toBe(text.joinedNotice("Боря"));
    expect(openLedger(db, GUEST)).toMatchObject({ user: { id: user.id }, role: "member" });

    await chat.say("такси 900", GUEST);
    expect(listTransactions(db, user.id).map((row) => [row.description, row.createdBy])).toEqual([
      ["такси", GUEST],
      ["кофе", OWNER],
    ]);
    // Each sees what the other wrote.
    for (const reader of [OWNER, GUEST]) {
      const today = textOf((await chat.say("/today", reader))[0]);
      expect(today).toContain("кофе");
      expect(today).toContain("такси");
    }
    expect(textOf((await chat.say("/people"))[0])).toContain("Боря");
    // Invitations and links never reach the log.
    expect(JSON.stringify(chat.lines)).not.toContain(token);
  });

  it("uses an invitation up", async () => {
    const { db, chat, token, join } = await shared();
    await join();
    expect(textOf((await chat.say(`/start join_${token}`, STRANGER))[0])).toBe(text.inviteGone);
    expect(textOf((await chat.press(`j.~${token}`, STRANGER))[0])).toBe(text.inviteGone);
    expect(openLedger(db, STRANGER)).toBeNull();
    expect(textOf((await chat.say("кофе 1", STRANGER))[0])).toBe(text.denied);
    expect(textOf((await chat.say(`/start join_${token}`, GUEST))[0])).toBe(text.inviteAlready);
    expect(textOf((await chat.say(`/start join_${token}`))[0])).toBe(text.inviteOwn);
  });

  it("stops an invitation that is revoked or three days old", async () => {
    const { db, chat, token, pass } = await shared();
    const second = (await chat.say("/invite"))[0];
    const [revoked] = await chat.press(
      buttons(second).find((button) => button.callback_data?.startsWith("R."))?.callback_data ?? "",
      OWNER,
      second,
    );
    expect(textOf(revoked)).toBe(text.inviteRevoked);
    expect(textOf((await chat.say(`/start join_${tokenIn(second)}`, GUEST))[0])).toBe(text.inviteGone);
    expect(readInvite(db, token, now)?.state).toBe("open");
    pass(3 * 24 * 60 + 1);
    expect(textOf((await chat.say(`/start join_${token}`, GUEST))[0])).toBe(text.inviteGone);
  });

  it("gives a stranger nothing but the invitation", async () => {
    const { db, chat, token } = await shared();
    for (const message of ["кофе 350", "/start", "/start join_short", "/help", `join_${token}`]) {
      expect(textOf((await chat.say(message, STRANGER))[0]), message).toBe(text.denied);
    }
    const coffee = listTransactions(db, "user-a")[0]?.id ?? "";
    for (const data of ["h:EUR", "I", "s", "F", "y", `O.~${OWNER}`]) {
      expect((await chat.press(data, STRANGER)).at(-1)?.payload.text, data).toBe(toast.denied);
    }
    expect(textOf((await chat.press("j.~", STRANGER))[0])).toBe(text.inviteGone);
    expect(coffee).not.toBe("");
    expect(textOf((await chat.press("J", STRANGER))[0])).toBe(text.inviteDeclined);
    expect(openLedger(db, STRANGER)).toBeNull();
    expect(listLedgerPeople(db, "user-a")).toHaveLength(1);
  });

  it("keeps the owner's part for the owner", async () => {
    const { db, chat, join } = await shared();
    await join();
    expect(textOf((await chat.say("/invite", GUEST))[0])).toBe(text.inviteOwnerOnly);
    expect((await chat.press(`O.~${OWNER}`, GUEST)).at(-1)?.payload.text).toBe(toast.ownerOnly);
    expect(textOf((await chat.press("I", GUEST))[0])).toBe(text.inviteOwnerOnly);
    expect(listLedgerPeople(db, "user-a")).toHaveLength(2);
  });

  it("undoes only one's own latest entry, but either person can open and correct any", async () => {
    const { db, user, chat, join } = await shared();
    await join();
    await chat.say("такси 900", GUEST);
    // The owner's latest entry is the coffee, though the taxi is newer.
    expect(textOf((await chat.say("/undo"))[0])).toContain("кофе");
    expect(listTransactions(db, user.id).map((row) => row.description)).toEqual(["такси"]);
    const [list] = await chat.say("/last");
    const [taxi] = await chat.tap(list, "1");
    expect(textOf(taxi)).toContain("Боря");
    await chat.reply(taxi, "950");
    expect(listTransactions(db, user.id)[0]).toMatchObject({ amountMinor: 95_000, createdBy: GUEST });
  });

  it("keeps each person's own usual account", async () => {
    const { db, user, chat, join } = await shared();
    await join();
    const { createAccount } = await import("@mon22r/db");
    createAccount(db, user.id, { name: "Наличные", currency: "RSD" });
    await chat.say("хлеб 90 наличными", GUEST);
    await chat.say("молоко 120", GUEST);
    await chat.say("сок 200");
    const names = new Map(listAccounts(db, user.id).map((account) => [account.id, account.name]));
    const places = Object.fromEntries(
      listTransactions(db, user.id).map((row) => [row.description, names.get(row.accountId)]),
    );
    expect(places).toMatchObject({ хлеб: "Наличные", молоко: "Наличные", сок: "Дебетовая" });
  });

  it("tells a person who asked for it about the others' entries, and lets them correct one there", async () => {
    const { db, user, chat, join } = await shared();
    await join();
    expect((await chat.say("такси 900", GUEST)).some((call) => call.payload.chat_id === OWNER)).toBe(false);
    updatePerson(db, OWNER, { notifyShared: true });
    const calls = await chat.say("обед 1200", GUEST);
    const notice = calls.find((call) => call.payload.chat_id === OWNER);
    expect(textOf(notice)).toContain("обед");
    expect(textOf(notice)).toContain("Боря");
    expect(labels(notice)).toEqual(["Изменить"]);
    await chat.reply(notice, "1300");
    expect(listTransactions(db, user.id)[0]).toMatchObject({ description: "обед", amountMinor: 130_000 });
    // The notice follows the entry, whoever changes it.
    const changed = await chat.say("удали", GUEST);
    const updated = changed.filter(({ method, payload }) => method === "editMessageText" && payload.chat_id === OWNER);
    expect(updated.map(({ messageId }) => messageId)).toContain(notice?.messageId);
    for (const call of updated) expect(textOf(call)).toContain("Запись отменена");
    // Several entries come in one notice, which is about none of them in particular.
    const several = (await chat.say("вода 90\nсыр 700", GUEST)).find((call) => call.payload.chat_id === OWNER);
    expect(textOf((await chat.reply(several, "80"))[0])).toBe(text.notAnEntry);
    expect(labels(several)).toEqual(["1", "2"]);
    // One's own entries are no news.
    expect((await chat.say("сок 100")).filter((call) => call.method === "sendMessage")).toHaveLength(1);
  });

  it("does not leave a notice about an entry that was removed while it was being sent", async () => {
    const { db, user, join } = await shared();
    await join();
    updatePerson(db, OWNER, { notifyShared: true });
    let isRemoved = false;
    const chat = openChat(db, {
      from: 900,
      reject(method, payload) {
        if (method === "sendMessage" && payload.chat_id === OWNER && !isRemoved) {
          isRemoved = true;
          deleteTransaction(db, user.id, listTransactions(db, user.id)[0]?.id ?? "");
        }
        return false;
      },
    });
    const calls = (await chat.say("обед 1200", GUEST)).filter((call) => call.payload.chat_id === OWNER);
    expect(calls.map(({ method }) => method)).toEqual(["sendMessage", "editMessageText"]);
    expect(textOf(calls[1])).toContain("Запись отменена");
  });

  it("names the day of an entry as it was when the message was sent", async () => {
    const { chat, pass } = await shared();
    const [saved] = await chat.say("чай 90");
    pass(2 * 24 * 60);
    const calls = await chat.reply(saved, "95");
    const redrawn = calls.find(({ method }) => method === "editMessageText");
    expect(redrawn?.messageId).toBe(saved?.messageId);
    expect(textOf(redrawn)).not.toContain("позавчера");
    // The new message was sent two days later.
    expect(textOf(calls.find(({ method }) => method === "sendMessage"))).toContain("позавчера");
  });

  it("does not lose an entry when the other person has blocked the bot", async () => {
    const db = memoryDatabase();
    const user = readyOwner(db);
    const chat = openChat(db, { reject: (_method, payload) => payload.chat_id === OWNER });
    const { createInvite } = await import("@mon22r/db");
    const { token } = createInvite(db, user.id, OWNER, now);
    await chat.press(`j.~${token}`, GUEST);
    updatePerson(db, OWNER, { notifyShared: true });
    const answers = await chat.say("такси 900", GUEST);
    expect(textOf(answers[0])).toContain("такси");
    expect(answers.map(textOf)).not.toContain(text.failed);
    expect(chat.lines.some((line) => line.message === "notice not delivered")).toBe(true);
    // A whole number: the path of a worktree in a stack trace may hold these digits as well.
    expect(JSON.stringify(chat.lines)).not.toMatch(new RegExp(`(?<!\\d)${OWNER}(?!\\d)`));
  });

  it("lets a member leave and the owner remove one; entries stay and access ends", async () => {
    const { db, user, chat, join } = await shared();
    await join();
    await chat.say("такси 900", GUEST);
    const [people] = await chat.say("/people", GUEST);
    const [sure] = await chat.tap(people, labels(people).find((label) => /выйти/iu.test(label)) ?? "", GUEST);
    const left = await chat.press(
      buttons(sure).find((button) => button.callback_data === "F")?.callback_data ?? "",
      GUEST,
      sure,
    );
    expect(textOf(left[0])).toBe(text.left);
    expect(textOf(left.find((call) => call.payload.chat_id === OWNER))).toBe(text.leftNotice("Боря"));
    expect(textOf((await chat.say("кофе 1", GUEST))[0])).toBe(text.denied);
    expect(listTransactions(db, user.id)).toHaveLength(2);

    const token = tokenIn((await chat.say("/invite"))[0]);
    await chat.press(`j.~${token}`, GUEST);
    const [list] = await chat.say("/people");
    const [confirm] = await chat.tap(list, labels(list).find((label) => label.includes("Боря")) ?? "");
    const removed = await chat.press(dataOf(confirm, labels(confirm)[0] ?? ""), OWNER, confirm);
    expect(textOf(removed[0])).toBe(text.removedMember("Боря"));
    expect(textOf(removed.find((call) => call.payload.chat_id === GUEST))).toBe(text.removedNotice);
    expect(textOf((await chat.say("кофе 1", GUEST))[0])).toBe(text.denied);
  });

  it("puts a person's own ledger aside while they share another, and gives it back", async () => {
    const db = memoryDatabase();
    readyOwner(db);
    const chat = openChat(db);
    const own = createUser(db, { id: "user-b", telegramId: GUEST, homeCurrency: "EUR" });
    const token = tokenIn((await chat.say("/invite"))[0]);
    await chat.press(`j.~${token}`, GUEST);
    expect(openLedger(db, GUEST)?.user.id).toBe("user-a");
    await chat.press("F", GUEST);
    expect(openLedger(db, GUEST)?.user.id).toBe(own.id);
  });

  it("closes with the owner's access: nobody can join or write, and a member can still leave", async () => {
    const { db, user, token, join } = await shared();
    await join();
    const spare = createInvite(db, user.id, OWNER, now).token;
    const closed = openChat(db, { allowed: new Set() });
    expect(token).not.toBe(spare);
    expect(textOf((await closed.say(`/start join_${spare}`, STRANGER))[0])).toBe(text.inviteGone);
    await closed.press(`j.~${spare}`, STRANGER);
    expect(openLedger(db, STRANGER)).toBeNull();
    expect(textOf((await closed.say("кофе 1", GUEST))[0])).toBe(text.denied);
    expect(listTransactions(db, user.id)).toHaveLength(1);
    expect(textOf((await closed.press("F", GUEST))[0])).toBe(text.left);
    expect(openLedger(db, GUEST)).toBeNull();
    // The way out opens nothing else, and only for people who are in.
    expect((await closed.press("F", STRANGER)).at(-1)?.payload.text).toBe(toast.denied);
  });

  it("does not let somebody with people of their own walk away from them", async () => {
    const db = memoryDatabase();
    readyOwner(db);
    const other = createUser(db, { id: "user-b", telegramId: GUEST, homeCurrency: "RSD" });
    joinLedger(db, other, STRANGER);
    const chat = openChat(db, { allowed: new Set([OWNER, GUEST]) });
    const token = tokenIn((await chat.say("/invite"))[0]);
    expect(textOf((await chat.say(`/start join_${token}`, GUEST))[0])).toBe(text.inviteHasMembers);
    await chat.press(`j.~${token}`, GUEST);
    expect(openLedger(db, GUEST)?.user.id).toBe("user-b");
  });

  it("revokes open invitations with the person who may have them, and says when a button came too late", async () => {
    const { db, user, chat, join } = await shared();
    await join();
    const [invitation] = await chat.say("/invite");
    const [list] = await chat.say("/people");
    const [confirm] = await chat.tap(list, labels(list).find((label) => label.includes("Боря")) ?? "");
    await chat.press(dataOf(confirm, labels(confirm)[0] ?? ""), OWNER, confirm);
    expect(readInvite(db, tokenIn(invitation), now)?.state).not.toBe("open");
    expect(textOf((await chat.say(`/start join_${tokenIn(invitation)}`, GUEST))[0])).toBe(text.inviteGone);
    const revoke = buttons(invitation).find((button) => button.callback_data?.startsWith("R."))?.callback_data ?? "";
    expect(textOf((await chat.press(revoke, OWNER, invitation))[0])).toBe(text.inviteNotRevoked);
    // The old list still names the person.
    const again = await chat.tap(list, labels(list).find((label) => label.includes("Боря")) ?? "");
    expect(again.at(-1)?.payload.text).toBe(toast.alreadyRemoved);
    expect(listLedgerPeople(db, user.id)).toHaveLength(1);
  });
});
