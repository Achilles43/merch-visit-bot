import { sql } from "drizzle-orm";
import { config, PRODUCT_NAME } from "../config.ts";
import { db, schema } from "../db/index.ts";
import { flagLabel } from "../domain/rules.ts";
import { addDays, kaDate, kaMonth, localTime } from "../domain/time.ts";
import { esc, getMessenger, type Button } from "../messaging/Messenger.ts";
import { mediaUrl, sign } from "../storage/index.ts";
import { ensurePlans } from "./plans.ts";
import { closeDay } from "./visits.ts";

export interface PersonRow {
  personId: number; name: string; route: string; supervisor: string;
  planned: number; done: number; missed: number; flagged: number; avgMinutes: number | null; avgScore: number | null;
}
export interface VisitLine {
  visitId: number; person: string; shop: string; address: string; flags: string[]; aiNote: string | null;
  checkIn: string | null; thumbKey: string | null; photoKey: string | null; score: number | null; summary: string | null;
}
export interface DailyReport {
  date: string; supervisor: string | null;
  totals: { planned: number; verified: number; flagged: number; missed: number; offRoute: number; completionPct: number };
  people: PersonRow[];
  missed: Array<{ person: string; shop: string; address: string }>;
  flagged: VisitLine[];
  top: VisitLine[];
  notConnected: number;
}

const pct = (a: number, b: number) => (b === 0 ? 0 : Math.round((a / b) * 100));

/** Scope: active people who have connected Telegram (the pilot group). Call closeDay() first. */
export async function buildDailyReport(date: string, supervisor: string | null = null): Promise<DailyReport> {
  const supFilter = supervisor === null ? sql`true` : sql`pe.supervisor_name = ${supervisor}`;

  const people = (await db.execute<{
    id: number; full_name: string; route_code: string; supervisor_name: string;
    planned: number; done: number; missed: number; flagged: number; avg_min: number | null; avg_score: number | null;
  }>(sql`
    select pe.id, pe.full_name, pe.route_code, pe.supervisor_name,
      (select count(*)::int from daily_plans p where p.person_id = pe.id and p.date = ${date} and not p.optional) as planned,
      count(v.id) filter (where v.planned and v.status in ('verified','flagged') and v.check_in_at is not null)::int as done,
      count(v.id) filter (where v.status = 'missed')::int as missed,
      count(v.id) filter (where v.status = 'flagged')::int as flagged,
      avg(extract(epoch from (v.check_out_at - v.check_in_at)) / 60) filter (where v.check_out_at is not null)::float as avg_min,
      avg(v.ai_score) filter (where v.ai_score is not null)::float as avg_score
    from people pe left join visits v on v.person_id = pe.id and v.planned_date = ${date}
    where pe.active and pe.telegram_id is not null and ${supFilter}
    group by pe.id order by pe.full_name`)).rows;

  const lines = (await db.execute<{
    id: number; person: string; shop: string; address: string; status: string; planned: boolean; flags: string[];
    flag_details: Record<string, unknown>; check_in_at: Date | null; ai_score: number | null; ai_summary: string | null;
    thumb_key: string | null; s3_key: string | null;
  }>(sql`
    select v.id, pe.full_name as person, s.name as shop, s.address, v.status, v.planned, v.flags, v.flag_details,
      v.check_in_at, v.ai_score, v.ai_summary, ph.thumb_key, ph.s3_key
    from visits v join people pe on pe.id = v.person_id join shops s on s.id = v.shop_id
    left join lateral (select thumb_key, s3_key from photos where visit_id = v.id order by (kind = 'after') desc, id limit 1) ph on true
    where v.planned_date = ${date} and pe.active and pe.telegram_id is not null and ${supFilter}
    order by pe.full_name, v.check_in_at nulls last`)).rows;

  const toLine = (l: (typeof lines)[number]): VisitLine => ({
    visitId: l.id, person: l.person, shop: l.shop, address: l.address, flags: l.flags,
    aiNote: typeof l.flag_details?.ai_note === "string" ? l.flag_details.ai_note : null,
    checkIn: l.check_in_at ? localTime(new Date(l.check_in_at), config.tz) : null,
    thumbKey: l.thumb_key, photoKey: l.s3_key, score: l.ai_score, summary: l.ai_summary,
  });

  const planned = people.reduce((a, p) => a + p.planned, 0);
  const done = people.reduce((a, p) => a + p.done, 0);
  const [nc] = (await db.execute<{ n: number }>(sql`select count(*)::int as n from people where active and telegram_id is null`)).rows;

  return {
    date, supervisor,
    totals: {
      planned,
      verified: lines.filter((l) => l.status === "verified").length,
      flagged: lines.filter((l) => l.status === "flagged").length,
      missed: lines.filter((l) => l.status === "missed").length,
      offRoute: lines.filter((l) => !l.planned).length,
      completionPct: pct(done, planned),
    },
    people: people.map((p) => ({
      personId: p.id, name: p.full_name, route: p.route_code, supervisor: p.supervisor_name,
      planned: p.planned, done: p.done, missed: p.missed, flagged: p.flagged,
      avgMinutes: p.avg_min == null ? null : Math.round(p.avg_min), avgScore: p.avg_score == null ? null : Math.round(p.avg_score * 10) / 10,
    })),
    missed: lines.filter((l) => l.status === "missed").map((l) => ({ person: l.person, shop: l.shop, address: l.address })),
    flagged: lines.filter((l) => l.status === "flagged").map(toLine),
    top: lines.filter((l) => l.ai_score != null && l.s3_key).sort((a, b) => b.ai_score! - a.ai_score!).slice(0, 3).map(toLine),
    notConnected: nc?.n ?? 0,
  };
}

