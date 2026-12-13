import { Bot, InlineKeyboard, Keyboard, type Context } from "grammy";
import { and, eq, sql } from "drizzle-orm";
import crypto from "node:crypto";
import { config, PRODUCT_NAME } from "../config.ts";
import { db, schema } from "../db/index.ts";
import { normalisePhone } from "../domain/shopKey.ts";
import { isoWeekday } from "../domain/time.ts";
import { esc } from "../messaging/Messenger.ts";
import { miniAppUrl, sendMorningTo } from "../services/morning.ts";
import { getPlan, today } from "../services/plans.ts";
import { previousMonth, sendDailyReport, sendMonthlyReport } from "../services/reports.ts";

type Person = typeof schema.people.$inferSelect;

const findPerson = async (telegramId: number): Promise<Person | undefined> =>
  (await db.select().from(schema.people).where(and(eq(schema.people.telegramId, telegramId), eq(schema.people.active, true))))[0];

const isAdmin = async (telegramId: number) =>
  (await db.select().from(schema.admins).where(eq(schema.admins.telegramId, telegramId))).length > 0;

const startKeyboard = () => (config.publicBaseUrl ? new InlineKeyboard().webApp("ვიზიტის დაწყება", miniAppUrl()) : undefined);

/** Text after the command, with optional surrounding quotes removed: /demo "121 ვარკეთილი 1". */
const arg = (ctx: Context) => String(ctx.match ?? "").trim().replace(/^["'“”„«]+|["'“”„»]+$/g, "").trim();

export function createBot(): Bot {
  const bot = new Bot(config.telegramToken);

  const adminOnly = async (ctx: Context): Promise<boolean> => {
    if (ctx.from && (await isAdmin(ctx.from.id))) return true;
    await ctx.reply("ეს ბრძანება მხოლოდ ადმინისტრატორისთვისაა. გაგზავნეთ: /admin <პაროლი>");
    return false;
  };

  // ---------------------------------------------------------------- onboarding
  bot.command("start", async (ctx) => {
    if (ctx.chat.type !== "private") return ctx.reply("გამარჯობა! რეპორტების მისაღებად ამ ჩატის ID: " + ctx.chat.id);
    const person = await findPerson(ctx.from!.id);
    if (person) {
      return ctx.reply(`გამარჯობა, ${person.fullName}! თქვენი მარშრუტი: ${person.routeCode}.\n\n/today — დღევანდელი ობიექტები`, { reply_markup: startKeyboard() });
    }
    return ctx.reply(`გამარჯობა! ეს არის ${PRODUCT_NAME} — ვიზიტების აღრიცხვა. სისტემაში შესასვლელად გააზიარეთ თქვენი ტელეფონის ნომერი ქვემოთ მოცემული ღილაკით.`, {
      reply_markup: new Keyboard().requestContact("📱 ნომრის გაზიარება").resized().oneTime(),
    });
  });

  bot.on("message:contact", async (ctx) => {
    const c = ctx.message.contact;
    // Only accept the sender's own contact card (not a forwarded one).
    if (c.user_id !== ctx.from.id) return ctx.reply("გთხოვთ, გააზიაროთ საკუთარი ნომერი ღილაკით „ნომრის გაზიარება“.");
    const phone = normalisePhone(c.phone_number);
    const [person] = await db.select().from(schema.people).where(and(eq(schema.people.phone, phone), eq(schema.people.active, true)));
    if (!person) return ctx.reply("თქვენი ნომერი სისტემაში ვერ მოიძებნა, მიმართეთ სუპერვაიზერს", { reply_markup: { remove_keyboard: true } });
    if (person.telegramId && person.telegramId !== ctx.from.id) {
      return ctx.reply("ეს ნომერი უკვე დაკავშირებულია სხვა Telegram ანგარიშთან. მიმართეთ სუპერვაიზერს.", { reply_markup: { remove_keyboard: true } });
    }
    await db.update(schema.people).set({ telegramId: null }).where(eq(schema.people.telegramId, ctx.from.id));
    await db.update(schema.people).set({ telegramId: ctx.from.id }).where(eq(schema.people.id, person.id));
    await ctx.reply(`✅ გამარჯობა, ${person.fullName}! თქვენი მარშრუტი: ${person.routeCode}.`, { reply_markup: { remove_keyboard: true } });
    await ctx.reply("ყოველ დილით მიიღებთ დღის ობიექტების სიას. ვიზიტის დასაწყებად დააჭირეთ ღილაკს:", { reply_markup: startKeyboard() });
  });

  bot.command("today", async (ctx) => {
    const person = await findPerson(ctx.from!.id);
    if (!person) return ctx.reply("ჯერ გაიარეთ რეგისტრაცია: /start");
    const plan = (await getPlan(person, today())).filter((p) => p.planned);
    if (!plan.length) return ctx.reply("დღეს გეგმაში ობიექტები არ არის.", { reply_markup: startKeyboard() });
    const icon = { todo: "▫️", open: "🕒", verified: "✅", flagged: "⚠️", missed: "❌" } as const;
    const lines = plan.map((p, i) => `${icon[p.status]} ${i + 1}. ${esc([p.chain, p.name, p.address].filter(Boolean).join(" · "))}`);
    return ctx.reply(`<b>დღევანდელი ობიექტები (${plan.length})</b>\n\n${lines.join("\n")}`.slice(0, 4000), { parse_mode: "HTML", reply_markup: startKeyboard() });
  });

  bot.command("chatid", (ctx) => ctx.reply(`Chat ID: ${ctx.chat.id}`));

  // ---------------------------------------------------------------- admin / demo tools
  bot.command("admin", async (ctx) => {
    if (ctx.chat.type !== "private") return;
    const given = crypto.createHash("sha256").update(arg(ctx)).digest();
    const want = crypto.createHash("sha256").update(config.adminPassword).digest();
    // Remove the message that contains the password from the chat history.
    await ctx.deleteMessage().catch(() => {});
    if (!config.adminPassword || !crypto.timingSafeEqual(given, want)) return ctx.reply("პაროლი არასწორია.");
    await db.insert(schema.admins).values({ telegramId: ctx.from!.id, name: [ctx.from!.first_name, ctx.from!.last_name].filter(Boolean).join(" ") }).onConflictDoNothing();
    return ctx.reply(
      "✅ ადმინისტრატორის რეჟიმი ჩართულია.\n\n" +
        "/demo <მარშრუტის კოდი> — ტესტირება ამ მარშრუტის მერჩანდაიზერად\n" +
        "/test_morning [1-5] — დილის სია ახლავე (ციფრი = კვირის დღე)\n" +
        "/test_report — საღამოს რეპორტი ახლავე\n" +
        "/test_monthly — თვის რეიტინგი ახლავე\n" +
        "/supervisor <სახელი> — ეს ჩატი მიიღებს ამ სუპერვაიზერის რეპორტს\n" +
        "/chatid — ჩატის ID (REPORT_CHAT_IDS-ისთვის)",
    );
  });

  bot.command("demo", async (ctx) => {
    if (!(await adminOnly(ctx))) return;
    // Accept the code with or without quotes, and with any spacing.
    const code = arg(ctx).replace(/^["'„“«]+|["'”»]+$/g, "").replace(/\s+/g, " ").trim();
    const routes = (await db.selectDistinct({ c: schema.routeStops.routeCode }).from(schema.routeStops).where(eq(schema.routeStops.active, true))).map((r) => r.c).sort((a, b) => a.localeCompare(b, "ka"));
    const loose = (r: string) => r.replace(/\s+/g, " ").trim().toLowerCase();
    const match = routes.find((r) => r === code) ?? routes.find((r) => loose(r) === loose(code));
    if (!code || !match) {
      const list = routes.slice(0, 60).map((r) => `• <code>${esc(r)}</code>`).join("\n");
      return ctx.reply(`${code ? "მარშრუტი ვერ მოიძებნა.\n\n" : ""}გამოყენება: <code>/demo 121 ვარკეთილი 1</code>\n\nმარშრუტები:\n${list || "— (ჯერ იმპორტი არ გაკეთებულა)"}`, { parse_mode: "HTML" });
    }
    let [person] = await db.select().from(schema.people).where(and(eq(schema.people.routeCode, match), eq(schema.people.active, true))).orderBy(schema.people.id).limit(1);
    if (!person) {
      [person] = await db.insert(schema.people).values({ routeCode: match, fullName: `დემო მერჩანდაიზერი (${match})`, phone: `demo${Date.now()}`, role: "merchandiser" }).returning();
    }
    await db.update(schema.people).set({ telegramId: null }).where(eq(schema.people.telegramId, ctx.from!.id));
    await db.update(schema.people).set({ telegramId: ctx.from!.id }).where(eq(schema.people.id, person!.id));
    const [{ n } = { n: 0 }] = (await db.execute<{ n: number }>(sql`select count(distinct shop_id)::int as n from route_stops where route_code = ${match} and active`)).rows;
    return ctx.reply(`✅ დემო რეჟიმი: თქვენ ხართ <b>${esc(person!.fullName)}</b>\nმარშრუტი: <b>${esc(match)}</b> (${n} ობიექტი)\n\nშემდეგი ნაბიჯი: /test_morning`, { parse_mode: "HTML" });
  });

  bot.command("test_morning", async (ctx) => {
    if (!(await adminOnly(ctx))) return;
    const person = await findPerson(ctx.from!.id);
    if (!person) return ctx.reply("ჯერ აირჩიეთ მარშრუტი: /demo <მარშრუტის კოდი>");
    const date = today();
    const asked = Number(arg(ctx));
    // On weekends (or when a weekday is given) build today's plan from that weekday's stops.
    const override = asked >= 1 && asked <= 5 ? asked : isoWeekday(date) > 5 ? 1 : undefined;
    if (override && !(asked >= 1 && asked <= 5)) await ctx.reply("ℹ️ დღეს არასამუშაო დღეა — დემოსთვის გამოყენებულია ორშაბათის მარშრუტი.");
    await sendMorningTo(person, date, override);
  });

  bot.command("test_report", async (ctx) => {
    if (!(await adminOnly(ctx))) return;
    await ctx.reply("⏳ რეპორტი მზადდება…");
    await sendDailyReport(today(), [String(ctx.chat.id)]);
  });

  bot.command("test_monthly", async (ctx) => {
    if (!(await adminOnly(ctx))) return;
    // Current month so far — the scheduled job (1st, 10:00) sends the previous month.
    const d = today();
    const which = arg(ctx) === "prev" ? previousMonth(d) : { year: Number(d.slice(0, 4)), month: Number(d.slice(5, 7)) };
    await sendMonthlyReport(which.year, which.month, [String(ctx.chat.id)]);
  });

  bot.command("supervisor", async (ctx) => {
    if (!(await adminOnly(ctx))) return;
    const name = arg(ctx);
    const names = (await db.selectDistinct({ n: schema.people.supervisorName }).from(schema.people)).map((r) => r.n).filter(Boolean);
    if (!name || !names.includes(name)) {
      return ctx.reply(`გამოყენება: /supervisor <სახელი>\n\nსუპერვაიზერები:\n${names.map((n) => "• " + n).join("\n") || "—"}`);
    }
    await db.insert(schema.supervisors).values({ name, chatId: String(ctx.chat.id) }).onConflictDoUpdate({ target: schema.supervisors.name, set: { chatId: String(ctx.chat.id) } });
    return ctx.reply(`✅ ეს ჩატი მიიღებს რეპორტს სუპერვაიზერისთვის: ${name}`);
  });

  bot.catch((err) => console.error("[bot]", err.error));
  return bot;
}

/** One-time bot profile setup (commands list + menu button that opens the Mini App). */
export async function configureBot(bot: Bot): Promise<void> {
  // Display name + description (the @username itself is chosen in @BotFather).
  // Telegram rate-limits these hard (setMyName: a few per day), so only write when changed.
  const shortDesc = `${PRODUCT_NAME} — მერჩანდაიზერების ვიზიტების აღრიცხვა`;
  const desc = `${PRODUCT_NAME}: დღის მარშრუტი, ვიზიტის დაფიქსირება ფოტოთი და მდებარეობით, საღამოს რეპორტი.\n\nდასაწყებად დააჭირეთ „Start“-ს.`;
  const ifChanged = async (label: string, current: () => Promise<string>, wanted: string, set: () => Promise<unknown>) => {
    try {
      if ((await current()) !== wanted) await set();
    } catch (e) {
      console.warn(`[bot] ${label}:`, e instanceof Error ? e.message : e);
    }
  };
  await ifChanged("setMyName", async () => (await bot.api.getMyName()).name, PRODUCT_NAME, () => bot.api.setMyName(PRODUCT_NAME));
  await ifChanged("setMyShortDescription", async () => (await bot.api.getMyShortDescription()).short_description, shortDesc, () => bot.api.setMyShortDescription(shortDesc));
  await ifChanged("setMyDescription", async () => (await bot.api.getMyDescription()).description, desc, () => bot.api.setMyDescription(desc));
  await bot.api.setMyCommands([
    { command: "start", description: "დაწყება / რეგისტრაცია" },
    { command: "today", description: "დღევანდელი ობიექტები" },
  ]);
  if (config.publicBaseUrl) {
    await bot.api.setChatMenuButton({ menu_button: { type: "web_app", text: PRODUCT_NAME, web_app: { url: miniAppUrl() } } });
  }
}
