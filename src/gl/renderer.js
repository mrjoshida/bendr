/* Main WebGL2 render pipeline: per-channel stages, mixer/layer topology, CRT/field/grade, OSD, scopes, async thumbnails, rAF tick. */
import { CHANNELS } from "../core/params.js";
import { runtimeRandom } from "../core/prng.js";
import { MIXP, MIXP_EDGE, MIXBUS } from "../core/discrete.js";
import { state, getCur } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { getCanvas, getGL, getPrograms, hasFloatRT, U } from "./context.js";
import {
  TD_LAYERS, SROWS, targets, makeRT, makeHistArray, freeRT, ensureShared,
  ensureRing, ensureChanRT, clearRT, degradeRes, setProcRes, chanOutTex, feedTex,
} from "./targets.js";
import { setParamUniforms, drawQuad } from "./uniforms.js";
import { setSyncSeed, getSyncSeed, updateSyncModel, resetSyncState } from "./sync_model.js";
import { guardEdgeFor, gradePass } from "./grade_pass.js";
import { getRawTex, isRawLinear } from "./raw_input.js";
import { runTapePass } from "./tape_pass.js";
import { runDiscPsfPass, runPsfMixPass, runGlarePass } from "./lens_pass.js";
import { runLeakPass } from "./exposure_pass.js";
import { runFilmPass } from "./film_pass.js";
import { DEFAULT_TUBE_RHO, crtParamsFromStrength } from "./lens_model.js";
import { beginShutterAccum, pushShutterSample } from "./shutter_pass.js";

const FLOW_IDS = ["mosh", "moshVec", "melt", "swirl", "moshBlock", "timeGrad", "flowStretch", "flowRepel", "flowNoise", "flowHue", "flowFade"];
const LAB_IDS = ["sparseJit", "ntscArt", "ntscFringe", "snow", "fmAmt", "slitscan", "bitCrush", "bandKey", "rowSmear", "moire", "fieldMod"];
const OSD_W = 960, OSD_H = 540;
const OSD_MODES = ["REC", "PLAY", "PAUSE", "STOP", "FF", "REW"];
const SCOPE_W = 128, SCOPE_H = 72;
const SCOPE_TARGETS = (() => {
  const bars = [[1, 0, 0, "R"], [0, 1, 0, "G"], [0, 0, 1, "B"], [1, 1, 0, "YL"], [0, 1, 1, "CY"], [1, 0, 1, "MG"]];
  return bars.map((b) => {
    const r = b[0] * 0.75, g = b[1] * 0.75, bl = b[2] * 0.75;
    const y = 0.299 * r + 0.587 * g + 0.114 * bl;
    return { u: (bl - y) * 0.565, v: (r - y) * 0.713, n: b[3] };
  });
})();

let osdEl = null;
let lastT = 0, fpsAcc = 0, fpsN = 0, fpsShow = 0;
let perfStruggleWindows = 0, perfLastActionT = -999, perfFloorHit = false;
let sizeDirty = true;
let mixLocList = null;
let lastTickMs = 0;

const stutterHeld = { A: false, B: false, C: false, D: false };
const stutterT = { A: 0, B: 0, C: 0, D: 0 };
const stillHeld = { A: false, B: false, C: false, D: false };
const shakeOff = { A: { x: 0, y: 0 }, B: { x: 0, y: 0 }, C: { x: 0, y: 0 }, D: { x: 0, y: 0 } };
const shakeT = { A: 0, B: 0, C: 0, D: 0 };

let anaC = null, anaCtx = null, anaGrid = null, anaWasOn = false;
let anaRT = null, anaPix = null;
const anaPrev = new Float32Array(576);
let mdAvg = 0.02, motionPeak = 0.05, cutV = 0;

let osdCanvas = null, osdCtx = null, osdTex = null;
let osdBlink = 0, osdPrevNow = -1;
let headlessPaused = false;
let crtOverrides = null;

export function setCrtOverrides(ov) {
  crtOverrides = ov ? { ...ov } : null;
}

export function getCrtOverrides() {
  return crtOverrides;
}

export function resetTubeLagState() {
  targets.persistInitialized = false;
  if (targets.persistA) clearRT(targets.persistA);
  if (targets.persistB) clearRT(targets.persistB);
}

export function setHeadlessPaused(on) {
  headlessPaused = Boolean(on);
}

export function resetOsdState() {
  osdPrevNow = -1;
  osdBlink = 0;
  state.osdCounter = 0;
  state.osdLast = "";
}

const scopePix = new Uint8Array(SCOPE_W * SCOPE_H * 4);
let scopeRT = null, scopeAt = 0;

let THUMB_W = 48, THUMB_H = 27;
let ATLAS_W = 96, ATLAS_H = 54;
const THUMB_SLOT = { A: [0, 1], B: [1, 1], C: [0, 0], D: [1, 0] };
let thumbPix = new Uint8Array(ATLAS_W * ATLAS_H * 4);
let thumbAt = 0, thumbRT = null, thumbImg = null;
let thumbPBO = null, thumbPend = null, thumbFenceFails = 0, thumbNoFence = false;

let glslDateCache = [0, 0, 0, 0], glslDateAt = -1e9;

export function setPerfMode(v) {
  state.perfModeOn = !!v;
  perfStruggleWindows = 0;
  perfFloorHit = false;
}

export function resetClock() {
  lastT = performance.now() / 1000;
}

export function resetRendererChannel(ch) {
  stutterHeld[ch] = false;
  stutterT[ch] = 0;
  stillHeld[ch] = false;
  shakeOff[ch] = { x: 0, y: 0 };
  shakeT[ch] = 0;
  state.vrollpos[ch] = 0;
  state.humpos[ch] = 0;
  resetSyncState(ch);
}

export function sourceFrozen(ch) {
  if (stillHeld[ch]) return true;
  const st = getCur("strobe", ch);
  if (st > 0.003) {
    const hold = 1 + Math.floor(st * st * 22);
    if (state.frameNo % hold !== 0) return true;
  }
  return false;
}

export function toggleStill(ch) {
  ch = ch || state.activeChan;
  stillHeld[ch] = !stillHeld[ch];
  hooks.toast("Channel " + ch + (stillHeld[ch] ? ": frozen" : ": running"));
  return stillHeld[ch];
}

export function stillOf(ch) {
  return !!stillHeld[ch || state.activeChan];
}

export function markSizeDirty() { sizeDirty = true; }
export function sizeCanvasIfNeeded() {
  if (sizeDirty) {
    sizeDirty = false;
    sizeCanvas();
  }
}

export function sizeCanvas() {
  if (state.offline) return;
  const wrap = document.getElementById("canvasWrap");
  const canvas = getCanvas();
  if (!wrap || !canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, state.isTouch ? 1.5 : 2);
  const cw = Math.max(2, wrap.clientWidth), ch = Math.max(2, wrap.clientHeight);
  const ar = state.procW / state.procH;
  let dw = cw, dh = cw / ar;
  if (dh > ch) { dh = ch; dw = ch * ar; }
  canvas.style.width = dw + "px";
  canvas.style.height = dh + "px";
  canvas.style.left = Math.round((cw - dw) / 2) + "px";
  canvas.style.top = Math.round((ch - dh) / 2) + "px";
  const mv = document.getElementById("mvlabels");
  if (mv) {
    mv.style.width = dw + "px";
    mv.style.height = dh + "px";
    mv.style.left = canvas.style.left;
    mv.style.top = canvas.style.top;
  }
  const w = Math.max(2, Math.floor(dw * dpr)), h = Math.max(2, Math.floor(dh * dpr));
  if (!state.recLocked && (canvas.width !== w || canvas.height !== h)) {
    canvas.width = w;
    canvas.height = h;
  }
}

export function srcReady(ch) {
  const SRC = hooks.getSources();
  if (!SRC || !SRC[ch]) return false;
  const S = SRC[ch];
  if (S.mode === "pattern" || S.mode === "text" || S.mode === "synth" || S.mode === "feed" || S.mode === "glsl") return true;
  if (S.mode === "raw") return S.rawW > 0 && S.rawH > 0;
  if (S.mode === "file" && S.still) return !!(S.stillReady || (S.img && S.img.complete && S.img.naturalWidth > 0));
  return S.video.readyState >= 2 && S.video.videoWidth > 0;
}

function contentAnalysisNeeded() {
  const mod = hooks.getMod();
  if (!mod) return false;
  for (const r of mod.routes) if (r.src === "motion" || r.src === "bright" || r.src === "cut") return true;
  for (const m of mod.mods) if (m.trig === "cut") return true;
  if (!state.switches.fbNoServo) {
    for (const ch of CHANNELS) if (getCur("fbAuto", ch) > 0.003) return true;
  }
  if (!anaGrid) anaGrid = document.getElementById("modgrid");
  if (anaGrid && anaGrid.classList.contains("on")) return true;
  return false;
}

function updateContentAnalysis(dt) {
  if (!contentAnalysisNeeded()) { anaWasOn = false; return; }
  const mod = hooks.getMod();
  const SRC = hooks.getSources();
  if (!mod || !SRC || !anaCtx) return;
  const first = !anaWasOn;
  anaWasOn = true;
  const S = SRC.A;
  let d = null;
  if (S.mode === "raw" && S.rawW > 0 && S.rawH > 0) {
    const gl = getGL();
    const progs = getPrograms();
    if (gl && progs && progs.COPY) {
      if (!anaRT) anaRT = makeRT(32, 18, false);
      if (!anaPix) anaPix = new Uint8Array(32 * 18 * 4);
      if (anaRT) {
        runPass(progs.COPY, getRawTex("A"), anaRT.fbo, 32, 18, null, "A");
        gl.bindFramebuffer(gl.FRAMEBUFFER, anaRT.fbo);
        gl.readPixels(0, 0, 32, 18, gl.RGBA, gl.UNSIGNED_BYTE, anaPix);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        d = anaPix;
      }
    }
  } else {
    let src = null;
    if (S.mode === "pattern" || S.mode === "text") src = S.patCanvas;
    else if (S.mode === "file" && S.still) src = (S.img && S.img.complete && S.img.naturalWidth > 0) ? S.img : null;
    else if (S.video.readyState >= 2 && S.video.videoWidth > 0) src = S.video;
    if (src) {
      try { anaCtx.drawImage(src, 0, 0, 32, 18); d = anaCtx.getImageData(0, 0, 32, 18).data; } catch (_) { return; }
    }
  }
  if (!d) {
    mod.modVal.motion *= 1 - Math.min(1, dt * 4);
    cutV *= Math.exp(-dt * 5);
    mod.modVal.cut = cutV;
    return;
  }
  let sum = 0, diff = 0;
  for (let i = 0, j = 0; i < d.length; i += 4, j++) {
    const l = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) / 255;
    sum += l;
    diff += Math.abs(l - anaPrev[j]);
    anaPrev[j] = l;
  }
  const mean = sum / 576, md = diff / 576;
  mod.modVal.bright = mean;
  if (first) { mod.modVal.motion = 0; cutV = 0; mod.modVal.cut = 0; return; }
  motionPeak = Math.max(motionPeak * (1 - dt * 0.05), md, 0.02);
  mod.modVal.motion += (Math.min(1, md / motionPeak) - mod.modVal.motion) * Math.min(1, dt * 10);
  if (md > Math.max(0.06, mdAvg * 3.5)) cutV = 1;
  mdAvg = mdAvg * 0.95 + md * 0.05;
  cutV *= Math.exp(-dt * 5);
  mod.modVal.cut = cutV;
}