const dash = (v: number | null, suffix = "") => (v == null ? "—" : `${v}${suffix}`);

/** Compact Telegram message. Full detail lives on the HTML page. */
export function renderDailyMessage(r: DailyReport): string {
  const t = r.totals;
  const out: string[] = [
    `📊 <b>${PRODUCT_NAME} · დღის რეპორტი — ${esc(kaDate(r.date))}</b>${r.supervisor ? `\nსუპერვაიზერი: ${esc(r.supervisor)}` : ""}`,
    "",
    `გეგმა: <b>${t.planned}</b> · ✅ ${t.verified} · ⚠️ ${t.flagged} · ❌ ${t.missed}`,
    `შესრულება: <b>${t.completionPct}%</b>${t.offRoute ? ` · მარშრუტს გარეთ: ${t.offRoute}` : ""}`,
  ];
  if (r.people.length) {
    out.push("", "<b>თანამშრომლები</b> (გეგმა / შესრ. / გაცდ. / ⚠️ · საშ. დრო · AI)");
    for (const p of r.people) out.push(`• ${esc(p.name)}: ${p.planned} / ${p.done} / ${p.missed} / ${p.flagged} · ${dash(p.avgMinutes, " წთ")} · ${dash(p.avgScore)}`);
  } else out.push("", "Telegram-თან დაკავშირებული თანამშრომელი ჯერ არ არის.");
  if (r.missed.length) {
    out.push("", `<b>გაცდენილი ობიექტები (${r.missed.length})</b>`);
    for (const m of r.missed.slice(0, 25)) out.push(`• ${esc(m.person)} — ${esc(m.shop)}`);
    if (r.missed.length > 25) out.push(`… და კიდევ ${r.missed.length - 25}`);
  }
  if (r.flagged.length) {
    out.push("", `<b>შესამოწმებელი ვიზიტები (${r.flagged.length})</b>`);
    for (const f of r.flagged.slice(0, 20)) {
      const link = f.thumbKey && config.publicBaseUrl ? ` · <a href="${mediaUrl(f.photoKey ?? f.thumbKey, true)}">ფოტო</a>` : "";
      out.push(`• ${esc(f.person)} — ${esc(f.shop)}: ${esc(f.flags.map(flagLabel).join("; "))}${link}`);
    }
    if (r.flagged.length > 20) out.push(`… და კიდევ ${r.flagged.length - 20}`);
  }
  if (r.top.length) {
    out.push("", "<b>🏆 დღის საუკეთესო ფოტოები</b>");
    r.top.forEach((x, i) => {
      const link = x.photoKey && config.publicBaseUrl ? ` · <a href="${mediaUrl(x.photoKey, true)}">ფოტო</a>` : "";
      out.push(`${i + 1}. ${esc(x.person)} — ${esc(x.shop)} · <b>${x.score}/10</b>${link}`);
    });
  }
  if (r.notConnected && !r.supervisor) out.push("", `<i>Telegram-თან დაუკავშირებელი: ${r.notConnected} თანამშრომელი (რეპორტში არ ითვლება)</i>`);
  return out.join("\n");
}

