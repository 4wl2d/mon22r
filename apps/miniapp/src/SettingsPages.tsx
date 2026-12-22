import type { Category, CategoryLimit, IncomePlan, RegularPayment } from "@mon22r/domain";
import { useState } from "react";

import { deleteCategory, getLimits, renameCategory, setLimit } from "./api";
import { byName, categoryName, firstAccount } from "./entries";
import { AmountField, CategoryField, NewCategory, TextField, useForm } from "./fields";
import { amountProblem, formatAmount, formatDayOf, formatMinor, readAmount } from "./format";
import { useSession } from "./ledger";
import { PlanSheet, usePlans } from "./PlanSheet";
import { onceDay } from "./plans";
import { invalidate, type Query, useQuery } from "./store";
import { hapticError } from "./telegram";
import {
  AddRow,
  Chips,
  ConfirmButton,
  FieldError,
  Icon,
  LinkRow,
  Notice,
  SaveButton,
  Sheet,
  Skeleton,
  SubPage,
  showToast,
  useAction,
} from "./ui";

type PageProps = { onBack: () => void };

/** The first load of a page's list: grey blocks, or the problem with a retry. Null once there is data. */
function Loading<T>({ query }: { query: Query<T> }) {
  if (query.data !== undefined) return null;
  if (query.error === null) return <Skeleton blocks={[180]} />;
  return <Notice tone="problem" text={query.error} action={{ label: "Повторить", onClick: query.reload }} />;
}

export function PaymentsPage({ onBack }: PageProps) {
  return (
    <PlansPage
      type="payment"
      title="Регулярные платежи"
      add="Добавить платёж"
      note="Аренда, связь, подписки. В день платежа бот спросит, оплачен ли он, и запишет расход одной кнопкой."
      onBack={onBack}
    />
  );
}

export function IncomesPage({ onBack }: PageProps) {
  return (
    <PlansPage
      type="income"
      title="Ожидаемые доходы"
      add="Добавить доход"
      note="Зарплата, аванс, оплата по договору. Когда деньги придут, отметьте это на экране месяца."
      onBack={onBack}
    />
  );
}

function PlansPage({
  type,
  title,
  add,
  note,
  onBack,
}: PageProps & { type: "payment" | "income"; title: string; add: string; note: string }) {
  const { today } = useSession();
  const query = usePlans();
  // `undefined`: closed, null: a new one.
  const [openId, setOpenId] = useState<string | null | undefined>(undefined);
  const list: readonly (RegularPayment | IncomePlan)[] =
    (type === "payment" ? query.data?.regular : query.data?.plans) ?? [];
  const sorted = [...list].sort((left, right) => left.dayOfMonth - right.dayOfMonth || byName(left, right));
  const active = sorted.filter((item) => item.active);
  const stopped = sorted.filter((item) => !item.active);
  const when = (item: RegularPayment | IncomePlan) =>
    "recurrence" in item && item.recurrence === "once"
      ? formatDayOf(onceDay(item), today)
      : `${item.dayOfMonth}-го числа`;
  const row = (item: RegularPayment | IncomePlan) => (
    <LinkRow
      key={item.id}
      title={item.name}
      hint={when(item)}
      value={<span className="amount">{formatMinor(item.amountMinor, item.currency)}</span>}
      onClick={() => setOpenId(item.id)}
    />
  );
  return (
    <SubPage title={title} onBack={onBack}>
      <Loading query={query} />
      {query.data === undefined ? null : (
        <div>
          <div className="card rows">
            {active.map(row)}
            <AddRow label={add} onClick={() => setOpenId(null)} />
          </div>
          <p className="section-note">{note}</p>
        </div>
      )}
      {stopped.length > 0 ? (
        <details className="fold">
          <summary>
            Остановлены · {stopped.length}
            <Icon name="forward" small />
          </summary>
          <div className="card rows">{stopped.map(row)}</div>
        </details>
      ) : null}
      {openId === undefined ? null : <PlanSheet type={type} id={openId} onClose={() => setOpenId(undefined)} />}
    </SubPage>
  );
}

