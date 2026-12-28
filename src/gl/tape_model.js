/* Pure-JS NTSC VHS signal & timing model ported from mediaphys/tape.py.
   Calibrated on active line duration 52.6 us, 240 visible field lines, and 63.556 us line period. */
import { createPrng } from "../core/prng.js";

export const NTSC_ACTIVE_LINE_US = 52.6;
export const NTSC_VISIBLE_FIELD_LINES = 240.0;
export const NTSC_VISIBLE_FRAME_LINES = 480.0;
export const NTSC_LINE_PERIOD_S = 63.556e-6;

export const TAPE_KERN_LEN = 128;
export const TAPE_KERN_ZERO = 48;
const FFT_N = 512;

export const DEFAULT_TAPE_PARAMS = {
  luma_bw_mhz: 3.0,
  chroma_bw_mhz: 0.5,
  luma_order: 4,
  chroma_order: 2,
  chroma_lag_us: 0.15,
  peaking: 0.35,
  generations: 1,
  tbe_wow_us: 0.05,
  tbe_jitter_us: 0.02,
  skew_us: 0.0,
  skew_decay_lines: 12.0,
  head_switch_lines: 7,
  head_switch_us: 1.5,
  head_switch_noise_gain: 4.0,
  luma_snr_db: 45.0,
  chroma_snr_db: 40.0,
  noise_gain: 1.0,
  dropouts_per_frame: 0.0,
  tracking: 0.0,
  comb: 1.0,
  chroma_gain: 1.0,
  sway_us: 0.0,
  sway_hz: 3.0,
  ripple_us: 0.0,
  ripple_hz: [140.0, 380.0],
  ripple_rate_hz: 0.35,
  ripple_attack_s: 0.12,
  ripple_decay_s: 0.55,
  reel_period_s: 0.0,
};

export function tapeParamsFromWear(wear, _widthPx = 1280) {
  const w = Math.max(0.0, Math.min(1.0, Number(wear) || 0));
  if (w <= 0.0) {
    return {
      ...DEFAULT_TAPE_PARAMS,
      luma_bw_mhz: Infinity,
      chroma_bw_mhz: Infinity,
      chroma_lag_us: 0.0,
      peaking: 0.0,
      generations: 0,
      tbe_wow_us: 0.0,
      tbe_jitter_us: 0.0,
      skew_us: 0.0,
      head_switch_us: 0.0,
      head_switch_noise_gain: 1.0,
      luma_snr_db: Infinity,
      chroma_snr_db: Infinity,
      noise_gain: 0.0,
      dropouts_per_frame: 0.0,
      tracking: 0.0,
      comb: 0.0,
    };
  }
  let luma_bw_mhz, chroma_bw_mhz, peaking;
  if (w <= 0.35) {
    const ratio = Math.pow(0.35 / w, 1.5);
    luma_bw_mhz = 3.0 * ratio;
    chroma_bw_mhz = 0.5 * ratio;
    peaking = 0.35 * (w / 0.35);
  } else {
    const t = (w - 0.35) / 0.65;
    luma_bw_mhz = 3.0 * Math.pow(2.2 / 3.0, t);
    chroma_bw_mhz = 0.5 * Math.pow(0.35 / 0.5, t);
    peaking = 0.35 + 0.15 * t;
  }
  const generations = w <= 0.5 ? 1 : (w <= 0.85 ? 2 : 3);
  const ramp035 = Math.min(1.0, w / 0.35);
  return {
    ...DEFAULT_TAPE_PARAMS,
    luma_bw_mhz,
    chroma_bw_mhz,
    peaking,
    generations,
    chroma_lag_us: 0.45 * w,
    tbe_wow_us: 0.35 * w,
    tbe_jitter_us: 0.08 * w,
    skew_us: 1.2 * w,
    head_switch_us: 1.5 * w,
    head_switch_noise_gain: 1.0 + 3.0 * ramp035,
    luma_snr_db: 60.0 - 24.0 * w,
    chroma_snr_db: 60.0 - 30.0 * w,
    noise_gain: Math.min(1.0, w / 0.1),
    dropouts_per_frame: 2.5 * w,
    tracking: 0.6 * w,
    comb: ramp035,
  };
}

