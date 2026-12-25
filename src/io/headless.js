/* Headless automation bridge (window.__bendr) and structured test inspection surface (_test). */
import BI from "../interchange/index.js";
import { CHANNELS, P } from "../core/params.js";
import { createPrng } from "../core/prng.js";
import { CLI_DISCRETE_SPECS, parseDiscreteValue } from "../core/discrete.js";
import { state, bumpParams, setDiscreteSwitch, getCur } from "../core/state.js";
import { hooks, NOOP } from "../core/hooks.js";
import { getCanvas, getGL, hasFloatRT } from "../gl/context.js";
import { targets, allocRTs, clearRT, flushBuffers, setProcRes } from "../gl/targets.js";
import { setSyncSeed, getSyncSeed, resetSyncState } from "../gl/sync_model.js";
import { guardEdgeFor, setGradePalette, setFrameGuard } from "../gl/grade_pass.js";
import { renderFrame } from "../gl/renderer.js";
import { stemsState } from "../audio/stems.js";
import { modState, mkLfo, mkMacro, modById, rebuildMODSRC } from "../audio/mod_engine.js";
import { mediaBin, mediaSettle } from "../sources/media_bin.js";
import { applyTextObject } from "../sources/text.js";
import { SRC, handleFile, applySourceSpec, syncChanInputUI } from "../sources/manager.js";
import { PRESETS } from "../presets/builtins.js";
import { captureState, serializePatch, restoreState, applyExtras, loadPreset } from "../presets/serializer.js";
import { undo } from "../presets/undo.js";
import { randomizeAll, randomizeSection } from "../presets/randomize.js";
import { snapCapture } from "../capture/snapshots.js";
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
let _readU16 = null;
let _readU8 = null;
let _readU8Flip = null;
let _seededRng = null;

function readFramePixels(want16) {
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
      for (let y = 0; y < h; y++) {
        const srcOff = (h - 1 - y) * rowLen;
        const dstOff = y * rowLen;
        for (let i = 0; i < rowLen; i++) {
          const v = _readF32[srcOff + i];
          _readU16[dstOff + i] = v <= 0 ? 0 : (v >= 1 ? 65535 : ((v * 65535 + 0.5) | 0));
        }
      }
      return { width: w, height: h, float16: true, b64: bytesToBase64(new Uint8Array(_readU16.buffer)) };
    }
    if (!_readU8 || _readU8.length !== n) _readU8 = new Uint8Array(n);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, _readU8);
    for (let y = 0; y < h; y++) {
      const srcOff = (h - 1 - y) * rowLen;
      const dstOff = y * rowLen;
      for (let i = 0; i < rowLen; i++) _readU16[dstOff + i] = _readU8[srcOff + i] * 257;
    }
    return { width: w, height: h, float16: false, b64: bytesToBase64(new Uint8Array(_readU16.buffer)) };
  }
  if (!_readU8 || _readU8.length !== n) _readU8 = new Uint8Array(n);
  if (!_readU8Flip || _readU8Flip.length !== n) _readU8Flip = new Uint8Array(n);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, _readU8);
  const rowLen = w * 4;
  for (let y = 0; y < h; y++) {
    const srcOff = (h - 1 - y) * rowLen;
    _readU8Flip.set(_readU8.subarray(srcOff, srcOff + rowLen), y * rowLen);
  }
  return { width: w, height: h, float16: false, b64: bytesToBase64(_readU8Flip) };
}

export function createHeadlessBridge() {
  return {
    presets: () => PRESETS.map((p, i) => ({ i, name: p[0] })),
    loadPreset: (q) => {
      const i = typeof q === "number"
        ? q
        : PRESETS.findIndex((p) => p[0].toLowerCase().includes(String(q).toLowerCase()));
      if (i >= 0) loadPreset(i);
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
      allocRTs();
      const canvas = getCanvas();
      if (canvas) { canvas.width = w; canvas.height = h; }
    },
    loadPatch: (st) => restoreState(JSON.parse(JSON.stringify(st))),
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
      if (getSyncSeed() !== null) {
        resetSyncState();
        _seededRng = createPrng(getSyncSeed());
      }
      state.frameNo = 0;
    },
    resetEngine: () => {
      hooks.engineReset();
      if (getSyncSeed() !== null) {
        resetSyncState();
        _seededRng = createPrng(getSyncSeed());
      }
    },
    setSeed: (seed) => {
      setSyncSeed(seed);
      _seededRng = (getSyncSeed() !== null) ? createPrng(getSyncSeed()) : null;
    },
    setFloat16: (on) => {
      const next = Boolean(on) && hasFloatRT();
      if (state.floatRT !== next) {
        state.floatRT = next;
        allocRTs();
      }
      return state.floatRT;
    },
    isFloat16: () => Boolean(state.floatRT && hasFloatRT()),
    readFrame16: () => readFramePixels(true),
    readFrame8: () => readFramePixels(false),
    beginRawRender: (o) => beginRawSession(o || {}),
    stepRawFrame: async (i, want16) => {
      await stepRawSession(i);
      return readFramePixels(Boolean(want16));
    },
    endRawRender: () => endRawSession(),
    renderAt: (t, dt) => {
      state.offline = true;
      const canvas = getCanvas();
      if (canvas) { canvas.width = state.procW; canvas.height = state.procH; }
      const nativeRandom = Math.random;
      if (_seededRng) Math.random = _seededRng;
      try {
        renderFrame(t, dt || 1 / 30);
      } finally {
        Math.random = nativeRandom;
        state.offline = false;
      }
    },
    grabPNG: () => {
      const canvas = getCanvas();
      return canvas ? canvas.toDataURL("image/png") : "";
    },
    validateAutomate: (a) => validateAutomateMap(a),
    offlineRender: (o) => offlineRender({ skipPicker: true, ...(o || {}) }),
    lastRenderStats: () => ({ ...getLastOfflineStats() }),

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
