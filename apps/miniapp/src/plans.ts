import type { IncomePlan, RegularPayment } from "@mon22r/domain";

import {
  createPlan,
  createRegular,
  type NewPlan,
  type NewRegular,
  type PlanPatch,
  type RegularPatch,
  updatePlan,
  updateRegular,
} from "./api";
import { dayOfMonth, daysInMonth, monthKey } from "./format";

/** Writes behind regular payments and expected income that take more than one call. */

export type WantedRegular = Omit<NewRegular, "id" | "startMonth">;
/** `startMonth` belongs to a one-time income. The server decides which month a monthly one starts with. */
export type WantedPlan = Omit<Required<NewPlan>, "id" | "startMonth"> & Pick<NewPlan, "startMonth">;

/** Like an entry, a new payment goes out under one id, and what came back is brought in line with the form. */
export async function saveRegular(id: string, wanted: WantedRegular, saved: RegularPayment | null): Promise<void> {
  const written = saved ?? (await createRegular({ ...wanted, id }));
  const patch: RegularPatch = changedFields(written, wanted);
  if (Object.keys(patch).length > 0) await updateRegular(written.id, patch);
}

export async function savePlan(id: string, wanted: WantedPlan, saved: IncomePlan | null): Promise<void> {
  const written = saved ?? (await createPlan({ ...wanted, id }));
  // How often it repeats is settled when the plan is made.
  const { recurrence: _, startMonth, ...terms } = wanted;
  const moved = startMonth !== undefined && startMonth !== startOf(written);
  const patch: PlanPatch = { ...changedFields(written, terms), ...(moved ? { startMonth } : {}) };
  if (Object.keys(patch).length > 0) await updatePlan(written.id, patch);
}

/** The one day a one-time income is expected on. */
export function onceDay(plan: IncomePlan): string {
  const point = { year: plan.startYear, month: plan.startMonth };
  return dayOfMonth(point, Math.min(plan.dayOfMonth, daysInMonth(point)));
}

function startOf({ startYear, startMonth }: IncomePlan): string {
  return monthKey({ year: startYear, month: startMonth });
}

/** The fields of `wanted` that differ from `saved`. */
export function changedFields<T extends object>(saved: object, wanted: T): Partial<T> {
  const before = new Map(Object.entries(saved));
  return Object.fromEntries(Object.entries(wanted).filter(([key, value]) => before.get(key) !== value)) as Partial<T>;
}
