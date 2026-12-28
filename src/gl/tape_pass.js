/* GPU NTSC VHS pass orchestrator (sigModel=1) backed by tape_model.js causal Butterworth kernels. */
import { CHANNELS } from "../core/params.js";
import { createPrng } from "../core/prng.js";
import { state, getCur } from "../core/state.js";
import { getGL, getPrograms, hasFloatRT, U } from "./context.js";
import { SROWS, targets, makeRT, freeRT, registerTargetCleaner } from "./targets.js";
import { drawQuad } from "./uniforms.js";
import { getSyncSeed, uploadPhysicalSyncGen } from "./sync_model.js";
import {
  NTSC_ACTIVE_LINE_US, NTSC_VISIBLE_FIELD_LINES, TAPE_KERN_LEN,
  DEFAULT_TAPE_PARAMS, tapeParamsFromWear, buildTapeKernels,
  setTapeOverrides as setSharedTapeOverrides, getTapeOverrides,
} from "./tape_model.js";

let kernTex = null;
let kernCacheKey = "";
let tapePingA = null;
let tapePingB = null;

export function setTapeOverrides(ov) {
  setSharedTapeOverrides(ov);
  kernCacheKey = "";
}

export function freeTapeTargets() {
  const gl = getGL();
  if (kernTex && gl) gl.deleteTexture(kernTex);
  kernTex = null;
  kernCacheKey = "";
  freeRT(tapePingA); tapePingA = null;
  freeRT(tapePingB); tapePingB = null;
}
registerTargetCleaner(freeTapeTargets);

function ensureTapePool(w, h) {
  const useFloat = hasFloatRT();
  if (!tapePingA || tapePingA.w !== w || tapePingA.h !== h || tapePingA.float16 !== useFloat) {
    freeRT(tapePingA);
    tapePingA = makeRT(w, h, useFloat);
  }
  if (!tapePingB || tapePingB.w !== w || tapePingB.h !== h || tapePingB.float16 !== useFloat) {
    freeRT(tapePingB);
    tapePingB = makeRT(w, h, useFloat);
  }
  return tapePingA && tapePingB;
}

export function resolveEffectiveTapeParams(ch) {
  const wear = getCur("tapeWear", ch) || 0;
  const rippleBurst = getCur("rippleBurst", ch) || 0;
  const tapeOverrides = getTapeOverrides();
  const p = wear > 0 ? tapeParamsFromWear(wear) : { ...DEFAULT_TAPE_PARAMS, ...tapeParamsFromWear(0) };
  if (wear <= 0 && !tapeOverrides) {
    // Allow explicit legacy knobs with sigModel=1 when wear=0 if user dials tracking/noise/chromaBleed
    const cb = getCur("chromaBleed", ch) || 0;
    const cd = getCur("chromaDelay", ch) || 0;
    const ring = getCur("ringing", ch) || 0;
    const sn = getCur("signalNoise", ch) || 0;
    const cn = getCur("chromaNoise", ch) || 0;
    const tr = getCur("tracking", ch) || 0;
    const drp = getCur("dropout", ch) || 0;
    const gl = getCur("genLoss", ch) || 0;
    if (cb > 0.001 || Math.abs(cd) > 0.001 || ring > 0.001 || sn > 0.001 || cn > 0.001 || tr > 0.001 || drp > 0.001 || gl > 0.001) {
      p.generations = Math.max(1, Math.round(getCur("genCount", ch) || 1));
      p.luma_bw_mhz = 3.0 - 0.8 * cb;
      p.chroma_bw_mhz = 0.5 - 0.15 * cb;
      p.chroma_lag_us = cd * 0.45;
      p.peaking = ring;
      p.comb = cb > 0.01 ? 1.0 : 0.0;
      p.luma_snr_db = sn > 0 ? -20 * Math.log10(Math.max(1e-4, sn * 0.15)) : 120;
      p.chroma_snr_db = cn > 0 ? -20 * Math.log10(Math.max(1e-4, cn * 0.15)) : 120;
      p.noise_gain = (sn > 0 || cn > 0) ? 1.0 : 0.0;
      p.tracking = tr;
      p.dropouts_per_frame = drp * 3.0;
    }
  }
  if (rippleBurst > 0.001 && (!tapeOverrides || tapeOverrides.ripple_us === undefined)) {
    p.ripple_us = Math.max(Number(p.ripple_us) || 0, rippleBurst * 0.6);
  }
  if (tapeOverrides) {
    Object.assign(p, tapeOverrides);
  }
  if (p.generations === 0 && (!tapeOverrides || tapeOverrides.generations === undefined)) {
    const anyTbeOrMod = rippleBurst > 0.001
      || (Number(p.ripple_us) || 0) !== 0
      || (Number(p.sway_us) || 0) !== 0
      || (Number(p.tbe_wow_us) || 0) !== 0
      || (Number(p.tbe_jitter_us) || 0) !== 0
      || (Number(p.skew_us) || 0) !== 0
      || (Number(p.head_switch_us) || 0) !== 0
      || (Number(p.tracking) || 0) > 0.001
      || (Number(p.dropouts_per_frame) || 0) > 0.001;
    if (anyTbeOrMod) p.generations = 1;
  }
  return p;
}

