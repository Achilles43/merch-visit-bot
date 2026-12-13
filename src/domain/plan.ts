import type { MultiDayMode } from "../config.ts";

export interface StopForPlan {
  shopId: number;
  /** Canonical day group of the stop, e.g. "1,5". */
  dayGroup: string;
}

export interface PlanItem { shopId: number; optional: boolean }

/**
 * Build one person's plan for a weekday from their route stops.
 *
 * MULTI_DAY_MODE=both   → a shop with days "1,5" is required on Monday AND on Friday.
 * MULTI_DAY_MODE=either → one visit per week is enough: the shop is offered on every listed
 *   day until visited; it is only *required* (can become "missed") on the last listed day.
 *
 * `visitedThisWeek` = shop ids this person already visited earlier in the same week.
 */
export function buildPlan(stops: StopForPlan[], weekday: number, mode: MultiDayMode, visitedThisWeek: Set<number>): PlanItem[] {
  const out = new Map<number, PlanItem>();
  for (const s of stops) {
    const days = s.dayGroup.split(",").map(Number);
    if (!days.includes(weekday)) continue;
    if (mode === "both" || days.length === 1) {
      out.set(s.shopId, { shopId: s.shopId, optional: false });
      continue;
    }
    if (visitedThisWeek.has(s.shopId)) continue;
    const isLastDay = weekday === Math.max(...days);
    const prev = out.get(s.shopId);
    out.set(s.shopId, { shopId: s.shopId, optional: prev ? prev.optional && !isLastDay : !isLastDay });
  }
  return [...out.values()];
}
