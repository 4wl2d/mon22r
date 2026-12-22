import type { Transaction } from "@mon22r/domain";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";

import { categorizeTransactions, getTransactions, searchTransactions } from "./api";
import {
  ANY_ENTRY,
  accountName,
  authorOf,
  categoryName,
  type DayGroup,
  type EntryFilter,
  type EntryLine,
  entryTitle,
  filterCounts,
  groupByDay,
  isFiltered,
  NO_CATEGORY,
  needsCategory,
  personName,
  type Spending,
  selectEntries,
  spentByCurrency,
  transferNote,
} from "./entries";
import { CategoryField } from "./fields";
import {
  counted,
  dayHeading,
  formatDay,
  formatMinor,
  formatMonthTitle,
  formatSigned,
  formatSignedAmount,
  type MonthPoint,
  monthKey,
  monthOfDay,
  plural,
} from "./format";
import { isShared, useSession } from "./ledger";
import { useQuery } from "./store";
import { canReturnToChat, returnToChat } from "./telegram";
import {
  type ChipOption,
  Chips,
  FieldError,
  Icon,
  MonthSwitcher,
  Notice,
  Segment,
  Sheet,
  Skeleton,
  Stale,
  showToast,
  useAction,
} from "./ui";

const SEARCH_DELAY_MS = 250;
const EVERY = "every";

export function EntriesScreen({
  point,
  onMonth,
  filter,
  onFilter,
}: {
  point: MonthPoint;
  onMonth: (point: MonthPoint) => void;
  filter: EntryFilter;
  onFilter: (filter: EntryFilter) => void;
}) {
  const { ledger, today } = useSession();
  const { people, user } = ledger;
  const key = monthKey(point);
  const month = useQuery(`tx:${key}`, () => getTransactions(key), "Не удалось загрузить записи.");
  const [text, setText] = useState("");
  const [everywhere, setEverywhere] = useState<boolean | null>(null);
  const [filtering, setFiltering] = useState(false);
  const [bulk, setBulk] = useState(false);
  const needle = text.trim();
  const asked = useSettled(needle, SEARCH_DELAY_MS);
  const searching = needle.length >= 2;
  const searchKey = searching && asked.length >= 2 ? `search:${asked.toLowerCase()}` : "";
  const search = useQuery(searchKey, () => searchTransactions(asked), "Не удалось выполнить поиск.");
  // The last answer stays on screen until the next one arrives, so the list does not blink with every letter.
  const lastFound = useRef(search.data);
  if (search.data !== undefined) lastFound.current = search.data;
  const found = search.data ?? lastFound.current;

  const inMonth = useMemo(
    () => selectEntries(month.data ?? [], filter, needle, people, user.timeZone),
    [month.data, filter, needle, people, user.timeZone],
  );
  const inAll = useMemo(
    () => selectEntries(found?.transactions ?? [], filter, needle, people, user.timeZone),
    [found, filter, needle, people, user.timeZone],
  );
  // Nothing in this month usually means that it was in another one.
  const all = searching && (everywhere ?? (month.data !== undefined && inMonth.length === 0));
  const query = all ? search : month;
  const shown = all ? inAll : inMonth;
  const loading = query.error === null && (all ? found : month.data) === undefined;
  const groups = useDeferredValue(useMemo(() => groupByDay(shown, user.timeZone), [shown, user.timeZone]));
  const narrowed = needle !== "" || isFiltered(filter);
  const assignable = shown.filter((entry) => entry.kind !== "transfer");

  function reset() {
    setText("");
    setEverywhere(null);
    onFilter(ANY_ENTRY);
  }

  return (
    <section>
      <MonthSwitcher
        point={point}
        today={monthOfDay(today)}
        busy={month.loading}
        onChange={(next) => {
          // A chosen day belongs to its month.
          if (filter.day !== null) onFilter({ ...filter, day: null });
          onMonth(next);
        }}
      />
      <div className="filterbar">
        <div className="search">
          <Icon name="search" small />
          <input
            type="search"
            value={text}
            placeholder="Найти запись"
            aria-label="Найти запись"
            enterKeyHint="search"
            autoComplete="off"
            onChange={(event) => {
              setText(event.target.value);
              setEverywhere(null);
            }}
          />
          {text === "" ? null : (
            <button type="button" className="icon-button" aria-label="Очистить поиск" onClick={() => setText("")}>
              <Icon name="close" small />
            </button>
          )}
        </div>
        <button
          type="button"
          className="icon-button framed"
          aria-label="Фильтр"
          aria-haspopup="dialog"
          disabled={!isFiltered(filter) && (all ? found?.transactions : month.data)?.length === 0}
          onClick={() => setFiltering(true)}
        >
          <Icon name="filter" />
        </button>
        {searching ? (
          <Segment
            label="Где искать"
            options={[
              { id: "month", label: formatMonthTitle(point) },
              { id: EVERY, label: "Все месяцы" },
            ]}
            value={all ? EVERY : "month"}
            onChange={(id) => setEverywhere(id === EVERY)}
          />
        ) : null}
        <ActiveFilters filter={filter} entries={searching ? [] : (month.data ?? [])} onFilter={onFilter} />
      </div>
      {query.error !== null && !loading && query.data !== undefined ? (
        <Stale error={query.error} onRetry={query.reload} />
      ) : null}
      {query.error !== null && query.data === undefined ? (
        <Notice tone="problem" text={query.error} action={{ label: "Повторить", onClick: query.reload }} />
      ) : loading ? (
        <Skeleton blocks={[20, 130, 20, 196, 20, 130]} />
      ) : shown.length === 0 ? (
        <NothingFound point={point} narrowed={narrowed} onReset={reset} />
      ) : (
        <>
          {narrowed ? (
            <Found
              entries={shown}
              more={all && found?.more === true}
              onAssign={assignable.length > 1 ? () => setBulk(true) : null}
            />
          ) : null}
          <DayList groups={groups} />
        </>
      )}
      {filtering ? (
        <FilterSheet
          entries={(all ? found?.transactions : month.data) ?? []}
          filter={filter}
          count={shown.length}
          onFilter={onFilter}
          onClose={() => setFiltering(false)}
        />
      ) : null}
      {bulk ? <BulkSheet entries={assignable} onClose={() => setBulk(false)} /> : null}
    </section>
  );
}