function uploadKernTex(gl, widthPx, p) {
  const key = `${widthPx}|${p.luma_bw_mhz}|${p.chroma_bw_mhz}|${p.luma_order}|${p.chroma_order}|${p.chroma_lag_us}|${p.peaking}`;
  if (!kernTex) {
    kernTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, kernTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    kernCacheKey = "";
  }
  if (key !== kernCacheKey) {
    const { texData } = buildTapeKernels(widthPx, p);
    gl.bindTexture(gl.TEXTURE_2D, kernTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TAPE_KERN_LEN, 2, 0, gl.RGBA, gl.FLOAT, texData);
    kernCacheKey = key;
  }
}

export function runTapePass(inTex, dstRT, now, ch) {
  const gl = getGL();
  const progs = getPrograms();
  const p = resolveEffectiveTapeParams(ch);
  const gens = Math.max(0, Math.round(p.generations || 0));
  if (gens === 0) {
    // Exact identity when tapeWear == 0 and no active overrides
    const prC = progs.COPY;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dstRT.fbo);
    gl.viewport(0, 0, dstRT.w, dstRT.h);
    gl.useProgram(prC.prog);
    gl.uniform2f(U(prC, "u_res"), dstRT.w, dstRT.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inTex);
    gl.uniform1i(U(prC, "u_tex"), 0);
    drawQuad();
    return;
  }
  if (!ensureTapePool(dstRT.w, dstRT.h)) return;
  uploadKernTex(gl, dstRT.w, p);

  const ci = Math.max(0, CHANNELS.indexOf(ch));
  const seedBase = (getSyncSeed() ?? 1) >>> 0;
  const frameId = state.frameNo >>> 0;
  const pxPerUs = dstRT.w / NTSC_ACTIVE_LINE_US;
  const ng = Math.max(0, Number(p.noise_gain) || 0);
  const lumaSig = p.luma_snr_db < 120 ? Math.pow(10, -p.luma_snr_db / 20) * ng : 0;
  const chromaSig = p.chroma_snr_db < 120 ? Math.pow(10, -p.chroma_snr_db / 20) * ng : 0;

  // Compute smooth tracking bar vertical position across phase
  let trackPos = 0.5;
  const tracking = Math.max(0, Math.min(1, Number(p.tracking) || 0));
  if (tracking > 0.001) {
    const phase = (getCur("trackPhase", ch) || 0) + (now - 100) * 0.4;
    const k0 = Math.floor(phase);
    const fr = phase - k0;
    const p0 = createPrng((seedBase ^ Math.imul(k0 + 1024, 0x9E3779B1)) >>> 0)();
    const p1 = createPrng((seedBase ^ Math.imul(k0 + 1025, 0x9E3779B1)) >>> 0)();
    trackPos = 1.0 - (p0 * (1 - fr) + p1 * fr);
  }
  const hsRows = Math.round((Number(p.head_switch_lines) || 7) * (dstRT.h / NTSC_VISIBLE_FIELD_LINES));
  const hsFrac = (Number(p.head_switch_us) || 0) / NTSC_ACTIVE_LINE_US;
  const pr = progs.TAPE;

  const hadBlend = gl.isEnabled(gl.BLEND);
  if (hadBlend) gl.disable(gl.BLEND);

  const clampedLumaSnr = Number.isFinite(p.luma_snr_db) ? Math.min(120.0, Number(p.luma_snr_db)) : 120.0;
  let curTex = inTex;
  for (let g = 0; g < gens; g++) {
    if (g > 0) uploadPhysicalSyncGen(ch, ci, now, g);
    // Pass 0: horizontal causal Butterworth filter -> tapePingA (YIQ)
    gl.bindFramebuffer(gl.FRAMEBUFFER, tapePingA.fbo);
    gl.viewport(0, 0, tapePingA.w, tapePingA.h);
    gl.useProgram(pr.prog);
    gl.uniform2f(U(pr, "u_res"), tapePingA.w, tapePingA.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, curTex);
    gl.uniform1i(U(pr, "u_tex"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, kernTex);
    gl.uniform1i(U(pr, "u_kernTex"), 1);
    gl.uniform1i(U(pr, "u_pass"), 0);
    gl.uniform1f(U(pr, "u_chromaGain"), Number(p.chroma_gain ?? 1.0));
    drawQuad();

    // Pass 1: comb + TBE shift + FM noise + dropouts + tracking -> RGB
    const isLast = g === gens - 1;
    const outFbo = isLast ? dstRT : tapePingB;
    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo.fbo);
    gl.viewport(0, 0, outFbo.w, outFbo.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tapePingA.tex);
    gl.uniform1i(U(pr, "u_tex"), 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, targets.dispTex);
    gl.uniform1i(U(pr, "u_dispT"), 2);
    gl.uniform1f(U(pr, "u_rows"), SROWS);
    gl.uniform1f(U(pr, "u_chanIdx"), ci);
    gl.uniform1i(U(pr, "u_pass"), 1);
    gl.uniform1f(U(pr, "u_comb"), Number(p.comb ?? 1.0));
    gl.uniform1f(U(pr, "u_lumaSigma"), lumaSig);
    gl.uniform1f(U(pr, "u_chromaSigma"), chromaSig);
    gl.uniform1f(U(pr, "u_lumaSnrDb"), clampedLumaSnr);
    gl.uniform1f(U(pr, "u_noiseGain"), ng);
    gl.uniform1f(U(pr, "u_tracking"), tracking);
    gl.uniform1f(U(pr, "u_trackPos"), trackPos);
    gl.uniform1f(U(pr, "u_dropRate"), Number(p.dropouts_per_frame) || 0);
    gl.uniform1f(U(pr, "u_headSwitchRows"), hsRows);
    gl.uniform1f(U(pr, "u_headSwitchNoiseGain"), Number(p.head_switch_noise_gain) || 1.0);
    gl.uniform1f(U(pr, "u_headSwitchFrac"), hsFrac);
    gl.uniform1ui(U(pr, "u_genIdx"), g >>> 0);
    gl.uniform1f(U(pr, "u_isLastGen"), isLast ? 1.0 : 0.0);
    gl.uniform1ui(U(pr, "u_frameId"), frameId);
    gl.uniform1ui(U(pr, "u_seed"), seedBase);
    drawQuad();
    curTex = outFbo.tex;
    void pxPerUs;
  }
  if (gens > 1 && state.switches.probeMode > 0) uploadPhysicalSyncGen(ch, ci, now, 0);
  if (hadBlend) gl.enable(gl.BLEND);
}
