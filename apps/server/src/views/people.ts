import { listLedgerPeople, MAX_MEMBERS, type Mon22rDb, readPerson } from "@mon22r/db";
import { InlineKeyboard } from "grammy";

import { action } from "../callbacks.js";
import { dayLabel, esc, screenButtons, screens } from "../copy.js";
import { localDay } from "../days.js";
import type { Actor, View } from "../view.js";
import { dateLabel } from "./labels.js";
import { button, clip, personName, screen, title } from "./shared.js";

/** Hours offered for the evening reminder. The app can set any minute. */
const EVENING_HOURS = [20, 21, 22];

/** Who works with the ledger. Its owner can invite and remove people here, a member can leave. */
export function peopleView(db: Mon22rDb, actor: Actor, now: Date = new Date()): View {
  const { user } = actor;
  const today = localDay(now, user.timeZone);
  const people = listLedgerPeople(db, user.id);
  const members = people.filter((person) => person.role === "member");
  const isOwner = actor.role === "owner";
  const places = MAX_MEMBERS - members.length;
  const lines = people.map((person) => {
    const parts = [personName(person)];
    if (person.role === "owner" && person.name !== "") parts.push(screens.ownerRole);
    if (person.joinedAt !== null) {
      parts.push(screens.joinedOn(dateLabel(localDay(new Date(person.joinedAt), user.timeZone), today)));
    }
    if (person.telegramId === actor.telegramId) parts.push(screens.you);
    return esc(parts.join(" · "));
  });
  const note = !isOwner
    ? []
    : members.length === 0
      ? [screens.aloneHere(places)]
      : places > 0
        ? []
        : [screens.ledgerFull];
  return screen(
    [[title(screens.ledgerTitle), ...lines], note],
    isOwner
      ? [
          [places > 0 ? button(screenButtons.invite, action.invite) : null],
          ...members.map((person) => [
            button(
              screenButtons.removePerson(personName(person)),
              action.askRemoveMember,
              [],
              String(person.telegramId),
            ),
          ]),
        ]
      : [[button(screenButtons.leave, action.askLeave)]],
  );
}

/**
 * An invitation for its owner to pass on. The first button opens Telegram's own list of chats.
 * `inviteId` is for the button that takes the invitation back; `timeZone` decides the day it is said to end on.
 */
export function inviteView(
  link: string,
  expiresAt: string,
  ledgerName: string,
  inviteId: string,
  timeZone: string,
): View {
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(screens.inviteShareText)}`;
  const until = dayLabel(localDay(new Date(expiresAt), timeZone));
  return screen(
    [[`<b>${screens.inviteTitle(clip(ledgerName))}</b>`, screens.invite(until)], [`<code>${esc(link)}</code>`]],
    [
      [InlineKeyboard.url(screenButtons.sendInvite, share)],
      [button(screenButtons.revokeInvite, action.revokeInvite, [inviteId])],
    ],
  );
}

/** What an invited person sees before they decide. */
export function inviteOffer(ownerName: string, token: string, hasOwnLedger: boolean): View {
  return screen(
    [
      [`<b>${screens.offerTitle(clip(ownerName))}</b>`],
      [screens.offer, ...(hasOwnLedger ? [screens.offerOwnLedger] : [])],
    ],
    [
      [
        button(screenButtons.join, action.joinLedger, [], token),
        button(screenButtons.notNow, action.declineInvite, [], token),
      ],
    ],
  );
}

export function confirmRemove(name: string, memberId: number): View {
  return screen(
    [[screens.confirmRemove(clip(name) || screens.memberRole)]],
    [
      [
        button(screenButtons.remove, action.removeMember, [], String(memberId)),
        button(screenButtons.keep, action.people),
      ],
    ],
  );
}

export function confirmLeave(ownerName: string): View {
  return screen(
    [[screens.confirmLeave(clip(ownerName))]],
    [[button(screenButtons.leave, action.leave), button(screenButtons.stay, action.people)]],
  );
}

/** What the bot writes to this person by itself, with a switch for each kind. */
export function remindersView(db: Mon22rDb, actor: Actor): View {
  const settings = readPerson(db, actor.telegramId);
  const minute = settings.reminderMinute;
  // News about other people's entries mean nothing to somebody who is alone in the ledger.
  const isShared = settings.notifyShared || listLedgerPeople(db, actor.user.id).length > 1;
  const evening = EVENING_HOURS.map((hour) => {
    const label = clockLabel(hour * 60);
    return button(minute === hour * 60 ? screenButtons.chosen(label) : label, action.reminders, [], String(hour * 60));
  });
  return screen(
    [
      [
        title(screens.remindersTitle),
        minute === null ? screens.eveningOff : screens.eveningAt(clockLabel(minute)),
        screens.digest(settings.weeklyDigest),
        ...(isShared ? [screens.sharedEntries(settings.notifyShared)] : []),
      ],
      [screens.remindersNote],
    ],
    [
      evening,
      [minute === null ? null : button(screenButtons.noReminder, action.reminders, [], "off")],
      [button(screenButtons.digest(settings.weeklyDigest), action.reminders, [], "digest")],
      [isShared ? button(screenButtons.sharedEntries(settings.notifyShared), action.reminders, [], "shared") : null],
    ],
  );
}

/** `1230` -> `20:30`. */
function clockLabel(minute: number): string {
  return `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`;
}