/** `value` once it has stayed the same for a moment, so that a search is not sent for every letter. */
function useSettled(value: string, delayMs: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

/** What the list is narrowed to, each part one tap from being dropped. Uncategorized entries are offered first. */
function ActiveFilters({
  filter,
  entries,
  onFilter,
}: {
  filter: EntryFilter;
  entries: readonly Transaction[];
  onFilter: (filter: EntryFilter) => void;
}) {
  const { ledger } = useSession();
  const { accounts, categories, people, person } = ledger;
  const unsorted = entries.filter(needsCategory).length;
  const parts: { key: keyof EntryFilter; label: string }[] = [];
  if (filter.day !== null) parts.push({ key: "day", label: formatDay(filter.day) });
  if (filter.categoryId !== null) parts.push({ key: "categoryId", label: categoryName(categories, filter.categoryId) });
  if (filter.accountId !== null) parts.push({ key: "accountId", label: accountName(accounts, filter.accountId) });
  if (filter.personId !== null) {
    parts.push({ key: "personId", label: personName(people, filter.personId, person.telegramId) });
  }
  if (parts.length === 0) {
    if (unsorted === 0) return null;
    return (
      <div className="filters">
        <button type="button" className="chip todo" onClick={() => onFilter({ ...filter, categoryId: NO_CATEGORY })}>
          <span>без категории</span>
          <span className="chip-count">{unsorted}</span>
        </button>
      </div>
    );
  }
  return (
    <div className="filters">
      {parts.map(({ key, label }) => (
        <button
          key={key}
          type="button"
          className="chip on"
          aria-label={`Убрать фильтр: ${label}`}
          onClick={() => onFilter({ ...filter, [key]: null })}
        >
          <span>{label}</span>
          <Icon name="close" small />
        </button>
      ))}
    </div>
  );
}

function NothingFound({ point, narrowed, onReset }: { point: MonthPoint; narrowed: boolean; onReset: () => void }) {
  const { today, addEntry } = useSession();
  if (narrowed) {
    return <Notice text="Ничего не найдено." action={{ label: "Сбросить поиск и фильтр", onClick: onReset }} />;
  }
  if (monthKey(point) !== monthKey(monthOfDay(today))) return <Notice text="В этом месяце записей нет." />;
  return (
    <>
      <Notice
        title="Пока ни одной записи"
        text="Запишите первую трату: сумма и на что."
        action={{ label: "Добавить запись", onClick: () => addEntry() }}
      />
      {canReturnToChat() ? (
        <button type="button" className="button plain" onClick={returnToChat}>
          Или напишите боту: кофе 350
        </button>
      ) : null}
    </>
  );
}

/** How much was found and what it adds up to, with one category for all of it. */
function Found({
  entries,
  more,
  onAssign,
}: {
  entries: readonly Transaction[];
  more: boolean;
  onAssign: (() => void) | null;
}) {
  const spent = spentByCurrency(entries);
  return (
    <div className="found">
      <p>
        {more ? "Последние " : ""}
        {counted(entries.length, "запись", "записи", "записей")}
        {spent.length === 0 ? null : <small className="row-hint">расходы {spendingText(spent)}</small>}
      </p>
      {onAssign === null ? null : (
        <button type="button" className="button compact plain" onClick={onAssign}>
          Категория для всех
        </button>
      )}
    </div>
  );
}

function spendingText(spent: readonly Spending[]): string {
  return spent.map(({ currency, minor }) => formatMinor(minor, currency)).join(", ");
}

function DayList({ groups }: { groups: readonly DayGroup[] }) {
  const { today } = useSession();
  return groups.map((group) => {
    const { name, detail } = dayHeading(group.day, today);
    return (
      <section key={group.day} className="day-group">
        <h2 className="day">
          <span>
            {name} <span className="muted">{detail}</span>
          </span>
          <span className="day-total">
            {group.spent.map(({ currency, minor }) => (
              <span key={currency}>
                {formatSignedAmount(-minor, currency)}&nbsp;{currency}
              </span>
            ))}
          </span>
        </h2>
        <div className="card rows">
          {group.lines.map((line) => (
            <EntryRow key={line.entry.id} line={line} />
          ))}
        </div>
      </section>
    );
  });
}

function EntryRow({ line }: { line: EntryLine }) {
  const { ledger, openEntry } = useSession();
  const { entry } = line;
  const { accounts, categories, people, person } = ledger;
  const author = isShared(ledger) ? personName(people, authorOf(entry, people), person.telegramId) : null;
  const transfer = entry.kind === "transfer";
  const from = accountName(accounts, entry.accountId);
  const details = transfer
    ? transferDetails(line)
    : [
        entry.categoryId === null ? null : categoryName(categories, entry.categoryId),
        entry.kind === "refund" ? "возврат" : null,
        from,
      ];
  return (
    <button type="button" className="row" onClick={() => openEntry({ type: "entry", entry })}>
      <span className="row-title">
        {line.arrival === null ? entryTitle(entry) : `${from} → ${accountName(accounts, line.arrival.accountId)}`}
      </span>
      <span className={amountClass(entry)}>
        {line.arrival === null
          ? formatSigned(entry.amountMinor, entry.currency, entry.direction)
          : formatMinor(entry.amountMinor, entry.currency)}
      </span>
      <span className="row-meta">
        {needsCategory(entry) ? <span className="todo">без категории</span> : null}
        {[...details, author]
          .filter((part) => part !== null && part !== "")
          .map((part) => (
            <span key={part}>{part}</span>
          ))}
      </span>
    </button>
  );
}

function transferDetails({ entry, arrival }: EntryLine): readonly string[] {
  if (arrival === null) return [entry.direction === "outflow" ? "перевод со счёта" : "перевод на счёт"];
  const arrived =
    arrival.currency === entry.currency ? "" : `пришло ${formatMinor(arrival.amountMinor, arrival.currency)}`;
  return ["перевод", arrived, transferNote(entry.description)];
}

function amountClass(entry: Transaction): string {
  if (entry.kind === "transfer") return "amount transfer";
  return entry.direction === "inflow" ? "amount inflow" : "amount";
}

/** Narrows the list by category, account and person. Every choice works at once; only what occurs is offered. */
function FilterSheet({
  entries,
  filter,
  count,
  onFilter,
  onClose,
}: {
  entries: readonly Transaction[];
  filter: EntryFilter;
  count: number;
  onFilter: (filter: EntryFilter) => void;
  onClose: () => void;
}) {
  const { ledger } = useSession();
  const { accounts, categories, people, person } = ledger;
  const counts = useMemo(() => filterCounts(entries, people), [entries, people]);
  const byCount = (left: ChipOption, right: ChipOption) => (right.count ?? 0) - (left.count ?? 0);
  const categoryOptions = [...counts.categories]
    .map(([id, uses]) => ({ id, label: categoryName(categories, id), count: uses }))
    .sort((left, right) => Number(right.id === NO_CATEGORY) - Number(left.id === NO_CATEGORY) || byCount(left, right));
  const accountOptions = [...counts.accounts]
    .map(([id, uses]) => ({ id, label: accountName(accounts, id), count: uses }))
    .sort(byCount);
  const personOptions = [...counts.authors]
    .map(([id, uses]) => ({ id: String(id), label: personName(people, id, person.telegramId), count: uses }))
    .sort(byCount);

  const group = (label: string, options: readonly ChipOption[], value: string | null, onPick: (id: string) => void) =>
    options.length < 2 && value === null ? null : (
      <div className="field">
        <span className="field-label" aria-hidden="true">
          {label}
        </span>
        <Chips options={options} value={value} label={label} wrap onChange={onPick} />
      </div>
    );

  // A second tap on the same chip takes the choice back.
  const toggled = <T,>(value: T, current: T | null) => (value === current ? null : value);
  const personValue = filter.personId === null ? null : String(filter.personId);
  return (
    <Sheet
      title="Показать только"
      onClose={onClose}
      footer={
        <div className="button-pair uneven">
          <button
            type="button"
            className="button secondary"
            disabled={!isFiltered(filter)}
            onClick={() => onFilter(ANY_ENTRY)}
          >
            Сбросить
          </button>
          <button type="button" className="button" onClick={onClose}>
            {count === 0 ? "Ничего нет" : `Показать ${count} ${plural(count, "запись", "записи", "записей")}`}
          </button>
        </div>
      }
    >
      {group("Категория", categoryOptions, filter.categoryId, (id) =>
        onFilter({ ...filter, categoryId: toggled(id, filter.categoryId) }),
      )}
      {group("Счёт", accountOptions, filter.accountId, (id) =>
        onFilter({ ...filter, accountId: toggled(id, filter.accountId) }),
      )}
      {isShared(ledger)
        ? group("Кто записал", personOptions, personValue, (id) =>
            onFilter({ ...filter, personId: toggled(Number(id), filter.personId) }),
          )
        : null}
    </Sheet>
  );
}

/** One category for everything the search and the filter found. */
function BulkSheet({ entries, onClose }: { entries: readonly Transaction[]; onClose: () => void }) {
  const { ledger, entriesChanged } = useSession();
  const action = useAction();
  const count = entries.length;

  async function assign(categoryId: string | null) {
    const ids = entries.map((entry) => entry.id);
    const saved = await action.run(() => categorizeTransactions(ids, categoryId), "Не удалось назначить категорию.");
    entriesChanged();
    if (!saved) return;
    onClose();
    const done = counted(count, "запись", "записи", "записей");
    showToast(categoryId === null ? `Категория снята: ${done}` : `Категория назначена: ${done}`);
  }

  return (
    <Sheet title={`Категория для ${count} ${plural(count, "записи", "записей", "записей")}`} onClose={onClose}>
      <CategoryField
        value={null}
        atOnce={ledger.categories.length}
        disabled={action.busy}
        onChange={(categoryId) => void assign(categoryId)}
      />
      <button type="button" className="button secondary" disabled={action.busy} onClick={() => void assign(null)}>
        Оставить без категории
      </button>
      <FieldError text={action.error} />
    </Sheet>
  );
}
