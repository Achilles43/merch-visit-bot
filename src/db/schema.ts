import { sql } from "drizzle-orm";
import {
  pgTable, serial, integer, bigint, text, boolean, doublePrecision, timestamp, date, jsonb,
  uniqueIndex, index, primaryKey, numeric,
} from "drizzle-orm/pg-core";
import type { PinSample } from "../domain/pins.ts";

export const people = pgTable("people", {
  id: serial("id").primaryKey(),
  telegramId: bigint("telegram_id", { mode: "number" }).unique(),
  phone: text("phone").notNull().unique(), // normalised digits
  fullName: text("full_name").notNull(),
  role: text("role", { enum: ["merchandiser", "preseller"] }).notNull().default("merchandiser"),
  routeCode: text("route_code").notNull(),
  supervisorName: text("supervisor_name").notNull().default(""),
  active: boolean("active").notNull().default(true),
}, (t) => [index("people_route_idx").on(t.routeCode)]);

export const shops = pgTable("shops", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  chain: text("chain").notNull().default(""),
  name: text("name").notNull(),
  address: text("address").notNull().default(""),
  cityOrRegion: text("city_or_region").notNull().default(""),
  format: text("format", { enum: ["small", "large"] }).notNull().default("small"),
  lat: doublePrecision("lat"),
  lng: doublePrecision("lng"),
  locationStatus: text("location_status", { enum: ["unknown", "learning", "locked", "approved"] }).notNull().default("unknown"),
  locationSamples: jsonb("location_samples").$type<PinSample[]>().notNull().default(sql`'[]'::jsonb`),
  active: boolean("active").notNull().default(true),
});

export const routeStops = pgTable("route_stops", {
  id: serial("id").primaryKey(),
  routeCode: text("route_code").notNull(),
  shopId: integer("shop_id").notNull().references(() => shops.id),
  weekday: integer("weekday").notNull(), // 1..5
  /** Canonical day group from the file ("1,5") — needed for MULTI_DAY_MODE=either. */
  dayGroup: text("day_group").notNull(),
  active: boolean("active").notNull().default(true),
}, (t) => [uniqueIndex("route_stops_uq").on(t.routeCode, t.shopId, t.weekday)]);

export const visits = pgTable("visits", {
  id: serial("id").primaryKey(),
  personId: integer("person_id").notNull().references(() => people.id),
  shopId: integer("shop_id").notNull().references(() => shops.id),
  plannedDate: date("planned_date").notNull(),
  planned: boolean("planned").notNull().default(true), // false = "სხვა ობიექტი" fallback
  checkInAt: timestamp("check_in_at", { withTimezone: true }),
  checkOutAt: timestamp("check_out_at", { withTimezone: true }),
  checkInLat: doublePrecision("check_in_lat"),
  checkInLng: doublePrecision("check_in_lng"),
  checkInAccuracy: doublePrecision("check_in_accuracy"),
  checkOutLat: doublePrecision("check_out_lat"),
  checkOutLng: doublePrecision("check_out_lng"),
  checkOutAccuracy: doublePrecision("check_out_accuracy"),
  distanceM: doublePrecision("distance_m"),
  /** open = checked in, not yet checked out. */
  status: text("status", { enum: ["open", "verified", "flagged", "missed"] }).notNull().default("open"),
  flags: text("flags").array().notNull().default(sql`'{}'::text[]`),
  flagDetails: jsonb("flag_details").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  aiStatus: text("ai_status", { enum: ["none", "pending", "done", "skipped"] }).notNull().default("none"),
  aiAttempts: integer("ai_attempts").notNull().default(0),
  aiScore: integer("ai_score"),
  aiSummary: text("ai_summary"),
  resultNotifiedAt: timestamp("result_notified_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("visits_person_shop_date_uq").on(t.personId, t.shopId, t.plannedDate),
  index("visits_date_idx").on(t.plannedDate),
]);

export const photos = pgTable("photos", {
  id: serial("id").primaryKey(),
  visitId: integer("visit_id").notNull().references(() => visits.id),
  s3Key: text("s3_key").notNull(),
  thumbKey: text("thumb_key").notNull(),
  phash: text("phash").notNull(), // 64-bit dHash, 16 hex chars
  /** Best estimate of when the shot was taken: EXIF → file time → server arrival. */
  takenAt: timestamp("taken_at", { withTimezone: true }).notNull(),
  // The four raw timestamps behind every photo (phone clock unless noted):
  /** EXIF DateTimeOriginal written by the camera, if the phone added one. */
  exifTakenAt: timestamp("exif_taken_at", { withTimezone: true }),
  /** File lastModified: when the camera app wrote the file. */
  fileModifiedAt: timestamp("file_modified_at", { withTimezone: true }),
  /** When the Mini App received the file from the camera. */
  attachedAt: timestamp("attached_at", { withTimezone: true }),
  /** When the server received the upload (server clock). */
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  kind: text("kind", { enum: ["before", "after", "extra"] }).notNull(),
  duplicateOfPhotoId: integer("duplicate_of_photo_id"),
  aiResult: jsonb("ai_result").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("photos_visit_idx").on(t.visitId), index("photos_created_idx").on(t.createdAt)]);

export const dailyPlans = pgTable("daily_plans", {
  date: date("date").notNull(),
  personId: integer("person_id").notNull().references(() => people.id),
  shopId: integer("shop_id").notNull().references(() => shops.id),
  /** MULTI_DAY_MODE=either: offered today but only required on the last listed day. */
  optional: boolean("optional").notNull().default(false),
}, (t) => [primaryKey({ columns: [t.date, t.personId, t.shopId] })]);

/** Telegram accounts allowed to use admin-only bot commands (/demo, /test_*). */
export const admins = pgTable("admins", {
  telegramId: bigint("telegram_id", { mode: "number" }).primaryKey(),
  name: text("name").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Supervisor name (from people.csv) → chat that receives the per-supervisor report. */
export const supervisors = pgTable("supervisors", {
  name: text("name").primaryKey(),
  chatId: text("chat_id").notNull(),
});

/** One row per Anthropic call — for monthly cost estimates. */
export const aiUsage = pgTable("ai_usage", {
  id: serial("id").primaryKey(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  visitId: integer("visit_id"),
  kind: text("kind").notNull(), // screening | shelf
  model: text("model").notNull(),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
  cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
  costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
  ok: boolean("ok").notNull().default(true),
  error: text("error"),
});

/** Idempotency log for scheduled sends (so a restart never double-sends a report). */
export const jobRuns = pgTable("job_runs", {
  job: text("job").notNull(),
  runKey: text("run_key").notNull(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.job, t.runKey] })]);
