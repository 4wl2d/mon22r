import { createInvite, removeMember, updatePerson } from "@mon22r/db";
import { describe, expect, it } from "vitest";

import { counted } from "../src/copy.js";
import {
  confirmLeave,
  confirmRemove,
  inviteOffer,
  inviteView,
  peopleView,
  remindersView,
} from "../src/views/people.js";
import { buttonData, buttonLabels, household, MEMBER_ID, OWNER_ID, readView } from "./helpers.js";

const NOW = new Date("2026-11-12T19:00:00.000Z");

describe("people", () => {
  it("offers the owner to invite, and to remove by name", () => {
    const ledger = household();
    const { db, user, owner } = ledger;
    const alone = peopleView(db, owner, NOW);
    expect(readView(alone)).toContain("Аня · владелец · вы\n\nСейчас записи видите только вы.");
    expect(buttonLabels(alone)).toEqual([["Пригласить"]]);
    ledger.join();
    const shared = peopleView(db, owner, NOW);
    expect(readView(shared)).toBe("<b>Общий бюджет</b>\nАня · владелец · вы\nБоря · с 1 ноября");
    expect(buttonLabels(shared)).toEqual([["Пригласить"], ["Убрать: Боря"]]);
    expect(buttonData(shared)).toEqual(["I", `o.~${MEMBER_ID}`]);
    removeMember(db, user.id, OWNER_ID, MEMBER_ID);
    expect(readView(peopleView(db, owner, NOW))).not.toContain("Боря");
  });

  it("says when the ledger is full", () => {
    const ledger = household();
    for (let id = 2; id <= 6; id += 1) ledger.join(id, "");
    const view = peopleView(ledger.db, ledger.owner, NOW);
    expect(readView(view)).toContain("Свободных мест больше нет.");
    expect(buttonLabels(view)[0]).toEqual(["Убрать: участник"]);
  });

  it("lets a member only leave", () => {
    const ledger = household();
    ledger.join();
    const view = peopleView(ledger.db, ledger.member, NOW);
    expect(readView(view)).toContain("Боря · с 1 ноября · вы");
    expect(buttonLabels(view)).toEqual([["Выйти"]]);
    expect(buttonData(view)).toEqual(["f"]);
  });

  it("hands the invitation to Telegram's own chat picker", () => {
    const { db, user } = household();
    const { id, token, expiresAt } = createInvite(db, user.id, OWNER_ID, NOW);
    const link = `https://t.me/example_bot?start=join_${token}`;
    const view = inviteView(link, expiresAt, "Аня", id, "Europe/Belgrade");
    const text = readView(view);
    expect(text).toContain("<b>Приглашение в общий бюджет «Аня»</b>");
    expect(text).toContain("Работает один раз, до 15 ноября.");
    expect(text).toContain(`<code>${link}</code>`);
    const button = view.keyboard?.inline_keyboard[0]?.[0];
    const url = new URL(button !== undefined && "url" in button ? button.url : "");
    expect(`${url.origin}${url.pathname}`).toBe("https://t.me/share/url");
    expect(url.searchParams.get("url")).toBe(link);
    expect(url.searchParams.get("text")).toContain("общий бюджет");
    expect(buttonLabels(view)[1]).toEqual(["Отозвать приглашение"]);
  });

  it("tells an invited person what will happen before they agree", () => {
    const { db, user } = household();
    const { token } = createInvite(db, user.id, OWNER_ID, NOW);
    const view = inviteOffer("<Аня>", token, true);
    expect(readView(view)).toContain("<b>&lt;Аня&gt; приглашает вас в общий бюджет</b>");
    expect(readView(view)).toContain("Ваш собственный бюджет сохранится");
    expect(buttonLabels(view)).toEqual([["Присоединиться", "Не сейчас"]]);
    expect(buttonData(view)).toEqual([`j.~${token}`, `J.~${token}`]);
    expect(readView(inviteOffer("", token, false))).not.toContain("собственный");
  });

  it("asks before removing and leaving, with a way back to the list", () => {
    expect(buttonData(confirmRemove("Боря", MEMBER_ID))).toEqual([`O.~${MEMBER_ID}`, "s"]);
    expect(readView(confirmRemove("Боря", MEMBER_ID))).toContain("Убрать «Боря» из бюджета?");
    expect(buttonData(confirmLeave("Аня"))).toEqual(["F", "s"]);
    expect(readView(confirmLeave("Аня"))).toContain("Владелец: Аня.");
  });
});

describe("reminder settings", () => {
  it("shows what is on and marks the chosen hour", () => {
    const ledger = household();
    const { db, owner } = ledger;
    const off = remindersView(db, owner);
    expect(readView(off)).toContain("Вечернее напоминание выключено");
    expect(buttonLabels(off)).toEqual([["20:00", "21:00", "22:00"], ["Итоги недели: включить"]]);
    ledger.join();
    updatePerson(db, OWNER_ID, { reminderMinute: 1260, weeklyDigest: true });
    const on = remindersView(db, owner);
    expect(readView(on)).toContain(
      "Каждый день в 21:00, если за день нет записей\nИтоги недели по понедельникам: приходят",
    );
    expect(buttonLabels(on)).toEqual([
      ["20:00", "✓ 21:00", "22:00"],
      ["Не напоминать"],
      ["Итоги недели: выключить"],
      ["Записи других: включить"],
    ]);
    expect(buttonData(on)).toEqual(["N.~1200", "N.~1260", "N.~1320", "N.~off", "N.~digest", "N.~shared"]);
    updatePerson(db, OWNER_ID, { reminderMinute: 1175 });
    expect(readView(remindersView(db, owner))).toContain("Каждый день в 19:35");
  });
});

describe("word forms", () => {
  it("follow the number", () => {
    const forms = [0, 1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 101, 111, 112].map((count) =>
      counted(count, "запись", "записи", "записей").replace(/^\d+ /, ""),
    );
    expect(forms).toEqual([
      "записей",
      "запись",
      "записи",
      "записи",
      "записей",
      "записей",
      "записей",
      "записей",
      "запись",
      "записи",
      "записей",
      "запись",
      "записей",
      "записей",
    ]);
  });
});
