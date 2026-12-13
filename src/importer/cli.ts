import fs from "node:fs";
import path from "node:path";
import { pool, runMigrations } from "../db/index.ts";
import { formatSummary, importRoutes } from "./routes.ts";
import { formatPeopleSummary, importPeople, placeholderPeopleCsv } from "./people.ts";

const PEOPLE_CSV = path.resolve("data/people.csv");
const [kind, file] = process.argv.slice(2);

try {
  await runMigrations();
  if (kind === "routes") {
    if (!file) throw new Error("Usage: npm run import:routes -- ./routes.xlsx");
    const summary = await importRoutes(path.resolve(file));
    console.log(formatSummary(summary));
    if (!fs.existsSync(PEOPLE_CSV)) {
      fs.mkdirSync(path.dirname(PEOPLE_CSV), { recursive: true });
      fs.writeFileSync(PEOPLE_CSV, placeholderPeopleCsv(summary.routeCodes));
      console.log(`\nNo data/people.csv found → wrote a placeholder with ${summary.routeCodes.length} fake people (one per route code).`);
      console.log(formatPeopleSummary(await importPeople(fs.readFileSync(PEOPLE_CSV, "utf8"))));
    } else {
      console.log("\ndata/people.csv already exists — left untouched. Run `npm run import:people -- data/people.csv` after editing it.");
    }
  } else if (kind === "people") {
    const summary = await importPeople(fs.readFileSync(path.resolve(file ?? PEOPLE_CSV), "utf8"));
    console.log(formatPeopleSummary(summary));
  } else {
    throw new Error("Usage: cli.ts routes <file.xlsx> | people [file.csv]");
  }
} catch (e) {
  console.error("Import failed:", e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await pool.end();
}
