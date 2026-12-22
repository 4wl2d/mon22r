import type {
  Account,
  Category,
  CategoryLimit,
  CategorySpend,
  CurrencyCode,
  CurrencyTotals,
  Direction,
  ExpectationStatus,
  HomeCurrencyEstimate,
  ImportIdentity,
  IncomeExpectation,
  IncomePlan,
  Money,
  PlanRecurrence,
  RegularPayment,
  RegularPaymentStatus,
  Transaction,
  TransactionKind,
  User,
} from "@mon22r/domain";

/**
 * HTTP contract for the mon22r server. Every call sends `Authorization: tma <raw init data>`.
 * `day` is a local calendar day YYYY-MM-DD of the ledger, `month` is YYYY-MM.
 *
 * GET    /api/me                         -> { ready, user, onboardingStep, accounts, categories, defaultAccountId, version,
 *                                              role, person, people, canInvite }
 * POST   /api/setup                      { homeCurrency, timeZone?, starterAccounts? } -> { user, accounts, onboardingStep: null }
 * PATCH  /api/settings                   { homeCurrency?, timeZone?, defaultAccountId? } -> { user, defaultAccountId }
 * PATCH  /api/me/settings                { defaultAccountId?, notifyShared?, reminderMinute?, weeklyDigest? }
 *                                              -> { person, defaultAccountId }
 * GET    /api/month?month=               -> { month, totalsByCurrency, categorySpend, expectations, plans,
 *                                              estimateInHomeCurrency, expenseInHomeCurrency, incomeInHomeCurrency,
 *                                              previous, daily, limits, regular, byPerson, entries, ... }
 *
 * GET    /api/transactions?month=        -> { transactions }
 * GET    /api/search?q=                  -> { transactions, more }
 * GET    /api/suggestions                -> { entries }
 * POST   /api/transactions               { id, kind, amountMinor, accountId, categoryId, description, day? } -> 201 { transaction }
 * PATCH  /api/transactions/:id           { categoryId?, accountId?, amountMinor?, description?, kind?, day? } -> { transaction }
 * POST   /api/transactions/categorize    { ids, categoryId } -> { updated }
 * DELETE /api/transactions/:id           -> { deleted: [ids] }
 * POST   /api/transfers                  { id, fromAccountId, toAccountId, amountMinor, arrivalMinor?, day?, description? }
 *                                              -> 201 { transactions: [out, in] }
 *
 * POST   /api/accounts                   { id?, name, currency, balanceMinor? } -> 201 { account }
 * PATCH  /api/accounts/:id               { name?, archived?, balanceMinor? } -> { account, defaultAccountId }
 * DELETE /api/accounts/:id               -> { deleted }
 * POST   /api/categories                 { id?, name } -> 201 { category }
 * PATCH  /api/categories/:id             { name } -> { category }
 * DELETE /api/categories/:id             -> { cleared }
 *
 * GET    /api/limits                     -> { limits }
 * PUT    /api/limits                     { categoryId, currency, amountMinor | null } -> { limits }
 * GET    /api/plans                      -> { plans, regular }
 * POST   /api/plans                      { id?, name, amountMinor, currency, dayOfMonth, accountId, recurrence, startMonth?, remind? }
 *                                              -> 201 { plan }
 * PATCH  /api/plans/:id                  { name?, amountMinor?, currency?, dayOfMonth?, startMonth?, accountId?, remind?, active? }
 *                                              -> { plan }; `startMonth` moves a one-time income
 * PATCH  /api/expectations/:id           { status } -> { expectation }
 * POST   /api/expectations/:id/receive   { accountId?, amountMinor?, day? } -> { transaction | null, created }
 * POST   /api/regular                    { id, name, amountMinor, currency, dayOfMonth, accountId, categoryId, startMonth? }
 *                                              -> 201 { payment }
 * PATCH  /api/regular/:id                { name?, amountMinor?, currency?, dayOfMonth?, accountId?, categoryId?, active? } -> { payment }
 * DELETE /api/regular/:id                -> { deleted }
 * POST   /api/regular/:id/months/:month  { action, accountId?, amountMinor?, day? } -> { transaction | null, created }
 *
 * GET    /api/invites                    -> { invites }
 * POST   /api/invites                    -> 201 { id, link, expiresAt }
 * DELETE /api/invites/:id                -> { revoked }
 * DELETE /api/people/:telegramId         -> { removed }
 * POST   /api/leave                      -> { left }
 * POST   /api/export                     { month? } -> { sent }
 * Errors are { error, code }. `error` is a sentence that can be shown as is. 401 means that the launch data is missing
 * or too old, 403 `no_access` that this person has no ledger to open.
 *
 * A creation carries an id the caller made with `crypto.randomUUID()`. Keep it while the form is open:
 * sending the same id again returns what the first attempt wrote.
 * Money stays in minor units. Currencies are not added together. A refund keeps a positive amountMinor.
 * Every answer is checked field by field before the interface uses it.
 */

const REQUEST_TIMEOUT_MS = 15_000;
const RETRY_DELAY_MS = 500;
const UNREADABLE = "Не удалось прочитать ответ.";

export class ApiError extends Error {
  readonly status: number;
  /** The server's machine-readable reason, such as `account_in_use`. Empty when there was no answer. */
  readonly code: string;

