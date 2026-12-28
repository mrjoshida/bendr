/* Headless automation bridge (window.__bendr) and structured test inspection surface (_test). */
import BI from "../interchange/index.js";
import { CHANNELS, P, CLIST, MLIST } from "../core/params.js";
import { createPrng, setRuntimeSeed, resetRuntimeRng } from "../core/prng.js";
import { CHAIN_STAGES, DISCRETE_SWITCHES, CLI_DISCRETE_SPECS, parseDiscreteValue } from "../core/discrete.js";
import { state, bumpParams, setDiscreteSwitch, getCur } from "../core/state.js";
import { hooks, NOOP } from "../core/hooks.js";
import { getCanvas, getGL, getPrograms, hasFloatRT, getMaxTex } from "../gl/context.js";
import { targets, allocRTs, ensureChanRT, clearRT, flushBuffers, setProcRes, makeSrcTex } from "../gl/targets.js";
import { setSyncSeed, getSyncSeed, resetSyncState, setSyncModelOverrides } from "../gl/sync_model.js";
import { guardEdgeFor, setGradePalette, setFrameGuard } from "../gl/grade_pass.js";
import { renderFrame, renderShutterFrame, renderPostShutterFromTex, runPass, setHeadlessPaused, resetOsdState, setCrtOverrides, resetTubeLagState } from "../gl/renderer.js";
import { freeShutterTargets, accumulateRawFramesGpu, readShutterRTF32 } from "../gl/shutter_pass.js";
import {
  DEFAULT_PX_PER_SAMPLE, DEFAULT_SHUTTER_N_MIN, DEFAULT_SHUTTER_N_MAX, DEFAULT_SHUTTER_MAX_DEG,
  sampleTimes, adaptiveN, evaluateMotionGuard, rowWeights, smoothstep01, computePanShutterAngle,
  accumulateCpu, measureMultiLayerMotionPx,
} from "../gl/shutter_model.js";
import { uploadRawFrame, uploadRawToRT, clearRawInput, clearAllRawInputs } from "../gl/raw_input.js";
import { setTapeOverrides, resolveEffectiveTapeParams } from "../gl/tape_pass.js";
import { tapeParamsFromWear, buildTapeKernels, rippleEnvelope, timeBaseErrorUs } from "../gl/tape_model.js";
import { setFilmOverrides, setFilmFrameIndex, resolveActiveFilmParams } from "../gl/film_pass.js";
import { FILM_STOCK_NAMES, FILM_PRESETS, resolveFilmPreset } from "../gl/film_presets.js";
import { setGlareComponents } from "../gl/lens_pass.js";
import { cocDiameterPx, buildDiscPsf, validatePsfMix, crtParamsFromStrength, prerollFrames } from "../gl/lens_model.js";
import { setLeakOverrides } from "../gl/exposure_pass.js";
import { backsideFogRgb, frontsideFogRgb, edgeLeakField, perforationLeakField, transportStreak, rolloutSchedule } from "../gl/exposure_model.js";
import { audioCfg, audioState } from "../audio/engine.js";
import { stemsState } from "../audio/stems.js";
import { modState, defaultMods, mkLfo, mkMacro, modById, rebuildMODSRC } from "../audio/mod_engine.js";
import { mediaBin, mediaSettle } from "../sources/media_bin.js";
import { applyTextObject } from "../sources/text.js";
import { SRC, handleFile, applySourceSpec, syncChanInputUI, stopCam, sizePatCanvases } from "../sources/manager.js";
import { PRESETS } from "../presets/builtins.js";
import { captureState, serializePatch, restoreState, loadPatch as loadPatchState, applyExtras, loadPreset, resetGlobals } from "../presets/serializer.js";
import { undo } from "../presets/undo.js";
import { randomizeAll, randomizeSection } from "../presets/randomize.js";
import { snapCapture } from "../capture/snapshots.js";
import { moshStop } from "../capture/codec_mosh.js";
import {
  perfRec, perfStart, perfStop, perfPlay, perfSeek, perfClear, perfRelease, perfRestoreKey, perfClearKey, updatePerf,
} from "../capture/perf_take.js";
import {
  validateAutomateMap, offlineRender, getLastOfflineStats,
  beginRawSession, stepRawSession, endRawSession,
} from "../capture/offline_render.js";
import { link, refreshLinkUI } from "./api.js";
import { toggleAutoMap, setAutoMapModeForTest, onMidi } from "./midi.js";

function bytesToBase64(u8) {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < u8.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + CHUNK, u8.length)));
  }
  return btoa(bin);
}

let _readF32 = null;
let _readF32Flip = null;
let _readU16 = null;
let _readU8 = null;
let _readU8Flip = null;
let _seededRng = null;

function readFrameF32Bytes(flipY = false) {
  const gl = getGL();
  const canvas = getCanvas();
  if (!gl || !canvas) throw new Error("WebGL2 context not initialized");
  const rt = (state.floatRT && targets.finalOut16) ? targets.finalOut16 : null;
  if (!rt) throw new Error("readFrameF32 requires float16 RGBA16F render targets");
  const w = rt.w;
  const h = rt.h;
  const n = w * h * 4;
  if (!_readF32 || _readF32.length !== n) _readF32 = new Float32Array(n);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, _readF32);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (!flipY) {
    return { width: w, height: h, float32: true, bytes: new Uint8Array(_readF32.buffer, 0, n * 4) };
  }
  if (!_readF32Flip || _readF32Flip.length !== n) _readF32Flip = new Float32Array(n);
  const rowLen = w * 4;
  for (let y = 0; y < h; y++) {
    const srcOff = (h - 1 - y) * rowLen;
    _readF32Flip.set(_readF32.subarray(srcOff, srcOff + rowLen), y * rowLen);
  }
  return { width: w, height: h, float32: true, bytes: new Uint8Array(_readF32Flip.buffer, 0, n * 4) };
}