export function runPass(pr, inTex, outFbo, outW, outH, extras, ch) {
  const gl = getGL();
  gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo);
  gl.viewport(0, 0, outW, outH);
  gl.useProgram(pr.prog);
  gl.uniform2f(U(pr, "u_res"), outW, outH);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, inTex);
  gl.uniform1i(U(pr, "u_tex"), 0);
  if (extras) extras(pr);
  setParamUniforms(pr, ch);
  drawQuad();
}

function sigExtras(pr, now, ch) {
  const gl = getGL();
  const sw = state.switches;
  const transport = hooks.getTransport();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, targets.dispTex);
  gl.uniform1i(U(pr, "u_dispT"), 1);
  gl.uniform1f(U(pr, "u_rows"), SROWS);
  gl.uniform1f(U(pr, "u_rollBar"), Math.min(1, Math.pow(Math.abs(getCur("vRoll", ch)), 1.2) * 5));
  gl.uniform1f(U(pr, "u_time"), now);
  gl.uniform1f(U(pr, "u_frame"), state.frameNo);
  gl.uniform1f(U(pr, "u_bypass"), state.bypass);
  gl.uniform1f(U(pr, "u_vrollpos"), state.vrollpos[ch]);
  gl.uniform1f(U(pr, "u_humpos"), state.humpos[ch]);
  gl.uniform1f(U(pr, "u_keyMode"), sw.keyChroma ? 1 : 0);
  gl.uniform1f(U(pr, "u_chanIdx"), Math.max(0, CHANNELS.indexOf(ch)));
  const tp = transport[ch] || "play";
  gl.uniform1f(U(pr, "u_tpStill"), tp === "still" ? 0.75 : 0);
  gl.uniform1f(U(pr, "u_tpShuttle"), tp === "ff" ? 0.55 : (tp === "rew" ? -0.55 : 0));
}

function colExtras(pr, now, ch) {
  const gl = getGL();
  const sw = state.switches;
  gl.uniform1f(U(pr, "u_time"), now);
  gl.uniform1f(U(pr, "u_bypass"), state.bypass);
  gl.uniform1f(U(pr, "u_keyMode"), sw.keyChroma ? 1 : 0);
  gl.uniform1f(U(pr, "u_showKey"), sw.showKeyMatte ? 1 : 0);
  gl.uniform1f(U(pr, "u_negMode"), Math.round(getCur("negMode", ch || "A")));
  gl.uniform1f(U(pr, "u_linearHdr"), state.workingSpace === "linear16f" ? 1 : 0);
}

function runScan(inTex, dstRT, now, ch) {
  const gl = getGL();
  const progs = getPrograms();
  const sw = state.switches;
  const lines = Math.max(8, Math.round(getCur("scanLines", ch)));
  const samples = Math.max(8, Math.round(getCur("scanSamples", ch)));
  if (targets.scanRT && (targets.scanRT.w !== state.procW || targets.scanRT.h !== state.procH)) {
    freeRT(targets.scanRT);
    targets.scanRT = null;
  }
  if (!targets.scanRT) targets.scanRT = makeRT(state.procW, state.procH, true);
  if (!targets.scanRT) return;
  gl.bindFramebuffer(gl.FRAMEBUFFER, targets.scanRT.fbo);
  gl.viewport(0, 0, state.procW, state.procH);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.useProgram(progs.SCAN.prog);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, inTex);
  gl.uniform1i(U(progs.SCAN, "u_tex"), 0);
  gl.uniform2f(U(progs.SCAN, "u_res"), state.procW, state.procH);
  gl.uniform1f(U(progs.SCAN, "u_lines"), lines);
  gl.uniform1f(U(progs.SCAN, "u_samples"), samples);
  gl.uniform1f(U(progs.SCAN, "u_time"), now);
  gl.uniform1f(U(progs.SCAN, "u_scanRevH"), sw.scanRevH ? 1 : 0);
  gl.uniform1f(U(progs.SCAN, "u_scanRevV"), sw.scanRevV ? 1 : 0);
  setParamUniforms(progs.SCAN, ch);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, samples * 2, lines);
  gl.disable(gl.BLEND);
  runPass(progs.COPY, targets.scanRT.tex, dstRT.fbo, state.procW, state.procH, null, ch);
}

export function stageNeeded(id, ch) {
  const sw = state.switches;
  if (id === "dct") return getCur("dctAmt", ch) > 0.003;
  if (id === "tdisp") return getCur("tdAmt", ch) > 0.003;
  if (id === "scan") {
    return getCur("scanAmt", ch) > 0.003 || getCur("scanCollapse", ch) > 0.003 ||
      getCur("scanWobAmt", ch) > 0.003 || Math.abs(getCur("scanCurve", ch)) > 0.003 ||
      sw.scanRevH || sw.scanRevV;
  }
  if (id === "lab") return LAB_IDS.some((k) => getCur(k, ch) > 0.003) || getCur("pngAmt", ch) > 0.003;
  if (id === "glitch") {
    return getCur("pixelSort", ch) > 0.003 || getCur("blockShift", ch) > 0.003 ||
      getCur("dotify", ch) > 0.003 || getCur("driftWarp", ch) > 0.003 || getCur("fmWarp", ch) > 0.003;
  }
  if (id === "flow") return FLOW_IDS.some((k) => Math.abs(getCur(k, ch)) > 0.003);
  return true;
}

function runStage(id, inTex, dstRT, now, ch, opts = {}) {
  const gl = getGL();
  const progs = getPrograms();
  const sw = state.switches;
  const C = targets.chanRT[ch];
  const freeze = Boolean(opts.freezeHistory);
  const commit = !freeze || Boolean(opts.commitHistory);
  if (id === "scan") return runScan(inTex, dstRT, now, ch);
  if (id === "tdisp") {
    const wantF16 = Boolean(state.floatRT && hasFloatRT());
    if (!C.hist || C.hist.w !== state.procW || C.hist.h !== state.procH || C.hist.float16 !== wantF16) {
      if (C.hist) { gl.deleteTexture(C.hist.tex); gl.deleteFramebuffer(C.hist.fbo); }
      C.hist = makeHistArray(state.procW, state.procH, TD_LAYERS);
      if (!C.hist) { degradeRes("time displace"); return inTex; }
      const HP = C.hist;
      gl.bindFramebuffer(gl.FRAMEBUFFER, HP.fbo);
      gl.viewport(0, 0, state.procW, state.procH);
      gl.useProgram(progs.COPY.prog);
      gl.uniform2f(U(progs.COPY, "u_res"), state.procW, state.procH);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, inTex);
      gl.uniform1i(U(progs.COPY, "u_tex"), 0);
      for (let L = 0; L < HP.n; L++) {
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, HP.tex, 0, L);
        drawQuad();
      }
    }
    const H = C.hist;
    const writeHead = (H.head + 1) % H.n;
    if (commit) H.head = writeHead;
    gl.bindFramebuffer(gl.FRAMEBUFFER, H.fbo);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, H.tex, 0, writeHead);
    gl.viewport(0, 0, state.procW, state.procH);
    gl.useProgram(progs.COPY.prog);
    gl.uniform2f(U(progs.COPY, "u_res"), state.procW, state.procH);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inTex);
    gl.uniform1i(U(progs.COPY, "u_tex"), 0);
    drawQuad();
    return runPass(progs.TDISP, inTex, dstRT.fbo, state.procW, state.procH, (pr) => {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, H.tex);
      gl.uniform1i(U(pr, "u_hist"), 1);
      gl.uniform1f(U(pr, "u_layers"), H.n);
      gl.uniform1f(U(pr, "u_head"), writeHead);
      gl.uniform1f(U(pr, "u_time"), now);
    }, ch);
  }
  if (id === "dct") {
    const tmp = (dstRT === targets.scratch1) ? targets.scratch2 : targets.scratch1;
    runPass(progs.DCT, inTex, tmp.fbo, state.procW, state.procH, (pr) => gl.uniform1f(U(pr, "u_axis"), 0), ch);
    return runPass(progs.DCT, tmp.tex, dstRT.fbo, state.procW, state.procH, (pr) => gl.uniform1f(U(pr, "u_axis"), 1), ch);
  }
  if (id === "sig") {
    if (getCur("sigModel", ch) >= 0.5) return runTapePass(inTex, dstRT, now, ch);
    return runPass(progs.SIG, inTex, dstRT.fbo, state.procW, state.procH, (pr) => sigExtras(pr, now, ch), ch);
  }
  if (id === "col") return runPass(progs.COL, inTex, dstRT.fbo, state.procW, state.procH, (pr) => colExtras(pr, now, ch), ch);
  if (id === "glitch") return runPass(progs.GLITCH, inTex, dstRT.fbo, state.procW, state.procH, (pr) => { gl.uniform1f(U(pr, "u_time"), now); }, ch);
  if (id === "lab") {
    return runPass(progs.LAB, inTex, dstRT.fbo, state.procW, state.procH, (pr) => {
      gl.uniform1f(U(pr, "u_time"), now);
      gl.uniform1f(U(pr, "u_frame"), state.frameNo);
      gl.uniform1f(U(pr, "u_fieldSrc"), sw.fieldSrc);
    }, ch);
  }
  if (id === "flow") {
    if (state.frameNo - (C.flowLast ?? -99) > 1) {
      runPass(progs.COPY, inTex, C.flowA.fbo, state.procW, state.procH, null, ch);
      runPass(progs.COPY, inTex, C.flowSrc.fbo, state.procW, state.procH, null, ch);
    }
    C.flowLast = state.frameNo;
    runPass(progs.FLOW, inTex, dstRT.fbo, state.procW, state.procH, (pr) => {
      gl.uniform1f(U(pr, "u_time"), now);
      gl.uniform1f(U(pr, "u_flowField"), sw.flowField);
      gl.uniform1f(U(pr, "u_flowEdge"), sw.flowEdge);
      gl.uniform1f(U(pr, "u_linearHdr"), state.workingSpace === "linear16f" ? 1 : 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, C.flowA.tex);
      gl.uniform1i(U(pr, "u_flowPrev"), 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, C.flowSrc.tex);
      gl.uniform1i(U(pr, "u_srcPrev"), 2);
    }, ch);
    if (commit) {
      runPass(progs.COPY, inTex, C.flowSrc.fbo, state.procW, state.procH, null, ch);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, dstRT.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, C.flowB.fbo);
      gl.blitFramebuffer(0, 0, state.procW, state.procH, 0, 0, state.procW, state.procH, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      const t = C.flowA;
      C.flowA = C.flowB;
      C.flowB = t;
    }
  }
}

