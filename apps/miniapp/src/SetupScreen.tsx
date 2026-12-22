import type { User } from "@mon22r/domain";
import { type FormEvent, useState } from "react";

import { errorText, setup } from "./api";
import { deviceTimeZone, formatUtcOffset } from "./format";
import { CurrencyChoice, TimeZoneSheet } from "./pickers";
import { hapticError, hapticSuccess } from "./telegram";
import { FieldError, Icon, SwitchRow } from "./ui";

const DEFAULT_ZONE = "Europe/Belgrade";

/**
 * First run: the one thing the ledger cannot guess is the currency. The time zone starts from the device's
 * and the first accounts are offered, so for most owners this is two taps.
 */
export function SetupScreen({ user, onReady }: { user: User | null; onReady: () => void }) {
  const [currency, setCurrency] = useState(user?.homeCurrency ?? "");
  const [timeZone, setTimeZone] = useState(user?.timeZone ?? deviceTimeZone() ?? DEFAULT_ZONE);
  const [starterAccounts, setStarterAccounts] = useState(true);
  const [pickingZone, setPickingZone] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (currency === "") {
      setError("Выберите домашнюю валюту.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await setup({ homeCurrency: currency, timeZone, starterAccounts });
      hapticSuccess();
      onReady();
    } catch (caught) {
      hapticError();
      setError(errorText(caught, "Не удалось сохранить настройку."));
      setSaving(false);
    }
  }

  return (
    <section>
      <h1 className="wordmark">mon22r</h1>
      <p className="lead">Личный учёт денег. Выберите валюту, и можно начинать.</p>
      <form className="stack wide" onSubmit={(event) => void submit(event)}>
        <CurrencyChoice
          label="В какой валюте вы обычно тратите"
          value={currency}
          disabled={saving}
          onChange={(next) => {
            setCurrency(next);
            setError("");
          }}
        />
        <div className="field">
          <span className="field-label">Часовой пояс</span>
          <div className="card">
            <button type="button" className="row" disabled={saving} onClick={() => setPickingZone(true)}>
              <span className="row-title">{timeZone.replaceAll("_", " ")}</span>
              <span className="row-value">
                {formatUtcOffset(timeZone)}
                <Icon name="forward" small />
              </span>
            </button>
          </div>
        </div>
        <div className="card">
          <SwitchRow
            title="Подготовить счета и категории"
            hint="«Карта», «Наличные» и обычные категории. Всё можно изменить позже."
            checked={starterAccounts}
            disabled={saving}
            onChange={setStarterAccounts}
          />
        </div>
        <FieldError text={error} />
        <button type="submit" className="button" disabled={saving} aria-busy={saving}>
          {saving ? "Сохраняю…" : "Начать"}
        </button>
      </form>
      {pickingZone ? (
        <TimeZoneSheet
          value={timeZone}
          onClose={() => setPickingZone(false)}
          onPick={(next) => {
            setTimeZone(next);
            setPickingZone(false);
          }}
        />
      ) : null}
    </section>
  );
}
