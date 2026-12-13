/* Merchandiser visit Mini App — plain JS, no build step. All user-facing text is Georgian. */
(() => {
  const tg = window.Telegram && window.Telegram.WebApp;
  const $app = document.getElementById("app");
  const $toast = document.getElementById("toast");
  const devId = new URLSearchParams(location.search).get("dev"); // local testing only (DEV_AUTH_BYPASS=1)

  let me = null; // /api/me payload
  let photoMaxAgeSec = 120;
  let timerHandle = null;

  if (tg) { tg.ready(); tg.expand(); }

  // ---------------------------------------------------------------- helpers
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const haptic = (type) => { try { tg && tg.HapticFeedback && tg.HapticFeedback.notificationOccurred(type); } catch (_) {} };

  let toastTimer;
  function toast(msg, ms = 4500) {
    $toast.textContent = msg;
    $toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ($toast.hidden = true), ms);
  }

  async function api(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (tg && tg.initData) headers["X-Telegram-Init-Data"] = tg.initData;
    if (devId) headers["X-Dev-Telegram-Id"] = devId;
    let res;
    try {
      res = await fetch(path, { ...opts, headers });
    } catch (_) {
      throw new Error("ინტერნეტთან კავშირი არ არის. სცადეთ ხელახლა.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || "შეცდომა. სცადეთ ხელახლა.");
      err.code = data.error;
      throw err;
    }
    return data;
  }

  /** Live location: Telegram LocationManager when available, else browser geolocation. */
  function getLocation() {
    return new Promise((resolve, reject) => {
      const viaBrowser = () => {
        if (!navigator.geolocation) return reject(new Error("მოწყობილობას მდებარეობის განსაზღვრა არ შეუძლია."));
        navigator.geolocation.getCurrentPosition(
          (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
          (e) => reject(new Error(e.code === 1 ? "მდებარეობაზე წვდომა აკრძალულია. დართეთ ნება პარამეტრებში და სცადეთ ხელახლა." : "მდებარეობა ვერ განისაზღვრა. ჩართეთ GPS და სცადეთ ხელახლა.")),
          { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
        );
      };
      const lm = tg && tg.LocationManager;
      if (!lm || !tg.isVersionAtLeast || !tg.isVersionAtLeast("8.0")) return viaBrowser();
      let settled = false;
      const fallback = setTimeout(() => { if (!settled) { settled = true; viaBrowser(); } }, 8000);
      const done = (fn) => { if (settled) return; settled = true; clearTimeout(fallback); fn(); };
      try {
        lm.init(() => {
          if (!lm.isLocationAvailable) return done(viaBrowser);
          lm.getLocation((loc) => done(() => (loc ? resolve({ lat: loc.latitude, lng: loc.longitude, accuracy: loc.horizontal_accuracy ?? null }) : viaBrowser())));
        });
      } catch (_) { done(viaBrowser); }
    });
  }

  /**
   * EXIF DateTimeOriginal (tag 0x9003) from the original JPEG, as epoch ms in the phone's
   * time zone, or null. Must run before compression: the canvas re-encode drops EXIF.
   */
  async function readExifTime(file) {
    try {
      const v = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
      if (v.getUint16(0) !== 0xffd8) return null;
      let off = 2;
      while (off + 4 < v.byteLength) {
        const marker = v.getUint16(off), size = v.getUint16(off + 2);
        if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966) return parseTiff(v, off + 10);
        if ((marker & 0xff00) !== 0xff00) return null;
        off += 2 + size;
      }
    } catch (_) { /* unreadable → no EXIF */ }
    return null;
  }
  function parseTiff(v, t) {
    const le = v.getUint16(t) === 0x4949;
    const u16 = (o) => v.getUint16(o, le), u32 = (o) => v.getUint32(o, le);
    const find = (ifd, tag) => {
      const n = u16(t + ifd);
      for (let i = 0; i < n; i++) { const e = t + ifd + 2 + i * 12; if (u16(e) === tag) return e; }
      return -1;
    };
    const ptr = find(u32(t + 4), 0x8769); // Exif sub-IFD
    if (ptr < 0) return null;
    const e = find(u32(ptr + 8), 0x9003);
    if (e < 0) return null;
    const at = t + u32(e + 8);
    let str = "";
    for (let i = 0; i < 19; i++) str += String.fromCharCode(v.getUint8(at + i));
    const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(str);
    if (!m) return null;
    const ms = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
    return Number.isFinite(ms) ? ms : null;
  }

  /**
   * Reject gallery uploads: a fresh camera shot is written seconds before the app gets it.
   * EXIF is checked too, because a gallery copy can carry a fresh file time.
   */
  function photoAgeSec(meta) {
    const ages = [meta.file, meta.exif].filter((t) => t != null).map((t) => (meta.attached - t) / 1000);
    return ages.length ? Math.max(...ages) : 0;
  }

  /** Downscale to ~1600px JPEG before upload (mobile data). Falls back to the original file. */
  async function compress(file) {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bmp.width * scale);
      canvas.height = Math.round(bmp.height * scale);
      canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.8));
      return blob || file;
    } catch (_) { return file; }
  }

  /** Opens the camera and resolves with { blob, url, meta } or null when rejected/cancelled. */
  function takePhoto() {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.capture = "environment";
      document.body.appendChild(input);
      input.addEventListener("change", async () => {
        const file = input.files && input.files[0];
        input.remove();
        if (!file) return resolve(null);
        // Four timestamps: exif + file (camera), attached (app, now); the server adds arrival.
        const meta = { exif: await readExifTime(file), file: file.lastModified || null, attached: Date.now() };
        if (photoAgeSec(meta) > photoMaxAgeSec) {
          haptic("error");
          toast("ეს ფოტო გალერეიდანაა ან ძველია. გადაიღეთ ახალი ფოტო კამერით.");
          return resolve(null);
        }
        const blob = await compress(file);
        resolve({ blob, url: URL.createObjectURL(blob), meta });
      }, { once: true });
      input.addEventListener("cancel", () => { input.remove(); resolve(null); }, { once: true });
      input.click();
    });
  }

  const STATUS = {
    todo: null,
    open: ["now", "მიმდინარე"],
    verified: ["ok", "დადასტურდა"],
    flagged: ["warn", "მოწმდება"],
    missed: ["bad", "გაცდენილი"],
  };
  const shopLine = (p) => [p.chain, p.address].filter(Boolean).join(" · ");
  const fmtAcc = (a) => (a == null ? "" : ` · სიზუსტე ±${Math.round(a)} მ`);

  function render(html) {
    clearInterval(timerHandle);
    $app.innerHTML = html;
    window.scrollTo(0, 0);
  }

  // ---------------------------------------------------------------- screens
  async function load() {
    render('<div class="center"><div class="spinner"></div></div>');
    try {
      me = await api("/api/me");
      photoMaxAgeSec = me.rules.photoMaxAgeSec;
      if (me.open) return activeScreen(me.open);
      listScreen();
    } catch (e) {
      render(`<div class="center"><div><h1>${e.code === "not_linked" || e.code === "unauthorized" ? "წვდომა არ არის" : "ვერ ჩაიტვირთა"}</h1><p class="sub">${esc(e.message)}</p><div class="stack"><button class="btn" id="retry">ხელახლა ცდა</button></div></div></div>`);
      document.getElementById("retry").onclick = load;
    }
  }

  function listScreen() {
    const planned = me.plan.filter((p) => p.planned);
    const done = planned.filter((p) => p.status === "verified" || p.status === "flagged").length;
    const todo = me.plan.filter((p) => p.status === "todo" || p.status === "missed");
    const finished = me.plan.filter((p) => p.status === "verified" || p.status === "flagged");
    const item = (p, i, clickable) => {
      const st = STATUS[p.status];
      const inner = `<span class="n">${i + 1}</span><span class="body"><span class="name">${esc(p.name)}</span><br><span class="sub">${esc(shopLine(p))}${p.optional ? " · სურვილისამებრ" : ""}${p.planned ? "" : " · მარშრუტს გარეთ"}</span></span>${st ? `<span class="chip ${st[0]}">${st[1]}</span>` : ""}`;
      return clickable ? `<button class="shop" data-shop="${p.shopId}">${inner}</button>` : `<div class="shop done">${inner}</div>`;
    };
    render(`
      <h1>${esc(me.person.name)}</h1>
      <div class="sub">${esc(me.person.routeCode)}</div>
      <div class="progress"><div class="bar"><i style="width:${planned.length ? Math.round((done / planned.length) * 100) : 0}%"></i></div>
        <div class="sub">შესრულებულია ${done} / ${planned.length}</div></div>
      ${planned.length === 0 ? '<div class="card sub">დღეს გეგმაში ობიექტები არ არის.</div>' : ""}
      ${todo.length ? `<div class="section">დარჩენილი ობიექტები</div><div class="list">${todo.map((p, i) => item(p, i, true)).join("")}</div>` : ""}
      ${planned.length && !todo.length ? '<div class="card">🎉 დღევანდელი მარშრუტი დასრულებულია.</div>' : ""}
      ${finished.length ? `<div class="section">დასრულებული</div><div class="list">${finished.map((p, i) => item(p, i, false)).join("")}</div>` : ""}
      <div class="stack"><button class="btn link" id="other">სხვა ობიექტი (მარშრუტს გარეთ)</button></div>`);
    $app.querySelectorAll("[data-shop]").forEach((b) => (b.onclick = () => checkInScreen(me.plan.find((p) => p.shopId === Number(b.dataset.shop)))));
    document.getElementById("other").onclick = otherScreen;
  }

  function otherScreen() {
    render(`
      <h1>სხვა ობიექტი</h1>
      <div class="sub">გამოიყენეთ მხოლოდ გამონაკლის შემთხვევაში. ვიზიტი გადაეცემა სუპერვაიზერს შესამოწმებლად.</div>
      <div class="field"><label for="oname">ობიექტის დასახელება</label><input id="oname" autocomplete="off" maxlength="120"></div>
      <div class="field"><label for="oaddr">მისამართი</label><input id="oaddr" autocomplete="off" maxlength="160"></div>
      <div class="stack"><button class="btn" id="next">გაგრძელება</button><button class="btn ghost" id="back">უკან</button></div>`);
    document.getElementById("back").onclick = listScreen;
    document.getElementById("next").onclick = () => {
      const name = document.getElementById("oname").value.trim();
      const address = document.getElementById("oaddr").value.trim();
      if (name.length < 2) return toast("მიუთითეთ ობიექტის დასახელება.");
      checkInScreen({ shopId: null, name, address, chain: "", other: true });
    };
  }

  function checkInScreen(shop) {
    let fix = null, photo = null, busy = false;
    render(`
      <h1>${esc(shop.name)}</h1>
      <div class="sub">${esc(shopLine(shop))}</div>
      <div class="card"><div class="step" id="s-loc"><span class="dot">1</span><div><div class="t">მდებარეობა</div><div class="sub" id="loc-text">მდებარეობის განსაზღვრა…</div></div></div></div>
      <div class="card"><div class="step" id="s-photo"><span class="dot">2</span><div><div class="t">ფოტო ვიზიტის დაწყებამდე</div><div class="sub" id="photo-text">გადაიღეთ თარო მისვლისას (მხოლოდ კამერით).</div>
        <img class="photo-preview" id="preview" alt="გადაღებული ფოტო" hidden></div></div>
        <div class="stack"><button class="btn ghost" id="shoot">📷 ფოტოს გადაღება</button></div></div>
      <div class="stack"><button class="btn" id="go" disabled>ვიზიტის დაწყება</button><button class="btn ghost" id="back">უკან</button></div>`);
    const $go = document.getElementById("go");
    const refresh = () => ($go.disabled = !(fix && photo) || busy);

    const locate = async () => {
      const $s = document.getElementById("s-loc"), $t = document.getElementById("loc-text");
      if (!$s) return;
      $s.className = "step"; $t.textContent = "მდებარეობის განსაზღვრა…";
      try {
        fix = await getLocation();
        if (!document.getElementById("s-loc")) return;
        $s.className = "step ok"; $s.querySelector(".dot").textContent = "✓";
        $t.textContent = "მდებარეობა განსაზღვრულია" + fmtAcc(fix.accuracy);
      } catch (e) {
        if (!document.getElementById("s-loc")) return;
        fix = null; $s.className = "step bad"; $s.querySelector(".dot").textContent = "!";
        $t.innerHTML = `${esc(e.message)} <button class="btn link" id="reloc" style="display:inline;width:auto;min-height:0;padding:0">ხელახლა ცდა</button>`;
        document.getElementById("reloc").onclick = locate;
      }
      refresh();
    };
    locate();

    document.getElementById("back").onclick = listScreen;
    document.getElementById("shoot").onclick = async () => {
      const p = await takePhoto();
      if (!p) return;
      photo = p;
      const $p = document.getElementById("preview");
      $p.src = p.url; $p.hidden = false;
      const $s = document.getElementById("s-photo");
      $s.className = "step ok"; $s.querySelector(".dot").textContent = "✓";
      document.getElementById("photo-text").textContent = "ფოტო მზადაა.";
      document.getElementById("shoot").textContent = "📷 თავიდან გადაღება";
      refresh();
    };
    $go.onclick = async () => {
      busy = true; refresh(); $go.textContent = "იტვირთება…";
      try {
        fix = await getLocation().catch(() => fix); // freshest fix at the moment of check-in
        const fd = new FormData();
        if (shop.other) { fd.append("otherName", shop.name); fd.append("otherAddress", shop.address); }
        else fd.append("shopId", shop.shopId);
        fd.append("lat", fix.lat); fd.append("lng", fix.lng);
        if (fix.accuracy != null) fd.append("accuracy", fix.accuracy);
        fd.append("meta", JSON.stringify(photo.meta));
        fd.append("photo", photo.blob, "before.jpg"); // files last: fields must precede them
        const { visit } = await api("/api/checkin", { method: "POST", body: fd });
        haptic("success");
        activeScreen(visit, shop);
      } catch (e) {
        haptic("error"); toast(e.message);
        busy = false; $go.textContent = "ვიზიტის დაწყება"; refresh();
        if (e.code === "open_visit" || e.code === "already_visited") load();
      }
    };
  }

  function activeScreen(visit, shopHint) {
    const shop = shopHint || (me.plan.find((p) => p.shopId === visit.shopId) || { name: "ობიექტი", chain: "", address: "" });
    const photos = []; // { blob, url, meta }, first one is the required "after" photo
    const max = 1 + me.rules.maxExtraPhotos;
    let busy = false;
    render(`
      <div class="sub">მიმდინარე ვიზიტი</div>
      <h1>${esc(shop.name)}</h1>
      <div class="sub">${esc(shopLine(shop))}</div>
      <div class="timer" id="timer" aria-label="ვიზიტის ხანგრძლივობა">00:00</div>
      <div class="sub" style="text-align:center">ობიექტზე გატარებული დრო</div>
      <div class="card"><div class="t" style="font-weight:600">ფოტოები ვიზიტის ბოლოს</div>
        <div class="sub">მინიმუმ 1 ფოტო (თარო მუშაობის შემდეგ), მაქსიმუმ ${max}.</div>
        <div class="thumbs" id="thumbs"></div>
        <div class="stack"><button class="btn ghost" id="shoot">📷 ფოტოს გადაღება</button></div></div>
      <div class="stack"><button class="btn" id="finish" disabled>ვიზიტის დასრულება</button></div>`);

    const start = new Date(visit.checkInAt).getTime();
    const skew = me.serverNow ? Date.now() - me.serverNow : 0; // phone clock may be off
    const tick = () => {
      const s = Math.max(0, Math.floor((Date.now() - skew - start) / 1000));
      const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
      const el = document.getElementById("timer");
      if (el) el.textContent = (h ? String(h).padStart(2, "0") + ":" : "") + String(m).padStart(2, "0") + ":" + String(sec).padStart(2, "0");
    };
    tick();
    timerHandle = setInterval(tick, 1000);

    const $finish = document.getElementById("finish"), $shoot = document.getElementById("shoot");
    const draw = () => {
      document.getElementById("thumbs").innerHTML = photos.map((p, i) => `<div class="thumb"><img src="${p.url}" alt="ფოტო ${i + 1}"><span>${i === 0 ? "მთავარი" : "დამატებითი"}</span><button data-i="${i}" aria-label="ფოტოს წაშლა">✕</button></div>`).join("");
      document.querySelectorAll("#thumbs button").forEach((b) => (b.onclick = () => { photos.splice(Number(b.dataset.i), 1); draw(); }));
      $finish.disabled = photos.length === 0 || busy;
      $shoot.disabled = photos.length >= max || busy;
      $shoot.textContent = photos.length ? "📷 კიდევ ერთი ფოტო" : "📷 ფოტოს გადაღება";
    };
    $shoot.onclick = async () => { const p = await takePhoto(); if (p) { photos.push(p); draw(); } };
    $finish.onclick = async () => {
      busy = true; draw(); $finish.textContent = "იტვირთება…";
      try {
        const fix = await getLocation();
        const fd = new FormData();
        fd.append("lat", fix.lat); fd.append("lng", fix.lng);
        if (fix.accuracy != null) fd.append("accuracy", fix.accuracy);
        fd.append("meta", JSON.stringify(photos.map((p) => p.meta)));
        photos.forEach((p, i) => fd.append(i === 0 ? "after" : "extra", p.blob, `${i}.jpg`));
        const res = await api(`/api/visits/${visit.id}/checkout`, { method: "POST", body: fd });
        resultScreen(res.visit, shop, res.aiPending);
      } catch (e) {
        haptic("error"); toast(e.message);
        busy = false; $finish.textContent = "ვიზიტის დასრულება"; draw();
        if (e.code === "not_open" || e.code === "not_found") load();
      }
    };
  }

  function resultScreen(visit, shop, pending) {
    const draw = (v, waiting) => {
      const ok = v.status === "verified";
      render(`<div class="result">
        ${waiting ? '<div class="center" style="min-height:0"><div class="spinner"></div></div><h1>ვიზიტი შენახულია</h1><p class="sub">ფოტო მოწმდება… შედეგს ბოტიც გამოგიგზავნით.</p>'
          : `<div class="icon">${ok ? "✅" : "⚠️"}</div><h1>${ok ? "ვიზიტი დადასტურებულია" : "ვიზიტი გადაეცა შესამოწმებლად"}</h1>`}
        <div class="sub">${esc(shop.name)}</div>
        ${!waiting && v.flags.length ? `<div class="card"><ul class="reasons">${v.flags.map((f) => `<li>${esc(f.label)}</li>`).join("")}</ul></div>` : ""}
        ${!waiting && v.aiScore != null ? `<div class="card"><div class="sub">თაროს შეფასება</div><div class="score">${v.aiScore}/10</div>${v.aiSummary ? `<div class="sub">${esc(v.aiSummary)}</div>` : ""}</div>` : ""}
        <div class="stack"><button class="btn" id="next">შემდეგი ობიექტი</button></div></div>`);
      document.getElementById("next").onclick = load;
      if (!waiting) haptic(ok ? "success" : "warning");
    };
    draw(visit, pending);
    if (!pending) return;
    let tries = 0;
    const poll = async () => {
      if (!document.querySelector(".result")) return; // user left the screen
      try {
        const r = await api(`/api/visits/${visit.id}`);
        if (r.settled || ++tries > 30) return draw(r.visit, false);
      } catch (_) { if (++tries > 30) return draw(visit, false); }
      setTimeout(poll, 3000);
    };
    setTimeout(poll, 3000);
  }

  load();
})();
