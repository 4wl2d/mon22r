import {
  createIncomePlan,
  createRegularPayment,
  deleteRegularPayment,
  getAccount,
  getIncomeExpectation,
  getIncomePlan,
  getRegularPayment,
  getTransaction,
  listCategoryLimits,
  listIncomeExpectations,
  listIncomePlans,
  listRegularPaymentLines,
  listRegularPayments,
  markRegularPayment,
  materializePlanExpectation,
  recordRegularPayment,
  removeOpenExpectations,
  setCategoryLimit,
  updateIncomePlan,
  updateRegularPayment,
} from "@mon22r/db";
import {
  type Account,
  type CalendarMonth,
  clampDayOfMonth,
  LedgerError,
  monthContaining,
  type RegularPayment,
  type RegularPaymentLine,
} from "@mon22r/domain";
import { localClock } from "../days.js";
import { buildMonthView } from "../month-view.js";
import { receiveExpectedIncome, refreshOpenExpectations, setExpectationStatus, stopPlan } from "../plans.js";
import type { Actor } from "../view.js";
import { pickAccount, readWallet } from "../wallet.js";
import {
  nullable,
  optional,
  parseMonth,
  readBody,
  readBoolean,
  readCurrency,
  readDay,
  readDayOfMonth,
  readId,
  readMinor,
  readMonth,
  readOneOf,
  readRecurrence,
  readStatus,
  readString,
  readText,
  readUuid,
  requireChange,
} from "./body.js";
import { type Api, type ApiDeps, actorOf, announce } from "./context.js";
import { momentOn, requireOpenAccount } from "./entries.js";
import { Refusal, withChosenId } from "./errors.js";

