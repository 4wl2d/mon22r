import { type ReactNode, useId, useLayoutEffect, useReducer, useRef, useState } from "react";

import { addCategory } from "./accounts";
import type { AccountRow } from "./api";
import { accountLabel, byName, categoryName, openAccounts } from "./entries";
import {
  addDays,
  addMonths,
  compareMonths,
  dayOfMonth,
  daysInMonth,
  formatDay,
  formatDayOf,
  formatMonthTitle,
  leadingBlanks,
  minorExponent,
  monthOfDay,
  pasteAmount,
  typeAmount,
} from "./format";
import { useSession } from "./ledger";
import { changedFields } from "./plans";
import { hapticSelect } from "./telegram";
import { Chips, FieldError, figureSize, Icon, useAction } from "./ui";

/**
 * The fields of a form over what is saved: what the person has changed, else the value as it is now, which may
 * move on while the form is open. `edited` holds only the changes, and a field that was put back is not one.
 */
export function useForm<T extends object>(
  saved: T,
): { readonly form: T; readonly edited: Partial<T>; readonly edit: (patch: Partial<T>) => void } {
  const [edited, setEdited] = useState<Partial<T>>({});
  return {
    form: { ...saved, ...edited },
    edited,
    edit: (patch) => setEdited((current) => changedFields(saved, { ...current, ...patch }) as Partial<T>),
  };
}

/** A label over a group of controls, with room for what is wrong with them. */
export function FieldGroup({ label, error = "", children }: { label: string; error?: string; children: ReactNode }) {
  return (
    <div className="field">
      <span className="field-label" aria-hidden="true">
        {label}
      </span>
      {children}
      <FieldError text={error} />
    </div>
  );
}

/**
 * An amount of money as it is typed: digits group themselves, a comma and a dot both mean the decimals.
 * The value is the text of the field; `readAmount` turns it into minor units.
 * `large` is the one figure a sheet is about.
 */