function uploadSource(ch, dt) {
  const SRC = hooks.getSources();
  const S = SRC[ch];
  if (sourceFrozen(ch)) return;
  if (S.mode === "raw") return;
  if (S.mode === "synth" || S.mode === "feed" || S.mode === "glsl") {
    S.aspect = state.procW / state.procH;
    S.has = 1;
    S.patClock += dt * S.speed * (S.tpRate === undefined ? 1 : S.tpRate);
    return;
  }
  const gl = getGL();
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.bindTexture(gl.TEXTURE_2D, targets.srcTex[ch]);
  if (S.mode === "pattern" || S.mode === "text") {
    S.patClock += dt * S.speed * (S.tpRate === undefined ? 1 : S.tpRate);
    if (S.mode === "text") hooks.drawTextSource(S, S.patClock);
    else hooks.drawPattern(S, S.patClock);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, S.patCanvas);
    S.aspect = S.patCanvas.width / S.patCanvas.height;
    S.has = 1;
  } else if (S.mode === "file" && S.still) {
    if (S.stillDirty) {
      if (S.stillBuf) {
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, S.stillW, S.stillH, 0, gl.RGBA, gl.UNSIGNED_BYTE, S.stillBuf);
          S.aspect = S.stillW / Math.max(1, S.stillH);
          S.has = 1;
          S.stillDirty = false;
        } catch (_) {}
      } else if (S.stillEl) {
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, S.stillEl);
          const ew = S.stillEl.naturalWidth || S.stillEl.videoWidth || S.stillEl.width || state.procW;
          const eh = S.stillEl.naturalHeight || S.stillEl.videoHeight || S.stillEl.height || state.procH;
          S.aspect = ew / Math.max(1, eh);
          S.has = 1;
          S.stillDirty = false;
        } catch (_) {}
      }
    }
    if ((S.stillDirty || S.stillAnim) && S.img && S.img.complete && S.img.naturalWidth > 0) {
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, S.img);
        S.aspect = S.img.naturalWidth / S.img.naturalHeight;
        S.has = 1;
        S.stillDirty = false;
      } catch (_) {}
    }
  } else if (S.video.readyState >= 2 && S.video.videoWidth > 0) {
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, S.video);
      S.aspect = S.video.videoWidth / S.video.videoHeight;
      S.has = 1;
    } catch (_) {}
  }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
}

function renderGen(ch, now) {
  const gl = getGL();
  const progs = getPrograms();
  const C = targets.chanRT[ch], M = state.genMode[ch];
  gl.bindFramebuffer(gl.FRAMEBUFFER, C.gen.fbo);
  gl.viewport(0, 0, state.procW, state.procH);
  gl.useProgram(progs.GEN.prog);
  gl.uniform2f(U(progs.GEN, "u_res"), state.procW, state.procH);
  gl.uniform1f(U(progs.GEN, "u_time"), now);
  gl.uniform1f(U(progs.GEN, "u_shape"), M.shape);
  gl.uniform1f(U(progs.GEN, "u_wave"), M.wave);
  gl.uniform1f(U(progs.GEN, "u_colmode"), M.col);
  setParamUniforms(progs.GEN, ch);
  drawQuad();
  return C.gen.tex;
}

function glslDate(now) {
  if (state.offline || getSyncSeed() !== null) {
    const d = new Date(Date.UTC(2026, 0, 1) + Math.max(0, Number(now) || 0) * 1000);
    return [
      d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(),
      d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds() + d.getUTCMilliseconds() / 1000,
    ];
  }
  const t = performance.now();
  if (t - glslDateAt > 1000) {
    glslDateAt = t;
    const d = new Date();
    glslDateCache = [
      d.getFullYear(), d.getMonth(), d.getDate(),
      d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000,
    ];
  }
  return glslDateCache;
}

function renderGlsl(ch, now, dt, opts = {}) {
  const gl = getGL();
  const progs = getPrograms();
  const C = targets.chanRT[ch], S = hooks.getSources()[ch];
  const pr = hooks.glslProgOf(ch);
  if (!pr) return C.gen.tex;
  if (!C.glslPrev) C.glslPrev = makeRT(state.procW, state.procH);
  const commit = !opts.freezeHistory || Boolean(opts.commitHistory);
  gl.bindFramebuffer(gl.FRAMEBUFFER, C.gen.fbo);
  gl.viewport(0, 0, state.procW, state.procH);
  gl.useProgram(pr.prog);
  const u = (n) => { if (!(n in pr.loc)) pr.loc[n] = gl.getUniformLocation(pr.prog, n); return pr.loc[n]; };
  gl.uniform3f(u("iResolution"), state.procW, state.procH, 1.0);
  gl.uniform1f(u("iTime"), S.patClock);
  gl.uniform1f(u("iTimeDelta"), dt || 1 / 60);
  gl.uniform1f(u("iFrameRate"), dt > 0 ? 1 / dt : 60);
  gl.uniform1f(u("iSampleRate"), 44100);
  gl.uniform1i(u("iFrame"), S.glslFrame | 0);
  gl.uniform4f(u("iMouse"), state.procW * 0.5, state.procH * 0.5, 0, 0);
  const d = glslDate(now);
  gl.uniform4f(u("iDate"), d[0], d[1], d[2], d[3]);
  const feeds = [S.glslF0 || "none", "self", S.glslF2 || "none", "none"];
  for (let i = 0; i < 4; i++) {
    const f = feeds[i];
    const t = (f === "none") ? targets.blackTex
      : (f === "self") ? (C.glslPrev ? C.glslPrev.tex : targets.blackTex)
      : (f === "BUS1" || f === "BUS2" || f === "PGM") ? feedTex(f)
      : (srcReady(f) && targets.chanRT[f] && targets.chanRT[f].out) ? targets.chanRT[f].out.tex : targets.blackTex;
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.uniform1i(u("iChannel" + i), i);
  }
  gl.uniform3fv(u("iChannelResolution[0]"), new Float32Array([
    state.procW, state.procH, 1, state.procW, state.procH, 1, state.procW, state.procH, 1, state.procW, state.procH, 1,
  ]));
  gl.uniform1fv(u("iChannelTime[0]"), new Float32Array([S.patClock, S.patClock, S.patClock, S.patClock]));
  drawQuad();
  if (commit) {
    S.glslFrame = (S.glslFrame | 0) + 1;
    if (C.glslPrev) runPass(progs.COPY, C.gen.tex, C.glslPrev.fbo, state.procW, state.procH, null, ch);
  }
  return C.gen.tex;
}

export function renderChannel(ch, now, dt, opts = {}) {
  const gl = getGL();
  const progs = getPrograms();
  const sw = state.switches;
  ensureChanRT(ch);
  const C = targets.chanRT[ch], S = hooks.getSources()[ch];
  const freeze = Boolean(opts.freezeHistory);
  const commit = !freeze || Boolean(opts.commitHistory);
  const chanSrcTex = (S.mode === "synth") ? (sourceFrozen(ch) ? C.gen.tex : renderGen(ch, now))
    : (S.mode === "glsl") ? (sourceFrozen(ch) ? C.gen.tex : renderGlsl(ch, now, dt, opts))
    : (S.mode === "feed") ? feedTex(S.feed || "PGM")
    : (S.mode === "raw") ? getRawTex(ch)
    : targets.srcTex[ch];

  const RING_N = targets.RING_N;
  const delayN = Math.max(1, Math.min(RING_N - 1, Math.round(getCur("delayF", ch))));
  const useTime = getCur("echo", ch) > 0.003 || getCur("stutter", ch) > 0.003 || stutterHeld[ch];
  if (useTime) ensureRing(C);
  if (!freeze) {
    if (getCur("stutter", ch) > 0.003) {
      if (!stutterHeld[ch] && runtimeRandom() < Math.pow(getCur("stutter", ch), 2) * dt * 10) {
        stutterHeld[ch] = true;
        stutterT[ch] = 0.08 + runtimeRandom() * 0.6 * getCur("stutter", ch);
      }
    }
    if (stutterHeld[ch]) {
      stutterT[ch] -= dt;
      if (stutterT[ch] <= 0) stutterHeld[ch] = false;
    }
  }
  const hasDelay = (C.ring && C.ringFilled >= delayN) ? 1 : 0;
  const readIdx = C.ring ? ((C.ringW - delayN + RING_N * 2) % RING_N) : 0;
  const prevTex = (freeze && C.subPrevSnap)
    ? C.subPrevSnap.tex
    : (sw.rescanMode ? C.crt : C.out).tex;

  gl.bindFramebuffer(gl.FRAMEBUFFER, C.fbNext.fbo);
  gl.viewport(0, 0, state.procW, state.procH);
  gl.useProgram(progs.FB.prog);
  gl.uniform2f(U(progs.FB, "u_res"), state.procW, state.procH);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, chanSrcTex);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, prevTex);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, hasDelay ? C.ring[readIdx].tex : chanSrcTex);
  gl.uniform1i(U(progs.FB, "u_src"), 0);
  gl.uniform1i(U(progs.FB, "u_prev"), 1);
  gl.uniform1i(U(progs.FB, "u_delayT"), 2);
  gl.uniform1f(U(progs.FB, "u_srcAspect"), S.aspect);
  gl.uniform1f(U(progs.FB, "u_hasSrc"), S.has);
  gl.uniform1f(U(progs.FB, "u_hasDelay"), hasDelay);
  gl.uniform1f(U(progs.FB, "u_time"), now);
  gl.uniform1ui(U(progs.FB, "u_frameId"), (state.frameNo ^ (CHANNELS.indexOf(ch) * 0x9E3779B9)) >>> 0);
  gl.uniform1f(U(progs.FB, "u_fbMode"), sw.fbTrailMode ? 1 : 0);
  gl.uniform1f(U(progs.FB, "u_keyMode"), sw.keyChroma ? 1 : 0);
  gl.uniform1f(U(progs.FB, "u_edgeMode"), guardEdgeFor(ch));
  gl.uniform1f(U(progs.FB, "u_fbWrap"), sw.fbWrap);
  gl.uniform1f(U(progs.FB, "u_fbMirror"), sw.fbMirror);
  gl.uniform1f(U(progs.FB, "u_fbBlend"), sw.fbBlend);
  gl.uniform1f(U(progs.FB, "u_fbNL"), sw.fbNL);
  gl.uniform1f(U(progs.FB, "u_fbInvert"), sw.fbInvert ? 1 : 0);
  gl.uniform1f(U(progs.FB, "u_fbFlip"), sw.fbFlip);
  gl.uniform1f(U(progs.FB, "u_autoGain"), targets.autoGain[ch]);
  gl.uniform1f(U(progs.FB, "u_flipMode"), Math.round(getCur("flipMode", ch)));
  gl.uniform1f(U(progs.FB, "u_mirrorMode"), Math.round(getCur("mirrorMode", ch)));
  gl.uniform1f(U(progs.FB, "u_multiN"), Math.round(getCur("multiN", ch)));
  gl.uniform1f(U(progs.FB, "u_shakeX"), shakeOff[ch].x);
  gl.uniform1f(U(progs.FB, "u_shakeY"), shakeOff[ch].y);
  gl.uniform1f(U(progs.FB, "u_linearHdr"), state.workingSpace === "linear16f" ? 1 : 0);
  gl.uniform1f(U(progs.FB, "u_srcIsLinear"), ((S.mode === "raw" && isRawLinear(ch)) || S.mode === "feed") ? 1 : 0);
  gl.uniform1f(U(progs.FB, "u_hdrBoost"), state.hdrBoost || 0);
  setParamUniforms(progs.FB, ch);
  drawQuad();

  if (useTime && C.ring && !stutterHeld[ch] && commit) {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, C.fbNext.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, C.ring[C.ringW].fbo);
    gl.blitFramebuffer(0, 0, state.procW, state.procH, 0, 0, state.procW, state.procH, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    C.ringW = (C.ringW + 1) % RING_N;
    C.ringFilled = Math.min(C.ringFilled + 1, RING_N);
  }

  const active = state.chainOrder.filter((id) => state.stageEnabled[id] && stageNeeded(id, ch));
  let srcT = C.fbNext.tex;
  const scratch = [targets.scratch1, targets.scratch2];
  let si = 0;
  for (let k = 0; k < active.length; k++) {
    const last = (k === active.length - 1);
    const dst = last ? C.out : scratch[si];
    runStage(active[k], srcT, dst, now, ch, opts);
    srcT = dst.tex;
    si ^= 1;
  }
  if (active.length === 0) runPass(progs.COPY, srcT, C.out.fbo, state.procW, state.procH, null, ch);
  C.outValid = true;
}

