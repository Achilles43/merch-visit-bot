/**
 * Parse the `დღე` column: `1`=Mon … `5`=Fri, multiple days comma-separated ("5,1", "3,4").
 * The cell may arrive as a number (5), a string ("5,1"), or a float that Excel made out of
 * "5,1" in a comma-decimal locale (5.1) — all are normalised to a sorted unique list.
 */
export function parseDays(raw: unknown): number[] {
  if (raw === null || raw === undefined) return [];
  let s: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return [];
    s = String(raw);
  } else {
    s = String(raw);
  }
  s = s.replace(/ /g, " ").trim();
  if (!s) return [];
  const parts = s.split(/[\s,.;/]+/).filter(Boolean);
  const days = new Set<number>();
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return [];
    // "51" style (no separator) is treated digit by digit.
    for (const ch of p) {
      const d = Number(ch);
      if (d < 1 || d > 5) return [];
      days.add(d);
    }
  }
  return [...days].sort((a, b) => a - b);
}

/** Canonical text form of a day group, e.g. [5,1] -> "1,5". */
export function dayGroup(days: number[]): string {
  return [...new Set(days)].sort((a, b) => a - b).join(",");
}
