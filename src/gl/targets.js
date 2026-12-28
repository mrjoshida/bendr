/* Render target pool, lazy per-channel FBOs, 3D time-displace ring, aspect/procRes sizing, and textures. */
import { CHANNELS } from "../core/params.js";
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { getGL, hasFloatRT, getMaxTex } from "./context.js";

const _targetCleaners = [];
export function registerTargetCleaner(fn) {
  if (typeof fn === "function" && !_targetCleaners.includes(fn)) _targetCleaners.push(fn);
}

export const TD_LAYERS = 12;
export const SROWS = 576;
export const SCHAN = 4;
export const ASPECTS = [
  ["16:9", 16 / 9],
  ["4:3", 4 / 3],
  ["1:1", 1],
  ["3:4", 3 / 4],
  ["9:16", 9 / 16],
  ["21:9", 64 / 27],
  ["2.39:1", 2.39],
];
export const FEED_SRCS = [
  { id: "A", name: "CH A OUT" }, { id: "B", name: "CH B OUT" },
  { id: "C", name: "CH C OUT" }, { id: "D", name: "CH D OUT" },
  { id: "BUS1", name: "BUS 1 OUT" }, { id: "BUS2", name: "BUS 2 OUT" },
  { id: "PGM", name: "PROGRAMME OUT" },
];

const CH_RTS = ["fbNext", "crt", "flowA", "flowB", "flowSrc", "gen", "out"];

let rtFailed = false;
let degrading = false;

export const targets = {
  RING_N: 30,
  chanRT: {},
  scratch1: null,
  scratch2: null,
  mixOut: null,
  busOut1: null,
  busOut2: null,
  persistA: null,
  persistB: null,
  busHist1: null,
  busHist2: null,
  mixHist: null,
  scanRT: null,
  fieldPrev: null,
  fieldOut: null,
  out16: null,
  gradeOut16: null,
  finalOut16: null,
  crtHaloRT: null,
  persistInitialized: false,
  srcTex: {},
  blackTex: null,
  dispTex: null,
  autoGain: { A: 1, B: 1, C: 1, D: 1 },
};

function newChanRT() {
  return {
    fbNext: null, crt: null, flowA: null, flowB: null, flowSrc: null, gen: null, out: null, subPrevSnap: null,
    ring: null, ringW: 0, ringFilled: 0, glslPrev: null, hist: null, allocated: false, flowLast: -99, outValid: false,
  };
}

for (const ch of CHANNELS) targets.chanRT[ch] = newChanRT();

export function evenPx(v) {
  return Math.max(2, Math.round(v / 2) * 2);
}

export function rasterFor(res, ar) {
  return ar >= 1
    ? { w: evenPx(res * ar), h: evenPx(res) }
    : { w: evenPx(res), h: evenPx(res / ar) };
}

export function makeRT(w, h, float16 = state.floatRT) {
  const gl = getGL();
  const useFloat = Boolean(float16 && hasFloatRT());
  const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  if (useFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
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
    if (!rtFailed) {
      rtFailed = true;
      hooks.toast("Out of graphics memory at " + w + "\u00d7" + h + " \u2014 drop the processing resolution", true);
    }
    gl.deleteTexture(tex);
    gl.deleteFramebuffer(fbo);
    return null;
  }
  return { tex, fbo, w, h, float16: useFloat };
}

export function makeHistArray(w, h, n) {
  const gl = getGL();
  const useFloat = Boolean(state.floatRT && hasFloatRT());
  const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  const prevTexArr = gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY);
  while (gl.getError() !== gl.NO_ERROR) {}
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  if (useFloat) gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA16F, w, h, n, 0, gl.RGBA, gl.HALF_FLOAT, null);
  else gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, w, h, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const err = gl.getError();
  if (err !== gl.NO_ERROR) {
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, prevTexArr);
    gl.deleteTexture(tex);
    hooks.toast("Out of graphics memory for TIME DISPLACE at " + w + "\u00d7" + h, true);
    return null;
  }
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, prevTexArr);
  if (!ok) {
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
    hooks.toast("Out of graphics memory for TIME DISPLACE at " + w + "\u00d7" + h, true);
    return null;
  }
  return { tex, fbo, w, h, n, head: 0, float16: useFloat };
}

export function freeHist(c) {
  const gl = getGL();
  if (c && c.hist && gl) {
    gl.deleteTexture(c.hist.tex);
    gl.deleteFramebuffer(c.hist.fbo);
  }
  if (c) c.hist = null;
}

export function freeRT(rt) {
  const gl = getGL();
  if (rt && gl) {
    gl.deleteTexture(rt.tex);
    gl.deleteFramebuffer(rt.fbo);
  }
}

