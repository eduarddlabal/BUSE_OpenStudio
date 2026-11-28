// Simulation module – route, vehicle with several panels, manual control (OMSI etc.)
import { $, $$, api, toast, guard, esc } from "../common/core.js";
import { LedView } from "../common/led.js";
import { setProject, loadFiles } from "../gbuse/gbuse.js";

const sim = { route: null, line: null, sel: {}, data: null, dir: null, vehicle: null, views: {}, active: false, polling: null,
              profiles: [], ptypes: {}, variants: {}, routeItems: [], routePath: null, dbCodes: { destinations: [], stops: [], lines: [] } };
const ROLES = { interior: "vnitřní", front: "čelní", side: "boční", rear: "zadní", announcer: "hlásič" };
const OUTPUTS = { virtual: "virtuální náhled", serial: "fyzický – COM port, adresa", esp: "na síti (ESP)", lcd: "LCD panel – webová stránka (doplněk)" };

// ------------------------------------------------------------------ files
function vehOptions(list) {
  const groups = {};
  const own = sim.projectVehicle;
  if (own && list.includes(own)) {
    list = list.filter((p) => p !== own);
    const rest = vehOptions(list);
    return `<optgroup label="projekt ${esc(sim.projectName || "")}"><option value="${esc(own)}">${esc(own.split("/").pop())} (vozidlo projektu)</option></optgroup>` + rest;
  }
  for (const p of list) { const parts = p.split("/"); const g = parts.length > 2 ? parts.slice(1, -1).join("/") : ""; (groups[g] = groups[g] || []).push(p); }
  return Object.keys(groups).sort().map((g) => {
    const o = groups[g].map((p) => `<option value="${esc(p)}">${esc(p.split("/").pop())}</option>`).join("");
    return g ? `<optgroup label="${esc(g)}">${o}</optgroup>` : o;
  }).join("");
}

function lineOptions(items) {
  const groups = {};
  for (const it of items || []) (groups[it.group || ""] = groups[it.group || ""] || []).push(it);
  return Object.keys(groups).sort().map((g) => {
    const o = groups[g].map((it) => {
      const meta = [it.directions > 1 ? `${it.directions} směry` : null, it.courses ? `${it.courses} kurzy` : null, `${it.stops} zast.`].filter(Boolean).join(", ");
      const label = `${it.line ? `Linka ${it.line}` : it.path.split("/").pop()} · ${it.summary || it.path}` + (meta ? ` (${meta})` : "");
      return `<option value="${esc(it.path)}">${esc(label)}</option>`;
    }).join("");
    return g ? `<optgroup label="${esc(g)}">${o}</optgroup>` : o;
  }).join("");
}

function renderCodeLists() {
  const dc = sim.dbCodes || { destinations: [], stops: [] };
  if ($("#simDestCodes")) {
    $("#simDestCodes").innerHTML = (dc.destinations || []).map((x) =>
      `<option value="${esc(x.code)}">${esc(x.code)} – ${esc(x.text)}</option>`).join("");
  }
  if ($("#simStopCodes")) {
    $("#simStopCodes").innerHTML = (dc.stops || []).map((x) =>
      `<option value="${esc(x.code)}">${esc(x.code)} – ${esc(x.text)}</option>`).join("");
  }
}

function matchCode(list, raw, pad = 4) {
  const s = String(raw || "").trim();
  if (!s) return null;
  const k = /^\d+$/.test(s) ? s.padStart(pad, "0") : s;
  const k3 = pad === 3 || !/^\d+$/.test(s) ? k : s.padStart(3, "0");
  return (list || []).find((x) => x.code === s || x.code === k || x.code === k3) || null;
}

function updateCodesDbBanner() {
  const el = $("#rCodesDbNote");
  if (!el) return;
  const d = sim.data && sim.dir ? dirOf() : null;
  if (!d) { el.hidden = true; return; }
  const dc = sim.dbCodes?.destinations || [];
  const sc = sim.dbCodes?.stops || [];
  const missing = [];
  if (String(d.dest_code || "").trim() && !dc.length) missing.push("aktivní databáze neobsahuje žádné cíle (CIL)");
  if ((d.stops || []).some((s) => String(s.code || "").trim()) && !sc.length) missing.push("aktivní databáze neobsahuje žádné zastávky (stops/DRU)");
  el.hidden = !missing.length;
  el.textContent = missing.length
    ? `⚠ ${missing.join(" a ")} – v režimu „auto“ se místo kódů posílá text. Doplňte záznamy v Databázi, nebo v záložce Vozidlo přiřaďte panelu databázi s kódy.`
    : "";
}

function updateDestCodeHint() {
  const el = $("#rDestCodeInfo");
  if (!el) return;
  const raw = ($("#rDestCode")?.value || "").trim();
  if (!raw) { el.textContent = ""; el.className = "muted small"; updateCodesDbBanner(); return; }
  const dc = sim.dbCodes?.destinations || [];
  const hit = matchCode(dc, raw, 3);
  if (hit) {
    el.textContent = `✓ ${hit.code}: ${hit.text}`;
    el.className = "small codeok";
  } else if (!dc.length) {
    el.textContent = "⚠ aktivní databáze nemá žádné cíle (CIL) – v režimu auto půjde text";
    el.className = "small codewarn";
  } else {
    el.textContent = `⚠ kód ${raw} není v aktivní databázi (v režimu auto půjde text)`;
    el.className = "small codewarn";
  }
  updateCodesDbBanner();
}

function applyStopCodeHint(inp) {
  const raw = inp.value.trim();
  inp.classList.remove("codeok", "codewarn");
  if (!raw) { inp.title = ""; return; }
  const sc = sim.dbCodes?.stops || [];
  const hit = matchCode(sc, raw, 4);
  if (hit) {
    inp.classList.add("codeok");
    inp.title = `✓ ${hit.code}: ${hit.text}`;
  } else if (!sc.length) {
    inp.classList.add("codewarn");
    inp.title = "⚠ aktivní databáze nemá žádné zastávky (stops/DRU) – v režimu auto půjde text";
  } else {
    inp.classList.add("codewarn");
    inp.title = `⚠ kód ${raw} není v aktivní databázi (v režimu auto půjde text)`;
  }
}

function renderRouteList() {
  const box = $("#routeList");
  if (!box) return;
  const q = ($("#routeSearch")?.value || "").trim().toLowerCase();
  const items = (sim.routeItems || []).filter((it) => !q || [it.line, it.summary, it.path, it.group].some((x) => (x || "").toLowerCase().includes(q)));
  if (!items.length) {
    box.innerHTML = `<div class="muted small" style="padding:8px">Žádné odpovídající linky ${sim.projectName ? `projektu ${esc(sim.projectName)}` : "ve složce <code>trasy/</code>"}.</div>`;
    return;
  }
  box.innerHTML = items.map((it) => {
    const sel = sim.routePath && it.path === sim.routePath ? " sel" : "";
    const meta = [it.directions ? `${it.directions} ${it.directions === 1 ? "směr" : (it.directions < 5 ? "směry" : "směrů")}` : null,
                  it.courses ? `${it.courses} ${it.courses === 1 ? "kurz" : (it.courses < 5 ? "kurzy" : "kurzů")}` : null,
                  `${it.stops} zast.`].filter(Boolean).join(" · ");
    return `<div class="lineitem${sel}" data-path="${esc(it.path)}">
      <div class="linehead">
        <span class="linebadge">${it.line ? `Linka ${esc(it.line)}` : "?"}</span>
        <span class="linemain" title="${esc(it.summary)}">${esc(it.summary || it.path)}</span>
      </div>
      <div class="linemeta"><span>${esc(meta)}</span><span><code>${esc(it.path)}</code></span></div>
    </div>`;
  }).join("");
  box.querySelectorAll(".lineitem").forEach((el) => el.onclick = () => loadLine(el.dataset.path));
}

