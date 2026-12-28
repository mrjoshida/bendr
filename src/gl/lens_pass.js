/* Scene-linear thin-lens disc bokeh (disc_psf) and energy-conserving glare/halation mixture (psf_mix)
   ported from mediaphys/lens.py & mediaphys/glare.py. */
import { getCur } from "../core/state.js";
import { getGL, getPrograms, hasFloatRT, U } from "./context.js";
import { makeRT, freeRT, registerTargetCleaner } from "./targets.js";
import { drawQuad } from "./uniforms.js";
import { buildDiscPsf, validatePsfMix } from "./lens_model.js";

let psfTex = null;
let psfCacheKey = "";
let psfKsize = 1;

let discLinRT = null;
let discDownRT = null;
let discWorkRT = null;
let discRT = null;
let mixOutRT = null;
let blurTmpRT = null;
let blurDownRTs = [];
let blurRTs = [];
let blurAccRT = null;

let glareComponentsOverride = null;

export function setGlareComponents(comps) {
  glareComponentsOverride = comps ? validatePsfMix(comps) : null;
}

export function getGlareComponentsOverride() {
  return glareComponentsOverride;
}

export function freeLensTargets() {
  const gl = getGL();
  if (psfTex && gl) gl.deleteTexture(psfTex);
  psfTex = null;
  psfCacheKey = "";
  freeRT(discLinRT); discLinRT = null;
  freeRT(discDownRT); discDownRT = null;
  freeRT(discWorkRT); discWorkRT = null;
  freeRT(discRT); discRT = null;
  freeRT(mixOutRT); mixOutRT = null;
  freeRT(blurTmpRT); blurTmpRT = null;
  freeRT(blurAccRT); blurAccRT = null;
  for (const r of blurDownRTs) freeRT(r);
  blurDownRTs = [];
  for (const r of blurRTs) freeRT(r);
  blurRTs = [];
}
registerTargetCleaner(freeLensTargets);

function ensureRT(cur, w, h) {
  const useFloat = hasFloatRT();
  if (cur && cur.w === w && cur.h === h && cur.float16 === useFloat) return cur;
  freeRT(cur);
  return makeRT(w, h, useFloat);
}

function drawGauss1D(pr, srcTex, dstRT, dirX, dirY, sigma, radius) {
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
  gl.uniform1i(U(pr, "u_padMode"), 2); // reflect mode preserving exact energy & centroid
  drawQuad();
}

/**
 * Render thin-lens disc bokeh convolution on `inTex` -> returns `{ rt, tex }`.
 */
