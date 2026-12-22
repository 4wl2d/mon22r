// Local preview of the Mini App against a throwaway ledger. No bot, no Telegram, no real data.
// Usage: pnpm preview   (builds first), then open the printed address.
// The address carries launch data signed with a made-up token, the way Telegram would pass it.
import { resolve } from "node:path";

import { serve } from "@hono/node-server";
import {
  acceptInvite,
  createAccount,
  createCategory,
  createIncomePlan,
  createInvite,
  createRegularPayment,
  createUser,
  markRegularPayment,
  migrate,
  openDatabase,
  recordRegularPayment,
  recordTransaction,
  recordTransfer,
  rememberPerson,
  replaceFxRate,
  setAccountBalance,
  setCategoryLimit,
  updatePerson,
  updateStoredUser,
} from "@mon22r/db";
import { sign } from "@tma.js/init-data-node";

import { atDay, dayOf, localClock } from "../dist/days.js";
import { createApp } from "../dist/http.js";
import { materializeApplicable } from "../dist/plans.js";

const token = "1000000:preview-token-opens-no-real-bot";
const owner = { id: 4242, first_name: "Аня" };
const member = { id: 4343, first_name: "Боря" };
const timeZone = "Europe/Belgrade";
const portFlag = process.argv.find((argument) => argument.startsWith("--port="));
const port = Number(portFlag?.slice("--port=".length) ?? process.env.PORT ?? 4173);
const empty = process.argv.includes("--empty");
const fresh = process.argv.includes("--fresh");
const asMember = process.argv.includes("--member");
if (asMember && fresh) throw new Error("--member needs a ledger to be invited into: leave out --fresh");

const db = openDatabase(":memory:");
migrate(db);

if (!fresh) seed();

function seed() {
  const user = createUser(db, { telegramId: owner.id, homeCurrency: "EUR", timeZone });
  const card = createAccount(db, user.id, { name: "Карта RSD", currency: "RSD", createdAt: at(200) });
  const cash = createAccount(db, user.id, { name: "Наличные", currency: "RSD", createdAt: at(199) });
  const euro = createAccount(db, user.id, { name: "Счёт EUR", currency: "EUR", createdAt: at(198) });
  const rub = createAccount(db, user.id, { name: "Рубли", currency: "RUB", createdAt: at(197) });
  createAccount(db, user.id, { name: "Старая карта", currency: "RSD", archived: true, createdAt: at(196) });
  updateStoredUser(db, user.id, { defaultAccountId: card.id });
  rememberPerson(db, owner.id, owner.first_name);
  if (asMember || !empty) {
    const invite = createInvite(db, user.id, owner.id);
    acceptInvite(db, invite.token, { telegramId: member.id, name: member.first_name });
  }
  if (empty) return;

  const food = createCategory(db, user.id, { name: "Еда" });
  const cafe = createCategory(db, user.id, { name: "Кафе" });
  const transport = createCategory(db, user.id, { name: "Транспорт" });
  const home = createCategory(db, user.id, { name: "Дом" });
  const lines = [
    ["MAXI 123 BEOGRAD", 284_000, food.id],
    ["кофе", 35_000, cafe.id],
    ["LIDL NOVI BEOGRAD", 512_050, null],
    ["такси", 120_000, transport.id],
    ["кофе", 32_000, cafe.id],
    ["MAXI 77 ZEMUN", 199_900, null],
    ["обед", 145_000, cafe.id],
    ["BUS PLUS", 9_900, transport.id],
    ["аптека", 87_000, null],
    ["KUPOVINA DM DROGERIE MARKT 4411 BEOGRAD RS", 231_000, null],
  ];
  for (let day = 0; day < 75; day += 1) {
    const [description, amountMinor, categoryId] = lines[day % lines.length];
    recordTransaction(db, user.id, {
      accountId: day % 4 === 0 ? cash.id : card.id,
      kind: "expense",
      amountMinor,
      currency: "RSD",
      categoryId,
      occurredAt: at(day, 9 + (day % 10)),
      createdAt: at(day, 9 + (day % 10)),
      description,
      importIdentity: day % 3 === 0 ? { source: "preview-bank", externalKey: `line-${day}` } : null,
      // Entries from before the ledger was shared carry no author.
      createdBy: day > 60 ? null : owner.id,
    });
  }
  const shared = [
    ["продукты", 178_000, food.id],
    ["метро", 9_900, transport.id],
    ["кино", 160_000, null],
  ];
  for (let index = 0; index < 13; index += 1) {
    const day = 1 + index * 3;
    const [description, amountMinor, categoryId] = shared[index % shared.length];
    recordTransaction(db, user.id, {
      accountId: cash.id,
      kind: "expense",
      amountMinor,
      currency: "RSD",
      categoryId,
      occurredAt: at(day, 17),
      createdAt: at(day, 17),
      description,
      createdBy: member.id,
    });
  }
  for (const day of [3, 33, 63]) {
    recordTransaction(db, user.id, {
      accountId: euro.id,
      kind: "income",
      amountMinor: 250_000,
      currency: "EUR",
      occurredAt: at(day, 8),
      createdAt: at(day, 8),
      description: "оплата по договору",
      createdBy: owner.id,
    });
    recordTransfer(db, user.id, {
      fromAccountId: euro.id,
      toAccountId: card.id,
      from: { minor: 100_000, currency: "EUR" },
      to: { minor: 11_720_000, currency: "RSD" },
      occurredAt: at(day - 1, 10),
      createdAt: at(day - 1, 10),
      description: "Счёт EUR → Карта RSD",
      createdBy: owner.id,
    });
  }
  recordTransaction(db, user.id, {
    accountId: rub.id,
    kind: "expense",
    amountMinor: 1_250_000,
    currency: "RUB",
    occurredAt: at(5, 15),
    createdAt: at(5, 15),
    description: "подписка",
    createdBy: owner.id,
  });
  recordTransaction(db, user.id, {
    accountId: card.id,
    kind: "refund",
    amountMinor: 87_000,
    currency: "RSD",
    occurredAt: at(2, 16),
    createdAt: at(2, 16),
    description: "аптека",
    createdBy: owner.id,
  });

  const now = new Date();
  const today = localClock(now, timeZone);
  const month = { year: today.year, month: today.month };
  const last = previousMonth(month);
  const start = previousMonth(last);
  const payment = (name, amountMinor, currency, dayOfMonth, categoryId, createdBy) =>
    createRegularPayment(db, user.id, {
      name,
      amountMinor,
      currency,
      dayOfMonth,
      accountId: null,
      categoryId,
      startYear: start.year,
      startMonth: start.month,
      createdBy,
    });
  const rent = payment("Аренда", 6_500_000, "RSD", 1, home.id, owner.id);
  payment("Интернет", 349_000, "RSD", today.day, home.id, member.id);
  payment("Хостинг", 1_200, "EUR", 28, null, owner.id);
  const gym = payment("Спортзал", 420_000, "RSD", 10, null, member.id);
  for (const paid of [start, last, month]) {
    const when = atDay(dayOf(paid.year, paid.month, 1), timeZone, now);
    const entry = { paymentId: rent.id, month: paid, accountId: card.id, occurredAt: when.toISOString() };
    recordRegularPayment(db, user.id, { ...entry, createdBy: owner.id }, when);
  }
  markRegularPayment(db, user.id, gym.id, month, "skipped");
  createIncomePlan(db, user.id, {
    name: "оплата по договору",
    amountMinor: 250_000,
    currency: "EUR",
    dayOfMonth: 10,
    accountId: euro.id,
    recurrence: "monthly",
    startYear: month.year,
    startMonth: month.month,
    remind: true,
  });
  materializeApplicable(db, user.id, month);

  // One limit with room left, one nearly used up, one exceeded.
  setCategoryLimit(db, user.id, { categoryId: home.id, currency: "RSD", amountMinor: 7_000_000 });
  setCategoryLimit(db, user.id, { categoryId: food.id, currency: "RSD", amountMinor: 3_000_000 });
  setCategoryLimit(db, user.id, { categoryId: cafe.id, currency: "RSD", amountMinor: 3_000_000 });
  // The rouble account has no stated balance, and the card is below zero.
  setAccountBalance(db, user.id, card.id, -1_250_000);
  setAccountBalance(db, user.id, cash.id, 1_840_000);
  setAccountBalance(db, user.id, euro.id, 412_350);
  updatePerson(db, member.id, { notifyShared: true, reminderMinute: 1260 });

  for (const [quoteCurrency, numerator] of [
    ["RSD", 11_720],
    ["RUB", 9_200],
  ]) {
    replaceFxRate(db, {
      baseCurrency: "EUR",
      quoteCurrency,
      numerator,
      denominator: 100,
      asOf: now.toISOString().slice(0, 10),
      source: "er-api",
    });
  }
}

