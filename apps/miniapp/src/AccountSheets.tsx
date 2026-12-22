import { useState } from "react";

import { addAccount } from "./accounts";
import { type AccountRow, deleteAccount, updateAccount, updatePerson } from "./api";
import { openAccounts } from "./entries";
import { AmountField, TextField, useForm } from "./fields";
import { formatAmount, readAmount } from "./format";
import { isShared, type Ledger, useSession } from "./ledger";
import { CurrencyChoice } from "./pickers";
import { ConfirmButton, FieldError, Icon, SaveButton, Sheet, SwitchRow, showToast, useAction } from "./ui";

const BALANCE_HINT =
  "Записи не изменятся, остаток дальше считается от этой суммы. Пустое поле — остаток не показывать.";

/** An amount field read as a balance: empty means that it is not known. */
function readBalance(text: string, currency: string): number | null | undefined {
  if (text.trim() === "" || text === "−") return null;
  return readAmount(text, currency) ?? undefined;
}

function withAccount(ledger: Ledger, account: AccountRow): readonly AccountRow[] {
  return ledger.accounts.map((item) => (item.id === account.id ? account : item));
}

/** One account: what it holds, where to go from it, and everything that can be changed about it. */
export function AccountSheet({ account, onClose }: { account: AccountRow; onClose: () => void }) {
  const { ledger, change, reload, addEntry, showEntries } = useSession();
  const { currency } = account;
  const { form, edited, edit } = useForm({
    name: account.name,
    balance: account.balanceMinor === null ? "" : formatAmount(account.balanceMinor, currency),
  });
  const [problem, setProblem] = useState<{ readonly name?: string; readonly balance?: string }>({});
  const action = useAction();
  const isDefault = ledger.defaultAccountId === account.id;
  // Until a member makes a choice of their own, the owner's default account is theirs too.
  const isInherited = isDefault && ledger.role === "member" && ledger.person.defaultAccountId !== account.id;
  const canTransfer = !account.archived && openAccounts(ledger.accounts, null).length > 1;
  const wanted = form.name.trim();
  const unsaved = Object.keys(edited).length > 0;

  async function save() {
    const balanceMinor = readBalance(form.balance, currency);
    if (wanted === "" || balanceMinor === undefined) {
      setProblem(wanted === "" ? { name: "Укажите название." } : { balance: "Сумма не читается." });
      return;
    }
    const saved = await action.run(async () => {
      // The balance goes on changing while the sheet is open: one nobody typed is not for this sheet to state.
      const result = await updateAccount(account.id, {
        ...(edited.name === undefined ? {} : { name: wanted }),
        ...(edited.balance === undefined ? {} : { balanceMinor }),
      });
      change((current) => ({ ...current, accounts: withAccount(current, result.account) }));
    }, "Не удалось сохранить счёт.");
    if (!saved) return;
    onClose();
    showToast("Счёт сохранён");
  }

  async function makeDefault(next: boolean) {
    await action.run(async () => {
      const result = await updatePerson({ defaultAccountId: next ? account.id : null });
      change((current) => ({ ...current, ...result }));
    }, "Не удалось выбрать счёт.");
  }

  async function setArchived(archived: boolean) {
    const saved = await action.run(async () => {
      const result = await updateAccount(account.id, { archived });
      change((current) => ({
        ...current,
        defaultAccountId: result.defaultAccountId,
        accounts: withAccount(current, result.account),
      }));
    }, "Не удалось изменить счёт.");
    if (!saved) return;
    onClose();
    showToast(archived ? `«${account.name}» в архиве` : `«${account.name}» снова в работе`);
  }

  async function remove() {
    const removed = await action.run(async () => {
      await deleteAccount(account.id);
      change((current) => ({
        ...current,
        defaultAccountId: isDefault ? null : current.defaultAccountId,
        accounts: current.accounts.filter((item) => item.id !== account.id),
      }));
      // Which account is the default one now is for the server to say.
      if (isDefault) reload();
    }, "Не удалось удалить счёт.");
    if (!removed) return;
    onClose();
    showToast(`Счёт «${account.name}» удалён`);
  }

  return (
    <Sheet
      title={account.name}
      unsaved={unsaved}
      busy={action.busy}
      onClose={onClose}
      onSubmit={() => void save()}
      footer={
        <>
          <FieldError text={action.error} />
          {unsaved ? <SaveButton label="Сохранить" busy={action.busy} /> : null}
        </>
      }
    >
      <div className="button-pair">
        <button
          type="button"
          className="button secondary"
          disabled={unsaved}
          onClick={() => {
            onClose();
            showEntries({ accountId: account.id });
          }}
        >
          <Icon name="entries" small />
          Записи
        </button>
        {canTransfer ? (
          <button
            type="button"
            className="button secondary"
            disabled={unsaved}
            onClick={() => {
              onClose();
              addEntry({ mode: "transfer", accountId: account.id });
            }}
          >
            <Icon name="transfer" small />
            Перевести
          </button>
        ) : null}
      </div>
      <AmountField
        label="Сейчас на счёте"
        value={form.balance}
        currency={currency}
        signed
        placeholder="—"
        disabled={action.busy}
        error={problem.balance}
        hint={BALANCE_HINT}
        onChange={(next) => {
          edit({ balance: next });
          setProblem({});
        }}
      />
      <TextField
        label="Название"
        value={form.name}
        disabled={action.busy}
        error={problem.name}
        onChange={(next) => {
          edit({ name: next });
          setProblem({});
        }}
      />
      {account.archived ? null : (
        <div className="card">
          {isInherited ? (
            <div className="row">
              <span>
                Основной счёт
                <small className="row-hint">
                  Так выбрал владелец бюджета. Чтобы ваши записи шли на другой счёт, сделайте основным его.
                </small>
              </span>
            </div>
          ) : (
            <SwitchRow
              title="Основной счёт"
              hint={`Сюда идут записи, если не указать другой.${isShared(ledger) ? " У каждого человека он свой." : ""}`}
              checked={isDefault}
              disabled={action.busy}
              onChange={(next) => void makeDefault(next)}
            />
          )}
        </div>
      )}
      <div className="stack tight">
        <button
          type="button"
          className="button secondary"
          disabled={action.busy || unsaved}
          onClick={() => void setArchived(!account.archived)}
        >
          {account.archived ? "Вернуть из архива" : "Убрать в архив"}
        </button>
        {account.entries === 0 ? (
          <ConfirmButton
            label="Удалить счёт"
            confirmLabel="Удалить насовсем"
            disabled={action.busy}
            onConfirm={() => void remove()}
          />
        ) : null}
        <p className="section-note">
          {account.archived
            ? "Счёт в архиве не предлагается для новых записей."
            : "В архиве счёт не предлагается для новых записей, а прежние остаются на месте."}
        </p>
      </div>
    </Sheet>
  );
}

