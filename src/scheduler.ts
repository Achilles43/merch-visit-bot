import cron from "node-cron";
import { config } from "./config.ts";
import { db, schema } from "./db/index.ts";
import { ensurePlans, today } from "./services/plans.ts";
import { sendMorningPreviews } from "./services/morning.ts";
import { previousMonth, sendDailyReport, sendMonthlyReport } from "./services/reports.ts";
import { retryPendingAi } from "./services/visits.ts";

/** Run a job at most once per key (survives restarts / multiple instances). */
async function once(job: string, runKey: string, fn: () => Promise<unknown>) {
  const inserted = await db.insert(schema.jobRuns).values({ job, runKey }).onConflictDoNothing().returning();
  if (!inserted.length) return;
  try {
    await fn();
    console.log(`[cron] ${job} ${runKey} done`);
  } catch (e) {
    console.error(`[cron] ${job} ${runKey} failed:`, e);
  }
}

export function startScheduler(): void {
  const opts = { timezone: config.tz };
  // 08:30 Mon–Fri — morning preview
  cron.schedule("30 8 * * 1-5", () => void once("morning", today(), async () => {
    await ensurePlans(today());
    await sendMorningPreviews(today());
  }), opts);
  // 20:00 Mon–Fri — evening report
  cron.schedule("0 20 * * 1-5", () => void once("evening", today(), () => sendDailyReport(today())), opts);
  // 1st of month 10:00 — ranking for the previous month
  cron.schedule("0 10 1 * *", () => {
    const { year, month } = previousMonth(today());
    void once("monthly", `${year}-${month}`, () => sendMonthlyReport(year, month));
  }, opts);
  // AI retry sweep
  cron.schedule("*/10 * * * *", () => void retryPendingAi().catch((e) => console.error("[cron] ai retry", e)), opts);
  console.log(`[cron] scheduler started (${config.tz}): morning 08:30, report 20:00 Mon–Fri, monthly on the 1st 10:00`);
}
