/* Pure-JS photographic film light-leak & gate-fog model ported from mediaphys/exposure.py.
   Every operator produces linear exposure fields/tints added BEFORE the photochemical curve. */
import { createPrng } from "../core/prng.js";

function gaussR(rng) {
  const u1 = Math.max(rng(), 1e-12);
  const u2 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

/**
 * Linear fog RGB reaching base first (red > green > blue; yellow filter shields blue).
 */
export function backsideFogRgb(tGreen = 0.35, tBlue = 0.08) {
  return [1.0, Number(tGreen), Number(tBlue)];
}

/**
 * Linear frontside stray-light fog RGB reaching emulsion from mount / gate gap.
 */
export function frontsideFogRgb(tint = [1.0, 0.94, 0.82]) {
  return [Number(tint[0]), Number(tint[1]), Number(tint[2])];
}

/**
 * Seeded 1-D vertical drift noise (6 harmonics ~ N(0,1)/m^1.5) normalized to [0.35, 1.0].
 */
function seededDrift1D(h, rollPhase, seed) {
  const rng = createPrng((seed >>> 0) || 1);
  const nH = 6;
  const amps = new Float64Array(nH);
  const phases = new Float64Array(nH);
  for (let m = 0; m < nH; m++) {
    amps[m] = gaussR(rng) / Math.pow(m + 1, 1.5);
    phases[m] = rng() * 2.0 * Math.PI;
  }
  const raw = new Float64Array(h);
  let mn = Infinity, mx = -Infinity;
  for (let y = 0; y < h; y++) {
    const ty = y / Math.max(1, h) + rollPhase;
    let s = 0;
    for (let m = 0; m < nH; m++) {
      s += amps[m] * Math.cos(2.0 * Math.PI * (m + 1) * ty + phases[m]);
    }
    raw[y] = s;
    if (s < mn) mn = s;
    if (s > mx) mx = s;
  }
  const out = new Float32Array(h);
  const span = mx - mn;
  for (let y = 0; y < h; y++) {
    out[y] = span > 1e-12 ? (0.35 + 0.65 * ((raw[y] - mn) / span)) : 1.0;
  }
  return out;
}

/**
 * Exponential edge falloff modulated along transport axis by seeded 1-D drift noise.
 * side: 0/"right" | 1/"left" | 2/"top" | 3/"bottom". Returns row-major Float32Array(h*w) in [0, 1].
 */
export function edgeLeakField(h, w, side = "right", penetrationFrac = 0.2, rollPhase = 0.0, seed = 0) {
  const sideKey = typeof side === "number" ? (["right", "left", "top", "bottom"][Math.round(side)] || "right") : side;
  const noiseY = seededDrift1D(h, rollPhase, seed);
  const out = new Float32Array(h * w);
  const isHoriz = (sideKey === "left" || sideKey === "right");
  const extent = isHoriz ? w : h;
  const L = penetrationFrac * extent;
  for (let y = 0; y < h; y++) {
    const ny = noiseY[y];
    for (let x = 0; x < w; x++) {
      let d;
      if (sideKey === "left") d = x;
      else if (sideKey === "right") d = w - 1 - x;
      else if (sideKey === "top") d = y;
      else d = h - 1 - y;
      const falloff = L <= 0 ? (d === 0 ? 1.0 : 0.0) : Math.exp(-d / L);
      out[y * w + x] = Math.max(0.0, falloff * ny);
    }
  }
  return out;
}

/**
 * Separable Gaussian blur on (h*w) float field: vertical wrap (mode="wrap"), horizontal reflect.
 */
function gaussianBlurWrapReflect(src, h, w, sigma) {
  const rad = Math.max(1, Math.ceil(3.0 * sigma));
  const kern = new Float64Array(2 * rad + 1);
  let ksum = 0;
  for (let i = -rad; i <= rad; i++) {
    const wt = Math.exp(-0.5 * (i * i) / Math.max(sigma * sigma, 1e-6));
    kern[i + rad] = wt;
    ksum += wt;
  }
  for (let i = 0; i < kern.length; i++) kern[i] /= ksum;

  const tmp = new Float64Array(h * w);
  const reflectX = (x) => {
    let rx = x;
    while (rx < 0 || rx >= w) {
      if (rx < 0) rx = -rx - 1;
      if (rx >= w) rx = 2 * w - 1 - rx;
    }
    return rx;
  };
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -rad; i <= rad; i++) {
        acc += kern[i + rad] * src[row + reflectX(x + i)];
      }
      tmp[row + x] = acc;
    }
  }
  const dst = new Float32Array(h * w);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -rad; i <= rad; i++) {
        const yy = ((y + i) % h + h) % h;
        acc += kern[i + rad] * tmp[yy * w + x];
      }
      dst[row + x] = acc;
    }
  }
  return dst;
}