const PAGE_CSS = `
:root{color-scheme:light dark;--bg:#f5f6f8;--card:#fff;--ink:#16181d;--mute:#6b7280;--line:#e5e7eb;--ok:#15803d;--warn:#b45309;--bad:#b91c1c;--accent:#2563eb}
@media(prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#181b21;--ink:#eceef2;--mute:#9aa1ad;--line:#2a2e37;--ok:#4ade80;--warn:#fbbf24;--bad:#f87171;--accent:#60a5fa}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Noto Sans Georgian",sans-serif}
main{max-width:760px;margin:0 auto;padding:16px}h1{font-size:20px;margin:4px 0 2px}h2{font-size:16px;margin:24px 0 8px}
.sub{color:var(--mute);font-size:13px}.kpis{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-top:12px}
@media(min-width:560px){.kpis{grid-template-columns:repeat(5,1fr)}}
.kpi{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px}.kpi b{display:block;font-size:22px;font-variant-numeric:tabular-nums}
.kpi span{color:var(--mute);font-size:12px}.ok b{color:var(--ok)}.warn b{color:var(--warn)}.bad b{color:var(--bad)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px;margin-bottom:8px}
.scroll{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:10px}
table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:8px 10px;text-align:right;white-space:nowrap;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}
th{font-weight:600;color:var(--mute);font-size:12px}th:first-child,td:first-child{text-align:left;white-space:normal}tr:last-child td{border-bottom:0}
.row{display:flex;gap:12px;align-items:flex-start}.row img{width:84px;height:84px;object-fit:cover;border-radius:8px;flex:none;background:var(--line)}
.tag{display:inline-block;font-size:12px;border:1px solid var(--line);border-radius:999px;padding:1px 8px;margin:2px 4px 0 0;color:var(--warn)}
.photos{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.photos img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px}
.photos figcaption{font-size:12px;color:var(--mute);margin-top:4px}figure{margin:0}a{color:var(--accent)}ul{margin:0;padding-left:18px}`;

const page = (title: string, body: string) => `<!doctype html><html lang="ka"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${PAGE_CSS}</style></head><body><main>${body}</main></body></html>`;