async function loadSimFiles() {
  const f = await api("/api/sim/files");
  const opt = (list) => list.map((x) => `<option>${esc(x)}</option>`).join("");
  sim.routeItems = f.route_items || f.routes.map((p) => ({ path: p, line: "", summary: p, directions: 0, courses: 0, stops: 0, group: "" }));
  sim.routePath = f.route_path;
  sim.projectVehicle = f.project_vehicle || null;
  sim.projectName = f.project_name || "";
  sim.projectSystem = f.project_system || "";
  sim.projectRoutes = !!f.project_name && (f.routes || []).length > 0;
  sim.projectDir = f.project_dir || "";
  if ($("#routeSaveProj")) {
    $("#routeSaveProj").hidden = !sim.projectDir;
    $("#routeSaveProj").textContent = sim.projectName ? `Uložit do projektu ${sim.projectName}` : "Uložit do projektu";
  }
  sim.dbCodes = f.db_codes || { destinations: [], stops: [], lines: [] };
  renderCodeLists();
  updateDestCodeHint();
  $$("#rStops input[data-f=code]").forEach(applyStopCodeHint);
  $("#vehSelect").innerHTML = vehOptions(f.vehicles) || "<option value=''>(žádná vozidla)</option>";
  const pick = (sel, list, cur, html) => {
    const missing = cur && !list.includes(cur);
    const head = !cur ? `<option value="">— vyberte —</option>` : (missing ? `<option value="${esc(cur)}">${esc(cur)} (neuloženo)</option>` : "");
    $(sel).innerHTML = head + html;
    $(sel).value = cur || "";
  };
  pick("#jLine", f.routes, f.route_path, lineOptions(sim.routeItems) || "<option value=''>(žádné linky)</option>");
  pick("#jVeh", f.vehicles, f.vehicle_path, vehOptions(f.vehicles) || "<option value=''>(žádná vozidla)</option>");
  if (f.vehicle_path && f.vehicles.includes(f.vehicle_path)) $("#vehSelect").value = f.vehicle_path;
  renderRouteList();
  loadAnnounce().catch(() => {});
  const projects = f.projects || (f.databases || []).map((p) => ({ path: p, kind: "", name: p, panels: 1 }));
  $("#dbSelect").innerHTML = projects.length
    ? projects.map((p) => {
        const tag = p.kind === "bundle" ? `${p.panels} panely` : (p.kind || "db");
        const label = p.name && p.name !== p.path ? `${p.name} (${tag}) – ${p.path}` : p.path;
        return `<option value="${esc(p.path)}">${esc(label)}</option>`;
      }).join("")
    : "<option value=''>(žádné projekty)</option>";
  if (f.db_path && projects.some((p) => p.path === f.db_path)) $("#dbSelect").value = f.db_path;
  const all = await api("/api/files");
  const srcItems = (all.projects || []).filter((x) => ["bundle", "yaml", "hex", "bin"].includes(x.kind));
  const baseOpts = srcItems.length
    ? srcItems.map((x) => `<option value="${esc(x.path)}">${esc(x.name || x.path)} (${esc(x.kind)}) – ${esc(x.path)}</option>`).join("")
    : opt((all.files || []).filter((x) => x.endsWith(".hex") || x.endsWith(".bin") || x.endsWith(".yaml")));
  $("#dbBase").innerHTML = `<option value="gbuse">originální font gBUSE</option><option value="builtin">vestavěný font (BUSE Studio)</option>` + baseOpts;
  if (f.route_path) $("#routePath").value = f.route_path;
  if (f.vehicle_path) $("#vehPath").value = f.vehicle_path;
  const miss = (f.project_routes_missing || []).length ? ` · ⚠ chybí trasy projektu: ${f.project_routes_missing.join(", ")}` : "";
  $("#simDb").textContent = f.db_path
    ? (f.project_name ? `projekt: ${f.project_name} (${f.db_path})` : "projekt/databáze: " + f.db_path) + miss
    : "⚠ není vybraný projekt panelu (Vozidla → Univerzální projekt pro simulaci)";
}

// ------------------------------------------------------------------ code check per panel (Linky)
async function renderCodeCheck() {
  const box = $("#rCodeCheck");
  if (!box || !$("#rCodeCheckWrap").open) return;
  let r;
  try { r = await api("/api/sim/codes", { direction: sim.dir || null }); }
  catch (e) { box.innerHTML = `<div class="codewarn small">${esc(e.message)}</div>`; return; }
  sim.codeSuggest = r.suggest;
  const n = Object.keys(r.suggest.stops || {}).length + (r.suggest.dest ? 1 : 0);
  $("#rCodeFillInfo").textContent = n ? `${n} návrh(ů) podle názvů` : "žádné nové shody názvů";
  $("#rCodeFill").disabled = !n;
  if (!r.panels.length) { box.innerHTML = `<div class="muted small">Vozidlo nemá panely s databází.</div>`; return; }
  const cell = (c) => {
    if (c.state === "none") return `<td class="muted">–</td>`;
    if (c.state === "na" || c.state === "bad") return `<td class="muted" title="${esc(c.text)}">${c.state === "bad" ? "⚠ " : ""}${esc(c.text)}</td>`;
    const mark = c.state === "ok" ? `<span class="codeok">✓ ${esc(c.key)}</span> ${esc(c.text)}` : `<span class="codewarn">✗ ${esc(c.key)} chybí</span>`;
    const warn = c.state !== "ok" && c.send === "kód" ? " codewarn" : "";
    return `<td>${mark}<div class="small${warn}">posílá se: <b>${c.send}</b></div></td>`;
  };
  const head = r.panels.map((p) => `<th>${esc(p.name)}<div class="muted small">${esc(p.control)}${p.two_line ? " · dvouřádek" : ""} · ${p.codes.dest} cílů, ${p.codes.stops} zast.</div></th>`).join("");
  const rows = [`<tr><td><b>Cíl</b> ${esc(r.dest.name)}<div class="muted small">kód ${esc(r.dest.code || "–")}</div></td>${r.dest.cells.map(cell).join("")}</tr>`]
    .concat(r.stops.filter((s) => s.code).map((s) => `<tr><td>${s.i + 1}. ${esc(s.name)}<div class="muted small">kód ${esc(s.code)}</div></td>${s.cells.map(cell).join("")}</tr>`));
  const none = r.stops.some((s) => s.code) ? "" : `<tr><td colspan="${r.panels.length + 1}" class="muted small">Žádná zastávka směru nemá kód – na panely jde text.</td></tr>`;
  box.innerHTML = `<table class="stops codetab"><thead><tr><th></th>${head}</tr></thead><tbody>${rows.join("")}${none}</tbody></table>`;
}
$("#rCodeCheckWrap").addEventListener("toggle", guard(renderCodeCheck));
$("#rCodeFill").onclick = guard(async () => {
  const sg = sim.codeSuggest || {}, d = dirOf();
  let n = 0;
  if (sg.dest && !d.dest_code) { d.dest_code = sg.dest; n++; }
  for (const [i, c] of Object.entries(sg.stops || {})) { const s = d.stops[+i]; if (s && !s.code) { s.code = c; n++; } }
  if (!n) return;
  renderStops(); $("#rDestCode").value = d.dest_code || "";
  await pushLine();
  toast(`Doplněno ${n} kódů – zkontrolujte tabulku a uložte linku`);
  await renderCodeCheck();
});

