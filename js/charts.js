// =====================================================================
// AquaSense - Grafik canvas tanpa library (bisa berjalan offline)
// =====================================================================
const Charts = (() => {
  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  function setup(canvas, height) {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(rect.width, 50);
    canvas.width = w * dpr; canvas.height = height * dpr;
    canvas.style.height = height + "px";
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, height);
    return { ctx, w, h: height };
  }

  // Grafik tren dengan zona kelayakan dan tooltip
  function trend(canvas, opt) {
    const { values, times, color, bands = [], decimals = 1, unit = "" } = opt;
    const { ctx, w, h } = setup(canvas, 250);
    const pad = { l: 46, r: 14, t: 14, b: 26 };
    const grid = css("--grid") || "#edf1f6", muted = css("--muted") || "#7b879b";
    ctx.font = "10px 'DM Sans', system-ui, sans-serif";
    if (!values.length) {
      ctx.fillStyle = muted; ctx.textAlign = "center";
      ctx.fillText("Menunggu data sensor…", w / 2, h / 2); canvas._chart = null; return;
    }
    let min = Math.min(...values), max = Math.max(...values);
    bands.forEach(b => { if (Number.isFinite(b.line)) { max = Math.max(max, b.line * 1.05); } });
    if (opt.floorZero) min = Math.min(min, 0);
    const spread = Math.max(max - min, Math.abs(max) * 0.1, 0.5);
    const low = opt.floorZero ? Math.max(0, min - spread * 0.1) : min - spread * 0.2;
    const high = max + spread * 0.15;
    const X = i => pad.l + i * (w - pad.l - pad.r) / Math.max(values.length - 1, 1);
    const Y = v => pad.t + (high - v) / (high - low) * (h - pad.t - pad.b);

    // Zona kelayakan
    bands.forEach(b => {
      const top = Y(Math.min(b.to ?? high, high)), bottom = Y(Math.max(b.from ?? low, low));
      if (bottom <= pad.t || top >= h - pad.b) return;
      ctx.fillStyle = b.color + "14";
      ctx.fillRect(pad.l, Math.max(top, pad.t), w - pad.l - pad.r, Math.min(bottom, h - pad.b) - Math.max(top, pad.t));
    });
    // Grid + label sumbu Y
    ctx.strokeStyle = grid; ctx.lineWidth = 1; ctx.fillStyle = muted; ctx.textAlign = "right"; ctx.textBaseline = "middle";
    for (let i = 0; i <= 4; i++) {
      const v = low + (high - low) * i / 4, y = Y(v);
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
      ctx.fillText(v.toFixed(decimals > 1 ? 1 : decimals), pad.l - 8, y);
    }
    // Garis batas (baku mutu)
    bands.filter(b => Number.isFinite(b.line)).forEach(b => {
      const y = Y(b.line); if (y < pad.t || y > h - pad.b) return;
      ctx.save(); ctx.setLineDash([5, 4]); ctx.strokeStyle = b.color; ctx.lineWidth = 1.3;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke(); ctx.restore();
      ctx.fillStyle = b.color; ctx.textAlign = "right"; ctx.textBaseline = "bottom";
      ctx.fillText(b.label, w - pad.r - 2, y - 3);
    });
    // Label waktu
    ctx.fillStyle = muted; ctx.textBaseline = "top";
    const fmt = t => new Date(t).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const ticks = Math.min(4, values.length - 1);
    for (let i = 0; i <= ticks; i++) {
      const idx = ticks ? Math.round(i * (values.length - 1) / ticks) : 0;
      ctx.textAlign = i === 0 ? "left" : i === ticks ? "right" : "center";
      ctx.fillText(fmt(times[idx]), X(idx), h - pad.b + 8);
    }
    // Area + garis
    const g = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
    g.addColorStop(0, color + "40"); g.addColorStop(1, color + "00");
    ctx.beginPath(); values.forEach((v, i) => i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)));
    ctx.lineTo(X(values.length - 1), h - pad.b); ctx.lineTo(X(0), h - pad.b); ctx.closePath();
    ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); values.forEach((v, i) => i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)));
    ctx.strokeStyle = color; ctx.lineWidth = 2.4; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.stroke();
    const last = values.length - 1;
    ctx.beginPath(); ctx.arc(X(last), Y(values[last]), 4.5, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
    ctx.beginPath(); ctx.arc(X(last), Y(values[last]), 8, 0, Math.PI * 2); ctx.strokeStyle = color + "40"; ctx.lineWidth = 4; ctx.stroke();

    canvas._chart = { X, Y, values, times, pad, w, h, color, decimals, unit, fmt };
    if (opt.hoverIndex != null && opt.hoverIndex < values.length) drawHover(canvas, opt.hoverIndex);
  }

  function drawHover(canvas, i) {
    const c = canvas._chart; if (!c) return;
    const ctx = canvas.getContext("2d");
    const x = c.X(i), y = c.Y(c.values[i]);
    ctx.save();
    ctx.strokeStyle = css("--muted") + "88"; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(x, c.pad.t); ctx.lineTo(x, c.h - c.pad.b); ctx.stroke(); ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = c.color; ctx.stroke();
    const label = `${c.values[i].toFixed(c.decimals)} ${c.unit}`, time = c.fmt(c.times[i]);
    ctx.font = "600 11px 'DM Sans', system-ui, sans-serif";
    const bw = Math.max(ctx.measureText(label).width, ctx.measureText(time).width) + 18, bh = 38;
    let bx = x + 10; if (bx + bw > c.w - 4) bx = x - bw - 10;
    let by = Math.max(4, Math.min(y - bh - 8, c.h - bh - 4));
    ctx.fillStyle = css("--tooltip") || "#17243b";
    ctx.beginPath(); ctx.roundRect ? ctx.roundRect(bx, by, bw, bh, 7) : ctx.rect(bx, by, bw, bh); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.textAlign = "left"; ctx.textBaseline = "top";
    ctx.fillText(label, bx + 9, by + 6);
    ctx.font = "10px 'DM Sans', system-ui, sans-serif"; ctx.fillStyle = "#c3cddb";
    ctx.fillText(time, bx + 9, by + 21);
    ctx.restore();
  }

  function sparkline(canvas, values, color) {
    const { ctx, w, h } = setup(canvas, 36);
    if (values.length < 2) return;
    const min = Math.min(...values), max = Math.max(...values), sp = Math.max(max - min, Math.abs(max) * 0.02, 0.01);
    const X = i => 2 + i * (w - 4) / (values.length - 1), Y = v => 4 + (max - v) / sp * (h - 8);
    const g = ctx.createLinearGradient(0, 0, 0, h); g.addColorStop(0, color + "35"); g.addColorStop(1, color + "00");
    ctx.beginPath(); values.forEach((v, i) => i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)));
    ctx.lineTo(X(values.length - 1), h); ctx.lineTo(X(0), h); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); values.forEach((v, i) => i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)));
    ctx.strokeStyle = color; ctx.lineWidth = 1.8; ctx.lineJoin = "round"; ctx.stroke();
  }

  // Riwayat skor kelayakan (batang berwarna per kategori)
  function scoreBars(canvas, items, levels) {
    const { ctx, w, h } = setup(canvas, 120);
    const muted = css("--muted");
    ctx.font = "10px 'DM Sans', system-ui, sans-serif";
    if (!items.length) { ctx.fillStyle = muted; ctx.textAlign = "center"; ctx.fillText("Belum ada data", w / 2, h / 2); return; }
    const pad = { l: 26, r: 4, t: 6, b: 6 };
    const bw = (w - pad.l - pad.r) / items.length;
    ctx.strokeStyle = css("--grid"); ctx.fillStyle = muted; ctx.textAlign = "right"; ctx.textBaseline = "middle";
    [0, 55, 70, 85, 100].forEach(v => {
      const y = pad.t + (100 - v) / 100 * (h - pad.t - pad.b);
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke(); ctx.fillText(v, pad.l - 5, y);
    });
    items.forEach((it, i) => {
      const L = levels[it.level] || levels.error;
      const v = it.score ?? 3;
      const y = pad.t + (100 - v) / 100 * (h - pad.t - pad.b);
      ctx.fillStyle = L.color;
      ctx.fillRect(pad.l + i * bw + bw * 0.15, y, Math.max(bw * 0.7, 1), h - pad.b - y);
    });
  }

  return { trend, drawHover, sparkline, scoreBars };
})();