let _tapeOverrides = null;
export function setTapeOverrides(ov) {
  _tapeOverrides = ov ? { ...ov } : null;
}
export function getTapeOverrides() {
  return _tapeOverrides;
}

function smoothGaussian1D(nLines, fwhmRows, rng) {
  const sigma = Math.max(0.5, fwhmRows / 2.35482);
  const radius = Math.max(1, Math.min(nLines, Math.ceil(3.0 * sigma)));
  const kLen = 2 * radius + 1;
  const kernel = new Float64Array(kLen);
  let sumSq = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-0.5 * (i * i) / (sigma * sigma));
    kernel[i + radius] = v;
    sumSq += v * v;
  }
  const invNorm = sumSq > 0 ? 1.0 / Math.sqrt(sumSq) : 1.0;
  for (let i = 0; i < kLen; i++) kernel[i] *= invNorm;

  const rawLen = nLines + 2 * radius;
  const raw = new Float64Array(rawLen);
  for (let i = 0; i < rawLen; i++) raw[i] = gaussPair(rng);

  const out = new Float32Array(nLines);
  for (let y = 0; y < nLines; y++) {
    let acc = 0;
    for (let k = 0; k < kLen; k++) acc += raw[y + k] * kernel[k];
    out[y] = acc;
  }
  return out;
}

/**
 * Unit-RMS Gaussian wow waveform low-passed over ~60 field lines, cross-faded with phase.
 */
export function wowWaveformUs(nLines, rplGrid, tbeWowUs, seed = 0, phase = 0, gen = 0) {
  const out = new Float32Array(nLines);
  const amp = Number(tbeWowUs) || 0;
  if (amp === 0 || nLines <= 0) return out;
  const fwhmRows = 60.0 * rplGrid;
  const oneField = (kIdx) => {
    const r = createPrng(((seed >>> 0) ^ 0x71E2A93D ^ Math.imul(kIdx + 1, 0x9E3779B1) ^ Math.imul(gen + 1, 0x85EBCA6B)) >>> 0);
    return smoothGaussian1D(nLines, fwhmRows, r);
  };
  const k0 = Math.floor(phase);
  const frac = phase - k0;
  if (frac === 0) {
    const w0 = oneField(k0);
    for (let i = 0; i < nLines; i++) out[i] = w0[i] * amp;
    return out;
  }
  const u = frac * frac * (3.0 - 2.0 * frac);
  const theta = u * 0.5 * Math.PI;
  const c = Math.cos(theta) * amp;
  const s = Math.sin(theta) * amp;
  const w0 = oneField(k0);
  const w1 = oneField(k0 + 1);
  for (let i = 0; i < nLines; i++) out[i] = c * w0[i] + s * w1[i];
  return out;
}

/**
 * Evaluate analog Butterworth prototype H_n(j * normW) where normW = w / w0.
 * Poles s_m = exp(j * pi * (2m + n - 1) / (2n)) for m = 1..n (denominator product).
 * Numerator is 1.0 so H(0) = 1.0 + 0j.
 */
export function analogButterworthComplex(order, normW) {
  const n = Math.max(1, Math.round(order));
  let re = 1.0;
  let im = 0.0;
  for (let m = 1; m <= n; m++) {
    const theta = (Math.PI * (2 * m + n - 1)) / (2 * n);
    // (0, normW) - (cos(theta), sin(theta))
    const dRe = -Math.cos(theta);
    const dIm = normW - Math.sin(theta);
    const nextRe = re * dRe - im * dIm;
    const nextIm = re * dIm + im * dRe;
    re = nextRe;
    im = nextIm;
  }
  const denom = re * re + im * im;
  return denom > 0 ? [re / denom, -im / denom] : [0, 0];
}

function complexMul(ar, ai, br, bi) {
  return [ar * br - ai * bi, ar * bi + ai * br];
}

