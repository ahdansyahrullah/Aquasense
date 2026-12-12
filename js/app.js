// =====================================================================
// AquaSense - Logika dashboard
// =====================================================================
const $ = id => document.getElementById(id);
const LS = {
  get(key, fallback) { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { console.warn("localStorage penuh/terblokir", e); } }
};
const L = Quality.LEVELS, P = Quality.PARAMS;
const KEYS = ["tds", "turbidity", "temperature"];
const COLORS = { tds: "#3477f6", turbidity: "#17a9c8", temperature: "#eea14b" };
const ICONS = { tds: ["blue", "◈"], turbidity: ["cyan", "≋"], temperature: ["orange", "♨"] };
const MAX_HISTORY = 2000, PAGE_SIZE = 50;

const defaults = { mode: "simulation", endpoint: "http://192.168.1.100/data", interval: 3000, scenario: "bersih", avgCount: 5, sound: false, browserNotif: false, theme: "light" };
const state = {
  settings: Object.assign({}, defaults, LS.get("aquasenseSettings", {})),
  profile: normalizeProfile(LS.get("aquasenseProfile", null)),
  readings: LS.get("aquasenseHistory", []),
  samples: LS.get("aquasenseSamples", []),
  alerts: LS.get("aquasenseAlerts", []),
  latest: null, latestEval: null, prevLevel: null, prevErrors: "",
  ok: 0, fail: 0, failStreak: 0, offlineNotified: false,
  metric: "tds", range: 60, hover: null, historyPage: 0, unread: 0, timer: null, ticking: false
};

function normalizeProfile(p) {
  const base = Quality.clone(Quality.PRESETS.permenkes);
  if (!p) return base;
  const ok = a => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
  return Object.assign(base, {
    id: p.id || "custom", name: p.name || "Kustom",
    tds: ok(p.tds) ? p.tds : base.tds, turbidity: ok(p.turbidity) ? p.turbidity : base.turbidity,
    tempDev: ok(p.tempDev) ? p.tempDev : base.tempDev,
    refTemp: Number.isFinite(p.refTemp) ? p.refTemp : base.refTemp,
    useAirTemp: p.useAirTemp !== undefined ? !!p.useAirTemp : base.useAirTemp
  });
}

