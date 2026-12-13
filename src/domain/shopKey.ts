import type { StoreFormat } from "../config.ts";

/** Trim, strip non-breaking spaces, collapse whitespace. Keeps original case. */
export function cleanText(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v).replace(/[   ]/g, " ").replace(/\s+/g, " ").trim();
}

/** Normalised form used for keys: cleaned + lowercased. */
export function normalise(v: unknown): string {
  return cleanText(v).toLowerCase();
}

/** Stable shop key = normalised chain + shop name + address. */
export function shopKey(chain: unknown, name: unknown, address: unknown): string {
  return [normalise(chain), normalise(name), normalise(address)].join("|");
}

const LARGE_CHAINS = ["მაგნიტი", "ფუდმარტი", "ნიკორა", "კარფური", "სპარი", "გუდვილი", "ორი ნაბიჯი"];
const LARGE_NAME_MARKERS = ["ჰიპერ", "სუპერმარკეტ"];

/** Heuristic store format (editable later in the admin page). */
export function detectFormat(chain: unknown, name: unknown): StoreFormat {
  const c = normalise(chain);
  const n = normalise(name);
  if (LARGE_CHAINS.some((x) => c.includes(x))) return "large";
  if (LARGE_NAME_MARKERS.some((x) => n.includes(x) || c.includes(x))) return "large";
  return "small";
}

/** Phone -> digits only, Georgian numbers reduced to the 9-digit national form. */
export function normalisePhone(v: unknown): string {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("995") && d.length === 12) d = d.slice(3);
  if (d.length === 10 && d.startsWith("0")) d = d.slice(1);
  return d;
}
