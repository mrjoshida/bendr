/* CPU-side per-scanline physical PLL sync model -> RGBA32F dispTex. */
import { CHANNELS } from "../core/params.js";
import { createPrng } from "../core/prng.js";
import { state, getCur } from "../core/state.js";
import { getGL } from "./context.js";
import { SROWS, SCHAN, targets } from "./targets.js";
import {
  NTSC_ACTIVE_LINE_US, NTSC_VISIBLE_FIELD_LINES, NTSC_LINE_PERIOD_S,
  DEFAULT_TAPE_PARAMS, tapeParamsFromWear, wowWaveformUs, timeBaseErrorUs, getTapeOverrides,
} from "./tape_model.js";

const SNC = 25;
export const syncState = {};
export const dispData = new Float32Array(SROWS * SCHAN * 4);
let syncSeed = null;
let syncOverrides = null;
const tauScratch = new Float64Array(SROWS);

export function setSyncModelOverrides(ov) {
  syncOverrides = ov ? { ...ov } : null;
}

function makeChannelRng(ci) {
  if (syncSeed === null) return Math.random;
  // Derive an independent deterministic stream per channel from (syncSeed, ci)
  return createPrng((syncSeed + Math.imul(ci + 1, 0x9E3779B1)) >>> 0);
}

function newSyncState(ci) {
  const rng = makeChannelRng(ci);
  return {
    rng,
    ou: new Float32Array(SNC),
    ouf: new Float32Array(SNC),
    ev: [],
    trackC: 0.65,
    trackV: 0,
    hunt: 0,
    huntPh: rng() * 6.28,
    clogC: 0.5 + (rng() - 0.5) * 0.5,
    clogV: 0,
    creaseJ: 0,
  };
}

function gaussR(rng) {
  return (rng() + rng() + rng() - 1.5) * 1.633;
}

export function setSyncSeed(seed) {
  if (seed === null || seed === undefined) {
    syncSeed = null;
  } else {
    const n = Number(seed);
    if (!Number.isFinite(n)) throw new Error("Invalid sync seed: " + seed);
    syncSeed = n >>> 0;
  }
  resetSyncState();
}

export function getSyncSeed() {
  return syncSeed;
}

export function resetSyncState(ch) {
  if (ch) delete syncState[ch];
  else {
    for (const k in syncState) delete syncState[k];
  }
}

function updatePhysicalSyncChannel(ch, ci, t, gen = 0) {
  const wear = getCur("tapeWear", ch) || 0;
  const rippleBurst = getCur("rippleBurst", ch) || 0;
  const ov = getTapeOverrides();
  const p = wear > 0 ? tapeParamsFromWear(wear) : { ...DEFAULT_TAPE_PARAMS, ...tapeParamsFromWear(0) };
  if (rippleBurst > 0.001 && (!ov || ov.ripple_us === undefined)) {
    p.ripple_us = Math.max(Number(p.ripple_us) || 0, rippleBurst * 0.6);
  }
  if (ov) Object.assign(p, ov);

  const seedBase = (syncSeed ?? 1) >>> 0;
  const frameId = state.frameNo >>> 0;
  const g = gen | 0;
  const tBase = (syncOverrides && syncOverrides.t_s !== undefined) ? Number(syncOverrides.t_s) : Math.max(0, t - 100);
  const phase = (p.phase !== undefined) ? Number(p.phase) : (frameId * 0.5);
  const rpl = SROWS / NTSC_VISIBLE_FIELD_LINES;
  const wow = wowWaveformUs(SROWS, rpl, p.tbe_wow_us, seedBase ^ (ci * 131), phase, g);
  const jitRng = p.tbe_jitter_us
    ? createPrng((seedBase ^ 0x4A177E52 ^ Math.imul(frameId + 1, 0x9E3779B1) ^ Math.imul(ci + 1, 0x85EBCA6B) ^ Math.imul(g + 1, 0xC2B2AE35)) >>> 0)
    : null;
  const skewDecay = Math.max(1e-6, Number(p.skew_decay_lines) || 12.0);
  const hsLines = Number(p.head_switch_lines) || 7;
  const hsUs = Number(p.head_switch_us) || 0;

  let flutter = null;
  if ((Number(p.sway_us) || 0) !== 0 || (Number(p.ripple_us) || 0) !== 0) {
    for (let r = 0; r < SROWS; r++) {
      const lineTop = (SROWS - 1 - r) * (NTSC_VISIBLE_FIELD_LINES / (SROWS - 1));
      tauScratch[r] = tBase + lineTop * NTSC_LINE_PERIOD_S;
    }
    flutter = timeBaseErrorUs(tauScratch, p, (seedBase + Math.imul(g, 1000003)) >>> 0, syncOverrides?.rippleEvents ?? null);
  }

  const off = ci * SROWS * 4;
  for (let r = 0; r < SROWS; r++) {
    const lineTop = (SROWS - 1 - r) * (NTSC_VISIBLE_FIELD_LINES / (SROWS - 1));
    let dxUs = wow[r];
    if (jitRng) dxUs += gaussR(jitRng) * (Number(p.tbe_jitter_us) || 0);
    if (p.skew_us) dxUs += Number(p.skew_us) * Math.exp(-lineTop / skewDecay);
    if (hsUs !== 0 && (NTSC_VISIBLE_FIELD_LINES - lineTop) <= hsLines) dxUs += hsUs;
    if (flutter) dxUs += flutter[r];
    const o = off + r * 4;
    dispData[o] = dxUs / NTSC_ACTIVE_LINE_US;
    dispData[o + 1] = 1;
    dispData[o + 2] = 0;
    dispData[o + 3] = 0;
  }
}