export function LimitsPage({ onBack }: PageProps) {
  const { ledger } = useSession();
  const query = useQuery("limits", getLimits, "Не удалось загрузить лимиты.");
  // `undefined`: closed, null: a new one.
  const [openId, setOpenId] = useState<string | null | undefined>(undefined);
  const open = openId == null ? null : query.data?.find((limit) => limit.id === openId);
  const limits = [...(query.data ?? [])].sort((left, right) =>
    categoryName(ledger.categories, left.categoryId).localeCompare(categoryName(ledger.categories, right.categoryId)),
  );
  return (
    <SubPage title="Лимиты" onBack={onBack}>
      <Loading query={query} />
      {query.data === undefined ? null : (
        <div>
          <div className="card rows">
            {limits.map((limit) => (
              <LinkRow
                key={limit.id}
                title={categoryName(ledger.categories, limit.categoryId)}
                value={<span className="amount">{formatMinor(limit.amountMinor, limit.currency)}</span>}
                onClick={() => setOpenId(limit.id)}
              />
            ))}
            <AddRow label="Добавить лимит" onClick={() => setOpenId(null)} />
          </div>
          <p className="section-note">
            Лимит — это сумма на категорию за месяц. Записи он не запрещает, а показывает, сколько осталось.
          </p>
        </div>
      )}
      {openId === undefined || open === undefined ? null : (
        <LimitSheet limit={open} onSaved={(next) => query.update(() => next)} onClose={() => setOpenId(undefined)} />
      )}
    </SubPage>
  );
}

function LimitSheet({
  limit,
  onSaved,
  onClose,
}: {
  limit: CategoryLimit | null;
  onSaved: (limits: readonly CategoryLimit[]) => void;
  onClose: () => void;
}) {
  const { ledger } = useSession();
  const { accounts, defaultAccountId, categories, user } = ledger;
  const currencies = [...new Set(accounts.filter((account) => !account.archived).map((account) => account.currency))];
  const usual = firstAccount(accounts, defaultAccountId, user.homeCurrency)?.currency ?? user.homeCurrency;
  const [categoryId, setCategoryId] = useState(limit?.categoryId ?? null);
  const [currency, setCurrency] = useState(limit?.currency ?? usual);
  const { form, edited, edit } = useForm({
    amount: limit === null ? "" : formatAmount(limit.amountMinor, limit.currency),
  });
  const { amount } = form;
  const [problem, setProblem] = useState<{ readonly amount?: string; readonly category?: string }>({});
  const action = useAction();

  async function write(target: string, amountMinor: number | null, done: string) {
    const saved = await action.run(
      async () => onSaved(await setLimit({ categoryId: target, currency, amountMinor })),
      "Не удалось сохранить лимит.",
    );
    invalidate("month:");
    if (!saved) return;
    onClose();
    showToast(done);
  }

  function save() {
    const amountMinor = readAmount(amount, currency);
    const wrong = amountProblem(amount, currency);
    if (categoryId === null || wrong !== "" || amountMinor === null) {
      hapticError();
      setProblem({ amount: wrong, category: categoryId === null ? "Выберите категорию." : "" });
      return;
    }
    const name = categoryName(categories, categoryId);
    void write(categoryId, amountMinor, `${name}: ${formatMinor(amountMinor, currency)} в месяц`);
  }

  return (
    <Sheet
      title={limit === null ? "Новый лимит" : categoryName(categories, limit.categoryId)}
      unsaved={edited.amount !== undefined}
      busy={action.busy}
      onClose={onClose}
      onSubmit={save}
      footer={
        <>
          <FieldError text={action.error} />
          <SaveButton label="Сохранить" busy={action.busy} />
        </>
      }
    >
      <AmountField
        label="Сколько в месяц"
        autoFocus
        value={amount}
        currency={currency}
        disabled={action.busy}
        error={problem.amount}
        onChange={(next) => {
          edit({ amount: next });
          setProblem({});
        }}
      />
      {limit === null ? (
        <>
          <CategoryField
            value={categoryId}
            required
            disabled={action.busy}
            error={problem.category}
            onChange={(next) => {
              setCategoryId(next);
              setProblem({});
            }}
          />
          {currencies.length > 1 ? (
            <div className="field">
              <span className="field-label" aria-hidden="true">
                Валюта
              </span>
              <Chips
                options={currencies.map((code) => ({ id: code, label: code }))}
                value={currency}
                label="Валюта"
                wrap
                disabled={action.busy}
                onChange={setCurrency}
              />
              <p className="field-hint">Считаются только расходы в этой валюте.</p>
            </div>
          ) : null}
        </>
      ) : (
        <ConfirmButton
          label="Снять лимит"
          confirmLabel="Больше не считать"
          disabled={action.busy}
          onConfirm={() => void write(limit.categoryId, null, "Лимит снят")}
        />
      )}
    </Sheet>
  );
}