// ---------- utilitas ----------
const fmtTime = d => new Date(d).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const fmtDate = d => new Date(d).toLocaleString("id-ID", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const fmt = (key, v) => Number.isFinite(Number(v)) ? Number(v).toFixed(P[key].decimals) : "—";
const setText = (id, v) => { const el = $(id); if (el) el.textContent = v; };
const esc = v => String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const badge = (level, extra = "") => `<span class="level-badge lv-${level} ${extra}">${L[level] ? L[level].label : "-"}</span>`;
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const sd = a => a.length > 1 ? Math.sqrt(a.reduce((s, v) => s + (v - mean(a)) ** 2, 0) / (a.length - 1)) : 0;
function fmtUptime(s) { if (!Number.isFinite(s)) return "—"; const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${h} j ${m} m` : m ? `${m} m ${Math.floor(s % 60)} d` : `${Math.floor(s)} d`; }
function rssiText(r) { if (!Number.isFinite(r)) return "—"; const q = r >= -55 ? "sangat baik" : r >= -67 ? "baik" : r >= -75 ? "cukup" : "lemah"; return `${r} dBm (${q})`; }
function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2600); }
function saveSettings() { LS.set("aquasenseSettings", state.settings); }
function persistHistory() { LS.set("aquasenseHistory", state.readings.slice(-500)); }

// ---------- kartu parameter (dibuat sekali) ----------
function buildMetricCards() {
  $("metricGrid").innerHTML = KEYS.map(k => `
    <article class="metric-card" id="card-${k}">
      <div class="metric-top"><span class="metric-icon ${ICONS[k][0]}">${ICONS[k][1]}</span><span class="level-badge" data-badge>-</span></div>
      <div class="metric-name">${P[k].full}</div>
      <div class="metric-value"><strong data-value>--</strong><span>${k === "turbidity" ? "NTU*" : P[k].unit}</span><em class="delta" data-delta></em></div>
      <div class="zone-bar" data-zone><span class="z sangat"></span><span class="z layak"></span><span class="z masih"></span><span class="z tidak"></span><i class="marker" data-marker></i></div>
      <div class="zone-labels" data-zlabels></div>
      <canvas class="spark" data-spark></canvas>
      <p class="metric-advice" data-advice>Menunggu data sensor.</p>
    </article>`).join("");
}

function zoneScale(key) {
  const b = key === "temperature" ? state.profile.tempDev : state.profile[key];
  return { b, max: b[2] * 1.6 };
}
function renderZoneLabels() {
  KEYS.forEach(k => {
    const { b, max } = zoneScale(k);
    const card = $("card-" + k);
    const segs = [b[0], b[1] - b[0], b[2] - b[1], max - b[2]];
    card.querySelectorAll(".z").forEach((z, i) => z.style.flex = segs[i]);
    const pre = k === "temperature" ? "±" : "";
    card.querySelector("[data-zlabels]").innerHTML = `<span>0</span>` + b.map(v => `<span style="left:${v / max * 100}%">${pre}${v}</span>`).join("");
  });
}

// ---------- render pembacaan ----------
function renderReading(r, ev) {
  const prof = state.profile;
  const prev = state.readings.length > 1 ? state.readings[state.readings.length - 2] : null;
  KEYS.forEach(k => {
    const p = ev.params[k], card = $("card-" + k);
    card.querySelector("[data-value]").textContent = fmt(k, r[k]);
    card.querySelector("[data-badge]").outerHTML = badge(p.level).replace("level-badge", "level-badge").replace("<span ", "<span data-badge ");
    card.className = "metric-card lvl-" + p.level;
    const { max } = zoneScale(k);
    const m = k === "temperature" ? p.deviation : p.value;
    card.querySelector("[data-marker]").style.left = Math.min(Math.max(m / max * 100, 0), 100) + "%";
    const d = prev ? Number(r[k]) - Number(prev[k]) : 0;
    const de = card.querySelector("[data-delta]");
    de.textContent = prev && Math.abs(d) >= Math.pow(10, -P[k].decimals) ? `${d > 0 ? "▲" : "▼"} ${Math.abs(d).toFixed(P[k].decimals)}` : "";
    let adv = Quality.advice(k, p, prof);
    if (k === "temperature" && p.level !== "error") adv = `Δ ${p.deviation.toFixed(1)} °C dari suhu acuan ${ev.ref.value.toFixed(1)} °C. ` + adv;
    card.querySelector("[data-advice]").textContent = adv;
    Charts.sparkline(card.querySelector("[data-spark]"), state.readings.slice(-30).map(x => Number(x[k])).filter(Number.isFinite), COLORS[k]);

    // halaman monitoring & analisis
    $("monBadge-" + k).outerHTML = badge(p.level).replace("<span ", `<span id="monBadge-${k}" `);
    const a = $("adv-" + k);
    a.querySelector(".level-badge").outerHTML = badge(p.level);
    a.querySelector(".analysis-reading").textContent = `${fmt(k, r[k])} ${P[k].unit}`;
    a.querySelector(".advice").textContent = adv;
    a.className = "panel analysis-card lvl-" + p.level;
  });

  // verdict
  const lv = L[ev.level];
  const card = $("verdictCard");
  card.style.setProperty("--lv", lv.color); card.style.setProperty("--lv-soft", lv.soft);
  card.dataset.level = ev.level;
  setText("verdictLabel", lv.label);
  setText("scoreValue", ev.score == null ? "—" : Math.round(ev.score));
  const C = 2 * Math.PI * 84;
  $("gaugeFill").style.strokeDasharray = `${C * (ev.score || 0) / 100} ${C}`;
  setText("verdictSummary", ev.errors.length ? ev.errors.map(e => e.msg).join(" ") : Quality.summary(ev));
  document.querySelectorAll("#levelScale span").forEach(s => s.classList.toggle("on", s.dataset.level === ev.level));
  $("verdictChips").innerHTML = KEYS.map(k => {
    const p = ev.params[k];
    return `<span class="chip lv-${p.level}"><b>${P[k].name}</b> ${p.score == null ? "—" : Math.round(p.score)}</span>`;
  }).join("");
  setText("refTempText", `${ev.ref.value.toFixed(1)} °C (${ev.ref.from === "sensor" ? "sensor udara" : "manual"})`);

  // nilai lain
  setText("monitorTds", fmt("tds", r.tds)); setText("monitorTurbidity", fmt("turbidity", r.turbidity)); setText("monitorTemp", fmt("temperature", r.temperature));
  setText("rawTds", Number.isFinite(r.tds_voltage) ? r.tds_voltage.toFixed(3) + " V" : "—");
  setText("rawTurbidity", Number.isFinite(r.turbidity_voltage) ? r.turbidity_voltage.toFixed(3) + " V" : "—");
  setText("devTemp", Number.isFinite(ev.params.temperature.deviation) ? `${ev.params.temperature.deviation.toFixed(1)} °C` : "—");
  setText("lastUpdate", fmtTime(r.timestamp)); setText("timeDetail", fmtDate(r.timestamp));
  setText("sourceDetail", r.source === "ESP32" ? "ESP32 melalui HTTP API" : "Simulasi JavaScript");
  setText("rssiDetail", rssiText(r.rssi)); setText("espRssi", Number.isFinite(r.rssi) ? r.rssi + " dBm" : "—");
  setText("fwDetail", r.firmware || (r.source === "ESP32" ? "—" : "simulasi"));
  setText("kpiUptime", fmtUptime(r.uptime));
  const lat = SensorSource.getLatency(); setText("kpiLatency", lat == null ? "—" : lat + " ms");
  setText("kpiSuccess", `${Math.round(state.ok / Math.max(state.ok + state.fail, 1) * 100)}%`);

  const errSet = new Set(ev.errors.map(e => e.param));
  KEYS.forEach(k => {
    const msg = errSet.has(k) ? ev.errors.find(e => e.param === k).msg : (r.source === "ESP32" ? "Data diterima" : "Data simulasi");
    setText(k === "temperature" ? "tempDevice" : k + "Device", msg);
    $(k + "State").className = "dot-state " + (errSet.has(k) ? "bad" : "good");
  });

  renderStability(); renderCapture(); updateChart();
}

// ---------- kestabilan ----------
function stability(n = 5) {
  const last = state.readings.slice(-n);
  if (last.length < Math.min(n, 3)) return null;
  const res = {};
  const lim = { tds: v => Math.max(5, v * 0.03), turbidity: v => Math.max(0.15, v * 0.05), temperature: () => 0.3 };
  KEYS.forEach(k => {
    const a = last.map(x => Number(x[k])).filter(Number.isFinite);
    const range = a.length ? Math.max(...a) - Math.min(...a) : Infinity;
    res[k] = { range, stable: range <= lim[k](Math.abs(mean(a))) };
  });
  res.all = KEYS.every(k => res[k].stable);
  return res;
}
function renderStability() {
  const s = stability();
  const pills = [$("stabilityPill"), $("captureStab")];
  pills.forEach(p => {
    p.classList.toggle("stable", !!(s && s.all)); p.classList.toggle("unstable", !!(s && !s.all));
    p.querySelector("span").textContent = !s ? "Mengumpulkan data" : s.all ? "Pembacaan stabil" : "Belum stabil";
  });
  const label = (k, unit, d) => !s ? "—" : `${s[k].stable ? "Stabil" : "Berubah"} (rentang ${s[k].range.toFixed(d)} ${unit})`;
  setText("stabTds", label("tds", "ppm", 0)); setText("stabTurbidity", label("turbidity", "NTU", 2)); setText("stabTemp", label("temperature", "°C", 1));
}

// ---------- grafik ----------
function chartBands(key) {
  const b = key === "temperature" ? null : state.profile[key];
  if (key === "temperature") {
    const ref = state.latestEval ? state.latestEval.ref.value : state.profile.refTemp;
    const d = state.profile.tempDev;
    return [
      { from: ref - d[0], to: ref + d[0], color: L.sangat.color },
      { from: ref + d[2], to: ref + d[2] * 3, color: L.tidak.color, line: ref + d[2], label: `Batas +${d[2]} °C` },
      { from: ref - d[2] * 3, to: ref - d[2], color: L.tidak.color, line: ref - d[2], label: `Batas −${d[2]} °C` }
    ];
  }
  return [
    { from: 0, to: b[0], color: L.sangat.color },
    { from: b[0], to: b[1], color: L.layak.color },
    { from: b[1], to: b[2], color: L.masih.color },
    { from: b[2], to: b[2] * 10, color: L.tidak.color, line: b[2], label: `Batas ${b[2]} ${P[key].unit}` }
  ];
}
function chartData() {
  const data = state.range ? state.readings.slice(-state.range) : state.readings;
  return data.filter(r => Number.isFinite(Number(r[state.metric])));
}
function updateChart() {
  const k = state.metric, data = chartData();
  const vals = data.map(r => Number(r[k]));
  setText("chartCurrent", state.latest ? fmt(k, state.latest[k]) : "--");
  setText("chartUnit", P[k].unit);
  setText("chartStats", vals.length ? `min ${Math.min(...vals).toFixed(P[k].decimals)} · rata-rata ${mean(vals).toFixed(P[k].decimals)} · maks ${Math.max(...vals).toFixed(P[k].decimals)}` : "min – · rata-rata – · maks –");
  Charts.trend($("trendChart"), { values: vals, times: data.map(r => r.timestamp), color: COLORS[k], bands: chartBands(k), decimals: P[k].decimals, unit: P[k].unit, floorZero: k !== "temperature", hoverIndex: state.hover });
  Charts.scoreBars($("scoreChart"), state.readings.slice(-80).map(r => ({ level: r.level, score: r.score })), L);
}

// ---------- tabel ----------
function scoreCell(r) { return r.score == null ? "—" : Math.round(r.score); }
function renderTables() {
  const recent = state.readings.slice(-5).reverse();
  $("recentRows").innerHTML = recent.map(r => `<tr><td>${fmtTime(r.timestamp)}</td><td>${fmt("tds", r.tds)} ppm</td><td>${fmt("turbidity", r.turbidity)} NTU</td><td>${fmt("temperature", r.temperature)} °C</td><td><b>${scoreCell(r)}</b></td><td>${badge(r.level || "error")}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">Belum ada data.</td></tr>`;
  renderHistory();
  renderAnalysis();
}
function renderHistory() {
  const f = $("historyFilter").value;
  const all = state.readings.map((r, i) => ({ r, no: i + 1 })).reverse().filter(x => f === "all" || x.r.level === f);
  const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  state.historyPage = Math.min(state.historyPage, pages - 1);
  const rows = all.slice(state.historyPage * PAGE_SIZE, (state.historyPage + 1) * PAGE_SIZE);
  $("historyRows").innerHTML = rows.map(({ r, no }) => `<tr><td>${no}</td><td>${fmtDate(r.timestamp)}</td><td>${fmt("tds", r.tds)}</td><td>${fmt("turbidity", r.turbidity)}</td><td>${fmt("temperature", r.temperature)}</td><td><b>${scoreCell(r)}</b></td><td>${badge(r.level || "error")}</td><td><span class="source-chip">${r.source}</span></td></tr>`).join("") || `<tr><td colspan="8" class="empty">Belum ada data.</td></tr>`;
  setText("historyCount", `${state.readings.length} data tersimpan${f !== "all" ? ` · ${all.length} sesuai filter` : ""}`);
  $("historyPager").innerHTML = pages > 1 ? `<button ${state.historyPage === 0 ? "disabled" : ""} data-p="-1">‹ Sebelumnya</button><span>Halaman ${state.historyPage + 1} / ${pages}</span><button ${state.historyPage >= pages - 1 ? "disabled" : ""} data-p="1">Berikutnya ›</button>` : "";
}

function renderStandard() {
  const p = state.profile;
  setText("profileName", p.name); setText("profileDesc", `Profil aktif: ${p.name}`);
  const row = (k, b, pre, unit, strictLast) => `<tr><td><b>${P[k].name}</b><br><small>${unit}</small></td>
      <td>${pre}≤ ${b[0]}</td><td>${pre}${b[0]} – ${b[1]}</td><td>${pre}${b[1]} – ${strictLast ? "&lt;" : "≤"} ${b[2]}</td><td>${pre}${strictLast ? "≥" : "&gt;"} ${b[2]}</td><td><b>${strictLast ? "&lt;" : "±"} ${b[2]}</b></td></tr>`;
  $("standardRows").innerHTML =
    row("tds", p.tds, "", "mg/L (ppm)", true) +
    row("turbidity", p.turbidity, "", "NTU", true) +
    row("temperature", p.tempDev, "Δ ", "selisih °C dari suhu udara", false);
  $("standardList").innerHTML = [
    ["tds", `&lt; ${p.tds[2]} mg/L`, "Zat padat terlarut"],
    ["turbidity", `&lt; ${p.turbidity[2]} NTU`, "Tingkat kekeruhan"],
    ["temperature", `udara ± ${p.tempDev[2]} °C`, "Selisih terhadap suhu udara"]
  ].map(([k, v, d]) => `<div class="std-item"><span class="metric-icon ${ICONS[k][0]}">${ICONS[k][1]}</span><div><b>${P[k].name}</b><small>${d}</small></div><strong>${v}</strong></div>`).join("");
  renderZoneLabels();
}

function renderAnalysis() {
  const rs = state.readings;
  setText("distCount", `${rs.length} pembacaan`);
  const order = ["sangat", "layak", "masih", "tidak", "error"];
  const counts = Object.fromEntries(order.map(k => [k, rs.filter(r => r.level === k).length]));
  $("distBar").innerHTML = rs.length ? order.filter(k => counts[k]).map(k => `<span style="flex:${counts[k]};background:${L[k].color}" title="${L[k].label}"></span>`).join("") : `<span class="empty-bar"></span>`;
  $("distList").innerHTML = order.map(k => `<div><i style="background:${L[k].color}"></i>${L[k].label}<b>${counts[k]}</b><small>${rs.length ? (counts[k] / rs.length * 100).toFixed(0) : 0}%</small></div>`).join("");
  const lim = { tds: `< ${state.profile.tds[2]}`, turbidity: `< ${state.profile.turbidity[2]}`, temperature: `udara ± ${state.profile.tempDev[2]}` };
  $("statRows").innerHTML = KEYS.map(k => {
    const a = rs.map(r => Number(r[k])).filter(Number.isFinite);
    const c = v => fmt(k, v);
    return `<tr><td><b>${P[k].name}</b> <small>${P[k].unit}</small></td><td>${a.length ? c(Math.min(...a)) : "—"}</td><td>${a.length ? c(mean(a)) : "—"}</td><td>${a.length ? c(Math.max(...a)) : "—"}</td><td>${lim[k]}</td></tr>`;
  }).join("");
  $("scoreLegend").innerHTML = order.map(k => `<span><i style="background:${L[k].color}"></i>${L[k].label}</span>`).join("");
}

// ---------- sampel ----------
function captureWindow() {
  const n = Number(state.settings.avgCount) || 5;
  const win = state.readings.slice(-n).filter(r => r.level !== "error");
  if (!win.length) return null;
  const avg = {}, dev = {};
  [...KEYS, "air_temperature"].forEach(k => {
    const a = win.map(r => Number(r[k])).filter(Number.isFinite);
    avg[k] = a.length ? mean(a) : NaN; dev[k] = a.length ? sd(a) : NaN;
  });
  const ev = Quality.evaluate(avg, state.profile);
  return { avg, dev, n: win.length, ev, source: win[win.length - 1].source };
}
function renderCapture() {
  const c = captureWindow();
  setText("captureDesc", `Rata-rata dari ${state.settings.avgCount} pembacaan terakhir`);
  if (!c) { $("saveSample").disabled = true; return; }
  setText("captureTds", fmt("tds", c.avg.tds)); setText("captureTurbidity", fmt("turbidity", c.avg.turbidity)); setText("captureTemp", fmt("temperature", c.avg.temperature));
  $("captureVerdict").querySelector(".level-badge").outerHTML = badge(c.ev.level);
  setText("captureScore", c.ev.score == null ? "Skor —" : `Skor ${Math.round(c.ev.score)}`);
  $("saveSample").disabled = false;
  setText("captureHint", `${c.n} pembacaan valid · terakhir ${fmtTime(state.latest.timestamp)} · ${c.source}`);
  $("sampleSourceBadge").textContent = c.source;
  $("sampleSourceBadge").className = "status-badge " + (c.source === "ESP32" ? "success" : "warning");
}
function saveCurrentSample() {
  const c = captureWindow(); if (!c) return;
  const name = $("sampleName").value.trim();
  if (!name) { toast("Masukkan nama sampel terlebih dahulu."); $("sampleName").focus(); return; }
  const s = stability(Number(state.settings.avgCount) || 5);
  if (s && !s.all && !confirm("Pembacaan belum stabil. Tetap simpan hasil sampel?")) return;
  state.samples.push({
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`, name, location: $("sampleLocation").value.trim(),
    tds: c.avg.tds, turbidity: c.avg.turbidity, temperature: c.avg.temperature, refTemp: c.ev.ref.value,
    sd: { tds: c.dev.tds, turbidity: c.dev.turbidity, temperature: c.dev.temperature }, n: c.n,
    level: c.ev.level, score: c.ev.score, profile: state.profile.name,
    timestamp: new Date().toISOString(), source: c.source
  });
  LS.set("aquasenseSamples", state.samples); renderSamples();
  $("sampleName").value = "";
  toast(`Sampel "${name}" disimpan: ${L[c.ev.level].label}`);
}
function sampleEval(s) {
  if (s.level) return { level: s.level, score: s.score };
  const ev = Quality.evaluate(s, state.profile); return { level: ev.level, score: ev.score }; // data lama v1
}
function renderSamples() {
  const rows = $("sampleRows");
  const pm = (k, s) => `${fmt(k, s[k])}${s.sd && Number.isFinite(s.sd[k]) && s.n > 1 ? `<small class="sd"> ± ${Number(s.sd[k]).toFixed(P[k].decimals)}</small>` : ""}`;
  rows.innerHTML = state.samples.length ? [...state.samples].reverse().map(s => {
    const e = sampleEval(s);
    return `<tr>
      <td><strong>${esc(s.name)}</strong>${s.location ? `<br><small>${esc(s.location)}</small>` : ""}<br><span class="source-chip">${s.source}${s.n ? ` · n=${s.n}` : ""}</span></td>
      <td>${fmtDate(s.timestamp)}</td><td>${pm("tds", s)}</td><td>${pm("turbidity", s)}</td><td>${pm("temperature", s)}</td>
      <td><b>${e.score == null ? "—" : Math.round(e.score)}</b></td><td>${badge(e.level)}</td>
      <td class="no-print"><button class="delete-sample" data-delete="${s.id}">Hapus</button></td></tr>`;
  }).join("") : `<tr><td colspan="8" class="empty">Belum ada sampel. Simpan pembacaan pertama untuk memulai perbandingan.</td></tr>`;
  const cnt = {}; state.samples.forEach(s => { const l = sampleEval(s).level; cnt[l] = (cnt[l] || 0) + 1; });
  setText("sampleCount", state.samples.length ? `${state.samples.length} sampel · ` + Object.entries(cnt).map(([k, v]) => `${v} ${L[k].label}`).join(", ") : "Belum ada sampel tersimpan");
}

// ---------- notifikasi ----------
function beep() {
  try {
    const ac = beep.ac || (beep.ac = new (window.AudioContext || window.webkitAudioContext)());
    [0, 0.22].forEach(t => {
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(ac.destination);
      g.gain.setValueAtTime(0.0001, ac.currentTime + t); g.gain.exponentialRampToValueAtTime(0.2, ac.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + t + 0.18);
      o.start(ac.currentTime + t); o.stop(ac.currentTime + t + 0.2);
    });
  } catch { }
}
function pushAlert(type, title, msg) {
  state.alerts.unshift({ type, title, msg, time: new Date().toISOString() });
  state.alerts = state.alerts.slice(0, 200); LS.set("aquasenseAlerts", state.alerts);
  if (!document.querySelector("#page-alerts.active")) state.unread++;
  renderAlerts();
  if (type === "danger") {
    if (state.settings.sound) beep();
    if (state.settings.browserNotif && "Notification" in window && Notification.permission === "granted") {
      try { new Notification("AquaSense: " + title, { body: msg }); } catch { }
    }
  }
}
function renderAlerts() {
  const icon = { danger: "!", warn: "▲", ok: "✓", info: "i" };
  $("alertList").innerHTML = state.alerts.map(a => `<li class="al-${a.type}"><span class="al-icon">${icon[a.type]}</span><div><b>${esc(a.title)}</b><p>${esc(a.msg)}</p></div><time>${fmtDate(a.time)}</time></li>`).join("") || `<li class="empty">Belum ada kejadian.</li>`;
  setText("alertSummary", state.alerts.length ? `${state.alerts.length} kejadian tercatat` : "Belum ada kejadian");
  $("alertCount").hidden = !state.unread; setText("alertCount", state.unread > 99 ? "99+" : state.unread);
}
function checkAlerts(ev) {
  const errKey = ev.errors.map(e => e.msg).join("|");
  if (errKey && errKey !== state.prevErrors) pushAlert("danger", "Sensor bermasalah", ev.errors.map(e => e.msg).join(" "));
  state.prevErrors = errKey;
  if (ev.level === "error" || state.prevLevel === ev.level) { if (ev.level !== "error") state.prevLevel = ev.level; return; }
  if (state.prevLevel && state.prevLevel !== "error") {
    const worse = L[ev.level].rank < L[state.prevLevel].rank;
    const type = ev.level === "tidak" ? "danger" : worse ? "warn" : "ok";
    pushAlert(type, `Kelayakan berubah: ${L[state.prevLevel].label} → ${L[ev.level].label}`, `Skor ${Math.round(ev.score)}. ${Quality.summary(ev)}`);
  } else if (!state.prevLevel && ev.level === "tidak") {
    pushAlert("danger", "Air Tidak Layak", Quality.summary(ev));
  }
  state.prevLevel = ev.level;
}

// ---------- koneksi ----------
function setConnection(kind, message) {
  // kind: sim | online | offline
  const pill = $("connectionPill"); pill.className = "connection-pill " + kind;
  setText("connectionText", message);
  const txt = { sim: "SIMULASI", online: "ONLINE", offline: "OFFLINE" }[kind];
  const cls = { sim: "warning", online: "success", offline: "danger" }[kind];
  ["espBadge", "settingsBadge"].forEach(id => { $(id).textContent = txt; $(id).className = "status-badge " + cls; });
  setText("settingsConnection", message);
  $("miniDot").className = "pulse-dot " + kind;
  setText("miniTitle", kind === "sim" ? "Mode simulasi" : kind === "online" ? "ESP32 terhubung" : "ESP32 terputus");
  setText("miniSub", kind === "sim" ? SensorSource.SCENARIOS[state.settings.scenario].label : SensorSource.getEndpoint());
  $("simBanner").hidden = kind !== "sim";
  setText("scenarioName", SensorSource.SCENARIOS[state.settings.scenario].label);
}

async function tick() {
  if (state.ticking) return; state.ticking = true;
  try {
    const reading = await SensorSource.read();
    const ev = Quality.evaluate(reading, state.profile);
    reading.level = ev.level; reading.score = ev.score;
    state.ok++; state.failStreak = 0;
    if (state.offlineNotified) { pushAlert("ok", "Koneksi pulih", "ESP32 kembali mengirim data."); state.offlineNotified = false; }
    state.readings.push(reading);
    if (state.readings.length > MAX_HISTORY) state.readings.splice(0, state.readings.length - MAX_HISTORY);
    state.latest = reading; state.latestEval = ev;
    if (state.ok % 5 === 1) persistHistory();
    setConnection(reading.source === "ESP32" ? "online" : "sim", reading.source === "ESP32" ? "ESP32 TERHUBUNG" : "SIMULASI AKTIF");
    renderReading(reading, ev); renderTables(); checkAlerts(ev);
  } catch (err) {
    state.fail++; state.failStreak++;
    setConnection("offline", "ESP32 TIDAK TERHUBUNG");
    setText("espStatus", err.message);
    setText("kpiSuccess", `${Math.round(state.ok / Math.max(state.ok + state.fail, 1) * 100)}%`);
    if (state.failStreak === 3 && !state.offlineNotified) { pushAlert("warn", "ESP32 tidak merespons", err.message); state.offlineNotified = true; }
    console.error("Gagal membaca sensor:", err);
  } finally { state.ticking = false; }
  if (state.latest) setText("espStatus", state.failStreak ? $("espStatus").textContent : (state.latest.source === "ESP32" ? `Terhubung · ${state.latest.device || "ESP32"}` : "Belum terhubung (simulasi)"));
}
function restartPolling() {
  clearTimeout(state.timer);
  const loop = async () => { await tick(); state.timer = setTimeout(loop, SensorSource.getInterval()); };
  loop();
  setText("intervalDetail", `${SensorSource.getInterval() / 1000} detik`);
  setText("endpointDetail", SensorSource.getMode() === "device" ? SensorSource.getEndpoint() : "—");
}

// ---------- ekspor ----------
function downloadCsv(rows, filename) {
  const csv = "﻿" + rows.map(row => row.map(v => `"${String(v ?? "").replaceAll('"', '""')}"`).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- pengaturan ----------
function loadSettingsUI() {
  const s = state.settings, p = state.profile;
  $("scenarioSelect").innerHTML = Object.entries(SensorSource.SCENARIOS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join("");
  $("scenarioSelect").value = s.scenario; $("apiUrl").value = s.endpoint; $("pollInterval").value = s.interval; $("avgCount").value = s.avgCount;
  $("soundAlert").checked = s.sound; $("browserAlert").checked = s.browserNotif;
  ["tds", "turbidity", "tempDev"].forEach(k => p[k].forEach((v, i) => $(`th-${k}-${i}`).value = v));
  $("refTemp").value = p.refTemp; $("useAirTemp").checked = p.useAirTemp;
  document.querySelectorAll(".mode-button").forEach(b => b.classList.toggle("active", b.dataset.mode === s.mode));
  $("apiSettings").classList.toggle("visible", s.mode === "device");
  $("scenarioSettings").hidden = s.mode !== "simulation";
}
function applyTheme() {
  document.documentElement.dataset.theme = state.settings.theme;
  $("themeToggle").textContent = state.settings.theme === "dark" ? "☀" : "☾";
  document.querySelector('meta[name="theme-color"]').content = state.settings.theme === "dark" ? "#0e1626" : "#f5f8fc";
  if (state.latest) updateChart();
}
function reevaluateHistory() {
  state.readings.forEach(r => { const e = Quality.evaluate(r, state.profile); r.level = e.level; r.score = e.score; });
  persistHistory();
}

function showPage(name) {
  document.querySelectorAll(".page").forEach(p => p.classList.toggle("active", p.id === `page-${name}`));
  document.querySelectorAll(".nav-item").forEach(b => b.classList.toggle("active", b.dataset.page === name));
  const titles = { overview: "Overview", monitoring: "Monitoring Sensor", history: "Riwayat Pengukuran", samples: "Pengujian Sampel", analysis: "Kelayakan Air", alerts: "Notifikasi", settings: "Pengaturan Sistem" };
  setText("pageTitle", titles[name] || "Overview");
  $("sidebar").classList.remove("open"); $("scrim").classList.remove("show");
  if (name === "alerts") { state.unread = 0; renderAlerts(); }
  if (state.latest) { requestAnimationFrame(() => { updateChart(); KEYS.forEach(k => Charts.sparkline($("card-" + k).querySelector("[data-spark]"), state.readings.slice(-30).map(x => Number(x[k])).filter(Number.isFinite), COLORS[k])); }); }
  window.scrollTo({ top: 0 });
}

// ---------- event ----------
function bindEvents() {
  document.querySelectorAll(".nav-item").forEach(b => b.addEventListener("click", () => showPage(b.dataset.page)));
  document.addEventListener("click", e => { const g = e.target.closest("[data-goto]"); if (g) showPage(g.dataset.goto); });
  $("menuToggle").addEventListener("click", () => { $("sidebar").classList.toggle("open"); $("scrim").classList.toggle("show"); });
  $("scrim").addEventListener("click", () => { $("sidebar").classList.remove("open"); $("scrim").classList.remove("show"); });
  $("themeToggle").addEventListener("click", () => { state.settings.theme = state.settings.theme === "dark" ? "light" : "dark"; saveSettings(); applyTheme(); });

  $("chartMetric").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; state.metric = b.dataset.metric; $("chartMetric").querySelectorAll("button").forEach(x => x.classList.toggle("active", x === b)); state.hover = null; updateChart(); });
  $("chartRange").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; state.range = Number(b.dataset.range); $("chartRange").querySelectorAll("button").forEach(x => x.classList.toggle("active", x === b)); state.hover = null; updateChart(); });
  const cv = $("trendChart");
  cv.addEventListener("mousemove", e => {
    const c = cv._chart; if (!c) return;
    const x = e.clientX - cv.getBoundingClientRect().left;
    const i = Math.round((x - c.pad.l) / ((c.w - c.pad.l - c.pad.r) / Math.max(c.values.length - 1, 1)));
    const idx = Math.max(0, Math.min(c.values.length - 1, i));
    if (idx !== state.hover) { state.hover = idx; updateChart(); }
  });
  cv.addEventListener("mouseleave", () => { state.hover = null; updateChart(); });

  document.querySelectorAll(".mode-button").forEach(b => b.addEventListener("click", () => {
    state.settings.mode = b.dataset.mode; saveSettings();
    SensorSource.setMode(b.dataset.mode === "device" ? "device" : "simulation");
    state.failStreak = 0; state.offlineNotified = false; state.prevLevel = null;
    loadSettingsUI(); restartPolling();
    toast(b.dataset.mode === "device" ? "Mode ESP32 aktif" : "Mode simulasi aktif");
  }));
  $("scenarioSelect").addEventListener("change", e => { state.settings.scenario = e.target.value; SensorSource.setScenario(e.target.value); saveSettings(); setConnection("sim", "SIMULASI AKTIF"); toast("Skenario: " + SensorSource.SCENARIOS[e.target.value].label); });
  $("saveApi").addEventListener("click", () => {
    const v = $("apiUrl").value.trim();
    if (!/^https?:\/\//i.test(v)) { toast("URL tidak valid. Contoh: http://192.168.1.100/data"); return; }
    state.settings.endpoint = v; saveSettings(); SensorSource.setEndpoint(v); toast("Endpoint disimpan"); restartPolling();
  });
  $("testApi").addEventListener("click", async () => {
    const url = $("apiUrl").value.trim(); const out = $("apiResult");
    out.className = "helper-text"; out.textContent = "Menguji koneksi…";
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 4000); const t0 = performance.now();
    try {
      const res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
      const json = await res.json();
      out.className = "helper-text ok"; out.textContent = `✓ Berhasil (${Math.round(performance.now() - t0)} ms): ${JSON.stringify(json).slice(0, 160)}`;
    } catch (e) {
      out.className = "helper-text err";
      out.textContent = `✗ Gagal: ${e.name === "AbortError" ? "timeout" : e.message}. Pastikan satu jaringan Wi-Fi, IP benar, dan firmware mengirim header CORS.` + (location.protocol === "https:" ? " Halaman ini HTTPS sehingga request http:// ke ESP32 diblokir (mixed content)." : "");
    } finally { clearTimeout(t); }
  });
  $("pollInterval").addEventListener("change", e => { state.settings.interval = Number(e.target.value); saveSettings(); SensorSource.setInterval(e.target.value); restartPolling(); });
  $("avgCount").addEventListener("change", e => { state.settings.avgCount = Number(e.target.value); saveSettings(); renderCapture(); });
  $("soundAlert").addEventListener("change", e => { state.settings.sound = e.target.checked; saveSettings(); if (e.target.checked) beep(); });
  const askNotif = async () => {
    if (!("Notification" in window)) { toast("Browser tidak mendukung notifikasi"); return false; }
    const p = await Notification.requestPermission();
    if (p !== "granted") { toast("Izin notifikasi ditolak"); return false; }
    state.settings.browserNotif = true; saveSettings(); $("browserAlert").checked = true; toast("Notifikasi browser aktif"); return true;
  };
  $("browserAlert").addEventListener("change", async e => { if (e.target.checked) { if (!await askNotif()) e.target.checked = false; } else { state.settings.browserNotif = false; saveSettings(); } });
  $("enableNotif").addEventListener("click", askNotif);
  $("clearAlerts").addEventListener("click", () => { state.alerts = []; LS.set("aquasenseAlerts", []); renderAlerts(); });

  $("saveProfile").addEventListener("click", () => {
    const read = k => [0, 1, 2].map(i => Number($(`th-${k}-${i}`).value));
    const p = { tds: read("tds"), turbidity: read("turbidity"), tempDev: read("tempDev") };
    for (const [k, a] of Object.entries(p)) {
      if (!a.every(v => Number.isFinite(v) && v > 0) || !(a[0] < a[1] && a[1] < a[2])) { toast(`Batas ${k} harus angka > 0 dan berurutan naik`); return; }
    }
    const ref = Number($("refTemp").value);
    if (!Number.isFinite(ref)) { toast("Suhu acuan tidak valid"); return; }
    const preset = Quality.PRESETS.permenkes;
    const same = ["tds", "turbidity", "tempDev"].every(k => p[k].every((v, i) => v === preset[k][i]));
    state.profile = normalizeProfile({ ...p, refTemp: ref, useAirTemp: $("useAirTemp").checked, id: same ? "permenkes" : "custom", name: same ? preset.name : "Kustom (diubah pengguna)" });
    LS.set("aquasenseProfile", state.profile); reevaluateHistory(); afterProfileChange(); toast("Batas kelayakan disimpan");
  });
  $("resetProfile").addEventListener("click", () => {
    state.profile = Quality.clone(Quality.PRESETS.permenkes); LS.set("aquasenseProfile", state.profile);
    reevaluateHistory(); loadSettingsUI(); afterProfileChange(); toast("Dikembalikan ke Permenkes 2/2023");
  });
  $("resetData").addEventListener("click", () => {
    if (!confirm("Hapus seluruh riwayat pengukuran?")) return;
    state.readings = []; persistHistory(); renderTables(); updateChart();
  });
  $("historyFilter").addEventListener("change", () => { state.historyPage = 0; renderHistory(); });
  $("historyPager").addEventListener("click", e => { const b = e.target.closest("button[data-p]"); if (!b) return; state.historyPage += Number(b.dataset.p); renderHistory(); });
  $("downloadCsv").addEventListener("click", () => downloadCsv(
    [["timestamp", "tds_ppm", "turbidity_ntu", "temperature_c", "air_temperature_c", "skor", "kelayakan", "sumber"],
    ...state.readings.map(r => [r.timestamp, r.tds, r.turbidity, r.temperature, Number.isFinite(r.air_temperature) ? r.air_temperature : "", r.score ?? "", L[r.level]?.label ?? "", r.source])], "aquasense-riwayat.csv"));
  $("saveSample").addEventListener("click", saveCurrentSample);
  $("sampleName").addEventListener("keydown", e => { if (e.key === "Enter") saveCurrentSample(); });
  $("sampleRows").addEventListener("click", e => {
    const b = e.target.closest("[data-delete]"); if (!b) return;
    state.samples = state.samples.filter(s => s.id !== b.dataset.delete); LS.set("aquasenseSamples", state.samples); renderSamples();
  });
  $("downloadSamples").addEventListener("click", () => downloadCsv(
    [["sampel", "lokasi", "timestamp", "n_pembacaan", "tds_mg_L", "sd_tds", "turbidity_NTU", "sd_turbidity", "temperature_C", "sd_temperature", "suhu_acuan_C", "skor", "kelayakan", "profil", "sumber"],
    ...state.samples.map(s => { const e = sampleEval(s); return [s.name, s.location || "", s.timestamp, s.n || 1, s.tds, s.sd?.tds ?? "", s.turbidity, s.sd?.turbidity ?? "", s.temperature, s.sd?.temperature ?? "", s.refTemp ?? "", e.score ?? "", L[e.level].label, s.profile || state.profile.name, s.source]; })], "aquasense-hasil-sampel.csv"));
  $("clearSamples").addEventListener("click", () => {
    if (!state.samples.length || !confirm("Hapus seluruh sampel yang tersimpan di browser ini?")) return;
    state.samples = []; LS.set("aquasenseSamples", []); renderSamples();
  });
  $("printReport").addEventListener("click", () => {
    if (!state.samples.length) { toast("Belum ada sampel untuk dicetak"); return; }
    document.body.dataset.printTitle = `Laporan Uji Kelayakan Air – AquaSense · ${fmtDate(new Date())} · Profil: ${state.profile.name}`;
    showPage("samples"); setTimeout(() => window.print(), 100);
  });

  let rz; window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (state.latest) renderReading(state.latest, state.latestEval); else updateChart(); }, 120); });
  window.addEventListener("beforeunload", persistHistory);
}
function afterProfileChange() {
  renderStandard(); renderSamples(); renderTables(); state.prevLevel = null;
  if (state.latest) { state.latestEval = Quality.evaluate(state.latest, state.profile); renderReading(state.latest, state.latestEval); }
}
function updateDate() { setText("currentDate", new Date().toLocaleDateString("id-ID", { weekday: "short", day: "2-digit", month: "short", year: "numeric" })); }

// ---------- start ----------
(function init() {
  buildMetricCards();
  SensorSource.setMode(state.settings.mode === "device" ? "device" : "simulation");
  SensorSource.setEndpoint(state.settings.endpoint);
  SensorSource.setInterval(state.settings.interval);
  SensorSource.setScenario(state.settings.scenario in SensorSource.SCENARIOS ? state.settings.scenario : "bersih");
  // Data riwayat dari versi lama belum punya kategori
  state.readings.forEach(r => { if (!r.level) { const e = Quality.evaluate(r, state.profile); r.level = e.level; r.score = e.score; } });
  loadSettingsUI(); applyTheme(); renderStandard(); renderSamples(); renderAlerts(); renderTables(); bindEvents(); updateDate();
  setInterval(updateDate, 60000);
  restartPolling();
})();