  constructor(status: number, message: string, code = "") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export type OnboardingStep = "currency" | "timezone" | "accounts";

/** An account with what it holds now. The balance is null until somebody states one. */
export type AccountRow = Account & { readonly balanceMinor: number | null; readonly entries: number };

export type LedgerRole = "owner" | "member";

/** Somebody whose entries are in the ledger. `active` is false for a person who left. */
export type LedgerPersonRow = {
  readonly telegramId: number;
  readonly name: string;
  readonly role: LedgerRole;
  readonly active: boolean;
  readonly joinedAt: string | null;
};

/** The person using the app, with their own preferences. */
export type Person = {
  readonly telegramId: number;
  readonly name: string;
  readonly notifyShared: boolean;
  /** Minute of the local day for the evening reminder. Null: off. */
  readonly reminderMinute: number | null;
  readonly weeklyDigest: boolean;
  /** What a member chose for themselves. Null: they use the ledger's. The owner's choice is the ledger's. */
  readonly defaultAccountId: string | null;
};

export type Me = {
  readonly ready: boolean;
  /** The ledger: the profile of the person who owns it. */
  readonly user: User | null;
  readonly onboardingStep: OnboardingStep | null;
  readonly accounts: readonly AccountRow[];
  readonly categories: readonly Category[];
  readonly defaultAccountId: string | null;
  readonly version: string;
  readonly role: LedgerRole;
  readonly person: Person;
  readonly people: readonly LedgerPersonRow[];
  readonly canInvite: boolean;
};

export type PreviousMonth = {
  readonly totalsByCurrency: readonly CurrencyTotals[];
  /** The last day counted while the month shown is not over. Null when the month before is counted whole. */
  readonly throughDay: number | null;
  /** Null when a rate is missing. */
  readonly expenseInHomeCurrency: HomeCurrencyEstimate | null;
};

export type DailySpend = { readonly day: number; readonly currency: CurrencyCode; readonly expenseMinor: number };

export type PersonSpend = {
  readonly telegramId: number;
  readonly currency: CurrencyCode;
  readonly expenseMinor: number;
};

export type LimitRow = {
  readonly id: string;
  readonly categoryId: string;
  readonly currency: CurrencyCode;
  readonly amountMinor: number;
  readonly spentMinor: number;
};

/** One month of a regular payment. */
export type RegularRow = {
  readonly paymentId: string;
  readonly name: string;
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
  readonly dayOfMonth: number;
  readonly status: RegularPaymentStatus;
  /** What the recorded entry says, which may differ from the plan. Null while there is none. */
  readonly paid: Money | null;
  readonly transactionId: string | null;
  readonly accountId: string | null;
  readonly categoryId: string | null;
  readonly active: boolean;
};

export type MonthView = {
  readonly totalsByCurrency: readonly CurrencyTotals[];
  readonly categorySpend: readonly CategorySpend[];
  readonly expectations: readonly IncomeExpectation[];
  readonly plans: readonly IncomePlan[];
  readonly estimateInHomeCurrency: HomeCurrencyEstimate | null;
  /** Spending and income in the home currency. Null when a rate is missing, like the net above. */
  readonly expenseInHomeCurrency: HomeCurrencyEstimate | null;
  readonly incomeInHomeCurrency: HomeCurrencyEstimate | null;
  /** Null when the month before has no entries. */
  readonly previous: PreviousMonth | null;
  readonly daily: readonly DailySpend[];
  readonly limits: readonly LimitRow[];
  readonly regular: readonly RegularRow[];
  /** Empty unless more than one person wrote this month. */
  readonly byPerson: readonly PersonSpend[];
  readonly entries: number;
};

export type EntryKind = "expense" | "income" | "refund";

export type NewEntry = {
  readonly id: string;
  readonly kind: EntryKind;
  readonly amountMinor: number;
  readonly accountId: string;
  readonly categoryId: string | null;
  readonly description: string;
  readonly day?: string;
};

export type EntryPatch = {
  readonly categoryId?: string | null;
  /** An account in another currency needs `amountMinor` in that currency. */
  readonly accountId?: string;
  readonly amountMinor?: number;
  readonly description?: string;
  readonly kind?: EntryKind;
  readonly day?: string;
};

export type NewTransfer = {
  readonly id: string;
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly amountMinor: number;
  /** Required when the accounts hold different currencies. */
  readonly arrivalMinor?: number;
  readonly day?: string;
  readonly description?: string;
};

/** Something this person writes often, as it was written last. */
export type Suggestion = {
  readonly description: string;
  readonly kind: "expense" | "income";
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
  readonly categoryId: string | null;
  readonly accountId: string;
  readonly uses: number;
};

export type NewPlan = {
  readonly id?: string;
  readonly name: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly dayOfMonth: number;
  readonly accountId: string | null;
  readonly recurrence: PlanRecurrence;
  readonly startMonth?: string;
  readonly remind?: boolean;
};

export type PlanPatch = {
  readonly name?: string;
  readonly amountMinor?: number;
  readonly currency?: string;
  readonly dayOfMonth?: number;
  /** Moves a one-time income to another month. */
  readonly startMonth?: string;
  readonly accountId?: string | null;
  readonly remind?: boolean;
  readonly active?: boolean;
};

export type NewRegular = {
  readonly id: string;
  readonly name: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly dayOfMonth: number;
  readonly accountId: string | null;
  readonly categoryId: string | null;
  readonly startMonth?: string;
};

export type RegularPatch = {
  readonly name?: string;
  readonly amountMinor?: number;
  readonly currency?: string;
  readonly dayOfMonth?: number;
  readonly accountId?: string | null;
  readonly categoryId?: string | null;
  readonly active?: boolean;
};

export type RegularStep = {
  readonly action: "pay" | "skip" | "reopen";
  readonly accountId?: string;
  /** When this month's bill differs from the usual one. */
  readonly amountMinor?: number;
  readonly day?: string;
};

export type PersonSettingsPatch = {
  readonly defaultAccountId?: string | null;
  readonly notifyShared?: boolean;
  readonly reminderMinute?: number | null;
  readonly weeklyDigest?: boolean;
};

export type InviteRow = { readonly id: string; readonly createdAt: string; readonly expiresAt: string };
export type NewInvite = { readonly id: string; readonly link: string; readonly expiresAt: string };

export type SetupInput = {
  readonly homeCurrency: string;
  readonly timeZone: string;
  readonly starterAccounts: boolean;
};

let initData = "";

export function setInitData(value: string): void {
  initData = value;
}

export function errorText(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return "Сессия истекла. Закройте приложение и откройте его из чата снова.";
    }
    const message = error.message.trim();
    if (message.length > 0 && message.length <= 180 && !message.includes("\n")) return message;
  }
  return fallback;
}