// ------------------------------------------------------------------ line: directions, courses, trips
// sim.data = the whole line as edited (line, messages, directions {id: {destination, dest_code, stops}},
// courses {id: [{direction, departure, from, to, destination}]}); sim.line = server summary;
// sim.route = the simulated trip; sim.sel = its selection; sim.dir = the direction shown in the editor.
function setRouteInfo(info) {
  sim.route = info.route; sim.line = info.line; sim.sel = info.selection || {}; sim.data = info.data;
  const dirs = sim.data.directions || {};
  if (!(sim.dir in dirs)) sim.dir = simDirection() || Object.keys(dirs)[0];
  renderLine();
}
function simDirection() {
  const s = sim.sel || {};
  if (s.course) { const t = ((sim.data.courses || {})[s.course] || [])[s.index || 0]; return t ? String(t.direction) : null; }
  return s.direction || (sim.route && sim.route.direction) || Object.keys(sim.data.directions || {})[0];
}
function renderLine() {
  $("#rLine").value = sim.data.line || "";
  renderTrips(); renderDirs(); renderCourses(); renderMsgs();
}
async function applyInfo(info, { courses = false } = {}) {
  sim.route = info.route; sim.line = info.line; sim.sel = info.selection || {};
  renderTrips(); renderMsgButtons(); markSimStops();
  if (courses) renderCourses(); else markSimCourse();
  if (info.state) render(info.state);
}
const pushLine = (opts) => guard(async () => {
  sim.data.line = $("#rLine").value;
  await applyInfo(await api("/api/sim/line/update", { line: sim.data, selection: sim.sel }), opts);
})();
$("#rLine").onchange = () => pushLine();

const selKey = (sel) => sel && sel.course ? `c:${sel.course}:${sel.index || 0}` : sel && sel.direction ? `d:${sel.direction}` : "";
function renderTrips() {
  const l = sim.line;
  const cur = selKey(sim.sel);
  let html = "";
  for (const [c, rows] of Object.entries(l.courses || {}))
    html += `<optgroup label="Kurz ${esc(c)}">` + rows.map((t) => `<option value="c:${esc(c)}:${t.index}" ${cur === `c:${c}:${t.index}` ? "selected" : ""}>
      ${t.index + 1}. ${esc(t.departure || "--:--")} · směr ${esc(t.direction)} · ${esc(t.from)} → ${esc(t.destination)}${t.dest_code ? ` [${esc(t.dest_code)}]` : ""} (${t.stops} zast.${t.full ? "" : ", zkrácený"})</option>`).join("") + "</optgroup>";
  html += `<optgroup label="Celý směr">` + (l.directions || []).map((d) => `<option value="d:${esc(d.id)}" ${cur === `d:${d.id}` || (!cur && l.flat) ? "selected" : ""}>
      směr ${esc(d.id)} · ${esc(d.first)} → ${esc(d.destination)}${d.dest_code ? ` [${esc(d.dest_code)}]` : ""} (${d.stops} zast.)</option>`).join("") + "</optgroup>";
  $("#rTrip").innerHTML = html;
  const t = sim.sel.course ? (l.courses[sim.sel.course] || [])[sim.sel.index || 0] : null;
  $("#rTripNote").hidden = !(t && !t.full);
  $("#rTripNote").textContent = t ? `Zkrácený spoj ${t.from} → ${t.to}: jede po zastávkách směru ${t.direction} (v editoru směru podbarvené).` : "";
}
const selectTrip = guard(async (sel) => {
  const r = await api("/api/sim/trip", sel);
  sim.dir = null; setRouteInfo(r); render(r.state);
});
$("#rTrip").onchange = () => {
  const [k, a, b] = $("#rTrip").value.split(":");
  selectTrip(k === "c" ? { course: a, index: +b } : { direction: a });
};

// ---- directions
const dirOf = () => sim.data.directions[sim.dir];
function freeId(obj, start = 1) { let n = start; while (String(n) in obj) n++; return String(n); }
function renameKey(obj, from, to) { return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k === from ? to : k, v])); }
function eachTrip(fn) { for (const trips of Object.values(sim.data.courses || {})) trips.forEach(fn); }

function renderDirs() {
  const dirs = sim.data.directions || {};
  $("#rDirTabs").innerHTML = Object.entries(dirs).map(([id, d]) =>
    `<button data-d="${esc(id)}" class="${id === sim.dir ? "active" : ""}">${esc(id)}: ${esc(d.destination || "?")}${d.dest_code ? ` [${esc(d.dest_code)}]` : ""}</button>`).join("") +
    `<button data-d="" title="nový směr">+ Směr</button>`;
  $("#rDirTabs").querySelectorAll("button").forEach((b) => b.onclick = () => {
    if (b.dataset.d) { sim.dir = b.dataset.d; renderDirs(); return; }
    const id = freeId(dirs);
    dirs[id] = { destination: "", stops: [{ name: "Nová zastávka" }] };
    sim.dir = id; renderDirs(); pushLine({ courses: true });
  });
  const d = dirOf();
  $("#rDirEdit").hidden = !d;
  if (!d) return;
  $("#rDirId").value = sim.dir; $("#rDest").value = d.destination || ""; $("#rDestCode").value = d.dest_code || ""; $("#rDestShort").value = d.dest_short || "";
  $("#rDirDel").disabled = Object.keys(dirs).length < 2;
  updateDestCodeHint();
  renderStops();
}
$("#rDirId").onchange = () => {
  const old = sim.dir, id = $("#rDirId").value.trim();
  if (!id || id === old) { $("#rDirId").value = old; return; }
  if (id in sim.data.directions) { toast("Směr " + id + " už existuje"); $("#rDirId").value = old; return; }
  sim.data.directions = renameKey(sim.data.directions, old, id);
  eachTrip((t) => { if (String(t.direction) === old) t.direction = id; });
  if (sim.sel.direction === old) sim.sel.direction = id;
  sim.dir = id; renderDirs(); pushLine({ courses: true });
};
$("#rDest").onchange = () => { dirOf().destination = $("#rDest").value; renderDirs(); pushLine({ courses: true }); };
$("#rDestShort").onchange = () => { const d = dirOf(); if ($("#rDestShort").value) d.dest_short = $("#rDestShort").value; else delete d.dest_short; pushLine(); };
$("#rDestCode").onchange = () => { const d = dirOf(); const v = $("#rDestCode").value.trim(); if (v) d.dest_code = v; else delete d.dest_code; updateDestCodeHint(); renderDirs(); pushLine({ courses: true }); };
$("#rDestCode").oninput = updateDestCodeHint;
$("#rDirDel").onclick = () => {
  const id = sim.dir, used = [];
  eachTrip((t) => { if (String(t.direction) === id) used.push(t); });
  if (!confirm(`Smazat směr ${id}?` + (used.length ? ` Smažou se i jeho spoje v kurzech (${used.length}).` : ""))) return;
  delete sim.data.directions[id];
  for (const c of Object.keys(sim.data.courses || {})) sim.data.courses[c] = sim.data.courses[c].filter((t) => String(t.direction) !== id);
  if (simDirection() === id || sim.sel.direction === id) sim.sel = {};
  sim.dir = Object.keys(sim.data.directions)[0];
  renderDirs(); renderCourses(); pushLine({ courses: true });
};
$("#rDirReverse").onclick = () => {
  const d = dirOf(), id = freeId(sim.data.directions);
  const stops = d.stops.map((s) => ({ ...s })).reverse();
  const mins = stops.map((s) => s.minutes).filter((m) => m != null);
  const max = mins.length ? Math.max(...mins) : null;
  stops.forEach((s) => { if (s.minutes != null) s.minutes = max - s.minutes; });
  sim.data.directions[id] = { destination: stops.length ? stops[stops.length - 1].name : "", stops };
  sim.dir = id; renderDirs(); pushLine({ courses: true });
  toast(`Směr ${id} vytvořen – zkontrolujte cíl a zastávky „Přes“`);
};

