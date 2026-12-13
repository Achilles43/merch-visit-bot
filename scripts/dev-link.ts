/**
 * Local dev helper: link a Telegram id to a route's person and build today's plan, without
 * going through the bot. Usage: tsx scripts/dev-link.ts <telegram_id> "<route code>" [weekday 1-5]
 */
import { eq } from "drizzle-orm";
import { db, pool, schema } from "../src/db/index.ts";
import { ensurePlanForPerson, today } from "../src/services/plans.ts";

const [tgId, route, weekday] = process.argv.slice(2);
if (!tgId || !route) throw new Error('Usage: tsx scripts/dev-link.ts <telegram_id> "<route code>" [weekday 1-5]');
await db.update(schema.people).set({ telegramId: null }).where(eq(schema.people.telegramId, Number(tgId)));
const [p] = await db.update(schema.people).set({ telegramId: Number(tgId) }).where(eq(schema.people.routeCode, route)).returning();
if (!p) throw new Error(`No person on route "${route}"`);
await ensurePlanForPerson(p, today(), weekday ? Number(weekday) : undefined);
console.log(`Linked telegram ${tgId} → ${p.fullName} (${p.routeCode}), plan date ${today()}`);
await pool.end();