function analogGroupDelaySamples(order, fcMhz, pxPerUs) {
  if (!Number.isFinite(fcMhz) || fcMhz >= 1e6) return 0.0;
  const fcCycPerPx = fcMhz / pxPerUs;
  const w0 = 2.0 * Math.PI * fcCycPerPx;
  if (!(w0 > 0)) return 0.0;
  const wEps = 1e-4;
  const [hr, hi] = analogButterworthComplex(order, wEps);
  const phase = Math.atan2(hi, hr);
  return (-phase / wEps) / w0;
}

function idftTaps(specRe, specIm) {
  const N = FFT_N;
  const half = N >> 1;
  const out = new Float32Array(TAPE_KERN_LEN);
  const norm = 1.0 / N;
  for (let i = 0; i < TAPE_KERN_LEN; i++) {
    const n = (i - TAPE_KERN_ZERO + N) % N;
    let sum = specRe[0];
    for (let k = 1; k < half; k++) {
      const ang = (2.0 * Math.PI * k * n) / N;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      sum += 2.0 * (specRe[k] * c - specIm[k] * s);
    }
    const nyqAng = (2.0 * Math.PI * half * n) / N;
    sum += specRe[half] * Math.cos(nyqAng);
    out[i] = sum * norm;
  }
  return out;
}

function normalizeSum(arr) {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  if (Math.abs(s) > 1e-9) {
    const inv = 1.0 / s;
    for (let i = 0; i < arr.length; i++) arr[i] *= inv;
  }
  return arr;
}

function normalizeL2(arr) {
  let s2 = 0;
  for (let i = 0; i < arr.length; i++) s2 += arr[i] * arr[i];
  if (s2 > 1e-18) {
    const inv = 1.0 / Math.sqrt(s2);
    for (let i = 0; i < arr.length; i++) arr[i] *= inv;
  } else {
    arr[TAPE_KERN_ZERO] = 1.0;
  }
  return arr;
}

/**
 * Build 128x2 RGBA32F causal-asymmetric FIR kernel texture + metadata for WebGL2 TAPE pass.
 * Row 0: R = equalized+peaked luma filter, G = FM-differentiated luma noise filter (unit L2 variance).
 * Row 1: R = equalized+lagged chroma filter, G = chroma noise filter (unit L2 variance).
 */