export function runDiscPsfPass(inTex, w, h, { isLinear = false, outDelinearize = false, catEye = 0.0 } = {}) {
  const diam = getCur("cocPx", "A") || 0;
  if (!(diam > 1.0)) return null;
  const gl = getGL();
  const progs = getPrograms();

  // Downsample scale if ksize would exceed 49 (GPU 49x49 cap)
  let scale = 1;
  if (diam > 46 && diam <= 92) scale = 2;
  else if (diam > 92) scale = 4;
  const effDiam = diam / scale;
  const key = `${effDiam.toFixed(3)}|${catEye.toFixed(3)}`;
  if (!psfTex) {
    psfTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, psfTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    psfCacheKey = "";
  }
  if (key !== psfCacheKey) {
    const { ksize, data } = buildDiscPsf(effDiam, catEye);
    psfKsize = ksize;
    gl.bindTexture(gl.TEXTURE_2D, psfTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, ksize, ksize, 0, gl.RED, gl.FLOAT, data);
    psfCacheKey = key;
  }

  const hadBlend = gl.isEnabled(gl.BLEND);
  if (hadBlend) gl.disable(gl.BLEND);
  try {
    let src = inTex;
    let rw = w, rh = h;
    let linIn = isLinear;
    if (scale > 1) {
      rw = Math.max(1, Math.round(w / scale));
      rh = Math.max(1, Math.round(h / scale));
      discLinRT = ensureRT(discLinRT, w, h);
      discDownRT = ensureRT(discDownRT, rw, rh);
      discWorkRT = ensureRT(discWorkRT, rw, rh);
      discRT = ensureRT(discRT, w, h);
      if (!discLinRT || !discDownRT || !discWorkRT || !discRT) return null;

      // Linearize first on full-res into discLinRT, then downsample cleanly to discDownRT
      const pr = progs.DISC_PSF;
      gl.bindFramebuffer(gl.FRAMEBUFFER, discLinRT.fbo);
      gl.viewport(0, 0, w, h);
      gl.useProgram(pr.prog);
      gl.uniform2f(U(pr, "u_res"), w, h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, inTex);
      gl.uniform1i(U(pr, "u_tex"), 0);
      gl.uniform1i(U(pr, "u_ksize"), 1);
      gl.uniform1f(U(pr, "u_linearize"), isLinear ? 0 : 1);
      gl.uniform1f(U(pr, "u_delinearize"), 0);
      drawQuad();

      const prC = progs.COPY;
      gl.bindFramebuffer(gl.FRAMEBUFFER, discDownRT.fbo);
      gl.viewport(0, 0, rw, rh);
      gl.useProgram(prC.prog);
      gl.uniform2f(U(prC, "u_res"), rw, rh);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, discLinRT.tex);
      gl.uniform1i(U(prC, "u_tex"), 0);
      drawQuad();
      src = discDownRT.tex;
      linIn = true;
    } else {
      discRT = ensureRT(discRT, w, h);
      if (!discRT) return null;
    }

    const workRT = scale > 1 ? discWorkRT : discRT;
    const pr = progs.DISC_PSF;
    gl.bindFramebuffer(gl.FRAMEBUFFER, workRT.fbo);
    gl.viewport(0, 0, rw, rh);
    gl.useProgram(pr.prog);
    gl.uniform2f(U(pr, "u_res"), rw, rh);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src);
    gl.uniform1i(U(pr, "u_tex"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, psfTex);
    gl.uniform1i(U(pr, "u_psfTex"), 1);
    gl.uniform1i(U(pr, "u_ksize"), psfKsize);
    gl.uniform1f(U(pr, "u_linearize"), linIn ? 0 : 1);
    gl.uniform1f(U(pr, "u_delinearize"), (scale === 1 && outDelinearize) ? 1 : 0);
    drawQuad();

    if (scale > 1) {
      const prC = progs.COPY;
      gl.bindFramebuffer(gl.FRAMEBUFFER, discRT.fbo);
      gl.viewport(0, 0, w, h);
      gl.useProgram(prC.prog);
      gl.uniform2f(U(prC, "u_res"), w, h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, workRT.tex);
      gl.uniform1i(U(prC, "u_tex"), 0);
      drawQuad();
      if (outDelinearize) {
        const prD = progs.DISC_PSF;
        gl.bindFramebuffer(gl.FRAMEBUFFER, discLinRT.fbo);
        gl.viewport(0, 0, w, h);
        gl.useProgram(prD.prog);
        gl.uniform2f(U(prD, "u_res"), w, h);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, discRT.tex);
        gl.uniform1i(U(prD, "u_tex"), 0);
        gl.uniform1i(U(prD, "u_ksize"), 1);
        gl.uniform1f(U(prD, "u_linearize"), 0);
        gl.uniform1f(U(prD, "u_delinearize"), 1);
        drawQuad();
        return discLinRT;
      }
    }
    return discRT;
  } finally {
    if (hadBlend) gl.enable(gl.BLEND);
  }
}

/**
 * Energy-conserving multi-sigma glare/halation mixture ported from mediaphys/glare.py psf_mix().
 */