function readFrameBytes(want16, flipY = true) {
  const gl = getGL();
  const canvas = getCanvas();
  if (!gl || !canvas) throw new Error("WebGL2 context not initialized");
  const rt = (want16 && state.floatRT && targets.finalOut16) ? targets.finalOut16 : null;
  const w = rt ? rt.w : canvas.width;
  const h = rt ? rt.h : canvas.height;
  const n = w * h * 4;
  if (want16) {
    if (!_readU16 || _readU16.length !== n) _readU16 = new Uint16Array(n);
    const rowLen = w * 4;
    if (rt) {
      if (!_readF32 || _readF32.length !== n) _readF32 = new Float32Array(n);
      gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, _readF32);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (flipY) {
        for (let y = 0; y < h; y++) {
          const srcOff = (h - 1 - y) * rowLen;
          const dstOff = y * rowLen;
          for (let i = 0; i < rowLen; i++) {
            const v = _readF32[srcOff + i];
            _readU16[dstOff + i] = v <= 0 ? 0 : (v >= 1 ? 65535 : ((v * 65535 + 0.5) | 0));
          }
        }
      } else {
        for (let i = 0; i < n; i++) {
          const v = _readF32[i];
          _readU16[i] = v <= 0 ? 0 : (v >= 1 ? 65535 : ((v * 65535 + 0.5) | 0));
        }
      }
      return { width: w, height: h, float16: true, bytes: new Uint8Array(_readU16.buffer, 0, n * 2) };
    }
    if (!_readU8 || _readU8.length !== n) _readU8 = new Uint8Array(n);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, _readU8);
    if (flipY) {
      for (let y = 0; y < h; y++) {
        const srcOff = (h - 1 - y) * rowLen;
        const dstOff = y * rowLen;
        for (let i = 0; i < rowLen; i++) _readU16[dstOff + i] = _readU8[srcOff + i] * 257;
      }
    } else {
      for (let i = 0; i < n; i++) _readU16[i] = _readU8[i] * 257;
    }
    return { width: w, height: h, float16: false, bytes: new Uint8Array(_readU16.buffer, 0, n * 2) };
  }
  if (!_readU8 || _readU8.length !== n) _readU8 = new Uint8Array(n);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, _readU8);
  if (!flipY) {
    return { width: w, height: h, float16: false, bytes: _readU8 };
  }
  if (!_readU8Flip || _readU8Flip.length !== n) _readU8Flip = new Uint8Array(n);
  const rowLen = w * 4;
  for (let y = 0; y < h; y++) {
    const srcOff = (h - 1 - y) * rowLen;
    _readU8Flip.set(_readU8.subarray(srcOff, srcOff + rowLen), y * rowLen);
  }
  return { width: w, height: h, float16: false, bytes: _readU8Flip };
}

function readFramePixels(want16) {
  const r = readFrameBytes(want16, true);
  return { width: r.width, height: r.height, float16: r.float16, b64: bytesToBase64(r.bytes) };
}

function resetFullState() {
  clearAllRawInputs();
  moshStop();
  setSyncSeed(null);
  setRuntimeSeed(null);
  setSyncModelOverrides(null);
  setTapeOverrides(null);
  setFilmOverrides(null);
  setFilmFrameIndex(null);
  setGlareComponents(null);
  setLeakOverrides(null);
  setCrtOverrides(null);
  resetTubeLagState();
  freeShutterTargets();
  _seededRng = null;
  _readF32 = null;
  _readF32Flip = null;
  _readU16 = null;
  _readU8 = null;
  _readU8Flip = null;
  hooks.cancelGlide();
  state.workingSpace = "srgb8";
  state.hdrBoost = 0;
  state.linearOdt = true;
  state.activeChan = "A";
  state.bypass = 0;
  state.multiView = false;
  state.procAR = 16 / 9;
  state.procRes = 1080;
  targets.RING_N = 30;
  state.snapSlots.fill(null);
  state.snapGlide = 0;
  state.patchExt = null;
  for (const k in state.midiMap) delete state.midiMap[k];
  resetOsdState();
  resetGlobals();
  for (const ch of CHANNELS) {
    for (const p of CLIST) state.chanBase[ch][p.id] = p.def;
  }
  for (const p of MLIST) state.mBase[p.id] = p.def;
  modState.routes = [];
  modState.mods = defaultMods();
  modState.morphOverride.clear();
  modState.morphA = null;
  modState.morphB = null;
  for (const k in modState.bendHeld) {
    modState.bendHeld[k] = false;
    modState.bendMix[k] = 0;
  }
  audioCfg.bass = { lo: 30, hi: 150, gain: 1 };
  audioCfg.mid = { lo: 300, hi: 2200, gain: 1 };
  audioCfg.high = { lo: 4000, hi: 11000, gain: 1 };
  audioCfg.response = 0.5;
  audioState.audioTaps.length = 0;
  audioState.audTapSeq = 0;
  hooks.stemsClear();
  rebuildMODSRC();
  state.audioMode = "off";
  if (audioState.audioFileEl) {
    try { audioState.audioFileEl.pause(); } catch (_) {}
    audioState.audioFileEl.removeAttribute("src");
  }
  for (const ch of CHANNELS) {
    stopCam(ch);
    const S = SRC[ch];
    if (!S) continue;
    try { if (S.video) { S.video.pause(); S.video.srcObject = null; S.video.removeAttribute("src"); S.video.loop = true; } } catch (_) {}
    S.mode = "pattern";
    S.pattern = "bars";
    S.name = "";
    S.still = false;
    S.stillAnim = false;
    S.stillDirty = false;
    S.mediaId = "";
    S.objUrl = "";
    S.speed = 1;
    S.tpRate = 1;
    S.patClock = 0;
    S.has = 0;
    S.aspect = 16 / 9;
    S.feed = "PGM";
    S.glsl = "";
    S.glslF0 = "none";
    S.glslF2 = "none";
    S.glslProg = null;
    S.glslErr = "";
    S.glslFrame = 0;
    S.text = { body: "BENDR", font: "mono", ink: "#ffffff", bg: "#000000", shape: "none", shpFill: "#ff2fa0" };
    hooks.setTransport("play", ch);
  }
  sizePatCanvases();
  perfClear();
  if (state.floatRT) {
    state.floatRT = false;
    allocRTs();
  }
  bumpParams();
  hooks.engineReset();
  hooks.refreshUI();
  hooks.refreshToggles();
  hooks.refreshBusUI();
  hooks.refreshLayerUI();
  hooks.renderRoutes();
  hooks.refreshLfoUI();
  syncChanInputUI();
}

