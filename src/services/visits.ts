import { and, desc, eq, isNotNull, lt, ne, sql } from "drizzle-orm";
import { checkStale, photoTimes, type PhotoMeta } from "../domain/photoTimes.ts";
import Anthropic from "@anthropic-ai/sdk";
import { aiEnabled, analyseShelf, screenPhoto } from "../ai/index.ts";
import { RetryQueue } from "../ai/queue.ts";
import { config } from "../config.ts";
import { db, schema } from "../db/index.ts";
import { applyCheckIn, type PinState } from "../domain/pins.ts";
import { flagLabel, isImpossibleTravel, isTooShort } from "../domain/rules.ts";
import { cleanText, shopKey } from "../domain/shopKey.ts";
import { localDate } from "../domain/time.ts";
import { esc, getMessenger } from "../messaging/Messenger.ts";
import { processAndStorePhoto, storage } from "../storage/index.ts";

type Person = typeof schema.people.$inferSelect;
type Visit = typeof schema.visits.$inferSelect;

/** Errors the Mini App shows to the person (Georgian text). */
export class VisitError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}

export interface Fix { lat: number; lng: number; accuracy: number | null }
export interface IncomingPhoto { data: Buffer; kind: "before" | "after" | "extra"; meta: PhotoMeta }

/** Max photos at check-out: 1 required "after" + up to 8 extra. */
export const MAX_EXTRA_PHOTOS = 8;

const uniq = (a: string[]) => [...new Set(a)];

/** Store a photo and check it against every photo of the last 90 days (all people). */
async function savePhoto(visitId: number, date: string, p: IncomingPhoto) {
  let processed;
  try {
    processed = await processAndStorePhoto(p.data, `visits/${date}/${visitId}`);
  } catch {
    throw new VisitError("bad_photo", "ფოტოს დამუშავება ვერ მოხერხდა. გადაიღეთ ხელახლა.");
  }
  const dup = await db.execute<{ id: number; visit_id: number; d: number }>(sql`
    select id, visit_id, bit_count((('x' || phash)::bit(64)) # (('x' || ${processed.phash})::bit(64)))::int as d
    from photos
    where created_at > now() - make_interval(days => ${config.rules.phashWindowDays}) and visit_id <> ${visitId}
    order by d asc, id asc limit 1`);
  const match = dup.rows[0] && dup.rows[0].d <= config.rules.phashMaxDistance ? dup.rows[0] : null;
  const [row] = await db.insert(schema.photos).values({
    visitId, s3Key: processed.s3Key, thumbKey: processed.thumbKey, phash: processed.phash,
    ...photoTimes(p.meta, new Date()), kind: p.kind, duplicateOfPhotoId: match?.id ?? null,
  }).returning();
  return { photo: row!, duplicate: match };
}

/** Old-photo rule (see domain/photoTimes.ts). Records the worst age seen for the reviewer. */
function applyStale(p: IncomingPhoto, flags: string[], details: Record<string, unknown>) {
  const r = checkStale(p.meta, config.rules.photoMaxAgeSec);
  if (!r.stale) return;
  flags.push("stale_photo");
  const prev = details.stale_photo as { ageSec: number } | undefined;
  if (!prev || r.ageSec! > prev.ageSec) details.stale_photo = { kind: p.kind, ageSec: r.ageSec, source: r.source };
}

export async function getOpenVisit(personId: number): Promise<Visit | null> {
  const [v] = await db.select().from(schema.visits).where(and(eq(schema.visits.personId, personId), eq(schema.visits.status, "open"))).orderBy(desc(schema.visits.id)).limit(1);
  return v ?? null;
}

