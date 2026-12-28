/* Performance take recorder/player (v1/v2), overdub/takeover, marks, and deterministic engineReset(). */
import BI from "../interchange/index.js";
import { CHANNELS, P, CLIST, MLIST } from "../core/params.js";
import { resetRuntimeRng } from "../core/prng.js";
import { state, bumpParams } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { getGL } from "../gl/context.js";
import { targets, clearRT, flushBuffers } from "../gl/targets.js";
import { getSyncSeed, resetSyncState } from "../gl/sync_model.js";
import { setGradePalette } from "../gl/grade_pass.js";
import { resetAnalysisState, resetOsdState } from "../gl/renderer.js";
import { audioState } from "../audio/engine.js";
import { modState, modById, resetModEngine } from "../audio/mod_engine.js";
import { SRC, currentSourceSpec, applySourceSpec, flushChannelState } from "../sources/manager.js";
import { pushHistory } from "../presets/undo.js";
import { moshReset } from "./codec_mosh.js";

export const PERF_HZ = 24;
export const perfRec = {
  mode: "off", data: [], t: 0, len: 0, loop: true, cursor: 0, acc: 0,
  v: 2, sources: [], marks: [], range: null, orig: null, audio: null,
  held: new Set(), dub: false, dubPts: new Map(), dubFrom: new Map(), rev: 0,
};

const PERF_SW = Object.keys(BI.SWITCHES).filter((n) => n !== "act" && n !== "pal" && n !== "fg");
const perfSrcAt = {};
let perfIdx = null;
let perfIdxRev = -1;
let perfLast = null;
let perfSrcLast = {};
let uiThrottle = 0;

function swPath(n) {
  return BI.SWITCHES[n];
}

export function swGet(n) {
  const p = swPath(n);
  if (!p) return undefined;
  if (p.indexOf("busSrc.") === 0) {
    const q = p.split(".");
    return state.switches.busSrc[q[1]][+q[2]];
  }
  if (p === "activeChan") return state.activeChan;
  return state.switches[p];
}

export function swSet(n, v) {
  const p = swPath(n);
  if (!p) return;
  if (p.indexOf("busSrc.") === 0) {
    const q = p.split(".");
    if (CHANNELS.indexOf(v) >= 0) {
      state.switches.busSrc[q[1]][+q[2]] = v;
      hooks.refreshBusUI();
    }
    return;
  }
  if (p === "activeChan") {
    if (CHANNELS.indexOf(v) >= 0) hooks.setActiveChan(v);
    return;
  }
  state.switches[p] = v;
  bumpParams();
  if (p === "mixTopo") hooks.refreshLayerUI();
}

export function perfFlat() {
  const o = {};
  for (const ch of CHANNELS) {
    const cb = state.chanBase[ch];
    for (const p of CLIST) o[ch + ":" + p.id] = cb[p.id];
  }
  for (const p of MLIST) o["M:" + p.id] = state.mBase[p.id];
  for (const k in modState.bendHeld) o["#" + k] = modState.bendHeld[k] ? 1 : 0;
  for (const n of PERF_SW) o["#" + n] = swGet(n);
  o["#pal"] = BI.paletteString(state.gradePalette);
  o["#fg"] = BI.guardString(state.frameGuard);
  for (const ch of CHANNELS) o["#fg:" + ch] = state.frameGuardCh[ch] ? BI.guardString(state.frameGuardCh[ch]) : "";
  for (const m of modState.mods) if (m.type === "macro") o["@" + m.id] = m.val;
  return o;
}

