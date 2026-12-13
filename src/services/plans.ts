import { and, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { config } from "../config.ts";
import { db, schema } from "../db/index.ts";
import { buildPlan } from "../domain/plan.ts";
import { isoWeekday, localDate, weekStart } from "../domain/time.ts";

export const today = () => localDate(new Date(), config.tz);

type Person = typeof schema.people.$inferSelect;

/**
 * Materialise one person's plan for a date from route_stops (idempotent).
 * `weekdayOverride` is a demo tool: build today's plan from another weekday's stops.
 */
export async function ensurePlanForPerson(person: Person, date: string, weekdayOverride?: number): Promise<void> {
  if (weekdayOverride) {
    // Rebuild: drop today's not-yet-visited plan rows for this person first.
    await db.execute(sql`
      delete from daily_plans p where p.date = ${date} and p.person_id = ${person.id}
        and not exists (select 1 from visits v where v.person_id = p.person_id and v.shop_id = p.shop_id and v.planned_date = p.date)`);
  } else {
    const [has] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.dailyPlans)
      .where(and(eq(schema.dailyPlans.date, date), eq(schema.dailyPlans.personId, person.id)));
    if (has && has.n > 0) return;
  }
  const weekday = weekdayOverride ?? isoWeekday(date);
  if (weekday > 5) return;

  const stops = await db.select({ shopId: schema.routeStops.shopId, dayGroup: schema.routeStops.dayGroup })
    .from(schema.routeStops)
    .innerJoin(schema.shops, eq(schema.shops.id, schema.routeStops.shopId))
    .where(and(eq(schema.routeStops.routeCode, person.routeCode), eq(schema.routeStops.active, true), eq(schema.shops.active, true)));

  let visited = new Set<number>();
  if (config.multiDayMode === "either") {
    const rows = await db.select({ shopId: schema.visits.shopId }).from(schema.visits).where(and(
      eq(schema.visits.personId, person.id), isNotNull(schema.visits.checkInAt),
      gte(schema.visits.plannedDate, weekStart(date)), lt(schema.visits.plannedDate, date),
    ));
    visited = new Set(rows.map((r) => r.shopId));
  }
  const items = buildPlan(stops, weekday, config.multiDayMode, visited);
  if (items.length === 0) return;
  await db.insert(schema.dailyPlans).values(items.map((i) => ({ date, personId: person.id, shopId: i.shopId, optional: i.optional }))).onConflictDoNothing();
}

export async function ensurePlans(date: string): Promise<void> {
  const people = await db.select().from(schema.people).where(eq(schema.people.active, true));
  for (const p of people) await ensurePlanForPerson(p, date);
}

export interface PlanEntry {
  shopId: number; chain: string; name: string; address: string; format: "small" | "large";
  optional: boolean; planned: boolean;
  visitId: number | null; status: "todo" | "open" | "verified" | "flagged" | "missed";
  checkInAt: Date | null; checkOutAt: Date | null;
}

/** Today's plan with visit status; not-yet-visited shops first. Includes off-route visits. */
export async function getPlan(person: Person, date: string): Promise<PlanEntry[]> {
  await ensurePlanForPerson(person, date);
  const plans = await db.select({ shopId: schema.dailyPlans.shopId, optional: schema.dailyPlans.optional })
    .from(schema.dailyPlans).where(and(eq(schema.dailyPlans.date, date), eq(schema.dailyPlans.personId, person.id)));
  const visits = await db.select().from(schema.visits).where(and(eq(schema.visits.personId, person.id), eq(schema.visits.plannedDate, date)));
  const shopIds = [...new Set([...plans.map((p) => p.shopId), ...visits.map((v) => v.shopId)])];
  if (shopIds.length === 0) return [];
  const shops = await db.select().from(schema.shops).where(inArray(schema.shops.id, shopIds));
  const shopById = new Map(shops.map((s) => [s.id, s]));
  const visitByShop = new Map(visits.map((v) => [v.shopId, v]));
  const planByShop = new Map(plans.map((p) => [p.shopId, p]));

  const entries: PlanEntry[] = shopIds.map((id) => {
    const s = shopById.get(id)!;
    const v = visitByShop.get(id);
    const p = planByShop.get(id);
    return {
      shopId: id, chain: s.chain, name: s.name, address: s.address, format: s.format,
      optional: p?.optional ?? false, planned: Boolean(p),
      visitId: v?.id ?? null, status: v ? v.status : "todo",
      checkInAt: v?.checkInAt ?? null, checkOutAt: v?.checkOutAt ?? null,
    };
  });
  const order = { open: 0, todo: 1, missed: 2, flagged: 3, verified: 3 } as const;
  return entries.sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name, "ka"));
}
