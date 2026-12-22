import { useState } from "react";

import {
  deleteTransaction,
  errorText,
  getTransactions,
  type MonthView,
  receiveExpectation,
  type Settled,
  type SettledDetails,
  settleRegular,
  updateExpectationStatus,
} from "./api";
import { AccountField, AmountField, DayField, useForm } from "./fields";
import {
  amountProblem,
  compareMonths,
  dayOfMonth,
  formatAmount,
  formatDay,
  formatMinor,
  type MonthPoint,
  monthKey,
  monthOfDay,
  readAmount,
} from "./format";
import { useSession } from "./ledger";
import { amountOf, arrivalAccount, type DueItem, isOpen, splitDue } from "./month";
import { PlanSheet } from "./PlanSheet";
import { hapticError, hapticSuccess } from "./telegram";
import { FieldError, Icon, Sheet, showToast, useAction } from "./ui";

const DONE_LABEL = { recorded: "оплачено", received: "пришло", skipped: "пропущено" } as const;

const nameOf = (item: DueItem) => (item.type === "payment" ? item.payment.name : item.income.name);

function record(item: DueItem, point: MonthPoint, details: SettledDetails): Promise<Settled> {
  return item.type === "payment"
    ? settleRegular(item.id, monthKey(point), { action: "pay", ...details })
    : receiveExpectation(item.id, details);
}

/** Says what the entry says: it may have been there before, written in the chat or by somebody else. */
function settledLine(item: DueItem, { transaction, created }: Settled): string {
  const name = nameOf(item);
  if (!created && item.type === "income") return `${name}: доход уже был записан, план закрыт`;
  if (transaction === null) return `${name}: уже оплачено`;
  const amount = formatMinor(transaction.amountMinor, transaction.currency);
  return `${created ? "Записано" : "Уже оплачено"}: ${amount}, ${name}`;
}

function statusOf(item: DueItem): string {
  const { status } = item.type === "payment" ? item.payment : item.income;
  if (status === "recorded" || status === "received" || status === "skipped") return DONE_LABEL[status];
  return status === "partial" ? "пришло не всё" : "";
}

/** Regular payments and expected income of the month: what is open with its one tap, what is settled folded away. */
export function MonthPlans({ view, point }: { view: MonthView; point: MonthPoint }) {
  const session = useSession();
  const { today } = session;
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ readonly type: DueItem["type"]; readonly id: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { open, settled } = splitDue(view, point);
  const opened = [...open, ...settled].find((item) => item.id === openId);
  const distance = compareMonths(point, monthOfDay(today));
  if (open.length + settled.length === 0) return null;

  /** One tap: the usual amount and account, today. In a month that is over, the day it was due. */
  async function settle(item: DueItem) {
    setBusyId(item.id);
    const day = distance < 0 ? dayOfMonth(point, item.day) : today;
    try {
      const settled = await record(item, point, { day });
      const { transaction, created } = settled;
      hapticSuccess();
      showToast(
        settledLine(item, settled),
        // Only what this tap has recorded is for it to take back.
        created && transaction !== null ? { label: "Отменить", onClick: () => void takeBack(transaction.id) } : null,
      );
    } catch (caught) {
      hapticError();
      showToast(errorText(caught, "Не удалось записать."));
    } finally {
      session.entriesChanged();
      setBusyId(null);
    }
  }

  async function takeBack(entryId: string) {
    try {
      await deleteTransaction(entryId);
      hapticSuccess();
      showToast("Отменено");
    } catch (caught) {
      hapticError();
      showToast(errorText(caught, "Не удалось отменить."));
    } finally {
      session.entriesChanged();
    }
  }

  return (
    <section>
      <h2 className="section-head">Платежи и доходы</h2>
      {open.length > 0 ? (
        <div className="card rows">
          {open.map((item) => (
            <div className="due" key={item.id}>
              <DueRow item={item} point={point} onOpen={() => setOpenId(item.id)} />
              {distance > 0 ? null : (
                <button
                  type="button"
                  className="button compact soft"
                  disabled={busyId !== null}
                  aria-busy={busyId === item.id}
                  aria-label={`${item.type === "payment" ? "Оплачено" : "Пришло"}: ${nameOf(item)}`}
                  onClick={() => void settle(item)}
                >
                  {item.type === "payment" ? "Оплачено" : "Пришло"}
                </button>
              )}
            </div>
          ))}
        </div>
      ) : null}
      {settled.length > 0 ? (
        <details className="fold">
          <summary>
            Готово · {settled.length}
            <Icon name="forward" small />
          </summary>
          <div className="card rows">
            {settled.map((item) => (
              <DueRow key={item.id} item={item} point={point} onOpen={() => setOpenId(item.id)} />
            ))}
          </div>
        </details>
      ) : null}
      {opened === undefined ? null : (
        <DueSheet
          item={opened}
          point={point}
          onEdit={() => {
            setOpenId(null);
            const id = opened.type === "payment" ? opened.id : opened.income.planId;
            if (id !== null) setEditing({ type: opened.type, id });
          }}
          onClose={() => setOpenId(null)}
        />
      )}
      {editing === null ? null : <PlanSheet type={editing.type} id={editing.id} onClose={() => setEditing(null)} />}
    </section>
  );
}