// the part of the edited direction the simulated trip runs on (row offset or -1)
function simSpan() {
  if (simDirection() !== sim.dir || !sim.route || !sim.route.stops.length) return null;
  const names = dirOf().stops.map((s) => s.name), first = sim.route.stops[0].name;
  const a = names.indexOf(first);
  return a < 0 ? null : [a, a + sim.route.stops.length - 1];
}
function markSimStops() {
  const sp = simSpan();
  $("#rStops").querySelectorAll("tr").forEach((tr) => {
    const i = +tr.dataset.i, on = sp && i >= sp[0] && i <= sp[1];
    tr.classList.toggle("sim", !!on);
    const go = tr.querySelector('[data-a="go"]'); if (go) go.disabled = !on;
  });
}
function renderStops() {
  const r = dirOf();
  guard(renderCodeCheck)();               // the per-panel code check follows the edited direction
  $("#rStops").innerHTML = r.stops.map((s, i) => `<tr data-i="${i}">
    <td class="muted">${i + 1}</td>
    <td><input data-f="name" value="${esc(s.name)}"></td>
    <td><input data-f="short" value="${esc(s.short || "")}" placeholder="–"></td>
    <td><input data-f="zone" value="${esc(s.zone || "")}"></td>
    <td><input data-f="icons" value="${esc((s.icons || []).join(" "))}"></td>
    <td><input type="checkbox" data-f="request" ${s.request ? "checked" : ""}></td>
    <td><input data-f="minutes" type="number" min="0" step="1" value="${s.minutes ?? ""}"></td>
    <td><input type="checkbox" data-f="via" ${s.via ? "checked" : ""}></td>
    <td><input data-f="code" list="simStopCodes" value="${esc(s.code || "")}" placeholder="0001"></td>
    <td class="nowrap"><button data-a="up" title="nahoru">↑</button><button data-a="go" title="simulace: skočit sem">⤷</button><button data-a="del" class="danger">×</button></td></tr>`).join("");
  $("#rStops").querySelectorAll('input[data-f="code"]').forEach((inp) => {
    applyStopCodeHint(inp);
    inp.oninput = () => applyStopCodeHint(inp);
  });
  $("#rStops").querySelectorAll("input").forEach((inp) => inp.onchange = () => {
    const i = +inp.closest("tr").dataset.i, f = inp.dataset.f, s = r.stops[i];
    let courses = false;
    if (f === "request" || f === "via") { if (inp.checked) s[f] = true; else delete s[f]; }
    else if (f === "code" || f === "short") {
      if (inp.value.trim() === "") delete s[f]; else s[f] = inp.value.trim();
      if (f === "code") { applyStopCodeHint(inp); updateCodesDbBanner(); }
    }
    else if (f === "icons") s.icons = inp.value.split(/[\s,]+/).filter(Boolean);
    else if (f === "minutes") { if (inp.value === "") delete s.minutes; else s.minutes = +inp.value; }
    else if (f === "name") {
      const old = s.name; s.name = inp.value; courses = true;
      eachTrip((t) => { if (String(t.direction) !== sim.dir) return; for (const k of ["from", "to"]) if (t[k] === old) t[k] = s.name; });
    } else s[f] = inp.value;
    pushLine({ courses });
  });
  $("#rStops").querySelectorAll("button").forEach((b) => b.onclick = guard(async () => {
    const i = +b.closest("tr").dataset.i;
    if (b.dataset.a === "go") { const sp = simSpan(); if (sp) await ev("goto", { index: i - sp[0], phase: "at_stop" }); return; }
    if (b.dataset.a === "del") {
      const name = r.stops[i].name;
      r.stops.splice(i, 1);
      eachTrip((t) => { if (String(t.direction) !== sim.dir) return; for (const k of ["from", "to"]) if (t[k] === name) delete t[k]; });
    }
    if (b.dataset.a === "up" && i > 0) [r.stops[i - 1], r.stops[i]] = [r.stops[i], r.stops[i - 1]];
    renderStops(); pushLine({ courses: true });
  }));
  updateCodesDbBanner();
  markSimStops();
}
$("#rAddStop").onclick = () => { dirOf().stops.push({ name: "Nová zastávka" }); renderStops(); pushLine({ courses: true }); };

