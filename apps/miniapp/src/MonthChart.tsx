import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";

import type { MonthView } from "./api";
import { dayHeading, dayOfMonth, formatAmount, formatDay, formatMinor, formatRounded, type MonthPoint } from "./format";
import { useSession } from "./ledger";
import { chartTop, dailySpending, daysPassed, firstChartDay } from "./month";
import { hapticSelect } from "./telegram";
import { Icon } from "./ui";

const TICKS = [1, 8, 15, 22, 29];

/**
 * Spending by day as thin bars. A finger is wider than a bar, so touching or dragging chooses a day,
 * and the line below names it and opens its entries. For a keyboard and a screen reader it is a slider over the days.
 */
export function MonthChart({
  view,
  currency,
  point,
  comparison,
  onOpenDay,
}: {
  view: MonthView;
  currency: string;
  point: MonthPoint;
  comparison: string;
  onOpenDay: (day: number) => void;
}) {
  const { today } = useSession();
  const values = dailySpending(view, currency, point);
  const passed = daysPassed(point, today);
  const [chosen, setChosen] = useState<number | null>(null);
  const plot = useRef<HTMLDivElement>(null);
  if (passed === 0) return null;
  const day = chosen ?? firstChartDay(values, passed);
  const top = chartTop(values);
  const total = values.reduce((sum, value) => sum + value, 0);
  const costliest = values.indexOf(Math.max(...values)) + 1;
  const spent = values[day - 1] ?? 0;
  const chosenDay = dayOfMonth(point, day);
  const heading = dayHeading(chosenDay, today);

  function choose(next: number) {
    const allowed = Math.min(passed, Math.max(1, next));
    if (allowed === day) return;
    hapticSelect();
    setChosen(allowed);
  }

  function chooseAt(event: PointerEvent) {
    const box = plot.current?.getBoundingClientRect();
    if (box === undefined || box.width === 0) return;
    choose(Math.floor(((event.clientX - box.left) / box.width) * values.length) + 1);
  }

  return (
    <section className="card chart">
      <div className="chart-head">
        <h3 className="card-title">По дням</h3>
        <span className="aside">в среднем {formatRounded(total / passed, currency)}</span>
      </div>
      {comparison === "" ? null : <p className="chart-line">{comparison}</p>}
      <div
        ref={plot}
        className="plot"
        role="slider"
        tabIndex={0}
        aria-label={`Расходы по дням, ${currency}. Больше всего ${dayText(costliest, values, point, today, currency)}`}
        aria-valuemin={1}
        aria-valuemax={passed}
        aria-valuenow={day}
        aria-valuetext={dayText(day, values, point, today, currency)}
        style={{ gridTemplateColumns: `repeat(${values.length}, minmax(0, 1fr))` }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          chooseAt(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) chooseAt(event);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") onOpenDay(day);
          const next = steppedDay(event, day, passed);
          if (next !== null) choose(next);
        }}
      >
        {values.map((value, index) => (
          <span
            key={dayOfMonth(point, index + 1)}
            className={barClass(index + 1, day, passed, value > top)}
            style={{ height: `${top > 0 ? Math.min(100, Math.max(0, (value / top) * 100)) : 0}%` }}
          />
        ))}
        {top > 0 ? (
          <span
            className="plot-label"
            data-edge={edgeOf(costliest, values.length)}
            style={labelPlace(costliest, values.length)}
          >
            {formatAmount(values[costliest - 1] ?? 0, currency)}
          </span>
        ) : null}
      </div>
      <div className="plot-ticks" aria-hidden="true">
        {TICKS.filter((tick) => tick <= values.length).map((tick) => (
          <span key={tick} style={{ left: `${((tick - 0.5) / values.length) * 100}%` }}>
            {tick}
          </span>
        ))}
      </div>
      <button type="button" className="row chart-day" disabled={spent === 0} onClick={() => onOpenDay(day)}>
        <span>
          {heading.name}
          {heading.name === formatDay(chosenDay) ? <span className="muted"> {heading.detail}</span> : null}
        </span>
        <span className="row-value">
          {spent === 0 ? "расходов нет" : <span className="amount">{formatMinor(spent, currency)}</span>}
          {spent === 0 ? null : <Icon name="forward" small />}
        </span>
      </button>
    </section>
  );
}

function dayText(day: number, values: readonly number[], point: MonthPoint, today: string, currency: string): string {
  const { name, detail } = dayHeading(dayOfMonth(point, day), today);
  const spent = values[day - 1] ?? 0;
  return `${name}, ${detail}: ${spent === 0 ? "расходов нет" : formatMinor(spent, currency)}`;
}

function barClass(day: number, chosen: number, passed: number, cut: boolean): string {
  const state = day > passed ? " ahead" : day === chosen ? " chosen" : "";
  return `plot-bar${state}${cut ? " cut" : ""}`;
}

function edgeOf(day: number, days: number): "start" | "middle" | "end" {
  if (day <= days / 5) return "start";
  return day > (days * 4) / 5 ? "end" : "middle";
}

/** The label sits over its bar, and near an edge it grows away from it. */
function labelPlace(day: number, days: number): { left?: string; right?: string } {
  const edge = edgeOf(day, days);
  if (edge === "start") return { left: `${((day - 1) / days) * 100}%` };
  if (edge === "end") return { right: `${((days - day) / days) * 100}%` };
  return { left: `${((day - 0.5) / days) * 100}%` };
}

function steppedDay(event: KeyboardEvent, day: number, last: number): number | null {
  const steps: Readonly<Record<string, number>> = {
    ArrowLeft: day - 1,
    ArrowDown: day - 1,
    ArrowRight: day + 1,
    ArrowUp: day + 1,
    PageDown: day - 7,
    PageUp: day + 7,
    Home: 1,
    End: last,
  };
  const next = steps[event.key];
  if (next === undefined) return null;
  event.preventDefault();
  return next;
}
