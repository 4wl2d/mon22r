import type { Transaction } from "@mon22r/domain";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { NewAccountSheet } from "./AccountSheets";
import { deleteTransaction, getSuggestions, getTransactions, type Suggestion } from "./api";
import {
  checkDraft,
  type Draft,
  type DraftProblems,
  draftOf,
  type EntryMode,
  saveEntry,
  saveTransfer,
  type Transfer,
} from "./draft";
import {
  authorOf,
  firstAccount,
  matchSuggestions,
  openAccounts,
  personName,
  rankCategories,
  sameNote,
} from "./entries";
import { AccountField, AmountField, CategoryField, DayField, TextField } from "./fields";
import { dayKey, formatAmount, formatDateTime, formatDay, formatMinor, monthKey, monthOfDay } from "./format";
import { isShared, type Ledger, useSession } from "./ledger";
import { useQuery } from "./store";
import { hapticError, hapticSelect } from "./telegram";
import {
  ConfirmButton,
  FieldError,
  Notice,
  SaveButton,
  Segment,
  Sheet,
  Skeleton,
  SwitchRow,
  showToast,
  useAction,
} from "./ui";

/** What the sheet was opened for: something new, or an entry from a list. */
export type EntryTarget =
  { readonly type: "new"; readonly preset?: Partial<Draft> } | { readonly type: "entry"; readonly entry: Transaction };

const NEW_MODES = [
  { id: "expense", label: "Расход" },
  { id: "income", label: "Доход" },
  { id: "transfer", label: "Перевод" },
] as const satisfies readonly { id: EntryMode; label: string }[];
const ENTRY_MODES = NEW_MODES.slice(0, 2);
const SUGGESTIONS_AT_ONCE = 8;

/** Adding and changing an entry is the same sheet; only what it starts with differs. */
export function EntrySheet({ target, onClose }: { target: EntryTarget; onClose: () => void }) {
  const { ledger } = useSession();
  if (target.type === "new") {
    return <NewEntrySheet preset={target.preset} onClose={onClose} />;
  }
  if (target.entry.kind === "transfer") return <SavedTransferSheet leg={target.entry} onClose={onClose} />;
  const initial = draftOf(target.entry, null, ledger.user.timeZone);
  return <EntryForm initial={initial} entry={target.entry} transfer={null} onClose={onClose} />;
}

function NewEntrySheet({ preset, onClose }: { preset: Partial<Draft> | undefined; onClose: () => void }) {
  const { ledger, today } = useSession();
  const [addingAccount, setAddingAccount] = useState(false);
  const account = firstAccount(ledger.accounts, ledger.defaultAccountId, ledger.user.homeCurrency);
  if (account === null) {
    return (
      <>
        <Sheet title="Новая запись" onClose={onClose}>
          <Notice
            title="Сначала нужен счёт"
            text="Например, карта или наличные: деньги приходят на него и уходят с него."
            action={{ label: "Добавить счёт", onClick: () => setAddingAccount(true) }}
          />
        </Sheet>
        {addingAccount ? <NewAccountSheet onClose={() => setAddingAccount(false)} /> : null}
      </>
    );
  }
  const initial: Draft = {
    mode: "expense",
    refund: false,
    amount: "",
    arrival: "",
    note: "",
    categoryId: null,
    accountId: account.id,
    toAccountId: null,
    day: today,
    ...preset,
  };
  return <EntryForm initial={initial} entry={null} transfer={null} onClose={onClose} />;
}

/** A list may hold one side of a transfer only; the form needs both. */
function SavedTransferSheet({ leg, onClose }: { leg: Transaction; onClose: () => void }) {
  const { ledger } = useSession();
  const { timeZone } = ledger.user;
  const month = monthKey(monthOfDay(dayKey(leg.occurredAt, timeZone)));
  const query = useQuery(`tx:${month}`, () => getTransactions(month), "Не удалось открыть перевод.");
  const legs = query.data?.filter((item) => item.transferGroupId === leg.transferGroupId) ?? [];
  const outflow = legs.find((item) => item.direction === "outflow");
  const inflow = legs.find((item) => item.direction === "inflow");
  if (outflow !== undefined && inflow !== undefined) {
    const initial = draftOf(outflow, inflow, timeZone);
    return <EntryForm initial={initial} entry={outflow} transfer={[outflow, inflow]} onClose={onClose} />;
  }
  return (
    <Sheet title="Перевод" onClose={onClose}>
      {query.error !== null ? (
        <Notice tone="problem" text={query.error} action={{ label: "Повторить", onClick: query.reload }} />
      ) : query.loading || query.data === undefined ? (
        <Skeleton blocks={[64, 48, 88]} />
      ) : (
        <Notice text="Этого перевода уже нет." />
      )}
    </Sheet>
  );
}