// ---- courses
function stopIndex(stops, ref) {
  if (ref === undefined || ref === null || ref === "") return "";
  if (typeof ref === "number" || /^\d+$/.test(String(ref))) return +ref - 1;
  const i = stops.findIndex((s) => s.name === String(ref));
  return i < 0 ? "" : i;
}
function stopRef(stops, i) {
  if (i === "") return undefined;
  const name = stops[+i].name;
  return stops.filter((s) => s.name === name).length > 1 ? +i + 1 : name;
}
function markSimCourse() {
  $("#rCourses").querySelectorAll(".course").forEach((el) => el.classList.toggle("sim", el.dataset.c === sim.sel.course));
  $("#rCourses").querySelectorAll("tr[data-i]").forEach((tr) => tr.classList.toggle("sim",
    tr.closest(".course").dataset.c === sim.sel.course && +tr.dataset.i === (sim.sel.index || 0)));
}
function renderCourses() {
  const courses = sim.data.courses || {}, dirs = sim.data.directions || {}, sum = sim.line.courses || {};
  $("#rCourses").innerHTML = Object.entries(courses).map(([c, trips]) => `<div class="course" data-c="${esc(c)}">
    <div class="row"><label>Kurz <input data-cf="id" value="${esc(c)}" style="width:5em"></label>
      <span style="flex:1"></span><button data-ca="add">+ Spoj</button><button data-ca="del" class="danger">Smazat kurz</button></div>
    <div class="stopwrap"><table class="stops"><thead><tr><th>#</th><th>Směr</th><th>Odjezd</th><th>Od</th><th>Do</th>
      <th title="vlastní cíl zkráceného spoje (prázdné = automaticky)">Cíl</th><th title="vlastní kód cíle (CIL)">Kód cíle</th><th></th></tr></thead><tbody>
    ${trips.map((t, i) => {
      const d = dirs[t.direction] || { stops: [] }, st = d.stops, s = (sum[c] || [])[i] || {};
      const opts = (ref, empty) => `<option value="">${empty}</option>` + st.map((x, k) =>
        `<option value="${k}" ${stopIndex(st, ref) === k ? "selected" : ""}>${k + 1}. ${esc(x.name)}</option>`).join("");
      return `<tr data-i="${i}"><td class="muted">${i + 1}</td>
        <td><select data-f="direction">${Object.entries(dirs).map(([id, x]) => `<option value="${esc(id)}" title="${esc(x.destination || "")}" ${id === String(t.direction) ? "selected" : ""}>${esc(id)}</option>`).join("")}</select></td>
        <td><input data-f="departure" value="${esc(t.departure || "")}" placeholder="hh:mm" style="width:4.5em"></td>
        <td><select data-f="from">${opts(t.from, "(začátek)")}</select></td>
        <td><select data-f="to">${opts(t.to, "(konec)")}</select></td>
        <td><input data-f="destination" value="${esc(t.destination || "")}" placeholder="${esc(s.destination || "")}" title="${esc(s.destination || "")}" style="width:7em"></td>
        <td><input data-f="dest_code" list="simDestCodes" value="${esc(t.dest_code || "")}" placeholder="${esc(s.dest_code || "")}" style="width:4.8em"></td>
        <td class="nowrap"><button data-a="run" title="simulovat tento spoj">▶</button><button data-a="up" title="nahoru">↑</button><button data-a="del" class="danger">×</button></td></tr>`;
    }).join("")}</tbody></table></div></div>`).join("") || `<p class="muted small">Linka nemá kurzy – simuluje se celý směr.</p>`;
  $("#rCourses").querySelectorAll(".course").forEach((el) => {
    const c = el.dataset.c, trips = courses[c];
    el.querySelector('[data-cf="id"]').onchange = (e) => {
      const id = e.target.value.trim();
      if (!id || id in courses) { e.target.value = c; if (id && id !== c) toast("Kurz " + id + " už existuje"); return; }
      sim.data.courses = renameKey(courses, c, id);
      if (sim.sel.course === c) sim.sel.course = id;
      renderCourses(); pushLine({ courses: true });
    };
    el.querySelector('[data-ca="add"]').onclick = () => {
      const ids = Object.keys(dirs), last = trips[trips.length - 1];
      const dir = last && ids.length === 2 ? ids.find((x) => x !== String(last.direction)) : ids[0];
      trips.push({ direction: dir }); renderCourses(); pushLine({ courses: true });
    };
    el.querySelector('[data-ca="del"]').onclick = () => {
      if (!confirm(`Smazat kurz ${c}?`)) return;
      delete courses[c];
      if (sim.sel.course === c) sim.sel = {};
      renderCourses(); pushLine({ courses: true });
    };
    el.querySelectorAll("tr[data-i]").forEach((tr) => {
      const i = +tr.dataset.i, t = trips[i];
      tr.querySelectorAll("[data-f]").forEach((inp) => inp.onchange = () => {
        const f = inp.dataset.f, st = (dirs[t.direction] || { stops: [] }).stops;
        if (f === "direction") { t.direction = inp.value; delete t.from; delete t.to; }
        else if (f === "from" || f === "to") { const v = stopRef(st, inp.value); if (v === undefined) delete t[f]; else t[f] = v; }
        else if (inp.value === "") delete t[f]; else t[f] = inp.value;
        if (f !== "departure" && f !== "destination") renderCourses();
        pushLine({ courses: f !== "departure" });
      });
      tr.querySelectorAll("button").forEach((b) => b.onclick = () => {
        if (b.dataset.a === "run") { selectTrip({ course: c, index: i }); return; }
        if (b.dataset.a === "del") trips.splice(i, 1);
        if (b.dataset.a === "up" && i > 0) [trips[i - 1], trips[i]] = [trips[i], trips[i - 1]];
        renderCourses(); pushLine({ courses: true });
      });
    });
  });
  markSimCourse();
}
$("#rAddCourse").onclick = () => {
  sim.data.courses = sim.data.courses || {};
  const id = freeId(sim.data.courses);
  sim.data.courses[id] = [{ direction: sim.dir || Object.keys(sim.data.directions)[0] }];
  renderCourses(); pushLine({ courses: true });
};

// ---- messages (whole line)
function renderMsgs() {
  const m = sim.data.messages = sim.data.messages || {};
  $("#rMsgs").innerHTML = Object.entries(m).map(([k, v]) => `<div class="row" data-k="${esc(k)}">
    <input data-f="key" value="${esc(k)}" style="width:7em"><input data-f="text" value="${esc(v)}" style="flex:1"><button class="danger">×</button></div>`).join("");
  $("#rMsgs").querySelectorAll(".row").forEach((row) => {
    const [ik, it] = row.querySelectorAll("input");
    const upd = () => {
      sim.data.messages = Object.fromEntries(Object.entries(sim.data.messages).map(([k, v]) => k === row.dataset.k ? [ik.value, it.value] : [k, v]));
      row.dataset.k = ik.value; pushLine();
    };
    ik.onchange = upd; it.onchange = upd;
    row.querySelector("button").onclick = () => { delete sim.data.messages[row.dataset.k]; renderMsgs(); pushLine(); };
  });
  renderMsgButtons();
}
function renderMsgButtons() {
  $("#simMsgButtons").innerHTML = Object.keys(sim.route.messages || {}).map((k) => `<button data-msg="${esc(k)}">${esc(k)}</button>`).join("");
  $("#simMsgButtons").querySelectorAll("button").forEach((b) => b.onclick = guard(() => ev("message", { key: b.dataset.msg })));
}
$("#rAddMsg").onclick = () => { const m = sim.data.messages = sim.data.messages || {}; let n = 1; while (m["zprava" + n]) n++;
  m["zprava" + n] = "Text mimořádné informace"; renderMsgs(); pushLine(); };

