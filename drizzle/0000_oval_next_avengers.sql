CREATE TABLE "admins" (
	"telegram_id" bigint PRIMARY KEY NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_usage" (
	"id" serial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"visit_id" integer,
	"kind" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"cost_usd" numeric(12, 6) DEFAULT '0' NOT NULL,
	"ok" boolean DEFAULT true NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "daily_plans" (
	"date" date NOT NULL,
	"person_id" integer NOT NULL,
	"shop_id" integer NOT NULL,
	"optional" boolean DEFAULT false NOT NULL,
	CONSTRAINT "daily_plans_date_person_id_shop_id_pk" PRIMARY KEY("date","person_id","shop_id")
);
--> statement-breakpoint
CREATE TABLE "job_runs" (
	"job" text NOT NULL,
	"run_key" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_runs_job_run_key_pk" PRIMARY KEY("job","run_key")
);
--> statement-breakpoint
CREATE TABLE "people" (
	"id" serial PRIMARY KEY NOT NULL,
	"telegram_id" bigint,
	"phone" text NOT NULL,
	"full_name" text NOT NULL,
	"role" text DEFAULT 'merchandiser' NOT NULL,
	"route_code" text NOT NULL,
	"supervisor_name" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "people_telegram_id_unique" UNIQUE("telegram_id"),
	CONSTRAINT "people_phone_unique" UNIQUE("phone")
);
--> statement-breakpoint
CREATE TABLE "photos" (
	"id" serial PRIMARY KEY NOT NULL,
	"visit_id" integer NOT NULL,
	"s3_key" text NOT NULL,
	"thumb_key" text NOT NULL,
	"phash" text NOT NULL,
	"taken_at" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"duplicate_of_photo_id" integer,
	"ai_result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "route_stops" (
	"id" serial PRIMARY KEY NOT NULL,
	"route_code" text NOT NULL,
	"shop_id" integer NOT NULL,
	"weekday" integer NOT NULL,
	"day_group" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shops" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"chain" text DEFAULT '' NOT NULL,
	"name" text NOT NULL,
	"address" text DEFAULT '' NOT NULL,
	"city_or_region" text DEFAULT '' NOT NULL,
	"format" text DEFAULT 'small' NOT NULL,
	"lat" double precision,
	"lng" double precision,
	"location_status" text DEFAULT 'unknown' NOT NULL,
	"location_samples" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "shops_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "supervisors" (
	"name" text PRIMARY KEY NOT NULL,
	"chat_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "visits" (
	"id" serial PRIMARY KEY NOT NULL,
	"person_id" integer NOT NULL,
	"shop_id" integer NOT NULL,
	"planned_date" date NOT NULL,
	"planned" boolean DEFAULT true NOT NULL,
	"check_in_at" timestamp with time zone,
	"check_out_at" timestamp with time zone,
	"check_in_lat" double precision,
	"check_in_lng" double precision,
	"check_in_accuracy" double precision,
	"check_out_lat" double precision,
	"check_out_lng" double precision,
	"check_out_accuracy" double precision,
	"distance_m" double precision,
	"status" text DEFAULT 'open' NOT NULL,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"flag_details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ai_status" text DEFAULT 'none' NOT NULL,
	"ai_attempts" integer DEFAULT 0 NOT NULL,
	"ai_score" integer,
	"ai_summary" text,
	"result_notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "daily_plans" ADD CONSTRAINT "daily_plans_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_plans" ADD CONSTRAINT "daily_plans_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photos" ADD CONSTRAINT "photos_visit_id_visits_id_fk" FOREIGN KEY ("visit_id") REFERENCES "public"."visits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_stops" ADD CONSTRAINT "route_stops_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "people_route_idx" ON "people" USING btree ("route_code");--> statement-breakpoint
CREATE INDEX "photos_visit_idx" ON "photos" USING btree ("visit_id");--> statement-breakpoint
CREATE INDEX "photos_created_idx" ON "photos" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "route_stops_uq" ON "route_stops" USING btree ("route_code","shop_id","weekday");--> statement-breakpoint
CREATE UNIQUE INDEX "visits_person_shop_date_uq" ON "visits" USING btree ("person_id","shop_id","planned_date");--> statement-breakpoint
CREATE INDEX "visits_date_idx" ON "visits" USING btree ("planned_date");