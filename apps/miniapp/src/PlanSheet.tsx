import type { IncomePlan, RegularPayment } from "@mon22r/domain";
import { useId, useState } from "react";

import { deleteRegular, getPlans, updatePlan, updateRegular } from "./api";
import { firstAccount } from "./entries";
import { AccountField, AmountField, CategoryField, DayField, TextField, useForm } from "./fields";
import { amountProblem, formatAmount, formatDayOf, readAmount } from "./format";
import { useSession } from "./ledger";
import { onceDay, savePlan, saveRegular } from "./plans";
import { invalidate, useQuery } from "./store";
import { hapticError } from "./telegram";
import {
  Chips,
  ConfirmButton,
  FieldError,
  Notice,
  SaveButton,
  Sheet,
  Skeleton,
  SwitchRow,
  showToast,
  useAction,
} from "./ui";

type PlanType = "payment" | "income";
type Saved = RegularPayment | IncomePlan;

const DAYS = Array.from({ length: 31 }, (_, index) => index + 1);

const COPY = {
  payment: {
    fresh: "Новый платёж",
    saved: "Регулярный платёж",
    name: "За что",
    example: "Например, аренда",
    account: "С какого счёта",
    stop: "Остановить платёж",
    stopped: "Платёж остановлен",
    hint: "В этот день бот спросит, оплачен ли платёж. Сам он ничего не записывает.",
  },
  income: {
    fresh: "Ожидаемый доход",
    saved: "Ожидаемый доход",
    name: "Откуда",
    example: "Например, зарплата",
    account: "На какой счёт",
    stop: "Больше не ждать",
    stopped: "План остановлен",
    hint: "Доход попадёт в учёт, когда вы отметите, что он пришёл.",
  },
} as const;

/** Everything that comes back each month was changed: the lists of plans and every cached month. */
function plansChanged(): void {
  invalidate("plans");
  invalidate("month:");
}

export function usePlans() {
  return useQuery("plans", getPlans, "Не удалось загрузить планы.");
}

/** A regular payment or an expected income: a new one without `id`, otherwise the one it names. */
export function PlanSheet({ type, id, onClose }: { type: PlanType; id: string | null; onClose: () => void }) {
  const query = usePlans();
  if (id === null) return <PlanForm type={type} saved={null} onClose={onClose} />;
  const list: readonly Saved[] = (type === "payment" ? query.data?.regular : query.data?.plans) ?? [];
  const saved = list.find((item) => item.id === id);
  if (saved !== undefined) return <PlanForm type={type} saved={saved} onClose={onClose} />;
  return (
    <Sheet title={COPY[type].saved} onClose={onClose}>
      {query.error !== null ? (
        <Notice tone="problem" text={query.error} action={{ label: "Повторить", onClick: query.reload }} />
      ) : query.loading || query.data === undefined ? (
        <Skeleton blocks={[64, 48, 88]} />
      ) : (
        <Notice text="Этого плана уже нет." />
      )}
    </Sheet>
  );
}