function mixLocs() {
  if (!mixLocList) mixLocList = MIXP.map((id) => U(getPrograms().MIX, "u_" + id));
  return mixLocList;
}

function computeLiveChannels(sw, mCur, SRC) {
  const b1 = sw.busSrc.b1, b2 = sw.busSrc.b2;
  const layers = sw.mixTopo === 1;
  const masterLive = layers ? true : (mCur.busMix > 0.0005 || state.multiView);
  const live = { A: false, B: false, C: false, D: false };
  if (layers) {
    for (let i = 0; i < 4; i++) {
      const ch = sw.laySrc[i];
      if (!ch || CHANNELS.indexOf(ch) < 0) continue;
      if (i === 0 || (mCur["layOp" + (i + 1)] > 0.0005 && srcReady(ch))) live[ch] = true;
    }
    if (state.multiView) for (const ch of CHANNELS) if (srcReady(ch)) live[ch] = true;
  } else {
    live[b1[0]] = true;
    if (srcReady(b1[1]) && (mCur.abMix > 0.0005 || state.multiView)) live[b1[1]] = true;
    if (masterLive) {
      if (srcReady(b2[0])) live[b2[0]] = true;
      if (srcReady(b2[1]) && (mCur.cdMix > 0.0005 || state.multiView)) live[b2[1]] = true;
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    for (const ch of CHANNELS) {
      if (!live[ch]) continue;
      const S = SRC[ch];
      if (S.mode !== "feed") continue;
      const f = S.feed || "PGM";
      if (f === "BUS1" || f === "BUS2" || f === "PGM") continue;
      if (f !== ch && !live[f] && srcReady(f)) live[f] = true;
    }
  }
  return { live, masterLive, layers, b1, b2 };
}

function advanceFramePrologue(now, dt) {
  const sw = state.switches;
  state.frameNo++;
  sizeCanvasIfNeeded();
  hooks.updateAudio(dt);
  hooks.driveTransport(dt);
  updateContentAnalysis(dt);
  hooks.updateGlide(dt);
  hooks.updatePerf(dt);
  hooks.updateMod(dt, now);
  hooks.pushModHistory();
  hooks.applyParams(dt);

  const mod = hooks.getMod();
  const modBright = (mod && mod.modVal && mod.modVal.bright) || 0.4;
  for (const ch of CHANNELS) {
    const amt = sw.fbNoServo ? 0 : getCur("fbAuto", ch);
    if (amt > 0.003) {
      const target = 0.42;
      const err = target - modBright;
      targets.autoGain[ch] = Math.max(0.6, Math.min(1.4, targets.autoGain[ch] + err * dt * 1.2 * amt));
    } else if (!sw.fbNoServo) {
      targets.autoGain[ch] += (1 - targets.autoGain[ch]) * Math.min(1, dt * 3);
    }
  }

  for (const ch of CHANNELS) {
    const sk = getCur("shake", ch);
    if (sk > 0.003) {
      shakeT[ch] -= dt;
      if (shakeT[ch] <= 0) {
        shakeT[ch] = 0.02 + (1 - getCur("shakeRate", ch)) * 0.35;
        shakeOff[ch].x = (runtimeRandom() * 2 - 1) * sk * 0.09;
        shakeOff[ch].y = (runtimeRandom() * 2 - 1) * sk * 0.09;
      }
    } else {
      shakeOff[ch].x = 0;
      shakeOff[ch].y = 0;
    }
    const vr = getCur("vRoll", ch);
    state.vrollpos[ch] = (state.vrollpos[ch] + Math.sign(vr) * Math.pow(Math.abs(vr), 2.2) * dt * 3.0) % 1;
    state.humpos[ch] = (state.humpos[ch] + dt * (0.05 + getCur("humBar", ch) * 0.1)) % 1;
  }
}

export function renderPreShutter(now, dt, opts = {}) {
  const gl = getGL();
  const canvas = getCanvas();
  const progs = getPrograms();
  const sw = state.switches;
  const mCur = state.mCur;

  if (!opts.subMode && !opts.skipPrologue) {
    advanceFramePrologue(now, dt);
  } else {
    hooks.applyParams(0);
  }

  const SRC = hooks.getSources();
  const { live, masterLive, layers, b1, b2 } = computeLiveChannels(sw, mCur, SRC);
  state.liveList = CHANNELS.filter((c) => live[c]).join("+");
  state.liveNow = live;
  if (!opts.syncAlreadyUpdated) {
    updateSyncModel(dt, now, live);
  }
  const chDt = opts.subMode ? 0 : dt;
  for (const ch of CHANNELS) {
    if (!live[ch]) continue;
    uploadSource(ch, chDt);
    renderChannel(ch, now, chDt, opts);
  }

  const meltOff = state.stageEnabled.melt === false;
  function edgeLive(ids) { return !meltOff && mCur[ids[MIXP_EDGE]] > 0.002 && mCur[ids[MIXP_EDGE + 2]] > 0.002; }
  function mixPass(dstRT, texA, texB, hasB, ids, mode, inv, blend, key, prevTex, melt) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, dstRT.fbo);
    gl.viewport(0, 0, state.procW, state.procH);
    gl.useProgram(progs.MIX.prog);
    gl.uniform2f(U(progs.MIX, "u_res"), state.procW, state.procH);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texA);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texB);
    gl.uniform1i(U(progs.MIX, "u_texA"), 0);
    gl.uniform1i(U(progs.MIX, "u_texB"), 1);
    gl.uniform1f(U(progs.MIX, "u_hasB"), hasB ? 1 : 0);
    gl.uniform1f(U(progs.MIX, "u_mixMode"), mode);
    gl.uniform1f(U(progs.MIX, "u_wipeInv"), inv ? 1 : 0);
    gl.uniform1f(U(progs.MIX, "u_mixBlend"), blend || 0);
    gl.uniform1f(U(progs.MIX, "u_mixKey"), key || 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, prevTex || targets.blackTex);
    gl.uniform1i(U(progs.MIX, "u_prev"), 2);
    gl.uniform1f(U(progs.MIX, "u_hasPrev"), prevTex ? 1 : 0);
    gl.uniform1f(U(progs.MIX, "u_time"), now);
    gl.uniform1f(U(progs.MIX, "u_meltMode"), melt || 0);
    gl.uniform1f(U(progs.MIX, "u_mixAlphaLaw"), mCur.mixAlphaLaw);
    gl.uniform1f(U(progs.MIX, "u_linearHdr"), state.workingSpace === "linear16f" ? 1 : 0);
    const locs = mixLocs();
    for (let i = 0; i < locs.length; i++) gl.uniform1f(locs[i], (meltOff && i >= MIXP_EDGE && i <= MIXP_EDGE + 5) ? 0 : mCur[ids[i]]);
    drawQuad();
  }

  let p1 = null, p2t = null, pM = null;
  const swapHist = !opts.freezeHistory || opts.mixHistDoSwap !== false;
  const useFrozenMixHist = Boolean(opts.freezeHistory && !swapHist);
  const byp1 = !!state.secBypass["mixer"], byp2 = !!state.secBypass["mixer2"], bypM = !!state.secBypass["mixerM"];
  const mMode1 = byp1 ? 0 : sw.mixMode, mBl1 = byp1 ? 0 : sw.mixBlend, mKy1 = byp1 ? 0 : sw.mixKey, mMl1 = byp1 ? 0 : sw.meltMode;
  const mMode2 = byp2 ? 0 : sw.mixMode2, mBl2 = byp2 ? 0 : sw.mixBlend2, mKy2 = byp2 ? 0 : sw.mixKey2, mMl2 = byp2 ? 0 : sw.meltMode2;
  const mModeM = bypM ? 0 : sw.mixModeM, mBlM = bypM ? 0 : sw.mixBlendM, mKyM = bypM ? 0 : sw.mixKeyM, mMlM = bypM ? 0 : sw.meltModeM;

  if (layers) {
    ensureShared("busOut1");
    ensureShared("busOut2");
    const bypL = !!state.secBypass["layers"];
    let src = targets.busOut2, dst = targets.busOut1;
    clearRT(src);
    for (let i = 0; i < 4; i++) {
      const ch = sw.laySrc[i];
      const tex = (ch && live[ch]) ? chanOutTex(ch) : targets.blackTex;
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, state.procW, state.procH);
      gl.useProgram(progs.LAYER.prog);
      gl.uniform2f(U(progs.LAYER, "u_res"), state.procW, state.procH);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(U(progs.LAYER, "u_texA"), 0);
      gl.uniform1i(U(progs.LAYER, "u_texB"), 1);
      const n = i + 1;
      gl.uniform1f(U(progs.LAYER, "u_layOp"), (ch && live[ch]) ? mCur["layOp" + n] : 0);
      gl.uniform1f(U(progs.LAYER, "u_layBlend"), bypL ? 0 : (sw.layBlend[i] || 0));
      gl.uniform1f(U(progs.LAYER, "u_layKeyMode"), bypL ? 0 : (sw.layKeyMode[i] || 0));
      gl.uniform1f(U(progs.LAYER, "u_layKey"), mCur["layKey" + n]);
      gl.uniform1f(U(progs.LAYER, "u_layKeyT"), mCur["layKeyT" + n]);
      gl.uniform1f(U(progs.LAYER, "u_layKeyS"), mCur["layKeyS" + n]);
      gl.uniform1f(U(progs.LAYER, "u_layKeyHue"), mCur["layKeyH" + n]);
      drawQuad();
      const t = src; src = dst; dst = t;
    }
    if (edgeLive(MIXBUS.bM)) {
      ensureShared("mixHist");
      if (!useFrozenMixHist) {
        const t = targets.mixOut; targets.mixOut = targets.mixHist; targets.mixHist = t;
      }
      pM = targets.mixHist.tex;
    }
    mixPass(targets.mixOut, src.tex, src.tex, false, MIXBUS.bM, 0, false, 0, 0, pM, mMlM);
  } else if (masterLive) {
    ensureShared("busOut1");
    ensureShared("busOut2");
    if (edgeLive(MIXBUS.b1)) {
      ensureShared("busHist1");
      if (!useFrozenMixHist) { const t = targets.busOut1; targets.busOut1 = targets.busHist1; targets.busHist1 = t; }
      p1 = targets.busHist1.tex;
    }
    if (edgeLive(MIXBUS.b2)) {
      ensureShared("busHist2");
      if (!useFrozenMixHist) { const t = targets.busOut2; targets.busOut2 = targets.busHist2; targets.busHist2 = t; }
      p2t = targets.busHist2.tex;
    }
    if (edgeLive(MIXBUS.bM)) {
      ensureShared("mixHist");
      if (!useFrozenMixHist) { const t = targets.mixOut; targets.mixOut = targets.mixHist; targets.mixHist = t; }
      pM = targets.mixHist.tex;
    }
    mixPass(targets.busOut1, chanOutTex(b1[0]), chanOutTex(b1[1]), live[b1[1]], MIXBUS.b1, mMode1, sw.wipeInv, mBl1, mKy1, p1, mMl1);
    mixPass(targets.busOut2, chanOutTex(b2[0]), chanOutTex(b2[1]), live[b2[1]], MIXBUS.b2, mMode2, sw.wipeInv2, mBl2, mKy2, p2t, mMl2);
    mixPass(targets.mixOut, targets.busOut1.tex, targets.busOut2.tex, true, MIXBUS.bM, mModeM, sw.wipeInvM, mBlM, mKyM, pM, mMlM);
  } else {
    if (edgeLive(MIXBUS.b1)) {
      ensureShared("mixHist");
      if (!useFrozenMixHist) { const t = targets.mixOut; targets.mixOut = targets.mixHist; targets.mixHist = t; }
      p1 = targets.mixHist.tex;
    }
    mixPass(targets.mixOut, chanOutTex(b1[0]), chanOutTex(b1[1]), live[b1[1]], MIXBUS.b1, mMode1, sw.wipeInv, mBl1, mKy1, p1, mMl1);
  }

  if (!opts.subMode && state.multiView) {
    targets.finalOut16 = null;
    for (const ch of CHANNELS) ensureChanRT(ch);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(progs.MULTI.prog);
    gl.uniform2f(U(progs.MULTI, "u_res"), canvas.width, canvas.height);
    const bind = (unit, name, tex) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(U(progs.MULTI, name), unit);
    };
    bind(0, "u_a", chanOutTex("A"));
    bind(1, "u_b", chanOutTex("B"));
    bind(2, "u_c", chanOutTex("C"));
    bind(3, "u_d", chanOutTex("D"));
    bind(4, "u_b1", targets.busOut1 ? targets.busOut1.tex : targets.mixOut.tex);
    bind(5, "u_pgm", targets.mixOut.tex);
    const cellOf = { A: 0, B: 1, C: 3, D: 4 };
    gl.uniform1f(U(progs.MULTI, "u_active"), cellOf[state.activeChan]);
    for (const ch of CHANNELS) gl.uniform1f(U(progs.MULTI, "u_live" + ch), live[ch] ? 1 : 0);
    drawQuad();
    frameEnd(now, dt);
    return { multiViewDone: true, outTex: targets.mixOut.tex };
  }

  return { multiViewDone: false, outTex: targets.mixOut.tex };
}