export function AmountField({
  label,
  value,
  currency,
  large = false,
  signed = false,
  autoFocus = false,
  placeholder = "0",
  disabled,
  error = "",
  hint,
  onChange,
}: {
  label: string;
  value: string;
  currency: string;
  large?: boolean;
  /** Offers a button for amounts below zero: phone keypads have no minus. */
  signed?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  disabled?: boolean;
  error?: string;
  hint?: string;
  onChange: (text: string) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  // Also a keystroke that changes nothing has to put the caret back.
  const [, redraw] = useReducer((count: number) => count + 1, 0);

  useLayoutEffect(() => {
    if (caret.current === null) return;
    input.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });

  function type(raw: string, position: number) {
    const typed = typeAmount(raw, position, currency, signed);
    caret.current = typed.caret;
    onChange(typed.text);
    redraw();
  }

  return (
    <div className="field">
      <label className={large ? "visually-hidden" : "field-label"} htmlFor={id}>
        {label}
      </label>
      <div className={large ? "amount-field large" : "amount-field"} data-size={figureSize(value)}>
        {signed ? (
          <button
            type="button"
            className="icon-button"
            aria-label={value.startsWith("−") ? "Сделать сумму положительной" : "Сделать сумму отрицательной"}
            disabled={disabled}
            onClick={() => onChange(value.startsWith("−") ? value.slice(1) : `−${value}`)}
          >
            <Icon name="sign" small />
          </button>
        ) : null}
        {/* The hidden copy of the text gives the field its width, so the currency follows the number. */}
        <span className="amount-size" data-text={value === "" ? placeholder : value}>
          <input
            ref={input}
            id={id}
            size={1}
            value={value}
            placeholder={placeholder}
            inputMode={minorExponent(currency) === 0 ? "numeric" : "decimal"}
            autoComplete="off"
            enterKeyHint="done"
            data-autofocus={autoFocus ? "" : undefined}
            disabled={disabled}
            aria-invalid={error !== ""}
            aria-describedby={error === "" ? undefined : `${id}-error`}
            onChange={(event) => type(event.target.value, event.target.selectionStart ?? event.target.value.length)}
            onPaste={(event) => {
              const pasted = pasteAmount(event.clipboardData.getData("text"), currency);
              if (pasted === null) return;
              event.preventDefault();
              caret.current = pasted.length;
              onChange(pasted);
              redraw();
            }}
          />
        </span>
        <label className="amount-currency" htmlFor={id} aria-hidden="true">
          {currency}
        </label>
      </div>
      <FieldError text={error} id={`${id}-error`} />
      {hint === undefined ? null : <p className="field-hint">{hint}</p>}
    </div>
  );
}

export function TextField({
  label,
  value,
  placeholder,
  maxLength = 80,
  autoFocus = false,
  disabled,
  error = "",
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  maxLength?: number;
  autoFocus?: boolean;
  disabled?: boolean;
  error?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        autoComplete="off"
        enterKeyHint="done"
        data-autofocus={autoFocus ? "" : undefined}
        disabled={disabled}
        aria-invalid={error !== ""}
        aria-describedby={error === "" ? undefined : `${id}-error`}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldError text={error} id={`${id}-error`} />
    </div>
  );
}

/** The accounts in use as chips, the usual one first. An archived one appears only while it is the chosen one. */
export function AccountField({
  label,
  value,
  exclude = null,
  currency,
  disabled,
  error,
  children,
  onChange,
}: {
  label: string;
  value: string | null;
  /** An account that cannot be chosen here. */
  exclude?: string | null;
  /** Only accounts that hold this currency. */
  currency?: string;
  disabled?: boolean;
  error?: string;
  children?: ReactNode;
  onChange: (account: AccountRow) => void;
}) {
  const { accounts, defaultAccountId } = useSession().ledger;
  const kept = accounts.filter((account) => account.id === value && account.archived);
  const shown = [...openAccounts(accounts, defaultAccountId), ...kept].filter(
    (account) => account.id !== exclude && (currency === undefined || account.currency === currency),
  );
  return (
    <FieldGroup label={label} error={error}>
      <Chips
        options={shown.map((account) => ({ id: account.id, label: accountLabel(account, accounts) }))}
        value={value}
        label={label}
        wrap
        disabled={disabled}
        onChange={(id) => {
          const account = accounts.find((item) => item.id === id);
          if (account !== undefined) onChange(account);
        }}
      >
        {children}
      </Chips>
    </FieldGroup>
  );
}

const CATEGORIES_AT_ONCE = 8;

/**
 * Category choices as chips, the likely ones first, with a way to add a new one in place.
 * A second tap on the chosen one takes it back, unless a category is `required`.
 */
export function CategoryField({
  label = "Категория",
  value,
  ordered,
  atOnce = CATEGORIES_AT_ONCE,
  required = false,
  disabled = false,
  error,
  onChange,
}: {
  label?: string;
  value: string | null;
  /** Ids in the order to show them. By name when nothing is known about their use. */
  ordered?: readonly string[];
  /** How many to show before "ещё". */
  atOnce?: number;
  required?: boolean;
  disabled?: boolean;
  error?: string;
  onChange: (categoryId: string | null) => void;
}) {
  const { categories } = useSession().ledger;
  const [all, setAll] = useState(false);
  const [adding, setAdding] = useState(false);
  const known = new Set(categories.map((category) => category.id));
  const ids = (ordered ?? categories.map((category) => category.id)).filter((id) => known.has(id));
  // One hidden chip would only be replaced by the chip that shows it.
  const cut = all || ids.length <= atOnce + 1 ? ids.length : atOnce;
  const shown = ids.filter((id, index) => index < cut || id === value);
  return (
    <FieldGroup label={label} error={error}>
      <Chips
        options={shown.map((id) => ({ id, label: categoryName(categories, id) }))}
        value={value}
        label={label}
        wrap
        disabled={disabled}
        onChange={(id) => onChange(id === value && !required ? null : id)}
      >
        {shown.length < ids.length ? (
          <button type="button" className="chip more" disabled={disabled} onClick={() => setAll(true)}>
            ещё {ids.length - shown.length}
          </button>
        ) : null}
        {adding ? null : (
          <button type="button" className="chip more" disabled={disabled} onClick={() => setAdding(true)}>
            <Icon name="plus" small />
            новая
          </button>
        )}
      </Chips>
      {adding ? (
        <NewCategory
          disabled={disabled}
          onAdded={(id) => {
            setAdding(false);
            onChange(id);
          }}
        />
      ) : null}
    </FieldGroup>
  );
}

/** Not a form of its own: it lives inside the form of the entry. */
export function NewCategory({ disabled, onAdded }: { disabled?: boolean; onAdded: (id: string) => void }) {
  const { ledger, change } = useSession();
  const [name, setName] = useState("");
  // Sending it again after a lost answer adds nothing twice.
  const [id] = useState(() => crypto.randomUUID());
  const action = useAction();
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    input.current?.focus();
  }, []);

  async function add() {
    const wanted = name.trim();
    if (wanted === "" || action.busy) return;
    const existing = ledger.categories.find((item) => item.name.toLowerCase() === wanted.toLowerCase());
    if (existing !== undefined) {
      onAdded(existing.id);
      return;
    }
    await action.run(async () => {
      const category = await addCategory(id, wanted);
      change((current) => ({
        ...current,
        categories: [...current.categories.filter((item) => item.id !== id), category].sort(byName),
      }));
      onAdded(category.id);
    }, "Не удалось добавить категорию.");
  }

  return (
    <>
      <div className="inline-form">
        <input
          ref={input}
          value={name}
          placeholder="Название"
          aria-label="Новая категория"
          maxLength={80}
          autoComplete="off"
          enterKeyHint="done"
          disabled={disabled || action.busy}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void add();
          }}
        />
        <button
          type="button"
          className="button compact secondary"
          disabled={disabled || action.busy || name.trim() === ""}
          onClick={() => void add()}
        >
          Добавить
        </button>
      </div>
      <FieldError text={action.error} />
    </>
  );
}

