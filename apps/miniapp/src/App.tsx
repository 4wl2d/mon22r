import type { User } from "@mon22r/domain";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { AccountsScreen } from "./AccountsScreen";
import { ApiError, errorText, getMe, getSuggestions, type Me } from "./api";
import { EntriesScreen } from "./EntriesScreen";
import { EntrySheet, type EntryTarget } from "./EntrySheet";
import { ANY_ENTRY, type EntryFilter } from "./entries";
import { type MonthPoint, monthOfDay, todayIn } from "./format";
import { type Ledger, type Session, SessionContext } from "./ledger";
import { MonthScreen } from "./MonthScreen";
import { type SettingsPage, SettingsScreen } from "./SettingsScreen";
import { SetupScreen } from "./SetupScreen";
import { invalidate, refreshVisible, resetStore, useQuery } from "./store";
import { hapticSelect, holdBackButton } from "./telegram";
import { Icon, type IconName, Notice, Skeleton, showToast, Toaster } from "./ui";

type Screen = "month" | "entries" | "accounts" | "settings";
type Tab = { readonly id: Screen; readonly label: string; readonly icon: IconName };

/** The place for adding is between the two halves. */
const LEFT_TABS: readonly Tab[] = [
  { id: "month", label: "Месяц", icon: "month" },
  { id: "entries", label: "Записи", icon: "entries" },
];
const RIGHT_TABS: readonly Tab[] = [
  { id: "accounts", label: "Счета", icon: "accounts" },
  { id: "settings", label: "Настройки", icon: "settings" },
];

type Gate =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly title: string; readonly text: string; readonly retry: boolean }
  | { readonly status: "setup"; readonly user: User | null }
  | { readonly status: "ready"; readonly ledger: Ledger };

function gateFrom({ ready, user, ...rest }: Me): Gate {
  return !ready || user === null ? { status: "setup", user } : { status: "ready", ledger: { ...rest, user } };
}

/** Telegram vouches for this person, but the ledger is not theirs to open. */
function isClosed(error: unknown): boolean {
  return error instanceof ApiError && error.code === "no_access";
}

function gateFor(error: unknown): Gate {
  // Asking again with the same launch data does not help somebody who has no access.
  const retry = !isClosed(error) && !(error instanceof ApiError && error.status === 401);
  return { status: "error", title: "mon22r не открылся", text: errorText(error, "Не удалось открыть учёт."), retry };
}

const LEFT: Gate = {
  status: "error",
  title: "Вы вышли из общего бюджета",
  text: "Ваши записи остались в нём. Вернуться можно по новому приглашению от владельца.",
  retry: false,
};

export function App() {
  const [gate, setGate] = useState<Gate>({ status: "loading" });
  const latest = useRef<Promise<Me> | null>(null);

  /** `left`: this person has just left a ledger, and may have another one to open. */
  const load = useCallback((quiet: boolean, left = false) => {
    if (!quiet) setGate({ status: "loading" });
    const read = getMe();
    latest.current = read;
    read.then(
      (me) => {
        // An older answer must not cover a newer one.
        if (latest.current !== read) return;
        latest.current = null;
        setGate(gateFrom(me));
        if (left) showToast("Вы вышли из общего бюджета. Ваши записи остались в нём.");
      },
      (error: unknown) => {
        if (latest.current !== read) return;
        latest.current = null;
        const closed = isClosed(error);
        if (closed) resetStore();
        // A background refresh that fails leaves the screen alone, unless the ledger has closed.
        setGate((current) => {
          if (current.status === "error" || (current.status !== "loading" && !closed)) return current;
          return left && closed ? LEFT : gateFor(error);
        });
      },
    );
  }, []);

  useEffect(() => load(false), [load]);

  // Coming back from the chat: entries and categories may have changed there.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      load(true);
      refreshVisible();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  const change: Session["change"] = useCallback(
    (next) => {
      setGate((current) => (current.status === "ready" ? { status: "ready", ledger: next(current.ledger) } : current));
      // An answer still on its way may be from before this change.
      if (latest.current !== null) load(true);
    },
    [load],
  );

  const reload: Session["reload"] = useCallback(() => load(true), [load]);

  const left: Session["left"] = useCallback(() => {
    // Nothing that was read before belongs to what this person opens next.
    resetStore();
    load(false, true);
  }, [load]);

  if (gate.status === "ready") return <ReadyApp ledger={gate.ledger} change={change} reload={reload} left={left} />;
  return (
    <div className="app">
      <main className="page">
        {gate.status === "loading" ? <Skeleton blocks={[44, 168, 220]} /> : null}
        {gate.status === "error" ? (
          <Notice
            tone="problem"
            title={gate.title}
            text={gate.text}
            action={gate.retry ? { label: "Повторить", onClick: () => load(false) } : undefined}
          />
        ) : null}
        {gate.status === "setup" ? <SetupScreen user={gate.user} onReady={() => load(false)} /> : null}
      </main>
      <Toaster />
    </div>
  );
}