// ---- files
const loadLine = guard(async (p) => {
  if (!p) return;
  sim.dir = null; setRouteInfo(await api("/api/sim/route/load", { path: p })); $("#routePath").value = p; toast("Linka načtena");
  loadSimFiles();
});
$("#jLine").onchange = () => loadLine($("#jLine").value);
if ($("#routeSearch")) $("#routeSearch").oninput = renderRouteList;
if ($("#routeNew")) $("#routeNew").onclick = guard(async () => {
  sim.dir = null;
  setRouteInfo(await api("/api/sim/line/new", { line: "1", destination: "Hlavní nádraží", back_destination: "Centrum" }));
  $("#routePath").value = (sim.projectDir ? sim.projectDir + "/" : "") + "trasy/linka1.yaml";
  sim.routePath = null;
  renderRouteList();
  toast("Nová linka připravena – nezapomeňte uložit");
});
if ($("#routeToSim")) $("#routeToSim").onclick = () => window.dispatchEvent(new CustomEvent("buse:goto", { detail: { module: "jizda" } }));
async function saveLine(toProject) {
  sim.data.line = $("#rLine").value;
  const r = await api("/api/sim/line/save", { path: $("#routePath").value, line: sim.data, selection: sim.sel, to_project: toProject });
  await applyInfo(r, { courses: true });
  $("#routePath").value = r.path || $("#routePath").value;
  toast(r.added_to_project ? `Linka uložena do projektu ${sim.projectName}: ${r.path}` : `Linka uložena: ${r.path || ""}`);
  loadSimFiles();
}
$("#routeSave").onclick = guard(() => saveLine(false));
if ($("#routeDelete")) $("#routeDelete").onclick = guard(async () => {
  const path = sim.routePath || $("#routePath").value;
  if (!path || !(sim.routeItems || []).some((it) => it.path === path)) { toast("Linka není uložená – není co smazat", true); return; }
  const it = sim.routeItems.find((x) => x.path === path);
  if (!confirm(`Smazat linku ${it.line || ""} (${it.summary || path})?\nSoubor ${path} se odstraní` +
               (sim.projectName ? ` a linka se odebere z projektu ${sim.projectName}.` : "."))) return;
  await api("/api/sim/route/delete", { path });
  sim.routePath = null;
  await loadSimFiles();
  toast(`Linka smazána: ${path}`);
});
$("#routeSaveProj").onclick = guard(() => saveLine(true));
$("#rCsvImport").onclick = guard(async () => {
  const d = dirOf();
  const r = await api("/api/sim/route/import-csv", { csv: $("#rCsv").value, line: sim.data.line, destination: d.destination || "" });
  d.stops = r.route.stops;
  if (!d.destination) d.destination = r.route.destination || (d.stops.length ? d.stops[d.stops.length - 1].name : "");
  renderDirs(); pushLine({ courses: true });
  toast(`Zastávky směru ${sim.dir} nahrazeny – nezapomeňte uložit`);
});

// ------------------------------------------------------------------ vehicle editor
const CONTROL = {
  auto: "automaticky (kódy z databáze, jinak text)",
  code: "vždy kódy (z / zC, zD / x)",
  text: "vždy volný text (v / zI, zN)",
};
const STOP_FIELD = { "": "ne", top: "nahoře", bottom: "dole" };
// type of a panel as the server decides it (peripherals/__init__.py: peripheral_type)
function ptype(p) {
  const t = (p.type || "").toUpperCase().replace(/\s/g, "");
  if (sim.ptypes[t]) return t;
  if (p.output === "lcd") return "LCD";
  const pr = (p.profile || "BS120").toUpperCase().replace(/\s/g, "");
  if (pr.startsWith("BS210") || pr.startsWith("BS110")) return "BS210";
  return sim.ptypes[pr] ? pr : "BS120";
}
// vehicle files with named buses: the UI only knows the panel's own output -> copy it into the panel
function inlineBuses(v) {
  const buses = v.buses || {};
  for (const p of v.panels || []) {
    const b = p.bus && buses[p.bus];
    if (b) for (const k of ["output", "port", "address", "device"]) if (b[k] !== undefined) p[k] = b[k];
    delete p.bus;
  }
  delete v.buses;
  for (const p of v.panels || []) if (p.stop_field === true) p.stop_field = "top";
}

function renderVehicle() {
  const v = sim.vehicle;
  inlineBuses(v);
  const opts = (obj, sel) => Object.entries(obj).map(([k, t]) => `<option value="${k}" ${k === sel ? "selected" : ""}>${t}</option>`).join("");
  const panelOutputs = Object.fromEntries(Object.entries(OUTPUTS).filter(([k]) => k !== "lcd"));
  $("#vehPanels").innerHTML = (v.panels || []).map((p, i) => {
    const t = ptype(p), lcd = t === "LCD", ext = t === "BS210", ann = t === "BS200";
    return `<div class="vpanel" data-i="${i}">
    <div class="row"><label class="chk"><input type="checkbox" data-f="enabled" ${p.enabled === false ? "" : "checked"}></label>
      <input data-f="name" value="${esc(p.name || "")}" style="flex:1"><button class="danger" data-a="del">×</button></div>
    <div class="grid2">
      <label>Typ <select data-f="type">${opts(sim.ptypes, t)}</select></label>
      <label>Role <select data-f="role">${opts(ROLES, p.role)}</select></label>
      ${ext ? `<label>Varianta <select data-f="variant">${opts(sim.variants, p.variant || { front: "v1", side: "v2", rear: "v4" }[p.role] || "v1")}</select></label>
        <label>Nácestné zastávky <select data-f="stop_field">${opts(STOP_FIELD, p.stop_field || "")}</select></label>
        <label>Databáze gBUSE0 (.yaml/.hex/.bin, volitelně) <input data-f="database" value="${esc(p.database || "")}" placeholder="bez databáze – originální font gBUSE0"></label>` : ""}
      ${ann ? `<label>Databáze hlásiče (hlaseni/…) <select data-f="database"><option value="">— vyberte —</option>${(sim.annSets || []).map((x) => `<option value="hlaseni/${esc(x.name)}" ${p.database === "hlaseni/" + x.name ? "selected" : ""}>${esc(x.title)}</option>`).join("")}</select></label>` : ""}
      ${!lcd && !ann ? `<label>Ovládání <select data-f="control">${opts(CONTROL, p.control || "auto")}</select></label>` : ""}
      ${!lcd && !ext && !ann ? `<label title="rychlost běžícího textu – změřte na panelu: (šířka textu + šířka pole) sloupců za naměřenou dobu">Posuv [ms/sloupec] <input data-f="scroll_ms" type="number" min="1" max="500" value="${p.scroll_ms ?? ""}" placeholder="podle profilu" style="width:6em"></label>` : ""}
      ${lcd ? "" : `<label>Panel <select data-f="output">${opts(panelOutputs, p.output || "virtual")}</select></label>`}
      ${!lcd && p.output === "serial" ? `<label>Port / adresa <span class="row"><input data-f="port" value="${esc(p.port || "")}" placeholder="auto" style="width:8em"><input data-f="address" type="number" value="${p.address ?? 10}" style="width:4em"></span></label>` : ""}
      ${!lcd && p.output === "esp" ? `<label>ID zařízení ESP <input data-f="device" value="${esc(p.device || "")}"></label>` : ""}
      ${lcd ? `<label>HTTP port / adresa <span class="row"><input data-f="http_port" type="number" min="1024" max="65535" value="${p.http_port ?? 8091}" style="width:6em"><select data-f="host"><option value="127.0.0.1" ${(p.host || "127.0.0.1") === "127.0.0.1" ? "selected" : ""}>jen tento počítač</option><option value="0.0.0.0" ${p.host === "0.0.0.0" ? "selected" : ""}>i z jiných zařízení v síti</option></select></span></label>` : ""}
    </div></div>`;
  }).join("");
  $("#vehPanels").querySelectorAll("[data-f]").forEach((el) => el.onchange = () => {
    const p = v.panels[+el.closest(".vpanel").dataset.i], f = el.dataset.f;
    let val = el.type === "checkbox" ? el.checked : el.type === "number" ? +el.value : el.value;
    if ((f === "database" || f === "stop_field") && !val) { delete p[f]; return; }
    if (f === "scroll_ms" && !el.value) { delete p[f]; return; }
    p[f] = val;
    if (f === "type") {                   // type decides the driver; keep profile in sync for the interior panels
      if (val === "LCD") { p.output = "lcd"; delete p.profile; }
      else {
        if (p.output === "lcd") p.output = "virtual";
        if (val === "BS210") { delete p.profile; if (p.role === "interior") p.role = "front"; }
        else if (val === "BS200") { delete p.profile; p.role = "announcer"; }
        else p.profile = val;
      }
    }
    if (["type", "output", "role"].includes(f)) renderVehicle();
  });
  $("#vehPanels").querySelectorAll("[data-a=del]").forEach((b) => b.onclick = () => { v.panels.splice(+b.closest(".vpanel").dataset.i, 1); renderVehicle(); });
  renderVehicleFormat();
}
$("#vehAdd").onclick = () => {
  sim.vehicle.panels.push({ name: "Nový panel", type: "BS120", role: "interior", profile: "BS120", output: "virtual" });
  renderVehicle();
};
const applyVehicle = guard(async (path) => {
  const r = await api("/api/sim/vehicle/save", { path: path || null, config: sim.vehicle });
  sim.vehicle = r.config; sim.vinfo = r;
  sim.views = {}; $("#simPanels").innerHTML = "";
  renderVehicleFormat();
  toast(path ? "Vozidlo uloženo" : "Nastavení použito");
});
$("#vehApply").onclick = () => applyVehicle();
$("#vehSave").onclick = guard(async () => { await applyVehicle($("#vehPath").value); loadSimFiles(); });
const loadVehicle = guard(async (p) => {
  if (!p) return;
  const r = await api("/api/sim/vehicle/load", { path: p });
  sim.vehicle = r.config; sim.vinfo = r; $("#vehPath").value = p;
  sim.views = {}; $("#simPanels").innerHTML = ""; renderVehicle();
  loadSimFiles();
});
$("#vehLoad").onclick = () => loadVehicle($("#vehSelect").value);
$("#jVeh").onchange = () => loadVehicle($("#jVeh").value);