export function renderDailyHtml(r: DailyReport): string {
  const t = r.totals;
  const img = (key: string | null, full: string | null) => (key ? `<a href="${mediaUrl(full ?? key)}"><img loading="lazy" src="${mediaUrl(key)}" alt="ვიზიტის ფოტო"></a>` : "");
  const body = `
<div class="sub">${PRODUCT_NAME}</div><h1>დღის რეპორტი</h1><div class="sub">${esc(kaDate(r.date))}${r.supervisor ? " · სუპერვაიზერი: " + esc(r.supervisor) : ""}</div>
<div class="kpis">
  <div class="kpi"><b>${t.planned}</b><span>გეგმა</span></div>
  <div class="kpi ok"><b>${t.verified}</b><span>დადასტურებული</span></div>
  <div class="kpi warn"><b>${t.flagged}</b><span>შესამოწმებელი</span></div>
  <div class="kpi bad"><b>${t.missed}</b><span>გაცდენილი</span></div>
  <div class="kpi"><b>${t.completionPct}%</b><span>შესრულება</span></div>
</div>
<h2>თანამშრომლები</h2>
${r.people.length ? `<div class="scroll"><table><thead><tr><th>თანამშრომელი</th><th>გეგმა</th><th>შესრ.</th><th>გაცდ.</th><th>შესამოწმ.</th><th>საშ. დრო</th><th>AI ქულა</th></tr></thead><tbody>
${r.people.map((p) => `<tr><td>${esc(p.name)}<div class="sub">${esc(p.route)}</div></td><td>${p.planned}</td><td>${p.done}</td><td>${p.missed}</td><td>${p.flagged}</td><td>${dash(p.avgMinutes, " წთ")}</td><td>${dash(p.avgScore)}</td></tr>`).join("")}
</tbody></table></div>` : `<div class="card sub">Telegram-თან დაკავშირებული თანამშრომელი ჯერ არ არის.</div>`}
<h2>გაცდენილი ობიექტები (${r.missed.length})</h2>
${r.missed.length ? `<div class="card"><ul>${r.missed.map((m) => `<li>${esc(m.person)} — ${esc(m.shop)} <span class="sub">${esc(m.address)}</span></li>`).join("")}</ul></div>` : `<div class="card sub">გაცდენილი ობიექტი არ არის.</div>`}
<h2>შესამოწმებელი ვიზიტები (${r.flagged.length})</h2>
${r.flagged.length ? r.flagged.map((f) => `<div class="card row">${img(f.thumbKey, f.photoKey)}<div><b>${esc(f.shop)}</b><div class="sub">${esc(f.person)}${f.checkIn ? " · " + f.checkIn : ""}</div>${f.flags.map((x) => `<span class="tag">${esc(flagLabel(x))}</span>`).join("")}${f.aiNote ? `<div class="sub">${esc(f.aiNote)}</div>` : ""}</div></div>`).join("") : `<div class="card sub">შესამოწმებელი ვიზიტი არ არის.</div>`}
<h2>დღის საუკეთესო ფოტოები</h2>
${r.top.length ? `<div class="photos">${r.top.map((x) => `<figure>${img(x.thumbKey, x.photoKey)}<figcaption><b>${x.score}/10</b> · ${esc(x.person)}<br>${esc(x.shop)}</figcaption></figure>`).join("")}</div>` : `<div class="card sub">AI შეფასება ჯერ არ არის.</div>`}
${r.notConnected && !r.supervisor ? `<p class="sub">Telegram-თან დაუკავშირებელი: ${r.notConnected} თანამშრომელი (რეპორტში არ ითვლება).</p>` : ""}`;
  return page(`${PRODUCT_NAME} · დღის რეპორტი ${r.date}`, body);
}

export function dailyReportUrl(date: string, supervisor: string | null): string {
  const path = `/r/daily/${date}`;
  const sup = supervisor ?? "";
  return `${config.publicBaseUrl}${path}?sup=${encodeURIComponent(sup)}&s=${sign(`${path}|${sup}`)}`;
}

async function deliver(chatId: string, html: string, url: string, pageHtml: string, fileName: string) {
  const m = getMessenger();
  try {
    if (config.publicBaseUrl) {
      const buttons: Button[][] = [[{ text: "სრული რეპორტი", url }]];
      await m.send(chatId, { html, buttons });
    } else {
      await m.send(chatId, { html });
      await m.sendDocument(chatId, { name: fileName, data: Buffer.from(pageHtml, "utf8") });
    }
  } catch (e) {
    console.error(`[report] delivery to ${chatId} failed:`, e instanceof Error ? e.message : e);
  }
}

/** Evening report → managers (REPORT_CHAT_IDS + extra) and a filtered version per supervisor chat. */
export async function sendDailyReport(date: string, extraChatIds: string[] = []): Promise<DailyReport> {
  await ensurePlans(date);
  await closeDay(date);
  const full = await buildDailyReport(date);
  const html = renderDailyMessage(full);
  const pageHtml = renderDailyHtml(full);
  for (const chatId of new Set([...config.reportChatIds, ...extraChatIds])) {
    await deliver(chatId, html, dailyReportUrl(date, null), pageHtml, `report-${date}.html`);
  }
  for (const sup of await db.select().from(schema.supervisors)) {
    const r = await buildDailyReport(date, sup.name);
    if (r.people.length === 0) continue;
    await deliver(sup.chatId, renderDailyMessage(r), dailyReportUrl(date, sup.name), renderDailyHtml(r), `report-${date}.html`);
  }
  return full;
}

// ------------------------------------------------------------------ monthly ranking

export interface MonthlyRow { name: string; route: string; planned: number; done: number; completionPct: number; flagged: number; avgScore: number | null }
export interface MonthlyReport { year: number; month: number; rows: MonthlyRow[] }