export function renderPostShutter(inTex, now, dt, opts = {}) {
  const gl = getGL();
  const canvas = getCanvas();
  const progs = getPrograms();
  const sw = state.switches;
  const mCur = state.mCur;

  let outTex = inTex;
  if (mCur.ilAmt > 0.003) {
    const wantF16 = Boolean(state.floatRT && hasFloatRT());
    if (targets.fieldPrev && (targets.fieldPrev.w !== state.procW || targets.fieldPrev.h !== state.procH || targets.fieldPrev.float16 !== wantF16)) { freeRT(targets.fieldPrev); targets.fieldPrev = null; }
    if (targets.fieldOut && (targets.fieldOut.w !== state.procW || targets.fieldOut.h !== state.procH || targets.fieldOut.float16 !== wantF16)) { freeRT(targets.fieldOut); targets.fieldOut = null; }
    if (!targets.fieldPrev) targets.fieldPrev = makeRT(state.procW, state.procH);
    if (!targets.fieldOut) targets.fieldOut = makeRT(state.procW, state.procH);
    if (targets.fieldPrev && targets.fieldOut) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.fieldOut.fbo);
      gl.viewport(0, 0, state.procW, state.procH);
      gl.useProgram(progs.FIELD.prog);
      gl.uniform2f(U(progs.FIELD, "u_res"), state.procW, state.procH);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, inTex);
      gl.uniform1i(U(progs.FIELD, "u_tex"), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, targets.fieldPrev.tex);
      gl.uniform1i(U(progs.FIELD, "u_prevField"), 1);
      gl.uniform1f(U(progs.FIELD, "u_ilMode"), sw.ilMode);
      gl.uniform1f(U(progs.FIELD, "u_ilOrder"), sw.ilOrder ? 1 : 0);
      gl.uniform1f(U(progs.FIELD, "u_parity"), state.frameNo % 2);
      gl.uniform1f(U(progs.FIELD, "u_time"), now);
      setParamUniforms(progs.FIELD, "A");
      drawQuad();
      outTex = targets.fieldOut.tex;
      runPass(progs.COPY, inTex, targets.fieldPrev.fbo, state.procW, state.procH, null, "A");
    }
  }
  if (mCur.osdShow > 0.003) updateOSD(now, dt);

  const useOut16 = Boolean(state.floatRT && hasFloatRT());
  if (useOut16) {
    if (targets.out16 && (targets.out16.w !== canvas.width || targets.out16.h !== canvas.height)) {
      freeRT(targets.out16);
      targets.out16 = null;
    }
    if (!targets.out16) targets.out16 = makeRT(canvas.width, canvas.height, true);
  }
  const activeOut16 = (useOut16 && targets.out16) ? targets.out16 : null;

  let curIsLinear = opts.preIsLinear !== undefined ? Boolean(opts.preIsLinear) : (state.workingSpace === "linear16f");
  let filmDone = false;
  const useTubeLag = mCur.tubeLagModel >= 0.5;
  let crtP = crtParamsFromStrength(mCur.crtDynConv || 0, canvas.width);
  if (useTubeLag && !(mCur.crtDynConv > 0.001) && !(crtOverrides && crtOverrides.rho_rgb)) {
    crtP = {
      ...crtP,
      rho_rgb: DEFAULT_TUBE_RHO.map((r) => (mCur.phosphor > 0.003 ? r * mCur.phosphor : r)),
    };
  }
  if (mCur.crtDynConv > 0.001 && !useTubeLag && (!crtOverrides || crtOverrides.halo === undefined)) {
    crtP = { ...crtP, halo: 0 };
  }
  if (crtOverrides) {
    crtP = { ...crtP, ...crtOverrides };
  }

  if (useTubeLag) {
    ensureShared("persistA");
    ensureShared("persistB");
    if (targets.persistA && targets.persistB) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.persistB.fbo);
      gl.viewport(0, 0, state.procW, state.procH);
      gl.useProgram(progs.PHOS.prog);
      gl.uniform2f(U(progs.PHOS, "u_res"), state.procW, state.procH);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, outTex);
      gl.uniform1i(U(progs.PHOS, "u_cur"), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, targets.persistA.tex);
      gl.uniform1i(U(progs.PHOS, "u_prev"), 1);
      setParamUniforms(progs.PHOS, "A");
      gl.uniform1f(U(progs.PHOS, "u_tubeLagModel"), 1);
      gl.uniform1f(U(progs.PHOS, "u_linearInput"), curIsLinear ? 1 : 0);
      gl.uniform1f(U(progs.PHOS, "u_tubeInit"), targets.persistInitialized ? 0 : 1);
      gl.uniform3f(U(progs.PHOS, "u_rhoRgb"), crtP.rho_rgb[0], crtP.rho_rgb[1], crtP.rho_rgb[2]);
      drawQuad();
      const t = targets.persistA;
      targets.persistA = targets.persistB;
      targets.persistB = t;
      targets.persistInitialized = true;
      outTex = targets.persistA.tex;
      curIsLinear = true;
    }
  }

  if (mCur.lensPsfModel >= 0.5) {
    const discRes = runDiscPsfPass(outTex, state.procW, state.procH, { isLinear: curIsLinear, outDelinearize: false });
    if (discRes) { outTex = discRes.tex; curIsLinear = true; }
    const glareRes = runGlarePass(outTex, state.procW, state.procH, { isLinear: curIsLinear, outDelinearize: false });
    if (glareRes) { outTex = glareRes.tex; curIsLinear = true; }
  }

  if (mCur.leakModel >= 0.5) {
    const leakRes = runLeakPass(outTex, state.procW, state.procH, now, { isLinear: curIsLinear, outDelinearize: false });
    if (leakRes) { outTex = leakRes.tex; curIsLinear = true; }
  }

  const wantRawLinearOut = state.workingSpace === "linear16f" && !state.linearOdt;
  const filmRes = runFilmPass(outTex, state.procW, state.procH, { isLinear: curIsLinear, outLinear: wantRawLinearOut });
  if (filmRes) {
    outTex = filmRes.tex;
    curIsLinear = wantRawLinearOut;
    filmDone = !wantRawLinearOut;
  }

  const wantPersist = !useTubeLag && mCur.phosphor > 0.003;
  if (wantPersist) { ensureShared("persistA"); ensureShared("persistB"); }

  const wantCrtHalo = !filmDone && !wantRawLinearOut && crtP.halo > 1e-4 && crtP.halo_sigma_px > 1e-4;
  let crtTargetFbo = activeOut16 ? activeOut16.fbo : null;
  if (!activeOut16 && wantCrtHalo) {
    const wantF16 = hasFloatRT();
    if (targets.crtHaloRT && (targets.crtHaloRT.w !== canvas.width || targets.crtHaloRT.h !== canvas.height || targets.crtHaloRT.float16 !== wantF16)) {
      freeRT(targets.crtHaloRT);
      targets.crtHaloRT = null;
    }
    if (!targets.crtHaloRT) targets.crtHaloRT = makeRT(canvas.width, canvas.height, wantF16);
    if (targets.crtHaloRT) crtTargetFbo = targets.crtHaloRT.fbo;
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, crtTargetFbo);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.useProgram(progs.CRT.prog);
  gl.uniform2f(U(progs.CRT, "u_res"), canvas.width, canvas.height);
  gl.uniform2f(U(progs.CRT, "u_procRes"), state.procW, state.procH);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, outTex);
  gl.uniform1i(U(progs.CRT, "u_tex"), 0);
  gl.uniform1f(U(progs.CRT, "u_time"), now);
  gl.uniform1ui(U(progs.CRT, "u_frameId"), state.frameNo >>> 0);
  gl.uniform1f(U(progs.CRT, "u_outModel"), sw.outModel);
  gl.uniform1f(U(progs.CRT, "u_probe"), sw.probeMode);
  gl.uniform1f(U(progs.CRT, "u_rows"), SROWS);
  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(gl.TEXTURE_2D, targets.dispTex);
  gl.uniform1i(U(progs.CRT, "u_probeT"), 3);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, targets.persistA ? targets.persistA.tex : targets.blackTex);
  gl.uniform1i(U(progs.CRT, "u_persist"), 1);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, osdTex);
  gl.uniform1i(U(progs.CRT, "u_osd"), 2);
  gl.uniform1f(U(progs.CRT, "u_hasPersist"), wantPersist ? 1 : 0);
  gl.uniform1f(U(progs.CRT, "u_linearHdr"), state.workingSpace === "linear16f" ? 1 : 0);
  gl.uniform1f(U(progs.CRT, "u_linearOdt"), state.linearOdt ? 1 : 0);
  setParamUniforms(progs.CRT, "A");
  const hasConv = (mCur.crtDynConv > 0.001) || Boolean(crtOverrides && (crtOverrides.static_px || crtOverrides.dynamic_px));
  const physActive = Boolean(opts.shutterActive) || useTubeLag || mCur.lensPsfModel >= 0.5 || mCur.leakModel >= 0.5
    || filmDone || hasConv || CHANNELS.some((c) => state.liveNow[c] && getCur("sigModel", c) >= 0.5);
  gl.uniform1f(U(progs.CRT, "u_crtDynConv"), hasConv ? Math.max(mCur.crtDynConv || 0, 1.0) : 0.0);
  gl.uniform1f(U(progs.CRT, "u_filmDone"), filmDone ? 1 : 0);
  gl.uniform1f(U(progs.CRT, "u_texIsLinear"), curIsLinear ? 1 : 0);
  gl.uniform1f(U(progs.CRT, "u_physActive"), physActive ? 1 : 0);
  gl.uniform2f(U(progs.CRT, "u_crtStaticR"), crtP.static_px[0][0], crtP.static_px[0][1]);
  gl.uniform2f(U(progs.CRT, "u_crtStaticB"), crtP.static_px[2][0], crtP.static_px[2][1]);
  gl.uniform2f(U(progs.CRT, "u_crtDynR"), crtP.dynamic_px[0][0], crtP.dynamic_px[0][1]);
  gl.uniform2f(U(progs.CRT, "u_crtDynB"), crtP.dynamic_px[2][0], crtP.dynamic_px[2][1]);
  drawQuad();

  if (wantCrtHalo) {
    const srcHalo = activeOut16 || targets.crtHaloRT;
    if (srcHalo) {
      const haloRes = runPsfMixPass(
        srcHalo.tex, canvas.width, canvas.height,
        [[1.0 - crtP.halo, 0.0], [crtP.halo, crtP.halo_sigma_px]],
        { isLinear: false, outDelinearize: true },
      );
      if (haloRes) {
        const dstFbo = activeOut16 ? activeOut16.fbo : null;
        runPass(progs.COPY, haloRes.tex, dstFbo, canvas.width, canvas.height, null, "A");
      } else if (!activeOut16) {
        runPass(progs.COPY, srcHalo.tex, null, canvas.width, canvas.height, null, "A");
      }
    } else if (!activeOut16) {
      runPass(progs.COPY, outTex, null, canvas.width, canvas.height, null, "A");
    }
  }

  const moshActive = mCur.moshAmt >= 0.003;
  if (!sw.moshRecycle) {
    if (activeOut16 && moshActive) runPass(progs.COPY, activeOut16.tex, null, canvas.width, canvas.height, null, "A");
    hooks.moshPush();
  }
  hooks.moshDraw(activeOut16);
  if (sw.moshRecycle) {
    if (activeOut16 && moshActive) runPass(progs.COPY, activeOut16.tex, null, canvas.width, canvas.height, null, "A");
    hooks.moshPush();
  }

  if (wantPersist) {
    targets.persistInitialized = false;
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.persistB.fbo);
    gl.viewport(0, 0, state.procW, state.procH);
    gl.useProgram(progs.PHOS.prog);
    gl.uniform2f(U(progs.PHOS, "u_res"), state.procW, state.procH);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inTex);
    gl.uniform1i(U(progs.PHOS, "u_cur"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, targets.persistA.tex);
    gl.uniform1i(U(progs.PHOS, "u_prev"), 1);
    setParamUniforms(progs.PHOS, "A");
    gl.uniform1f(U(progs.PHOS, "u_tubeLagModel"), 0);
    drawQuad();
    const t = targets.persistA;
    targets.persistA = targets.persistB;
    targets.persistB = t;
  }

  if (sw.rescanMode) {
    gl.useProgram(progs.CRT.prog);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, targets.persistA ? targets.persistA.tex : targets.blackTex);
    gl.uniform1i(U(progs.CRT, "u_persist"), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, osdTex);
    gl.uniform1i(U(progs.CRT, "u_osd"), 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, targets.dispTex);
    gl.uniform1i(U(progs.CRT, "u_probeT"), 3);
    gl.uniform1f(U(progs.CRT, "u_filmDone"), 0);
    gl.uniform1f(U(progs.CRT, "u_texIsLinear"), state.workingSpace === "linear16f" ? 1 : 0);
    gl.uniform1f(U(progs.CRT, "u_crtDynConv"), 0);
    gl.uniform1f(U(progs.CRT, "u_hasPersist"), 0);
    gl.uniform1f(U(progs.CRT, "u_physActive"), 0);
    for (const ch of CHANNELS) {
      if (!state.liveNow[ch] || !targets.chanRT[ch].allocated) continue;
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.chanRT[ch].crt.fbo);
      gl.viewport(0, 0, state.procW, state.procH);
      gl.uniform2f(U(progs.CRT, "u_res"), state.procW, state.procH);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, targets.chanRT[ch].out.tex);
      drawQuad();
    }
  }

  if (activeOut16) {
    const final16 = gradePass(dt, activeOut16) || activeOut16;
    targets.finalOut16 = final16;
    runPass(progs.COPY, final16.tex, null, canvas.width, canvas.height, null, "A");
  } else {
    targets.finalOut16 = null;
    gradePass(dt);
  }
  frameEnd(now, dt);
}