/** Where "back" leads after a tap on a total has opened its entries. */
type Origin = { readonly screen: Screen; readonly scroll: number };

function ReadyApp({ ledger, change, reload, left }: { ledger: Ledger } & Pick<Session, "change" | "reload" | "left">) {
  const { timeZone } = ledger.user;
  const today = useToday(timeZone);
  const [screen, setScreen] = useState<Screen>("month");
  const [month, setMonth] = useState<MonthPoint>(() => monthOfDay(today));
  const [filter, setFilter] = useState<EntryFilter>(ANY_ENTRY);
  const [page, setPage] = useState<SettingsPage | null>(null);
  const [origin, setOrigin] = useState<Origin | null>(null);
  // The number tells one opening from the next, so that "one more" starts with an empty sheet.
  const [sheet, setSheet] = useState<{ readonly target: EntryTarget; readonly round: number } | null>(null);
  const scroll = useRef(0);
  // Read ahead for the entry sheet, whose categories would otherwise change places right after it opens.
  useQuery("suggestions", getSuggestions, "");

  // biome-ignore lint/correctness/useExhaustiveDependencies: the position belongs to the screen that has just appeared.
  useLayoutEffect(() => {
    window.scrollTo(0, scroll.current);
  }, [screen]);

  function show(next: Screen, position = 0) {
    scroll.current = position;
    setOrigin(null);
    setScreen(next);
  }

  const back = useRef(() => {});
  back.current = () => {
    if (origin !== null) show(origin.screen, origin.scroll);
  };
  const returnable = origin !== null;
  useEffect(() => (returnable ? holdBackButton(() => back.current()) : undefined), [returnable]);

  function openTab(next: Screen) {
    // The tab that is open already leads to its top, out of a page below it or a list opened from a total.
    if (next === screen) window.scrollTo(0, 0);
    hapticSelect();
    setPage(null);
    if (next === "entries" && (next !== screen || origin !== null)) setFilter(ANY_ENTRY);
    show(next);
  }

  const session = useMemo((): Session => {
    const openEntry = (target: EntryTarget) => setSheet((last) => ({ target, round: (last?.round ?? 0) + 1 }));
    return {
      ledger,
      today,
      change,
      reload,
      left,
      openEntry,
      addEntry: (preset) => openEntry({ type: "new", preset }),
      entriesChanged: () => {
        for (const key of ["month:", "tx:", "search:", "suggestions"]) invalidate(key);
        // Balances and the order of the accounts come with the profile.
        reload();
      },
      showEntries: (wanted, point) => {
        hapticSelect();
        setOrigin({ screen, scroll: window.scrollY });
        setFilter({ ...ANY_ENTRY, ...wanted });
        if (point !== undefined) setMonth(point);
        scroll.current = 0;
        setScreen("entries");
      },
    };
  }, [ledger, today, screen, change, reload, left]);

  const tab = ({ id, label, icon }: Tab) => (
    <button key={id} type="button" aria-current={screen === id ? "page" : undefined} onClick={() => openTab(id)}>
      <Icon name={icon} />
      {label}
    </button>
  );
  return (
    <SessionContext value={session}>
      <div className="app">
        <main className="page with-nav">
          {screen === "month" ? <MonthScreen point={month} onMonth={setMonth} /> : null}
          {screen === "entries" ? (
            <EntriesScreen point={month} onMonth={setMonth} filter={filter} onFilter={setFilter} />
          ) : null}
          {screen === "accounts" ? <AccountsScreen /> : null}
          {screen === "settings" ? <SettingsScreen page={page} month={month} onPage={setPage} /> : null}
        </main>
        <Toaster />
        <nav className="nav" aria-label="Разделы">
          <div className="nav-row">
            {LEFT_TABS.map(tab)}
            <button
              type="button"
              className="nav-add"
              aria-label="Добавить запись"
              aria-haspopup="dialog"
              onClick={() => session.addEntry()}
            >
              <span className="nav-plus">
                <Icon name="plus" />
              </span>
            </button>
            {RIGHT_TABS.map(tab)}
          </div>
        </nav>
      </div>
      {sheet === null ? null : <EntrySheet key={sheet.round} target={sheet.target} onClose={() => setSheet(null)} />}
    </SessionContext>
  );
}

/** The local day. It moves on when the app comes back into view, and at midnight when it stays open. */
function useToday(timeZone: string): string {
  const [today, setToday] = useState(() => todayIn(timeZone));
  useEffect(() => {
    const refresh = () => setToday(todayIn(timeZone));
    refresh();
    const timer = setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [timeZone]);
  return today;
}
