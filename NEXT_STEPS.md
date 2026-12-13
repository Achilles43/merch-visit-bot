# Next steps

## Open client questions (each one is a config change, not a code change)

| Question | Where it lands | Current default |
|---|---|---|
| ~~Days like `5,1` — both or either?~~ **Answered: both** (2 visits/week) | `MULTI_DAY_MODE=both` | `both` |
| ~~Merchandiser vs pre-seller?~~ **Answered:** `MARLIN` in the route code = merchandiser, else pre-seller | `roleForRoute()` in `src/importer/people.ts` | applied |
| Routes with ~80 stops/day in the export (client: impossible) | Import summary warns about > 35 stops on one weekday — client must fix those rows | warning only |
| Route code → real person mapping | `data/people.csv` → `npm run import:people` or admin upload | one fake person per route |
| Full list of Libo Group brands | `config/brands.ts` (used by both AI prompts) | Flormar, Bioten, Den Höggen, Carroten |
| Do shops have IDs in the client's ERP? | Add the ID column to the export and use it as the shop key in `src/domain/shopKey.ts` + `src/importer/parse.ts` | key = chain + name + address |
| Who receives reports? | `REPORT_CHAT_IDS`, `/supervisor <name>` | nobody until set |
| Are the thresholds right (100/250 m, 10/20 min, 80 km/h)? | `src/config.ts` → `rules` | spec values |
| Is the `large`/`small` heuristic right? | Admin → ობიექტები, or the chain list in `src/domain/shopKey.ts` | 7 chains + ჰიპერ/სუპერმარკეტ |

Without store IDs, a shop that is renamed or re-addressed in a new export becomes a *new* shop: the old one is deactivated and its learned pin does not carry over. A stable ID from the client removes that.

## Things to validate in the pilot

- **Real `routes.xlsx`.** The importer was built to the described structure and tested on a synthetic file. First real import: compare the summary with the expected ~3,170 rows / 41 routes / ~2,870 shops and look at the skip reasons.
- **AI prompts on real shelf photos.** The AI path could not be exercised without an API key and real photos. Check the first day's screening results and scores by hand; tune `src/ai/prompts.ts` and the brand list.
- **Duplicate threshold.** dHash distance ≤ 6 is the spec value; watch for false positives when the same shelf is photographed on different days from the same spot.
- **`lastModified` check on real phones.** Some Android camera apps return a file whose timestamp is not "now". If honest photos get rejected, raise `photoMaxAgeSec`.
- **AI cost.** `ai_usage` logs tokens and an estimated USD cost per call; after a day of real visits the admin page shows the monthly run rate.

## Adding a Viber adapter

Business logic already talks only to the `Messenger` interface (`src/messaging/Messenger.ts`): `send`, `sendDocument`, `sendPhoto`, with platform-neutral buttons (`webApp`, `url`). Morning previews, verdicts and reports need no changes.

1. **`src/messaging/ViberMessenger.ts`** — implement `Messenger` on the Viber Bot API (`send_message`): convert the small HTML subset to plain text, map `buttons` to a Viber keyboard (`ActionType: "open-url"`).
2. **Webhook** — `POST /viber/webhook` in `src/web/server.ts`, verifying `X-Viber-Content-Signature` (HMAC-SHA256 of the body with the bot token). Port the handlers from `src/bot/bot.ts` (`/start`, contact sharing, `/today`); Viber has `share-phone` buttons for onboarding.
3. **Identity** — `people.telegram_id` → add `viber_id` (or a `person_channels(person_id, platform, external_id)` table) and make `notifyResult` / `sendMorningTo` choose the messenger by the person's platform. Today these read `telegramId` directly — that is the main place to touch.
4. **The visit page** — Viber has no Mini App `initData`. Open `public/app` as a normal web page from an `open-url` button carrying a short-lived signed token (reuse `sign()` from `src/storage/index.ts`), and accept that token in `requirePerson()` next to `X-Telegram-Init-Data`. The page already falls back to `navigator.geolocation` when Telegram's `LocationManager` is absent.
5. **Reports to groups** — Viber bots cannot post into ordinary group chats; managers would receive reports 1:1 or through a Viber Community/Channel post API.

## Later, if the pilot goes well

- Supervisor review actions in the admin page (confirm / reject a flagged visit, with a note).
- PDF version of the evening report.
- Offline queue in the Mini App for shops with no signal.
- Move the scheduler and AI queue out of process if more than one replica is ever needed.