export function makePersistRT(w, h) {
  const wantFloat = Boolean((state.floatRT || state.mCur.tubeLagModel >= 0.5) && hasFloatRT());
  return makeRT(w, h, wantFloat);
}

export function ensureShared(name) {
  if (name === "persistA" || name === "persistB") {
    const wantFloat = Boolean((state.floatRT || state.mCur.tubeLagModel >= 0.5) && hasFloatRT());
    if (targets[name] && (targets[name].float16 !== wantFloat || targets[name].w !== state.procW || targets[name].h !== state.procH)) {
      freeRT(targets[name]);
      targets[name] = null;
      targets.persistInitialized = false;
    }
    if (!targets[name]) targets[name] = makePersistRT(state.procW, state.procH);
    return targets[name];
  }
  if (!targets[name]) targets[name] = makeRT(state.procW, state.procH);
  return targets[name];
}

export function clearRing(c) {
  if (c.ring) for (const rt of c.ring) freeRT(rt);
  c.ring = null;
  c.ringW = 0;
  c.ringFilled = 0;
}

export function degradeRes(why) {
  if (degrading) return false;
  const ladder = [360, 540, 720, 1080, 1440, 2160];
  const i = ladder.indexOf(state.procRes);
  const next = i > 0 ? ladder[i - 1] : 0;
  if (!next) {
    hooks.toast("Out of graphics memory at the lowest raster \u2014 switch some stages out", true);
    return false;
  }
  degrading = true;
  try {
    hooks.toast("Out of graphics memory" + (why ? " (" + why + ")" : "") + " \u2014 dropped to " + next + "p", true);
    setProcRes(next, state.procAR);
  } finally {
    degrading = false;
  }
  return true;
}

export function ensureRing(c) {
  if (c.ring) return;
  rtFailed = false;
  const r = [];
  for (let i = 0; i < targets.RING_N; i++) {
    const t = makeRT(state.procW, state.procH);
    if (!t) {
      for (const x of r) freeRT(x);
      degradeRes("frame ring");
      return;
    }
    r.push(t);
  }
  c.ring = r;
  c.ringW = 0;
  c.ringFilled = 0;
}

export function allocChan(ch) {
  const c = targets.chanRT[ch];
  for (const k of CH_RTS) freeRT(c[k]);
  clearRing(c);
  freeHist(c);
  freeRT(c.glslPrev);
  c.glslPrev = null;
  freeRT(c.subPrevSnap);
  c.subPrevSnap = null;
  rtFailed = false;
  for (const k of CH_RTS) c[k] = makeRT(state.procW, state.procH);
  if (rtFailed) {
    c.allocated = false;
    degradeRes("channel " + ch);
    return;
  }
  c.allocated = true;
  c.outValid = false;
}

export function ensureChanRT(ch) {
  if (!targets.chanRT[ch].allocated) allocChan(ch);
}

export function clearRT(rt) {
  const gl = getGL();
  if (!rt || !gl) return;
  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
}