export function buildTapeKernels(widthPx, rawParams = {}) {
  const params = { ...DEFAULT_TAPE_PARAMS, ...rawParams };
  const pxPerUs = Math.max(1e-4, widthPx / NTSC_ACTIVE_LINE_US);
  const N = FFT_N;
  const half = N >> 1;

  const yEqRe = new Float64Array(half + 1);
  const yEqIm = new Float64Array(half + 1);
  const yNzRe = new Float64Array(half + 1);
  const yNzIm = new Float64Array(half + 1);
  const cEqRe = new Float64Array(half + 1);
  const cEqIm = new Float64Array(half + 1);
  const cNzRe = new Float64Array(half + 1);
  const cNzIm = new Float64Array(half + 1);

  const lumaInf = !Number.isFinite(params.luma_bw_mhz) || params.luma_bw_mhz >= 1e6;
  const chromaInf = !Number.isFinite(params.chroma_bw_mhz) || params.chroma_bw_mhz >= 1e6;

  const gdY = lumaInf ? 0.0 : analogGroupDelaySamples(params.luma_order, params.luma_bw_mhz, pxPerUs);
  const gdC = chromaInf ? 0.0 : analogGroupDelaySamples(params.chroma_order, params.chroma_bw_mhz, pxPerUs);
  const lagPx = (Number(params.chroma_lag_us) || 0) * pxPerUs;
  const shiftCPx = lagPx - gdC;
  const fcLumaCyc = lumaInf ? Infinity : (params.luma_bw_mhz / pxPerUs);
  const fcPeakCyc = lumaInf ? Infinity : (0.5 * params.luma_bw_mhz / pxPerUs);
  const fcChrCyc = chromaInf ? Infinity : (params.chroma_bw_mhz / pxPerUs);
  const peak = Number(params.peaking) || 0;

  for (let k = 0; k <= half; k++) {
    const f = k / N; // cycles per pixel in [0..0.5]
    // Luma frequency response
    let hyr = 1.0, hyi = 0.0;
    if (!lumaInf) {
      [hyr, hyi] = analogButterworthComplex(params.luma_order, f / fcLumaCyc);
    }
    // FM differentiator * luma filter (for unit-RMS FM-triangular noise)
    const dRe = 1.0 - Math.cos(2.0 * Math.PI * f);
    const dIm = Math.sin(2.0 * Math.PI * f); // 1 - exp(-2j*pi*f) = (1 - cos) + j*sin
    const [ynr, yni] = complexMul(hyr, hyi, dRe, dIm);
    yNzRe[k] = ynr;
    yNzIm[k] = yni;

    // Peaking + DC group delay removal
    let hyer = hyr, hyei = hyi;
    if (peak !== 0.0 && !lumaInf) {
      const [hpr, hpi] = analogButterworthComplex(params.luma_order, f / fcPeakCyc);
      const boostRe = 1.0 + peak * (1.0 - hpr);
      const boostIm = -peak * hpi;
      [hyer, hyei] = complexMul(hyr, hyi, boostRe, boostIm);
    }
    const phY = 2.0 * Math.PI * gdY * f;
    [yEqRe[k], yEqIm[k]] = complexMul(hyer, hyei, Math.cos(phY), Math.sin(phY));

    // Chroma frequency response
    let hcr = 1.0, hci = 0.0;
    if (!chromaInf) {
      [hcr, hci] = analogButterworthComplex(params.chroma_order, f / fcChrCyc);
    }
    cNzRe[k] = hcr;
    cNzIm[k] = hci;
    const phC = -2.0 * Math.PI * shiftCPx * f;
    [cEqRe[k], cEqIm[k]] = complexMul(hcr, hci, Math.cos(phC), Math.sin(phC));
  }

  const hY = normalizeSum(idftTaps(yEqRe, yEqIm));
  const hYNoise = normalizeL2(idftTaps(yNzRe, yNzIm));
  const hC = normalizeSum(idftTaps(cEqRe, cEqIm));
  const hCNoise = normalizeL2(idftTaps(cNzRe, cNzIm));

  const texData = new Float32Array(TAPE_KERN_LEN * 4 * 2);
  for (let i = 0; i < TAPE_KERN_LEN; i++) {
    const o0 = i * 4;
    texData[o0] = hY[i];
    texData[o0 + 1] = hYNoise[i];
    const o1 = (TAPE_KERN_LEN + i) * 4;
    texData[o1] = hC[i];
    texData[o1 + 1] = hCNoise[i];
  }
  return { texData, pxPerUs, gdY, gdC, shiftCPx };
}

export function rippleEnvelope(u, att, dec) {
  if (!(u > 0)) return 0.0;
  const a = Math.max(1e-6, att);
  const d = Math.max(1e-6, dec);
  const raw = (1.0 - Math.exp(-u / a)) * Math.exp(-u / d);
  const uPeak = a * Math.log(1.0 + d / a);
  const peakNorm = (1.0 - Math.exp(-uPeak / a)) * Math.exp(-uPeak / d);
  return peakNorm > 1e-12 ? raw / peakNorm : 0.0;
}

function gaussPair(rng) {
  const u1 = Math.max(rng(), 1e-12);
  const u2 = rng();
  const r = Math.sqrt(-2.0 * Math.log(u1));
  return r * Math.cos(2.0 * Math.PI * u2);
}

function drawPoisson(rng, lambda) {
  if (!(lambda > 0)) return 0;
  if (lambda < 30) {
    const L = Math.exp(-lambda);
    let k = 0;
    let p = 1.0;
    do {
      k++;
      p *= rng();
    } while (p > L);
    return k - 1;
  }
  return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * gaussPair(rng)));
}

/**
 * Continuous-time stick-slip TBE flutter ported from mediaphys/tape.py time_base_error_us().
 * Frame-rate independent and deterministic from `seed`.
 */