/** So many days ago at about that hour, never later than now. */
function at(offsetDays, hour = 12) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - offsetDays);
  date.setUTCHours(hour, (offsetDays * 7) % 60, 0, 0);
  return new Date(Math.min(date.getTime(), Date.now())).toISOString();
}

function previousMonth({ year, month }) {
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}

const person = asMember ? member : owner;
const app = createApp({
  db,
  botToken: token,
  // The member gets in through the invitation alone, as on a real server.
  allowed: new Set([owner.id]),
  miniAppDist: resolve(import.meta.dirname, "../../miniapp/dist"),
  // There is no bot here: each call it would get is printed instead.
  botUsername: () => "mon22r_preview_bot",
  onEntries: ({ actor, transactions }) =>
    console.info(`bot: ${actor.telegramId} recorded ${transactions.length} row(s)`),
  onPeople: ({ event, telegramId }) => console.info(`bot: ${telegramId} ${event}`),
  buildExport: (_actor, month) => ({
    name: month === null ? "mon22r.csv" : `mon22r-${dayOf(month.year, month.month, 1).slice(0, 7)}.csv`,
    content: "",
    caption: "",
  }),
  sendFile: async (telegramId, file) => console.info(`bot: ${file.name} to ${telegramId}`),
});
serve({ fetch: app.fetch, hostname: "127.0.0.1", port });

const launch = new URLSearchParams({
  tgWebAppData: sign({ user: person }, token, new Date()),
  tgWebAppVersion: "8.0",
  tgWebAppPlatform: "ios",
  tgWebAppThemeParams: "{}",
});
console.info(`Mini App preview: http://127.0.0.1:${port}/#${launch.toString()}`);
console.info("Variants: --empty (accounts only), --fresh (before setup), --member (as the invited person).");
console.info("The launch data stays valid for 24 hours.");