export function NewAccountSheet({ onClose }: { onClose: () => void }) {
  const { ledger, change } = useSession();
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState(ledger.user.homeCurrency);
  const [balance, setBalance] = useState("");
  const [problem, setProblem] = useState<{ readonly name?: string; readonly balance?: string }>({});
  // One id for as long as the sheet is open: sending it again after a lost answer adds nothing twice.
  const [id] = useState(() => crypto.randomUUID());
  const action = useAction();

  async function add() {
    const wanted = name.trim();
    const balanceMinor = readBalance(balance, currency);
    if (wanted === "" || balanceMinor === undefined) {
      setProblem(wanted === "" ? { name: "Укажите название." } : { balance: "Сумма не читается." });
      return;
    }
    const added = await action.run(async () => {
      const account = await addAccount(id, { name: wanted, currency, balanceMinor });
      change((current) => ({
        ...current,
        accounts: [...current.accounts.filter((item) => item.id !== id), account],
      }));
    }, "Не удалось добавить счёт.");
    if (!added) return;
    onClose();
    showToast(`Счёт «${wanted}» добавлен`);
  }

  return (
    <Sheet
      title="Новый счёт"
      unsaved={name !== "" || balance !== ""}
      busy={action.busy}
      onClose={onClose}
      onSubmit={() => void add()}
      footer={
        <>
          <FieldError text={action.error} />
          <SaveButton label="Добавить счёт" busy={action.busy} />
        </>
      }
    >
      <TextField
        label="Название"
        value={name}
        placeholder="Например, Наличные"
        autoFocus
        disabled={action.busy}
        error={problem.name}
        onChange={(next) => {
          setName(next);
          setProblem({});
        }}
      />
      <CurrencyChoice label="Валюта" value={currency} disabled={action.busy} onChange={setCurrency} />
      <AmountField
        label="Сейчас на счёте"
        value={balance}
        currency={currency}
        signed
        placeholder="—"
        disabled={action.busy}
        error={problem.balance}
        hint="Можно не указывать."
        onChange={(next) => {
          setBalance(next);
          setProblem({});
        }}
      />
    </Sheet>
  );
}
