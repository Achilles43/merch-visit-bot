import { haversineM, type LatLng } from "./geo.ts";
import type { StoreFormat } from "../config.ts";

/** Time on site: check-out − check-in below the minimum for the store format → too short. */
export function isTooShort(checkIn: Date, checkOut: Date, format: StoreFormat, minMinutes: Record<StoreFormat, number>): boolean {
  const minutes = (checkOut.getTime() - checkIn.getTime()) / 60000;
  return minutes < minMinutes[format];
}

export interface TimedPoint extends LatLng { at: Date }

/** Average speed (km/h) needed to get from `prev` to `next`. Infinity when no time passed. */
export function travelSpeedKmh(prev: TimedPoint, next: TimedPoint): number {
  const km = haversineM(prev, next) / 1000;
  const hours = (next.at.getTime() - prev.at.getTime()) / 3600000;
  if (hours <= 0) return km > 0.05 ? Infinity : 0;
  return km / hours;
}

/**
 * Impossible travel between two consecutive check-ins of the same person.
 * `slackM` absorbs GPS noise so two shops next door never trip the rule.
 */
export function isImpossibleTravel(prev: TimedPoint, next: TimedPoint, maxKmh: number, slackM = 300): boolean {
  if (haversineM(prev, next) <= slackM) return false;
  return travelSpeedKmh(prev, next) > maxKmh;
}

/** Georgian labels for flags (bot messages, reports, admin). */
export const FLAG_LABELS: Record<string, string> = {
  far_from_shop: "მდებარეობა შორსაა ობიექტიდან",
  location_outlier: "მდებარეობა არ ემთხვევა წინა ვიზიტებს",
  low_gps_accuracy: "GPS სიზუსტე დაბალია",
  too_short: "ობიექტზე გატარებული დრო ძალიან მცირეა",
  impossible_travel: "გადაადგილების სიჩქარე არარეალურია",
  duplicate_photo: "ფოტო ემთხვევა ადრე ატვირთულს",
  not_retail_shelf: "ფოტოზე არ ჩანს სავაჭრო თარო",
  our_products_not_visible: "ფოტოზე არ ჩანს ჩვენი პროდუქცია",
  screen_or_printout: "ფოტო ჰგავს ეკრანის/ამონაბეჭდის გადაღებას",
  off_route: "ობიექტი არ არის დღევანდელ მარშრუტში",
  stale_photo: "ფოტო არ არის ახლად გადაღებული",
  no_checkout: "ვიზიტი არ დასრულებულა (check-out არ არის)",
};

export const flagLabel = (f: string) => FLAG_LABELS[f] ?? f;
