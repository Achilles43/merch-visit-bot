import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { and, asc, desc, eq, gte, ilike, inArray, lte, or, sql } from "drizzle-orm";
import ExcelJS from "exceljs";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { aiEnabled } from "../ai/index.ts";
import { config } from "../config.ts";
import { db, schema } from "../db/index.ts";
import { flagLabel } from "../domain/rules.ts";
import { localTime } from "../domain/time.ts";
import { formatPeopleSummary, importPeople, placeholderPeopleCsv } from "../importer/people.ts";
import { formatSummary, importRoutes } from "../importer/routes.ts";
import { getPlan, today } from "../services/plans.ts";
import { buildDailyReport, buildMonthlyReport, renderDailyHtml, renderMonthlyHtml } from "../services/reports.ts";
import { checkIn, checkOut, getOpenVisit, MAX_EXTRA_PHOTOS, VisitError, type IncomingPhoto } from "../services/visits.ts";
import { parsePhotoMeta } from "../domain/photoTimes.ts";
import { mediaUrl, sign, storage, usingS3, verifySignature } from "../storage/index.ts";
import { validateInitData } from "./telegramAuth.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, "../../public");
type Person = typeof schema.people.$inferSelect;

const SESSION_DAYS = 14;
const makeSession = () => {
  const exp = Date.now() + SESSION_DAYS * 86400_000;
  return `${exp}.${sign(`admin-session|${exp}`)}`;
};
const samePassword = (given: unknown) => {
  const a = crypto.createHash("sha256").update(String(given ?? "")).digest();
  const b = crypto.createHash("sha256").update(config.adminPassword).digest();
  return crypto.timingSafeEqual(a, b);
};
const validSession = (v: string | undefined) => {
  if (!v) return false;
  const [exp, sig] = v.split(".");
  return Number(exp) > Date.now() && verifySignature(`admin-session|${exp}`, sig);
};