function DueRow({ item, point, onOpen }: { item: DueItem; point: MonthPoint; onOpen: () => void }) {
  const { today } = useSession();
  const { minor, currency } = amountOf(item);
  const status = statusOf(item);
  const day = dayOfMonth(point, item.day);
  const settled = !isOpen(item);
  // In a month that is over every day has passed, so only this month's are worth pointing out.
  const late = !settled && day < today && day.slice(0, 7) === today.slice(0, 7);
  const when = day === today ? "сегодня" : late ? `${formatDay(day)}, срок прошёл` : formatDay(day);
  return (
    <button type="button" className={settled ? "row due-row quiet" : "row due-row"} onClick={onOpen}>
      <span className="row-title">{nameOf(item)}</span>
      <span className={item.type === "income" ? "amount inflow" : "amount"}>
        {item.type === "income" ? "+" : ""}
        {formatMinor(minor, currency)}
      </span>
      <span className={late || (!settled && day === today) ? "row-meta todo" : "row-meta"}>
        {[when, status].filter((part) => part !== "").join(" · ")}
      </span>
    </button>
  );
}

/** One line of the month: pay or receive it with other details, leave it out, bring it back, or change the plan. */
function DueSheet({
  item,
  point,
  onEdit,
  onClose,
}: {
  item: DueItem;
  point: MonthPoint;
  onEdit: () => void;
  onClose: () => void;
}) {
  const { today, entriesChanged, openEntry } = useSession();
  const action = useAction();
  const name = nameOf(item);
  const { minor, currency } = amountOf(item);
  const status = statusOf(item);
  const settled = !isOpen(item);
  const month = monthKey(point);
  const entryId = item.type === "payment" ? item.payment.transactionId : item.income.matchedTransactionId;

  /** Says `done`, or else what `write` returns. */
  async function finish(write: () => Promise<unknown>, done?: string) {
    let said = done;
    const saved = await action.run(async () => {
      const answer = await write();
      said ??= String(answer);
    }, "Не удалось сохранить.");
    entriesChanged();
    if (!saved || said === undefined) return;
    onClose();
    showToast(said);
  }

  /** A bill paid late has its entry in another month, usually this one. */
  async function showEntry(id: string) {
    await action.run(async () => {
      for (const key of new Set([month, monthKey(monthOfDay(today))])) {
        const entry = (await getTransactions(key)).find((candidate) => candidate.id === id);
        if (entry === undefined) continue;
        onClose();
        openEntry({ type: "entry", entry });
        return;
      }
      throw new Error("The entry is in some other month");
    }, "Не удалось открыть запись. Попробуйте найти её поиском.");
  }

  const skip = () =>
    item.type === "payment"
      ? settleRegular(item.id, month, { action: "skip" })
      : updateExpectationStatus(item.id, "skipped");
  const reopen = () =>
    item.type === "payment"
      ? settleRegular(item.id, month, { action: "reopen" })
      : updateExpectationStatus(item.id, "expected");

  const more = (
    <div className="stack tight">
      {settled ? (
        <>
          {entryId === null ? null : (
            <button
              type="button"
              className="button secondary"
              disabled={action.busy}
              onClick={() => void showEntry(entryId)}
            >
              Открыть запись
            </button>
          )}
          {item.type === "payment" && item.payment.status === "recorded" ? null : (
            <button
              type="button"
              className="button secondary"
              disabled={action.busy}
              onClick={() => void finish(reopen, `${name}: снова в плане`)}
            >
              Вернуть в план
            </button>
          )}
        </>
      ) : (
        <>
          {item.type === "income" ? (
            <button
              type="button"
              className="button secondary"
              disabled={action.busy}
              onClick={() =>
                void finish(() => updateExpectationStatus(item.id, "received"), `${name}: отмечено без записи`)
              }
            >
              Уже записано, только отметить
            </button>
          ) : null}
          <button
            type="button"
            className="button secondary"
            disabled={action.busy}
            onClick={() => void finish(skip, `${name}: пропущено в этом месяце`)}
          >
            {item.type === "payment" ? "Пропустить в этом месяце" : "Не придёт в этом месяце"}
          </button>
        </>
      )}
      {item.type === "income" && item.income.planId === null ? null : (
        <button type="button" className="button plain" disabled={action.busy} onClick={onEdit}>
          {item.type === "payment" ? "Изменить платёж" : "Изменить план"}
        </button>
      )}
    </div>
  );

  if (settled) {
    return (
      <Sheet title={name} onClose={onClose}>
        <p className="sheet-amount">
          {formatMinor(minor, currency)} <span className="sheet-status">{status}</span>
        </p>
        {more}
        <FieldError text={action.error} />
      </Sheet>
    );
  }
  return (
    <SettleForm
      item={item}
      point={point}
      more={more}
      busy={action.busy}
      onFinish={finish}
      onClose={onClose}
      error={action.error}
    />
  );
}

