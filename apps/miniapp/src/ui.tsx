import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { errorText } from "./api";
import { addMonths, formatMonthTitle, type MonthPoint, sameMonth } from "./format";
import { hapticError, hapticSelect, hapticSuccess, holdBackButton, holdClosing, holdSwipes } from "./telegram";

const ICONS = {
  back: "M15 5l-7 7 7 7",
  forward: "M9 5l7 7-7 7",
  close: "M6 6l12 12M18 6L6 18",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  plus: "M12 5v14M5 12h14",
  check: "M5 12.5l4.5 4.5L19 7.5",
  month: "M5 20V11M12 20V4M19 20v-6",
  entries: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  accounts: "M4 7.5A2.5 2.5 0 0 1 6.5 5H17v3M4 7.5V17a2 2 0 0 0 2 2h14V8H4.5M16.5 13.5h.01",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  filter: "M4 7h16M7 12h10M10 17h4",
  transfer: "M4 9h15l-4-4M20 15H5l4 4",
  calendar: "M5 6h14v13H5zM5 10h14M9 4v3M15 4v3",
  sign: "M8 4v8M4 8h8M13 17h7M18 5L6 19",
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, small = false }: { name: IconName; small?: boolean }) {
  return (
    <svg className={small ? "icon small" : "icon"} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={ICONS[name]} />
    </svg>
  );
}

/** Which of three sizes the large number is set in, so that a long one still fits the narrowest phone. */
export function figureSize(text: string): "small" | "medium" | undefined {
  if (text.length > 13) return "small";
  return text.length > 9 ? "medium" : undefined;
}

/**
 * What a screen says when it has nothing to list or could not load, with one way forward.
 * Announced to screen readers; a problem interrupts, the rest waits its turn.
 */
export function Notice({
  title,
  text,
  action,
  tone = "plain",
}: {
  title?: string;
  text: ReactNode;
  action?: { readonly label: string; readonly onClick: () => void };
  tone?: "plain" | "problem";
}) {
  return (
    <div className="card notice" role={tone === "problem" ? "alert" : "status"}>
      {title ? <p className="notice-title">{title}</p> : null}
      <p>{text}</p>
      {action ? (
        <button type="button" className="button" onClick={action.onClick}>
          {action.label}
        </button>
      ) : null}
    </div>
  );
}

/** A refresh that failed while older data is still on screen: one line above it, so nothing has to go away. */
export function Stale({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div className="stale" role="alert">
      <span>{error} Показаны прежние данные.</span>
      <button type="button" className="button compact plain" onClick={onRetry}>
        Повторить
      </button>
    </div>
  );
}

/** Grey blocks in the shape of the cards to come, shown only until the first answer arrives. */
export function Skeleton({ blocks }: { blocks: readonly number[] }) {
  return (
    <div className="skeleton" role="status" aria-busy="true" aria-label="Загрузка">
      {blocks.map((height, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the blocks are a fixed, unordered placeholder.
        <span key={index} className="skeleton-block" style={{ height }} />
      ))}
    </div>
  );
}

export function MonthSwitcher({
  point,
  today,
  busy,
  onChange,
}: {
  point: MonthPoint;
  today: MonthPoint;
  busy: boolean;
  onChange: (point: MonthPoint) => void;
}) {
  const current = sameMonth(point, today);
  const [name, year] = formatMonthTitle(point).split(" ");
  const go = (next: MonthPoint) => {
    hapticSelect();
    onChange(next);
  };
  return (
    <header className="switcher">
      <h1 className={busy ? "screen-title busy" : "screen-title"}>
        {name} <span className="year">{year}</span>
      </h1>
      {current ? null : (
        <button type="button" className="button compact plain" onClick={() => go(today)}>
          Сегодня
        </button>
      )}
      <button
        type="button"
        className="icon-button"
        aria-label="Месяц раньше"
        disabled={point.year <= 2000 && point.month <= 1}
        onClick={() => go(addMonths(point, -1))}
      >
        <Icon name="back" />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label="Месяц позже"
        disabled={point.year >= today.year + 10}
        onClick={() => go(addMonths(point, 1))}
      >
        <Icon name="forward" />
      </button>
    </header>
  );
}

/** A page one level below a screen, with the way back in its header and on the client's back button. */
export function SubPage({ title, onBack, children }: { title: string; onBack: () => void; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    return holdBackButton(() => back.current());
  }, []);
  return (
    <section>
      <header className="subpage-head">
        <button type="button" className="icon-button" aria-label="Назад" onClick={onBack}>
          <Icon name="back" />
        </button>
        <h1 className="screen-title" ref={heading} tabIndex={-1}>
          {title}
        </h1>
      </header>
      <div className="stack">{children}</div>
    </section>
  );
}