export async function getMe(): Promise<Me> {
  return readMe(await request("/me"));
}

export async function setup(input: SetupInput): Promise<User> {
  const row = asRecord(await send("POST", "/setup", input));
  const user = readUser(row.user);
  if (!user || row.onboardingStep !== null) throw new ApiError(200, UNREADABLE);
  return user;
}

export async function updateSettings(patch: {
  readonly homeCurrency?: string;
  readonly timeZone?: string;
  readonly defaultAccountId?: string | null;
}): Promise<{ readonly user: User; readonly defaultAccountId: string | null }> {
  const row = asRecord(await send("PATCH", "/settings", patch));
  return { user: required(readUser(row.user)), defaultAccountId: readNullableId(row.defaultAccountId) };
}

export async function updatePerson(
  patch: PersonSettingsPatch,
): Promise<{ readonly person: Person; readonly defaultAccountId: string | null }> {
  const row = asRecord(await send("PATCH", "/me/settings", patch));
  return { person: required(readPerson(row.person)), defaultAccountId: readNullableId(row.defaultAccountId) };
}

export async function getMonth(month: string): Promise<MonthView> {
  return readMonth(await request(`/month?month=${encodeURIComponent(month)}`));
}

/** Every plan and regular payment, also those switched off. */
export async function getPlans(): Promise<{
  readonly plans: readonly IncomePlan[];
  readonly regular: readonly RegularPayment[];
}> {
  const row = asRecord(await request("/plans"));
  return {
    plans: readRows(requireArray(row, "plans"), readPlan),
    regular: readRows(requireArray(row, "regular"), readRegularPayment),
  };
}

export async function createPlan(input: NewPlan): Promise<IncomePlan> {
  return required(readPlan(asRecord(await send("POST", "/plans", input)).plan));
}

export async function updatePlan(id: string, patch: PlanPatch): Promise<IncomePlan> {
  const body = await send("PATCH", `/plans/${encodeURIComponent(id)}`, patch);
  return required(readPlan(asRecord(body).plan));
}

export async function updateExpectationStatus(id: string, status: ExpectationStatus): Promise<IncomeExpectation> {
  const body = await send("PATCH", `/expectations/${encodeURIComponent(id)}`, { status });
  return required(readExpectation(asRecord(body).expectation));
}

/** How a payment or an income went, where that differs from the plan. */
export type SettledDetails = { readonly accountId?: string; readonly amountMinor?: number; readonly day?: string };

/** The entry behind a line, and whether this request has recorded it. */
export type Settled = { readonly transaction: Transaction | null; readonly created: boolean };

/**
 * Closes the line of an expected income: with an income that is written already, or else by recording it.
 * `created` tells which it was. Asking again returns the same entry.
 */
export async function receiveExpectation(id: string, details: SettledDetails): Promise<Settled> {
  const body = asRecord(await send("POST", `/expectations/${encodeURIComponent(id)}/receive`, details));
  const transaction = body.transaction === null ? null : required(readTransaction(body.transaction));
  return { transaction, created: body.created === true };
}

export async function createRegular(input: NewRegular): Promise<RegularPayment> {
  return required(readRegularPayment(asRecord(await send("POST", "/regular", input)).payment));
}

export async function updateRegular(id: string, patch: RegularPatch): Promise<RegularPayment> {
  const body = await send("PATCH", `/regular/${encodeURIComponent(id)}`, patch);
  return required(readRegularPayment(asRecord(body).payment));
}

/** Entries already recorded for the payment stay. */
export async function deleteRegular(id: string): Promise<void> {
  await send("DELETE", `/regular/${encodeURIComponent(id)}`);
}

/** Pays, skips or reopens one month. `created` is false when an entry pays it already; that entry comes back. */
export async function settleRegular(id: string, month: string, step: RegularStep): Promise<Settled> {
  const path = `/regular/${encodeURIComponent(id)}/months/${encodeURIComponent(month)}`;
  const body = asRecord(await send("POST", path, step));
  const transaction = body.transaction === null ? null : required(readTransaction(body.transaction));
  // A server one release behind does not tell.
  return { transaction, created: orWhenAbsent(body.created, transaction !== null, readBoolean) };
}