// ------------------------------------------------------------------ display system (systém zobrazení)
async function loadFormatList() {
  sim.formats = (await api("/api/sim/formats")).formats;
}
function systemOptions(cur, missing) {
  const groups = {};
  for (const f of sim.formats || []) (groups[f.group || ""] = groups[f.group || ""] || []).push(f);
  const opt = (f) => `<option value="${esc(f.name)}" ${f.name === cur ? "selected" : ""}>${esc(f.title)}${f.name === sim.projectSystem ? " (systém projektu)" : ""}</option>`;
  return `<option value="" ${cur ? "" : "selected"}>(výchozí vestavěný)</option>` +
    (missing ? `<option value="${esc(cur)}" selected>${esc(cur)} (nenalezen)</option>` : "") +
    Object.entries(groups).map(([g, fs]) => (g ? `<optgroup label="${esc(g)}">` + fs.map(opt).join("") + "</optgroup>" : fs.map(opt).join(""))).join("");
}
function renderVehicleFormat() {
  if (!sim.vehicle) return;
  const info = sim.vinfo || {}, cur = info.system || "";
  $("#vFormat").innerHTML = systemOptions(cur, info.system_missing);
  $("#jSystem").innerHTML = systemOptions(cur, info.system_missing);
}
// Vozidla: default system stored in the vehicle file (with Uložit)
$("#vFormat").onchange = () => { sim.vehicle.system = $("#vFormat").value; applyVehicle(); };
$("#vFormatEdit").onclick = () => window.dispatchEvent(new CustomEvent("buse:goto", { detail: { module: "formaty", format: $("#vFormat").value } }));
// Jízda: system for this run only (the vehicle file is not changed)
$("#jSystem").onchange = guard(async () => {
  const r = await api("/api/sim/vehicle/system", { name: $("#jSystem").value });
  sim.vehicle = r.config; sim.vinfo = r; renderVehicleFormat();
  toast("Systém zobrazení: " + (r.system_title || "výchozí vestavěný"));
});
window.addEventListener("buse:formats-changed", guard(async () => {
  await loadFormatList();
  if (sim.vehicle) { const r = await api("/api/sim/vehicle"); sim.vinfo = r; renderVehicleFormat(); }
}));

// ------------------------------------------------------------------ database
async function refreshAfterDbChange() {
  const v = await api("/api/sim/vehicle");
  sim.vehicle = v.config; sim.vinfo = v;
  sim.views = {}; $("#simPanels").innerHTML = "";
  renderVehicle();
  await loadSimFiles();
  renderVehicleFormat();              // after loadSimFiles: marks the project's system
  if (typeof loadFiles === "function") await loadFiles();
}
window.addEventListener("buse:project-opened", guard(async (e) => {
  const path = e.detail;
  const f = await api("/api/sim/files");
  if (!path) return;
  if (f.db_path === path) { await loadSimFiles(); return; }      // already open: refresh project info only
  const pr = (f.projects || []).find((p) => p.path === path);
  if (!pr || pr.kind !== "bundle") return;          // single-panel files do not change the simulation
  await api("/api/sim/db/open", { path, apply_vehicle: true });
  await refreshAfterDbChange();
}));
$("#dbBuild").onclick = guard(async () => {
  const r = await api("/api/sim/db/build", {
    base: $("#dbBase").value,
    out: $("#dbOut").value,
    name: $("#dbName").value,
    bundle: $("#dbBundle").checked,
    apply_vehicle: $("#dbApplyVeh").checked,
  });
  toast((r.kind === "bundle" ? "Vícepanelový projekt sestaven: " : "Univerzální databáze sestavena: ") + r.path);
  await refreshAfterDbChange();
});
$("#dbOpen").onclick = guard(async () => {
  const p = $("#dbSelect").value; if (!p) return;
  await api("/api/sim/db/open", { path: p, apply_vehicle: $("#dbApplyVeh").checked });
  toast("Databáze/projekt: " + p);
  await refreshAfterDbChange();
});
$("#dbToLoader").onclick = guard(async () => {
  const f = await api("/api/sim/files");
  if (!f.db_path) { toast("Nejdřív sestavte nebo vyberte databázi", true); return; }
  setProject(await api("/api/project/open", { path: f.db_path }));
  await loadFiles(f.db_path);
  document.querySelector('[data-module="loader"]').click();
  toast("Databáze otevřena – klikněte „Nahrát projekt do panelu“");
});