export type ChipOption = { readonly id: string; readonly label: string; readonly count?: number };

/**
 * A set of choices, at most one of which is on. In a row it scrolls sideways; wrapped it shows them all.
 * `children` are further chips that do something else than choosing.
 */
export function Chips({
  options,
  value,
  label,
  wrap = false,
  disabled = false,
  onChange,
  children,
}: {
  options: readonly ChipOption[];
  value: string | null;
  label: string;
  wrap?: boolean;
  disabled?: boolean;
  onChange: (id: string) => void;
  children?: ReactNode;
}) {
  return (
    <fieldset className={wrap ? "chips wrap" : "chips"}>
      <legend className="visually-hidden">{label}</legend>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          className="chip"
          aria-pressed={option.id === value}
          disabled={disabled}
          onClick={() => {
            hapticSelect();
            onChange(option.id);
          }}
        >
          <span>{option.label}</span>
          {option.count === undefined ? null : <span className="chip-count">{option.count}</span>}
        </button>
      ))}
      {children}
    </fieldset>
  );
}

/** Two to four views of the same thing side by side, exactly one of them on. */
export function Segment<T extends string>({
  options,
  value,
  label,
  onChange,
}: {
  options: readonly { readonly id: T; readonly label: string }[];
  value: T;
  label: string;
  onChange: (id: T) => void;
}) {
  return (
    <fieldset className="segment">
      <legend className="visually-hidden">{label}</legend>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={option.id === value}
          onClick={() => {
            if (option.id === value) return;
            hapticSelect();
            onChange(option.id);
          }}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

/**
 * A panel that rises over the screen for one object and what can be done with it.
 * It is a modal dialog: focus stays inside, Escape, the scrim, the close control,
 * and the Telegram back button all close it. The parent renders it only while it is open.
 * The footer stays in view above the keyboard; an element with `data-autofocus` gets the focus.
 * With `unsaved` input every way out asks first, and only the answer throws the input away.
 */
export function Sheet({
  title,
  head,
  footer,
  unsaved = false,
  busy = false,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  /** Takes the place of the visible title, which screen readers still get. */
  head?: ReactNode;
  footer?: ReactNode;
  unsaved?: boolean;
  /** A write is under way: the sheet stays to say how it went. */
  busy?: boolean;
  onClose: () => void;
  onSubmit?: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pressedScrim = useRef(false);
  const titleId = useId();
  const [asking, setAsking] = useState(false);
  const leave = () => {
    if (busy) return;
    if (unsaved) setAsking(true);
    else onClose();
  };
  const close = useRef(leave);
  close.current = leave;

  // Before the browser paints, and within the tap that opened the sheet: iOS shows the keyboard only then.
  useLayoutEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    element?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const releaseBack = holdBackButton(() => close.current());
    const releaseSwipes = holdSwipes();
    return () => {
      releaseBack();
      releaseSwipes();
      if (element?.open) element.close();
    };
  }, []);

  useEffect(() => (unsaved ? holdClosing() : undefined), [unsaved]);

  /** On a second Escape some browsers close a dialog without asking. Whether it closes is still for `leave` to say. */
  function closedByBrowser() {
    const element = dialog.current;
    if (element === null || element.open) return;
    leave();
    setTimeout(() => {
      if (element.isConnected && !element.open) element.showModal();
    });
  }

  const content = (
    <>
      <div className="sheet-head">
        <h2 className={head === undefined ? "sheet-title" : "visually-hidden"} id={titleId}>
          {title}
        </h2>
        {head}
        <button type="button" className="icon-button" aria-label="Закрыть" onClick={leave}>
          <Icon name="close" />
        </button>
      </div>
      <div className="sheet-body" inert={asking}>
        {children}
      </div>
      {asking ? (
        <div className="sheet-foot" role="alert">
          <p className="foot-question">Закрыть без сохранения?</p>
          <div className="button-pair">
            <button type="button" className="button secondary" onClick={() => setAsking(false)}>
              Продолжить
            </button>
            <button type="button" className="button danger" onClick={onClose}>
              Не сохранять
            </button>
          </div>
        </div>
      ) : footer === undefined ? null : (
        <div className="sheet-foot">{footer}</div>
      )}
    </>
  );

  // Outside of the screen's markup, because a sheet can open from inside the form of another one.
  return createPortal(
    // biome-ignore lint/a11y/useKeyWithClickEvents: the click is the scrim; the keyboard closes with Escape (onCancel) or the close control.
    <dialog
      ref={dialog}
      className="sheet"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        // One that cannot be stopped is followed by `close`, which is answered below.
        if (event.cancelable) leave();
      }}
      onClose={closedByBrowser}
      onPointerDown={(event) => {
        pressedScrim.current = event.target === dialog.current;
      }}
      onClick={(event) => {
        // The dialog itself is the scrim around the panel. A press that began inside, such as selecting text or
        // one the layout moved under, also ends as a click on the dialog, but nobody meant to close anything.
        if (event.target === dialog.current && pressedScrim.current) leave();
      }}
    >
      {onSubmit === undefined ? (
        <div className="sheet-frame">{content}</div>
      ) : (
        <form
          className="sheet-frame"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            // Events follow the component tree: the sheet below would take this one for its own.
            event.stopPropagation();
            onSubmit();
          }}
        >
          {content}
        </form>
      )}
    </dialog>,
    document.body,
  );
}