function SettleForm({
  item,
  point,
  more,
  busy,
  error,
  onFinish,
  onClose,
}: {
  item: DueItem;
  point: MonthPoint;
  more: React.ReactNode;
  busy: boolean;
  error: string;
  onFinish: (write: () => Promise<string>) => Promise<void>;
  onClose: () => void;
}) {
  const { ledger, today } = useSession();
  const { minor, currency } = amountOf(item);
  const planned = item.type === "payment" ? item.payment : item.income;
  const { form, edited, edit } = useForm({
    amount: formatAmount(minor, currency),
    accountId: arrivalAccount(planned, ledger.accounts, ledger.defaultAccountId)?.id ?? null,
    day: compareMonths(point, monthOfDay(today)) < 0 ? dayOfMonth(point, item.day) : today,
  });
  const { amount, accountId, day } = form;
  const [problem, setProblem] = useState<{ readonly amount?: string; readonly account?: string }>({});

  function submit() {
    const wrong = amountProblem(amount, currency);
    const amountMinor = readAmount(amount, currency);
    if (wrong !== "" || amountMinor === null || accountId === null) {
      hapticError();
      setProblem(
        wrong !== "" ? { amount: wrong } : { account: `Нет счёта в ${currency}. Добавьте его на вкладке «Счета».` },
      );
      return;
    }
    void onFinish(async () => settledLine(item, await record(item, point, { accountId, amountMinor, day })));
  }

  return (
    <Sheet
      title={nameOf(item)}
      unsaved={Object.keys(edited).length > 0}
      busy={busy}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <FieldError text={error} />
          <button type="submit" className="button" disabled={busy} aria-busy={busy}>
            {item.type === "payment" ? "Оплачено" : "Пришло"}
          </button>
        </>
      }
    >
      <AmountField
        label="Сумма"
        large
        value={amount}
        currency={currency}
        disabled={busy}
        error={problem.amount}
        onChange={(next) => {
          edit({ amount: next });
          setProblem({});
        }}
      />
      <AccountField
        label={item.type === "payment" ? "С какого счёта" : "На какой счёт"}
        value={accountId}
        currency={currency}
        disabled={busy}
        error={problem.account}
        onChange={(account) => {
          edit({ accountId: account.id });
          setProblem({});
        }}
      />
      <DayField value={day} disabled={busy} onChange={(next) => edit({ day: next })} />
      {more}
    </Sheet>
  );
}
