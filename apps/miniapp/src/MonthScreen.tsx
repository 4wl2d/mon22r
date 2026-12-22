import type { CurrencyTotals, HomeCurrencyEstimate } from "@mon22r/domain";
import { useState } from "react";

import { getMonth, type MonthView } from "./api";
import { categoryName, personName } from "./entries";
import {
  compareMonths,
  dayOfMonth,
  formatAmount,
  formatDay,
  formatMinor,
  formatShare,
  formatSignedAmount,
  type MonthPoint,
  monthKey,
  monthOfDay,
  shareWidth,
} from "./format";
import { useSession } from "./ledger";
import { MonthChart } from "./MonthChart";
import { MonthPlans } from "./MonthPlans";
import { comparisonLine, estimatedComparison, spendingCurrencies } from "./month";
import { useQuery } from "./store";
import { openExternal } from "./telegram";
import { Chips, figureSize, MonthSwitcher, Notice, Skeleton, Stale } from "./ui";

export const RATES_URL = "https://www.exchangerate-api.com";

export function MonthScreen({ point, onMonth }: { point: MonthPoint; onMonth: (point: MonthPoint) => void }) {
  const { today } = useSession();
  const key = monthKey(point);
  const query = useQuery(`month:${key}`, () => getMonth(key), "Не удалось загрузить месяц.");
  const view = query.data;
  return (
    <section>
      <MonthSwitcher point={point} today={monthOfDay(today)} busy={query.loading} onChange={onMonth} />
      {view !== undefined ? (
        <div className="stack wide" key={key}>
          {query.error === null ? null : <Stale error={query.error} onRetry={query.reload} />}
          <Overview view={view} point={point} />
        </div>
      ) : query.error !== null ? (
        <Notice tone="problem" text={query.error} action={{ label: "Повторить", onClick: query.reload }} />
      ) : (
        <Skeleton blocks={[132, 96, 190, 260]} />
      )}
    </section>
  );
}

function Overview({ view, point }: { view: MonthView; point: MonthPoint }) {
  const { ledger } = useSession();
  const home = ledger.user.homeCurrency;
  const currencies = spendingCurrencies(view, home);
  const headline = headlineOf(view);
  return (
    <>
      {view.entries === 0 ? <EmptyMonth point={point} /> : null}
      {headline === null ? null : (
        <Headline
          {...headline}
          comparison={
            headline.exact ? comparisonLine(view, headline.currency, point) : estimatedComparison(view, point)
          }
        />
      )}
      {view.entries > 0 && headline === null ? (
        <p className="section-note">Для общего итога в {home} не хватает курса, поэтому суммы только по валютам.</p>
      ) : null}
      {view.totalsByCurrency.length > 1 || headline?.exact === false ? (
        <CurrencyTable totals={view.totalsByCurrency} home={home} />
      ) : null}
      <MonthPlans view={view} point={point} />
      {currencies.length > 0 ? (
        <Spending view={view} point={point} currencies={currencies} compared={headline?.exact === true} />
      ) : null}
    </>
  );
}

function EmptyMonth({ point }: { point: MonthPoint }) {
  const { today, addEntry } = useSession();
  const distance = compareMonths(point, monthOfDay(today));
  if (distance > 0) return <Notice text="Этот месяц ещё не начался." />;
  if (distance < 0) return <Notice text="В этом месяце записей нет." />;
  return (
    <Notice
      title="Пока ни одной записи"
      text="Запишите первую трату: сумма и на что. Остальное подставится само."
      action={{ label: "Добавить запись", onClick: () => addEntry() }}
    />
  );
}

type HeadlineFigures = {
  readonly currency: string;
  readonly expenseMinor: number;
  readonly incomeMinor: number;
  readonly netMinor: number;
  /** One currency, counted exactly. Otherwise an estimate at the day's rate. */
  readonly exact: boolean;
  readonly asOf: string | null;
};