export function uploadPhysicalSyncGen(ch, ci, t, gen) {
  updatePhysicalSyncChannel(ch, ci, t, gen);
  const gl = getGL();
  if (!gl || !targets.dispTex) return;
  const off = ci * SROWS * 4;
  gl.bindTexture(gl.TEXTURE_2D, targets.dispTex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, ci, SROWS, 1, gl.RGBA, gl.FLOAT, dispData.subarray(off, off + SROWS * 4));
}

export function updateSyncChannel(ch, ci, dt, t) {
  const sigModel = getCur("sigModel", ch) || 0;
  if (sigModel >= 0.5) {
    updatePhysicalSyncChannel(ch, ci, t, 0);
    return;
  }
  if (!syncState[ch]) syncState[ch] = newSyncState(ci);
  const S = syncState[ch];
  const rng = S.rng || Math.random;
  const g = (id) => getCur(id, ch);
  const jit = g("jitter"), tear = g("tear"), tsz = g("tearSize"), wob = g("hWobble"), wfq = g("wobbleFreq"),
        wow = g("tapeWow"), wowR = g("wowRate"), flut = g("flutter"), trk = g("tracking"),
        tph = g("trackPhase"), hunt = g("trackHunt"), hsw = g("headSwitch"), sp = g("tapeSpeed"),
        stre = g("tapeStretch"), crs = g("crease"), crsP = g("creasePos"), clog = g("headClog"), azi = g("azimuth");
  const sdt = Math.min(dt, 0.05), rq = Math.sqrt(sdt);
  for (let i = 0; i < SNC; i++) {
    S.ou[i] += -6 * S.ou[i] * sdt + 2.4 * rq * gaussR(rng);
    S.ouf[i] += -45 * S.ouf[i] * sdt + 10 * rq * gaussR(rng);
  }
  const rate = tear * tear * 15 + trk * 1.1 + sp * 0.6;
  if (rng() < rate * sdt && S.ev.length < 10) {
    const whole = rng() < 0.18;
    S.ev.push({
      t0: t,
      r0: whole ? SROWS - 1 : Math.floor(rng() * SROWS),
      A: (0.05 + 0.45 * rng() * rng()) * (rng() < 0.5 ? -1 : 1) * (0.35 + 0.65 * tear),
      L: (10 + tsz * 90) * (0.5 + rng()) * (whole ? 6 : 1),
      rel: 0.08 + rng() * 0.5,
      env: 0,
    });
  }
  const syncLatch = state.switches.syncLatch;
  for (const ev of S.ev) {
    const age = t - ev.t0;
    ev.env = syncLatch
      ? Math.min(age / 0.03, 1)
      : Math.min(age / 0.03, 1) * Math.exp(-Math.max(0, age - 0.03) / ev.rel);
  }
  if (syncLatch) {
    while (S.ev.length > 10) S.ev.shift();
  } else {
    S.ev = S.ev.filter((ev) => ev.env > 0.012);
  }
  S.trackV += -0.6 * S.trackV * sdt + 0.35 * rq * gaussR(rng);
  S.trackC += S.trackV * sdt * 0.25;
  if (S.trackC < 0.08) { S.trackC = 0.08; S.trackV = Math.abs(S.trackV); }
  if (S.trackC > 0.92) { S.trackC = 0.92; S.trackV = -Math.abs(S.trackV); }
  S.huntPh += sdt * (0.35 + hunt * 2.4);
  const huntTri = Math.abs(((S.huntPh * 0.5) % 1) * 2 - 1);
  S.hunt = hunt * (huntTri - 0.5) * 0.55 + hunt * 0.10 * Math.sin(S.huntPh * 9.3);
  const bandC = Math.min(0.97, Math.max(0.03, S.trackC + tph * 0.45 + S.hunt));
  S.clogV += -0.25 * S.clogV * sdt + 0.10 * rq * gaussR(rng);
  S.clogC += S.clogV * sdt * 0.2;
  if (S.clogC < 0.05) { S.clogC = 0.05; S.clogV = Math.abs(S.clogV); }
  if (S.clogC > 0.95) { S.clogC = 0.95; S.clogV = -Math.abs(S.clogV); }
  S.creaseJ += (gaussR(rng) * 0.5 - S.creaseJ) * Math.min(1, sdt * 22);
  const hsRows = Math.max(0, Math.floor(SROWS * 0.05 * hsw * (1.0 + sp)));
  const bw = 0.035 + 0.05 * trk + hunt * 0.02;
  const wowF1 = 5.2 * (0.25 + wowR * 3.0), wowF2 = 17.0 * (0.25 + wowR * 3.0);
  const wowT1 = t * 0.9 * (0.3 + wowR * 2.6), wowT2 = t * 1.4 * (0.3 + wowR * 2.6);
  const clogW = 0.012 + clog * 0.075, creaseW = 0.006 + crs * 0.03;
  const off = ci * SROWS * 4;
  for (let r = 0; r < SROWS; r++) {
    const fy = r / SROWS;
    let d = (Math.sin(fy * wowF1 + wowT1) + 0.6 * Math.sin(fy * wowF2 - wowT2)) * 0.006 * wow
          + Math.sin(fy * (6.0 + wfq * 80.0) + t * 4.2) * 0.013 * wob;
    if (flut > 0.003) d += Math.sin(fy * (120.0 + flut * 420.0) + t * 37.0) * 0.004 * flut
                        + Math.sin(fy * (311.0) - t * 61.0) * 0.0022 * flut;
    if (stre > 0.003) { const k = 1.0 - fy; d += k * k * 0.06 * stre; }
    const xc = fy * (SNC - 1), ic = Math.min(SNC - 2, Math.floor(xc)), fc = xc - ic;
    const sm = fc * fc * (3 - 2 * fc);
    const ouv = S.ou[ic] * (1 - sm) + S.ou[ic + 1] * sm;
    const oufv = S.ouf[ic] * (1 - sm) + S.ouf[ic + 1] * sm;
    if (jit > 0.0005) d += ouv * 0.004 * (0.12 + jit);
    const g0 = (fy - bandC) / bw;
    const bp = Math.exp(-g0 * g0);
    d += bp * trk * oufv * 0.02;
    let ng = bp * trk * (0.3 + 0.4 * Math.abs(oufv));
    let hf = bp * trk * 0.35 + sp * 0.12;
    for (const ev of S.ev) {
      if (r <= ev.r0) d += ev.A * ev.env * Math.exp(-(ev.r0 - r) / ev.L);
    }
    if (r < hsRows) {
      const k = (hsRows - r) / hsRows;
      d += (0.045 * k * k + 0.02 * k * oufv) * hsw;
      ng += hsw * 0.9 * k * k;
      hf += hsw * 0.5 * k;
    }
    if (clog > 0.003) {
      const gc = (fy - S.clogC) / clogW;
      const cb = Math.exp(-gc * gc);
      ng += cb * clog * 1.5;
      hf += cb * clog;
    }
    if (crs > 0.003) {
      const gk = (fy - crsP) / creaseW;
      const cb = Math.exp(-gk * gk);
      d += cb * crs * (0.09 + 0.05 * S.creaseJ);
      ng += cb * crs * 0.8;
      hf += cb * crs * 0.7;
    }
    if (azi > 0.003) hf += azi * 0.75 * (r % 2);
    const gn = 1 - Math.min(0.38, Math.abs(d) * 2.0) - Math.min(0.5, ng * 0.18);
    const o = off + r * 4;
    dispData[o] = d;
    dispData[o + 1] = gn;
    dispData[o + 2] = ng;
    dispData[o + 3] = Math.min(1, hf);
  }
  const rippleBurst = getCur("rippleBurst", ch) || 0;
  if (rippleBurst > 0.001) {
    const tBase = (syncOverrides && syncOverrides.t_s !== undefined) ? Number(syncOverrides.t_s) : Math.max(0, t - 100);
    for (let r = 0; r < SROWS; r++) {
      const lineTop = (SROWS - 1 - r) * (NTSC_VISIBLE_FIELD_LINES / (SROWS - 1));
      tauScratch[r] = tBase + lineTop * NTSC_LINE_PERIOD_S;
    }
    const fl = timeBaseErrorUs(tauScratch, { ripple_us: rippleBurst * 0.6 }, (syncSeed ?? 1) >>> 0, syncOverrides?.rippleEvents ?? null);
    for (let r = 0; r < SROWS; r++) dispData[off + r * 4] += fl[r] / NTSC_ACTIVE_LINE_US;
  }
}

export function updateSyncModel(dt, t, live) {
  for (let ci = 0; ci < CHANNELS.length && ci < SCHAN; ci++) {
    if (live && !live[CHANNELS[ci]]) continue;
    updateSyncChannel(CHANNELS[ci], ci, dt, t);
  }
  const gl = getGL();
  gl.bindTexture(gl.TEXTURE_2D, targets.dispTex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SROWS, SCHAN, gl.RGBA, gl.FLOAT, dispData);
}