function PlanForm({ type, saved, onClose }: { type: PlanType; saved: Saved | null; onClose: () => void }) {
  const { ledger, today } = useSession();
  const copy = COPY[type];
  const payment = saved !== null && "categoryId" in saved ? saved : null;
  const plan = saved !== null && "recurrence" in saved ? saved : null;
  const [id] = useState(() => crypto.randomUUID());
  const [usual] = useState(() => firstAccount(ledger.accounts, ledger.defaultAccountId, ledger.user.homeCurrency));
  const { form, edited, edit } = useForm({
    name: saved?.name ?? "",
    accountId: saved === null ? (usual?.id ?? null) : saved.accountId,
    currency: saved?.currency ?? usual?.currency ?? ledger.user.homeCurrency,
    amount: saved === null ? "" : formatAmount(saved.amountMinor, saved.currency),
    day: saved?.dayOfMonth ?? Number(today.slice(8, 10)),
    /** The day of a one-time income, which has a month of its own. */
    date: plan?.recurrence === "once" ? onceDay(plan) : today,
    categoryId: payment?.categoryId ?? null,
    recurrence: plan?.recurrence ?? "monthly",
    remind: plan?.remind ?? true,
  });
  const { amount, currency, accountId, day, date, categoryId, recurrence, remind } = form;
  const once = recurrence === "once";
  const unsaved =
    saved === null ? edited.name !== undefined || edited.amount !== undefined : Object.keys(edited).length > 0;
  const [problem, setProblem] = useState<{ readonly name?: string; readonly amount?: string }>({});
  const action = useAction();
  const dayId = useId();

  async function finish(write: () => Promise<unknown>, fallback: string, done: string) {
    const finished = await action.run(write, fallback);
    plansChanged();
    if (!finished) return;
    onClose();
    showToast(done);
  }

  function save() {
    const amountMinor = readAmount(amount, currency);
    const wrong = { name: form.name.trim() === "" ? "Укажите название." : "", amount: amountProblem(amount, currency) };
    if (wrong.name !== "" || wrong.amount !== "" || amountMinor === null) {
      hapticError();
      setProblem(wrong);
      return;
    }
    const name = form.name.trim();
    const terms = { name, amountMinor, currency, dayOfMonth: once ? Number(date.slice(8)) : day, accountId };
    const write = () =>
      type === "payment"
        ? saveRegular(id, { ...terms, categoryId }, payment)
        : savePlan(id, { ...terms, recurrence, remind, ...(once ? { startMonth: date.slice(0, 7) } : {}) }, plan);
    const added = once ? `Добавлено на ${formatDayOf(date, today)}: ${name}` : `${name}: добавлено`;
    void finish(write, "Не удалось сохранить.", saved === null ? added : "Изменения сохранены");
  }

  const setActive = (active: boolean) => {
    if (saved === null) return;
    const write = () => (type === "payment" ? updateRegular(saved.id, { active }) : updatePlan(saved.id, { active }));
    void finish(write, "Не удалось изменить план.", active ? `${saved.name}: снова в плане` : copy.stopped);
  };

  return (
    <Sheet
      title={saved === null ? copy.fresh : copy.saved}
      unsaved={unsaved}
      busy={action.busy}
      onClose={onClose}
      onSubmit={save}
      footer={
        <>
          <FieldError text={action.error} />
          <SaveButton label={saved === null ? "Добавить" : "Сохранить"} busy={action.busy} />
        </>
      }
    >
      <TextField
        label={copy.name}
        value={form.name}
        placeholder={copy.example}
        autoFocus={saved === null}
        disabled={action.busy}
        error={problem.name}
        onChange={(next) => {
          edit({ name: next });
          setProblem({});
        }}
      />
      <AmountField
        label="Сумма"
        value={amount}
        currency={currency}
        disabled={action.busy}
        error={problem.amount}
        onChange={(next) => {
          edit({ amount: next });
          setProblem({});
        }}
      />
      {type === "income" && saved === null ? (
        <div className="field">
          <span className="field-label" aria-hidden="true">
            Как часто
          </span>
          <Chips
            options={[
              { id: "monthly", label: "Каждый месяц" },
              { id: "once", label: "Один раз" },
            ]}
            value={recurrence}
            label="Как часто"
            wrap
            disabled={action.busy}
            onChange={(next) => edit({ recurrence: next === "once" ? "once" : "monthly" })}
          />
        </div>
      ) : null}
      {once ? (
        <DayField value={date} ahead disabled={action.busy} onChange={(next) => edit({ date: next })} />
      ) : (
        <div className="field">
          <label className="field-label" htmlFor={dayId}>
            Какого числа
          </label>
          <select
            id={dayId}
            value={day}
            disabled={action.busy}
            onChange={(event) => edit({ day: Number(event.target.value) })}
          >
            {DAYS.map((value) => (
              <option key={value} value={value}>
                {value}-го числа
              </option>
            ))}
          </select>
          {day > 28 ? <p className="field-hint">В коротком месяце — в последний день.</p> : null}
        </div>
      )}
      <AccountField
        label={copy.account}
        value={accountId}
        disabled={action.busy}
        onChange={(account) => edit({ accountId: account.id, currency: account.currency })}
      >
        {saved !== null && saved.accountId === null ? (
          <button
            type="button"
            className="chip"
            aria-pressed={accountId === null}
            disabled={action.busy}
            onClick={() => edit({ accountId: null, currency: saved.currency })}
          >
            обычный счёт в {saved.currency}
          </button>
        ) : null}
      </AccountField>
      {type === "payment" ? (
        <CategoryField value={categoryId} disabled={action.busy} onChange={(next) => edit({ categoryId: next })} />
      ) : (
        <div className="card">
          <SwitchRow
            title="Напомнить в этот день"
            checked={remind}
            disabled={action.busy}
            onChange={(next) => edit({ remind: next })}
          />
        </div>
      )}
      <p className="section-note">{copy.hint}</p>
      {saved === null ? null : (
        <div className="stack tight">
          {saved.active ? (
            <ConfirmButton
              label={copy.stop}
              confirmLabel="Убрать из следующих месяцев"
              disabled={action.busy}
              onConfirm={() => setActive(false)}
            />
          ) : (
            <button
              type="button"
              className="button secondary"
              disabled={action.busy || unsaved}
              onClick={() => setActive(true)}
            >
              Возобновить
            </button>
          )}
          {payment !== null && !payment.active ? (
            <ConfirmButton
              label="Удалить платёж"
              confirmLabel="Удалить, записи останутся"
              disabled={action.busy}
              onConfirm={() =>
                void finish(() => deleteRegular(payment.id), "Не удалось удалить платёж.", "Платёж удалён")
              }
            />
          ) : null}
        </div>
      )}
    </Sheet>
  );
}