/** The month screen, and what is agreed in advance: limits, regular payments, expected income. */
export function registerBudget(app: Api, deps: ApiDeps): void {
  const { db, now } = deps;

  app.get("/api/month", (c) => {
    const { user } = actorOf(deps, c);
    return c.json(buildMonthView(db, user, parseMonth(c.req.query("month")), now()));
  });

  app.get("/api/limits", (c) => c.json({ limits: listCategoryLimits(db, actorOf(deps, c).user.id) }));

  app.put("/api/limits", async (c) => {
    const body = await readBody(c);
    const { user } = actorOf(deps, c);
    const limit = {
      categoryId: readString(body, "categoryId"),
      currency: readCurrency(body, "currency"),
      amountMinor: nullable(readMinor)(body, "amountMinor"),
    };
    setCategoryLimit(db, user.id, limit, now());
    return c.json({ limits: listCategoryLimits(db, user.id) });
  });

  app.get("/api/plans", (c) => {
    const { user } = actorOf(deps, c);
    return c.json({ plans: listIncomePlans(db, user.id), regular: listRegularPayments(db, user.id) });
  });

  app.post("/api/plans", async (c) => {
    const body = await readBody(c);
    const { user, telegramId } = actorOf(deps, c);
    const id = optional(body, "id", readUuid);
    const dayOfMonth = readDayOfMonth(body, "dayOfMonth");
    const start = optional(body, "startMonth", readMonth) ?? firstMonth(dayOfMonth, user.timeZone, now());
    const input = {
      id,
      name: readText(body, "name"),
      amountMinor: readMinor(body, "amountMinor"),
      currency: readCurrency(body, "currency"),
      dayOfMonth,
      accountId: nullable(readString)(body, "accountId"),
      recurrence: readRecurrence(body, "recurrence"),
      startYear: start.year,
      startMonth: start.month,
      remind: optional(body, "remind", readBoolean),
      createdBy: telegramId,
    };
    const known = id === undefined ? null : getIncomePlan(db, user.id, id);
    if (known !== null) return c.json({ plan: known });
    const create = db.sqlite.transaction(() => {
      const plan = createIncomePlan(db, user.id, input);
      // The first line exists from the start, so an income written in the chat can be matched to it.
      materializePlanExpectation(db, user.id, plan.id, start);
      return plan;
    });
    return c.json({ plan: withChosenId(create) }, 201);
  });

  app.patch("/api/plans/:id", async (c) => {
    const body = await readBody(c);
    const { user } = actorOf(deps, c);
    const id = readId(c.req.param("id"));
    const { active, start, ...terms } = requireChange({
      name: optional(body, "name", readText),
      amountMinor: optional(body, "amountMinor", readMinor),
      currency: optional(body, "currency", readCurrency),
      dayOfMonth: optional(body, "dayOfMonth", readDayOfMonth),
      accountId: optional(body, "accountId", nullable(readString)),
      start: optional(body, "startMonth", readMonth),
      remind: optional(body, "remind", readBoolean),
      active: optional(body, "active", readBoolean),
    });
    const patch = { ...terms, startYear: start?.year, startMonth: start?.month };
    const apply = db.sqlite.transaction(() => {
      if (start !== undefined) leaveMonth(deps, user.id, id, start);
      const plan = updateIncomePlan(db, user.id, id, active === false ? patch : { ...patch, active });
      if (active === false) return stopPlan(db, user.id, id, monthContaining(now(), user.timeZone));
      if (plan.active && start !== undefined) materializePlanExpectation(db, user.id, id, start);
      if (plan.active) refreshOpenExpectations(db, user.id, plan);
      return plan;
    });
    return c.json({ plan: apply() });
  });

  app.patch("/api/expectations/:id", async (c) => {
    const status = readStatus(await readBody(c), "status");
    const { user } = actorOf(deps, c);
    return c.json({ expectation: setExpectationStatus(db, user.id, readId(c.req.param("id")), status) });
  });

  app.post("/api/expectations/:id/receive", async (c) => {
    const body = await readBody(c);
    const actor = actorOf(deps, c);
    const { user } = actor;
    const id = readId(c.req.param("id"));
    const accountId = optional(body, "accountId", readString);
    if (accountId !== undefined) requireOpenAccount(db, user.id, accountId);
    const received = receiveExpectedIncome(db, actor, id, now(), {
      accountId,
      amountMinor: optional(body, "amountMinor", readMinor),
      occurredAt: momentOn(optional(body, "day", readDay), user.timeZone, now()),
    });
    const expectation = getIncomeExpectation(db, user.id, id);
    if (expectation === null) throw new LedgerError("not_found", "Expected income was not found for this user");
    if (received.type === "no_account") throw noAccount(expectation.currency);
    if (received.type !== "received") {
      // A second tap, here or on another phone, gets the entry the first one led to.
      const matchedId = expectation.matchedTransactionId;
      const transaction = matchedId === null ? null : getTransaction(db, user.id, matchedId);
      return c.json({ transaction, created: false });
    }
    const { transaction, created } = received;
    if (created) announce(deps, () => deps.hooks.onEntries?.({ actor, transactions: [transaction] }));
    return c.json({ transaction, created });
  });

  app.post("/api/regular", async (c) => {
    const body = await readBody(c);
    const { user, telegramId } = actorOf(deps, c);
    const id = readUuid(body, "id");
    const dayOfMonth = readDayOfMonth(body, "dayOfMonth");
    const start = optional(body, "startMonth", readMonth) ?? firstMonth(dayOfMonth, user.timeZone, now());
    const input = {
      id,
      name: readText(body, "name"),
      amountMinor: readMinor(body, "amountMinor"),
      currency: readCurrency(body, "currency"),
      dayOfMonth,
      accountId: nullable(readString)(body, "accountId"),
      categoryId: nullable(readString)(body, "categoryId"),
      startYear: start.year,
      startMonth: start.month,
      createdBy: telegramId,
    };
    const known = getRegularPayment(db, user.id, id);
    if (known !== null) return c.json({ payment: known });
    return c.json({ payment: withChosenId(() => createRegularPayment(db, user.id, input, now())) }, 201);
  });

  app.patch("/api/regular/:id", async (c) => {
    const body = await readBody(c);
    const { user } = actorOf(deps, c);
    const id = readId(c.req.param("id"));
    const patch = requireChange({
      name: optional(body, "name", readText),
      amountMinor: optional(body, "amountMinor", readMinor),
      currency: optional(body, "currency", readCurrency),
      dayOfMonth: optional(body, "dayOfMonth", readDayOfMonth),
      accountId: optional(body, "accountId", nullable(readString)),
      categoryId: optional(body, "categoryId", nullable(readString)),
      active: optional(body, "active", readBoolean),
    });
    return c.json({ payment: updateRegularPayment(db, user.id, id, patch) });
  });

  app.delete("/api/regular/:id", (c) => {
    const { user } = actorOf(deps, c);
    deleteRegularPayment(db, user.id, readId(c.req.param("id")));
    return c.json({ deleted: true });
  });

  app.post("/api/regular/:id/months/:month", async (c) => {
    const body = await readBody(c);
    const actor = actorOf(deps, c);
    const { user, telegramId } = actor;
    const month = parseMonth(c.req.param("month"));
    const line = findLine(deps, user.id, readId(c.req.param("id")), month);
    const step = readOneOf(body, "action", ["pay", "skip", "reopen"] as const);
    const accountId = optional(body, "accountId", readString);
    const amountMinor = optional(body, "amountMinor", readMinor);
    const occurredAt = momentOn(optional(body, "day", readDay), user.timeZone, now());

    // A paid month stays paid whatever is asked; removing its entry makes it due again.
    if (line.transactionId !== null) {
      return c.json({ transaction: getTransaction(db, user.id, line.transactionId), created: false });
    }
    if (step === "pay") {
      const account =
        accountId === undefined ? usualAccount(deps, actor, line.payment) : requireOpenAccount(db, user.id, accountId);
      const { status, transaction } = recordRegularPayment(
        db,
        user.id,
        { paymentId: line.payment.id, month, accountId: account.id, amountMinor, occurredAt, createdBy: telegramId },
        now(),
      );
      const created = status === "created";
      if (created) announce(deps, () => deps.hooks.onEntries?.({ actor, transactions: [transaction] }));
      return c.json({ transaction, created });
    }
    if (step === "skip") markRegularPayment(db, user.id, line.payment.id, month, "skipped", now());
    // A month that was never skipped needs no reopening, and marking it would silence its reminder.
    else if (line.status === "skipped") markRegularPayment(db, user.id, line.payment.id, month, "asked", now());
    return c.json({ transaction: null, created: false });
  });
}

