import { type ReactNode, useState } from "react";

import { sendExport, updatePerson, updateSettings } from "./api";
import { personName } from "./entries";
import { currencyName, formatMinute, formatMonthTitle, formatUtcOffset, type MonthPoint, monthKey } from "./format";
import { isShared, useSession } from "./ledger";
import { RATES_URL } from "./MonthScreen";
import { PeoplePage } from "./PeoplePage";
import { CurrencySheet, TimeZoneSheet } from "./pickers";
import { CategoriesPage, IncomesPage, LimitsPage, PaymentsPage } from "./SettingsPages";
import { invalidate } from "./store";
import { hapticError, hapticSuccess, openExternal } from "./telegram";
import { Chips, FieldError, LinkRow, Sheet, SwitchRow, showToast, useAction } from "./ui";

export type SettingsPage = "people" | "limits" | "payments" | "incomes" | "categories";

/** A short menu. What has a list of its own is one page deeper; a single choice opens in a sheet. */
export function SettingsScreen({
  page,
  month,
  onPage,
}: {
  page: SettingsPage | null;
  /** The month chosen on the other screens; the export offers it. */
  month: MonthPoint;
  onPage: (page: SettingsPage | null) => void;
}) {
  const { ledger } = useSession();
  const back = () => onPage(null);
  if (page === "people") return <PeoplePage onBack={back} />;
  if (page === "limits") return <LimitsPage onBack={back} />;
  if (page === "payments") return <PaymentsPage onBack={back} />;
  if (page === "incomes") return <IncomesPage onBack={back} />;
  if (page === "categories") return <CategoriesPage onBack={back} />;

  const others = ledger.people.filter((person) => person.active && person.telegramId !== ledger.person.telegramId);
  const company =
    others.length === 0
      ? "только вы"
      : ["вы", ...others.map((person) => personName(ledger.people, person.telegramId, 0))].join(", ");
  return (
    <section>
      <h1 className="screen-title">Настройки</h1>
      <div className="stack wide">
        <Section title="Бюджет">
          <LinkRow title="Кто ведёт бюджет" hint={company} onClick={() => onPage("people")} />
          <LinkRow title="Регулярные платежи" hint="Аренда, подписки, связь" onClick={() => onPage("payments")} />
          <LinkRow title="Ожидаемые доходы" hint="Зарплата, аванс" onClick={() => onPage("incomes")} />
          <LinkRow title="Лимиты" hint="Сколько можно потратить за месяц" onClick={() => onPage("limits")} />
          <LinkRow title="Категории" value={ledger.categories.length} onClick={() => onPage("categories")} />
        </Section>
        <Reminders />
        <Profile />
        <Export month={month} />
        <p className="section-note">
          Версия {ledger.version.slice(0, 7) || "dev"} · курсы валют:{" "}
          <button type="button" className="link" onClick={() => openExternal(RATES_URL)}>
            Rates By Exchange Rate API
          </button>
        </p>
      </div>
    </section>
  );
}

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h2 className="section-head">{title}</h2>
      <div className="card rows">{children}</div>
      {note === undefined ? null : <p className="section-note">{note}</p>}
    </section>
  );
}

const OFF = "off";
const EVENING_MINUTES = [1140, 1200, 1260, 1320, 1380];

/** What the bot writes to this person by itself. Everybody sets their own. */
function Reminders() {
  const { ledger, change } = useSession();
  const { reminderMinute, weeklyDigest, notifyShared } = ledger.person;
  const [choosing, setChoosing] = useState(false);
  const action = useAction();

  async function save(patch: Parameters<typeof updatePerson>[0]) {
    await action.run(async () => {
      const { person } = await updatePerson(patch);
      change((current) => ({ ...current, person }));
    }, "Не удалось сохранить.");
  }

  const minutes = [...new Set([...EVENING_MINUTES, ...(reminderMinute === null ? [] : [reminderMinute])])].sort(
    (left, right) => left - right,
  );
  return (
    <div>
      <Section title="Напоминания в чате">
        <LinkRow
          title="Вечером"
          hint="Если за день нет ни одной записи"
          value={reminderMinute === null ? "выключено" : `в ${formatMinute(reminderMinute)}`}
          onClick={() => setChoosing(true)}
        />
        <SwitchRow
          title="Итоги недели"
          hint="По понедельникам"
          checked={weeklyDigest}
          disabled={action.busy}
          onChange={(next) => void save({ weeklyDigest: next })}
        />
        {isShared(ledger) ? (
          <SwitchRow
            title="Записи других"
            hint="Сообщать, когда кто-то ещё добавляет запись"
            checked={notifyShared}
            disabled={action.busy}
            onChange={(next) => void save({ notifyShared: next })}
          />
        ) : null}
      </Section>
      <FieldError text={action.error} />
      {choosing ? (
        <Sheet title="Напомнить вечером" onClose={() => setChoosing(false)}>
          <Chips
            options={[
              { id: OFF, label: "Не напоминать" },
              ...minutes.map((minute) => ({ id: String(minute), label: formatMinute(minute) })),
            ]}
            value={reminderMinute === null ? OFF : String(reminderMinute)}
            label="Время напоминания"
            wrap
            onChange={(id) => {
              setChoosing(false);
              void save({ reminderMinute: id === OFF ? null : Number(id) });
            }}
          />
          <p className="section-note">Бот напишет, только если за день вы ничего не записали.</p>
        </Sheet>
      ) : null}
    </div>
  );
}

