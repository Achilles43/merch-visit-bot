# CheckShelf — merchandiser visit tracker (demo / pilot)

Telegram bot + Mini App that proves the full loop on one route:

1. **Morning** — the bot sends each person today's list of shops.
2. **At the shop** — check-in in the Mini App: live GPS + live camera photo, timer, check-out with photos.
3. **Verification** — location (self-learning pins), time on site, impossible travel, duplicate photo, AI shelf check.
4. **Evening** — managers get a Georgian report (Telegram message + HTML page). Monthly ranking on the 1st.

Everything users see is Georgian; code and docs are English. Nothing is auto-rejected — problems only *flag* a visit for supervisor review.

## Stack

Node 22 + TypeScript (run with `tsx`, no build step) · grammY · Fastify · PostgreSQL + Drizzle · S3-compatible bucket · Anthropic API (`claude-haiku-5-5` screening, `claude-sonnet-5-5` shelf analysis) · `sharp` dHash · `node-cron` (Asia/Tbilisi).

```
config/brands.ts        "our products" brand list for the AI prompts
src/domain/             pure rules (unit-tested): days, shop key, pins, distance, travel, pHash, plan
src/importer/           routes.xlsx + people.csv importers (CLI and admin upload share the code)
src/services/           plans, visits (check-in/out + verification + AI), morning, reports
src/messaging/          Messenger interface + Telegram adapter (Viber goes here later)
src/bot/                grammY commands
src/web/                Fastify: Mini App API, admin API, signed media/report links
src/ai/                 Anthropic calls, prompts, retry queue, token usage log
public/app, public/admin  Mini App and admin page (plain HTML/JS)
```

## Environment variables

Copy `.env.example` → `.env`.

| Variable | Purpose |
|---|---|
| `TELEGRAM_BOT_TOKEN` | From @BotFather. Empty → bot disabled, web/admin still run. |
| `AI_ENABLED` | `false` turns every AI call off (visits still saved and rule-checked). AI runs only when this is not `false` **and** a key is set. |
| `ANTHROPIC_API_KEY` | Empty → AI checks skipped, visits still saved and rule-checked. |
| `DATABASE_URL` | Postgres connection string. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Photo bucket. Empty → local `./data/uploads` (dev only — not persistent on Railway). |
| `PUBLIC_BASE_URL` | Public https URL. Needed for the Mini App button, webhook, report links. |
| `ADMIN_PASSWORD` | Admin page login and `/admin <password>` in the bot. |
| `MULTI_DAY_MODE` | `both` (default) or `either` — see below. |
| `REPORT_CHAT_IDS` | Comma-separated chat ids that receive the evening / monthly report. Use `/chatid` in a chat to get its id. |
| `AI_SHELF_ANALYSIS` | `all` (default), `off`, or a percentage like `20`. Controls the detailed Sonnet shelf scoring — ~95% of the AI cost. Haiku screening always runs when a key is set. |
| `PORT`, `TZ_NAME`, `AI_CONCURRENCY`, `DEV_AUTH_BYPASS` | Optional. |

**`MULTI_DAY_MODE`** — how a stop with days like `5,1` is planned. **Client confirmed `both`** (2 visits a week); `either` stays available as a switch:
- `both`: the shop is required on Monday **and** Friday.
- `either`: one visit a week is enough. The shop is offered on every listed day (marked optional) and only becomes "missed" if it is still unvisited on the last listed day.

## Run locally

```bash
npm install
```

```bash
createdb merch   # or point DATABASE_URL at any Postgres
```

```bash
cp .env.example .env
```

```bash
npm run import:routes -- ./routes.xlsx
```

```bash
npm run dev
```

Without `PUBLIC_BASE_URL` the bot uses long polling. Telegram only opens Mini Apps over https, so to test the Mini App from a phone locally, expose the port with a tunnel (e.g. `cloudflared tunnel --url http://localhost:3000`) and set `PUBLIC_BASE_URL` to the tunnel URL.

No real export at hand? `data/demo-routes.xlsx` is a **synthetic** file with the same structure (regenerate with `npm run fixture:routes`).

Browser-only testing without Telegram: set `DEV_AUTH_BYPASS=1`, run `npx tsx scripts/dev-link.ts 111 "121 ვარკეთილი 1" 1`, open `http://localhost:3000/app/?dev=111`. The bypass is ignored when `NODE_ENV=production`.

## Importing routes and people

```bash
npm run import:routes -- ./routes.xlsx
```

- Reads every sheet, finds the header row, maps columns by header text.
- `თანხა` is only looked at to recognise junk rows; it is never stored.
- Skips: totals rows (`ჯამი`), rows with only a number in `თანხა`, rows with an empty route code / no shop name / invalid day.
- Shop key = normalised `chain + shop name + address` (trim, collapse spaces, strip `\xa0`, lowercase). One shop can sit on many routes/days.
- Store format heuristic (`large` / `small`) is applied on creation only; edits made in the admin page survive re-imports.
- **Idempotent**: a newer export updates routes, adds shops, deactivates shops/stops that disappeared. Nothing is deleted, visit history stays.
- Prints a summary: rows read, rows skipped by reason, shops created/updated, route stops per weekday.
- **Warns** about any route with more than 35 stops on one weekday — the client confirmed no real route is that long, so it points at errors in the file. Expected for the real file: ~3,170 valid rows, 41 route codes, ~2,870 unique shops.

On the first run, if `data/people.csv` does not exist, a placeholder is written (one fake person per route code) and imported. Replace it with the real list and run:

```bash
npm run import:people -- data/people.csv
```