export function flushBuffers() {
  const gl = getGL();
  for (const ch of CHANNELS) {
    const c = targets.chanRT[ch];
    freeHist(c);
    if (!c.allocated) continue;
    for (const k of CH_RTS) clearRT(c[k]);
    if (c.glslPrev) clearRT(c.glslPrev);
    if (c.subPrevSnap) clearRT(c.subPrevSnap);
    if (c.ring) {
      for (const r of c.ring) clearRT(r);
      c.ringW = 0;
      c.ringFilled = 0;
    }
    c.flowLast = -99;
    c.outValid = false;
  }
  clearRT(targets.scratch1);
  clearRT(targets.scratch2);
  clearRT(targets.mixOut);
  if (targets.busOut1) clearRT(targets.busOut1);
  if (targets.busOut2) clearRT(targets.busOut2);
  if (targets.persistA) clearRT(targets.persistA);
  if (targets.persistB) clearRT(targets.persistB);
  if (targets.busHist1) clearRT(targets.busHist1);
  if (targets.busHist2) clearRT(targets.busHist2);
  if (targets.mixHist) clearRT(targets.mixHist);
  if (targets.fieldPrev) clearRT(targets.fieldPrev);
  if (targets.fieldOut) clearRT(targets.fieldOut);
  if (targets.scanRT) clearRT(targets.scanRT);
  if (targets.out16) clearRT(targets.out16);
  if (targets.gradeOut16) clearRT(targets.gradeOut16);
  if (targets.crtHaloRT) clearRT(targets.crtHaloRT);
  targets.finalOut16 = null;
  targets.persistInitialized = false;
  for (const fn of _targetCleaners) fn();
  if (gl) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

export function allocRTs() {
  for (const fn of _targetCleaners) fn();
  for (const ch of CHANNELS) {
    const c = targets.chanRT[ch];
    if (c.allocated) allocChan(ch);
    else {
      for (const k of CH_RTS) freeRT(c[k]);
      freeRT(c.glslPrev);
      c.glslPrev = null;
      freeRT(c.subPrevSnap);
      c.subPrevSnap = null;
      clearRing(c);
      freeHist(c);
    }
  }
  freeRT(targets.scratch1);
  freeRT(targets.scratch2);
  freeRT(targets.mixOut);
  freeRT(targets.busOut1);
  freeRT(targets.busOut2);
  freeRT(targets.persistA);
  freeRT(targets.persistB);
  freeRT(targets.busHist1);
  freeRT(targets.busHist2);
  freeRT(targets.mixHist);
  freeRT(targets.scanRT);
  freeRT(targets.fieldPrev);
  freeRT(targets.fieldOut);
  freeRT(targets.out16);
  freeRT(targets.gradeOut16);
  freeRT(targets.crtHaloRT);
  targets.scanRT = targets.fieldPrev = targets.fieldOut = null;
  targets.out16 = targets.gradeOut16 = targets.finalOut16 = targets.crtHaloRT = null;
  targets.persistInitialized = false;
  rtFailed = false;
  targets.scratch1 = makeRT(state.procW, state.procH);
  targets.scratch2 = makeRT(state.procW, state.procH);
  targets.mixOut = makeRT(state.procW, state.procH);
  targets.busOut1 = targets.busOut2 = targets.persistA = targets.persistB = null;
  targets.busHist1 = targets.busHist2 = targets.mixHist = null;
  if (rtFailed && state.procH > 360) {
    const ladder = [360, 540, 720, 1080, 1440, 2160];
    const next = ladder[Math.max(0, ladder.indexOf(state.procH) - 1)] || 360;
    if (next < state.procH) {
      const r2 = rasterFor(next, state.procAR);
      state.procH = r2.h;
      state.procW = r2.w;
      state.procRes = next;
      const big2 = Math.max(state.procW, state.procH);
      targets.RING_N = big2 >= 3840 ? 6 : big2 >= 2560 ? 12 : big2 >= 1920 ? 20 : 30;
      const rs = typeof document !== "undefined" ? document.getElementById("selRes") : null;
      if (rs) rs.value = String(next);
      allocRTs();
    }
  }
}

export function setProcRes(res, ar) {
  if (res === undefined) res = state.procRes;
  if (ar === undefined) ar = state.procAR;
  const r = rasterFor(res, ar);
  const maxTex = getMaxTex();
  if (r.w > maxTex || r.h > maxTex) {
    hooks.toast("This machine tops out at " + maxTex + " pixels a side", true);
    return false;
  }
  state.procW = r.w;
  state.procH = r.h;
  state.procRes = res;
  state.procAR = ar;
  const big = Math.max(state.procW, state.procH);
  targets.RING_N = big >= 3840 ? 6 : big >= 2560 ? 12 : big >= 1920 ? 20 : 30;
  allocRTs();
  hooks.sizePatCanvases();
  hooks.setThumbSize();
  return true;
}

export function makeSrcTex(gl) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(16));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

export function chanOutTex(ch) {
  const c = targets.chanRT[ch];
  return (c && c.allocated && c.out) ? c.out.tex : targets.blackTex;
}

export function feedTex(id) {
  if (id === "BUS1") return targets.busOut1 ? targets.busOut1.tex : targets.blackTex;
  if (id === "BUS2") return targets.busOut2 ? targets.busOut2.tex : targets.blackTex;
  if (id === "PGM") return targets.mixOut ? targets.mixOut.tex : targets.blackTex;
  return chanOutTex(id);
}

export function initTargets() {
  const gl = getGL();
  for (const ch of CHANNELS) {
    targets.chanRT[ch] = newChanRT();
    targets.srcTex[ch] = makeSrcTex(gl);
    targets.autoGain[ch] = 1;
  }
  targets.blackTex = makeSrcTex(gl);

  const dispTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, dispTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, SROWS, SCHAN, 0, gl.RGBA, gl.FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  targets.dispTex = dispTex;

  hooks.setProcRes = setProcRes;
  hooks.enableFloat16 = () => {
    if (getGL() && hasFloatRT() && !state.floatRT) {
      state.floatRT = true;
      allocRTs();
    }
  };
  setProcRes(state.procRes, state.procAR);
}