export function perfApply(k, v) {
  const c0 = k.charAt(0);
  if (c0 === "#") {
    const n = k.slice(1);
    if (n in modState.bendHeld) {
      modState.bendHeld[n] = !!v;
      hooks.markBend(n, !!v);
      return;
    }
    if (n === "pal") { setGradePalette(BI.paletteFrom(v)); return; }
    if (n === "fg") {
      state.frameGuard = BI.guardParse(v) || BI.guardDefault("free");
      bumpParams();
      hooks.refreshGuardUI();
      return;
    }
    if (n.indexOf("fg:") === 0) {
      const ch = n.slice(3);
      if (CHANNELS.indexOf(ch) < 0) return;
      if (v) state.frameGuardCh[ch] = BI.guardParse(v);
      else delete state.frameGuardCh[ch];
      bumpParams();
      hooks.refreshGuardUI();
      return;
    }
    if (BI.SWITCHES[n]) swSet(n, v);
    return;
  }
  if (c0 === "@") {
    const m = modById(k.slice(1));
    if (m && m.type === "macro") m.val = v;
    return;
  }
  const i = k.indexOf(":");
  if (i < 0) return;
  const ch = k.slice(0, i);
  let id = k.slice(i + 1);
  if (ch === "M" && id === "moshRate") id = "codecRate";
  if (!P[id]) return;
  if (ch === "M") {
    if (!P[id].master) return;
    state.mBase[id] = v;
  } else if (state.chanBase[ch]) {
    state.chanBase[ch][id] = v;
  }
  bumpParams();
}

function perfFrameExtras(f) {
  if (f.src) {
    for (const ch in f.src) {
      const spec = perfRec.sources[f.src[ch]];
      if (spec && CHANNELS.indexOf(ch) >= 0) {
        applySourceSpec(ch, spec, { quiet: true, noUI: ch !== state.activeChan, at: Math.max(0, perfRec.t - f.t) });
        if (spec.kind !== "file" && SRC[ch]) SRC[ch].patClock = spec.clock || 0;
        perfSrcAt[ch] = { spec, t: f.t };
      }
    }
  }
  if (f.reset) {
    for (const ch of f.reset) {
      if (CHANNELS.indexOf(ch) >= 0) {
        flushChannelState(ch);
        const S = SRC[ch];
        if (S && S.mode !== "file") S.patClock = (perfSrcAt[ch] && perfSrcAt[ch].spec.clock) || 0;
      }
    }
  }
}

export function perfIndex() {
  if (perfIdx && perfIdxRev === perfRec.rev) return perfIdx;
  perfIdx = BI.takeIndex(perfRec.data);
  perfIdxRev = perfRec.rev;
  return perfIdx;
}

export function perfChanged() {
  perfRec.rev++;
  state.patchDirty++;
}

export function clearPerfSrcAt() {
  for (const k in perfSrcAt) delete perfSrcAt[k];
}

export function perfSeek(t, opts) {
  if (!perfRec.data.length) return;
  t = Math.max(0, Math.min(perfRec.len || 0, t));
  const s = BI.takeSample(perfIndex(), t);
  perfRec.t = t;
  for (const k in s.v) if (!perfRec.held.has(k)) perfApply(k, s.v[k]);
  for (const ch in s.src) {
    const spec = perfRec.sources[s.src[ch]];
    if (!spec) continue;
    const at = s.srcAt[ch] || 0;
    applySourceSpec(ch, spec, { quiet: true, noUI: true, at: t - at });
    if (spec.kind !== "file" && SRC[ch]) SRC[ch].patClock = (spec.clock || 0) + (t - at) * (SRC[ch].speed || 1);
    perfSrcAt[ch] = { spec, t: at };
  }
  if (!opts || !opts.keepState) {
    for (const ch of CHANNELS) flushChannelState(ch);
  }
  perfRec.cursor = BI.takeCursor(perfRec.data, t);
  perfLast = perfFlat();
  perfAudioSync(true);
  hooks.syncChanInputUI();
  hooks.refreshUI();
  hooks.refreshToggles();
}

function perfNoteSources(frame) {
  for (const ch of CHANNELS) {
    if (!SRC[ch]) continue;
    const spec = currentSourceSpec(ch);
    const key = BI.sourceKey(spec);
    if (perfSrcLast[ch] === key) continue;
    perfSrcLast[ch] = key;
    let i = perfRec.sources.findIndex((s) => BI.sourceKey(s) === key);
    if (i < 0) {
      perfRec.sources.push(BI.sourceNormalize(spec));
      i = perfRec.sources.length - 1;
    }
    (frame.src || (frame.src = {}))[ch] = i;
  }
}

