/* GPU scene-linear sub-frame shutter accumulator (global & rolling-shutter row weights).
   Uses RGBA32F when EXT_color_buffer_float + OES_texture_float_linear are available, else RGBA16F. */

import { getGL, getPrograms, hasFloatRT, U } from "./context.js";
import { makeRT, freeRT, registerTargetCleaner } from "./targets.js";
import { drawQuad } from "./uniforms.js";

let accPool = null;
let weightTex = null;
let weightTexW = 0;
let weightTexH = 0;
let weightBuf = null;

let rawSubTex = null;
let rawSubW = 0;
let rawSubH = 0;
let rawSubF32 = false;
let rawFlipBuf = null;

export function freeShutterTargets() {
  const gl = getGL();
  if (accPool) {
    freeRT(accPool.accA);
    freeRT(accPool.accB);
    accPool = null;
  }
  if (weightTex && gl) gl.deleteTexture(weightTex);
  weightTex = null;
  weightTexW = 0;
  weightTexH = 0;
  weightBuf = null;
  if (rawSubTex && gl) gl.deleteTexture(rawSubTex);
  rawSubTex = null;
  rawSubW = 0;
  rawSubH = 0;
  rawSubF32 = false;
  rawFlipBuf = null;
}
registerTargetCleaner(freeShutterTargets);

function makeShutterRT(w, h) {
  const gl = getGL();
  if (!gl || !hasFloatRT()) return null;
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
  return { tex, fbo, w, h, float16: true, float32: true };
}

function ensureAccPool(w, h) {
  if (accPool && accPool.w === w && accPool.h === h) return accPool;
  if (accPool) {
    freeRT(accPool.accA);
    freeRT(accPool.accB);
    accPool = null;
  }
  const accA = makeShutterRT(w, h);
  const accB = makeShutterRT(w, h);
  if (!accA || !accB) {
    freeRT(accA);
    freeRT(accB);
    return null;
  }
  accPool = { w, h, accA, accB };
  return accPool;
}

function uploadWeightTex(weights, n, h) {
  const gl = getGL();
  const prevActive = gl.getParameter(gl.ACTIVE_TEXTURE);
  gl.activeTexture(gl.TEXTURE0);
  const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
  try {
    if (!weightTex) {
      weightTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, weightTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      weightTexW = 0;
      weightTexH = 0;
    }
    if (!weightBuf || weightBuf.length !== n * h) weightBuf = new Float32Array(n * h);
    const src = weights.data;
    for (let y = 0; y < h; y++) {
      const rowOff = y * n;
      for (let k = 0; k < n; k++) {
        weightBuf[rowOff + k] = src[k * h + y];
      }
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.bindTexture(gl.TEXTURE_2D, weightTex);
    if (weightTexW !== n || weightTexH !== h) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, n, h, 0, gl.RED, gl.FLOAT, weightBuf);
      weightTexW = n;
      weightTexH = h;
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, h, gl.RED, gl.FLOAT, weightBuf);
    }
    return weightTex;
  } finally {
    gl.bindTexture(gl.TEXTURE_2D, prevTex);
    gl.activeTexture(prevActive);
  }
}

/**
 * Begin a GPU linear-light shutter accumulation session of `n` samples at `w x h`.
 */
export function beginShutterAccum(w, h, n, weights = null) {
  const pool = ensureAccPool(w, h);
  if (!pool) return null;
  let wTex = null;
  if (weights && weights.data && weights.n === n && weights.h === h) {
    wTex = uploadWeightTex(weights, n, h);
  }
  return {
    w,
    h,
    n,
    useWeightTex: Boolean(wTex),
    wTex,
    srcRT: pool.accA,
    dstRT: pool.accB,
    lastRT: null,
  };
}

/**
 * Accumulate sub-frame `sampleIdx` (`0..n-1`) from `srcTex` into `sess`, returning the updated RT.
 * When `sampleIdx === n - 1`, normalizes RGB by accumulated row weights and outputs linear RGBA.
 */
export function pushShutterSample(sess, srcTex, sampleIdx, { isLinear = true } = {}) {
  const gl = getGL();
  const progs = getPrograms();
  const pr = progs && progs.SHUTTER_ACC;
  if (!sess || !gl || !pr) return null;

  const hadBlend = gl.isEnabled(gl.BLEND);
  const hadScissor = gl.isEnabled(gl.SCISSOR_TEST);
  if (hadBlend) gl.disable(gl.BLEND);
  if (hadScissor) gl.disable(gl.SCISSOR_TEST);

  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, sess.dstRT.fbo);
    gl.viewport(0, 0, sess.w, sess.h);
    gl.useProgram(pr.prog);
    gl.uniform2f(U(pr, "u_res"), sess.w, sess.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(U(pr, "u_tex"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, sess.srcRT.tex);
    gl.uniform1i(U(pr, "u_acc"), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, sess.useWeightTex ? sess.wTex : srcTex);
    gl.uniform1i(U(pr, "u_weights"), 2);
    gl.uniform1f(U(pr, "u_sampleIdx"), sampleIdx);
    gl.uniform1f(U(pr, "u_nSamples"), sess.n);
    gl.uniform1f(U(pr, "u_useWeightTex"), sess.useWeightTex ? 1 : 0);
    gl.uniform1f(U(pr, "u_first"), sampleIdx === 0 ? 1 : 0);
    gl.uniform1f(U(pr, "u_finalize"), sampleIdx === sess.n - 1 ? 1 : 0);
    gl.uniform1f(U(pr, "u_srcIsLinear"), isLinear ? 1 : 0);
    drawQuad();
    sess.lastRT = sess.dstRT;
    const tmp = sess.srcRT;
    sess.srcRT = sess.dstRT;
    sess.dstRT = tmp;
    return sess.lastRT;
  } finally {
    if (hadBlend) gl.enable(gl.BLEND);
    if (hadScissor) gl.enable(gl.SCISSOR_TEST);
  }
}