// ------------------------------------------------------------------ control
async function ev(type, extra = {}) {
  render(await api("/api/sim/event", { type, ...extra }));
  if (type === "next_trip") setRouteInfo(await api("/api/sim/route"));
}
$$("#tab-jizda [data-ev]").forEach((b) => b.onclick = guard(() => ev(b.dataset.ev)));
$("#simMsgSend").onclick = guard(() => ev("message", { text: $("#simMsgText").value }));
$("#simStart").onclick = guard(async () => render(await api("/api/sim/start", {})));
$("#simStop").onclick = guard(async () => render(await api("/api/sim/stop", {})));
document.addEventListener("keydown", (e) => {
  if (!sim.active || sim.page !== "jizda" || ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
  const map = { " ": "next", ArrowRight: "next", ArrowLeft: "prev", a: "arrive", d: "depart", Escape: "clear_message" };
  const k = map[e.key];
  if (k) { e.preventDefault(); guard(() => ev(k))(); }
  if (e.key === "m") { const first = Object.keys(sim.route.messages || {})[0]; if (first) guard(() => ev("message", { key: first }))(); }
});

// ------------------------------------------------------------------ hlášení (announcements)
const ann = { seq: null, audio: null };
async function loadAnnounce() {
  sim.annSets = (await api("/api/sim/announce")).sets || [];
}
function playAnnounce(a) {
  // a new announcement replaces the one still playing; what was announced before the page loaded is not replayed
  if (!a || !a.seq || a.seq === ann.seq) return;
  const first = ann.seq === null;
  ann.seq = a.seq;
  if (first) return;                     // loadAnnounce has not run yet – the first state seen is the old one
  const files = a.files || [];
  $("#jAnnText").hidden = false;
  $("#jAnnText").textContent = (files.length ? "🔊 " : "🔇 ") + (a.text || "") +
    ((a.telegrams || []).length ? `  ·  IBIS: ${a.telegrams.join("  ")}` : "") + (files.length && a.output ? `  ·  ${a.output}` : "");
  if (ann.audio) { ann.audio.onended = null; ann.audio.pause(); }
  if (!files.length || !$("#jAnnPlay").checked) return;
  let i = 0;
  const next = () => {                    // the announcer plays the composed sequence one sound after another
    if (i >= files.length) return;
    ann.audio = new Audio(`/api/sim/announce/file?set=${encodeURIComponent(a.set)}&file=${encodeURIComponent(files[i++])}`);
    ann.audio.onended = next;
    ann.audio.play().catch(() => toast("Prohlížeč nepovolil přehrání zvuku – klikněte do stránky a zkuste znovu", true));
  };
  next();
}

const PHASES = { idle: "nezahájeno", at_stop: "v zastávce", driving: "na trase", ended: "konečná" };
function render(s) {
  for (const p of s.panels || []) if (p.kind === "announcer" || p.type === "announcer") playAnnounce(p.announce);
  const e = s.engine;
  $("#simStatus").innerHTML = e ? `<b>${esc(PHASES[e.phase] || e.phase)}</b> · ${e.phase === "driving" ? "příští: " : "zastávka: "}
    <b>${esc(e.stop || "–")}</b>${e.stop_code ? ` <span class="pill">x${esc(e.stop_code)}</span>` : ""} · linka ${esc(e.line)} → ${esc(e.destination)}${e.dest_code ? ` <span class="pill">z${esc(e.dest_code)}</span>` : ""}
    ${e.course ? ` · kurz ${esc(e.course)}, spoj ${e.trip + 1}${e.departure ? " (" + esc(e.departure) + ")" : ""}` : e.direction ? ` · směr ${esc(e.direction)}` : ""}
    ${e.message ? ` · <span class="warn">mimořádnost: ${esc(e.message)}</span>` : ""}
    · odesílání na panely: <b>${s.running ? "běží" : "zastaveno"}</b>`
    : `<span class="warn"><b>Není vybraná databáze panelu.</b> V sekci Vozidla v kartě „Univerzální databáze panelu“ klikněte
       na „Sestavit“ (nebo vyberte existující a „Použít existující“). Pak se zobrazí panely vozidla.</span>`;
  for (const p of s.panels || []) {
    let box = sim.views[p.name];
    if (!box) {
      const el = document.createElement("div"); el.className = "simpanel";
      el.innerHTML = `<div class="row"><b>${esc(p.name)}</b><span class="muted small"></span></div><canvas width="1080" height="70"></canvas>`;
      $("#simPanels").append(el);
      box = sim.views[p.name] = { el, view: new LedView(el.querySelector("canvas")) };
    }
    const info = [ROLES[p.role] || p.role, p.kind === "lcd" ? null : p.profile,
                  p.control && p.control !== "auto" ? p.control : null,
                  OUTPUTS[p.kind] || p.kind].filter(Boolean);
    if (p.frame) info.push("režim: " + p.frame.mode_title);
    if (p.frame && p.frame.mirror) info.push("náhled podle odeslaných povelů");
    if (!p.frame && p.kind !== "virtual" && p.kind !== "lcd") info.push("zatím nic neodesláno – spusťte ▶ Start");
    if (p.kind === "esp") info.push(p.connected ? "připojeno" : "NEPŘIPOJENO");
    if (p.kind === "lcd") {
      let a = box.el.querySelector("a.lcdlink");
      if (!a) { a = document.createElement("a"); a.className = "lcdlink"; a.target = "_blank"; box.el.append(a); }
      a.href = p.url; a.textContent = "Otevřít LCD panel: " + p.url;
    }
    if (p.announce && p.announce.text) info.push((p.announce.files && p.announce.files.length ? "🔊 " : "🔇 ") + p.announce.text
      + ((p.announce.telegrams || []).length ? " · IBIS: " + p.announce.telegrams.join("  ") : ""));
    if (p.note) info.push(p.note);
    if (p.error) info.push("⚠ " + p.error);
    box.el.querySelector(".muted").textContent = info.join(" · ");
    const cv = box.el.querySelector("canvas");
    cv.hidden = !p.frame;
    if (p.frame) box.view.show(p.frame, p.frame.geometry);
  }
  renderStopStrip(e);
  const log = s.log || [];
  const pre = $("#simLog"), atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 4;
  pre.textContent = log.join("\n");
  if (atEnd) pre.scrollTop = pre.scrollHeight;
  $("#commLast").textContent = log.length ? log[log.length - 1] : "";
}
function renderStopStrip(e) {
  const stops = (sim.route && sim.route.stops) || [], key = stops.map((x) => x.name).join("|");
  const box = $("#simStops");
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    box.innerHTML = stops.map((x, i) => `<button data-i="${i}" class="${x.via ? "via" : ""}">${i + 1}. ${esc(x.name)}</button>`).join("");
    box.querySelectorAll("button").forEach((b) => b.onclick = guard(() => ev("goto", { index: +b.dataset.i, phase: "at_stop" })));
  }
  const pos = e ? e.pos : -1, ended = e && e.phase === "ended";
  box.querySelectorAll("button").forEach((b) => {
    const i = +b.dataset.i;
    b.classList.toggle("cur", !!e && e.phase !== "idle" && i === pos);
    b.classList.toggle("done", !!e && e.phase !== "idle" && (i < pos || ended));
  });
}
$("#commToggle").onclick = () => {
  const c = $("#comm"); c.classList.toggle("open");
  $("#commArrow").textContent = c.classList.contains("open") ? "▼" : "▲";
  if (c.classList.contains("open")) $("#simLog").scrollTop = $("#simLog").scrollHeight;
};

async function poll() {
  if (!sim.active) return;
  try { render(await api("/api/sim/state")); } catch (e) { /* server busy */ }
  sim.polling = setTimeout(poll, 400);
}

export async function activateSim(on, page) {
  sim.active = on; sim.page = page;
  clearTimeout(sim.polling);
  if (!on) return;
  if (!sim.route) {
    sim.profiles = (await api("/api/profiles")).profiles;
    const ri = await api("/api/sim/route");
    const vi = await api("/api/sim/vehicle");
    sim.vehicle = vi.config; sim.vinfo = vi;
    await loadFormatList();
    const d = await api("/api/sim/defaults");
    sim.defaultSeqs = d.sequences;
    sim.ptypes = d.peripherals.types; sim.variants = d.peripherals.variants;
    const ic = await api("/api/icons");
    $("#iconNames").textContent = ic.icons.map((i) => i.name).join(", ");
    setRouteInfo(ri); renderVehicle();
  }
  await loadSimFiles();
  poll();
}