/** This month while the day is still ahead or today, otherwise the next one. */
function firstMonth(dayOfMonth: number, timeZone: string, now: Date): CalendarMonth {
  const { year, month, day } = localClock(now, timeZone);
  if (clampDayOfMonth(year, month, dayOfMonth) >= day) return { year, month };
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

/** Takes the open line of a one-time income out of its month before the income moves to `next`. */
function leaveMonth(deps: ApiDeps, userId: string, planId: string, next: CalendarMonth): void {
  const { db } = deps;
  const plan = getIncomePlan(db, userId, planId);
  if (plan === null) return;
  if (plan.recurrence !== "once") throw new LedgerError("invalid_month", "Only a one-time income moves to a month");
  const from = { year: plan.startYear, month: plan.startMonth };
  if (from.year === next.year && from.month === next.month) return;
  const line = listIncomeExpectations(db, userId, from).find((item) => item.planId === planId);
  if (line !== undefined && line.receivedMinor > 0) {
    throw new Refusal(409, "conflict", "Деньги по этому плану уже пришли. Для новых добавьте ещё один доход.");
  }
  removeOpenExpectations(db, userId, planId, from);
}

function findLine(deps: ApiDeps, userId: string, paymentId: string, month: CalendarMonth): RegularPaymentLine {
  const line = listRegularPaymentLines(deps.db, userId, month).find((item) => item.payment.id === paymentId);
  if (line !== undefined) return line;
  if (getRegularPayment(deps.db, userId, paymentId) === null) {
    throw new LedgerError("not_found", "Regular payment was not found for this user");
  }
  throw new LedgerError("invalid_month", "The payment is not due in that month");
}

/** The payment's own account while it is in use, else the account this person usually pays from in that currency. */
function usualAccount(deps: ApiDeps, actor: Actor, payment: RegularPayment): Account {
  const { db } = deps;
  const { user, telegramId } = actor;
  const own = payment.accountId === null ? null : getAccount(db, user.id, payment.accountId);
  if (own !== null && !own.archived) return own;
  const usual = pickAccount(db, user.id, readWallet(db, user, telegramId), payment.currency);
  if (usual === null) throw noAccount(payment.currency);
  return usual;
}

function noAccount(currency: string): Refusal {
  return new Refusal(404, "account_not_found", `Нет счёта в ${currency}. Добавьте его на вкладке «Счета».`);
}