/**
 * Sprocket perforation leak field ported from mediaphys/exposure.py perforation_leak_field().
 */
export function perforationLeakField(
  h, w, side = "right", perfsPerFrame = 4,
  perfWFrac = 0.06, perfHFrac = 0.09,
  penetrationFrac = 0.20, rollPhase = 0.0, seed = 0
) {
  const sideKey = typeof side === "number" ? (side === 1 || side === 2 ? "left" : "right") : side;
  const rng = createPrng((seed >>> 0) || 1);
  const nPerfs = Math.max(1, Math.round(perfsPerFrame));
  const pitch = h / nPerfs;
  const pw = perfWFrac * w;
  const phPx = perfHFrac * h;
  const hx = 0.5 * pw;
  const hy = 0.5 * phPx;
  const rc = Math.min(0.25 * phPx, hx, hy);
  const amps = new Float64Array(nPerfs);
  for (let m = 0; m < nPerfs; m++) amps[m] = 0.70 + 0.60 * rng();
  const phaseMod = ((rollPhase % 1.0) + 1.0) % 1.0;

  const maskSum = new Float64Array(h * w);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let m = 0; m < nPerfs; m++) {
      const ym = ((m + 0.5 + phaseMod) % nPerfs) * pitch;
      const dy = Math.abs((((y - ym + 0.5 * h) % h + h) % h) - 0.5 * h);
      const qy = Math.max(dy - (hy - rc), 0.0);
      if (qy > rc) continue;
      for (let x = 0; x < w; x++) {
        const d = sideKey === "left" ? x : (w - 1 - x);
        const qx = Math.max(Math.abs(d - hx) - (hx - rc), 0.0);
        if (qx * qx + qy * qy <= rc * rc) {
          maskSum[row + x] += amps[m];
        }
      }
    }
  }

  const sigmaP = Math.max(0.5, 0.35 * phPx);
  const blurred = gaussianBlurWrapReflect(maskSum, h, w, sigmaP);
  const L = penetrationFrac * w;
  let peak = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const d = sideKey === "left" ? x : (w - 1 - x);
      const falloff = L <= 0 ? (d === 0 ? 1.0 : 0.0) : Math.exp(-d / L);
      const v = Math.max(0.0, blurred[row + x] * falloff);
      blurred[row + x] = v;
      if (v > peak) peak = v;
    }
  }
  if (peak > 1e-12) {
    const inv = 1.0 / peak;
    for (let i = 0; i < blurred.length; i++) blurred[i] *= inv;
  }
  return blurred;
}

/**
 * Vertical pull-down box blur with wrap boundary (exposure.py transport_streak) in O(h * w).
 */
export function transportStreak(field, h, w, travelFrac) {
  const nRows = Math.max(1, Math.round(travelFrac * h));
  if (!(travelFrac > 0) || nRows <= 1 || h <= 0 || w <= 0) return new Float32Array(field);
  const out = new Float32Array(h * w);
  const halfBefore = Math.floor((nRows - 1) / 2);
  const inv = 1.0 / nRows;
  if (nRows >= h) {
    // Wrap average over full columns when nRows >= h (handles arbitrary nRows multiplicity)
    for (let x = 0; x < w; x++) {
      let colSum = 0;
      for (let y = 0; y < h; y++) colSum += field[y * w + x];
      const fullLoops = Math.floor(nRows / h);
      const rem = nRows % h;
      let win = 0;
      for (let j = 0; j < rem; j++) {
        const yy = ((j - halfBefore) % h + h) % h;
        win += field[yy * w + x];
      }
      for (let y = 0; y < h; y++) {
        out[y * w + x] = (fullLoops * colSum + win) * inv;
        const outIdx = ((y - halfBefore) % h + h) % h;
        const inIdx = ((y + rem - halfBefore) % h + h) % h;
        win += field[inIdx * w + x] - field[outIdx * w + x];
      }
    }
    return out;
  }
  for (let x = 0; x < w; x++) {
    let win = 0;
    for (let j = 0; j < nRows; j++) {
      const yy = ((j - halfBefore) % h + h) % h;
      win += field[yy * w + x];
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = win * inv;
      const outIdx = ((y - halfBefore) % h + h) % h;
      const inIdx = ((y + nRows - halfBefore) % h + h) % h;
      win += field[inIdx * w + x] - field[outIdx * w + x];
    }
  }
  return out;
}

/**
 * End-of-roll schedule: (level, penetrationFrac) for frame k in [0..n-1].
 */
export function rolloutSchedule(k, n, f0, tauFrames) {
  return {
    level: f0 * Math.exp((k - (n - 1)) / tauFrames),
    penetrationFrac: 0.08 + 0.42 * (k + 1.0) / n,
  };
}