function EntryForm({
  entry,
  onClose,
  ...opened
}: {
  initial: Draft;
  entry: Transaction | null;
  transfer: Transfer | null;
  onClose: () => void;
}) {
  const session = useSession();
  const { ledger, today } = session;
  // What the sheet was opened with: a list that is read again meanwhile must not turn into a change made here.
  const [{ initial, transfer }] = useState(opened);
  const [draft, setDraft] = useState(initial);
  const [problems, setProblems] = useState<DraftProblems>({});
  // One id for as long as the sheet is open: sending it again after a lost answer writes nothing twice.
  const [id] = useState(() => crypto.randomUUID());
  const action = useAction();
  const account = ledger.accounts.find((item) => item.id === draft.accountId);
  const currency = account?.currency ?? ledger.user.homeCurrency;
  const unsaved = entry === null ? draft.amount !== "" || draft.note.trim() !== "" : !sameDraft(draft, initial);

  useLayoutEffect(() => {
    if (Object.keys(problems).length === 0) return;
    document.querySelector<HTMLElement>('.sheet[open] [aria-invalid="true"]')?.focus();
  }, [problems]);

  const focusAmount = useRef(false);
  useLayoutEffect(() => {
    if (!focusAmount.current) return;
    focusAmount.current = false;
    document.querySelector<HTMLElement>(".sheet[open] [data-autofocus]")?.focus();
  });

  function edit(patch: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setProblems({});
  }

  async function save() {
    const check = checkDraft(draft, ledger.accounts);
    if (check.type === "problems") {
      hapticError();
      setProblems(check.problems);
      return;
    }
    const { timeZone } = ledger.user;
    const saved = await action.run(async () => {
      if (check.type === "transfer") await saveTransfer(id, check.wanted, transfer, timeZone);
      else await saveEntry(id, check.wanted, entry, timeZone);
    }, "Не удалось сохранить запись.");
    session.entriesChanged();
    if (!saved) return;
    onClose();
    if (entry !== null) {
      showToast("Изменения сохранены");
      return;
    }
    const { mode, refund, accountId, day } = draft;
    showToast(savedLine(check.wanted.description, check.wanted.amountMinor, currency, day, today), {
      label: "Ещё одна",
      onClick: () => session.addEntry({ mode, refund, accountId, day }),
    });
  }

  async function remove() {
    if (entry === null) return;
    const removed = await action.run(() => deleteTransaction(entry.id), "Не удалось удалить запись.");
    if (!removed) return;
    session.entriesChanged();
    onClose();
    showToast(transfer === null ? "Запись удалена" : "Перевод удалён");
  }

  const title = entry === null ? "Новая запись" : transfer === null ? "Запись" : "Перевод";
  return (
    <Sheet
      title={title}
      head={
        transfer === null ? (
          <Segment<EntryMode>
            label="Что записать"
            options={entry === null ? NEW_MODES : ENTRY_MODES}
            value={draft.mode}
            onChange={(mode) => {
              edit({ mode });
              // Nothing typed yet: the amount is still the next thing to enter.
              if (draft.amount === "") focusAmount.current = true;
            }}
          />
        ) : undefined
      }
      unsaved={unsaved}
      busy={action.busy}
      onClose={onClose}
      onSubmit={() => void save()}
      footer={
        <>
          <FieldError text={action.error} />
          <SaveButton label={entry === null ? "Записать" : "Сохранить"} busy={action.busy} />
        </>
      }
    >
      {draft.mode === "transfer" ? (
        <TransferFields draft={draft} problems={problems} busy={action.busy} fresh={entry === null} onEdit={edit} />
      ) : (
        <EntryFields draft={draft} problems={problems} busy={action.busy} fresh={entry === null} onEdit={edit} />
      )}
      {entry === null ? null : (
        <>
          <ConfirmButton
            label={transfer === null ? "Удалить запись" : "Удалить перевод"}
            confirmLabel="Удалить насовсем"
            disabled={action.busy}
            onConfirm={() => void remove()}
          />
          <p className="section-note">{originLine(entry, ledger)}</p>
        </>
      )}
    </Sheet>
  );
}

