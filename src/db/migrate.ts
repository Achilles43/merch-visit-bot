import { pool, runMigrations } from "./index.ts";

await runMigrations();
console.log("Migrations applied.");
await pool.end();
