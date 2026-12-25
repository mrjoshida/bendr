/* Headless automation bridge (window.__bendr) and structured test inspection surface (_test). */
import BI from "../interchange/index.js";
import { CHANNELS, P } from "../core/params.js";
import { CLI_DISCRETE_SPECS, parseDiscreteValue } from "../core/discrete.js";
import { state, bumpParams, setDiscreteSwitch, getCur } from "../core/state.js";
import { hooks, NOOP } from "../core/hooks.js";
import { getCanvas, getGL } from "../gl/context.js";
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
import { validateAutomateMap, offlineRender, getLastOfflineStats } from "../capture/offline_render.js";
import { link, refreshLinkUI } from "./api.js";
import { toggleAutoMap, setAutoMapModeForTest, onMidi } from "./midi.js";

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
      if (targets.fieldPrev) clearRT(targets.fieldPrev);
      if (targets.fieldOut) clearRT(targets.fieldOut);
      if (getSyncSeed() !== null) resetSyncState();
      state.frameNo = 0;
    },
    resetEngine: () => {
      hooks.engineReset();
    },
    setSeed: (seed) => {
      setSyncSeed(seed);
    },
    renderAt: (t, dt) => {
      state.offline = true;
      const canvas = getCanvas();
      if (canvas) { canvas.width = state.procW; canvas.height = state.procH; }
      renderFrame(t, dt || 1 / 30);
      state.offline = false;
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
