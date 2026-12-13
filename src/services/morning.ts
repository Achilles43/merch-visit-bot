import { and, eq, isNotNull } from "drizzle-orm";
import { config } from "../config.ts";
import { db, schema } from "../db/index.ts";
import { esc, getMessenger, type Button } from "../messaging/Messenger.ts";
import { ensurePlanForPerson, getPlan } from "./plans.ts";

type Person = typeof schema.people.$inferSelect;

export const miniAppUrl = () => `${config.publicBaseUrl}/app/`;

export function startButton(): Button[][] {
  return config.publicBaseUrl ? [[{ text: "ვიზიტის დაწყება", webApp: miniAppUrl() }]] : [];
}

/** Morning preview for one person: today's numbered shop list + the "start visit" button. */
export async function sendMorningTo(person: Person, date: string, weekdayOverride?: number): Promise<number> {
  if (!person.telegramId) return 0;
  if (weekdayOverride) await ensurePlanForPerson(person, date, weekdayOverride);
  const plan = (await getPlan(person, date)).filter((p) => p.planned);
  const first = esc(person.fullName.split(" ")[0] ?? person.fullName);
  let html: string;
  if (plan.length === 0) {
    html = `დილა მშვიდობისა, ${first}! დღეს გეგმაში ობიექტები არ არის.`;
  } else {
    const list = plan
      .sort((a, b) => a.name.localeCompare(b.name, "ka"))
      .map((p, i) => `${i + 1}. ${esc([p.chain, p.name, p.address].filter(Boolean).join(" · "))}${p.optional ? " <i>(სურვილისამებრ)</i>" : ""}`);
    html = `დილა მშვიდობისა, ${first}! დღეს გაქვს ${plan.length} ობიექტი:\n\n${list.join("\n")}`;
  }
  await getMessenger().send(String(person.telegramId), { html, buttons: startButton() });
  return plan.length;
}

export async function sendMorningPreviews(date: string): Promise<number> {
  const people = await db.select().from(schema.people).where(and(eq(schema.people.active, true), isNotNull(schema.people.telegramId)));
  let sent = 0;
  for (const p of people) {
    try {
      await sendMorningTo(p, date);
      sent++;
    } catch (e) {
      console.error(`[morning] ${p.fullName}:`, e instanceof Error ? e.message : e);
    }
  }
  return sent;
}
