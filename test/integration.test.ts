/**
 * End-to-end test of the visit loop against a real Postgres.
 * Runs only when TEST_DATABASE_URL is set (the schema in that database is wiped!):
 *   TEST_DATABASE_URL=postgres://merch:merch@localhost:5432/merch_test npm test
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

/** Synthetic "photo": a seeded 12x9 grid of random grey blocks, so different seeds look different. */
/** Photo meta for a fresh camera shot: written 3 s before the app received it. */
const fresh = () => ({ exif: Date.now() - 3000, file: Date.now() - 3000, attached: Date.now() });

async function photo(seed: number): Promise<Buffer> {
  let x = (seed * 2654435761) >>> 0;
  const rnd = () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const gw = 12, gh = 9, grid = Buffer.alloc(gw * gh * 3);
  for (let i = 0; i < gw * gh; i++) { const v = Math.floor(rnd() * 256); grid[i * 3] = v; grid[i * 3 + 1] = v; grid[i * 3 + 2] = 255 - v; }
  return sharp(grid, { raw: { width: gw, height: gh, channels: 3 } }).resize(800, 600, { kernel: "nearest" }).jpeg().toBuffer();
}

d("visit loop (integration)", () => {
  // Loaded dynamically so DATABASE_URL can be pointed at the test database first.
  let m: Awaited<ReturnType<typeof load>>;
  const cwd = process.cwd();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "merch-test-"));
  const ROUTE = "121 ვარკეთილი 1";
  const fix = { lat: 41.7, lng: 44.8, accuracy: 12 };
  const at = (iso: string) => vi.setSystemTime(new Date(iso));

  async function load() {
    const dbm = await import("../src/db/index.ts");
    return {
      ...dbm,
      routes: await import("../src/importer/routes.ts"),
      people: await import("../src/importer/people.ts"),
      plans: await import("../src/services/plans.ts"),
      visits: await import("../src/services/visits.ts"),
      reports: await import("../src/services/reports.ts"),
      morning: await import("../src/services/morning.ts"),
      messenger: await import("../src/messaging/Messenger.ts"),
      fixture: await import("../scripts/make-fixture.ts"),
      drizzle: await import("drizzle-orm"),
      bot: await import("../src/bot/bot.ts"),
    };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.MULTI_DAY_MODE = "both";
    process.env.ANTHROPIC_API_KEY = "";
    process.env.TELEGRAM_BOT_TOKEN = "123456:TEST";
    process.env.ADMIN_PASSWORD = "pw";
    process.env.PUBLIC_BASE_URL = "";
    process.chdir(tmp); // local photo storage goes to a temp dir
    vi.useFakeTimers({ toFake: ["Date"] });
    m = await load();
    await m.pool.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
    process.chdir(cwd);
    await m.runMigrations();
    process.chdir(tmp);
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    process.chdir(cwd);
    await m?.pool.end();
  });

  it("imports the route file idempotently and never stores თანხა", async () => {
    const file = path.join(tmp, "routes.xlsx");
    await m.fixture.buildFixture(file);
    const first = await m.routes.importRoutes(file);
    expect(first.parse.skipped.total_row).toBe(4);
    expect(first.parse.skipped.amount_only).toBeGreaterThan(0);
    expect(first.shopsCreated).toBe(first.uniqueShops);
    expect(first.routeCodes).toContain(ROUTE);
    expect(first.routeCodes).toContain("005-MARLIN-დუშეთი");
    // the same shop on two routes → one shop row
    expect(first.uniqueShops).toBeLessThan(first.parse.rowsValid);
    expect(first.overloaded).toEqual([]);

    const second = await m.routes.importRoutes(file);
    expect(second.shopsCreated).toBe(0);
    expect(second.shopsDeactivated).toBe(0);
    expect(second.stopsActive).toBe(first.stopsActive);

    const cols = await m.pool.query("select column_name from information_schema.columns where table_schema = 'public'");
    expect(cols.rows.map((r) => r.column_name).join(",")).not.toMatch(/amount|tanxa|თანხა/);

    const ppl = await m.people.importPeople(m.people.placeholderPeopleCsv(first.routeCodes));
    expect(ppl.created).toBe(first.routeCodes.length);
    const roles = await m.pool.query("select route_code, role from people order by route_code");
    expect(roles.rows.find((r) => r.route_code.includes("MARLIN")).role).toBe("merchandiser");
    expect(roles.rows.find((r) => r.route_code === ROUTE).role).toBe("preseller");
  });

  it("runs check-in → check-out → verdict → report with all rules", async () => {
    const { db, schema, drizzle: { eq } } = m;
    const [person] = await db.update(schema.people).set({ telegramId: 111 }).where(eq(schema.people.routeCode, ROUTE)).returning();
    const console_ = m.messenger.getMessenger() as InstanceType<typeof m.messenger.ConsoleMessenger>;
    vi.spyOn(console, "log").mockImplementation(() => {});

    // Monday 14 Dec 2026, 09:00 Tbilisi
    at("2026-12-14T05:00:00Z");
    const n = await m.morning.sendMorningTo(person!, "2026-12-14");
    expect(n).toBeGreaterThan(3);
    expect(console_.sent.at(-1)!.message.html).toContain(`დღეს გაქვს ${n} ობიექტი`);
    const plan = await m.plans.getPlan(person!, "2026-12-14");
    const [a, b, c] = plan;

    // shop outside the plan is refused
    const [foreign] = await db.select().from(schema.shops).where(eq(schema.shops.cityOrRegion, "თელავი")).limit(1);
    await expect(m.visits.checkIn(person!, { shopId: foreign!.id, fix, photo: { data: await photo(1), kind: "before", meta: fresh() } }))
      .rejects.toMatchObject({ code: "not_in_plan" });

    // Visit A: 25 minutes, clean → verified; pin starts learning
    let v = await m.visits.checkIn(person!, { shopId: a!.shopId, fix, photo: { data: await photo(1), kind: "before", meta: fresh() } });
    expect(v.status).toBe("open");
    expect(v.flags).toEqual([]);
    await expect(m.visits.checkIn(person!, { shopId: b!.shopId, fix, photo: { data: await photo(9), kind: "before", meta: fresh() } }))
      .rejects.toMatchObject({ code: "open_visit" });
    at("2026-12-14T05:25:00Z");
    v = await m.visits.checkOut(person!, v.id, { fix, photos: [{ data: await photo(2), kind: "after", meta: fresh() }] });
    expect(v.status).toBe("verified");
    expect((await db.select().from(schema.shops).where(eq(schema.shops.id, a!.shopId)))[0]!.locationStatus).toBe("learning");

    // Visit B: 3 minutes + reused photo + 250 km away 5 min later → three flags
    at("2026-12-14T05:30:00Z");
    v = await m.visits.checkIn(person!, { shopId: b!.shopId, fix: { lat: 41.6168, lng: 41.6367, accuracy: 10 }, photo: { data: await photo(3), kind: "before", meta: fresh() } });
    expect(v.flags).toContain("impossible_travel");
    at("2026-12-14T05:33:00Z");
    const reused = await sharp(await photo(2)).resize(500).jpeg({ quality: 50 }).toBuffer();
    v = await m.visits.checkOut(person!, v.id, { fix, photos: [{ data: reused, kind: "after", meta: fresh() }] });
    expect(v.status).toBe("flagged");
    expect(v.flags).toEqual(expect.arrayContaining(["impossible_travel", "too_short", "duplicate_photo"]));
    expect(v.flagDetails.duplicate_photo).toMatchObject({ matchedVisitId: expect.any(Number) });

    // Off-route fallback → flagged
    at("2026-12-14T09:00:00Z");
    v = await m.visits.checkIn(person!, { other: { name: "ახალი მაღაზია", address: "უცნობი ქ. 1" }, fix, photo: { data: await photo(4), kind: "before", meta: fresh() } });
    expect(v.flags).toContain("off_route");
    at("2026-12-14T09:30:00Z");
    // The extra photo is a gallery copy: fresh file time, but EXIF says it was shot a day ago.
    const old = { exif: Date.now() - 86_400_000, file: Date.now() - 2000, attached: Date.now() };
    v = await m.visits.checkOut(person!, v.id, { fix, photos: [{ data: await photo(5), kind: "after", meta: fresh() }, { data: await photo(6), kind: "extra", meta: old }] });
    expect(v.flags).toContain("stale_photo");
    expect(v.flagDetails.stale_photo).toMatchObject({ kind: "extra", source: "exif", ageSec: 86_400 });
    const stored = await m.db.select().from(m.schema.photos).where(m.drizzle.eq(m.schema.photos.visitId, v.id));
    const extra = stored.find((p) => p.kind === "extra")!;
    expect(extra.exifTakenAt!.getTime()).toBe(old.exif);
    expect(extra.fileModifiedAt!.getTime()).toBe(old.file);
    expect(extra.attachedAt!.getTime()).toBe(old.attached);
    expect(extra.receivedAt).toBeInstanceOf(Date);
    expect(extra.takenAt.getTime()).toBe(old.exif);

    // Visit C left open → closed as no_checkout by the evening job
    at("2026-12-14T10:00:00Z");
    await m.visits.checkIn(person!, { shopId: c!.shopId, fix, photo: { data: await photo(7), kind: "before", meta: fresh() } });

    at("2026-12-14T16:00:00Z"); // 20:00 Tbilisi
    const report = await m.reports.sendDailyReport("2026-12-14", ["999"]);
    expect(report.totals.planned).toBe(n);
    expect(report.totals.verified).toBe(1);
    expect(report.totals.flagged).toBe(3);
    expect(report.totals.missed).toBe(n - 3);
    expect(report.totals.completionPct).toBe(Math.round((3 / n) * 100));
    expect(report.people[0]).toMatchObject({ planned: n, done: 3, missed: n - 3, flagged: 3 });
    const msg = console_.sent.at(-1)!;
    expect(msg.chatId).toBe("999");
    expect(msg.message.html).toContain("დღის რეპორტი");
    expect(m.reports.renderDailyHtml(report)).toContain("გაცდენილი ობიექტები");
    // re-running is idempotent
    expect((await m.reports.sendDailyReport("2026-12-14")).totals).toEqual(report.totals);

    const monthly = await m.reports.buildMonthlyReport(2026, 12);
    expect(monthly.rows[0]).toMatchObject({ planned: n, done: 3 });
  }, 60_000);

  it("locks the pin after 3 visits on different days, then flags a far check-in", async () => {
    const { db, schema, drizzle: { eq } } = m;
    const [person] = await db.select().from(schema.people).where(eq(schema.people.telegramId, 111));
    // A shop planned on Tue, Wed, Thu does not exist in the fixture, so plan it by hand.
    const [shop] = await db.select().from(schema.shops).where(eq(schema.shops.locationStatus, "unknown")).limit(1);
    let seed = 20;
    const visit = async (date: string, f: typeof fix) => {
      await db.insert(schema.dailyPlans).values({ date, personId: person!.id, shopId: shop!.id }).onConflictDoNothing();
      at(`${date}T06:00:00Z`);
      const v = await m.visits.checkIn(person!, { shopId: shop!.id, fix: f, photo: { data: await photo(seed++), kind: "before", meta: fresh() } });
      at(`${date}T06:30:00Z`);
      return m.visits.checkOut(person!, v.id, { fix: f, photos: [{ data: await photo(seed++), kind: "after", meta: fresh() }] });
    };
    const near = (dm: number) => ({ lat: 41.75 + dm / 111195, lng: 44.75, accuracy: 10 });
    expect((await visit("2026-12-15", near(0))).status).toBe("verified");
    expect((await visit("2026-12-16", near(30))).status).toBe("verified");
    expect((await visit("2026-12-17", near(15))).status).toBe("verified");
    const [locked] = await db.select().from(schema.shops).where(eq(schema.shops.id, shop!.id));
    expect(locked!.locationStatus).toBe("locked");
    const far = await visit("2026-12-18", near(400));
    expect(far.flags).toContain("far_from_shop");
    expect(Math.round(far.distanceM!)).toBeGreaterThan(350);
  }, 60_000);

  it("bot: onboarding by phone, admin gate, /demo, /test_morning, /test_report", async () => {
    const { db, schema, drizzle: { eq } } = m;
    const sink = m.messenger.getMessenger() as InstanceType<typeof m.messenger.ConsoleMessenger>;
    const bot = m.bot.createBot();
    bot.botInfo = { id: 1, is_bot: true, first_name: "bot", username: "test_bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false } as typeof bot.botInfo;
    const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
    bot.api.config.use(async (_prev, method, payload) => {
      calls.push({ method, payload: payload as Record<string, unknown> });
      return { ok: true, result: true } as never;
    });
    let n = 1;
    const send = (userId: number, text: string, extra: Record<string, unknown> = {}) => bot.handleUpdate({
      update_id: n++,
      message: {
        message_id: n, date: Math.floor(Date.now() / 1000), chat: { id: userId, type: "private", first_name: "K" },
        from: { id: userId, is_bot: false, first_name: "K" }, text,
        entities: text.startsWith("/") ? [{ type: "bot_command", offset: 0, length: text.split(" ")[0]!.length }] : undefined, ...extra,
      },
    } as never);
    const lastText = () => String(calls.at(-1)!.payload.text);

    at("2026-12-18T05:00:00Z"); // Friday
    await send(700, "/start");
    expect(JSON.stringify(calls.at(-1)!.payload.reply_markup)).toContain("request_contact");

    await send(700, "", { text: undefined, contact: { phone_number: "+995 599 000 000", first_name: "K", user_id: 700 } });
    expect(lastText()).toBe("თქვენი ნომერი სისტემაში ვერ მოიძებნა, მიმართეთ სუპერვაიზერს");

    const [someone] = await db.select().from(schema.people).where(eq(schema.people.routeCode, "213 თელავი"));
    await send(700, "", { text: undefined, contact: { phone_number: "+995" + someone!.phone, first_name: "X", user_id: 999 } });
    expect(lastText()).toContain("საკუთარი ნომერი"); // forwarded contact card is refused
    await send(700, "", { text: undefined, contact: { phone_number: "+995" + someone!.phone, first_name: "K", user_id: 700 } });
    expect((await db.select().from(schema.people).where(eq(schema.people.id, someone!.id)))[0]!.telegramId).toBe(700);

    await send(555, '/demo "121 ვარკეთილი 1"');
    expect(lastText()).toContain("მხოლოდ ადმინისტრატორისთვის");
    await send(555, "/admin wrong");
    expect(lastText()).toBe("პაროლი არასწორია.");
    await send(555, "/admin pw");
    expect(calls.some((c) => c.method === "deleteMessage")).toBe(true); // password message removed
    expect(lastText()).toContain("ადმინისტრატორის რეჟიმი ჩართულია");

    await send(555, "/demo nope");
    expect(lastText()).toContain("მარშრუტი ვერ მოიძებნა");
    await send(555, '/demo "121 ვარკეთილი 1"');
    expect(lastText()).toContain("დემო რეჟიმი");
    const [me] = await db.select().from(schema.people).where(eq(schema.people.telegramId, 555));
    expect(me!.routeCode).toBe(ROUTE);

    await send(555, "/test_morning");
    expect(sink.sent.at(-1)).toMatchObject({ chatId: "555" });
    expect(sink.sent.at(-1)!.message.html).toMatch(/დილა მშვიდობისა, .+! დღეს გაქვს \d+ ობიექტი:/);
    await send(555, "/today");
    expect(lastText()).toContain("დღევანდელი ობიექტები");

    await send(555, "/test_report");
    expect(sink.sent.at(-1)!.chatId).toBe("555");
    expect(sink.sent.at(-1)!.message.html).toContain("დღის რეპორტი");
    await send(555, "/test_monthly");
    expect(sink.sent.at(-1)!.message.html).toContain("თვის რეიტინგი");
  }, 60_000);
});
