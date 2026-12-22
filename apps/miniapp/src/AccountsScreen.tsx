import { useState } from "react";

import { AccountSheet, NewAccountSheet } from "./AccountSheets";
import type { AccountRow } from "./api";
import { groupAccounts } from "./entries";
import { formatMinor } from "./format";
import { useSession } from "./ledger";
import { AddRow, Icon } from "./ui";

/** What there is and where: accounts by currency. Currencies are never added together. */
export function AccountsScreen() {
  const { ledger } = useSession();
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const { groups, archived } = groupAccounts(ledger.accounts, ledger.defaultAccountId);
  const open = ledger.accounts.find((account) => account.id === openId) ?? null;
  const unknown = groups.some((group) => group.accounts.some((account) => account.balanceMinor === null));
  const row = (account: AccountRow) => (
    <AccountLine
      key={account.id}
      account={account}
      isDefault={account.id === ledger.defaultAccountId}
      onOpen={() => setOpenId(account.id)}
    />
  );

  return (
    <section>
      <h1 className="screen-title">Счета</h1>
      <div className="stack">
        {groups.length === 0 ? (
          <p className="section-note">
            Счёт — это карта, наличные или накопления: откуда деньги уходят и куда приходят.
          </p>
        ) : null}
        {groups.map((group) => (
          <section key={group.currency}>
            <h2 className="section-head">
              {group.currency}
              {group.totalMinor === null || group.accounts.length < 2 ? null : (
                <span className="aside">всего {formatMinor(group.totalMinor, group.currency)}</span>
              )}
            </h2>
            <div className="card rows">{group.accounts.map(row)}</div>
          </section>
        ))}
        <div className="card rows">
          <AddRow label="Добавить счёт" onClick={() => setAdding(true)} />
        </div>
        {unknown ? (
          <p className="section-note">
            Чтобы видеть остаток, откройте счёт и укажите, сколько на нём сейчас. Дальше он считается по записям.
          </p>
        ) : null}
        {ledger.defaultAccountId === null && groups.length > 0 ? (
          <p className="section-note">
            Основной счёт не выбран: сумма без валюты записывается в {ledger.user.homeCurrency}.
          </p>
        ) : null}
        {archived.length > 0 ? (
          <details className="fold">
            <summary>
              В архиве · {archived.length}
              <Icon name="forward" small />
            </summary>
            <div className="card rows">{archived.map(row)}</div>
          </details>
        ) : null}
      </div>
      {open ? <AccountSheet account={open} onClose={() => setOpenId(null)} /> : null}
      {adding ? <NewAccountSheet onClose={() => setAdding(false)} /> : null}
    </section>
  );
}

function AccountLine({ account, isDefault, onOpen }: { account: AccountRow; isDefault: boolean; onOpen: () => void }) {
  return (
    <button type="button" className="row" onClick={onOpen}>
      <span>
        <span className="row-title">{account.name}</span>
        {isDefault ? <small className="row-hint">основной</small> : null}
      </span>
      <span className="row-value">
        {account.balanceMinor === null ? (
          "остаток не указан"
        ) : (
          <span className={account.balanceMinor < 0 ? "amount negative" : "amount"}>
            {formatMinor(account.balanceMinor, account.currency)}
          </span>
        )}
        <Icon name="forward" small />
      </span>
    </button>
  );
}