export function renderPostShutterFromTex(inTex, now, dt, opts = {}) {
  if (state.ctxLost) return;
  state.frameNo++;
  sizeCanvasIfNeeded();
  hooks.applyParams(dt);
  renderPostShutter(inTex, now, dt, opts);
}

export function renderFrame(now, dt) {
  if (state.ctxLost) return;
  const pre = renderPreShutter(now, dt);
  if (!pre || pre.multiViewDone) return;
  renderPostShutter(pre.outTex, now, dt, {
    preIsLinear: state.workingSpace === "linear16f",
    shutterActive: false,
  });
}

export function renderShutterFrame(tCenter, dt, opts = {}) {
  if (state.ctxLost) return;
  const timeOff = opts.shaderTimeOffset || 0;
  const n = Math.max(1, Math.trunc(opts.n || 1));
  if (state.multiView || n <= 1 || !opts.times || !opts.times.length) {
    if (typeof opts.onRestoreCenter === "function") opts.onRestoreCenter(tCenter);
    hooks.applyParams(0);
    renderFrame(tCenter + timeOff, dt);
    return;
  }

  const sw = state.switches;
  const mCur = state.mCur;
  const SRC = hooks.getSources();
  const progs = getPrograms();

  advanceFramePrologue(tCenter + timeOff, dt);

  const endVroll = {};
  const endHum = {};
  const endPatClock = {};
  for (const ch of CHANNELS) {
    endVroll[ch] = state.vrollpos[ch];
    endHum[ch] = state.humpos[ch];
    const S = SRC[ch];
    const rate = S ? S.speed * (S.tpRate === undefined ? 1 : S.tpRate) : 1;
    endPatClock[ch] = (S ? S.patClock : 0) + dt * rate;
  }

  const { live } = computeLiveChannels(sw, mCur, SRC);
  state.liveList = CHANNELS.filter((c) => live[c]).join("+");
  state.liveNow = live;
  updateSyncModel(dt, tCenter + timeOff, live);

  const accSess = beginShutterAccum(state.procW, state.procH, n, opts.weights || null);
  if (!accSess) {
    if (typeof opts.onRestoreCenter === "function") opts.onRestoreCenter(tCenter);
    hooks.applyParams(0);
    const pre = renderPreShutter(tCenter + timeOff, dt, { skipPrologue: true, syncAlreadyUpdated: true });
    renderPostShutter(pre.outTex, tCenter + timeOff, dt, { preIsLinear: state.workingSpace === "linear16f", shutterActive: false });
    return;
  }

  // Snapshot prior frame channel feedback outputs lazily before sub-frame loop so feedback never compounds N times
  const wantF16Snap = Boolean(state.floatRT && hasFloatRT());
  for (const ch of CHANNELS) {
    if (!live[ch] && !targets.chanRT[ch].allocated) continue;
    ensureChanRT(ch);
    const C = targets.chanRT[ch];
    if (C.subPrevSnap && (C.subPrevSnap.w !== state.procW || C.subPrevSnap.h !== state.procH || C.subPrevSnap.float16 !== wantF16Snap)) {
      freeRT(C.subPrevSnap);
      C.subPrevSnap = null;
    }
    if (!C.subPrevSnap) C.subPrevSnap = makeRT(state.procW, state.procH);
    if (C.subPrevSnap) {
      const prevSrc = (sw.rescanMode ? C.crt : C.out);
      if (prevSrc) runPass(progs.COPY, prevSrc.tex, C.subPrevSnap.fbo, state.procW, state.procH, null, ch);
    }
  }

  const preIsLinear = state.workingSpace === "linear16f";
  let lastAccRT = null;
  for (let k = 0; k < n; k++) {
    const tk = opts.times[k];
    const deltaT = tk - tCenter;
    if (typeof opts.onSubframe === "function") opts.onSubframe(k, tk);
    for (const ch of CHANNELS) {
      const S = SRC[ch];
      if (S) {
        const rate = S.speed * (S.tpRate === undefined ? 1 : S.tpRate);
        S.patClock = Math.max(0, endPatClock[ch] + deltaT * rate);
      }
      const vr = getCur("vRoll", ch);
      state.vrollpos[ch] = ((endVroll[ch] + Math.sign(vr) * Math.pow(Math.abs(vr), 2.2) * deltaT * 3.0) % 1 + 1) % 1;
      state.humpos[ch] = ((endHum[ch] + deltaT * (0.05 + getCur("humBar", ch) * 0.1)) % 1 + 1) % 1;
    }
    const pre = renderPreShutter(tk + timeOff, 0, {
      subMode: true,
      syncAlreadyUpdated: true,
      freezeHistory: true,
      commitHistory: k === n - 1,
      mixHistDoSwap: k === 0,
    });
    lastAccRT = pushShutterSample(accSess, pre.outTex, k, { isLinear: preIsLinear });
  }

  for (const ch of CHANNELS) {
    const S = SRC[ch];
    if (S) S.patClock = endPatClock[ch];
    state.vrollpos[ch] = endVroll[ch];
    state.humpos[ch] = endHum[ch];
  }
  if (typeof opts.onRestoreCenter === "function") opts.onRestoreCenter(tCenter);
  hooks.applyParams(0);
  if (!lastAccRT) {
    const pre = renderPreShutter(tCenter + timeOff, dt, { skipPrologue: true, syncAlreadyUpdated: true });
    renderPostShutter(pre.outTex, tCenter + timeOff, dt, { preIsLinear, shutterActive: false });
    return;
  }
  renderPostShutter(lastAccRT.tex, tCenter + timeOff, dt, { preIsLinear: true, shutterActive: true });
}

