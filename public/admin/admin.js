/* Admin page — plain JS. Georgian UI. */
(() => {
  const $ = (id) => document.getElementById(id);
  const $view = $("view");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let map = null, refreshTimer = null, status = null;

  async function api(path, opts = {}) {
    const res = await fetch("/admin/api" + path, { credentials: "same-origin", ...opts });
    if (res.status === 401) { showLogin(); throw new Error("unauthorized"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "შეცდომა");
    return data;
  }
  const json = (method, body) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  function showLogin() { clearInterval(refreshTimer); $("shell").hidden = true; $("login").hidden = false; $("pw").focus(); }
  function showShell() { $("login").hidden = true; $("shell").hidden = false; }

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("login-err").textContent = "";
    const res = await fetch("/admin/api/login", json("POST", { password: $("pw").value }));
    if (!res.ok) { $("login-err").textContent = (await res.json().catch(() => ({}))).message || "შეცდომა"; return; }
    $("pw").value = "";
    start();
  });
  $("logout").onclick = async () => { await fetch("/admin/api/logout", { method: "POST" }); showLogin(); };

  const TABS = { today: tabToday, shops: tabShops, pins: tabPins, people: tabPeople, data: tabData };
  $("tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tab]");
    if (b) open(b.dataset.tab);
  });
  function open(tab) {
    clearInterval(refreshTimer);
    if (map) { map.remove(); map = null; }
    document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    TABS[tab]().catch((e) => { if (e.message !== "unauthorized") $view.innerHTML = `<div class="card err">${esc(e.message)}</div>`; });
  }

  const STATUS = { verified: "დადასტურებული", flagged: "შესამოწმებელი", missed: "გაცდენილი", open: "მიმდინარე" };
  const KIND = { before: "მანამდე", after: "შემდეგ", extra: "დამატ." };
  const PIN = { unknown: "უცნობი", learning: "სწავლობს", locked: "ჩაკეტილი", approved: "დამტკიცებული" };

  // ---------------------------------------------------------------- today
  async function tabToday(date) {
    const d = await api("/today" + (date ? `?date=${date}` : ""));
    const v = d.visits;
    const count = (s) => v.filter((x) => x.status === s).length;
    const done = v.filter((x) => x.planned && (x.status === "verified" || x.status === "flagged") && x.checkIn).length;
    $view.innerHTML = `
      <div class="bar"><h1 style="margin:0;flex:1">ვიზიტები</h1><input type="date" id="day" value="${d.date}" aria-label="თარიღი"><button class="btn ghost sm" id="reload">განახლება</button></div>
      <div class="kpis">
        <div class="kpi"><b>${d.planned}</b><span>გეგმა</span></div>
        <div class="kpi"><b>${count("verified")}</b><span>დადასტურებული</span></div>
        <div class="kpi"><b>${count("flagged")}</b><span>შესამოწმებელი</span></div>
        <div class="kpi"><b>${count("open")}</b><span>მიმდინარე</span></div>
        <div class="kpi"><b>${d.planned ? Math.round((done / d.planned) * 100) : 0}%</b><span>შესრულება</span></div>
      </div>
      ${v.length ? v.map((x) => `
        <div class="card visit">
          <div class="head"><div><div class="title">${esc(x.shop)}</div><div class="sub">${esc(x.person)} · ${esc(x.route)}${x.planned ? "" : " · მარშრუტს გარეთ"}</div></div><span class="chip ${x.status}">${STATUS[x.status] || x.status}</span></div>
          <div class="sub">${x.checkIn ? `შესვლა ${x.checkIn}` : "ვიზიტი არ დაწყებულა"}${x.checkOut ? ` · გასვლა ${x.checkOut} · ${x.minutes} წთ` : ""}${x.distanceM != null ? ` · პინიდან ${x.distanceM} მ` : ""}${x.aiScore != null ? ` · AI ${x.aiScore}/10` : x.aiStatus === "pending" ? " · AI მოწმდება…" : ""}</div>
          ${x.flags.length ? `<div>${x.flags.map((f) => `<span class="tag">${esc(f)}</span>`).join("")}</div>` : ""}
          ${x.aiNote ? `<div class="sub">${esc(x.aiNote)}</div>` : ""}
          ${x.aiSummary ? `<div class="sub">${esc(x.aiSummary)}</div>` : ""}
          ${x.photos.length ? `<div class="photos">${x.photos.map((p) => `<a href="${p.full}" target="_blank" rel="noopener" class="${p.duplicate ? "dup" : ""}" title="${p.duplicate ? "დუბლიკატი" : ""}"><img loading="lazy" src="${p.thumb}" alt="${KIND[p.kind]}"><span>${KIND[p.kind]}</span></a>`).join("")}</div>` : ""}
        </div>`).join("") : '<div class="card empty">ამ დღეს ვიზიტები ჯერ არ არის.</div>'}`;
    $("day").onchange = (e) => tabToday(e.target.value);
    $("reload").onclick = () => tabToday($("day").value);
    clearInterval(refreshTimer);
    if (d.date === status.date) refreshTimer = setInterval(() => { if (document.visibilityState === "visible") tabToday().catch(() => {}); }, 30000);
  }

  // ---------------------------------------------------------------- shops
  async function tabShops(q = "", st = "", page = 0) {
    const d = await api(`/shops?q=${encodeURIComponent(q)}&status=${st}&page=${page}`);
    $view.innerHTML = `
      <div class="bar"><input type="search" id="q" placeholder="ძებნა: სახელი, მისამართი, ქსელი" value="${esc(q)}" aria-label="ძებნა">
        <select id="st" aria-label="პინის სტატუსი"><option value="">ყველა პინი</option>${Object.entries(PIN).map(([k, t]) => `<option value="${k}" ${k === st ? "selected" : ""}>${t}</option>`).join("")}</select></div>
      <div class="sub" style="margin-bottom:8px">სულ: ${d.total}</div>
      ${d.shops.length ? `<div class="scroll"><table><thead><tr><th>ობიექტი</th><th>ფორმატი</th><th>პინი</th></tr></thead><tbody>
        ${d.shops.map((s) => `<tr><td><b>${esc(s.name)}</b>${s.active ? "" : ' <span class="sub">(არააქტიური)</span>'}<div class="sub">${esc([s.chain, s.address, s.cityOrRegion].filter(Boolean).join(" · "))}</div></td>
          <td><select data-format="${s.id}" aria-label="ფორმატი"><option value="small" ${s.format === "small" ? "selected" : ""}>პატარა</option><option value="large" ${s.format === "large" ? "selected" : ""}>დიდი</option></select></td>
          <td><span class="chip ${s.locationStatus}">${PIN[s.locationStatus]}</span><div class="sub">${s.samples} ნიმუში</div></td></tr>`).join("")}
      </tbody></table></div>
      <div class="pager"><button class="btn ghost sm" id="prev" ${page ? "" : "disabled"}>←</button><span class="sub">${page + 1} / ${Math.max(1, Math.ceil(d.total / 50))}</span><button class="btn ghost sm" id="next" ${(page + 1) * 50 < d.total ? "" : "disabled"}>→</button></div>` : '<div class="card empty">ობიექტები ვერ მოიძებნა.</div>'}`;
    let t;
    $("q").oninput = (e) => { clearTimeout(t); t = setTimeout(() => tabShops(e.target.value, $("st").value, 0).then(() => { const i = $("q"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }), 350); };
    $("st").onchange = (e) => tabShops($("q").value, e.target.value, 0);
    if ($("prev")) { $("prev").onclick = () => tabShops(q, st, page - 1); $("next").onclick = () => tabShops(q, st, page + 1); }
    $view.querySelectorAll("[data-format]").forEach((sel) => (sel.onchange = async () => {
      try { await api(`/shops/${sel.dataset.format}`, json("PATCH", { format: sel.value })); } catch (e) { alert(e.message); }
    }));
  }

  // ---------------------------------------------------------------- pins
  async function tabPins() {
    const { pins } = await api("/pins");
    const waiting = pins.filter((p) => p.status === "locked");
    $view.innerHTML = `
      <h1>პინების დამტკიცება</h1>
      <p class="sub">ობიექტის მდებარეობა სისტემამ 3 ვიზიტის შემდეგ თავად განსაზღვრა. გადაამოწმეთ რუკაზე და დაამტკიცეთ, ან გაანულეთ თუ არასწორია.</p>
      <div id="map"></div>
      <h2>დასამტკიცებელი (${waiting.length})</h2>
      <div id="pinlist">${waiting.length ? waiting.map((p) => `<div class="card" data-pin="${p.id}"><b>${esc(p.name)}</b><div class="sub">${esc([p.chain, p.address].filter(Boolean).join(" · "))} · ${p.samples.length} ნიმუში</div>
        <div class="bar" style="margin:10px 0 0"><button class="btn sm" data-act="approve">დამტკიცება</button><button class="btn danger sm" data-act="reset">განულება</button><button class="btn ghost sm" data-act="show">რუკაზე ჩვენება</button></div></div>`).join("") : '<div class="card empty">დასამტკიცებელი პინი არ არის.</div>'}</div>
      <p class="sub">დამტკიცებული პინები: ${pins.length - waiting.length}</p>`;
    if (!window.L) { $("map").innerHTML = '<div class="empty">რუკა ვერ ჩაიტვირთა.</div>'; }
    else {
      map = L.map("map").setView([41.72, 44.79], 11);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
      const markers = {};
      for (const p of pins) {
        const color = p.status === "approved" ? "#15803d" : "#d97706";
        markers[p.id] = L.circleMarker([p.lat, p.lng], { radius: 9, color, fillColor: color, fillOpacity: 0.7 }).addTo(map)
          .bindPopup(`<b>${esc(p.name)}</b><br>${esc(p.address)}<br>${PIN[p.status]}`);
        for (const s of p.samples) L.circleMarker([s.lat, s.lng], { radius: 3, color: "#6b7280", weight: 1 }).addTo(map);
      }
      if (pins.length) map.fitBounds(L.latLngBounds(pins.map((p) => [p.lat, p.lng])).pad(0.3), { maxZoom: 17 });
      $view._markers = markers;
    }
    $("pinlist").onclick = async (e) => {
      const b = e.target.closest("button[data-act]");
      if (!b) return;
      const id = b.closest("[data-pin]").dataset.pin;
      if (b.dataset.act === "show") { const m = $view._markers && $view._markers[id]; if (m) { map.setView(m.getLatLng(), 18); m.openPopup(); $("map").scrollIntoView({ behavior: "smooth" }); } return; }
      if (b.dataset.act === "reset" && !confirm("გავანულოთ პინი? სისტემა მდებარეობას თავიდან ისწავლის.")) return;
      try { await api(`/shops/${id}/pin`, json("POST", { action: b.dataset.act })); open("pins"); } catch (err) { alert(err.message); }
    };
  }

  // ---------------------------------------------------------------- people
  async function tabPeople() {
    const { people } = await api("/people");
    const linked = people.filter((p) => p.linked).length;
    $view.innerHTML = `<h1>თანამშრომლები</h1><p class="sub">Telegram-თან დაკავშირებული: ${linked} / ${people.length}</p>
      ${people.length ? `<div class="scroll"><table><thead><tr><th>თანამშრომელი</th><th>მარშრუტი</th><th>ტელეფონი</th><th>Telegram</th></tr></thead><tbody>
      ${people.map((p) => `<tr><td><b>${esc(p.fullName)}</b>${p.active ? "" : ' <span class="sub">(არააქტიური)</span>'}<div class="sub">${p.role === "preseller" ? "პრესელერი" : "მერჩანდაიზერი"}${p.supervisorName ? " · " + esc(p.supervisorName) : ""}</div></td><td>${esc(p.routeCode)}</td><td class="num">${esc(p.phone)}</td><td>${p.linked ? '<span class="chip verified">დაკავშირებული</span>' : '<span class="chip unknown">არა</span>'}</td></tr>`).join("")}
      </tbody></table></div>` : '<div class="card empty">სია ცარიელია. ატვირთეთ people.csv.</div>'}`;
  }

  // ---------------------------------------------------------------- import / export
  async function tabData() {
    const { usage } = await api("/usage");
    $view.innerHTML = `
      <h1>იმპორტი / ექსპორტი</h1>
      <div class="grid2">
        <form class="card" data-import="routes"><h2 style="margin-top:0">მარშრუტები (routes.xlsx)</h2><p class="sub">ახალი ფაილი ანახლებს მარშრუტებს, ამატებს ახალ ობიექტებს და თიშავს ამოღებულებს. ვიზიტების ისტორია არ იშლება.</p>
          <div class="bar"><input type="file" accept=".xlsx" required><button class="btn">ატვირთვა</button></div><pre hidden></pre></form>
        <form class="card" data-import="people"><h2 style="margin-top:0">თანამშრომლები (people.csv)</h2><p class="sub">სვეტები: route_code, full_name, phone, role, supervisor_name</p>
          <div class="bar"><input type="file" accept=".csv,text/csv" required><button class="btn">ატვირთვა</button></div><pre hidden></pre></form>
      </div>
      <div class="card"><h2 style="margin-top:0">ვიზიტების ექსპორტი Excel-ში</h2>
        <div class="bar"><label>დან <input type="date" id="from" value="${status.date}"></label><label>მდე <input type="date" id="to" value="${status.date}"></label><button class="btn" id="export">ჩამოტვირთვა</button></div></div>
      <div class="card"><h2 style="margin-top:0">სისტემა</h2>
        <div class="sub">ბოტი: ${status.bot ? "ჩართულია" : "გამორთულია (TELEGRAM_BOT_TOKEN)"} · AI: ${status.ai ? "ჩართულია" : "გამორთულია (ANTHROPIC_API_KEY)"} · ფოტოები: ${status.storage === "s3" ? "S3 bucket" : "ლოკალური დისკი"} · MULTI_DAY_MODE: ${esc(status.multiDayMode)}</div>
        <h2>AI ხარჯი</h2>
        ${usage.length ? `<div class="scroll"><table><thead><tr><th>თვე</th><th>მოდელი</th><th>გამოძახება</th><th>შემავალი ტოკენი</th><th>გამომავალი ტოკენი</th><th>ხარჯი (USD)</th></tr></thead><tbody>${usage.map((u) => `<tr><td>${u.month}</td><td>${esc(u.model)}</td><td class="num">${u.calls}</td><td class="num">${u.input}</td><td class="num">${u.output}</td><td class="num">$${Number(u.cost).toFixed(4)}</td></tr>`).join("")}</tbody></table></div>` : '<div class="sub">AI გამოძახებები ჯერ არ ყოფილა.</div>'}
      </div>`;
    $view.querySelectorAll("form[data-import]").forEach((f) => f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = f.querySelector("button"), pre = f.querySelector("pre"), file = f.querySelector("input").files[0];
      const fd = new FormData(); fd.append("file", file);
      btn.disabled = true; btn.textContent = "იტვირთება…";
      try { pre.textContent = (await api(`/import/${f.dataset.import}`, { method: "POST", body: fd })).summary; }
      catch (err) { pre.textContent = err.message; }
      pre.hidden = false; btn.disabled = false; btn.textContent = "ატვირთვა";
    }));
    $("export").onclick = () => { location.href = `/admin/api/export?from=${$("from").value}&to=${$("to").value}`; };
  }

  async function start() {
    try { status = await api("/status"); } catch (_) { return; }
    showShell();
    open("today");
  }
  start();
})();
