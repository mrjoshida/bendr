/* Multi-pass 35mm film print pipeline (MTF, 3-scale halation, Kodak 2383, grain, ODT)
   ported from workspace/film_kit/film_stock_gl.py. */
import { state, getCur } from "../core/state.js";
import { getGL, getPrograms, hasFloatRT, U } from "./context.js";
import { makeRT, freeRT, registerTargetCleaner } from "./targets.js";
import { drawQuad } from "./uniforms.js";
import { resolveFilmPreset } from "./film_presets.js";

let fboPool = null;
let filmOverrides = null;
let filmFrameIdxOverride = null;

export function setFilmOverrides(ov) {
  filmOverrides = ov ? { ...ov } : null;
}

export function setFilmFrameIndex(idx) {
  filmFrameIdxOverride = (idx === null || idx === undefined) ? null : Number(idx);
}

export function freeFilmTargets() {
  if (!fboPool) return;
  for (const k of Object.keys(fboPool.fbos)) freeRT(fboPool.fbos[k]);
  fboPool = null;
}
registerTargetCleaner(freeFilmTargets);

function makeFilmRT(w, h) {
  const gl = getGL();
  if (!gl || !hasFloatRT()) return makeRT(w, h, false);
  if (!gl.getExtension("OES_texture_float_linear")) return makeRT(w, h, true);
  const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
  gl.bindTexture(gl.TEXTURE_2D, prevTex);
  if (!ok) {
    gl.deleteTexture(tex);
    gl.deleteFramebuffer(fbo);
    return makeRT(w, h, true);
  }
  return { tex, fbo, w, h, float16: true };
}

function ensureFilmPool(w, h) {
  if (fboPool && fboPool.w === w && fboPool.h === h) return fboPool;
  freeFilmTargets();
  const hw = Math.max(1, Math.floor(w / 2));
  const hh = Math.max(1, Math.floor(h / 2));
  const qw = Math.max(1, Math.floor(w / 4));
  const qh = Math.max(1, Math.floor(h / 4));
  const mk = (rw, rh) => makeFilmRT(rw, rh);
  const fbos = {
    linOrig: mk(w, h),
    linMtf: mk(w, h),
    hal1a: mk(w, h),
    hal1b: mk(w, h),
    hal2a: mk(hw, hh),
    hal2b: mk(hw, hh),
    hal3a: mk(qw, qh),
    hal3b: mk(qw, qh),
    noiseA: mk(w, h),
    noiseB: mk(w, h),
    out: mk(w, h),
  };
  for (const k of Object.keys(fbos)) {
    if (!fbos[k]) {
      for (const j of Object.keys(fbos)) freeRT(fbos[j]);
      return null;
    }
  }
  fboPool = { w, h, hw, hh, qw, qh, fbos };
  return fboPool;
}

function drawGauss1D(pr, srcTex, dstRT, dirX, dirY, sigma, radius, padMode) {
  const gl = getGL();
  gl.bindFramebuffer(gl.FRAMEBUFFER, dstRT.fbo);
  gl.viewport(0, 0, dstRT.w, dstRT.h);
  gl.useProgram(pr.prog);
  gl.uniform2f(U(pr, "u_res"), dstRT.w, dstRT.h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, srcTex);
  gl.uniform1i(U(pr, "u_tex"), 0);
  gl.uniform2f(U(pr, "u_dir"), dirX, dirY);
  gl.uniform1f(U(pr, "u_sigma"), sigma);
  gl.uniform1i(U(pr, "u_radius"), radius);
  gl.uniform1i(U(pr, "u_padMode"), padMode);
  drawQuad();
}