export async function getLimits(): Promise<readonly CategoryLimit[]> {
  return readRows(requireArray(asRecord(await request("/limits")), "limits"), readLimit);
}

/** Null removes the limit. Returns all limits after the change. */
export async function setLimit(input: {
  readonly categoryId: string;
  readonly currency: string;
  readonly amountMinor: number | null;
}): Promise<readonly CategoryLimit[]> {
  return readRows(requireArray(asRecord(await send("PUT", "/limits", input)), "limits"), readLimit);
}

export async function getTransactions(month: string): Promise<readonly Transaction[]> {
  const body = await request(`/transactions?month=${encodeURIComponent(month)}`);
  return readRows(requireArray(asRecord(body), "transactions"), readTransaction);
}

/** Looks through all months, newest first. `more` means the list was cut. */
export async function searchTransactions(
  text: string,
): Promise<{ readonly transactions: readonly Transaction[]; readonly more: boolean }> {
  const row = asRecord(await request(`/search?q=${encodeURIComponent(text)}`));
  return {
    transactions: readRows(requireArray(row, "transactions"), readTransaction),
    more: required(readBoolean(row.more)),
  };
}

export async function getSuggestions(): Promise<readonly Suggestion[]> {
  return readRows(requireArray(asRecord(await request("/suggestions")), "entries"), readSuggestion);
}

export async function createTransaction(input: NewEntry): Promise<Transaction> {
  return required(readTransaction(asRecord(await send("POST", "/transactions", input)).transaction));
}

export async function createTransfer(input: NewTransfer): Promise<readonly [Transaction, Transaction]> {
  const body = await send("POST", "/transfers", input);
  const [outflow, inflow] = readRows(requireArray(asRecord(body), "transactions"), readTransaction);
  if (outflow === undefined || inflow === undefined) throw new ApiError(200, UNREADABLE);
  return [outflow, inflow];
}

export async function updateTransaction(id: string, patch: EntryPatch): Promise<Transaction> {
  const body = await send("PATCH", `/transactions/${encodeURIComponent(id)}`, patch);
  return required(readTransaction(asRecord(body).transaction));
}

/** Sets or clears the category of many transactions. Returns how many rows changed. */
export async function categorizeTransactions(ids: readonly string[], categoryId: string | null): Promise<number> {
  const body = await send("POST", "/transactions/categorize", { ids, categoryId });
  return required(readInteger(asRecord(body).updated));
}

/** Returns the ids that were removed: both legs for a transfer, nothing when it was already gone. */
export async function deleteTransaction(id: string): Promise<readonly string[]> {
  const body = await send("DELETE", `/transactions/${encodeURIComponent(id)}`);
  return readRows(requireArray(asRecord(body), "deleted"), readId);
}

export async function createAccount(input: {
  readonly id?: string;
  readonly name: string;
  readonly currency: string;
  readonly balanceMinor?: number | null;
}): Promise<AccountRow> {
  const body = await send("POST", "/accounts", input);
  return required(readAccount(asRecord(body).account));
}

/** `balanceMinor` states what the account holds now; null stops showing a balance. */
export async function updateAccount(
  id: string,
  patch: { readonly name?: string; readonly archived?: boolean; readonly balanceMinor?: number | null },
): Promise<{ readonly account: AccountRow; readonly defaultAccountId: string | null }> {
  const row = asRecord(await send("PATCH", `/accounts/${encodeURIComponent(id)}`, patch));
  return { account: required(readAccount(row.account)), defaultAccountId: readNullableId(row.defaultAccountId) };
}

/** Only an account without entries can be deleted. */
export async function deleteAccount(id: string): Promise<void> {
  await send("DELETE", `/accounts/${encodeURIComponent(id)}`);
}

export async function createCategory(name: string, id?: string): Promise<Category> {
  const body = await send("POST", "/categories", { id, name });
  return required(readCategory(asRecord(body).category));
}

export async function renameCategory(id: string, name: string): Promise<Category> {
  const body = await send("PATCH", `/categories/${encodeURIComponent(id)}`, { name });
  return required(readCategory(asRecord(body).category));
}

export async function deleteCategory(id: string): Promise<void> {
  await send("DELETE", `/categories/${encodeURIComponent(id)}`);
}

/** Invitations that still work, newest first. Owner only. */
export async function getInvites(): Promise<readonly InviteRow[]> {
  return readRows(requireArray(asRecord(await request("/invites")), "invites"), readInvite);
}

/** The link is shown once: the server keeps only its hash. */
export async function createInvite(): Promise<NewInvite> {
  const row = asRecord(await send("POST", "/invites"));
  const link = typeof row.link === "string" && row.link.startsWith("https://t.me/") ? row.link : null;
  return { id: required(readId(row.id)), link: required(link), expiresAt: required(readInstant(row.expiresAt)) };
}

/** False when the invitation no longer worked anyway. */
export async function revokeInvite(id: string): Promise<boolean> {
  const body = await send("DELETE", `/invites/${encodeURIComponent(id)}`);
  return required(readBoolean(asRecord(body).revoked));
}

/** Takes a member out of the ledger. What they entered stays. */
export async function removePerson(telegramId: number): Promise<boolean> {
  return required(readBoolean(asRecord(await send("DELETE", `/people/${telegramId}`)).removed));
}