Format: `route_code,full_name,phone,role,supervisor_name` (`role` = `merchandiser` | `preseller`). If `role` is empty it is derived from the route code: codes containing `MARLIN` are merchandiser routes, all others pre-seller routes. People are matched by phone; people missing from a new file are deactivated.

Both files can also be re-uploaded from the admin page.

## Demo walkthrough (on your phone)

0. Create the bot in **@BotFather** → `/newbot` → name `CheckShelf`, username `CheckShelfBot` (or `CheckShelf_ge_bot` if taken). On boot the service sets the display name, description and menu button itself.
1. Open the bot → `/admin <ADMIN_PASSWORD>` (the message is deleted right away). This unlocks the test commands for your account.
2. `/demo 121 ვარკეთილი 1` → you are now that route's merchandiser. `/demo` alone lists route codes.
3. `/test_morning` → the morning list + **ვიზიტის დაწყება** button. On a weekend it uses Monday's stops; `/test_morning 3` forces Wednesday's.
4. Tap the button → pick a shop → allow location → take the "before" photo → **ვიზიტის დაწყება**.
5. Timer runs. Take the "after" photo (+ up to 5 extra) → **ვიზიტის დასრულება**.
6. The bot sends ✅ or ⚠️ with the reason. (Leaving in under 10 minutes gives `too_short` — expected in a quick test.)
7. `/test_report` → evening report in this chat. `/test_monthly` → ranking for the current month.

Real onboarding: `/start` → share phone number → matched against `people.csv`.
Other commands: `/today`, `/chatid`, `/supervisor <name>` (this chat receives that supervisor's version of the report).

## Verification rules

Thresholds live in `src/config.ts` → `rules`.

| Flag | Rule |
|---|---|
| `far_from_shop` | Locked/approved pin: check-in > 100 m (small) / 250 m (large) from it. |
| `location_outlier` | While learning: sample > 150 m from all earlier samples. |
| `low_gps_accuracy` | Accuracy worse than 200 m (such fixes never teach the pin). |
| `too_short` | Check-out − check-in < 10 min (small) / 20 min (large). |
| `impossible_travel` | > 80 km/h between consecutive check-ins of one person. |
| `duplicate_photo` | dHash Hamming distance ≤ 6 to any photo of the last 90 days (all people); the matched visit is stored. |
| `not_retail_shelf`, `our_products_not_visible`, `screen_or_printout` | Haiku screening of the "after" photo. |
| `off_route` | Visit made through "სხვა ობიექტი". |
| `no_checkout` | Visit still open when the evening report runs. |

**Pins**: `unknown` → first check-in becomes sample 1 (`learning`) → one sample per day → when 3 samples sit within 150 m of each other the pin locks at their median (`locked`) → supervisor approves on the admin map (`approved`) or resets it.

**AI**: runs in the background after check-out with retries and a concurrency limit; a failing call never blocks the visit (`ai_status = pending`, retried every 10 minutes and on restart). Sonnet returns shelf share, price tags, tidiness, a 1–10 score, issues and a Georgian summary, and compares before vs after. Every call is logged to `ai_usage` (tokens + estimated USD) — see **იმპორტი / ექსპორტი → AI ხარჯი** in the admin page.

## Schedules (Asia/Tbilisi)

- 08:30 Mon–Fri — morning preview to every connected person.
- 20:00 Mon–Fri — evening report to `REPORT_CHAT_IDS` + per-supervisor chats.
- 1st of month 10:00 — ranking for the previous month.

Reports cover people who have connected Telegram (the pilot group). Each scheduled send is recorded in `job_runs`, so a restart never sends twice.

## Admin page

`/admin/` — password login. Today's visits (auto-refresh, photos, flags), shops (search, format), pins map (approve / reset), people (linked or not), re-upload of `routes.xlsx` / `people.csv`, Excel export for a date range.

## Tests

```bash
npm test
```

Unit tests cover day parsing, junk-row skipping, shop-key normalisation, pin learning/locking, the distance rule, the pHash duplicate rule, impossible travel, `MULTI_DAY_MODE` planning and Telegram `initData` validation.

The end-to-end test (import → morning → check-in/out → flags → report → bot commands) needs a scratch Postgres database — **its schema is wiped**:

```bash
TEST_DATABASE_URL=postgres://merch:merch@localhost:5432/merch_test npm test
```

## Deploy to Railway

The repo ships a `Dockerfile` and `railway.json` (health check on `/health`). Migrations run on boot.

1. New project → add **PostgreSQL** and a **Bucket**.
2. Add a service from this GitHub repo.
3. Service variables:
   - `DATABASE_URL=${{Postgres.DATABASE_URL}}`
   - `S3_ENDPOINT=${{<Bucket>.ENDPOINT}}`, `S3_BUCKET=${{<Bucket>.BUCKET}}`, `S3_REGION=${{<Bucket>.REGION}}`, `S3_ACCESS_KEY_ID=${{<Bucket>.ACCESS_KEY_ID}}`, `S3_SECRET_ACCESS_KEY=${{<Bucket>.SECRET_ACCESS_KEY}}`
   - `PUBLIC_BASE_URL=https://<generated domain>`
   - `TELEGRAM_BOT_TOKEN`, `ANTHROPIC_API_KEY`, `ADMIN_PASSWORD`, `MULTI_DAY_MODE`, `REPORT_CHAT_IDS`
4. Generate a public domain. On boot the service sets the Telegram webhook to `PUBLIC_BASE_URL/telegram/webhook` and the bot's menu button to the Mini App.
5. Import routes: admin page → **იმპორტი / ექსპორტი** → upload `routes.xlsx`, then `people.csv`.

Keep the service at **one replica** — the scheduler and AI queue run in-process.