/** The month in one figure: exact while everything is in the home currency, otherwise estimated in it. */
function headlineOf(view: MonthView): HeadlineFigures | null {
  const { expenseInHomeCurrency: expense, incomeInHomeCurrency: income, estimateInHomeCurrency: net } = view;
  const [only] = view.totalsByCurrency;
  if (only === undefined) return null;
  if (expense === null || income === null || net === null) {
    return view.totalsByCurrency.length === 1 ? exactFigures(only) : null;
  }
  return {
    currency: net.currency,
    expenseMinor: expense.minor,
    incomeMinor: income.minor,
    netMinor: net.minor,
    exact: !isEstimate(net),
    asOf: net.asOf,
  };
}

function isEstimate(figure: HomeCurrencyEstimate): boolean {
  return figure.usedConversion;
}

function exactFigures({ currency, expenseMinor, incomeMinor }: CurrencyTotals): HeadlineFigures {
  return { currency, expenseMinor, incomeMinor, netMinor: incomeMinor - expenseMinor, exact: true, asOf: null };
}

function Headline({
  currency,
  expenseMinor,
  incomeMinor,
  netMinor,
  exact,
  asOf,
  comparison,
}: HeadlineFigures & { comparison: string }) {
  const figure = formatAmount(expenseMinor, currency);
  return (
    <section className="hero">
      <h2 className="eyebrow">{exact ? "Расходы" : "Расходы, примерно"}</h2>
      <p className="hero-number" data-size={figureSize(figure)}>
        {figure}
        <span className="hero-code">{currency}</span>
      </p>
      {comparison === "" ? null : <p className="hero-line">{comparison}</p>}
      <dl className="stats">
        <div>
          <dt>Доходы</dt>
          <dd className={incomeMinor > 0 ? "positive" : undefined}>{formatSignedAmount(incomeMinor, currency)}</dd>
        </div>
        <div>
          <dt>Разница</dt>
          <dd>{formatSignedAmount(netMinor, currency)}</dd>
        </div>
      </dl>
      {exact ? null : (
        <p className="caption">
          Все валюты пересчитаны{asOf ? ` по курсу на ${formatDay(asOf)}` : ""}:{" "}
          <button type="button" className="link" onClick={() => openExternal(RATES_URL)}>
            Rates By Exchange Rate API
          </button>
        </p>
      )}
    </section>
  );
}