/** Asked again after a lost answer, the server finds nothing to leave, and that is what was wanted. */
export async function leaveLedger(): Promise<void> {
  try {
    await send("POST", "/leave");
  } catch (error) {
    if (!(error instanceof ApiError) || (error.code !== "no_access" && error.code !== "conflict")) throw error;
  }
}

/** Asks the bot to send the entries as a file into the chat: one month, or everything without `month`. */
export async function sendExport(month?: string): Promise<void> {
  await send("POST", "/export", { month });
}

function send(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<unknown> {
  return request(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
}

/**
 * One API call with a time limit. A read that fails on the network is tried once more;
 * a write is not, because the first attempt may have reached the server.
 */
async function request(path: string, init?: { method?: string; body?: string }, attempt = 0): Promise<unknown> {
  const headers = new Headers({ Accept: "application/json", Authorization: `tma ${initData}` });
  if (init?.body !== undefined) headers.set("Content-Type", "application/json");
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: init?.method ?? "GET",
      body: init?.body,
      headers,
      cache: "no-store",
      signal: abort.signal,
    });
  } catch {
    const isRead = init?.method === undefined;
    if (isRead && attempt === 0 && !abort.signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      return request(path, init, 1);
    }
    throw new ApiError(0, abort.signal.aborted ? "Сервер не ответил. Попробуйте ещё раз." : "Нет соединения.");
  } finally {
    clearTimeout(timer);
  }
  const text = await response.text();
  const body = text.trim() === "" ? null : parseJson(text, response.ok);
  if (!response.ok) {
    const { code } = asRecord(body);
    const message = messageFromBody(body) ?? "Не удалось выполнить запрос.";
    throw new ApiError(response.status, message, typeof code === "string" ? code : "");
  }
  return body;
}

function parseJson(text: string, strict: boolean): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // A proxy error page is not JSON; the status code already says what happened.
    if (!strict) return null;
    throw new ApiError(200, UNREADABLE);
  }
}

function messageFromBody(body: unknown): string | null {
  const sentence = asRecord(body).error;
  if (typeof sentence !== "string") return null;
  const message = sentence.trim();
  if (message.length === 0 || message.includes("\n")) return null;
  return message;
}

function readMe(body: unknown): Me {
  const row = asRecord(body);
  if (typeof row.ready !== "boolean") throw new ApiError(200, UNREADABLE);
  const user = row.user === null ? null : readUser(row.user);
  if (row.user !== null && user === null) throw new ApiError(200, UNREADABLE);
  if (row.ready && user === null) throw new ApiError(200, UNREADABLE);
  return {
    ready: row.ready,
    user,
    onboardingStep: readOnboardingStep(row.onboardingStep),
    accounts: readRows(requireArray(row, "accounts"), readAccount),
    categories: readRows(requireArray(row, "categories"), readCategory),
    defaultAccountId: readNullableId(row.defaultAccountId),
    version: typeof row.version === "string" ? row.version : "",
    // A server one release behind knows only owners and sends none of what follows.
    role: orWhenAbsent(row.role, "owner", readRole),
    person: orWhenAbsent(row.person, unknownPerson(readInteger(row.telegramId) ?? user?.telegramId ?? 0), readPerson),
    people: readRows(arrayOrEmpty(row, "people"), readLedgerPerson),
    canInvite: orWhenAbsent(row.canInvite, false, readBoolean),
  };
}

function unknownPerson(telegramId: number): Person {
  return {
    telegramId,
    name: "",
    notifyShared: false,
    reminderMinute: null,
    weeklyDigest: false,
    defaultAccountId: null,
  };
}

function readMonth(body: unknown): MonthView {
  const row = asRecord(body);
  const month = asRecord(row.month);
  if (readInteger(month.year) === null || readInteger(month.month) === null) throw new ApiError(200, UNREADABLE);
  const totals = readRows(requireArray(row, "totalsByCurrency"), readCurrencyTotals);
  return {
    totalsByCurrency: totals,
    categorySpend: readRows(requireArray(row, "categorySpend"), readCategorySpend),
    expectations: readRows(requireArray(row, "expectations"), readExpectation),
    plans: readRows(requireArray(row, "plans"), readPlan),
    estimateInHomeCurrency: readEstimate(row.estimateInHomeCurrency),
    // A server one or two releases behind does not send what follows; the screen then shows less.
    expenseInHomeCurrency: readEstimate(row.expenseInHomeCurrency ?? null),
    incomeInHomeCurrency: readEstimate(row.incomeInHomeCurrency ?? null),
    previous: row.previous == null ? null : required(readPrevious(row.previous)),
    daily: readRows(arrayOrEmpty(row, "daily"), readDailySpend),
    limits: readRows(arrayOrEmpty(row, "limits"), readLimitRow),
    regular: readRows(arrayOrEmpty(row, "regular"), readRegularRow),
    byPerson: readRows(arrayOrEmpty(row, "byPerson"), readPersonSpend),
    // Every currency with totals has at least one entry, so a month with entries never looks empty.
    entries: orWhenAbsent(row.entries, totals.length, readCount),
  };
}

function readPrevious(value: unknown): PreviousMonth | null {
  const row = asRecord(value);
  const throughDay = row.throughDay === null ? null : (readDay(row.throughDay) ?? undefined);
  if (throughDay === undefined) return null;
  return {
    totalsByCurrency: readRows(requireArray(row, "totalsByCurrency"), readCurrencyTotals),
    throughDay,
    expenseInHomeCurrency: readEstimate(row.expenseInHomeCurrency ?? null),
  };
}

