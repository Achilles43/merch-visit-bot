import { parse } from "csv-parse/sync";
import { eq, notInArray, sql } from "drizzle-orm";
import { db, schema } from "../db/index.ts";
import { cleanText, normalisePhone } from "../domain/shopKey.ts";

/** Client rule: route codes containing "MARLIN" are merchandiser routes, all others pre-seller. */
export function roleForRoute(routeCode: string): "merchandiser" | "preseller" {
  return /marlin/i.test(routeCode) ? "merchandiser" : "preseller";
}

export interface PeopleSummary { read: number; created: number; updated: number; deactivated: number; skipped: string[]; unknownRoutes: string[] }

/** Import people.csv: `route_code,full_name,phone,role,supervisor_name`. Upsert by phone. */
export async function importPeople(csvText: string): Promise<PeopleSummary> {
  const records = parse(csvText.replace(/^﻿/, ""), { columns: (h: string[]) => h.map((x) => x.trim().toLowerCase()), skip_empty_lines: true, trim: true }) as Record<string, string>[];
  const summary: PeopleSummary = { read: records.length, created: 0, updated: 0, deactivated: 0, skipped: [], unknownRoutes: [] };

  const routes = new Set((await db.selectDistinct({ c: schema.routeStops.routeCode }).from(schema.routeStops)).map((r) => r.c));
  const seenPhones: string[] = [];

  await db.transaction(async (tx) => {
    for (const [i, rec] of records.entries()) {
      const routeCode = cleanText(rec.route_code);
      const fullName = cleanText(rec.full_name);
      const phone = normalisePhone(rec.phone);
      const given = cleanText(rec.role).toLowerCase();
      // An explicit role in the CSV wins; otherwise derive it from the route code.
      const role = given === "preseller" || given === "merchandiser" ? given : roleForRoute(routeCode);
      if (!routeCode || !fullName || phone.length < 6) {
        summary.skipped.push(`line ${i + 2}: route_code, full_name and phone are required`);
        continue;
      }
      if (seenPhones.includes(phone)) {
        summary.skipped.push(`line ${i + 2}: duplicate phone ${phone}`);
        continue;
      }
      seenPhones.push(phone);
      if (routes.size && !routes.has(routeCode) && !summary.unknownRoutes.includes(routeCode)) summary.unknownRoutes.push(routeCode);

      const values = { routeCode, fullName, phone, role: role as "merchandiser" | "preseller", supervisorName: cleanText(rec.supervisor_name), active: true };
      const [existing] = await tx.select({ id: schema.people.id }).from(schema.people).where(eq(schema.people.phone, phone));
      if (existing) {
        await tx.update(schema.people).set(values).where(eq(schema.people.id, existing.id));
        summary.updated++;
      } else {
        await tx.insert(schema.people).values(values);
        summary.created++;
      }
    }
    if (seenPhones.length) {
      const res = await tx.update(schema.people).set({ active: false }).where(sql`${schema.people.active} and ${notInArray(schema.people.phone, seenPhones)}`).returning({ id: schema.people.id });
      summary.deactivated = res.length;
    }
  });
  return summary;
}

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** One fake person per route code — placeholder until the client sends the real list. */
export function placeholderPeopleCsv(routeCodes: string[]): string {
  const lines = ["route_code,full_name,phone,role,supervisor_name"];
  routeCodes.forEach((code, i) => {
    const n = String(i + 1).padStart(2, "0");
    const role = roleForRoute(code);
    lines.push([code, `ტესტ ${role === "merchandiser" ? "მერჩანდაიზერი" : "პრესელერი"} ${n}`, `5550000${n}`, role, `ტესტ სუპერვაიზერი ${Math.floor(i / 10) + 1}`].map(csvCell).join(","));
  });
  return lines.join("\n") + "\n";
}

export function formatPeopleSummary(s: PeopleSummary): string {
  return [
    "── People import summary ────────────────────",
    `Rows read: ${s.read} · created: ${s.created} · updated: ${s.updated} · deactivated: ${s.deactivated}`,
    ...(s.skipped.length ? ["Skipped:", ...s.skipped.map((x) => "   · " + x)] : []),
    ...(s.unknownRoutes.length ? [`Route codes not found in routes: ${s.unknownRoutes.join("; ")}`] : []),
    "─────────────────────────────────────────────",
  ].join("\n");
}
