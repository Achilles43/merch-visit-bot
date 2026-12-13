import { parseDays } from "./days.ts";
import { cleanText, detectFormat, shopKey } from "./shopKey.ts";
import type { StoreFormat } from "../config.ts";

/** Raw cells of one data row, already mapped by header name. `amount` (თანხა) is never stored. */
export interface RawRouteRow {
  routeCode: unknown;
  chain: unknown;
  shopName: unknown;
  address: unknown;
  amount: unknown;
  day: unknown;
}

export interface ValidRouteRow {
  routeCode: string;
  chain: string;
  shopName: string;
  address: string;
  days: number[];
  key: string;
  format: StoreFormat;
}

export type SkipReason =
  | "blank_row"
  | "total_row" // route code is a totals label: "ჯამი" or "სულ"
  | "amount_only" // only a number in თანხა and nothing else
  | "empty_route_code"
  | "no_shop_name"
  | "invalid_day";

export type RowResult = { ok: true; row: ValidRouteRow } | { ok: false; reason: SkipReason };

/** Labels the client's export uses for totals rows (both mean "total"). */
const TOTAL_MARKERS = new Set(["ჯამი", "სულ"]);

export function classifyRow(raw: RawRouteRow): RowResult {
  const routeCode = cleanText(raw.routeCode);
  const chain = cleanText(raw.chain);
  const shopName = cleanText(raw.shopName);
  const address = cleanText(raw.address);
  const amount = cleanText(raw.amount);
  const day = cleanText(raw.day);

  if (!routeCode && !chain && !shopName && !address && !amount && !day) return { ok: false, reason: "blank_row" };
  if (TOTAL_MARKERS.has(routeCode.toLowerCase()) || TOTAL_MARKERS.has(chain.toLowerCase())) return { ok: false, reason: "total_row" };
  if (!routeCode) {
    if (!chain && !shopName && !address && !day) return { ok: false, reason: "amount_only" };
    return { ok: false, reason: "empty_route_code" };
  }
  if (!shopName) return { ok: false, reason: "no_shop_name" };
  const days = parseDays(raw.day);
  if (days.length === 0) return { ok: false, reason: "invalid_day" };

  return {
    ok: true,
    row: { routeCode, chain, shopName, address, days, key: shopKey(chain, shopName, address), format: detectFormat(chain, shopName) },
  };
}