function readDailySpend(value: unknown): DailySpend | null {
  const row = asRecord(value);
  const day = readDay(row.day);
  const currency = readCurrency(row.currency);
  const expenseMinor = readInteger(row.expenseMinor);
  if (day === null || !currency || expenseMinor === null) return null;
  return { day, currency, expenseMinor };
}

function readPersonSpend(value: unknown): PersonSpend | null {
  const row = asRecord(value);
  const telegramId = readInteger(row.telegramId);
  const currency = readCurrency(row.currency);
  const expenseMinor = readInteger(row.expenseMinor);
  if (telegramId === null || !currency || expenseMinor === null) return null;
  return { telegramId, currency, expenseMinor };
}

function readLimit(value: unknown): CategoryLimit | null {
  const row = asRecord(value);
  const id = readId(row.id);
  const categoryId = readId(row.categoryId);
  const currency = readCurrency(row.currency);
  const amountMinor = readAmount(row.amountMinor);
  if (!id || !categoryId || !currency || amountMinor === null) return null;
  return { id, userId: readId(row.userId) ?? "", categoryId, currency, amountMinor };
}

function readLimitRow(value: unknown): LimitRow | null {
  const limit = readLimit(value);
  const spentMinor = readInteger(asRecord(value).spentMinor);
  if (limit === null || spentMinor === null) return null;
  const { id, categoryId, currency, amountMinor } = limit;
  return { id, categoryId, currency, amountMinor, spentMinor };
}

/** What a regular payment and one month of it have in common. */
function readPaymentTerms(row: Record<string, unknown>) {
  const name = readName(row.name);
  const amountMinor = readAmount(row.amountMinor);
  const currency = readCurrency(row.currency);
  const dayOfMonth = readDay(row.dayOfMonth);
  const active = readBoolean(row.active);
  if (!name || amountMinor === null || !currency || dayOfMonth === null || active === null) return null;
  if (!("accountId" in row) || !("categoryId" in row)) return null;
  const accountId = readNullableId(row.accountId);
  const categoryId = readNullableId(row.categoryId);
  return { name, amountMinor, currency, dayOfMonth, active, accountId, categoryId };
}

function readRegularRow(value: unknown): RegularRow | null {
  const row = asRecord(value);
  const terms = readPaymentTerms(row);
  const paymentId = readId(row.paymentId);
  const status = readRegularStatus(row.status);
  // A server one release behind does not send what was paid.
  const paid = row.paid == null ? null : required(readMoney(row.paid));
  if (terms === null || !paymentId || !status || !("transactionId" in row)) return null;
  return { ...terms, paymentId, status, paid, transactionId: readNullableId(row.transactionId) };
}

function readRegularPayment(value: unknown): RegularPayment | null {
  const row = asRecord(value);
  const terms = readPaymentTerms(row);
  const id = readId(row.id);
  const startYear = readInteger(row.startYear);
  const startMonth = readInteger(row.startMonth);
  if (terms === null || !id || startYear === null || startMonth === null || startMonth < 1 || startMonth > 12) {
    return null;
  }
  const createdBy = readInteger(row.createdBy);
  return { ...terms, id, userId: readId(row.userId) ?? "", startYear, startMonth, createdBy };
}

function readSuggestion(value: unknown): Suggestion | null {
  const row = asRecord(value);
  const description = readName(row.description);
  const kind = readKind(row.kind);
  const amountMinor = readAmount(row.amountMinor);
  const currency = readCurrency(row.currency);
  const accountId = readId(row.accountId);
  const uses = readCount(row.uses);
  if (!description || (kind !== "expense" && kind !== "income") || amountMinor === null || !currency) return null;
  if (!accountId || uses === null || !("categoryId" in row)) return null;
  return { description, kind, amountMinor, currency, categoryId: readNullableId(row.categoryId), accountId, uses };
}

function readPerson(value: unknown): Person | null {
  const row = asRecord(value);
  const telegramId = readInteger(row.telegramId);
  const notifyShared = readBoolean(row.notifyShared);
  const weeklyDigest = readBoolean(row.weeklyDigest);
  if (telegramId === null || typeof row.name !== "string" || notifyShared === null || weeklyDigest === null) {
    return null;
  }
  if (row.reminderMinute !== null && readCount(row.reminderMinute) === null) return null;
  return {
    telegramId,
    name: row.name,
    notifyShared,
    reminderMinute: readCount(row.reminderMinute),
    weeklyDigest,
    defaultAccountId: readNullableId(row.defaultAccountId),
  };
}

function readLedgerPerson(value: unknown): LedgerPersonRow | null {
  const row = asRecord(value);
  const telegramId = readInteger(row.telegramId);
  const role = readRole(row.role);
  const active = readBoolean(row.active);
  if (telegramId === null || typeof row.name !== "string" || !role || active === null) return null;
  return { telegramId, name: row.name, role, active, joinedAt: readInstant(row.joinedAt) };
}

function readInvite(value: unknown): InviteRow | null {
  const row = asRecord(value);
  const id = readId(row.id);
  const createdAt = readInstant(row.createdAt);
  const expiresAt = readInstant(row.expiresAt);
  return id && createdAt && expiresAt ? { id, createdAt, expiresAt } : null;
}

