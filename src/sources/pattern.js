/* 2D canvas procedural test-pattern generator. */
import { runtimeRandom } from "../core/prng.js";

let noiseC = null, noiseCtx = null, noiseImg = null;

function ensureNoise() {
  if (!noiseC) {
    noiseC = document.createElement("canvas");
    noiseC.width = 240;
    noiseC.height = 135;
    noiseCtx = noiseC.getContext("2d");
    noiseImg = noiseCtx.createImageData(240, 135);
  }
}

export function drawPattern(S, t) {
  const pat = S.pat, w = S.patCanvas.width, h = S.patCanvas.height;
  const patternType = S.pattern;
  if (patternType === "black") { pat.fillStyle = "#000"; pat.fillRect(0, 0, w, h); return; }
  if (patternType === "bars") {
    const bars = ["#c0c0c0", "#c0c000", "#00c0c0", "#00c000", "#c000c0", "#c00000", "#0000c0"];
    const bw = w / bars.length;
    for (let i = 0; i < bars.length; i++) { pat.fillStyle = bars[i]; pat.fillRect(i * bw, 0, bw + 1, h * 0.6); }
    const g = pat.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, "#000"); g.addColorStop(1, "#fff");
    pat.fillStyle = g; pat.fillRect(0, h * 0.6, w, h * 0.18);
    pat.fillStyle = "#111"; pat.fillRect(0, h * 0.78, w, h * 0.22);
    const bx = (0.5 + 0.42 * Math.sin(t * 0.7)) * w;
    pat.fillStyle = "#fff"; pat.fillRect(bx - 25, h * 0.80, 50, h * 0.09);
    pat.fillStyle = "hsl(" + Math.floor((t * 30) % 360) + ",90%,55%)";
    pat.beginPath(); pat.arc((0.5 + 0.42 * Math.cos(t * 0.45)) * w, h * 0.915, h * 0.045, 0, 7); pat.fill();
    pat.fillStyle = "#ddd"; pat.font = "bold " + Math.floor(h * 0.06) + "px monospace";
    pat.fillText("BENDR " + S.ch + "  " + t.toFixed(1).padStart(7, "0"), w * 0.03, h * 0.95);
  } else if (patternType === "testcard") {
    pat.fillStyle = "#666"; pat.fillRect(0, 0, w, h);
    pat.strokeStyle = "#999"; pat.lineWidth = 1;
    for (let x = 0; x <= w; x += w / 16) { pat.beginPath(); pat.moveTo(x, 0); pat.lineTo(x, h); pat.stroke(); }
    for (let y = 0; y <= h; y += h / 9) { pat.beginPath(); pat.moveTo(0, y); pat.lineTo(w, y); pat.stroke(); }
    const cols = ["#c0c0c0", "#c0c000", "#00c0c0", "#00c000", "#c000c0", "#c00000", "#0000c0", "#000"];
    const cw = w * 0.5 / cols.length;
    for (let i = 0; i < cols.length; i++) { pat.fillStyle = cols[i]; pat.fillRect(w * 0.25 + i * cw, h * 0.35, cw + 1, h * 0.12); }
    pat.fillStyle = "#111";
    pat.beginPath(); pat.arc(w / 2, h / 2, h * 0.38, 0, 7); pat.lineWidth = h * 0.03; pat.strokeStyle = "#eee"; pat.stroke();
    const g2 = pat.createLinearGradient(w * 0.25, 0, w * 0.75, 0);
    g2.addColorStop(0, "#000"); g2.addColorStop(1, "#fff");
    pat.fillStyle = g2; pat.fillRect(w * 0.25, h * 0.55, w * 0.5, h * 0.08);
    pat.strokeStyle = "#fff"; pat.lineWidth = 2;
    pat.beginPath(); pat.moveTo(w / 2, h * 0.1); pat.lineTo(w / 2, h * 0.9); pat.moveTo(w * 0.15, h / 2); pat.lineTo(w * 0.85, h / 2); pat.stroke();
    const sweep = t * 0.8;
    pat.strokeStyle = "hsl(" + Math.floor((t * 40) % 360) + ",90%,60%)"; pat.lineWidth = 4;
    pat.beginPath(); pat.moveTo(w / 2, h / 2);
    pat.lineTo(w / 2 + Math.cos(sweep) * h * 0.36, h / 2 + Math.sin(sweep) * h * 0.36); pat.stroke();
  } else if (patternType === "osc") {
    const N = 6;
    for (let i = 0; i < N; i++) {
      const g = pat.createLinearGradient(0, 0, w, 0);
      const ph = t * (0.13 + i * 0.07) + i * 1.3;
      for (let sIdx = 0; sIdx <= 6; sIdx++) {
        const f = sIdx / 6;
        const hue = (Math.sin(f * 3.14159 * 2 + ph) * 60 + i * 60 + t * 25) % 360;
        const lig = 45 + 25 * Math.sin(f * 9 + ph * 1.7 + i);
        g.addColorStop(f, "hsl(" + ((hue + 360) % 360) + ",95%," + lig.toFixed(0) + "%)");
      }
      pat.fillStyle = g;
      const y0 = (i / N) * h + Math.sin(t * 0.5 + i) * h * 0.02;
      pat.fillRect(0, y0, w, h / N + h * 0.04);
    }
  } else if (patternType === "grid") {
    pat.fillStyle = "#000"; pat.fillRect(0, 0, w, h);
    pat.strokeStyle = "#fff"; pat.lineWidth = 2;
    const step = w / 24;
    for (let x = step / 2; x < w; x += step) { pat.beginPath(); pat.moveTo(x, 0); pat.lineTo(x, h); pat.stroke(); }
    for (let y = step / 2; y < h; y += step) { pat.beginPath(); pat.moveTo(0, y); pat.lineTo(w, y); pat.stroke(); }
    pat.lineWidth = 5;
    pat.strokeStyle = "hsl(" + Math.floor((t * 20) % 360) + ",80%,60%)";
    pat.strokeRect(w * 0.02, h * 0.03, w * 0.96, h * 0.94);
    pat.beginPath(); pat.arc(w / 2 + Math.sin(t * 0.6) * w * 0.3, h / 2, h * 0.08, 0, 7);
    pat.fillStyle = "#fff"; pat.fill();
  } else if (patternType === "ramp") {
    const g = pat.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, "#000"); g.addColorStop(1, "#fff");
    pat.fillStyle = g; pat.fillRect(0, 0, w, h * 0.5);
    const n = 12;
    for (let i = 0; i < n; i++) {
      pat.fillStyle = "hsl(" + Math.floor((i / n * 360 + t * 30) % 360) + ",90%,55%)";
      pat.fillRect(i * w / n, h * 0.5, w / n + 1, h * 0.5);
    }
  } else if (patternType === "hramp" || patternType === "vramp" || patternType === "radial") {
    const img = pat.createImageData(w, h), d = img.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        let v;
        if (patternType === "hramp") v = x / w;
        else if (patternType === "vramp") v = 1 - y / h;
        else v = Math.min(1, Math.hypot(x / w - 0.5, y / h - 0.5) * 2);
        const g = (v * 255) | 0;
        d[i] = g; d[i + 1] = g; d[i + 2] = g; d[i + 3] = 255;
      }
    }
    pat.putImageData(img, 0, 0);
  } else if (patternType === "oscbars") {
    const img = pat.createImageData(w, h), d = img.data;
    const f1 = 0.06 + 0.05 * Math.sin(t * 0.23), f2 = 0.021 + 0.02 * Math.sin(t * 0.17);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        d[i] = 128 + 127 * Math.sin(x * f1 + t * 2.0);
        d[i + 1] = 128 + 127 * Math.sin(y * f2 + t * 1.3);
        d[i + 2] = 128 + 127 * Math.sin((x * f1 + y * f2) * 0.7 - t * 1.7);
        d[i + 3] = 255;
      }
    }
    pat.putImageData(img, 0, 0);
  } else if (patternType === "plasma") {
    const img = pat.createImageData(w, h), d = img.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4, u = x / w, v = y / h;
        const a = Math.sin(u * 9 + t) + Math.sin(v * 11 - t * 0.7) + Math.sin((u + v) * 7 + t * 0.5)
                + Math.sin(Math.hypot(u - 0.5, v - 0.5) * 18 - t * 1.3);
        d[i] = 128 + 110 * Math.sin(a * 1.1);
        d[i + 1] = 128 + 110 * Math.sin(a * 1.1 + 2.1);
        d[i + 2] = 128 + 110 * Math.sin(a * 1.1 + 4.2);
        d[i + 3] = 255;
      }
    }
    pat.putImageData(img, 0, 0);
  } else if (patternType === "lissa") {
    pat.fillStyle = "#000"; pat.fillRect(0, 0, w, h);
    pat.lineWidth = 2.5;
    for (let k = 0; k < 3; k++) {
      pat.strokeStyle = ["#ff2fa0", "#2ee6d6", "#ffd400"][k];
      pat.beginPath();
      const a = 3 + k, b = 4 + k * 2, ph = t * (0.4 + k * 0.15);
      for (let i = 0; i <= 400; i++) {
        const th = i / 400 * Math.PI * 2;
        const x = w / 2 + Math.sin(a * th + ph) * w * 0.4;
        const y = h / 2 + Math.sin(b * th) * h * 0.4;
        i ? pat.lineTo(x, y) : pat.moveTo(x, y);
      }
      pat.stroke();
    }
  } else if (patternType === "checker") {
    const n = 8, cw = w / n, chh = h / (n / 2);
    const off = Math.floor(t * 2) % 2;
    for (let yy = 0; yy < n / 2; yy++) {
      for (let xx = 0; xx < n; xx++) {
        pat.fillStyle = ((xx + yy + off) % 2) ? "#fff" : "#000";
        pat.fillRect(xx * cw, yy * chh, cw + 1, chh + 1);
      }
    }
  } else if (patternType === "static") {
    ensureNoise();
    const d = noiseImg.data;
    for (let i = 0; i < d.length; i += 4) {
      const v = (runtimeRandom() * 255) | 0;
      d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
    }
    noiseCtx.putImageData(noiseImg, 0, 0);
    pat.imageSmoothingEnabled = false;
    pat.drawImage(noiseC, 0, 0, w, h);
    pat.imageSmoothingEnabled = true;
  }
}