function osdCount(t) {
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = Math.floor(t) % 60;
  const p2 = (n) => (n < 10 ? "0" : "") + n;
  return p2(h) + ":" + p2(m) + ":" + p2(sec);
}

export function updateOSD(now) {
  if (!osdCtx || !osdTex) return;
  const sw = state.switches;
  const rdt = (osdPrevNow >= 0) ? Math.max(0, Math.min(1, now - osdPrevNow)) : 0;
  osdPrevNow = now;
  if (sw.osdMode === 0 || sw.osdMode === 1) state.osdCounter += rdt;
  else if (sw.osdMode === 4) state.osdCounter += rdt * 7;
  else if (sw.osdMode === 5) state.osdCounter = Math.max(0, state.osdCounter - rdt * 7);
  osdBlink = Math.floor(now * 1.4) % 2;
  const mode = OSD_MODES[sw.osdMode] || "PLAY";
  const det = state.offline || getSyncSeed() !== null;
  const d = det ? new Date(Date.UTC(2026, 0, 1) + Math.max(0, Number(now) || 0) * 1000) : new Date();
  const p2 = (n) => (n < 10 ? "0" : "") + n;
  const dd = det ? d.getUTCDate() : d.getDate();
  const mm = (det ? d.getUTCMonth() : d.getMonth()) + 1;
  const yy = det ? d.getUTCFullYear() : d.getFullYear();
  const hh = det ? d.getUTCHours() : d.getHours();
  const mi = det ? d.getUTCMinutes() : d.getMinutes();
  const datestr = sw.osdDate === 0 ? ""
    : sw.osdDate === 1 ? (p2(dd) + "." + p2(mm) + "." + yy)
    : (p2(dd) + "." + p2(mm) + "." + yy + "  " + p2(hh) + ":" + p2(mi));
  const key = mode + "|" + osdCount(state.osdCounter) + "|" + datestr + "|" + state.mCur.osdSize.toFixed(2) + "|" + osdBlink;
  if (key === state.osdLast) return;
  state.osdLast = key;
  const g = osdCtx;
  g.clearRect(0, 0, OSD_W, OSD_H);
  const sc = state.mCur.osdSize;
  const fs = Math.round(30 * sc);
  g.font = "700 " + fs + "px ui-monospace, 'SF Mono', Menlo, Consolas, monospace";
  g.textBaseline = "top";
  const ink = "#f3e14a";
  const pad = Math.round(34 * sc);
  g.shadowColor = "rgba(0,0,0,0.85)";
  g.shadowBlur = 0;
  g.shadowOffsetX = Math.round(2 * sc);
  g.shadowOffsetY = Math.round(2 * sc);
  g.fillStyle = ink;
  let x = pad;
  const y = pad, sz = fs * 0.72;
  const tri = (ox, flip) => {
    g.beginPath();
    if (flip) { g.moveTo(ox + sz, y + fs * 0.16); g.lineTo(ox + sz, y + fs * 0.16 + sz); g.lineTo(ox, y + fs * 0.16 + sz * 0.5); }
    else { g.moveTo(ox, y + fs * 0.16); g.lineTo(ox, y + fs * 0.16 + sz); g.lineTo(ox + sz, y + fs * 0.16 + sz * 0.5); }
    g.closePath();
    g.fill();
  };
  if (sw.osdMode === 0) {
    if (osdBlink) { g.beginPath(); g.arc(x + sz * 0.5, y + fs * 0.16 + sz * 0.5, sz * 0.5, 0, 6.2832); g.fill(); }
    x += sz * 1.5;
  } else if (sw.osdMode === 1) { tri(x, false); x += sz * 1.5; }
  else if (sw.osdMode === 2) {
    g.fillRect(x, y + fs * 0.16, sz * 0.3, sz);
    g.fillRect(x + sz * 0.55, y + fs * 0.16, sz * 0.3, sz);
    x += sz * 1.5;
  } else if (sw.osdMode === 3) { g.fillRect(x, y + fs * 0.16, sz, sz); x += sz * 1.5; }
  else if (sw.osdMode === 4) { tri(x, false); tri(x + sz * 0.75, false); x += sz * 2.2; }
  else { tri(x, true); tri(x + sz * 0.75, true); x += sz * 2.2; }
  const label = (sw.osdMode === 0 && !osdBlink) ? "" : mode;
  g.fillText(label, x, y);
  g.fillText(osdCount(state.osdCounter), OSD_W - pad - g.measureText("00:00:00").width, y);
  if (datestr) g.fillText(datestr, OSD_W - pad - g.measureText(datestr).width, OSD_H - pad - fs);
  g.shadowOffsetX = 0;
  g.shadowOffsetY = 0;
  const gl = getGL();
  gl.bindTexture(gl.TEXTURE_2D, osdTex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, osdCanvas);
}

function updateScopes(now) {
  if (state.dockTab !== "scope") return;
  if (now - scopeAt < 0.1) return;
  scopeAt = now;
  const wc = document.getElementById("scopeWave"), vc = document.getElementById("scopeVec");
  if (!wc || !vc) return;
  if (!scopeRT) scopeRT = makeRT(SCOPE_W, SCOPE_H, false);
  if (!scopeRT) return;
  const gl = getGL();
  runPass(getPrograms().COPY, targets.mixOut.tex, scopeRT.fbo, SCOPE_W, SCOPE_H, null, "A");
  gl.bindFramebuffer(gl.FRAMEBUFFER, scopeRT.fbo);
  gl.readPixels(0, 0, SCOPE_W, SCOPE_H, gl.RGBA, gl.UNSIGNED_BYTE, scopePix);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const g = wc.getContext("2d");
  g.fillStyle = "#07070a"; g.fillRect(0, 0, wc.width, wc.height);
  g.strokeStyle = "#1c1c24"; g.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = Math.round(wc.height - i / 4 * wc.height) + 0.5;
    g.beginPath(); g.moveTo(0, y); g.lineTo(wc.width, y); g.stroke();
  }
  const img = g.getImageData(0, 0, wc.width, wc.height);
  const d = img.data;
  for (let y = 0; y < SCOPE_H; y++) {
    for (let x = 0; x < SCOPE_W; x++) {
      const o = (y * SCOPE_W + x) * 4;
      const lum = (scopePix[o] * 0.299 + scopePix[o + 1] * 0.587 + scopePix[o + 2] * 0.114) / 255;
      const px = Math.floor(x / SCOPE_W * wc.width);
      const py = Math.floor((1 - lum) * (wc.height - 1));
      const q = (py * wc.width + px) * 4;
      d[q] = Math.min(255, d[q] + 40);
      d[q + 1] = Math.min(255, d[q + 1] + 90);
      d[q + 2] = Math.min(255, d[q + 2] + 80);
      d[q + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const v = vc.getContext("2d");
  v.fillStyle = "#07070a"; v.fillRect(0, 0, vc.width, vc.height);
  const cx = vc.width / 2, cy = vc.height / 2, R = Math.min(cx, cy) - 4;
  v.strokeStyle = "#1c1c24";
  for (const r of [0.33, 0.66, 1]) { v.beginPath(); v.arc(cx, cy, R * r, 0, 6.2832); v.stroke(); }
  v.beginPath(); v.moveTo(cx - R, cy); v.lineTo(cx + R, cy); v.moveTo(cx, cy - R); v.lineTo(cx, cy + R); v.stroke();
  v.strokeStyle = "#3a3a48"; v.fillStyle = "#6b6b7a";
  v.font = "8px monospace"; v.textAlign = "center";
  for (const t of SCOPE_TARGETS) {
    const px = cx + t.u * R * 1.4, py = cy - t.v * R * 1.4;
    v.strokeRect(px - 3.5, py - 3.5, 7, 7);
    v.fillText(t.n, px, py - 6);
  }
  const vi = v.getImageData(0, 0, vc.width, vc.height), vd = vi.data;
  for (let i = 0; i < SCOPE_W * SCOPE_H; i++) {
    const o = i * 4;
    const r = scopePix[o] / 255, gg = scopePix[o + 1] / 255, b = scopePix[o + 2] / 255;
    const y = 0.299 * r + 0.587 * gg + 0.114 * b;
    const u = (b - y) * 0.565, w2 = (r - y) * 0.713;
    const px = Math.round(cx + u * R * 1.4), py = Math.round(cy - w2 * R * 1.4);
    if (px < 0 || py < 0 || px >= vc.width || py >= vc.height) continue;
    const q = (py * vc.width + px) * 4;
    vd[q] = Math.min(255, vd[q] + Math.round(r * 90));
    vd[q + 1] = Math.min(255, vd[q + 1] + Math.round(gg * 90));
    vd[q + 2] = Math.min(255, vd[q + 2] + Math.round(b * 90));
    vd[q + 3] = 255;
  }
  v.putImageData(vi, 0, 0);
}

function thumbDrop() {
  const gl = getGL();
  if (thumbPend && gl) { try { gl.deleteSync(thumbPend.sync); } catch (_) {} thumbPend = null; }
  if (thumbPBO && gl) { try { gl.deleteBuffer(thumbPBO); } catch (_) {} thumbPBO = null; }
}

export function setThumbSize() {
  const ar = (typeof state.procAR === "number" && state.procAR > 0) ? state.procAR : 16 / 9;
  const long = 48;
  const w = ar >= 1 ? long : Math.max(12, Math.round(long * ar));
  const h = ar >= 1 ? Math.max(12, Math.round(long / ar)) : long;
  if (w === THUMB_W && h === THUMB_H) return;
  THUMB_W = w; THUMB_H = h;
  ATLAS_W = THUMB_W * 2; ATLAS_H = THUMB_H * 2;
  thumbPix = new Uint8Array(ATLAS_W * ATLAS_H * 4);
  thumbImg = null;
  thumbDrop();
  if (thumbRT) { freeRT(thumbRT); thumbRT = null; }
  const chanThumbs = hooks.getChanThumbs();
  if (chanThumbs) {
    for (const ch of CHANNELS) {
      const g = chanThumbs[ch];
      if (g && g.canvas) { g.canvas.width = THUMB_W; g.canvas.height = THUMB_H; }
    }
  }
}

function thumbPaint(drawn) {
  const chanThumbs = hooks.getChanThumbs();
  if (!chanThumbs) return;
  for (const ch of CHANNELS) {
    if (!drawn[ch]) continue;
    const g = chanThumbs[ch];
    if (!g) continue;
    if (!thumbImg) thumbImg = g.createImageData(THUMB_W, THUMB_H);
    const d = thumbImg.data;
    const sl = THUMB_SLOT[ch], ox = sl[0] * THUMB_W, oy = sl[1] * THUMB_H;
    for (let y = 0; y < THUMB_H; y++) {
      const s = ((oy + THUMB_H - 1 - y) * ATLAS_W + ox) * 4, dst = y * THUMB_W * 4;
      for (let i = 0; i < THUMB_W * 4; i++) d[dst + i] = thumbPix[s + i];
    }
    g.putImageData(thumbImg, 0, 0);
  }
}

function thumbPoll(now) {
  if (!thumbPend) return;
  const gl = getGL();
  let st;
  try { st = gl.clientWaitSync(thumbPend.sync, gl.SYNC_FLUSH_COMMANDS_BIT, 0); }
  catch (_) { thumbDrop(); thumbNoFence = true; return; }
  if (st === gl.TIMEOUT_EXPIRED) {
    if (now - thumbPend.at > 5) {
      thumbDrop();
      if (++thumbFenceFails >= 5) thumbNoFence = true;
    }
    return;
  }
  thumbFenceFails = 0;
  const pend = thumbPend;
  thumbPend = null;
  try { gl.deleteSync(pend.sync); } catch (_) {}
  if (st === gl.WAIT_FAILED || !thumbPBO) return;
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, thumbPBO);
  gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, thumbPix);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  thumbPaint(pend.drawn);
}