function readPlan(value: unknown): IncomePlan | null {
  const row = asRecord(value);
  const id = readId(row.id);
  const name = readName(row.name);
  const amountMinor = readInteger(row.amountMinor);
  const currency = readCurrency(row.currency);
  const dayOfMonth = readDay(row.dayOfMonth);
  const recurrence = readRecurrence(row.recurrence);
  const startYear = readInteger(row.startYear);
  const startMonth = readInteger(row.startMonth);
  const remind = readBoolean(row.remind);
  const active = readBoolean(row.active);
  if (
    !id ||
    !name ||
    amountMinor === null ||
    amountMinor <= 0 ||
    !currency ||
    dayOfMonth === null ||
    !recurrence ||
    startYear === null ||
    startMonth === null ||
    startMonth < 1 ||
    startMonth > 12 ||
    remind === null ||
    active === null
  ) {
    return null;
  }
  if (!("accountId" in row)) return null;
  return {
    id,
    userId: readId(row.userId) ?? "",
    name,
    amountMinor,
    currency,
    dayOfMonth,
    accountId: readNullableId(row.accountId),
    recurrence,
    startYear,
    startMonth,
    remind,
    active,
  };
}

function readExpectation(value: unknown): IncomeExpectation | null {
  const row = asRecord(value);
  const id = readId(row.id);
  const name = readName(row.name);
  const expectedMinor = readInteger(row.expectedMinor);
  const receivedMinor = readInteger(row.receivedMinor);
  const currency = readCurrency(row.currency);
  const dayOfMonth = readDay(row.dayOfMonth);
  const status = readStatus(row.status);
  const year = readInteger(row.year);
  const month = readInteger(row.month);
  if (
    !id ||
    !name ||
    expectedMinor === null ||
    expectedMinor <= 0 ||
    receivedMinor === null ||
    receivedMinor < 0 ||
    !currency ||
    dayOfMonth === null ||
    !status ||
    year === null ||
    month === null ||
    month < 1 ||
    month > 12
  ) {
    return null;
  }
  if (!("planId" in row) || !("accountId" in row) || !("matchedTransactionId" in row)) return null;
  return {
    id,
    userId: readId(row.userId) ?? "",
    planId: readNullableId(row.planId),
    year,
    month,
    name,
    expectedMinor,
    receivedMinor,
    currency,
    accountId: readNullableId(row.accountId),
    dayOfMonth,
    status,
    matchedTransactionId: readNullableId(row.matchedTransactionId),
  };
}

function readCurrencyTotals(value: unknown): CurrencyTotals | null {
  const row = asRecord(value);
  const currency = readCurrency(row.currency);
  const incomeMinor = readInteger(row.incomeMinor);
  const expenseMinor = readInteger(row.expenseMinor);
  if (!currency || incomeMinor === null || expenseMinor === null) return null;
  return { currency, incomeMinor, expenseMinor };
}

function readCategorySpend(value: unknown): CategorySpend | null {
  const row = asRecord(value);
  const currency = readCurrency(row.currency);
  const spentMinor = readInteger(row.spentMinor);
  if (!currency || spentMinor === null || !("categoryId" in row)) return null;
  return { categoryId: readNullableId(row.categoryId), currency, spentMinor };
}

function readEstimate(value: unknown): HomeCurrencyEstimate | null {
  if (value === null) return null;
  if (value === undefined) throw new ApiError(200, UNREADABLE);
  const estimate = asRecord(value);
  if (estimate.kind !== "estimate") throw new ApiError(200, UNREADABLE);
  const minor = readInteger(estimate.minor);
  const currency = readCurrency(estimate.currency);
  const asOf = readNullableText(estimate.asOf);
  const source = readNullableText(estimate.source);
  const usedConversion = readBoolean(estimate.usedConversion);
  if (minor === null || !currency || asOf === undefined || source === undefined || usedConversion === null) {
    throw new ApiError(200, UNREADABLE);
  }
  return { kind: "estimate", minor, currency, asOf, source, usedConversion };
}

function readTransaction(value: unknown): Transaction | null {
  const row = asRecord(value);
  const id = readId(row.id);
  const accountId = readId(row.accountId);
  const amountMinor = readInteger(row.amountMinor);
  const currency = readCurrency(row.currency);
  const kind = readKind(row.kind);
  const direction = readDirection(row.direction);
  const occurredAt = typeof row.occurredAt === "string" && row.occurredAt.length > 0 ? row.occurredAt : null;
  const description = typeof row.description === "string" ? row.description : null;
  const importIdentity = readImport(row.importIdentity);
  if (
    !id ||
    !accountId ||
    amountMinor === null ||
    amountMinor <= 0 ||
    !currency ||
    !kind ||
    !direction ||
    !occurredAt ||
    description === null ||
    importIdentity === undefined ||
    !("categoryId" in row)
  ) {
    return null;
  }
  return {
    id,
    userId: readId(row.userId) ?? "",
    accountId,
    categoryId: readNullableId(row.categoryId),
    amountMinor,
    currency,
    direction,
    kind,
    transferGroupId: readNullableId(row.transferGroupId),
    refundOfTransactionId: readNullableId(row.refundOfTransactionId),
    occurredAt,
    description,
    createdAt: typeof row.createdAt === "string" ? row.createdAt : occurredAt,
    importIdentity,
    createdBy: readInteger(row.createdBy),
  };
}

