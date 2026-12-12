// =====================================================================
// AquaSense - Lapisan sumber data (Simulasi / ESP32 HTTP)
// =====================================================================
const SensorSource = (() => {
  let mode = "simulation";
  let endpoint = "http://192.168.1.100/data";
  let interval = 3000;
  let timeoutMs = 2500;
  let scenario = "bersih";
  let lastLatency = null;

  // Target nilai tiap skenario simulasi (untuk demo semua kategori)
  const SCENARIOS = {
    bersih:  { label: "Air bersih (Sangat Layak)",   tds: 95,  turbidity: 0.45, temperature: 28.2 },
    pdam:    { label: "Air PDAM (Layak)",            tds: 190, turbidity: 1.5,  temperature: 29.3 },
    sumur:   { label: "Air sumur (Masih Layak)",     tds: 275, turbidity: 2.55, temperature: 30.4 },
    keruh:   { label: "Air keruh/tercemar (Tidak Layak)", tds: 520, turbidity: 9.5, temperature: 32.5 },
    dinamis: { label: "Dinamis (berubah-ubah)",      tds: 180, turbidity: 1.6,  temperature: 28.8 }
  };
  const sim = { tds: 95, turbidity: 0.45, temperature: 28.2, air: 28, t0: Date.now() };

  function approach(cur, target, rate, noise) {
    return cur + (target - cur) * rate + (Math.random() - 0.5) * noise;
  }

  function simulatedReading() {
    let target = SCENARIOS[scenario] || SCENARIOS.bersih;
    if (scenario === "dinamis") {
      const ph = (Date.now() - sim.t0) / 1000 / 40; // siklus ±4 menit
      const w = (Math.sin(ph) + 1) / 2;
      target = { tds: 80 + w * 300, turbidity: 0.3 + w * 3.6, temperature: 28 + w * 3.8 };
    }
    sim.tds = Math.max(0, approach(sim.tds, target.tds, 0.25, target.tds * 0.03));
    sim.turbidity = Math.max(0, approach(sim.turbidity, target.turbidity, 0.25, Math.max(0.05, target.turbidity * 0.05)));
    sim.temperature = approach(sim.temperature, target.temperature, 0.2, 0.12);
    sim.air = approach(sim.air, 28, 0.1, 0.05);
    lastLatency = Math.round(15 + Math.random() * 25);
    return {
      tds: Math.round(sim.tds),
      turbidity: +sim.turbidity.toFixed(2),
      temperature: +sim.temperature.toFixed(1),
      air_temperature: +sim.air.toFixed(1),
      tds_voltage: +(sim.tds / 500).toFixed(3),
      turbidity_voltage: +(2.9 - sim.turbidity * 0.05).toFixed(3),
      rssi: -48 - Math.round(Math.random() * 8),
      uptime: Math.round((Date.now() - sim.t0) / 1000),
      timestamp: new Date().toISOString(),
      source: "SIMULASI"
    };
  }

  // Ambil angka dari beberapa kemungkinan nama field firmware
  function pick(raw, names) {
    for (const n of names) if (raw[n] !== undefined && raw[n] !== null && raw[n] !== "") return Number(raw[n]);
    return NaN;
  }

  async function read() {
    if (mode === "simulation") return simulatedReading();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const t0 = performance.now();
    let response;
    try {
      response = await fetch(endpoint, { cache: "no-store", signal: ctrl.signal });
    } catch (e) {
      throw new Error(e.name === "AbortError" ? `Timeout ${timeoutMs} ms – ESP32 tidak merespons` : "Tidak dapat menjangkau ESP32 (cek IP, Wi-Fi, CORS)");
    } finally { clearTimeout(timer); }
    lastLatency = Math.round(performance.now() - t0);
    if (!response.ok) throw new Error(`HTTP ${response.status} dari ESP32`);
    const raw = await response.json();
    // Sesuaikan nama field di sini jika format JSON firmware berbeda.
    const reading = {
      tds: pick(raw, ["tds", "TDS", "tds_ppm"]),
      turbidity: pick(raw, ["turbidity", "ntu", "kekeruhan"]),
      temperature: pick(raw, ["temperature", "temp", "suhu"]),
      air_temperature: pick(raw, ["air_temperature", "airTemp", "suhu_udara"]),
      tds_voltage: pick(raw, ["tds_voltage"]),
      turbidity_voltage: pick(raw, ["turbidity_voltage"]),
      rssi: pick(raw, ["rssi"]),
      uptime: pick(raw, ["uptime"]),
      device: raw.device || "ESP32",
      firmware: raw.firmware || null,
      errors: Array.isArray(raw.errors) ? raw.errors : [],
      // ESP32 tanpa RTC biasanya tidak punya jam akurat -> pakai jam browser
      timestamp: (raw.timestamp && !isNaN(Date.parse(raw.timestamp))) ? raw.timestamp : new Date().toISOString(),
      source: "ESP32"
    };
    if (![reading.tds, reading.turbidity, reading.temperature].some(Number.isFinite)) {
      throw new Error("Format JSON tidak dikenali. Wajib ada field tds, turbidity, temperature.");
    }
    return reading;
  }

  return {
    read, SCENARIOS,
    setMode(v) { mode = v; }, getMode() { return mode; },
    setEndpoint(v) { endpoint = v; }, getEndpoint() { return endpoint; },
    setInterval(v) { interval = Number(v); }, getInterval() { return interval; },
    setScenario(v) { scenario = v; }, getScenario() { return scenario; },
    getLatency() { return lastLatency; }
  };
})();