const BYPASS_SECS = new Set([
  "mixer", "mixer2", "mixerM", "layers", "frame", "time", "feedback",
  "keyer", "field", "codec", "crt", "overlay", "grade", "guard",
]);

function uploadToTex(tex, source, opts) {
  const gl = getGL();
  const flip = !(opts && opts.flipY === false);
  const finishBuf = (buf, w, h) => {
    const u8 = (buf instanceof Uint8Array) ? buf : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
    try {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, u8);
    } finally {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    }
    return { w, h, buf: u8, el: null };
  };
  const finishEl = (el) => {
    const w = el.naturalWidth || el.videoWidth || el.width || state.procW;
    const h = el.naturalHeight || el.videoHeight || el.height || state.procH;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
    try {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el);
    } finally {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    }
    return { w, h, buf: null, el };
  };
  if (typeof source === "string") {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = source;
    return img.decode().then(() => finishEl(img));
  }
  if (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement && !source.complete) {
    return source.decode().then(() => finishEl(source));
  }
  if (typeof ImageData !== "undefined" && source instanceof ImageData) {
    return finishBuf(source.data, source.width, source.height);
  }
  if (source && (source instanceof Uint8Array || source instanceof Uint8ClampedArray
      || (source.data && (source.data instanceof Uint8Array || source.data instanceof Uint8ClampedArray)))) {
    const raw = source.data || source;
    const w = source.width || (opts && opts.width) || state.procW;
    const h = source.height || (opts && opts.height) || state.procH;
    return finishBuf(raw, w, h);
  }
  return finishEl(source);
}

function setGlobalOne(k, v) {
  const sw = state.switches;
  if (k === "mixTopo") {
    sw.mixTopo = v ? 1 : 0;
    hooks.refreshLayerUI();
    return true;
  }
  if (Object.prototype.hasOwnProperty.call(DISCRETE_SWITCHES, k)) {
    const spec = DISCRETE_SWITCHES[k];
    if (spec.kind === "bool") {
      sw[k] = Boolean(v);
    } else {
      const nv = Number(v) || 0;
      sw[k] = nv;
    }
    return true;
  }
  if (k === "activeChan") {
    if (CHANNELS.includes(v)) hooks.setActiveChan(v);
    return true;
  }
  if (k === "linkChans") { state.linkChans = Boolean(v); return true; }
  if (k === "busSrc") {
    if (v && Array.isArray(v.b1)) sw.busSrc.b1 = v.b1.slice();
    if (v && Array.isArray(v.b2)) sw.busSrc.b2 = v.b2.slice();
    hooks.refreshBusUI();
    return true;
  }
  if (k === "laySrc") { if (Array.isArray(v)) sw.laySrc = v.slice(); hooks.refreshLayerUI(); return true; }
  if (k === "layBlend") { if (Array.isArray(v)) sw.layBlend = v.slice(); hooks.refreshLayerUI(); return true; }
  if (k === "layKeyMode") { if (Array.isArray(v)) sw.layKeyMode = v.slice(); hooks.refreshLayerUI(); return true; }
  if (k === "routes") {
    if (Array.isArray(v)) { modState.routes = v.map((r) => ({ ch: "A", ...r })); hooks.renderRoutes(); }
    return true;
  }
  if (k === "chainOrder") { if (Array.isArray(v)) { state.chainOrder = v.slice(); hooks.renderChain(); } return true; }
  if (k === "stageEnabled") {
    if (v && typeof v === "object") { Object.assign(state.stageEnabled, v); hooks.renderChain(); }
    return true;
  }
  if (k === "secBypass") {
    if (v && typeof v === "object") {
      for (const bk in state.secBypass) delete state.secBypass[bk];
      Object.assign(state.secBypass, v);
      state.secBypassOn = Object.keys(state.secBypass).some((bk) => state.secBypass[bk]);
      hooks.refreshBypassBtns();
    }
    return true;
  }
  if (k === "mixKeySrc" || k === "mixKeySrc2" || k === "mixKeySrcM") {
    state.mBase[k] = Number(v) || 0;
    return true;
  }
  if (k in state.mBase) { state.mBase[k] = v; return true; }
  return false;
}