const TODAY = "today";
const NEXT_TO_TODAY = "next";
/** As far as the month screen goes. */
const MONTHS_AHEAD = 120;
const WEEKDAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"] as const;

/**
 * When it happened: today and yesterday one tap away, every earlier day in a calendar.
 * `ahead` is for something still to come: tomorrow takes the place of yesterday, and the calendar goes on.
 */
export function DayField({
  value,
  ahead = false,
  disabled,
  onChange,
}: {
  value: string;
  ahead?: boolean;
  disabled?: boolean;
  onChange: (day: string) => void;
}) {
  const { today } = useSession();
  const [picking, setPicking] = useState(false);
  const next = addDays(today, ahead ? 1 : -1);
  const chosen = value === today ? TODAY : value === next ? NEXT_TO_TODAY : null;
  return (
    <FieldGroup label="Когда">
      <Chips
        options={[
          { id: TODAY, label: "Сегодня" },
          { id: NEXT_TO_TODAY, label: ahead ? "Завтра" : "Вчера" },
        ]}
        value={chosen}
        label="Когда"
        wrap
        disabled={disabled}
        onChange={(id) => {
          onChange(id === TODAY ? today : next);
          setPicking(false);
        }}
      >
        <button
          type="button"
          className="chip"
          aria-pressed={chosen === null}
          aria-expanded={picking}
          disabled={disabled}
          onClick={() => setPicking(!picking)}
        >
          <Icon name="calendar" small />
          <span>{chosen === null ? formatDayOf(value, today) : "Другой день"}</span>
        </button>
      </Chips>
      {picking ? (
        <Calendar
          value={value}
          ahead={ahead}
          onPick={(day) => {
            hapticSelect();
            onChange(day);
            setPicking(false);
          }}
        />
      ) : null}
    </FieldGroup>
  );
}

/** One month of days. Our own, because some of the desktop clients have no date picker. */
function Calendar({ value, ahead, onPick }: { value: string; ahead: boolean; onPick: (day: string) => void }) {
  const { today } = useSession();
  const [point, setPoint] = useState(monthOfDay(value));
  const calendar = useRef<HTMLDivElement>(null);
  // It opens at the bottom of a sheet, often below the edge.
  useLayoutEffect(() => {
    calendar.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const days = Array.from({ length: daysInMonth(point) }, (_, index) => dayOfMonth(point, index + 1));
  return (
    <div className="calendar card" ref={calendar}>
      <div className="calendar-head">
        <button
          type="button"
          className="icon-button"
          aria-label="Месяц раньше"
          disabled={point.year <= 2000 && point.month === 1}
          onClick={() => setPoint(addMonths(point, -1))}
        >
          <Icon name="back" small />
        </button>
        <span aria-live="polite">{formatMonthTitle(point)}</span>
        <button
          type="button"
          className="icon-button"
          aria-label="Месяц позже"
          disabled={compareMonths(point, addMonths(monthOfDay(today), ahead ? MONTHS_AHEAD : 0)) >= 0}
          onClick={() => setPoint(addMonths(point, 1))}
        >
          <Icon name="forward" small />
        </button>
      </div>
      <div className="calendar-grid">
        {WEEKDAYS.map((weekday) => (
          <span key={weekday} className="calendar-weekday" aria-hidden="true">
            {weekday}
          </span>
        ))}
        {days.map((day, index) => (
          <button
            key={day}
            type="button"
            style={index === 0 ? { gridColumnStart: leadingBlanks(point) + 1 } : undefined}
            aria-label={formatDay(day)}
            aria-pressed={day === value}
            aria-current={day === today ? "date" : undefined}
            disabled={!ahead && day > today}
            onClick={() => onPick(day)}
          >
            {index + 1}
          </button>
        ))}
      </div>
    </div>
  );
}