export async function checkIn(person: Person, input: { shopId?: number; other?: { name: string; address: string }; fix: Fix; photo: IncomingPhoto }): Promise<Visit> {
  const now = new Date();
  const date = localDate(now, config.tz);
  if (await getOpenVisit(person.id)) throw new VisitError("open_visit", "ჯერ დაასრულეთ მიმდინარე ვიზიტი.", 409);

  const flags: string[] = [];
  const details: Record<string, unknown> = {};
  let shopId: number;
  let planned = true;

  if (input.other) {
    const name = cleanText(input.other.name);
    const address = cleanText(input.other.address);
    if (name.length < 2) throw new VisitError("bad_shop", "მიუთითეთ ობიექტის დასახელება.");
    const key = shopKey("", name, address);
    const [existing] = await db.select().from(schema.shops).where(eq(schema.shops.key, key));
    // Off-route shops are created inactive: they never enter plans unless a route import adds them.
    shopId = existing?.id ?? (await db.insert(schema.shops).values({ key, name, address, chain: "", active: false }).returning())[0]!.id;
    planned = false;
    flags.push("off_route");
  } else if (input.shopId) {
    shopId = input.shopId;
    const [plan] = await db.select().from(schema.dailyPlans).where(and(eq(schema.dailyPlans.date, date), eq(schema.dailyPlans.personId, person.id), eq(schema.dailyPlans.shopId, shopId)));
    if (!plan) throw new VisitError("not_in_plan", "ეს ობიექტი დღევანდელ მარშრუტში არ არის.", 403);
  } else {
    throw new VisitError("bad_request", "ობიექტი არ არის არჩეული.");
  }

  const [existingVisit] = await db.select().from(schema.visits).where(and(eq(schema.visits.personId, person.id), eq(schema.visits.shopId, shopId), eq(schema.visits.plannedDate, date)));
  if (existingVisit?.checkInAt) throw new VisitError("already_visited", "ამ ობიექტზე დღეს ვიზიტი უკვე დაფიქსირებულია.", 409);

  // --- location: self-learning pin ---
  const [shop] = await db.select().from(schema.shops).where(eq(schema.shops.id, shopId));
  if (!shop) throw new VisitError("bad_shop", "ობიექტი ვერ მოიძებნა.", 404);
  const prevPin: PinState = { status: shop.locationStatus, lat: shop.lat, lng: shop.lng, samples: shop.locationSamples };
  const pin = applyCheckIn(prevPin, { lat: input.fix.lat, lng: input.fix.lng, accuracy: input.fix.accuracy, date }, shop.format, {
    clusterRadiusM: config.rules.pinClusterRadiusM, samplesToLock: config.rules.pinSamplesToLock,
    maxDistanceM: config.rules.maxDistanceM, lowAccuracyM: config.rules.lowAccuracyM,
  });
  flags.push(...pin.flags);
  if (pin.state !== prevPin) {
    await db.update(schema.shops).set({ locationStatus: pin.state.status, lat: pin.state.lat, lng: pin.state.lng, locationSamples: pin.state.samples }).where(eq(schema.shops.id, shopId));
  }

  // --- impossible travel vs this person's previous check-in ---
  const [prev] = await db.select().from(schema.visits)
    .where(and(eq(schema.visits.personId, person.id), isNotNull(schema.visits.checkInAt), lt(schema.visits.checkInAt, now)))
    .orderBy(desc(schema.visits.checkInAt)).limit(1);
  if (prev?.checkInAt && prev.checkInLat != null && prev.checkInLng != null && now.getTime() - prev.checkInAt.getTime() < 12 * 3600_000) {
    const a = { lat: prev.checkInLat, lng: prev.checkInLng, at: prev.checkInAt };
    const b = { lat: input.fix.lat, lng: input.fix.lng, at: now };
    if (isImpossibleTravel(a, b, config.rules.maxSpeedKmh)) {
      flags.push("impossible_travel");
      details.impossible_travel = { previousVisitId: prev.id };
    }
  }
  applyStale(input.photo, flags, details);

  const values = {
    personId: person.id, shopId, plannedDate: date, planned, checkInAt: now,
    checkInLat: input.fix.lat, checkInLng: input.fix.lng, checkInAccuracy: input.fix.accuracy,
    distanceM: pin.distanceM, status: "open" as const, flags: uniq(flags), flagDetails: details,
  };
  const [visit] = existingVisit
    ? await db.update(schema.visits).set(values).where(eq(schema.visits.id, existingVisit.id)).returning()
    : await db.insert(schema.visits).values(values).returning();

  const saved = await savePhoto(visit!.id, date, input.photo);
  if (saved.duplicate) {
    const [v2] = await db.update(schema.visits).set({
      flags: uniq([...visit!.flags, "duplicate_photo"]),
      flagDetails: { ...visit!.flagDetails, duplicate_photo: { matchedVisitId: saved.duplicate.visit_id, matchedPhotoId: saved.duplicate.id, distance: saved.duplicate.d } },
    }).where(eq(schema.visits.id, visit!.id)).returning();
    return v2!;
  }
  return visit!;
}