export function perfStart() {
  perfRec.data = [{ t: 0, v: perfFlat() }];
  perfRec.sources = [];
  perfRec.marks = [];
  perfRec.range = null;
  perfRec.orig = null;
  perfRec.audio = null;
  perfRec.held.clear();
  perfRec.dubPts.clear();
  perfRec.dubFrom.clear();
  perfRec.v = 2;
  perfSrcLast = {};
  perfNoteSources(perfRec.data[0]);
  perfLast = { ...perfRec.data[0].v };
  perfRec.mode = "rec";
  perfRec.t = 0;
  perfRec.acc = 0;
  perfRec.cursor = 0;
  perfChanged();
  refreshPerfUI();
  hooks.toast("Recording performance — every control you touch is being written down");
}

export function perfStop() {
  if (perfRec.mode === "rec") {
    perfRec.len = perfRec.t;
    if (!perfRec.orig) perfRec.orig = BI.clone(perfRec.data);
  }
  if (perfRec.mode === "play") perfReleaseAll(true);
  perfRec.mode = "off";
  perfAudioSync(false);
  refreshPerfUI();
}

export function perfPlay(from) {
  if (!perfRec.data.length) {
    hooks.toast("Nothing recorded yet", true);
    return;
  }
  perfRec.mode = "play";
  perfRec.acc = 0;
  const a = (perfRec.range && perfRec.loop) ? perfRec.range[0] : 0;
  perfSeek(from !== undefined ? from : a);
  refreshPerfUI();
}

export function perfClear() {
  perfRec.data = [];
  perfRec.len = 0;
  perfRec.mode = "off";
  perfRec.sources = [];
  perfRec.marks = [];
  perfRec.range = null;
  perfRec.orig = null;
  perfRec.audio = null;
  perfRec.held.clear();
  perfRec.dubPts.clear();
  perfRec.dubFrom.clear();
  perfChanged();
  refreshPerfUI();
}

export function perfTakeOver(k) {
  if (perfRec.held.has(k)) return;
  perfRec.held.add(k);
  if (perfRec.dub) {
    perfRec.dubFrom.set(k, perfRec.t);
    perfRec.dubPts.set(k, []);
  }
  refreshHeldUI();
}

export function perfRelease(k, quiet) {
  if (!perfRec.held.has(k)) return;
  perfRec.held.delete(k);
  const pts = perfRec.dubPts.get(k);
  if (pts && pts.length) {
    pushHistory();
    const t0 = perfRec.dubFrom.get(k), t1 = perfRec.t;
    perfRec.data = t1 >= t0
      ? BI.takeOverdub(perfRec.data, k, pts, t0, t1)
      : BI.takeOverdub(perfRec.data, k, pts.filter((p) => p[0] >= t0), t0, perfRec.len);
    perfChanged();
    if (!quiet) hooks.toast("Overdub written: " + perfKeyName(k));
  }
  perfRec.dubPts.delete(k);
  perfRec.dubFrom.delete(k);
  const s = BI.takeSample(perfIndex(), perfRec.t);
  if (k in s.v) perfApply(k, s.v[k]);
  if (perfLast) perfLast[k] = perfFlat()[k];
  refreshHeldUI();
  refreshUIThrottled(true);
}

export function perfReleaseAll(quiet) {
  for (const k of [...perfRec.held]) perfRelease(k, quiet);
}

export function perfKeyName(k) {
  const pk = BI.parseKey(k);
  if (pk.kind === "master") return (P[pk.id] ? P[pk.id].name : pk.id);
  if (pk.kind === "channel") return (P[pk.id] ? P[pk.id].name : pk.id) + " (" + pk.ch + ")";
  if (pk.kind === "macro") { const m = modById(pk.id); return m ? m.name : pk.id; }
  return k.slice(1).toUpperCase();
}

export function perfKeysFor(p) {
  if (p.master) return ["M:" + p.id];
  return state.linkChans ? CHANNELS.map((ch) => ch + ":" + p.id) : [state.activeChan + ":" + p.id];
}

export function perfTakeMoves(k) {
  return perfRec.data.some((f, i) => i > 0 && (k in f.v));
}

export function perfClearKey(k) {
  pushHistory();
  const cur = perfFlat()[k];
  perfRec.data = BI.takeClearKey(perfRec.data, k, cur);
  perfChanged();
}

