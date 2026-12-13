import { eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db/index.ts";
import { dayGroup } from "../domain/days.ts";
import { parseRoutesWorkbook, type ParseStats } from "./parse.ts";

export interface ImportSummary {
  parse: ParseStats;
  routeCodes: string[];
  uniqueShops: number;
  shopsCreated: number;
  shopsUpdated: number;
  shopsReactivated: number;
  shopsDeactivated: number;
  stopsActive: number;
  stopsDeactivated: number;
  stopsPerWeekday: Record<number, number>;
  /** Routes with more stops on one weekday than is realistic — likely errors in the file. */
  overloaded: Array<{ routeCode: string; weekday: number; stops: number }>;
}

/** Client confirmed no route has this many stops per day; more means the export has errors. */
export const MAX_STOPS_PER_DAY = 35;

const chunk = <T>(arr: T[], n: number): T[][] => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, (i + 1) * n));

/**
 * Idempotent import: re-running with a newer export updates routes, adds new shops and
 * deactivates shops/stops that disappeared. Nothing is ever deleted, so visit history stays.
 */
export async function importRoutes(input: string | Buffer): Promise<ImportSummary> {
  const { rows, stats } = await parseRoutesWorkbook(input);
  if (rows.length === 0) throw new Error("No valid route rows found — is this the right file? (header row with 'მენეჯერი' not found)");

  return db.transaction(async (tx) => {
    // ---- shops ----
    const wanted = new Map<string, (typeof rows)[number]>();
    for (const r of rows) if (!wanted.has(r.key)) wanted.set(r.key, r);

    const existing = await tx.select().from(schema.shops);
    const byKey = new Map(existing.map((s) => [s.key, s]));
    let shopsCreated = 0, shopsUpdated = 0, shopsReactivated = 0;

    const toInsert = [...wanted.values()].filter((r) => !byKey.has(r.key));
    for (const part of chunk(toInsert, 500)) {
      const inserted = await tx.insert(schema.shops).values(part.map((r) => ({
        key: r.key, chain: r.chain, name: r.shopName, address: r.address, cityOrRegion: r.region, format: r.format,
      }))).returning();
      for (const s of inserted) byKey.set(s.key, s);
      shopsCreated += inserted.length;
    }
    for (const r of wanted.values()) {
      const s = byKey.get(r.key)!;
      if (toInsert.includes(r)) continue;
      const changed = s.chain !== r.chain || s.name !== r.shopName || s.address !== r.address || s.cityOrRegion !== r.region;
      if (!s.active) shopsReactivated++;
      if (changed || !s.active) {
        // `format` is deliberately left alone: supervisors may have edited it in the admin page.
        await tx.update(schema.shops).set({ chain: r.chain, name: r.shopName, address: r.address, cityOrRegion: r.region, active: true }).where(eq(schema.shops.id, s.id));
        if (changed) shopsUpdated++;
      }
    }

    // ---- route stops ----
    const desired = new Map<string, { routeCode: string; shopId: number; weekday: number; dayGroup: string }>();
    for (const r of rows) {
      const shopId = byKey.get(r.key)!.id;
      const group = dayGroup(r.days);
      for (const weekday of r.days) desired.set(`${r.routeCode}|${shopId}|${weekday}`, { routeCode: r.routeCode, shopId, weekday, dayGroup: group });
    }
    const before = await tx.select({ id: schema.routeStops.id, routeCode: schema.routeStops.routeCode, shopId: schema.routeStops.shopId, weekday: schema.routeStops.weekday, active: schema.routeStops.active }).from(schema.routeStops);
    const stale = before.filter((s) => s.active && !desired.has(`${s.routeCode}|${s.shopId}|${s.weekday}`));
    for (const part of chunk(stale.map((s) => s.id), 1000)) {
      await tx.update(schema.routeStops).set({ active: false }).where(inArray(schema.routeStops.id, part));
    }
    for (const part of chunk([...desired.values()], 500)) {
      await tx.insert(schema.routeStops).values(part).onConflictDoUpdate({
        target: [schema.routeStops.routeCode, schema.routeStops.shopId, schema.routeStops.weekday],
        set: { active: true, dayGroup: sql`excluded.day_group` },
      });
    }

    // ---- shops that disappeared from the file ----
    const gone = existing.filter((s) => s.active && !wanted.has(s.key));
    for (const part of chunk(gone.map((s) => s.id), 1000)) {
      await tx.update(schema.shops).set({ active: false }).where(inArray(schema.shops.id, part));
    }

    const stopsPerWeekday: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const d of desired.values()) stopsPerWeekday[d.weekday] = (stopsPerWeekday[d.weekday] ?? 0) + 1;

    const perRouteDay = new Map<string, number>();
    for (const d of desired.values()) {
      const k = `${d.routeCode}\u0000${d.weekday}`;
      perRouteDay.set(k, (perRouteDay.get(k) ?? 0) + 1);
    }
    const overloaded = [...perRouteDay.entries()]
      .filter(([, n]) => n > MAX_STOPS_PER_DAY)
      .map(([k, stops]) => { const [routeCode, wd] = k.split("\u0000"); return { routeCode: routeCode!, weekday: Number(wd), stops }; })
      .sort((a, b) => b.stops - a.stops);

    return {
      overloaded,
      parse: stats,
      routeCodes: [...new Set(rows.map((r) => r.routeCode))].sort((a, b) => a.localeCompare(b, "ka")),
      uniqueShops: wanted.size,
      shopsCreated, shopsUpdated, shopsReactivated,
      shopsDeactivated: gone.length,
      stopsActive: desired.size,
      stopsDeactivated: stale.length,
      stopsPerWeekday,
    };
  });
}