/**
 * A destructive action that needs a second tap. The first tap arms it and says what will happen;
 * it disarms by itself after a few seconds.
 */
export function ConfirmButton({
  label,
  confirmLabel,
  disabled,
  onConfirm,
}: {
  label: string;
  confirmLabel: string;
  disabled?: boolean;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <button
      type="button"
      className={armed ? "button danger armed" : "button danger"}
      disabled={disabled}
      onClick={() => {
        if (!armed) {
          setArmed(true);
          return;
        }
        setArmed(false);
        onConfirm();
      }}
    >
      {armed ? confirmLabel : label}
    </button>
  );
}

/** The one button a sheet is about. */
export function SaveButton({ label, busy }: { label: string; busy: boolean }) {
  return (
    <button type="submit" className="button" disabled={busy} aria-busy={busy}>
      {busy ? "Сохраняю…" : label}
    </button>
  );
}

/** An on/off setting: the whole row is the control. */
export function SwitchRow({
  title,
  hint,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="row"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => {
        hapticSelect();
        onChange(!checked);
      }}
    >
      <span>
        {title}
        {hint === undefined ? null : <small className="row-hint">{hint}</small>}
      </span>
      <span className="switch" aria-hidden="true" />
    </button>
  );
}

/** A row that leads to more: a page, a list or a sheet. */
export function LinkRow({
  title,
  hint,
  value,
  onClick,
}: {
  title: string;
  hint?: string;
  value?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" className="row" onClick={onClick}>
      <span>
        <span className="row-title">{title}</span>
        {hint === undefined || hint === "" ? null : <small className="row-hint">{hint}</small>}
      </span>
      <span className="row-value">
        {value}
        <Icon name="forward" small />
      </span>
    </button>
  );
}

/** The last row of a list: adds to it. */
export function AddRow({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="row action" disabled={disabled} onClick={onClick}>
      <Icon name="plus" small />
      {label}
    </button>
  );
}

export function FieldError({ text, id }: { text: string; id?: string }) {
  if (text === "") return null;
  return (
    <p className="field-error" role="alert" id={id}>
      {text}
    </p>
  );
}

export type Action = {
  readonly busy: boolean;
  readonly error: string;
  /** Runs a write. True when it worked; otherwise `error` holds a sentence to show. False too while another runs. */
  readonly run: (write: () => Promise<unknown>, fallback: string) => Promise<boolean>;
};

/** One write at a time, with its progress and its failure. */
export function useAction(): Action {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  async function run(write: () => Promise<unknown>, fallback: string): Promise<boolean> {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await write();
      hapticSuccess();
      return true;
    } catch (caught) {
      hapticError();
      setError(errorText(caught, fallback));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}

type ToastAction = { readonly label: string; readonly onClick: () => void };
type Toast = { readonly text: string; readonly id: number; readonly action: ToastAction | null };

const TOAST_MS = 2600;
/** Long enough to read the line and reach for the button. */
const TOAST_ACTION_MS = 6000;
let toast: Toast | null = null;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
const toastListeners = new Set<() => void>();

function publishToast(next: Toast | null): void {
  toast = next;
  for (const listener of toastListeners) listener();
}

/** Confirms a finished action in a line that goes away by itself, with at most one thing to do next. */
export function showToast(text: string, action: ToastAction | null = null): void {
  clearTimeout(toastTimer);
  publishToast({ text, id: Date.now(), action });
  toastTimer = setTimeout(() => publishToast(null), action === null ? TOAST_MS : TOAST_ACTION_MS);
}

/** The place toasts appear. Rendered once, above the navigation. */
export function Toaster() {
  const message = useSyncExternalStore(
    (listener) => {
      toastListeners.add(listener);
      return () => toastListeners.delete(listener);
    },
    () => toast,
  );
  const action = message?.action ?? null;
  return (
    <div role="status" aria-live="polite">
      {message ? (
        <div className="toast" key={message.id}>
          <span className="toast-text">{message.text}</span>
          {action ? (
            <button
              type="button"
              onClick={() => {
                publishToast(null);
                action.onClick();
              }}
            >
              {action.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