export function timeBaseErrorUs(tauArray, params = {}, seed = 0, rippleEvents = null) {
  const p = { ...DEFAULT_TAPE_PARAMS, ...params };
  const n = tauArray.length;
  const out = new Float32Array(n);
  if (n === 0) return out;

  const swayUs = Number(p.sway_us) || 0;
  const swayHz = Number(p.sway_hz) || 3.0;
  const rippleUs = Number(p.ripple_us) || 0;

  if (swayUs !== 0) {
    const sRng = createPrng(((seed >>> 0) ^ 0x51A7BEEF) >>> 0);
    const phi0 = sRng() * 2.0 * Math.PI;
    const amp = swayUs * Math.sqrt(2.0);
    for (let i = 0; i < n; i++) {
      out[i] += amp * Math.sin(2.0 * Math.PI * swayHz * tauArray[i] + phi0);
    }
  }

  if (rippleUs === 0) return out;

  const att = Math.max(1e-6, Number(p.ripple_attack_s) || 0.12);
  const dec = Math.max(1e-6, Number(p.ripple_decay_s) || 0.55);
  const uMax = 16.0 * dec + att;
  const fLo = Array.isArray(p.ripple_hz) ? Number(p.ripple_hz[0]) : 140.0;
  const fHi = Array.isArray(p.ripple_hz) ? Number(p.ripple_hz[1]) : 380.0;
  const uPeak = att * Math.log(1.0 + dec / att);
  const peakNorm = Math.max(1e-12, (1.0 - Math.exp(-uPeak / att)) * Math.exp(-uPeak / dec));

  const events = [];
  if (rippleEvents !== null && rippleEvents !== undefined) {
    for (let idx = 0; idx < rippleEvents.length; idx++) {
      const [tEv, ampScale] = rippleEvents[idx];
      const eRng = createPrng(((seed >>> 0) ^ Math.imul(idx + 1, 0x9E3779B1)) >>> 0);
      events.push({
        t0: Number(tEv),
        amp: rippleUs * Number(ampScale),
        freq: fLo + eRng() * (fHi - fLo),
        phi: eRng() * 2.0 * Math.PI,
      });
    }
  } else {
    let tMin = Infinity, tMax = -Infinity;
    for (let i = 0; i < n; i++) {
      if (tauArray[i] < tMin) tMin = tauArray[i];
      if (tauArray[i] > tMax) tMax = tauArray[i];
    }
    const lookback = Math.max(12.0 * dec, 2.0) + att;
    const winStart = tMin - lookback;
    const rate = Number(p.ripple_rate_hz) || 0;
    if (rate > 0) {
      const blkLen = 2.0;
      const bStart = Math.floor(winStart / blkLen);
      const bEnd = Math.floor(tMax / blkLen);
      for (let b = bStart; b <= bEnd; b++) {
        const bRng = createPrng(((seed >>> 0) ^ Math.imul(b + 0x10000, 0x85EBCA6B)) >>> 0);
        const count = drawPoisson(bRng, rate * blkLen);
        for (let k = 0; k < count; k++) {
          const t0 = (b + bRng()) * blkLen;
          const amp = rippleUs * Math.exp(0.35 * gaussPair(bRng));
          const freq = fLo + bRng() * (fHi - fLo);
          const phi = bRng() * 2.0 * Math.PI;
          events.push({ t0, amp, freq, phi });
        }
      }
    }
    const reelPeriod = Number(p.reel_period_s) || 0;
    if (reelPeriod > 0) {
      const k0 = Math.floor(winStart / reelPeriod);
      const k1 = Math.floor(tMax / reelPeriod);
      for (let rk = k0; rk <= k1; rk++) {
        const rRng = createPrng(((seed >>> 0) ^ Math.imul(rk + 0x20000, 0xC2B2AE35)) >>> 0);
        events.push({
          t0: rk * reelPeriod,
          amp: rippleUs * (0.85 + 0.30 * rRng()),
          freq: fLo + rRng() * (fHi - fLo),
          phi: rRng() * 2.0 * Math.PI,
        });
      }
    }
  }

  for (const ev of events) {
    for (let i = 0; i < n; i++) {
      const u = tauArray[i] - ev.t0;
      if (u > 0 && u < uMax) {
        const env = ((1.0 - Math.exp(-u / att)) * Math.exp(-u / dec)) / peakNorm;
        out[i] += ev.amp * env * Math.sin(2.0 * Math.PI * ev.freq * u + ev.phi);
      }
    }
  }
  return out;
}