type FieldsProps = {
  draft: Draft;
  problems: DraftProblems;
  busy: boolean;
  /** Nothing is saved yet, so the likely answers are offered. */
  fresh: boolean;
  onEdit: (patch: Partial<Draft>) => void;
};

function EntryFields({ draft, problems, busy, fresh, onEdit }: FieldsProps) {
  const { ledger } = useSession();
  const { accounts, categories } = ledger;
  const query = useQuery("suggestions", getSuggestions, "");
  const suggestions = query.data ?? [];
  // What the person chose by hand is not replaced by what usually goes with the note.
  const chosen = useRef({ amount: !fresh, category: !fresh, account: !fresh });
  const income = draft.mode === "income";
  // A refund belongs with the spending it takes back.
  const kind = income && !draft.refund ? "income" : "expense";
  const currency = accounts.find((item) => item.id === draft.accountId)?.currency ?? ledger.user.homeCurrency;
  const ranked = useMemo(() => rankCategories(categories, suggestions, kind), [categories, suggestions, kind]);
  const hasOtherAccounts = openAccounts(accounts, null).some((item) => item.id !== draft.accountId);

  function describe(note: string) {
    const usual = sameNote(suggestions, kind, note);
    onEdit({ note, ...(chosen.current.category ? {} : { categoryId: usual?.categoryId ?? null }) });
  }

  function take(suggestion: Suggestion) {
    hapticSelect();
    const other = suggestion.currency !== currency;
    const keepsAccount = chosen.current.account || (chosen.current.amount && other);
    const keepsAmount = chosen.current.amount || (keepsAccount && other);
    onEdit({
      note: suggestion.description,
      ...(keepsAmount ? {} : { amount: formatAmount(suggestion.amountMinor, suggestion.currency) }),
      ...(keepsAccount ? {} : { accountId: suggestion.accountId }),
      ...(chosen.current.category ? {} : { categoryId: suggestion.categoryId }),
    });
  }

  return (
    <>
      <AmountField
        label="Сумма"
        large
        autoFocus={fresh}
        value={draft.amount}
        currency={currency}
        disabled={busy}
        error={problems.amount}
        onChange={(amount) => {
          chosen.current.amount = amount !== "";
          onEdit({ amount });
        }}
      />
      <div className="field">
        <TextField
          label={!income ? "На что" : draft.refund ? "За что вернули" : "Откуда"}
          value={draft.note}
          placeholder={kind === "income" ? "Например, зарплата" : "Например, кофе"}
          maxLength={500}
          disabled={busy}
          onChange={describe}
        />
        {fresh ? (
          <Suggestions
            items={matchSuggestions(suggestions, kind, draft.note)}
            note={draft.note}
            currency={currency}
            disabled={busy}
            onTake={take}
          />
        ) : null}
      </div>
      {income ? (
        <div className="card">
          <SwitchRow
            title="Это возврат"
            hint="Уменьшит расходы, а не увеличит доход"
            checked={draft.refund}
            disabled={busy}
            onChange={(refund) => onEdit({ refund })}
          />
        </div>
      ) : null}
      <CategoryField
        value={draft.categoryId}
        ordered={ranked.ordered.map((category) => category.id)}
        atOnce={kind === "income" ? ranked.likely : undefined}
        disabled={busy}
        onChange={(categoryId) => {
          chosen.current.category = true;
          onEdit({ categoryId });
        }}
      />
      {hasOtherAccounts ? (
        <AccountField
          label="Счёт"
          value={draft.accountId}
          disabled={busy}
          error={problems.account}
          onChange={(account) => {
            chosen.current.account = true;
            onEdit({ accountId: account.id });
          }}
        />
      ) : null}
      <DayField value={draft.day} disabled={busy} onChange={(day) => onEdit({ day })} />
    </>
  );
}