export function perfRestoreKey(k) {
  if (!perfRec.orig) return false;
  pushHistory();
  perfRec.data = BI.takeRestoreKey(perfRec.data, perfRec.orig, k);
  perfChanged();
  if (perfRec.mode === "play") {
    const s = BI.takeSample(perfIndex(), perfRec.t);
    if (k in s.v) perfApply(k, s.v[k]);
  }
  return true;
}

export function perfSetIn() {
  const b = perfRec.range ? perfRec.range[1] : perfRec.len;
  perfRec.range = [Math.min(perfRec.t, b), b];
  perfChanged();
  refreshPerfUI();
}

export function perfSetOut() {
  const a = perfRec.range ? perfRec.range[0] : 0;
  perfRec.range = [a, Math.max(perfRec.t, a + 1 / PERF_HZ)];
  perfChanged();
  refreshPerfUI();
}

export function perfClearRange() {
  perfRec.range = null;
  perfChanged();
  refreshPerfUI();
}

export function perfAudioSync(on) {
  const audioFileEl = audioState.audioFileEl;
  if (!audioFileEl || !audioFileEl.src) return;
  const a = perfRec.audio;
  if (!a) return;
  try {
    if (!on) { audioFileEl.pause(); return; }
    const want = (a.offset || 0) + perfRec.t;
    if (Math.abs(audioFileEl.currentTime - want) > 0.08) audioFileEl.currentTime = Math.max(0, want);
    if (perfRec.mode === "play" && audioFileEl.paused && !state.offline) audioFileEl.play().catch(() => {});
  } catch (_) {}
}

export function perfVideoTime(ch, t) {
  const at = perfSrcAt[ch];
  if (!at || at.spec.kind !== "file" || at.spec.still) return null;
  return (at.spec.in || 0) + (t - at.t) * (at.spec.speed || 1);
}

export function updatePerf(dt) {
  if (perfRec.mode === "off") return;
  perfRec.t += dt;
  if (perfRec.mode === "rec") {
    perfRec.acc += dt;
    if (perfRec.acc < 1 / PERF_HZ) return;
    perfRec.acc = 0;
    const now = perfFlat(), d = BI.takeDiff(perfLast, now);
    const fr = { t: perfRec.t, v: d || {} };
    perfNoteSources(fr);
    if (d) for (const k in d) perfLast[k] = d[k];
    if (d || fr.src) perfRec.data.push(fr);
    perfRec.len = perfRec.t;
    if (perfRec.t > 900) perfStop();
  } else {
    perfRec.acc += dt;
    if (perfLast && perfRec.acc >= 1 / PERF_HZ) {
      perfRec.acc = 0;
      const now = perfFlat();
      const d = BI.takeDiff(perfLast, now);
      if (d) {
        for (const k in d) {
          if (!perfRec.held.has(k)) perfTakeOver(k);
          perfLast[k] = d[k];
        }
      }
      if (perfRec.dub) {
        for (const k of perfRec.held) {
          const pts = perfRec.dubPts.get(k);
          if (pts) pts.push([perfRec.t, now[k]]);
        }
      }
    }
    const end = (perfRec.range && perfRec.loop) ? perfRec.range[1] : perfRec.len;
    while (perfRec.cursor < perfRec.data.length && perfRec.data[perfRec.cursor].t <= Math.min(perfRec.t, end)) {
      const f = perfRec.data[perfRec.cursor++];
      for (const k in f.v) {
        if (perfRec.held.has(k)) continue;
        perfApply(k, f.v[k]);
        if (perfLast) perfLast[k] = f.v[k];
      }
      perfFrameExtras(f);
    }
    if (perfRec.t >= end && (perfRec.cursor >= perfRec.data.length || perfRec.range)) {
      if (perfRec.loop) {
        if (perfRec.dub) {
          for (const k of [...perfRec.held]) {
            const pts = perfRec.dubPts.get(k);
            if (pts && pts.length) {
              perfRec.data = BI.takeOverdub(perfRec.data, k, pts, perfRec.dubFrom.get(k), end);
              perfChanged();
            }
            perfRec.dubPts.set(k, []);
            perfRec.dubFrom.set(k, perfRec.range ? perfRec.range[0] : 0);
          }
        }
        perfSeek(perfRec.range ? perfRec.range[0] : 0);
      } else {
        perfStop();
      }
    }
    if (!state.offline && (state.frameNo % 24) === 0) perfAudioSync(true);
    refreshUIThrottled();
  }
  refreshPerfUI();
}

