import { webhookCallback } from "grammy";
import crypto from "node:crypto";
import { aiEnabled } from "./ai/index.ts";
import { configureBot, createBot } from "./bot/bot.ts";
import { config } from "./config.ts";
import { pool, runMigrations } from "./db/index.ts";
import { setMessenger } from "./messaging/Messenger.ts";
import { TelegramMessenger } from "./messaging/TelegramMessenger.ts";
import { startScheduler } from "./scheduler.ts";
import { retryPendingAi } from "./services/visits.ts";
import { usingS3 } from "./storage/index.ts";
import { buildServer } from "./web/server.ts";

await runMigrations();
const app = await buildServer();

const bot = config.telegramToken ? createBot() : null;
// Webhook when we have a public HTTPS URL, long polling otherwise (local dev).
const useWebhook = Boolean(bot && config.publicBaseUrl.startsWith("https://"));
const webhookSecret = crypto.createHash("sha256").update(`wh|${config.telegramToken}`).digest("hex").slice(0, 40);

if (bot) {
  setMessenger(new TelegramMessenger(bot.api));
  if (useWebhook) app.post("/telegram/webhook", webhookCallback(bot, "fastify", { secretToken: webhookSecret }));
}

await app.listen({ port: config.port, host: "0.0.0.0" });
console.log(`[web] listening on :${config.port}  base=${config.publicBaseUrl || "(PUBLIC_BASE_URL not set)"}`);
console.log(`[cfg] bot=${bot ? (useWebhook ? "webhook" : "polling") : "DISABLED (no TELEGRAM_BOT_TOKEN)"} ai=${aiEnabled ? "on" : `OFF (${process.env.AI_ENABLED?.trim().toLowerCase() === "false" ? "AI_ENABLED=false" : "no ANTHROPIC_API_KEY"})`} storage=${usingS3 ? "s3" : "local disk"} multi_day=${config.multiDayMode}`);
if (!config.adminPassword) console.warn("[cfg] ADMIN_PASSWORD is empty — admin page and /admin are disabled.");

if (bot) {
  try {
    await configureBot(bot);
    if (useWebhook) {
      await bot.api.setWebhook(`${config.publicBaseUrl}/telegram/webhook`, { secret_token: webhookSecret, allowed_updates: ["message", "callback_query"] });
      const me = await bot.api.getMe();
      console.log(`[bot] webhook set for @${me.username} → https://t.me/${me.username}`);
    } else {
      await bot.api.deleteWebhook();
      void bot.start({ onStart: (me) => console.log(`[bot] polling as @${me.username}`) });
    }
  } catch (e) {
    console.error("[bot] startup failed (check TELEGRAM_BOT_TOKEN):", e instanceof Error ? e.message : e);
  }
}

startScheduler();
void retryPendingAi().then((n) => n && console.log(`[ai] re-queued ${n} pending visit(s)`));

const shutdown = async () => {
  await bot?.stop().catch(() => {});
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