/** Home currency and time zone. Each is one choice from a list, saved as soon as it is made. */
function Profile() {
  const { ledger, change } = useSession();
  const { homeCurrency, timeZone } = ledger.user;
  const [picking, setPicking] = useState<"currency" | "zone" | null>(null);
  const action = useAction();
  const zone = timeZone.replaceAll("_", " ");
  const note = "В домашней валюте считается итог месяца. По часовому поясу записи делятся на дни.";

  async function save(patch: { homeCurrency?: string; timeZone?: string }, done: string) {
    setPicking(null);
    const saved = await action.run(async () => {
      const result = await updateSettings(patch);
      change((current) => ({ ...current, user: result.user, defaultAccountId: result.defaultAccountId }));
      // Month boundaries and the estimate depend on both values.
      invalidate("month:");
      invalidate("tx:");
    }, "Не удалось сохранить.");
    if (saved) showToast(done);
  }

  if (ledger.role === "member") {
    return (
      <Section title="Учёт" note={`${note} Их меняет владелец бюджета.`}>
        <FixedRow title="Домашняя валюта" value={homeCurrency} />
        <FixedRow title="Часовой пояс" value={zone} />
      </Section>
    );
  }
  return (
    <div>
      <Section title="Учёт" note={note}>
        <LinkRow
          title="Домашняя валюта"
          hint={currencyName(homeCurrency)}
          value={homeCurrency}
          onClick={() => setPicking("currency")}
        />
        <LinkRow
          title="Часовой пояс"
          hint={zone}
          value={formatUtcOffset(timeZone)}
          onClick={() => setPicking("zone")}
        />
      </Section>
      <FieldError text={action.error} />
      {picking === "currency" ? (
        <CurrencySheet
          title="Домашняя валюта"
          value={homeCurrency}
          onClose={() => setPicking(null)}
          onPick={(next) => {
            if (next === homeCurrency) setPicking(null);
            else void save({ homeCurrency: next }, `Домашняя валюта: ${next}`);
          }}
        />
      ) : null}
      {picking === "zone" ? (
        <TimeZoneSheet
          value={timeZone}
          onClose={() => setPicking(null)}
          onPick={(next) => {
            if (next === timeZone) setPicking(null);
            else void save({ timeZone: next }, `Часовой пояс: ${next.replaceAll("_", " ")}`);
          }}
        />
      ) : null}
    </div>
  );
}

function FixedRow({ title, value }: { title: string; value: string }) {
  return (
    <div className="row fixed">
      <span className="row-title">{title}</span>
      <span className="row-value">{value}</span>
    </div>
  );
}

/** Files are of little use inside a web view, so the bot sends the table to the chat. */
function Export({ month }: { month: MonthPoint }) {
  const [sending, setSending] = useState(false);

  async function send(point: MonthPoint | null) {
    setSending(true);
    try {
      await sendExport(point === null ? undefined : monthKey(point));
      hapticSuccess();
      showToast("Файл отправлен в чат с ботом");
    } catch {
      // The file may still arrive after a slow answer, so the message does not claim that it will not.
      hapticError();
      showToast("Не удалось отправить. Проверьте чат и попробуйте ещё раз.");
    } finally {
      setSending(false);
    }
  }

  return (
    <Section title="Выгрузка" note="Бот пришлёт таблицу CSV в чат. Её открывают Excel, Numbers и Google Таблицы.">
      <button type="button" className="row" disabled={sending} onClick={() => void send(month)}>
        <span className="row-title">{formatMonthTitle(month)}</span>
        <span className="row-value link-text">отправить</span>
      </button>
      <button type="button" className="row" disabled={sending} onClick={() => void send(null)}>
        <span className="row-title">Все записи</span>
        <span className="row-value link-text">отправить</span>
      </button>
    </Section>
  );
}