function readAccount(value: unknown): AccountRow | null {
  const row = asRecord(value);
  const id = readId(row.id);
  const name = readName(row.name);
  const currency = readCurrency(row.currency);
  const archived = readBoolean(row.archived);
  if (!id || !name || !currency || archived === null) return null;
  if (row.balanceMinor != null && readInteger(row.balanceMinor) === null) return null;
  return {
    id,
    userId: readId(row.userId) ?? "",
    currency,
    name,
    archived,
    openingMinor: readInteger(row.openingMinor),
    createdAt: typeof row.createdAt === "string" ? row.createdAt : "",
    balanceMinor: readInteger(row.balanceMinor),
    entries: orWhenAbsent(row.entries, 0, readCount),
  };
}

function readCategory(value: unknown): Category | null {
  const row = asRecord(value);
  const id = readId(row.id);
  const name = readName(row.name);
  if (!id || !name) return null;
  return {
    id,
    userId: readId(row.userId) ?? "",
    name,
    createdAt: typeof row.createdAt === "string" ? row.createdAt : "",
  };
}

function readUser(value: unknown): User | null {
  const row = asRecord(value);
  const id = readId(row.id);
  const homeCurrency = readCurrency(row.homeCurrency);
  const timeZone = typeof row.timeZone === "string" && row.timeZone.length > 0 ? row.timeZone : null;
  if (!id || !homeCurrency || !timeZone) return null;
  if (row.telegramId !== null && row.telegramId !== undefined && readInteger(row.telegramId) === null) return null;
  const telegramId = row.telegramId === null || row.telegramId === undefined ? null : readInteger(row.telegramId);
  return { id, telegramId, homeCurrency, timeZone, createdAt: typeof row.createdAt === "string" ? row.createdAt : "" };
}

function readRows<T>(items: readonly unknown[], read: (value: unknown) => T | null): readonly T[] {
  const rows: T[] = [];
  for (const item of items) {
    const row = read(item);
    if (row === null) throw new ApiError(200, UNREADABLE);
    rows.push(row);
  }
  return rows;
}

function required<T>(value: T | null): T {
  if (value === null) throw new ApiError(200, UNREADABLE);
  return value;
}

function requireArray(row: Record<string, unknown>, key: string): unknown[] {
  const value = row[key];
  if (!Array.isArray(value)) throw new ApiError(200, UNREADABLE);
  return value;
}

/** For lists the previous release of the server does not send. */
function arrayOrEmpty(row: Record<string, unknown>, key: string): readonly unknown[] {
  return row[key] === undefined ? [] : requireArray(row, key);
}

/** `fallback` when the server did not send the field at all. A value of the wrong shape is still refused. */
function orWhenAbsent<T>(value: unknown, fallback: T, read: (value: unknown) => T | null): T {
  return value === undefined ? fallback : required(read(value));
}

function readImport(value: unknown): ImportIdentity | null | undefined {
  if (value === null) return null;
  if (typeof value !== "object") return undefined;
  const row = asRecord(value);
  const source = readId(row.source);
  const externalKey = readId(row.externalKey);
  if (!source || !externalKey) return undefined;
  return { source, externalKey };
}

function readKind(value: unknown): TransactionKind | null {
  if (value === "expense" || value === "income" || value === "refund" || value === "transfer") return value;
  return null;
}

function readDirection(value: unknown): Direction | null {
  if (value === "inflow" || value === "outflow") return value;
  return null;
}

function readRecurrence(value: unknown): PlanRecurrence | null {
  if (value === "monthly" || value === "once") return value;
  return null;
}

function readStatus(value: unknown): ExpectationStatus | null {
  if (value === "expected" || value === "received" || value === "partial" || value === "skipped") return value;
  return null;
}

function readRegularStatus(value: unknown): RegularPaymentStatus | null {
  if (value === "due" || value === "recorded" || value === "skipped") return value;
  return null;
}

function readRole(value: unknown): LedgerRole | null {
  if (value === "owner" || value === "member") return value;
  return null;
}

function readOnboardingStep(value: unknown): OnboardingStep | null {
  if (value === null) return null;
  if (value === "currency" || value === "timezone" || value === "accounts") return value;
  throw new ApiError(200, UNREADABLE);
}

function readCurrency(value: unknown): CurrencyCode | null {
  if (typeof value !== "string" || !/^[A-Z]{3}$/.test(value)) return null;
  return value;
}

function readDay(value: unknown): number | null {
  const day = readInteger(value);
  if (day === null || day < 1 || day > 31) return null;
  return day;
}

function readInteger(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return null;
  return value;
}

function readMoney(value: unknown): Money | null {
  const row = asRecord(value);
  const minor = readAmount(row.minor);
  const currency = readCurrency(row.currency);
  return minor === null || !currency ? null : { minor, currency };
}

/** An amount of money, always above zero: kind and direction carry the sign. */
function readAmount(value: unknown): number | null {
  const minor = readInteger(value);
  return minor === null || minor <= 0 ? null : minor;
}

function readCount(value: unknown): number | null {
  const count = readInteger(value);
  return count === null || count < 0 ? null : count;
}

function readInstant(value: unknown): string | null {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null;
}

function readBoolean(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  return null;
}

function readId(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  return value;
}

function readNullableId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return readId(value);
}

function readNullableText(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === "string" && value.trim() !== "") return value;
  return undefined;
}

function readName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length === 0 ? null : name;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}