export function CategoriesPage({ onBack }: PageProps) {
  const { ledger } = useSession();
  const [openId, setOpenId] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const open = ledger.categories.find((category) => category.id === openId) ?? null;
  return (
    <SubPage title="Категории" onBack={onBack}>
      {/* A new key empties the field after each category, ready for the next one. */}
      <div className="card padded">
        <NewCategory
          key={round}
          onAdded={(id) => {
            setRound(round + 1);
            showToast(
              ledger.categories.some((category) => category.id === id) ? "Такая уже есть" : "Категория добавлена",
            );
          }}
        />
      </div>
      {ledger.categories.length > 0 ? (
        <div className="card rows">
          {[...ledger.categories].sort(byName).map((category) => (
            <LinkRow key={category.id} title={category.name} onClick={() => setOpenId(category.id)} />
          ))}
        </div>
      ) : (
        <p className="section-note">Категории показывают, на что уходят деньги: еда, транспорт, дом.</p>
      )}
      {open ? <CategorySheet category={open} onClose={() => setOpenId(null)} /> : null}
    </SubPage>
  );
}

function CategorySheet({ category, onClose }: { category: Category; onClose: () => void }) {
  const { change, entriesChanged } = useSession();
  const { form, edited, edit } = useForm({ name: category.name });
  const [problem, setProblem] = useState("");
  const action = useAction();

  async function finish(write: () => Promise<unknown>, fallback: string, done: string) {
    const saved = await action.run(write, fallback);
    if (!saved) return;
    onClose();
    showToast(done);
  }

  function rename() {
    const wanted = form.name.trim();
    if (wanted === "") {
      setProblem("Укажите название.");
      return;
    }
    if (wanted === category.name) {
      onClose();
      return;
    }
    void finish(
      async () => {
        const renamed = await renameCategory(category.id, wanted);
        change((current) => ({
          ...current,
          categories: current.categories.map((item) => (item.id === renamed.id ? renamed : item)).sort(byName),
        }));
      },
      "Не удалось переименовать категорию.",
      "Название сохранено",
    );
  }

  return (
    <Sheet
      title={category.name}
      unsaved={edited.name !== undefined}
      busy={action.busy}
      onClose={onClose}
      onSubmit={rename}
      footer={
        <>
          <FieldError text={action.error} />
          <SaveButton label="Сохранить" busy={action.busy} />
        </>
      }
    >
      <TextField
        label="Название"
        value={form.name}
        disabled={action.busy}
        error={problem}
        onChange={(next) => {
          edit({ name: next });
          setProblem("");
        }}
      />
      <div className="stack tight">
        <ConfirmButton
          label="Удалить категорию"
          confirmLabel="Удалить, записи останутся"
          disabled={action.busy}
          onConfirm={() =>
            void finish(
              async () => {
                await deleteCategory(category.id);
                change((current) => ({
                  ...current,
                  categories: current.categories.filter((item) => item.id !== category.id),
                }));
                // Its entries are without a category now, its limit is gone, and so is its place in payments.
                entriesChanged();
                invalidate("limits");
                invalidate("plans");
              },
              "Не удалось удалить категорию.",
              `Категория «${category.name}» удалена`,
            )
          }
        />
        <p className="section-note">Записи этой категории останутся, но без категории.</p>
      </div>
    </Sheet>
  );
}