function thumbStart(drawn, now) {
  const gl = getGL();
  const blocking = () => {
    gl.readPixels(0, 0, ATLAS_W, ATLAS_H, gl.RGBA, gl.UNSIGNED_BYTE, thumbPix);
    thumbPaint(drawn);
  };
  if (thumbNoFence || !gl.fenceSync || !gl.getBufferSubData) return blocking();
  if (!thumbPBO) {
    thumbPBO = gl.createBuffer();
    if (!thumbPBO) return blocking();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, thumbPBO);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, thumbPix.byteLength, gl.STREAM_READ);
  } else {
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, thumbPBO);
  }
  gl.readPixels(0, 0, ATLAS_W, ATLAS_H, gl.RGBA, gl.UNSIGNED_BYTE, 0);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!sync) {
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, thumbPBO);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, thumbPix);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    thumbPaint(drawn);
    return;
  }
  gl.flush();
  thumbPend = { sync, drawn, at: now };
}

function updateThumbs(now) {
  thumbPoll(now);
  if (document.body.classList.contains("hide-panel")) return;
  if (now - thumbAt < 0.5) return;
  if (thumbPend) return;
  thumbAt = now;
  const chanThumbs = hooks.getChanThumbs();
  if (!chanThumbs) return;
  if (!thumbRT) thumbRT = makeRT(ATLAS_W, ATLAS_H, false);
  if (!thumbRT) return;
  const SRC = hooks.getSources();
  const idleTex = {};
  for (const ch of CHANNELS) {
    if (state.liveNow[ch] || !srcReady(ch)) continue;
    uploadSource(ch, 0);
    const S = SRC[ch];
    if (S.mode === "synth" || S.mode === "glsl") {
      ensureChanRT(ch);
      idleTex[ch] = (S.mode === "synth") ? renderGen(ch, now) : renderGlsl(ch, now, 1 / 60);
    } else if (S.mode === "feed") {
      idleTex[ch] = feedTex(S.feed || "PGM");
    } else if (S.mode === "raw") {
      idleTex[ch] = getRawTex(ch);
    } else {
      idleTex[ch] = targets.srcTex[ch];
    }
  }
  const gl = getGL();
  const progs = getPrograms();
  const drawn = {};
  gl.bindFramebuffer(gl.FRAMEBUFFER, thumbRT.fbo);
  gl.useProgram(progs.TILE.prog);
  gl.uniform2f(U(progs.TILE, "u_res"), THUMB_W, THUMB_H);
  gl.uniform1i(U(progs.TILE, "u_tex"), 0);
  gl.activeTexture(gl.TEXTURE0);
  let any = false;
  for (const ch of CHANNELS) {
    const g = chanThumbs[ch];
    if (!g) continue;
    const c = targets.chanRT[ch];
    const tex = idleTex[ch] || ((c.allocated && c.out) ? c.out.tex : null);
    if (!tex) { g.clearRect(0, 0, THUMB_W, THUMB_H); continue; }
    const sl = THUMB_SLOT[ch], ox = sl[0] * THUMB_W, oy = sl[1] * THUMB_H;
    gl.viewport(ox, oy, THUMB_W, THUMB_H);
    gl.uniform2f(U(progs.TILE, "u_ofs"), ox, oy);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    drawQuad();
    drawn[ch] = true;
    any = true;
  }
  if (any) thumbStart(drawn, now);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

function frameEnd(now, dt) {
  hooks.serviceGrabs();
  if (state.offline) return;
  updateThumbs(now);
  updateScopes(now);
  const S = hooks.getCurSource();
  const { seek, tcode, seeking, fmtT } = hooks.getSeekUi();
  if (S && seek && tcode) {
    if (S.mode === "file" && S.video.duration && !seeking) {
      seek.value = S.video.currentTime / S.video.duration;
      tcode.textContent = fmtT(S.video.currentTime) + " / " + fmtT(S.video.duration);
    } else if (S.mode !== "file") {
      tcode.textContent = "--:-- / --:--";
    }
  }
  fpsAcc += 1 / Math.max(dt, 1e-4);
  fpsN++;
  if (fpsN >= 30) {
    fpsShow = Math.round(fpsAcc / fpsN);
    fpsAcc = 0;
    fpsN = 0;
    const perf = hooks.getPerf();
    if (osdEl) {
      osdEl.textContent = state.procH + "p \u00b7 " + fpsShow + " fps" + (" \u00b7 " + state.liveList) +
        (state.multiView ? " \u00b7 MULTI" : "") + (state.recorder ? " \u00b7 REC" : "") +
        (perf.mode !== "off" ? " \u00b7 " + perf.mode.toUpperCase() : "") +
        (state.audioMode !== "off" ? " \u00b7 AUD" : "") +
        (state.switches.rescanMode ? " \u00b7 RESCAN" : "");
    }
    hooks.updateTempoUI();
    if (state.perfModeOn && !perfFloorHit) {
      const target = state.engineRate > 0 ? state.engineRate : 30;
      const threshold = Math.max(15, target * 0.75);
      if (fpsShow < threshold) perfStruggleWindows++;
      else perfStruggleWindows = 0;
      if (perfStruggleWindows >= 3 && now - perfLastActionT > 4) {
        perfStruggleWindows = 0;
        perfLastActionT = now;
        if (state.engineRate === 0) {
          state.engineRate = 30;
          state.rateAcc = 0;
          const rt = document.getElementById("selRate");
          if (rt) rt.value = "30";
          hooks.toast("Performance mode \u2014 frame rate capped at 30 fps to keep up");
        } else {
          const ladder = [360, 540, 720, 1080, 1440, 2160];
          const idx = ladder.indexOf(state.procRes);
          if (idx > 0) {
            setProcRes(ladder[idx - 1]);
            sizeCanvas();
            const rs = document.getElementById("selRes");
            if (rs) rs.value = String(state.procRes);
            hooks.toast("Performance mode \u2014 processing resolution dropped to " + state.procW + "\u00d7" + state.procH + " to keep up");
          } else {
            perfFloorHit = true;
            hooks.toast("Performance mode \u2014 already at the lowest resolution and frame rate this patch supports");
          }
        }
      }
    }
  }
}

export function doTick() {
  if (state.offline || headlessPaused) return;
  const nowMs = performance.now();
  if (nowMs - lastTickMs < 6) return;
  lastTickMs = nowMs;
  const now = nowMs / 1000;
  let dt = now - lastT;
  lastT = now;
  dt = Math.min(dt, 0.1);
  if (state.engineRate > 0) {
    const step = 1 / state.engineRate;
    state.rateAcc += dt;
    if (state.rateAcc < step) return;
    if (state.rateAcc > step * 3) state.rateAcc = step;
    dt = step;
    state.rateAcc -= step;
  }
  renderFrame(now, dt);
  if (state.outTrack && state.outTrack.requestFrame) {
    try { state.outTrack.requestFrame(); } catch (_) {}
  }
}

export function resetAnalysisState() {
  anaPrev.fill(0);
  anaWasOn = false;
  mdAvg = 0.02;
  motionPeak = 0.05;
  cutV = 0;
}

export function resetFrameClock() {
  lastT = performance.now() / 1000;
}

export function startRenderLoop() {
  lastT = performance.now() / 1000;
  function frame() {
    requestAnimationFrame(frame);
    doTick();
  }
  requestAnimationFrame(frame);
}

export function initRenderer() {
  const gl = getGL();
  osdEl = document.getElementById("osd");
  lastT = performance.now() / 1000;

  anaC = document.createElement("canvas");
  anaC.width = 32;
  anaC.height = 18;
  anaCtx = anaC.getContext("2d", { willReadFrequently: true });

  osdCanvas = document.createElement("canvas");
  osdCanvas.width = OSD_W;
  osdCanvas.height = OSD_H;
  osdCtx = osdCanvas.getContext("2d");
  osdTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, osdTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  hooks.setThumbSize = setThumbSize;
  hooks.markSizeDirty = markSizeDirty;
  hooks.sizeCanvas = sizeCanvas;
  window.addEventListener("resize", sizeCanvas);
}
