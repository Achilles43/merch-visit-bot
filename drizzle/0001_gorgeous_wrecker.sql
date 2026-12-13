ALTER TABLE "photos" ADD COLUMN "exif_taken_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "photos" ADD COLUMN "file_modified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "photos" ADD COLUMN "attached_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "photos" ADD COLUMN "received_at" timestamp with time zone DEFAULT now() NOT NULL;