/** Ranking for the bonus scheme: completion % first, average AI score as tie-breaker. */
export async function buildMonthlyReport(year: number, month: number): Promise<MonthlyReport> {
  const from = `${year}-${String(month).padStart(2, "0")}-01`;
  const to = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  const rows = (await db.execute<{ full_name: string; route_code: string; planned: number; done: number; flagged: number; avg_score: number | null }>(sql`
    select pe.full_name, pe.route_code,
      (select count(*)::int from daily_plans p where p.person_id = pe.id and p.date >= ${from} and p.date < ${to} and not p.optional) as planned,
      count(v.id) filter (where v.planned and v.check_in_at is not null and v.status in ('verified','flagged'))::int as done,
      count(v.id) filter (where v.status = 'flagged')::int as flagged,
      avg(v.ai_score) filter (where v.ai_score is not null)::float as avg_score
    from people pe left join visits v on v.person_id = pe.id and v.planned_date >= ${from} and v.planned_date < ${to}
    where pe.active and pe.telegram_id is not null
    group by pe.id`)).rows;
  const out = rows.map((r) => ({
    name: r.full_name, route: r.route_code, planned: r.planned, done: r.done, flagged: r.flagged,
    completionPct: pct(r.done, r.planned), avgScore: r.avg_score == null ? null : Math.round(r.avg_score * 10) / 10,
  })).sort((a, b) => b.completionPct - a.completionPct || (b.avgScore ?? 0) - (a.avgScore ?? 0) || a.name.localeCompare(b.name, "ka"));
  return { year, month, rows: out };
}

export function renderMonthlyMessage(r: MonthlyReport): string {
  const out = [`🏅 <b>${PRODUCT_NAME} · თვის რეიტინგი — ${esc(kaMonth(r.month))} ${r.year}</b>`, "<i>შესრულების % · საშ. AI ქულა</i>", ""];
  if (!r.rows.length) out.push("მონაცემები არ არის.");
  r.rows.forEach((x, i) => out.push(`${["🥇", "🥈", "🥉"][i] ?? `${i + 1}.`} ${esc(x.name)} — <b>${x.completionPct}%</b> (${x.done}/${x.planned}) · ${dash(x.avgScore)}`));
  return out.join("\n");
}

export function renderMonthlyHtml(r: MonthlyReport): string {
  return page(`${PRODUCT_NAME} · თვის რეიტინგი ${r.year}-${r.month}`, `
<div class="sub">${PRODUCT_NAME}</div><h1>თვის რეიტინგი</h1><div class="sub">${esc(kaMonth(r.month))} ${r.year} · შესრულების % და საშუალო AI ქულა</div>
<h2>თანამშრომლები</h2>
<div class="scroll"><table><thead><tr><th>#  თანამშრომელი</th><th>შესრულება</th><th>ვიზიტი / გეგმა</th><th>შესამოწმ.</th><th>AI ქულა</th></tr></thead><tbody>
${r.rows.map((x, i) => `<tr><td>${i + 1}. ${esc(x.name)}<div class="sub">${esc(x.route)}</div></td><td><b>${x.completionPct}%</b></td><td>${x.done} / ${x.planned}</td><td>${x.flagged}</td><td>${dash(x.avgScore)}</td></tr>`).join("")}
</tbody></table></div>`);
}

export function monthlyReportUrl(year: number, month: number): string {
  const path = `/r/monthly/${year}-${String(month).padStart(2, "0")}`;
  return `${config.publicBaseUrl}${path}?s=${sign(path)}`;
}

export async function sendMonthlyReport(year: number, month: number, extraChatIds: string[] = []): Promise<MonthlyReport> {
  const r = await buildMonthlyReport(year, month);
  for (const chatId of new Set([...config.reportChatIds, ...extraChatIds])) {
    await deliver(chatId, renderMonthlyMessage(r), monthlyReportUrl(year, month), renderMonthlyHtml(r), `ranking-${year}-${month}.html`);
  }
  return r;
}

/** Previous calendar month relative to a YYYY-MM-DD date. */
export function previousMonth(date: string): { year: number; month: number } {
  const d = addDays(date.slice(0, 8) + "01", -1);
  return { year: Number(d.slice(0, 4)), month: Number(d.slice(5, 7)) };
}