export function createHeadlessBridge() {
  return {
    presets: () => PRESETS.map((p, i) => ({ i, name: p[0] })),
    loadPreset: (q) => {
      const i = typeof q === "number"
        ? q
        : PRESETS.findIndex((p) => p[0].toLowerCase().includes(String(q).toLowerCase()));
      if (i >= 0) { loadPreset(i); bumpParams(); }
      return i >= 0 ? PRESETS[i][0] : null;
    },
    setParam: (k, v, ch, strictPrefix) => {
      if (Object.prototype.hasOwnProperty.call(CLI_DISCRETE_SPECS, k)) {
        if (strictPrefix) {
          throw new Error('Discrete mixer key "' + k + '" is global and cannot take channel prefix "' + ch + ':"');
        }
        const nv = parseDiscreteValue(k, v, false);
        setDiscreteSwitch(k, nv, false);
        hooks.refreshToggles();
        hooks.refreshBusUI();
        hooks.refreshLayerUI();
        return true;
      }
      if (k === "frameGuard") {
        if (strictPrefix) {
          throw new Error('frameGuard is global and cannot take channel prefix "' + ch + ':"');
        }
        const modes = ["free", "protected", "strict"];
        const mode = typeof v === "string"
          ? v.trim().toLowerCase()
          : (Number.isInteger(Number(v)) && modes[Number(v)] ? modes[Number(v)] : null);
        if (!mode || !modes.includes(mode)) throw new Error('Invalid frameGuard mode: ' + v);
        setFrameGuard({ ...state.frameGuard, mode });
        return true;
      }
      if (Object.prototype.hasOwnProperty.call(DISCRETE_SWITCHES, k)) {
        if (strictPrefix) {
          throw new Error('Discrete switch "' + k + '" is global and cannot take channel prefix "' + ch + ':"');
        }
        const spec = DISCRETE_SWITCHES[k];
        if (spec.kind === "bool") {
          const s = typeof v === "string" ? v.trim().toLowerCase() : null;
          const bv = s !== null ? (s === "true" || s === "on" || s === "1") : (v === true || Number(v) >= 0.5);
          state.switches[k] = bv;
        } else {
          const nv = Number(v);
          if (!Number.isInteger(nv) || (spec.min !== undefined && nv < spec.min) || (spec.max !== undefined && nv > spec.max)) {
            throw new Error('Invalid value for discrete switch "' + k + '": ' + v);
          }
          state.switches[k] = nv;
        }
        bumpParams();
        hooks.refreshToggles();
        return true;
      }
      const c = ch || state.activeChan;
      if (k in state.mBase) {
        if (strictPrefix) {
          throw new Error('Master parameter "' + k + '" is global and cannot take channel prefix "' + ch + ':"');
        }
        state.mBase[k] = v;
        bumpParams();
        hooks.refreshUI();
        return true;
      }
      if (state.chanBase[c] && k in state.chanBase[c]) {
        state.chanBase[c][k] = v;
        bumpParams();
        hooks.refreshUI();
        return true;
      }
      return false;
    },
    setParams: (obj, ch) => {
      if (!obj || typeof obj !== "object") return false;
      const c = ch || state.activeChan;
      let ok = true;
      for (const k in obj) {
        if (k in state.mBase) state.mBase[k] = obj[k];
        else if (state.chanBase[c] && k in state.chanBase[c]) state.chanBase[c][k] = obj[k];
        else ok = false;
      }
      bumpParams();
      hooks.refreshUI();
      return ok;
    },
    setGlobal: (k, v) => {
      const ok = setGlobalOne(k, v);
      if (ok) { bumpParams(); hooks.refreshToggles(); hooks.refreshUI(); }
      return ok;
    },
    setGlobals: (obj) => {
      if (!obj || typeof obj !== "object") return false;
      let ok = true;
      for (const k in obj) if (!setGlobalOne(k, obj[k])) ok = false;
      bumpParams();
      hooks.refreshToggles();
      hooks.refreshUI();
      return ok;
    },
    setStageEnabled: (stage, enabled) => {
      const on = Boolean(enabled);
      if (stage === "melt") { state.stageEnabled.melt = on; bumpParams(); return true; }
      if (stage === "mix") stage = "mixer";
      if (CHAIN_STAGES.indexOf(stage) >= 0) {
        state.stageEnabled[stage] = on;
        hooks.renderChain();
        hooks.refreshBypassBtns();
        bumpParams();
        return true;
      }
      if (BYPASS_SECS.has(stage)) {
        state.secBypass[stage] = !on;
        state.secBypassOn = Object.keys(state.secBypass).some((k) => state.secBypass[k]);
        bumpParams();
        hooks.refreshBypassBtns();
        return true;
      }
      return false;
    },
    flushBuffers: () => { flushBuffers(); },
    setChannelImage: (ch, source, opts) => {
      const c = ch || "A", S = SRC[c];
      if (!S) return Promise.resolve(false);
      stopCam(c);
      clearRawInput(c);
      if (S.video) {
        try { S.video.pause(); } catch (_) {}
        S.video.srcObject = null;
        S.video.removeAttribute("src");
      }
      S.mode = "file";
      S.still = true;
      S.stillAnim = false;
      S.stillDirty = false;
      const apply = (info) => {
        S.stillReady = true;
        S.has = 1;
        S.stillW = info.w;
        S.stillH = info.h;
        S.aspect = info.w / Math.max(1, info.h);
        S.stillBuf = info.buf;
        S.stillEl = info.el;
        if (typeof HTMLImageElement !== "undefined" && info.el instanceof HTMLImageElement) S.img = info.el;
        S.name = (opts && opts.name) || ("image-" + c);
        syncChanInputUI();
        return true;
      };
      const res = uploadToTex(targets.srcTex[c], source, opts);
      return (res && typeof res.then === "function") ? res.then(apply) : Promise.resolve(apply(res));
    },
    flowPrime: (source, ch, refSource) => {
      const c = ch || state.activeChan || "A";
      const gl = getGL();
      const progs = getPrograms();
      ensureChanRT(c);
      const C = targets.chanRT[c];
      const copyTex = (tex, dst) => {
        runPass(progs.COPY, tex, dst.fbo, state.procW, state.procH, null, c);
      };
      const primePair = (texPrev, texRef) => {
        copyTex(texPrev, C.flowA);
        copyTex(texRef || texPrev, C.flowSrc);
        C.flowLast = state.frameNo;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return true;
      };
      if (source === undefined || source === null) {
        const curTex = C.outValid ? C.out.tex : targets.srcTex[c];
        return Promise.resolve(primePair(curTex, curTex));
      }
      const t1 = makeSrcTex(gl);
      const r1 = uploadToTex(t1, source);
      const doRef = () => {
        if (!refSource) {
          const ok = primePair(t1, t1);
          gl.deleteTexture(t1);
          return ok;
        }
        const t2 = makeSrcTex(gl);
        const r2 = uploadToTex(t2, refSource);
        const fin = () => {
          const ok = primePair(t1, t2);
          gl.deleteTexture(t1);
          gl.deleteTexture(t2);
          return ok;
        };
        return (r2 && typeof r2.then === "function") ? r2.then(fin) : fin();
      };
      return (r1 && typeof r1.then === "function") ? r1.then(doRef) : Promise.resolve(doRef());
    },
    flowPrimeRaw: (ch, prevData, prevW, prevH, prevOpts, refData = null, refW = 0, refH = 0, refOpts = null) => {
      const c = ch || state.activeChan || "A";
      const gl = getGL();
      const progs = getPrograms();
      ensureChanRT(c);
      const C = targets.chanRT[c];
      const p1 = uploadRawToRT(prevData, prevW, prevH, prevOpts);
      const p2 = refData ? uploadRawToRT(refData, refW, refH, refOpts || prevOpts) : null;
      try {
        runPass(progs.COPY, p1.tex, C.flowA.fbo, state.procW, state.procH, null, c);
        runPass(progs.COPY, (p2 || p1).tex, C.flowSrc.fbo, state.procW, state.procH, null, c);
        C.flowLast = state.frameNo;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return true;
      } finally {
        p1.dispose();
        if (p2) p2.dispose();
      }
    },
    setChannel: (ch) => {
      if (CHANNELS.indexOf(ch) < 0) return false;
      hooks.setActiveChan(ch);
      return true;
    },
    setLoop: (ch, on) => {
      const S = SRC[ch];
      if (!S || !S.video) return false;
      S.video.loop = !!on;
      if (ch === state.activeChan) syncChanInputUI();
      return true;
    },
    videoReady: (ch) => {
      const S = SRC[ch || "A"];
      return !!(S && S.mode === "file" && S.video && S.video.readyState >= 2 && isFinite(S.video.duration) && S.video.duration > 0);
    },
    videoError: (ch) => {
      const S = SRC[ch || "A"], v = S && S.video;
      if (!v || !v.error) return null;
      return v.error.message || ("MediaError code " + v.error.code);
    },
    setSource: (ch, mode, o) => {
      const c = ch || "A", S = SRC[c];
      if (!S) return;
      if (mode !== "cam") stopCam(c);
      if (mode !== "file" && S.video) {
        try { S.video.pause(); } catch (_) {}
      }
      if (mode !== "file" && mode !== "cam") {
        S.still = false;
        S.stillAnim = false;
        S.stillReady = false;
        S.stillEl = null;
        S.stillBuf = null;
      }
      if (mode !== "raw") clearRawInput(c);
      S.mode = mode;
      S.name = mode;
      if (o && o.pattern) S.pattern = o.pattern;
      if (o && o.genMode) Object.assign(state.genMode[c], o.genMode);
      if (o && o.text) applyTextObject(c, o.text, S.text);
      syncChanInputUI();
    },
    setSize: (w, h) => {
      state.procW = w;
      state.procH = h;
      state.procAR = w / Math.max(1, h);
      const big = Math.max(w, h);
      targets.RING_N = big >= 3840 ? 6 : big >= 2560 ? 12 : big >= 1920 ? 20 : 30;
      allocRTs();
      sizePatCanvases();
      hooks.setThumbSize();
      const canvas = getCanvas();
      if (canvas) { canvas.width = w; canvas.height = h; }
    },
    loadPatch: (st) => loadPatchState(JSON.parse(JSON.stringify(st))),
    savePatch: () => captureState(),
    pauseAtZero: async () => {
      for (const ch of CHANNELS) {
        const S = SRC[ch], v = S && S.video;
        if (!S || S.mode !== "file" || S.still || !v) continue;
        try { v.pause(); } catch (_) {}
        if (Math.abs(v.currentTime) > 1e-4) {
          await new Promise((res) => {
            let d = false;
            const h = () => { if (!d) { d = true; v.removeEventListener("seeked", h); res(); } };
            v.addEventListener("seeked", h);
            setTimeout(h, 2000);
            try { v.currentTime = 0; } catch (_) { h(); }
          });
        }
      }
    },
    flush: () => {
      flushBuffers();
      resetTubeLagState();
      if (getSyncSeed() !== null) {
        resetSyncState();
        resetRuntimeRng();
        _seededRng = createPrng(getSyncSeed());
      }
      state.frameNo = 0;
    },
    resetEngine: () => {
      hooks.engineReset();
      resetTubeLagState();
      if (getSyncSeed() !== null) {
        resetSyncState();
        resetRuntimeRng();
        _seededRng = createPrng(getSyncSeed());
      }
    },
    resetFull: () => resetFullState(),
    setHeadlessPaused: (on) => setHeadlessPaused(on),
    capabilities: () => ({
      float16: hasFloatRT(),
      workingSpaces: hasFloatRT() ? ["srgb8", "linear16f"] : ["srgb8"],
      maxTex: getMaxTex(),
      ctxLost: Boolean(state.ctxLost),
      presetCount: PRESETS.length,
    }),
    setWorkingSpace: (mode, opts) => {
      if (mode !== "srgb8" && mode !== "linear16f") {
        throw new Error(`Invalid workingSpace "${mode}" (expected "srgb8" or "linear16f")`);
      }
      if (mode === "linear16f" && !hasFloatRT()) {
        throw new Error("workingSpace \"linear16f\" requires WebGL EXT_color_buffer_float");
      }
      state.workingSpace = mode;
      const wantFloat = mode === "linear16f" ? true : (opts && opts.float16 !== undefined ? Boolean(opts.float16) : state.floatRT);
      if (state.floatRT !== wantFloat) {
        state.floatRT = wantFloat;
        if (!opts || opts.alloc !== false) allocRTs();
      }
      return state.workingSpace;
    },
    getWorkingSpace: () => state.workingSpace,
    setHdrBoost: (v) => {
      state.hdrBoost = Math.max(0, Number(v) || 0);
      return state.hdrBoost;
    },
    setLinearOdt: (on) => {
      state.linearOdt = Boolean(on);
      return state.linearOdt;
    },
    uploadRawFrame: (ch, data, w, h, want16OrOpts) => uploadRawFrame(ch, data, w, h, want16OrOpts),
    fetchRawFrame: async (ch, url, token, w, h, want16OrOpts) => {
      const res = await fetch(url, { headers: token ? { "X-Bendr-Token": token } : {} });
      if (res.status === 204) return { status: 204, uploaded: false };
      if (!res.ok) throw new Error(`Input pipe error (${ch}): ${res.status} ${await res.text()}`);
      const ab = await res.arrayBuffer();
      const info = uploadRawFrame(ch, ab, w, h, want16OrOpts);
      return { status: 200, uploaded: true, ...info };
    },
    clearRawInputs: () => clearAllRawInputs(),
    runPipedRender: async (cfg) => {
      const hdrs = cfg.token ? { "X-Bendr-Token": cfg.token } : {};
      const inChs = cfg.inChannels || [];
      const flowPrimes = cfg.flowPrimes || [];
      const primePayloads = [];
      for (const fp of flowPrimes) {
        const resPrev = await fetch(fp.prevUrl, { headers: hdrs });
        if (!resPrev.ok) throw new Error(`flowPrime prev fetch error (${fp.ch}): ${resPrev.status}`);
        const prevAb = await resPrev.arrayBuffer();
        let refAb = null;
        if (fp.refUrl) {
          const resRef = await fetch(fp.refUrl, { headers: hdrs });
          if (!resRef.ok) throw new Error(`flowPrime ref fetch error (${fp.ch}): ${resRef.status}`);
          refAb = await resRef.arrayBuffer();
        }
        primePayloads.push({ fp, prevAb, refAb });
      }

      const sess = await beginRawSession({
        duration: cfg.duration,
        fps: cfg.fps,
        width: cfg.width,
        height: cfg.height,
        automate: cfg.automate || null,
        seed: cfg.seed,
        resetEngine: Boolean(cfg.resetEngine),
        strict: Boolean(cfg.strict),
        shutter: cfg.shutter || null,
      });
      const outFormat = cfg.outFormat || (cfg.outWant16 ? "rgba16ui" : "rgba8");
      let lastFloat16 = false;
      let stats = null;
      let err = null;
      let pendingOut = null;
      const flushPendingOut = async () => {
        if (!pendingOut) return;
        const { frameIdx, res } = await pendingOut;
        pendingOut = null;
        if (!res.ok) {
          throw new Error(`Output pipe error (frame ${frameIdx}): ${res.status} ${await res.text()}`);
        }
      };
      try {
        for (let i = 0; i < sess.total; i++) {
          const toFetch = inChs.filter((ic) => !(i === 0 && ic.initialUploaded));
          const uploadOpts = (ic) => (ic.format ? { format: ic.format, linear: ic.linear } : Boolean(ic.want16));
          if (toFetch.length === 1) {
            const ic = toFetch[0];
            const inUrl = `${cfg.pipeBase}/pipe/in/${cfg.jobId}/${ic.ch}/${i}`;
            const res = await fetch(inUrl, { headers: hdrs });
            if (res.status === 200) {
              uploadRawFrame(ic.ch, await res.arrayBuffer(), ic.w, ic.h, uploadOpts(ic));
            } else if (res.status !== 204) {
              throw new Error(`Input pipe error (${ic.ch} frame ${i}): ${res.status} ${await res.text()}`);
            }
          } else if (toFetch.length > 1) {
            const fetched = await Promise.all(toFetch.map(async (ic) => {
              const inUrl = `${cfg.pipeBase}/pipe/in/${cfg.jobId}/${ic.ch}/${i}`;
              const res = await fetch(inUrl, { headers: hdrs });
              if (res.status === 200) return { ic, ab: await res.arrayBuffer() };
              if (res.status === 204) return { ic, ab: null };
              throw new Error(`Input pipe error (${ic.ch} frame ${i}): ${res.status} ${await res.text()}`);
            }));
            for (const { ic, ab } of fetched) {
              if (ab) uploadRawFrame(ic.ch, ab, ic.w, ic.h, uploadOpts(ic));
            }
          }
          await stepRawSession(i, i === 0 && primePayloads.length ? () => {
            for (const { fp, prevAb, refAb } of primePayloads) {
              window.__bendr.flowPrimeRaw(
                fp.ch,
                prevAb, fp.prevW, fp.prevH, { format: fp.prevFormat, linear: fp.prevLinear },
                refAb, fp.refW || 0, fp.refH || 0, refAb ? { format: fp.refFormat, linear: fp.refLinear } : null
              );
            }
          } : null);
          const px = outFormat === "rgba32f"
            ? readFrameF32Bytes(false)
            : readFrameBytes(outFormat === "rgba16ui" || Boolean(cfg.outWant16), false);
          lastFloat16 = Boolean(px.float16 || px.float32);
          // Snapshot bytes into Blob synchronously before awaiting previous frame POST so shared read buffers cannot be overwritten.
          const outBlob = new Blob([px.bytes]);
          await flushPendingOut();
          const outUrl = `${cfg.pipeBase}/pipe/out/${cfg.jobId}/${i}`;
          // Wrap in Blob so Chromium transfers via shared-memory DataPipe instead of inline Mojo body chunks (~45x faster at 1080p).
          pendingOut = fetch(outUrl, {
            method: "POST",
            headers: { ...hdrs, "Content-Type": "application/octet-stream" },
            body: outBlob,
          }).then((res) => ({ frameIdx: i, res }));
        }
        await flushPendingOut();
      } catch (e) {
        if (pendingOut) {
          pendingOut.catch(() => {});
          pendingOut = null;
        }
        err = e;
      } finally {
        stats = endRawSession();
      }
      if (err) throw err;
      if (stats && stats.strictError) throw new Error(stats.strictError);
      return { total: sess.total, width: sess.width, height: sess.height, fps: sess.fps, float16: lastFloat16, outFormat, stats };
    },
    renderContactSheet: async (cfg) => {
      const tiles = cfg.tiles || [];
      if (!tiles.length) throw new Error("renderContactSheet requires at least one tile");
      const cols = Math.max(1, Math.min(tiles.length, cfg.cols || Math.min(4, tiles.length)));
      const rows = Math.ceil(tiles.length / cols);
      const savedW = state.procW;
      const savedH = state.procH;
      const canvas = getCanvas();
      const savedCW = canvas ? canvas.width : savedW;
      const savedCH = canvas ? canvas.height : savedH;
      const tileW = Math.max(64, cfg.tileW || 480);
      const tileH = Math.max(36, cfg.tileH || Math.round(tileW * (savedH / Math.max(1, savedW))));
      const labelH = 26;
      const gap = 4;
      const sheetW = cols * tileW + (cols + 1) * gap;
      const sheetH = rows * (tileH + labelH) + (rows + 1) * gap;
      const sheet = document.createElement("canvas");
      sheet.width = sheetW;
      sheet.height = sheetH;
      const ctx = sheet.getContext("2d");
      ctx.fillStyle = "#0b0d11";
      ctx.fillRect(0, 0, sheetW, sheetH);

      const baseSnap = captureState();
      const hdrs = cfg.token ? { "X-Bendr-Token": cfg.token } : {};
      const fps = cfg.fps || 30;
      const warmup = cfg.warmup !== undefined ? cfg.warmup : 4;
      const B = window.__bendr;
      const prevOffline = state.offline;
      state.offline = true;

      try {
        for (let idx = 0; idx < tiles.length; idx++) {
          const tile = tiles[idx];
          if (tile.restoreBase) {
            restoreState(JSON.parse(JSON.stringify(baseSnap)));
            if (state.procW !== savedW || state.procH !== savedH) B.setSize(savedW, savedH);
          }
          if (tile.preset) {
            const savedWs = state.workingSpace;
            const savedHdrBoost = state.hdrBoost;
            const savedLinearOdt = state.linearOdt;
            const rawSave = {};
            for (const ch of CHANNELS) {
              if (SRC[ch] && SRC[ch].mode === "raw") rawSave[ch] = { rawW: SRC[ch].rawW, rawH: SRC[ch].rawH, raw16: SRC[ch].raw16, aspect: SRC[ch].aspect, has: SRC[ch].has };
            }
            const matched = B.loadPreset(tile.preset);
            if (!matched) throw new Error(`Preset not found in contact sheet tile: "${tile.preset}"`);
            if (savedWs === "linear16f") {
              B.setWorkingSpace("linear16f", { alloc: false });
              B.setHdrBoost(savedHdrBoost);
              B.setLinearOdt(savedLinearOdt);
            }
            if (state.procW !== savedW || state.procH !== savedH) B.setSize(savedW, savedH);
            for (const [ch, rs] of Object.entries(rawSave)) {
              SRC[ch].mode = "raw";
              SRC[ch].name = "raw";
              Object.assign(SRC[ch], rs);
            }
          }
          if (tile.params) {
            for (const p of tile.params) {
              if (!B.setParam(p.key, p.val, p.ch, p.hasPrefix)) {
                throw new Error(`Unknown parameter in contact sheet tile: ${p.raw || p.key}`);
              }
            }
          }
          if (tile.pipeInputs) {
            for (const inp of tile.pipeInputs) {
              const res = await fetch(`${cfg.pipeBase}${inp.url}`, { headers: hdrs });
              if (res.status === 200) {
                const ab = await res.arrayBuffer();
                uploadRawFrame(inp.ch, ab, inp.w, inp.h, inp.format ? { format: inp.format, linear: inp.linear } : Boolean(inp.want16));
              } else if (res.status !== 204) {
                throw new Error(`Contact sheet input pipe error (${inp.ch}): ${res.status}`);
              }
            }
          }
          if (cfg.seed !== undefined && cfg.seed !== null) B.setSeed(cfg.seed);
          B.resetEngine();
          const tBase = 100 + (tile.time || 0);
          const steps = Math.max(1, tile.warmup !== undefined ? tile.warmup : warmup);
          for (let w = 0; w < steps; w++) {
            B.renderAt(tBase + w / fps, 1 / fps);
          }
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          const x = gap + col * (tileW + gap);
          const y = gap + row * (tileH + labelH + gap);
          ctx.drawImage(canvas, 0, 0, canvas.width, canvas.height, x, y, tileW, tileH);
          ctx.fillStyle = "#161a22";
          ctx.fillRect(x, y + tileH, tileW, labelH);
          ctx.fillStyle = "#e8edf5";
          ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
          ctx.textBaseline = "middle";
          ctx.fillText(String(tile.label || `tile ${idx + 1}`).slice(0, 64), x + 8, y + tileH + labelH / 2);
        }
      } finally {
        restoreState(JSON.parse(JSON.stringify(baseSnap)));
        if (state.procW !== savedW || state.procH !== savedH) B.setSize(savedW, savedH);
        else if (canvas) { canvas.width = savedCW; canvas.height = savedCH; }
        state.offline = prevOffline;
      }
      return { width: sheetW, height: sheetH, cols, rows, tiles: tiles.length, png: sheet.toDataURL("image/png") };
    },
    setSeed: (seed) => {
      setSyncSeed(seed);
      setRuntimeSeed(seed);
      _seededRng = (getSyncSeed() !== null) ? createPrng(getSyncSeed()) : null;
    },
    setFloat16: (on, opts) => {
      const next = Boolean(on) && hasFloatRT();
      if (state.floatRT !== next) {
        state.floatRT = next;
        if (!opts || opts.alloc !== false) allocRTs();
      }
      return state.floatRT;
    },
    isFloat16: () => Boolean(state.floatRT && hasFloatRT()),
    readFrame16: () => readFramePixels(true),
    readFrame8: () => readFramePixels(false),
    readFrameF32: () => {
      const r = readFrameF32Bytes(true);
      return { width: r.width, height: r.height, float32: true, b64: bytesToBase64(r.bytes) };
    },
    beginRawRender: (o) => beginRawSession(o || {}),
    stepRawFrame: async (i, want16) => {
      await stepRawSession(i);
      return readFramePixels(Boolean(want16));
    },
    endRawRender: () => endRawSession(),
    renderAt: (t, dt) => {
      const prevOffline = state.offline;
      state.offline = true;
      const canvas = getCanvas();
      if (canvas) { canvas.width = state.procW; canvas.height = state.procH; }
      const nativeRandom = Math.random;
      if (_seededRng) Math.random = _seededRng;
      try {
        renderFrame(t, dt || 1 / 30);
      } finally {
        Math.random = nativeRandom;
        state.offline = prevOffline;
      }
    },
    renderShutterAt: (tCenter, dt, opts = {}) => {
      const prevOffline = state.offline;
      state.offline = true;
      const canvas = getCanvas();
      if (canvas) { canvas.width = state.procW; canvas.height = state.procH; }
      const nativeRandom = Math.random;
      if (_seededRng) Math.random = _seededRng;
      try {
        renderShutterFrame(tCenter, dt || 1 / 30, opts);
      } finally {
        Math.random = nativeRandom;
        state.offline = prevOffline;
      }
    },
    grabPNG: () => {
      const canvas = getCanvas();
      return canvas ? canvas.toDataURL("image/png") : "";
    },
    validateAutomate: (a) => validateAutomateMap(a),
    offlineRender: (o) => offlineRender({ skipPicker: true, ...(o || {}) }),
    lastRenderStats: () => ({ ...getLastOfflineStats() }),
    mediaphys: {
      setTapeOverrides,
      setSyncOverrides: setSyncModelOverrides,
      setFilmOverrides,
      setFilmFrameIndex,
      setGlareComponents,
      setLeakOverrides,
      setCrtOverrides,
      resetTubeLag: resetTubeLagState,
      tapeParamsFromWear,
      buildTapeKernels,
      rippleEnvelope,
      timeBaseErrorUs,
      resolveEffectiveTapeParams,
      FILM_STOCK_NAMES,
      FILM_PRESETS,
      resolveFilmPreset,
      resolveActiveFilmParams,
      cocDiameterPx,
      buildDiscPsf,
      validatePsfMix,
      crtParamsFromStrength,
      prerollFrames,
      backsideFogRgb,
      frontsideFogRgb,
      edgeLeakField,
      perforationLeakField,
      transportStreak,
      rolloutSchedule,
    },
    shutter: {
      DEFAULT_PX_PER_SAMPLE,
      DEFAULT_SHUTTER_N_MIN,
      DEFAULT_SHUTTER_N_MAX,
      DEFAULT_SHUTTER_MAX_DEG,
      sampleTimes: (tc, fps, ang, n) => Array.from(sampleTimes(tc, fps, ang, n)),
      adaptiveN,
      evaluateMotionGuard,
      rowWeights: (n, h, ang, swp = 0) => {
        const rw = rowWeights(n, h, ang, swp);
        return { n: rw.n, h: rw.h, data: Array.from(rw.data) };
      },
      smoothstep01,
      computePanShutterAngle,
      accumulateCpu: (frames, wObj, w, h, ch = 3) => {
        const arr = frames.map((f) => (f instanceof Float32Array ? f : new Float32Array(f)));
        let wArg = wObj;
        if (wObj && wObj.data && !ArrayBuffer.isView(wObj.data)) {
          wArg = { n: wObj.n, h: wObj.h, data: new Float32Array(wObj.data) };
        }
        return Array.from(accumulateCpu(arr, wArg, w, h, ch));
      },
      measureMultiLayerMotionPx,
      accumulateFramesGpu: (frames, w, h, opts = {}) => {
        const arr = frames.map((f) => (f instanceof Float32Array ? f : new Float32Array(f)));
        let wArg = opts.weights || null;
        if (wArg && wArg.data && !ArrayBuffer.isView(wArg.data)) {
          wArg = { n: wArg.n, h: wArg.h, data: new Float32Array(wArg.data) };
        }
        const acc = accumulateRawFramesGpu(arr, w, h, { weights: wArg, isLinear: opts.isLinear !== false });
        if (opts.feedPostShutter) {
          const prevOffline = state.offline;
          const prevOdt = state.linearOdt;
          const canvas = getCanvas();
          state.offline = true;
          if (canvas) { canvas.width = state.procW; canvas.height = state.procH; }
          if (opts.outLinear) state.linearOdt = false;
          const nativeRandom = Math.random;
          if (_seededRng) Math.random = _seededRng;
          try {
            renderPostShutterFromTex(acc.tex, opts.now !== undefined ? opts.now : 100, opts.dt || 1 / 24, {
              preIsLinear: true,
              shutterActive: true,
            });
            if (opts.outLinear) {
              const r = readFrameF32Bytes(true);
              return { width: r.width, height: r.height, float32: true, b64: bytesToBase64(r.bytes) };
            }
            return readFramePixels(true);
          } finally {
            Math.random = nativeRandom;
            state.linearOdt = prevOdt;
            state.offline = prevOffline;
          }
        }
        const f32 = readShutterRTF32(acc.rt, true);
        return {
          width: w,
          height: h,
          float32: true,
          b64: bytesToBase64(new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength)),
        };
      },
    },

    /* Clean internal test inspection API for browser integration tests (tests/app.test.mjs). */
    _test: {
      state,
      hooks,
      NOOP,
      modState,
      stemsState,
      BI,
      P,
      SRC,
      perfRec,
      link,
      mediaBin,
      getGL,
      getCanvas,
      getCur,
      renderFrame,
      bumpParams,
      captureState,
      serializePatch,
      restoreState,
      applyExtras,
      undo,
      randomizeAll,
      randomizeSection,
      resetSection: (id) => hooks.resetSection(id),
      snapCapture,
      setGradePalette,
      setFrameGuard,
      guardEdgeFor,
      applySourceSpec,
      handleFile,
      mediaSettle,
      setProcRes,
      refreshLinkUI,
      mkLfo,
      mkMacro,
      modById,
      rebuildMODSRC,
      perfStart,
      perfStop,
      perfPlay,
      perfSeek,
      perfClear,
      perfRelease,
      perfRestoreKey,
      perfClearKey,
      updatePerf,
      toggleAutoMap,
      setAutoMapModeForTest,
      onMidi,
    },
  };
}