export async function checkOut(person: Person, visitId: number, input: { fix: Fix; photos: IncomingPhoto[] }): Promise<Visit> {
  const [visit] = await db.select().from(schema.visits).where(eq(schema.visits.id, visitId));
  if (!visit || visit.personId !== person.id) throw new VisitError("not_found", "ვიზიტი ვერ მოიძებნა.", 404);
  if (visit.status !== "open" || !visit.checkInAt) throw new VisitError("not_open", "ვიზიტი უკვე დასრულებულია.", 409);
  if (!input.photos.some((p) => p.kind === "after")) throw new VisitError("no_photo", "საჭიროა მინიმუმ ერთი ფოტო ვიზიტის ბოლოს.");
  if (input.photos.length > 1 + MAX_EXTRA_PHOTOS) throw new VisitError("too_many", `მაქსიმუმ ${1 + MAX_EXTRA_PHOTOS} ფოტო.`);

  const now = new Date();
  const [shop] = await db.select().from(schema.shops).where(eq(schema.shops.id, visit.shopId));
  const flags = [...visit.flags];
  const details = { ...visit.flagDetails };

  for (const p of input.photos) {
    applyStale(p, flags, details);
    const saved = await savePhoto(visit.id, visit.plannedDate, p);
    if (saved.duplicate && !details.duplicate_photo) {
      flags.push("duplicate_photo");
      details.duplicate_photo = { matchedVisitId: saved.duplicate.visit_id, matchedPhotoId: saved.duplicate.id, distance: saved.duplicate.d };
    }
  }
  if (isTooShort(visit.checkInAt, now, shop!.format, config.rules.minMinutesOnSite)) {
    flags.push("too_short");
    details.too_short = { minutes: Math.round((now.getTime() - visit.checkInAt.getTime()) / 6000) / 10 };
  }
  if (input.fix.accuracy != null && input.fix.accuracy > config.rules.lowAccuracyM) flags.push("low_gps_accuracy");

  const finalFlags = uniq(flags);
  const [updated] = await db.update(schema.visits).set({
    checkOutAt: now, checkOutLat: input.fix.lat, checkOutLng: input.fix.lng, checkOutAccuracy: input.fix.accuracy,
    flags: finalFlags, flagDetails: details, status: finalFlags.length ? "flagged" : "verified",
    aiStatus: aiEnabled ? "pending" : "skipped",
  }).where(eq(schema.visits.id, visit.id)).returning();

  // AI never blocks saving the visit: it runs in the background and the verdict follows.
  if (aiEnabled) void runAiForVisit(visit.id);
  else void notifyResult(visit.id);
  return updated!;
}

// ---------------------------------------------------------------- AI + verdict

const aiQueue = new RetryQueue({ concurrency: config.aiConcurrency, retries: 3, baseDelayMs: 2000 });
const inFlight = new Set<number>();
const retryable = (e: unknown) => !(e instanceof Anthropic.BadRequestError || e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError);

export async function runAiForVisit(visitId: number): Promise<void> {
  if (inFlight.has(visitId)) return;
  inFlight.add(visitId);
  try {
    const [visit] = await db.select().from(schema.visits).where(eq(schema.visits.id, visitId));
    if (!visit || visit.aiStatus !== "pending") return;
    const [shop] = await db.select().from(schema.shops).where(eq(schema.shops.id, visit.shopId));
    const photos = await db.select().from(schema.photos).where(eq(schema.photos.visitId, visitId)).orderBy(schema.photos.id);
    const after = photos.find((p) => p.kind === "after");
    const before = photos.find((p) => p.kind === "before");
    if (!after) {
      await db.update(schema.visits).set({ aiStatus: "skipped" }).where(eq(schema.visits.id, visitId));
      return void (await notifyResult(visitId));
    }
    const [afterJpeg, beforeJpeg] = await Promise.all([storage.get(after.s3Key), before ? storage.get(before.s3Key) : null]);

    // Deterministic per visit, so a retry makes the same choice.
    const wantShelf = config.aiShelfPct >= 100 || (visitId * 2654435761 >>> 0) % 100 < config.aiShelfPct;
    const [screening, shelf] = await Promise.all([
      aiQueue.run(() => screenPhoto(visitId, afterJpeg), retryable),
      wantShelf ? aiQueue.run(() => analyseShelf(visitId, afterJpeg, beforeJpeg, shop!), retryable) : Promise.resolve(null),
    ]);

    const aiFlags: string[] = [];
    if (!screening.is_retail_shelf) aiFlags.push("not_retail_shelf");
    if (!screening.our_products_visible) aiFlags.push("our_products_not_visible");
    if (screening.looks_like_screen_or_printout) aiFlags.push("screen_or_printout");

    await db.update(schema.photos).set({ aiResult: { screening, shelf } }).where(eq(schema.photos.id, after.id));
    // Re-read: flags may have changed (e.g. admin action) while the AI call was running.
    const [fresh] = await db.select().from(schema.visits).where(eq(schema.visits.id, visitId));
    const flags = uniq([...fresh!.flags, ...aiFlags]);
    const hadNewFlags = aiFlags.some((f) => !fresh!.flags.includes(f));
    await db.update(schema.visits).set({
      aiStatus: "done", aiScore: shelf?.score_1_10 ?? null, aiSummary: shelf?.summary ?? (aiFlags.length ? null : screening.note), flags,
      flagDetails: { ...fresh!.flagDetails, ...(aiFlags.length ? { ai_note: screening.note } : {}) },
      status: flags.length ? "flagged" : "verified",
    }).where(eq(schema.visits.id, visitId));
    // If the person was already told "verified" (AI was down) and AI now disagrees, tell them.
    await notifyResult(visitId, fresh!.resultNotifiedAt !== null && hadNewFlags);
  } catch (e) {
    console.error(`[ai] visit ${visitId} failed, will retry later:`, e instanceof Error ? e.message : e);
    await db.update(schema.visits).set({ aiAttempts: sql`${schema.visits.aiAttempts} + 1` }).where(eq(schema.visits.id, visitId));
    await notifyResult(visitId); // rule-based verdict now; AI result is added when a retry succeeds
  } finally {
    inFlight.delete(visitId);
  }
}