const REASON_TEXT: Record<string, string> = {
  total_row: "totals row (ჯამი / სულ)",
  amount_only: "only a number in თანხა",
  empty_route_code: "empty route code",
  no_shop_name: "no shop name",
  invalid_day: "missing / invalid day",
};

export function formatSummary(s: ImportSummary): string {
  const skippedTotal = Object.values(s.parse.skipped).reduce((a, b) => a + (b ?? 0), 0);
  const lines = [
    "── Route import summary ─────────────────────",
    `Sheets read:        ${s.parse.sheets}${s.parse.sheetsWithoutHeader.length ? `  (no header, skipped: ${s.parse.sheetsWithoutHeader.join(", ")})` : ""}`,
    `Rows read:          ${s.parse.rowsRead}`,
    `Rows valid:         ${s.parse.rowsValid}`,
    `Rows skipped:       ${skippedTotal}`,
    ...Object.entries(s.parse.skipped).map(([k, v]) => `   · ${REASON_TEXT[k] ?? k}: ${v}`),
    `Route codes:        ${s.routeCodes.length}`,
    `Unique shops:       ${s.uniqueShops}`,
    `Shops created:      ${s.shopsCreated}`,
    `Shops updated:      ${s.shopsUpdated}`,
    `Shops reactivated:  ${s.shopsReactivated}`,
    `Shops deactivated:  ${s.shopsDeactivated}`,
    `Route stops active: ${s.stopsActive}   (deactivated: ${s.stopsDeactivated})`,
    "Route stops per weekday:",
    ...["Mon", "Tue", "Wed", "Thu", "Fri"].map((d, i) => `   · ${d}: ${s.stopsPerWeekday[i + 1] ?? 0}`),
    ...(s.overloaded.length
      ? [
          `⚠ WARNING: ${s.overloaded.length} route/day combination(s) have more than ${MAX_STOPS_PER_DAY} stops — check the file:`,
          ...s.overloaded.map((o) => `   · ${o.routeCode} — ${["", "Mon", "Tue", "Wed", "Thu", "Fri"][o.weekday]}: ${o.stops} stops`),
        ]
      : []),
    "─────────────────────────────────────────────",
  ];
  return lines.join("\n");
}