export async function buildServer() {
  const app = Fastify({ logger: { level: "warn" }, trustProxy: true, bodyLimit: 2 * 1024 * 1024 });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024, files: 1 + MAX_EXTRA_PHOTOS, fields: 20 } });
  await app.register(fastifyStatic, { root: publicDir, index: ["index.html"], redirect: true, cacheControl: false });

  app.get("/health", async () => ({ ok: true }));
  app.get("/", async (_req, reply) => reply.redirect("/admin/"));

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof VisitError) return reply.code(err.status).send({ error: err.code, message: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: "bad_request", message: err.message });
    console.error("[web]", err);
    return reply.code(500).send({ error: "server_error", message: "სერვერის შეცდომა. სცადეთ ხელახლა." });
  });

  // ------------------------------------------------------------ Mini App auth
  async function requirePerson(req: FastifyRequest, reply: FastifyReply): Promise<Person | null> {
    let telegramId: number | null = null;
    const initData = req.headers["x-telegram-init-data"];
    if (typeof initData === "string" && initData) telegramId = validateInitData(initData, config.telegramToken)?.id ?? null;
    if (telegramId === null && config.devAuthBypass && req.headers["x-dev-telegram-id"]) telegramId = Number(req.headers["x-dev-telegram-id"]);
    if (!telegramId) {
      reply.code(401).send({ error: "unauthorized", message: "გახსენით აპლიკაცია Telegram ბოტიდან." });
      return null;
    }
    const [person] = await db.select().from(schema.people).where(and(eq(schema.people.telegramId, telegramId), eq(schema.people.active, true)));
    if (!person) {
      reply.code(403).send({ error: "not_linked", message: "თქვენი ანგარიში მარშრუტთან დაკავშირებული არ არის. ბოტში გაგზავნეთ /start." });
      return null;
    }
    return person;
  }

  /** Read a multipart request into fields + file buffers. */
  async function readForm(req: FastifyRequest) {
    const fields: Record<string, string> = {};
    const files: Array<{ field: string; data: Buffer }> = [];
    for await (const part of req.parts()) {
      if (part.type === "file") files.push({ field: part.fieldname, data: await part.toBuffer() });
      else fields[part.fieldname] = String(part.value);
    }
    return { fields, files };
  }
  const parseFix = (f: Record<string, string>) => {
    const lat = Number(f.lat), lng = Number(f.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) {
      throw new VisitError("no_location", "მდებარეობა ვერ განისაზღვრა. ჩართეთ GPS და სცადეთ ხელახლა.");
    }
    const accuracy = f.accuracy ? Number(f.accuracy) : null;
    return { lat, lng, accuracy: accuracy !== null && Number.isFinite(accuracy) ? accuracy : null };
  };
  /** Parse a JSON form field; a bare number string parses to a number. Undefined if absent/bad. */
  const jsonField = (v: string | undefined): unknown => {
    if (v === undefined || v === "") return undefined;
    try { return JSON.parse(v); } catch { return undefined; }
  };

  const visitView = (v: typeof schema.visits.$inferSelect) => ({
    id: v.id, shopId: v.shopId, status: v.status, checkInAt: v.checkInAt, checkOutAt: v.checkOutAt,
    flags: v.flags.map((f) => ({ code: f, label: flagLabel(f) })),
    aiStatus: v.aiStatus, aiScore: v.aiScore, aiSummary: v.aiSummary,
  });

  // ------------------------------------------------------------ Mini App API
  app.get("/api/me", async (req, reply) => {
    const person = await requirePerson(req, reply);
    if (!person) return;
    const date = today();
    const [plan, open] = await Promise.all([getPlan(person, date), getOpenVisit(person.id)]);
    return {
      person: { name: person.fullName, routeCode: person.routeCode },
      date, serverNow: Date.now(), plan,
      open: open ? visitView(open) : null,
      rules: { photoMaxAgeSec: config.rules.photoMaxAgeSec, maxExtraPhotos: MAX_EXTRA_PHOTOS },
    };
  });

  app.post("/api/checkin", async (req, reply) => {
    const person = await requirePerson(req, reply);
    if (!person) return;
    const { fields, files } = await readForm(req);
    const photo = files.find((f) => f.field === "photo");
    if (!photo) throw new VisitError("no_photo", "საჭიროა ფოტო ვიზიტის დასაწყებად.");
    const visit = await checkIn(person, {
      shopId: fields.shopId ? Number(fields.shopId) : undefined,
      other: fields.otherName ? { name: fields.otherName, address: fields.otherAddress ?? "" } : undefined,
      fix: parseFix(fields),
      photo: { data: photo.data, kind: "before", meta: parsePhotoMeta(jsonField(fields.meta) ?? fields.capturedAt) },
    });
    return { visit: visitView(visit) };
  });

  app.post<{ Params: { id: string } }>("/api/visits/:id/checkout", async (req, reply) => {
    const person = await requirePerson(req, reply);
    if (!person) return;
    const { fields, files } = await readForm(req);
    const metas = jsonField(fields.meta) ?? jsonField(fields.capturedAt);
    const list = Array.isArray(metas) ? metas : [];
    const photos: IncomingPhoto[] = files
      .filter((f) => f.field === "after" || f.field === "extra")
      .map((f, i) => ({ data: f.data, kind: f.field as "after" | "extra", meta: parsePhotoMeta(list[i]) }));
    const visit = await checkOut(person, Number(req.params.id), { fix: parseFix(fields), photos });
    return { visit: visitView(visit), aiPending: visit.aiStatus === "pending" };
  });

  app.get<{ Params: { id: string } }>("/api/visits/:id", async (req, reply) => {
    const person = await requirePerson(req, reply);
    if (!person) return;
    const [v] = await db.select().from(schema.visits).where(eq(schema.visits.id, Number(req.params.id)));
    if (!v || v.personId !== person.id) return reply.code(404).send({ error: "not_found", message: "ვიზიტი ვერ მოიძებნა." });
    // "settled" = the person has been (or is being) told the verdict; the app can stop polling.
    return { visit: visitView(v), settled: v.aiStatus !== "pending" || v.resultNotifiedAt !== null };
  });

  // ------------------------------------------------------------ media + report pages (signed links)
  const isAdmin = (req: FastifyRequest) => validSession(req.cookies.adm);

  app.get<{ Params: { "*": string }; Querystring: { s?: string } }>("/media/*", async (req, reply) => {
    const key = req.params["*"];
    if (!verifySignature(key, req.query.s) && !isAdmin(req)) return reply.code(403).send("forbidden");
    try {
      const data = await storage.get(key);
      return reply.header("content-type", "image/jpeg").header("cache-control", "private, max-age=86400").send(data);
    } catch {
      return reply.code(404).send("not found");
    }
  });

  app.get<{ Params: { date: string }; Querystring: { sup?: string; s?: string } }>("/r/daily/:date", async (req, reply) => {
    const { date } = req.params;
    const sup = req.query.sup ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return reply.code(400).send("bad date");
    if (!verifySignature(`/r/daily/${date}|${sup}`, req.query.s) && !isAdmin(req)) return reply.code(403).send("forbidden");
    return reply.type("text/html; charset=utf-8").send(renderDailyHtml(await buildDailyReport(date, sup || null)));
  });

  app.get<{ Params: { ym: string }; Querystring: { s?: string } }>("/r/monthly/:ym", async (req, reply) => {
    const m = /^(\d{4})-(\d{2})$/.exec(req.params.ym);
    if (!m) return reply.code(400).send("bad month");
    if (!verifySignature(`/r/monthly/${req.params.ym}`, req.query.s) && !isAdmin(req)) return reply.code(403).send("forbidden");
    return reply.type("text/html; charset=utf-8").send(renderMonthlyHtml(await buildMonthlyReport(Number(m[1]), Number(m[2]))));
  });

  // ------------------------------------------------------------ admin
  const loginAttempts = new Map<string, { n: number; until: number }>();
  app.post<{ Body: { password?: string } }>("/admin/api/login", async (req, reply) => {
    if (!config.adminPassword) return reply.code(503).send({ message: "ADMIN_PASSWORD არ არის დაყენებული." });
    const a = loginAttempts.get(req.ip);
    if (a && a.until > Date.now() && a.n >= 8) return reply.code(429).send({ message: "ძალიან ბევრი მცდელობა. სცადეთ რამდენიმე წუთში." });
    if (!samePassword(req.body?.password)) {
      loginAttempts.set(req.ip, { n: (a && a.until > Date.now() ? a.n : 0) + 1, until: Date.now() + 10 * 60_000 });
      return reply.code(401).send({ message: "პაროლი არასწორია." });
    }
    loginAttempts.delete(req.ip);
    reply.setCookie("adm", makeSession(), { path: "/", httpOnly: true, sameSite: "lax", secure: config.env === "production", maxAge: SESSION_DAYS * 86400 });
    return { ok: true };
  });
  app.post("/admin/api/logout", async (_req, reply) => {
    reply.clearCookie("adm", { path: "/" });
    return { ok: true };
  });

  await app.register(async (admin) => {
    admin.addHook("preHandler", async (req, reply) => {
      if (!isAdmin(req)) return reply.code(401).send({ message: "საჭიროა ავტორიზაცია." });
    });

    admin.get("/status", async () => ({
      date: today(), multiDayMode: config.multiDayMode, ai: aiEnabled, bot: Boolean(config.telegramToken),
      storage: usingS3 ? "s3" : "local", publicBaseUrl: config.publicBaseUrl,
    }));

    admin.get<{ Querystring: { date?: string } }>("/today", async (req) => {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date ?? "") ? req.query.date! : today();
      const visits = await db.select({
        v: schema.visits, person: schema.people.fullName, route: schema.people.routeCode,
        shop: schema.shops.name, chain: schema.shops.chain, address: schema.shops.address,
      }).from(schema.visits)
        .innerJoin(schema.people, eq(schema.people.id, schema.visits.personId))
        .innerJoin(schema.shops, eq(schema.shops.id, schema.visits.shopId))
        .where(eq(schema.visits.plannedDate, date))
        .orderBy(desc(schema.visits.checkInAt));
      const ids = visits.map((x) => x.v.id);
      const photos = ids.length ? await db.select().from(schema.photos).where(inArray(schema.photos.visitId, ids)).orderBy(asc(schema.photos.id)) : [];
      const [planned] = (await db.execute<{ n: number }>(sql`
        select count(*)::int as n from daily_plans p join people pe on pe.id = p.person_id
        where p.date = ${date} and not p.optional and pe.active and pe.telegram_id is not null`)).rows;
      return {
        date, planned: planned?.n ?? 0,
        visits: visits.map(({ v, ...x }) => ({
          id: v.id, ...x, status: v.status, planned: v.planned,
          checkIn: v.checkInAt ? localTime(v.checkInAt, config.tz) : null,
          checkOut: v.checkOutAt ? localTime(v.checkOutAt, config.tz) : null,
          minutes: v.checkInAt && v.checkOutAt ? Math.round((v.checkOutAt.getTime() - v.checkInAt.getTime()) / 60000) : null,
          distanceM: v.distanceM == null ? null : Math.round(v.distanceM),
          flags: v.flags.map(flagLabel), aiNote: typeof v.flagDetails.ai_note === "string" ? v.flagDetails.ai_note : null,
          aiStatus: v.aiStatus, aiScore: v.aiScore, aiSummary: v.aiSummary,
          photos: photos.filter((p) => p.visitId === v.id).map((p) => ({ kind: p.kind, thumb: mediaUrl(p.thumbKey), full: mediaUrl(p.s3Key), duplicate: p.duplicateOfPhotoId !== null })),
        })),
      };
    });

    admin.get<{ Querystring: { q?: string; status?: string; page?: string } }>("/shops", async (req) => {
      const q = (req.query.q ?? "").trim();
      const page = Math.max(0, Number(req.query.page ?? 0) || 0);
      const conds = [];
      if (q) conds.push(or(ilike(schema.shops.name, `%${q}%`), ilike(schema.shops.address, `%${q}%`), ilike(schema.shops.chain, `%${q}%`)));
      if (req.query.status && ["unknown", "learning", "locked", "approved"].includes(req.query.status)) conds.push(eq(schema.shops.locationStatus, req.query.status as "locked"));
      const where = conds.length ? and(...conds) : undefined;
      const rows = await db.select().from(schema.shops).where(where).orderBy(desc(schema.shops.active), asc(schema.shops.name)).limit(50).offset(page * 50);
      const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.shops).where(where);
      return { total: total?.n ?? 0, page, shops: rows.map(({ locationSamples, key, ...s }) => ({ ...s, samples: locationSamples.length })) };
    });

    admin.patch<{ Params: { id: string }; Body: { format?: string } }>("/shops/:id", async (req, reply) => {
      if (req.body?.format !== "small" && req.body?.format !== "large") return reply.code(400).send({ message: "format: small | large" });
      await db.update(schema.shops).set({ format: req.body.format }).where(eq(schema.shops.id, Number(req.params.id)));
      return { ok: true };
    });

    admin.get("/pins", async () => {
      const rows = await db.select().from(schema.shops).where(inArray(schema.shops.locationStatus, ["locked", "approved"]));
      return { pins: rows.map((s) => ({ id: s.id, name: s.name, chain: s.chain, address: s.address, format: s.format, lat: s.lat, lng: s.lng, status: s.locationStatus, samples: s.locationSamples })) };
    });

    admin.post<{ Params: { id: string }; Body: { action?: string } }>("/shops/:id/pin", async (req, reply) => {
      const id = Number(req.params.id);
      if (req.body?.action === "approve") {
        const res = await db.update(schema.shops).set({ locationStatus: "approved" }).where(and(eq(schema.shops.id, id), eq(schema.shops.locationStatus, "locked"))).returning({ id: schema.shops.id });
        if (!res.length) return reply.code(409).send({ message: "პინი ჯერ არ არის ჩაკეტილი." });
      } else if (req.body?.action === "reset") {
        await db.update(schema.shops).set({ locationStatus: "unknown", lat: null, lng: null, locationSamples: [] }).where(eq(schema.shops.id, id));
      } else return reply.code(400).send({ message: "action: approve | reset" });
      return { ok: true };
    });

    admin.get("/people", async () => {
      const rows = await db.select().from(schema.people).orderBy(desc(schema.people.active), asc(schema.people.fullName));
      return { people: rows.map((p) => ({ id: p.id, fullName: p.fullName, phone: p.phone, role: p.role, routeCode: p.routeCode, supervisorName: p.supervisorName, active: p.active, linked: p.telegramId !== null })) };
    });

    admin.post<{ Params: { kind: string } }>("/import/:kind", async (req, reply) => {
      const file = await req.file();
      if (!file) return reply.code(400).send({ message: "ფაილი არ არის არჩეული." });
      const data = await file.toBuffer();
      try {
        if (req.params.kind === "routes") {
          const summary = await importRoutes(data);
          let text = formatSummary(summary);
          // First import on a fresh database: create placeholder people so /demo works right away.
          const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.people);
          if (n === 0) text += "\n\nNo people yet → created placeholders (one per route code).\n" + formatPeopleSummary(await importPeople(placeholderPeopleCsv(summary.routeCodes)));
          return { summary: text };
        }
        if (req.params.kind === "people") return { summary: formatPeopleSummary(await importPeople(data.toString("utf8"))) };
      } catch (e) {
        return reply.code(400).send({ message: `იმპორტი ვერ შესრულდა: ${e instanceof Error ? e.message : e}` });
      }
      return reply.code(404).send({ message: "unknown import" });
    });

    admin.get<{ Querystring: { from?: string; to?: string } }>("/export", async (req, reply) => {
      const ok = (d?: string) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? "");
      const from = ok(req.query.from) ? req.query.from! : today();
      const to = ok(req.query.to) ? req.query.to! : from;
      const rows = await db.select({ v: schema.visits, person: schema.people.fullName, route: schema.people.routeCode, supervisor: schema.people.supervisorName, shop: schema.shops.name, chain: schema.shops.chain, address: schema.shops.address, format: schema.shops.format })
        .from(schema.visits)
        .innerJoin(schema.people, eq(schema.people.id, schema.visits.personId))
        .innerJoin(schema.shops, eq(schema.shops.id, schema.visits.shopId))
        .where(and(gte(schema.visits.plannedDate, from), lte(schema.visits.plannedDate, to)))
        .orderBy(asc(schema.visits.plannedDate), asc(schema.people.fullName), asc(schema.visits.checkInAt));
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("ვიზიტები");
      ws.columns = [
        { header: "თარიღი", key: "date", width: 12 }, { header: "თანამშრომელი", key: "person", width: 26 }, { header: "მარშრუტი", key: "route", width: 22 },
        { header: "სუპერვაიზერი", key: "supervisor", width: 22 }, { header: "ქსელი", key: "chain", width: 14 }, { header: "ობიექტი", key: "shop", width: 36 },
        { header: "მისამართი", key: "address", width: 32 }, { header: "ფორმატი", key: "format", width: 9 }, { header: "სტატუსი", key: "status", width: 12 },
        { header: "გეგმიური", key: "planned", width: 9 }, { header: "Check-in", key: "in", width: 9 }, { header: "Check-out", key: "out", width: 9 },
        { header: "წუთი", key: "minutes", width: 7 }, { header: "მანძილი (მ)", key: "distance", width: 11 }, { header: "შენიშვნები", key: "flags", width: 44 },
        { header: "AI ქულა", key: "score", width: 8 }, { header: "AI შეფასება", key: "summary", width: 60 },
      ];
      ws.getRow(1).font = { bold: true };
      ws.views = [{ state: "frozen", ySplit: 1 }];
      const STATUS: Record<string, string> = { verified: "დადასტურებული", flagged: "შესამოწმებელი", missed: "გაცდენილი", open: "მიმდინარე" };
      for (const { v, ...x } of rows) {
        ws.addRow({
          date: v.plannedDate, ...x, status: STATUS[v.status] ?? v.status, planned: v.planned ? "დიახ" : "არა",
          in: v.checkInAt ? localTime(v.checkInAt, config.tz) : "", out: v.checkOutAt ? localTime(v.checkOutAt, config.tz) : "",
          minutes: v.checkInAt && v.checkOutAt ? Math.round((v.checkOutAt.getTime() - v.checkInAt.getTime()) / 60000) : null,
          distance: v.distanceM == null ? null : Math.round(v.distanceM), flags: v.flags.map(flagLabel).join("; "), score: v.aiScore, summary: v.aiSummary ?? "",
        });
      }
      const buf = Buffer.from(await wb.xlsx.writeBuffer());
      return reply.header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        .header("content-disposition", `attachment; filename="visits_${from}_${to}.xlsx"`).send(buf);
    });

    admin.get("/usage", async () => {
      const rows = (await db.execute<{ month: string; model: string; calls: number; input: number; output: number; cost: string }>(sql`
        select to_char(at, 'YYYY-MM') as month, model, count(*)::int as calls, sum(input_tokens + cache_read_tokens + cache_write_tokens)::int as input,
          sum(output_tokens)::int as output, sum(cost_usd)::text as cost
        from ai_usage group by 1, 2 order by 1 desc, 2`)).rows;
      return { usage: rows };
    });
  }, { prefix: "/admin/api" });

  return app;
}