/**
 * Read back a shutter RT as a Float32Array (`flipY=true` yields top-down image row order).
 */
export function readShutterRTF32(rt, flipY = true) {
  const gl = getGL();
  if (!gl || !rt) throw new Error("readShutterRTF32: invalid RT");
  if (!rt.float16) throw new Error("readShutterRTF32: requires float RGBA16F/RGBA32F target");
  const w = rt.w, h = rt.h, rowLen = w * 4;
  const raw = new Float32Array(w * h * 4);
  const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, raw);
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
  }
  if (!flipY) return raw;
  const out = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const srcOff = (h - 1 - y) * rowLen;
    out.set(raw.subarray(srcOff, srcOff + rowLen), y * rowLen);
  }
  return out;
}

function uploadTopDownLinearFrame(frame, w, h) {
  const gl = getGL();
  if (!hasFloatRT()) throw new Error("Shutter accumulation requires WebGL EXT_color_buffer_float");
  const canF32 = Boolean(gl.getExtension("OES_texture_float_linear"));
  const prevActive = gl.getParameter(gl.ACTIVE_TEXTURE);
  gl.activeTexture(gl.TEXTURE0);
  const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
  try {
    if (!rawSubTex || rawSubW !== w || rawSubH !== h || rawSubF32 !== canF32) {
      if (rawSubTex) gl.deleteTexture(rawSubTex);
      rawSubTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, rawSubTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      rawSubW = w;
      rawSubH = h;
      rawSubF32 = canF32;
      if (canF32) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    }

    const pix = w * h;
    const srcChan = frame.length === pix * 3 ? 3 : 4;
    if (frame.length !== pix * srcChan) {
      throw new Error(`accumulateRawFramesGpu: expected ${pix * 3} or ${pix * 4} floats, got ${frame.length}`);
    }
    if (!rawFlipBuf || rawFlipBuf.length !== pix * 4) rawFlipBuf = new Float32Array(pix * 4);
    for (let y = 0; y < h; y++) {
      const sy = h - 1 - y;
      const dstRow = y * w * 4;
      const srcRow = sy * w * srcChan;
      if (srcChan === 4) {
        rawFlipBuf.set(frame.subarray(srcRow, srcRow + w * 4), dstRow);
      } else {
        for (let x = 0; x < w; x++) {
          const si = srcRow + x * 3;
          const di = dstRow + x * 4;
          rawFlipBuf[di] = frame[si];
          rawFlipBuf[di + 1] = frame[si + 1];
          rawFlipBuf[di + 2] = frame[si + 2];
          rawFlipBuf[di + 3] = 1.0;
        }
      }
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.bindTexture(gl.TEXTURE_2D, rawSubTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, rawFlipBuf);
    return rawSubTex;
  } finally {
    gl.bindTexture(gl.TEXTURE_2D, prevTex);
    gl.activeTexture(prevActive);
  }
}

/**
 * Accumulate top-down CPU float sub-frame buffers on GPU and return final accumulated `{ rt, tex, w, h }`.
 */
export function accumulateRawFramesGpu(frames, w, h, { weights = null, isLinear = true } = {}) {
  const n = frames.length;
  if (n < 1) throw new Error("accumulateRawFramesGpu: requires at least 1 frame");
  const gl = getGL();
  if (!gl || !hasFloatRT()) throw new Error("accumulateRawFramesGpu requires WebGL EXT_color_buffer_float");
  const sess = beginShutterAccum(w, h, n, weights);
  if (!sess) throw new Error("accumulateRawFramesGpu: failed to allocate float shutter RTs");
  const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  const prevActive = gl.getParameter(gl.ACTIVE_TEXTURE);
  const prevProg = gl.getParameter(gl.CURRENT_PROGRAM);
  try {
    let outRT = null;
    for (let k = 0; k < n; k++) {
      const tex = uploadTopDownLinearFrame(frames[k], w, h);
      outRT = pushShutterSample(sess, tex, k, { isLinear });
    }
    return { rt: outRT, tex: outRT.tex, w, h };
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    gl.activeTexture(prevActive);
    gl.useProgram(prevProg);
  }
}