export function refreshUIThrottled(now) {
  if (!now && ++uiThrottle % 6) return;
  hooks.refreshUI();
}

export function perfFmt(t) {
  return isFinite(t) ? t.toFixed(1) : "0.0";
}

export function refreshPerfUI() {
  if (typeof document === "undefined") return;
  const st = document.getElementById("perfState");
  if (!st) return;
  const m = perfRec.mode;
  const r = perfRec.range;
  st.textContent = (m === "off"
    ? (perfRec.len ? "TAKE " + perfFmt(perfRec.len) + "s" : "NO TAKE")
    : m === "rec" ? "REC " + perfFmt(perfRec.t) + "s"
      : "PLAY " + perfFmt(perfRec.t) + " / " + perfFmt(perfRec.len) + "s")
    + (r ? "  \u00b7  LOOP " + perfFmt(r[0]) + "\u2013" + perfFmt(r[1]) : "")
    + (perfRec.held.size ? "  \u00b7  " + perfRec.held.size + " HELD" : "");
  const rb = document.getElementById("perfRecBtn");
  const pb = document.getElementById("perfPlayBtn");
  const lb = document.getElementById("perfLoopBtn");
  const db = document.getElementById("perfDubBtn");
  const hb = document.getElementById("perfRelBtn");
  if (rb) rb.classList.toggle("rec-on", m === "rec");
  if (pb) pb.classList.toggle("on", m === "play");
  if (lb) lb.classList.toggle("on", perfRec.loop);
  if (db) db.classList.toggle("rec-on", perfRec.dub);
  if (hb) hb.disabled = !perfRec.held.size;
  const sc = document.getElementById("perfScrub");
  if (sc && !sc.matches(":active")) {
    sc.max = Math.max(0.01, perfRec.len);
    sc.value = perfRec.t;
  }
}

export function refreshHeldUI() {
  const uiRefs = hooks.getUiRefs();
  for (const id in uiRefs) {
    const r = uiRefs[id];
    if (!r || !r.row) continue;
    const p = P[id];
    const keys = p ? perfKeysFor(p) : [];
    r.row.classList.toggle("held", keys.some((k) => perfRec.held.has(k)));
  }
  refreshPerfUI();
}

export function refreshMarksUI() {
  if (typeof document === "undefined") return;
  const mk = document.getElementById("perfMarks");
  if (!mk) return;
  mk.innerHTML = "";
  const o0 = document.createElement("option");
  o0.value = "";
  o0.textContent = perfRec.marks.length ? "JUMP TO MARK\u2026" : "NO MARKS";
  mk.appendChild(o0);
  perfRec.marks.forEach((m, i) => {
    const o = document.createElement("option");
    o.value = i;
    o.textContent = perfFmt(m.t) + "s  " + String(m.name || ("MARK " + (i + 1))).toUpperCase().slice(0, 40);
    mk.appendChild(o);
  });
}

export function engineReset() {
  resetModEngine();
  resetAnalysisState();
  resetOsdState();
  moshReset();
  flushBuffers();
  for (const ch of CHANNELS) {
    flushChannelState(ch);
    if (SRC[ch]) SRC[ch].patClock = 0;
  }
  if (targets.fieldPrev) clearRT(targets.fieldPrev);
  if (targets.fieldOut) clearRT(targets.fieldOut);
  const gl = getGL();
  if (gl) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  state.frameNo = 0;
  state.gradeHuePhase = 0;
  if (getSyncSeed() !== null) {
    resetSyncState();
  }
  resetRuntimeRng();
}

hooks.getPerf = () => perfRec;
hooks.updatePerf = updatePerf;
hooks.perfSeek = perfSeek;
hooks.perfStop = perfStop;
hooks.perfClear = perfClear;
hooks.perfVideoTime = perfVideoTime;
hooks.perfReleaseAll = perfReleaseAll;
hooks.refreshPerfUI = refreshPerfUI;
hooks.refreshMarksUI = refreshMarksUI;
hooks.clearPerfSrcAt = clearPerfSrcAt;
hooks.engineReset = engineReset;

export function initPerfTake() {
  // Hook bindings already active at module load; nothing DOM-destructive required at boot.
}
