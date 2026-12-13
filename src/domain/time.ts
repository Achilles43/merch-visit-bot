/** Date helpers pinned to the business timezone (Asia/Tbilisi) regardless of server TZ. */

export function localDate(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function localTime(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
}

/** ISO weekday of a YYYY-MM-DD date: 1=Mon … 7=Sun. */
export function isoWeekday(date: string): number {
  const d = new Date(date + "T00:00:00Z").getUTCDay();
  return d === 0 ? 7 : d;
}

export function addDays(date: string, n: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Monday of the week containing `date`. */
export function weekStart(date: string): string {
  return addDays(date, 1 - isoWeekday(date));
}

const KA_WEEKDAYS = ["", "ორშაბათი", "სამშაბათი", "ოთხშაბათი", "ხუთშაბათი", "პარასკევი", "შაბათი", "კვირა"];
const KA_MONTHS = ["იანვარი", "თებერვალი", "მარტი", "აპრილი", "მაისი", "ივნისი", "ივლისი", "აგვისტო", "სექტემბერი", "ოქტომბერი", "ნოემბერი", "დეკემბერი"];

export const kaWeekday = (date: string) => KA_WEEKDAYS[isoWeekday(date)]!;
export const kaMonth = (month: number) => KA_MONTHS[month - 1]!;
export function kaDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${d} ${kaMonth(m!)} ${y}, ${kaWeekday(date)}`;
}