export function runPsfMixPass(inTex, w, h, components, { isLinear = false, outDelinearize = false } = {}) {
  const comps = validatePsfMix(components);
  if (comps.length === 1 && comps[0][1] <= 0) {
    return null; // exact identity [(1.0, 0.0)]
  }
  const gl = getGL();
  const progs = getPrograms();
  const hadBlend = gl.isEnabled(gl.BLEND);
  if (hadBlend) gl.disable(gl.BLEND);

  try {
    // Ensure linear input in blurRTs[0] if input wasn't linear
    let linTex = inTex;
    if (!isLinear) {
      blurRTs[0] = ensureRT(blurRTs[0], w, h);
      if (!blurRTs[0]) return null;
      const prD = progs.DISC_PSF;
      gl.bindFramebuffer(gl.FRAMEBUFFER, blurRTs[0].fbo);
      gl.viewport(0, 0, w, h);
      gl.useProgram(prD.prog);
      gl.uniform2f(U(prD, "u_res"), w, h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, inTex);
      gl.uniform1i(U(prD, "u_tex"), 0);
      gl.uniform1i(U(prD, "u_ksize"), 1);
      gl.uniform1f(U(prD, "u_linearize"), 1);
      gl.uniform1f(U(prD, "u_delinearize"), 0);
      drawQuad();
      linTex = blurRTs[0].tex;
    }

    const termTexs = [];
    const termWeights = [];
    for (let i = 0; i < comps.length; i++) {
      const [wt, sigma] = comps[i];
      if (sigma <= 0) {
        termTexs.push(linTex);
        termWeights.push(wt);
        continue;
      }
      const ds = sigma > 40 ? 4 : (sigma > 20 ? 2 : 1);
      const dw = ds > 1 ? Math.max(1, Math.round(w / ds)) : w;
      const dh = ds > 1 ? Math.max(1, Math.round(h / ds)) : h;
      const effSigma = sigma / ds;
      const rad = Math.min(64, Math.max(1, Math.ceil(3.0 * effSigma)));
      const slotIdx = 2 + termTexs.length;

      let blurSrcTex = linTex;
      if (ds > 1) {
        blurDownRTs[slotIdx] = ensureRT(blurDownRTs[slotIdx], dw, dh);
        if (!blurDownRTs[slotIdx]) return null;
        const prC = progs.COPY;
        gl.bindFramebuffer(gl.FRAMEBUFFER, blurDownRTs[slotIdx].fbo);
        gl.viewport(0, 0, dw, dh);
        gl.useProgram(prC.prog);
        gl.uniform2f(U(prC, "u_res"), dw, dh);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, linTex);
        gl.uniform1i(U(prC, "u_tex"), 0);
        drawQuad();
        blurSrcTex = blurDownRTs[slotIdx].tex;
      }

      blurTmpRT = ensureRT(blurTmpRT, dw, dh);
      blurRTs[slotIdx] = ensureRT(blurRTs[slotIdx], dw, dh);
      if (!blurTmpRT || !blurRTs[slotIdx]) return null;
      drawGauss1D(progs.GAUSS1D, blurSrcTex, blurTmpRT, 1.0 / dw, 0.0, effSigma, rad);
      drawGauss1D(progs.GAUSS1D, blurTmpRT.tex, blurRTs[slotIdx], 0.0, 1.0 / dh, effSigma, rad);
      termTexs.push(blurRTs[slotIdx].tex);
      termWeights.push(wt);
    }

    mixOutRT = ensureRT(mixOutRT, w, h);
    if (!mixOutRT) return null;
    const prM = progs.PSF_MIX;
    let accRT = mixOutRT;
    const firstN = Math.min(3, termTexs.length);
    gl.bindFramebuffer(gl.FRAMEBUFFER, accRT.fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(prM.prog);
    gl.uniform2f(U(prM, "u_res"), w, h);
    for (let i = 0; i < firstN; i++) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, termTexs[i]);
      gl.uniform1i(U(prM, "u_tex" + i), i);
      gl.uniform1f(U(prM, "u_w" + i), termWeights[i]);
    }
    gl.uniform1i(U(prM, "u_count"), firstN);
    gl.uniform1f(U(prM, "u_delinearize"), (termTexs.length <= 3 && outDelinearize) ? 1 : 0);
    drawQuad();

    for (let i = 3; i < termTexs.length; i += 2) {
      blurAccRT = ensureRT(blurAccRT, w, h);
      if (!blurAccRT) return accRT;
      const isEnd = i + 2 >= termTexs.length;
      const nMore = Math.min(2, termTexs.length - i);
      gl.bindFramebuffer(gl.FRAMEBUFFER, blurAccRT.fbo);
      gl.viewport(0, 0, w, h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, accRT.tex);
      gl.uniform1i(U(prM, "u_tex0"), 0);
      gl.uniform1f(U(prM, "u_w0"), 1.0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, termTexs[i]);
      gl.uniform1i(U(prM, "u_tex1"), 1);
      gl.uniform1f(U(prM, "u_w1"), termWeights[i]);
      if (nMore === 2) {
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, termTexs[i + 1]);
        gl.uniform1i(U(prM, "u_tex2"), 2);
        gl.uniform1f(U(prM, "u_w2"), termWeights[i + 1]);
      }
      gl.uniform1i(U(prM, "u_count"), 1 + nMore);
      gl.uniform1f(U(prM, "u_delinearize"), (isEnd && outDelinearize) ? 1 : 0);
      drawQuad();
      const tmp = mixOutRT;
      mixOutRT = blurAccRT;
      blurAccRT = tmp;
      accRT = mixOutRT;
    }

    return accRT;
  } finally {
    if (hadBlend) gl.enable(gl.BLEND);
  }
}

/**
 * High-level glare veil helper driven by `glareVeil` or `glareComponentsOverride`.
 */
export function runGlarePass(inTex, w, h, opts = {}) {
  const veil = getCur("glareVeil", "A") || 0;
  let comps = glareComponentsOverride;
  if (!comps) {
    if (!(veil > 1e-4)) return null;
    const scale = w / 1280.0;
    const s1 = Math.max(2.0, 12.0 * scale);
    const s2 = Math.max(4.0, 48.0 * scale);
    const g = Math.min(0.5, veil * 0.25);
    comps = [[1.0 - g, 0.0], [g * 0.45, s1], [g * 0.55, s2]];
  }
  return runPsfMixPass(inTex, w, h, comps, opts);
}