/** The exact sums behind the estimate. */
function CurrencyTable({ totals, home }: { totals: readonly CurrencyTotals[]; home: string }) {
  const rows = [...totals].sort((left, right) => Number(right.currency === home) - Number(left.currency === home));
  const cell = (minor: number, currency: string) => (minor === 0 ? "—" : formatAmount(minor, currency));
  return (
    <section className="card padded">
      <table className="figures">
        <caption className="visually-hidden">Точные суммы по валютам</caption>
        <thead>
          <tr>
            <th scope="col">Валюта</th>
            <th scope="col">Расходы</th>
            <th scope="col">Доходы</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.currency}>
              <th scope="row">{row.currency}</th>
              <td>{cell(row.expenseMinor, row.currency)}</td>
              <td className={row.incomeMinor > 0 ? "positive" : undefined}>{cell(row.incomeMinor, row.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Where the money went, in one currency at a time: by day, by category, by person. */
function Spending({
  view,
  point,
  currencies,
  compared,
}: {
  view: MonthView;
  point: MonthPoint;
  currencies: readonly string[];
  /** The comparison with the month before is said already, next to the headline. */
  compared: boolean;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const { showEntries } = useSession();
  const currency = currencies.find((item) => item === chosen) ?? currencies[0] ?? "";
  const comparison = compared ? "" : comparisonLine(view, currency, point);
  return (
    <section>
      <h2 className="section-head">{currencies.length > 1 ? "Расходы подробно" : `Расходы в ${currency}`}</h2>
      {currencies.length > 1 ? (
        <div className="section-chips">
          <Chips
            options={currencies.map((code) => ({ id: code, label: code }))}
            value={currency}
            label="Валюта расходов"
            wrap
            onChange={setChosen}
          />
        </div>
      ) : null}
      <div className="stack">
        <MonthChart
          key={currency}
          view={view}
          currency={currency}
          point={point}
          comparison={comparison}
          onOpenDay={(day) => showEntries({ day: dayOfMonth(point, day) }, point)}
        />
        <CategoryBars view={view} currency={currency} point={point} />
        <PeopleBars view={view} currency={currency} point={point} />
      </div>
    </section>
  );
}

function CategoryBars({ view, currency, point }: { view: MonthView; currency: string; point: MonthPoint }) {
  const { ledger, showEntries } = useSession();
  const rows = view.categorySpend
    .filter((row) => row.currency === currency && row.spentMinor !== 0)
    .sort((left, right) => right.spentMinor - left.spentMinor);
  const total = rows.reduce((sum, row) => sum + Math.max(0, row.spentMinor), 0);
  if (rows.length === 0) return null;
  return (
    <section className="card">
      <h3 className="card-title">По категориям</h3>
      <ul className="bars">
        {rows.map((row) => (
          <li key={row.categoryId ?? "none"}>
            <BarRow
              name={categoryName(ledger.categories, row.categoryId)}
              todo={row.categoryId === null}
              minor={row.spentMinor}
              total={total}
              currency={currency}
              onOpen={() => showEntries({ categoryId: row.categoryId ?? "none" }, point)}
            >
              <LimitNote view={view} categoryId={row.categoryId} currency={currency} />
            </BarRow>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What is left of the category's limit. It asks for attention from 80% on. */
function LimitNote({ view, categoryId, currency }: { view: MonthView; categoryId: string | null; currency: string }) {
  const limit = view.limits.find((item) => item.categoryId === categoryId && item.currency === currency);
  if (limit === undefined) return null;
  const left = limit.amountMinor - limit.spentMinor;
  const state = left < 0 ? "over" : limit.spentMinor * 10 >= limit.amountMinor * 8 ? "near" : "fine";
  return (
    <span className={`bar-note ${state}`}>
      {left < 0
        ? `лимит ${formatAmount(limit.amountMinor, currency)} превышен на ${formatMinor(-left, currency)}`
        : `осталось ${formatAmount(left, currency)} из ${formatMinor(limit.amountMinor, currency)}`}
    </span>
  );
}

function PeopleBars({ view, currency, point }: { view: MonthView; currency: string; point: MonthPoint }) {
  const { ledger, showEntries } = useSession();
  const rows = view.byPerson
    .filter((row) => row.currency === currency && row.expenseMinor !== 0)
    .sort((left, right) => right.expenseMinor - left.expenseMinor);
  const total = rows.reduce((sum, row) => sum + Math.max(0, row.expenseMinor), 0);
  if (rows.length === 0) return null;
  return (
    <section className="card">
      <h3 className="card-title">Кто сколько потратил</h3>
      <ul className="bars">
        {rows.map((row) => (
          <li key={row.telegramId}>
            <BarRow
              name={personName(ledger.people, row.telegramId, ledger.person.telegramId)}
              minor={row.expenseMinor}
              total={total}
              currency={currency}
              onOpen={() => showEntries({ personId: row.telegramId }, point)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function BarRow({
  name,
  minor,
  total,
  currency,
  todo = false,
  onOpen,
  children,
}: {
  name: string;
  minor: number;
  total: number;
  currency: string;
  todo?: boolean;
  onOpen: () => void;
  children?: React.ReactNode;
}) {
  return (
    <button type="button" className={todo ? "bar-row todo" : "bar-row"} onClick={onOpen}>
      <span className="bar-name">{name}</span>
      <span className="amount">{formatAmount(minor, currency)}</span>
      <span className="bar-share">{formatShare(minor, total)}</span>
      <span className="bar-track" aria-hidden="true">
        <span className="bar-fill" style={{ width: `${shareWidth(minor, total)}%` }} />
      </span>
      {children}
    </button>
  );
}