export function resolveActiveFilmParams() {
  const stock = Math.round(getCur("filmStock", "A") || 0);
  const ov = filmOverrides || {};
  const hdrOverride = getCur("filmHdrBoost", "A");
  const mtfOverride = getCur("filmMtf", "A");
  const halOverride = getCur("filmHalation", "A");
  const active = stock >= 1 || hdrOverride > 1e-4 || mtfOverride > 1e-4 || halOverride > 1e-4 || Boolean(filmOverrides);
  if (!active) return null;

  const p = resolveFilmPreset(stock, ov);
  if (ov.hdr_boost === undefined && hdrOverride > 1e-4) p.hdr_boost = hdrOverride;
  if (ov.mtf === undefined && mtfOverride > 1e-4) p.mtf = mtfOverride;
  if (ov.hal_strength === undefined && halOverride > 1e-4) p.hal_strength = halOverride;
  if (stock === 0 && !filmOverrides) {
    // Allow using filmMtf / filmHalation cleanly when no stock curve is chosen
    p.warmth = 0;
    p.toe = 0;
    p.vignette = 0;
    p.grain_amp = 0;
  }
  return p;
}

/**
 * Execute film_stock_gl.py physical stack on `inTex` (w x h) and return `{ rt, tex }`.
 */
export function runFilmPass(inTex, w, h, { isLinear = false, outLinear = false, dstRT = null } = {}) {
  const params = resolveActiveFilmParams();
  if (!params) return null;
  const gl = getGL();
  const progs = getPrograms();
  const pool = ensureFilmPool(w, h);
  if (!pool) return null;

  const { fbos, hw, hh, qw, qh } = pool;
  const scaleW = w / 1280.0;
  const hadBlend = gl.isEnabled(gl.BLEND);
  if (hadBlend) gl.disable(gl.BLEND);

  // Pass 1a: sRGB EOTF + hdr_boost (or linear passthrough)
  {
    const pr = progs.FILM_LIN_HDR;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbos.linOrig.fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(pr.prog);
    gl.uniform2f(U(pr, "u_res"), w, h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inTex);
    gl.uniform1i(U(pr, "u_src"), 0);
    gl.uniform1f(U(pr, "u_hdrBoost"), params.hdr_boost);
    gl.uniform1f(U(pr, "u_isLinear"), isLinear ? 1 : 0);
    drawQuad();
  }

  // Pass 1b & 1c: Separable Optical MTF
  const mtfSig = Math.max(0.35, 0.75 * scaleW);
  const mtfRad = Math.min(6, Math.max(2, Math.ceil(3.0 * mtfSig)));
  drawGauss1D(progs.GAUSS1D, fbos.linOrig.tex, fbos.hal1a, 1.0 / w, 0.0, mtfSig, mtfRad, 0);
  {
    const pr = progs.FILM_MTF;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbos.linMtf.fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(pr.prog);
    gl.uniform2f(U(pr, "u_res"), w, h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fbos.linOrig.tex);
    gl.uniform1i(U(pr, "u_linOrig"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, fbos.hal1a.tex);
    gl.uniform1i(U(pr, "u_blurH"), 1);
    gl.uniform2f(U(pr, "u_dir"), 0.0, 1.0 / h);
    gl.uniform1f(U(pr, "u_sigma"), mtfSig);
    gl.uniform1i(U(pr, "u_radius"), mtfRad);
    gl.uniform1f(U(pr, "u_mtf"), params.mtf);
    drawQuad();
  }

  // Pass 2: Halation Excitation
  {
    const pr = progs.FILM_EXCITE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbos.hal1a.fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(pr.prog);
    gl.uniform2f(U(pr, "u_res"), w, h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fbos.linMtf.tex);
    gl.uniform1i(U(pr, "u_lin"), 0);
    gl.uniform1f(U(pr, "u_halThresh"), params.hal_thresh);
    drawQuad();
  }

  // Passes 3-7: 3-scale separable exponential/Gaussian halation (u_padMode = 1 zeroPad)
  const s1 = Math.max(1.0, 3.0 * scaleW);
  const r1 = Math.min(48, Math.max(4, Math.ceil(3.0 * s1)));
  drawGauss1D(progs.GAUSS1D, fbos.hal1a.tex, fbos.hal1b, 1.0 / w, 0.0, s1, r1, 1);
  drawGauss1D(progs.GAUSS1D, fbos.hal1b.tex, fbos.hal1a, 0.0, 1.0 / h, s1, r1, 1);

  const s2 = Math.max(1.5, 5.81 * scaleW);
  const r2 = Math.min(48, Math.max(6, Math.ceil(3.0 * s2)));
  drawGauss1D(progs.GAUSS1D, fbos.hal1a.tex, fbos.hal2b, 1.0 / hw, 0.0, s2, r2, 1);
  drawGauss1D(progs.GAUSS1D, fbos.hal2b.tex, fbos.hal2a, 0.0, 1.0 / hh, s2, r2, 1);

  const s3 = Math.max(2.0, 8.485 * scaleW);
  const r3 = Math.min(48, Math.max(8, Math.ceil(3.0 * s3)));
  drawGauss1D(progs.GAUSS1D, fbos.hal2a.tex, fbos.hal3b, 1.0 / qw, 0.0, s3, r3, 1);
  drawGauss1D(progs.GAUSS1D, fbos.hal3b.tex, fbos.hal3a, 0.0, 1.0 / qh, s3, r3, 1);

  // Grain passes (if grain_amp > 1e-5 and black_guard > 1e-5)
  if (params.grain_amp > 1e-5 && params.black_guard > 1e-5) {
    const fIdx = filmFrameIdxOverride !== null ? filmFrameIdxOverride : Math.max(0, (state.frameNo | 0) - 1);
    const prGen = progs.FILM_GRAIN_GEN;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbos.noiseA.fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(prGen.prog);
    gl.uniform2f(U(prGen, "u_res"), w, h);
    gl.uniform1ui(U(prGen, "u_seed"), ((fIdx >>> 0) + 1) >>> 0);
    drawQuad();

    const gScale = scaleW * params.grain_size;
    const sigR = Math.max(0.25, 0.72 * gScale);
    const sigG = Math.max(0.20, 0.42 * gScale);
    const sigB = Math.max(0.35, 1.15 * gScale);
    const gRad = Math.min(8, Math.max(3, Math.ceil(3.0 * sigB)));
    const prBlur = progs.FILM_GRAIN_BLUR;
    const drawGB = (tex, dst, dx, dy) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, w, h);
      gl.useProgram(prBlur.prog);
      gl.uniform2f(U(prBlur, "u_res"), w, h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(U(prBlur, "u_tex"), 0);
      gl.uniform2f(U(prBlur, "u_dir"), dx, dy);
      gl.uniform3f(U(prBlur, "u_sigmas"), sigR, sigG, sigB);
      gl.uniform1i(U(prBlur, "u_radius"), gRad);
      drawQuad();
    };
    drawGB(fbos.noiseA.tex, fbos.noiseB, 1.0 / w, 0.0);
    drawGB(fbos.noiseB.tex, fbos.noiseA, 0.0, 1.0 / h);
  }

  // Pass 8: Final Composite
  const target = dstRT || fbos.out;
  const prF = progs.FILM_FINAL;
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
  gl.viewport(0, 0, target.w, target.h);
  gl.useProgram(prF.prog);
  gl.uniform2f(U(prF, "u_res"), target.w, target.h);
  const bindUnit = (u, name, tex) => {
    gl.activeTexture(gl.TEXTURE0 + u);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(U(prF, name), u);
  };
  bindUnit(0, "u_lin", fbos.linMtf.tex);
  bindUnit(1, "u_halCore", fbos.hal1a.tex);
  bindUnit(2, "u_halMid", fbos.hal2a.tex);
  bindUnit(3, "u_halWide", fbos.hal3a.tex);
  bindUnit(4, "u_grainTex", fbos.noiseA.tex);
  gl.uniform1f(U(prF, "u_halStrength"), params.hal_strength);
  gl.uniform1f(U(prF, "u_warmth"), params.warmth);
  gl.uniform1f(U(prF, "u_toe"), params.toe);
  gl.uniform1f(U(prF, "u_vignette"), params.vignette);
  gl.uniform1f(U(prF, "u_grainAmp"), params.grain_amp);
  gl.uniform1f(U(prF, "u_grainChroma"), params.grain_chroma);
  gl.uniform1f(U(prF, "u_blackGuard"), params.black_guard);
  gl.uniform1f(U(prF, "u_outLinear"), outLinear ? 1 : 0);
  drawQuad();
  if (hadBlend) gl.enable(gl.BLEND);
  return target;
}
