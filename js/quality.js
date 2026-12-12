// =====================================================================
// AquaSense - Mesin Penilaian Kelayakan Air
// ---------------------------------------------------------------------
// Batas minimal kelayakan mengacu pada Permenkes RI No. 2 Tahun 2023
// (parameter fisik air minum & air keperluan higiene sanitasi):
//   - TDS        : < 300 mg/L
//   - Kekeruhan  : < 3 NTU
//   - Suhu       : suhu udara ± 3 °C
// Pembagian tingkat di dalam batas tersebut (Sangat Layak / Layak /
// Masih Layak) adalah rancangan sistem ini dan dapat diubah di
// menu Pengaturan.
// =====================================================================
const Quality = (() => {
  const LEVELS = {
    sangat: { key: "sangat", label: "Sangat Layak", rank: 3, color: "#0e9f6e", soft: "#e3f7ef", min: 85, max: 100 },
    layak:  { key: "layak",  label: "Layak",        rank: 2, color: "#2672e8", soft: "#e6efff", min: 70, max: 84 },
    masih:  { key: "masih",  label: "Masih Layak",  rank: 1, color: "#dc8a0e", soft: "#fff3dc", min: 55, max: 69 },
    tidak:  { key: "tidak",  label: "Tidak Layak",  rank: 0, color: "#e0463c", soft: "#fde8e6", min: 0,  max: 54 },
    error:  { key: "error",  label: "Sensor Bermasalah", rank: -1, color: "#7b879b", soft: "#eef1f5", min: 0, max: 0 }
  };

  // Batas atas setiap tingkat: [sangat layak, layak, masih layak(=batas minimal)]
  const PRESETS = {
    permenkes: {
      id: "permenkes",
      name: "Air Minum & Higiene Sanitasi (Permenkes 2/2023)",
      tds: [150, 250, 300],
      turbidity: [1, 2, 3],
      tempDev: [1, 2, 3],
      refTemp: 28,
      useAirTemp: true,
      weights: { tds: 0.4, turbidity: 0.4, temperature: 0.2 }
    }
  };

  const PARAMS = {
    tds:         { name: "TDS", full: "Total Dissolved Solids", unit: "ppm", decimals: 0, strict: true },
    turbidity:   { name: "Kekeruhan", full: "Turbidity", unit: "NTU", decimals: 2, strict: true },
    temperature: { name: "Suhu", full: "Suhu Air", unit: "°C", decimals: 1, strict: false }
  };

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function levelFor(v, [a, b, c], strict) {
    if (v <= a) return "sangat";
    if (v <= b) return "layak";
    if (strict ? v < c : v <= c) return "masih";
    return "tidak";
  }

  // Skor 0-100 yang berjalan mulus di setiap tingkat
  function scoreFor(v, [a, b, c], level) {
    let s;
    if (v <= a) s = 100 - 15 * (a > 0 ? v / a : 0);
    else if (v <= b) s = 85 - 15 * ((v - a) / (b - a || 1));
    else if (v <= c) s = 70 - 15 * ((v - b) / (c - b || 1));
    else s = 55 - 55 * ((v - c) / (c || 1));
    const L = LEVELS[level];
    return Math.max(L.min, Math.min(L.max, Math.round(s)));
  }

  // Deteksi pembacaan tidak wajar (sensor lepas / belum dikalibrasi)
  function validate(r) {
    const errors = [];
    const t = Number(r.temperature), tds = Number(r.tds), turb = Number(r.turbidity);
    if (!Number.isFinite(t) || t === -127 || t <= -55) errors.push({ param: "temperature", msg: "DS18B20 tidak terbaca (kabel/pull-up 4,7 kΩ)." });
    else if (t === 85) errors.push({ param: "temperature", msg: "DS18B20 mengirim 85 °C (nilai awal saat reset), pembacaan belum valid." });
    else if (t < -5 || t > 70) errors.push({ param: "temperature", msg: `Suhu ${t} °C di luar rentang wajar.` });
    if (!Number.isFinite(tds) || tds < 0) errors.push({ param: "tds", msg: "Nilai TDS tidak valid. Periksa probe dan kabel sensor TDS." });
    else if (tds > 5000) errors.push({ param: "tds", msg: `TDS ${tds} ppm di luar jangkauan sensor.` });
    if (!Number.isFinite(turb) || turb < 0) errors.push({ param: "turbidity", msg: "Nilai kekeruhan negatif/tidak valid. Lakukan kalibrasi ulang sensor turbidity." });
    else if (turb > 4000) errors.push({ param: "turbidity", msg: `Kekeruhan ${turb} NTU di luar jangkauan sensor.` });
    if (Array.isArray(r.errors)) r.errors.forEach(msg => errors.push({ param: "device", msg: String(msg) }));
    return errors;
  }

  function referenceTemp(reading, profile) {
    const air = Number(reading.air_temperature);
    if (profile.useAirTemp && Number.isFinite(air) && air > -20 && air < 60) return { value: air, from: "sensor" };
    return { value: Number(profile.refTemp), from: "manual" };
  }

  function evaluate(reading, profile) {
    const errors = validate(reading);
    const bad = new Set(errors.map(e => e.param));
    const ref = referenceTemp(reading, profile);
    const out = { params: {}, errors, ref };

    const tds = Number(reading.tds);
    const turb = Number(reading.turbidity);
    const temp = Number(reading.temperature);
    const dev = Math.abs(temp - ref.value);

    const make = (key, value, measure, bounds) => {
      if (bad.has(key)) return { key, value, level: "error", score: null };
      const level = levelFor(measure, bounds, PARAMS[key].strict);
      return { key, value, measure, level, score: scoreFor(measure, bounds, level) };
    };
    out.params.tds = make("tds", tds, tds, profile.tds);
    out.params.turbidity = make("turbidity", turb, turb, profile.turbidity);
    out.params.temperature = make("temperature", temp, dev, profile.tempDev);
    out.params.temperature.deviation = dev;

    const list = Object.values(out.params);
    if (list.some(p => p.level === "error") || bad.has("device")) {
      out.level = "error"; out.score = null;
    } else {
      const w = profile.weights;
      const avg = list.reduce((s, p) => s + p.score * w[p.key], 0) / (w.tds + w.turbidity + w.temperature);
      const worst = list.reduce((m, p) => LEVELS[p.level].rank < LEVELS[m].rank ? p.level : m, "sangat");
      const L = LEVELS[worst];
      out.level = worst;
      out.score = Math.max(L.min, Math.min(L.max, Math.round(avg)));
      out.limiting = list.filter(p => p.level === worst).map(p => p.key);
    }
    return out;
  }

  // Penjelasan & rekomendasi tindakan per parameter
  function advice(key, p, profile) {
    const max = key === "temperature" ? profile.tempDev[2] : profile[key][2];
    if (p.level === "error") return "Pembacaan sensor tidak valid. Periksa sambungan dan kalibrasi.";
    if (key === "tds") {
      const extra = p.value < 50 ? " TDS sangat rendah: air hampir tanpa mineral (umum pada air RO/destilasi), rasanya bisa hambar." : "";
      return {
        sangat: "Kandungan zat padat terlarut rendah. Air jernih secara kimiawi-fisik." + extra,
        layak: "Kandungan zat terlarut normal dan masih jauh di bawah batas.",
        masih: `Mendekati batas ${max} mg/L. Pantau sumber air dan pertimbangkan filter karbon/RO.`,
        tidak: `Melebihi batas ${max} mg/L. Kadar garam/mineral/logam terlarut tinggi. Gunakan filtrasi Reverse Osmosis dan lakukan uji kimia laboratorium.`
      }[p.level];
    }
    if (key === "turbidity") {
      return {
        sangat: "Air sangat jernih, hampir tanpa partikel tersuspensi.",
        layak: "Air jernih dengan sedikit partikel tersuspensi.",
        masih: `Mendekati batas ${max} NTU. Endapkan air atau gunakan filter sedimen.`,
        tidak: `Air keruh (≥ ${max} NTU). Lakukan pengendapan, filtrasi pasir/sedimen, dan periksa sumber pencemar (lumpur, karat, limbah).`
      }[p.level];
    }
    return {
      sangat: "Suhu air hampir sama dengan suhu udara.",
      layak: "Selisih suhu air dengan suhu udara kecil.",
      masih: `Selisih suhu mendekati batas ±${max} °C. Periksa paparan panas pada wadah/pipa.`,
      tidak: `Selisih suhu > ±${max} °C dari suhu udara. Dapat menandakan sumber panas, reaksi kimia, atau kontaminasi.`
    }[p.level];
  }

  function summary(ev) {
    if (ev.level === "error") return "Satu atau lebih sensor memberikan pembacaan tidak valid, sehingga kelayakan belum dapat dinilai.";
    const names = (ev.limiting || []).map(k => PARAMS[k].name).join(" & ");
    return {
      sangat: "Seluruh parameter fisik berada jauh di bawah batas baku mutu.",
      layak: `Seluruh parameter memenuhi baku mutu. Parameter penentu: ${names}.`,
      masih: `Masih memenuhi baku mutu, tetapi ${names} mendekati batas maksimum.`,
      tidak: `${names} melewati batas minimal kelayakan. Air tidak disarankan digunakan sebelum diolah.`
    }[ev.level];
  }

  return { LEVELS, PRESETS, PARAMS, evaluate, advice, summary, validate, clone };
})();
