import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.ts";
import * as schema from "./schema.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
export const db = drizzle(pool, { schema });
export type Db = typeof db;
export { schema };

export async function runMigrations(): Promise<void> {
  await migrate(db, { migrationsFolder: path.join(here, "../../drizzle") });
}