function Suggestions({
  items,
  note,
  currency,
  disabled,
  onTake,
}: {
  items: readonly Suggestion[];
  note: string;
  currency: string;
  disabled: boolean;
  onTake: (suggestion: Suggestion) => void;
}) {
  const shown = items.slice(0, SUGGESTIONS_AT_ONCE);
  if (shown.length === 0) return null;
  return (
    <fieldset className="chips in-sheet">
      <legend className="visually-hidden">Частые записи</legend>
      {shown.map((item) => (
        <button
          key={`${item.kind}:${item.description}`}
          type="button"
          className="chip suggestion"
          aria-pressed={item.description === note}
          disabled={disabled}
          onClick={() => onTake(item)}
        >
          <span>{item.description}</span>
          <span className="chip-count">
            {item.currency === currency
              ? formatAmount(item.amountMinor, item.currency)
              : formatMinor(item.amountMinor, item.currency)}
          </span>
        </button>
      ))}
    </fieldset>
  );
}

function TransferFields({ draft, problems, busy, fresh, onEdit }: FieldsProps) {
  const { ledger } = useSession();
  const { accounts } = ledger;
  const [addingAccount, setAddingAccount] = useState(false);
  const from = accounts.find((item) => item.id === draft.accountId);
  const others = openAccounts(accounts, ledger.defaultAccountId).filter((item) => item.id !== draft.accountId);
  // With two accounts there is only one place to send the money to.
  const to = accounts.find((item) => item.id === (draft.toAccountId ?? (others.length === 1 ? others[0]?.id : null)));
  useEffect(() => {
    if (draft.toAccountId === null && to !== undefined) onEdit({ toAccountId: to.id });
  });

  if (fresh && others.length === 0) {
    return (
      <>
        <Notice
          title="Для перевода нужны два счёта"
          text="Добавьте второй, например наличные или накопления."
          action={{ label: "Добавить счёт", onClick: () => setAddingAccount(true) }}
        />
        {addingAccount ? <NewAccountSheet onClose={() => setAddingAccount(false)} /> : null}
      </>
    );
  }
  const exchange = from !== undefined && to !== undefined && from.currency !== to.currency;
  return (
    <>
      <AmountField
        label={exchange ? "Сколько ушло" : "Сумма"}
        large
        autoFocus={fresh}
        value={draft.amount}
        currency={from?.currency ?? ledger.user.homeCurrency}
        disabled={busy}
        error={problems.amount}
        onChange={(amount) => onEdit({ amount })}
      />
      <AccountField
        label="Со счёта"
        value={draft.accountId}
        disabled={busy}
        error={problems.account}
        onChange={(account) =>
          // Choosing the other account turns the transfer around.
          onEdit({
            accountId: account.id,
            ...(account.id === draft.toAccountId ? { toAccountId: draft.accountId } : {}),
          })
        }
      />
      <AccountField
        label="На счёт"
        value={draft.toAccountId}
        exclude={draft.accountId}
        disabled={busy}
        error={problems.toAccount}
        onChange={(account) => onEdit({ toAccountId: account.id })}
      />
      {exchange ? (
        <AmountField
          label="Сколько пришло"
          value={draft.arrival}
          currency={to.currency}
          disabled={busy}
          error={problems.arrival}
          onChange={(arrival) => onEdit({ arrival })}
        />
      ) : null}
      <DayField value={draft.day} disabled={busy} onChange={(day) => onEdit({ day })} />
      <TextField
        label="Комментарий"
        value={draft.note}
        placeholder="Необязательно"
        maxLength={500}
        disabled={busy}
        onChange={(note) => onEdit({ note })}
      />
    </>
  );
}

function sameDraft(left: Draft, right: Draft): boolean {
  return (Object.keys(left) as (keyof Draft)[]).every((key) => left[key] === right[key]);
}

function savedLine(note: string, amountMinor: number, currency: string, day: string, today: string): string {
  const when = day === today ? "Записано" : `Записано на ${formatDay(day)}`;
  // The amount comes first: of a long note only the beginning fits.
  return `${when}: ${formatMinor(amountMinor, currency)}${note === "" ? "" : `, ${note}`}`;
}

/** Where the entry comes from: who wrote it in a shared ledger, and when it happened. */
function originLine(entry: Transaction, ledger: Ledger): string {
  const parts = [formatDateTime(entry.occurredAt, ledger.user.timeZone)];
  if (entry.importIdentity !== null) parts.push("из выписки");
  else if (isShared(ledger)) {
    const { people, person } = ledger;
    const author = personName(people, authorOf(entry, people), person.telegramId);
    parts.push(author === "вы" ? "ваша запись" : `автор: ${author}`);
  }
  return parts.join(" · ");
}