/** Re-queue visits whose AI check has not completed (called on startup and every 10 min). */
export async function retryPendingAi(): Promise<number> {
  if (!aiEnabled) return 0;
  const pending = await db.select({ id: schema.visits.id }).from(schema.visits)
    .where(and(eq(schema.visits.aiStatus, "pending"), ne(schema.visits.status, "open"), lt(schema.visits.aiAttempts, 8)));
  for (const v of pending) void runAiForVisit(v.id);
  return pending.length;
}

/** Bot message with the verdict. Never auto-rejects: flagged visits go to supervisor review. */
export async function notifyResult(visitId: number, force = false): Promise<void> {
  const [visit] = await db.select().from(schema.visits).where(eq(schema.visits.id, visitId));
  if (!visit || visit.status === "open" || (visit.resultNotifiedAt && !force)) return;
  const [person] = await db.select().from(schema.people).where(eq(schema.people.id, visit.personId));
  const [shop] = await db.select().from(schema.shops).where(eq(schema.shops.id, visit.shopId));
  await db.update(schema.visits).set({ resultNotifiedAt: new Date() }).where(eq(schema.visits.id, visitId));
  if (!person?.telegramId) return;

  const title = `<b>${esc(shop!.name)}</b>`;
  let html: string;
  if (visit.status === "verified") {
    html = `✅ ვიზიტი დადასტურებულია\n${title}`;
    if (visit.aiScore != null) html += `\nთაროს შეფასება: <b>${visit.aiScore}/10</b>`;
    if (visit.aiSummary) html += `\n<i>${esc(visit.aiSummary)}</i>`;
  } else {
    html = `⚠️ ვიზიტი გადაეცა შესამოწმებლად: ${esc(visit.flags.map(flagLabel).join("; "))}\n${title}`;
    if (visit.aiScore != null) html += `\nთაროს შეფასება: <b>${visit.aiScore}/10</b>`;
  }
  try {
    await getMessenger().send(String(person.telegramId), { html });
  } catch (e) {
    console.error("[notify] failed:", e instanceof Error ? e.message : e);
  }
}

/**
 * End-of-day bookkeeping before the report: open visits become `flagged: no_checkout`,
 * required plan items without a visit become `missed` rows. Idempotent.
 */
export async function closeDay(date: string): Promise<void> {
  await db.execute(sql`
    update visits set status = 'flagged', flags = array_append(flags, 'no_checkout')
    where planned_date = ${date} and status = 'open'`);
  await db.execute(sql`
    insert into visits (person_id, shop_id, planned_date, planned, status)
    select p.person_id, p.shop_id, p.date, true, 'missed'
    from daily_plans p join people pe on pe.id = p.person_id
    where p.date = ${date} and not p.optional and pe.active and pe.telegram_id is not null
    on conflict (person_id, shop_id, planned_date) do nothing`);
}
