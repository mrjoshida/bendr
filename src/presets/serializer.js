/* Patch v5 serialization, zero-eval restoration, built-in & user presets, and save/load helpers. */
import BI from "../interchange/index.js";
import { BENDR_VERSION } from "../core/version.js";
import { CHANNELS, CLIST, MLIST } from "../core/params.js";
import { runtimeRandom } from "../core/prng.js";
import { CHAIN_STAGES, RESTORE_SWITCH_KEYS, defaultSwitches } from "../core/discrete.js";
import { state, setBase, bumpParams, BUSPAIR, SNAP_N, snapshotAll } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { resetGradeGuard, gradeGuardState, applyGradeGuardState } from "../gl/grade_pass.js";
import { audioCfg, audioState, mkAudTap } from "../audio/engine.js";
import { stemsState } from "../audio/stems.js";
import { modState, LFOKEYS, defaultMods, lfoState, modById } from "../audio/mod_engine.js";
import { TXT_PARAM } from "../sources/text.js";
import { mediaInUse, mediaGet, mediaRefOf, mediaSettle, mediaMissing, getMediaWanted, setMediaWanted } from "../sources/media_bin.js";
import { currentSourceSpec } from "../sources/manager.js";
import { PRESETS } from "./builtins.js";
import { pushHistory, armGesture, undo, redo } from "./undo.js";

export let userPresets = [];

export function stamp() {
  const d = new Date();
  return d.getFullYear() + ""
    + String(d.getMonth() + 1).padStart(2, "0")
    + String(d.getDate()).padStart(2, "0") + "-"
    + String(d.getHours()).padStart(2, "0")
    + String(d.getMinutes()).padStart(2, "0")
    + String(d.getSeconds()).padStart(2, "0");
}

export function dl(url, name) {
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function trimState(st) {
  const out = JSON.parse(JSON.stringify(st));
  out.chan = {};
  for (const ch of CHANNELS) {
    const o = {};
    for (const p of CLIST) if (Math.abs(st.chan[ch][p.id] - p.def) > 1e-9) o[p.id] = st.chan[ch][p.id];
    if (Object.keys(o).length) out.chan[ch] = o;
  }
  if (!Object.keys(out.chan).length) out.chan = { A: {} };
  out.master = {};
  for (const p of MLIST) if (Math.abs(st.master[p.id] - p.def) > 1e-9) out.master[p.id] = st.master[p.id];
  return out;
}

export function resetGlobals() {
  Object.assign(state.switches, defaultSwitches());
  /* FRAME/MELD default (3) for new patches/presets; legacy pre-melt patches restore 0 in restoreState. */
  state.switches.meltMode = state.switches.meltMode2 = state.switches.meltModeM = 3;
  state.workingSpace = "srgb8";
  state.hdrBoost = 0;
  state.linkChans = false;
  for (const k in state.secBypass) delete state.secBypass[k];
  state.secBypassOn = false;
  state.chainOrder = CHAIN_STAGES.slice();
  state.stageEnabled = { sig: true, col: true, glitch: true, lab: true, flow: true, scan: true, dct: true, tdisp: true };
  hooks.refreshLayerUI();
  for (const ch of CHANNELS) state.genMode[ch] = { shape: 0, wave: 0, col: 1 };
  state.copyDest = BUSPAIR[state.activeChan];
  resetGradeGuard();
  if (typeof document !== "undefined") {
    const lb = document.getElementById("btnLinkChans");
    if (lb) lb.classList.remove("on");
  }
  bumpParams();
}

export function applyState(bases, rts, extra, chOnly) {
  hooks.cancelGlide();
  const targets = chOnly ? [chOnly] : (state.linkChans ? CHANNELS : [state.activeChan]);
  for (const p of CLIST) {
    const v = (bases[p.id] !== undefined) ? bases[p.id] : p.def;
    for (const ch of targets) state.chanBase[ch][p.id] = v;
  }
  for (const p of MLIST) {
    if (!extra || !extra.keepMaster) state.mBase[p.id] = (bases[p.id] !== undefined) ? bases[p.id] : p.def;
  }
  if ((!extra || !extra.keepMaster) && bases.codecRate === undefined && bases.moshRate !== undefined && bases.moshAmt !== undefined) {
    state.mBase.codecRate = bases.moshRate;
  }
  modState.routes = (rts || []).map((r) => ({ ch: state.activeChan, ...r }));
  if (extra) {
    for (const k of LFOKEYS) {
      if (extra[k]) Object.assign(lfoState[k], extra[k]);
    }
    if (extra.audioCfg) {
      for (const k of ["bass", "mid", "high"]) {
        if (extra.audioCfg[k]) Object.assign(audioCfg[k], extra.audioCfg[k]);
      }
      if (extra.audioCfg.response !== undefined) audioCfg.response = extra.audioCfg.response;
    }
    if (extra.fbTrailMode !== undefined) state.switches.fbTrailMode = extra.fbTrailMode;
  }
  bumpParams();
  hooks.refreshUI();
  hooks.renderRoutes();
  hooks.refreshLfoUI();
  hooks.refreshAudioUI();
}

export function captureState() {
  const snap = snapshotAll();
  const sw = state.switches;
  const SRC = hooks.getSources();
  const perfRec = hooks.getPerf();
  const st = {
    chan: snap.chan,
    master: snap.master,
    routes: modState.routes.map((r) => ({ ...r })),
    audioCfg: JSON.parse(JSON.stringify(audioCfg)),
    fbTrailMode: sw.fbTrailMode,
    rescanMode: sw.rescanMode,
    keyChroma: sw.keyChroma,
    showKeyMatte: sw.showKeyMatte,
    mixMode: sw.mixMode,
    edgeMode: sw.edgeMode,
    wipeInv: sw.wipeInv,
    activeChan: state.activeChan,
    linkChans: state.linkChans,
    mixMode2: sw.mixMode2,
    wipeInv2: sw.wipeInv2,
    mixModeM: sw.mixModeM,
    wipeInvM: sw.wipeInvM,
    meltMode: sw.meltMode,
    meltMode2: sw.meltMode2,
    meltModeM: sw.meltModeM,
    mixBlend: sw.mixBlend,
    mixBlend2: sw.mixBlend2,
    mixBlendM: sw.mixBlendM,
    mixKey: sw.mixKey,
    mixKey2: sw.mixKey2,
    mixKeyM: sw.mixKeyM,
    fbWrap: sw.fbWrap,
    fbMirror: sw.fbMirror,
    fbBlend: sw.fbBlend,
    fbNL: sw.fbNL,
    fbInvert: sw.fbInvert,
    fbFlip: sw.fbFlip,
    fbTap: sw.fbTap,
    outModel: sw.outModel,
    osdMode: sw.osdMode,
    osdDate: sw.osdDate,
    fieldSrc: sw.fieldSrc,
    flowField: sw.flowField,
    flowEdge: sw.flowEdge,
    scanRevH: sw.scanRevH,
    scanRevV: sw.scanRevV,
    syncLatch: sw.syncLatch,
    fbNoServo: sw.fbNoServo,
    ilMode: sw.ilMode,
    ilOrder: sw.ilOrder,
    moshRecycle: sw.moshRecycle,
    chainOrder: state.chainOrder.slice(),
    stageEnabled: { ...state.stageEnabled },
    secBypass: { ...state.secBypass },
    busSrc: { b1: sw.busSrc.b1.slice(), b2: sw.busSrc.b2.slice() },
    mixTopo: sw.mixTopo,
    laySrc: sw.laySrc.slice(),
    layBlend: sw.layBlend.slice(),
    layKeyMode: sw.layKeyMode.slice(),
    genMode: JSON.parse(JSON.stringify(state.genMode)),
    srcMode: (() => {
      const o = {};
      if (!SRC) return o;
      for (const ch of CHANNELS) {
        if (!SRC[ch]) continue;
        const m = SRC[ch].mode;
        if (m === "pattern" || m === "synth" || m === "text" || m === "feed" || m === "glsl") {
          o[ch] = {
            mode: m,
            pattern: SRC[ch].pattern,
            feed: SRC[ch].feed,
            glsl: SRC[ch].glsl,
            glslF0: SRC[ch].glslF0,
            glslF2: SRC[ch].glslF2,
          };
        }
      }
      return o;
    })(),
    srcText: (() => {
      const o = {};
      if (!SRC) return o;
      for (const ch of CHANNELS) if (SRC[ch]) o[ch] = { ...SRC[ch].text };
      return o;
    })(),
  };
  st.mods = JSON.parse(JSON.stringify(modState.mods));
  st.audioTaps = audioState.audioTaps.map((t) => ({
    id: t.id, name: t.name, chan: t.chan, lo: t.lo, hi: t.hi, gain: t.gain, resp: t.resp,
  }));
  st.midiMap = { ...state.midiMap };
  st.stems = stemsState.stems.map((x) => ({ id: x.id, name: x.name, level: x.level }));
  st.stemLoop = stemsState.stemLoop;
  st.stemResp = stemsState.stemResp;
  st.procAR = state.procAR;
  st.procRes = state.procRes;
  if (state.workingSpace && state.workingSpace !== "srgb8") st.workingSpace = state.workingSpace;
  if (state.hdrBoost > 0) st.hdrBoost = state.hdrBoost;
  Object.assign(st, gradeGuardState());
  const sf = {};
  if (SRC) {
    for (const ch of CHANNELS) {
      if (SRC[ch] && SRC[ch].mode === "file" && (SRC[ch].mediaId || SRC[ch].name)) {
        sf[ch] = currentSourceSpec(ch);
      }
    }
  }
  if (Object.keys(sf).length) st.srcFile = sf;
  Object.defineProperty(st, "_take", {
    enumerable: false,
    configurable: true,
    writable: true,
    value: {
      data: perfRec.data,
      len: perfRec.len,
      sources: perfRec.sources,
      marks: perfRec.marks,
      range: perfRec.range,
      orig: perfRec.orig,
      audio: perfRec.audio,
    },
  });
  return st;
}

export function serializePatch(opts) {
  opts = opts || {};
  const perfRec = hooks.getPerf();
  const st = captureState();
  delete st._take;
  const out = Object.assign({ app: "bendr", v: 5, bendr: BENDR_VERSION }, st);
  out.snapSlots = state.snapSlots.map((x) => (x ? JSON.parse(JSON.stringify(x)) : null));
  out.snapGlide = state.snapGlide;
  if (opts.take !== false && perfRec && perfRec.data && perfRec.data.length) {
    out.perfTake = perfRec.data;
    out.perfLen = perfRec.len;
    out.perfV = 2;
    if (perfRec.sources && perfRec.sources.length) out.perfSources = perfRec.sources;
    if (perfRec.marks && perfRec.marks.length) out.perfMarks = perfRec.marks;
    if (perfRec.range) out.perfLoop = { a: perfRec.range[0], b: perfRec.range[1], on: !!perfRec.loop };
    if (perfRec.audio) out.perfAudio = perfRec.audio;
    if (perfRec.orig && opts.orig !== false && perfRec.orig !== perfRec.data) out.perfOrig = perfRec.orig;
  }
  const used = mediaInUse();
  const refs = [];
  for (const id of used) {
    const e = mediaGet(id);
    if (e) refs.push(mediaRefOf(e));
  }
  for (const r of getMediaWanted()) {
    if (!refs.some((x) => x.id === r.id) && used.has(r.id)) refs.push(r);
  }
  if (refs.length) out.media = refs;
  if (state.patchExt) out.ext = JSON.parse(JSON.stringify(state.patchExt));
  return JSON.parse(JSON.stringify(out));
}

export function loadTakeFromPatch(st) {
  const perfRec = hooks.getPerf();
  if (!perfRec) return;
  if (perfRec.mode !== "off") hooks.perfStop();
  perfRec.data = BI.takeNormalize(st.perfTake);
  perfRec.len = BI.takeLength(perfRec.data, st.perfLen);
  perfRec.v = BI.takeVersion(st);
  perfRec.sources = (Array.isArray(st.perfSources) ? st.perfSources : []).map((x) => BI.sourceNormalize(x));
  perfRec.marks = (Array.isArray(st.perfMarks) ? st.perfMarks : [])
    .filter((m) => m && isFinite(+m.t))
    .map((m) => ({ t: +m.t, name: String(m.name || "") }))
    .sort((a, b) => a.t - b.t);
  const lp = st.perfLoop;
  perfRec.range = (lp && isFinite(+lp.a) && isFinite(+lp.b) && +lp.b > +lp.a) ? [+lp.a, +lp.b] : null;
  if (lp && lp.on !== undefined) perfRec.loop = !!lp.on;
  perfRec.audio = (st.perfAudio && typeof st.perfAudio === "object")
    ? { media: String(st.perfAudio.media || ""), offset: +st.perfAudio.offset || 0, name: String(st.perfAudio.name || "") }
    : null;
  perfRec.orig = Array.isArray(st.perfOrig) ? BI.takeNormalize(st.perfOrig) : BI.clone(perfRec.data);
  if (perfRec.held) perfRec.held.clear();
  if (perfRec.dubPts) perfRec.dubPts.clear();
  if (perfRec.dubFrom) perfRec.dubFrom.clear();
  perfRec.t = 0;
  perfRec.cursor = 0;
  perfRec.rev = (perfRec.rev || 0) + 1;
  hooks.clearPerfSrcAt();
  hooks.refreshMarksUI();
}

export function migrateMixMode(st) {
  if (st.mixBlend !== undefined) return;
  const un = (v) => {
    v = v || 0;
    if (v <= 12) return { mode: v, blend: 0, key: 0 };
    if (v === 13) return { mode: 0, blend: 0, key: 1 };
    if (v === 14) return { mode: 0, blend: 0, key: 3 };
    return { mode: 0, blend: [1, 3, 4, 5, 2][v - 15] || 0, key: 0 };
  };
  const a = un(st.mixMode), b = un(st.mixMode2), c = un(st.mixModeM);
  st.mixMode = a.mode; st.mixBlend = a.blend; st.mixKey = a.key;
  st.mixMode2 = b.mode; st.mixBlend2 = b.blend; st.mixKey2 = b.key;
  st.mixModeM = c.mode; st.mixBlendM = c.blend; st.mixKeyM = c.key;
}

export function applyExtras(extra) {
  if (extra.mods && extra.mods.length) {
    modState.mods = JSON.parse(JSON.stringify(extra.mods));
    for (const m of modState.mods) {
      if (m.type === "lfo" && m.phase === undefined) m.phase = runtimeRandom();
      if (m.type === "env") { m.level = m.level || 0; m.stage = "d"; m.prevGate = false; }
    }
    let hi = modState.mods.length;
    for (const m of modState.mods) {
      const n = parseInt(String(m.id).replace(/^\D+/, ""), 10);
      if (n > hi) hi = n;
    }
    modState.modSeq = Math.max(modState.modSeq, hi);
    hooks.rebuildMODSRC();
    hooks.buildModPage();
  } else {
    for (const k of LFOKEYS) {
      const m = modById(k);
      if (m && extra[k]) Object.assign(m, extra[k]);
    }
  }
  if (extra.audioCfg) {
    for (const k of ["bass", "mid", "high"]) {
      if (extra.audioCfg[k]) Object.assign(audioCfg[k], extra.audioCfg[k]);
    }
    if (extra.audioCfg.response !== undefined) audioCfg.response = extra.audioCfg.response;
  }
  if (extra.procAR !== undefined || extra.procRes !== undefined) {
    const wantRes = extra.procRes !== undefined ? extra.procRes : state.procRes;
    const wantAR = extra.procAR !== undefined ? extra.procAR : state.procAR;
    if (wantAR !== state.procAR || wantRes !== state.procRes) {
      if (hooks.setProcRes(wantRes, wantAR)) {
        if (typeof document !== "undefined") {
          const rs = document.getElementById("selRes");
          if (rs) rs.value = String(state.procRes);
          const asp = document.getElementById("selAspect");
          if (asp) asp.value = String(state.procAR);
        }
        hooks.sizeCanvas();
      }
    }
  }
  if (extra.audioTaps) {
    for (const id in audioState.audNodes) {
      try { audioState.audNodes[id].an.disconnect(); } catch (_) {}
      delete audioState.audNodes[id];
    }
    audioState.audioTaps = extra.audioTaps.map((t) => mkAudTap({ ...t }));
    let hiT = audioState.audioTaps.length;
    for (const t of audioState.audioTaps) {
      const n = parseInt(String(t.id).replace(/^\D+/, ""), 10);
      if (n > hiT) hiT = n;
    }
    audioState.audTapSeq = Math.max(audioState.audTapSeq, hiT);
    hooks.wireTaps();
    hooks.rebuildMODSRC();
    hooks.buildAudTapList();
    hooks.buildModPage();
  }
  if (extra.midiMap) {
    for (const k in state.midiMap) delete state.midiMap[k];
    Object.assign(state.midiMap, extra.midiMap);
    hooks.renderMidiMap();
    hooks.markMappedLabels();
  }
  if (extra.stems) {
    const same = stemsState.stems.length === extra.stems.length
      && stemsState.stems.every((x, i) => x.id === extra.stems[i].id);
    if (same) {
      extra.stems.forEach((x, i) => {
        stemsState.stems[i].level = (x.level === undefined) ? 1 : x.level;
        if (stemsState.stems[i].lv) stemsState.stems[i].lv.gain.value = stemsState.stems[i].level;
      });
      if (extra.stemLoop !== undefined) stemsState.stemLoop = extra.stemLoop;
      if (extra.stemResp !== undefined) stemsState.stemResp = extra.stemResp;
      hooks.buildStemList();
      hooks.refreshStemUI();
    } else {
      hooks.stemsClear();
      stemsState.stems = extra.stems.map((x) => ({
        id: x.id,
        name: x.name,
        level: (x.level === undefined ? 1 : x.level),
        buf: null, missing: true, val: 0, raw: 0, peak: 0.05, avg: 0.02, hit: 0,
        src: null, lv: null, an: null, data: null,
      }));
      let hiS = stemsState.stems.length;
      for (const x of stemsState.stems) {
        const n = parseInt(String(x.id).replace(/^\D+/, ""), 10);
        if (n > hiS) hiS = n;
      }
      stemsState.stemSeq = Math.max(stemsState.stemSeq, hiS);
      if (extra.stemLoop !== undefined) stemsState.stemLoop = extra.stemLoop;
      if (extra.stemResp !== undefined) stemsState.stemResp = extra.stemResp;
      stemsState.stemDur = 0;
      stemsState.stemPlaying = false;
      stemsState.stemStartOff = 0;
      hooks.rebuildMODSRC();
      hooks.buildStemList();
      hooks.refreshStemUI();
      hooks.buildModPage();
    }
  }
  if (extra.fbTrailMode !== undefined) state.switches.fbTrailMode = extra.fbTrailMode;
}

export function restoreState(st) {
  migrateMixMode(st);
  hooks.cancelGlide();
  resetGlobals();
  if (st.workingSpace === "linear16f") {
    state.workingSpace = "linear16f";
    hooks.enableFloat16();
  }
  if (Number.isFinite(+st.hdrBoost) && +st.hdrBoost > 0) {
    state.hdrBoost = +st.hdrBoost;
  }
  const sw = state.switches;
  if (st.rescanMode !== undefined) sw.rescanMode = st.rescanMode;
  if (st.chainOrder && st.chainOrder.length >= 4) {
    const seen = st.chainOrder.filter((k) => CHAIN_STAGES.indexOf(k) >= 0);
    state.chainOrder = seen.concat(CHAIN_STAGES.filter((k) => seen.indexOf(k) < 0));
  }
  if (st.stageEnabled) state.stageEnabled = { ...state.stageEnabled, ...st.stageEnabled };
  if (st.wipeInv !== undefined) sw.wipeInv = st.wipeInv;
  if (st.wipeInv2 !== undefined) sw.wipeInv2 = st.wipeInv2;
  if (st.wipeInvM !== undefined) sw.wipeInvM = st.wipeInvM;
  for (const k of RESTORE_SWITCH_KEYS) {
    if (st[k] !== undefined) sw[k] = st[k];
  }
  /* Legacy pre-melt patches meant EDGE (0), not FRAME/MELD (3). */
  if (st.meltMode === undefined) { sw.meltMode = sw.meltMode2 = sw.meltModeM = 0; }
  for (const k in state.secBypass) delete state.secBypass[k];
  if (st.secBypass) Object.assign(state.secBypass, st.secBypass);
  state.secBypassOn = Object.keys(state.secBypass).some((k) => state.secBypass[k]);
  if (st.fbInvert !== undefined) sw.fbInvert = st.fbInvert;
  if (st.linkChans !== undefined) {
    state.linkChans = st.linkChans;
    if (typeof document !== "undefined") {
      const lb = document.getElementById("btnLinkChans");
      if (lb) lb.classList.toggle("on", state.linkChans);
    }
  }
  if (st.keyChroma !== undefined) sw.keyChroma = st.keyChroma;
  if (st.mixMode !== undefined) sw.mixMode = st.mixMode;
  if (st.edgeMode !== undefined) sw.edgeMode = st.edgeMode;
  if (st.showKeyMatte !== undefined) sw.showKeyMatte = st.showKeyMatte;

  if (st.chan) {
    for (const ch of CHANNELS) for (const p of CLIST) state.chanBase[ch][p.id] = p.def;
    for (const p of MLIST) state.mBase[p.id] = p.def;
    for (const ch of CHANNELS) {
      if (st.chan[ch]) {
        for (const p of CLIST) {
          if (st.chan[ch][p.id] !== undefined) state.chanBase[ch][p.id] = st.chan[ch][p.id];
        }
      }
    }
    if (st.master) {
      for (const p of MLIST) {
        if (st.master[p.id] !== undefined) state.mBase[p.id] = st.master[p.id];
      }
      if (st.master.codecRate === undefined && st.master.moshRate !== undefined) {
        state.mBase.codecRate = st.master.moshRate;
      }
    }
    modState.routes = (st.routes || []).map((r) => ({ ch: "A", ...r }));
    if (st.mods || st.lfo1 || st.audioCfg || st.audioTaps || st.stems || st.midiMap || st.procAR !== undefined || st.procRes !== undefined) applyExtras(st);
    hooks.refreshUI();
    hooks.renderRoutes();
    hooks.refreshLfoUI();
    hooks.refreshAudioUI();
  } else {
    applyState(st.bases || {}, st.routes || [], st);
  }

  const SRC = hooks.getSources();
  if (st.srcText && SRC) {
    for (const ch of CHANNELS) {
      const t = st.srcText[ch];
      if (!t || !SRC[ch]) continue;
      Object.assign(SRC[ch].text, t);
      const had = st.chan && st.chan[ch];
      for (const k in TXT_PARAM) {
        if (t[k] !== undefined && !(had && had[TXT_PARAM[k]] !== undefined)) setBase(TXT_PARAM[k], t[k], ch);
      }
    }
    hooks.refreshUI();
  }

  if (st.busSrc) {
    if (st.busSrc.b1) sw.busSrc.b1 = st.busSrc.b1.slice();
    if (st.busSrc.b2) sw.busSrc.b2 = st.busSrc.b2.slice();
    hooks.refreshBusUI();
  }
  sw.mixTopo = (st.mixTopo === undefined) ? 0 : st.mixTopo;
  if (st.laySrc) sw.laySrc = st.laySrc.slice();
  if (st.layBlend) sw.layBlend = st.layBlend.slice();
  if (st.layKeyMode) sw.layKeyMode = st.layKeyMode.slice();
  hooks.refreshLayerUI();

  if (st.genMode) {
    for (const ch of CHANNELS) if (st.genMode[ch]) state.genMode[ch] = { ...st.genMode[ch] };
  }
  if (st.srcMode && SRC) {
    for (const ch of CHANNELS) {
      const m = st.srcMode[ch];
      if (!m || !SRC[ch] || SRC[ch].mode === "file" || SRC[ch].mode === "cam" || SRC[ch].mode === "raw") continue;
      SRC[ch].mode = m.mode;
      SRC[ch].name = m.mode;
      if (m.pattern) SRC[ch].pattern = m.pattern;
      if (m.feed) SRC[ch].feed = m.feed;
      if (m.glsl !== undefined) {
        SRC[ch].glsl = m.glsl;
        SRC[ch].glslF0 = m.glslF0 || "none";
        SRC[ch].glslF2 = m.glslF2 || "none";
        SRC[ch].glslProg = null;
        SRC[ch].glslErr = "";
      }
    }
  }
  hooks.syncChanInputUI();

  if (st.snapSlots) {
    for (let i = 0; i < SNAP_N; i++) {
      const slot = st.snapSlots[i] || null;
      if (slot && slot.master && slot.master.codecRate === undefined && slot.master.moshRate !== undefined) {
        slot.master.codecRate = slot.master.moshRate;
        delete slot.master.moshRate;
      }
      state.snapSlots[i] = slot;
    }
  }
  if (st.snapGlide !== undefined) state.snapGlide = st.snapGlide;

  const perfRec = hooks.getPerf();
  if (st.perfTake) {
    loadTakeFromPatch(st);
  } else if (st._take && perfRec) {
    if (perfRec.mode === "rec") hooks.perfStop();
    Object.assign(perfRec, st._take);
    perfRec.rev = (perfRec.rev || 0) + 1;
    if (perfRec.held) perfRec.held.clear();
    if (perfRec.dubPts) perfRec.dubPts.clear();
    if (perfRec.dubFrom) perfRec.dubFrom.clear();
    hooks.refreshMarksUI();
  }

  applyGradeGuardState(st);

  if (st.srcFile && SRC) {
    for (const ch of CHANNELS) {
      const spec = st.srcFile[ch];
      if (!spec || !SRC[ch]) continue;
      if (SRC[ch].mode === "file" && SRC[ch].mediaId === spec.media) continue;
      hooks.applySourceSpec(ch, spec, { quiet: true });
    }
  }

  hooks.refreshSnapUI();
  hooks.refreshPerfUI();
  if (st.activeChan) hooks.setActiveChan(st.activeChan);
  bumpParams();
  hooks.refreshToggles();
  hooks.renderChain();
}

export function loadPatch(st) {
  setMediaWanted(BI.patchMedia(st).refs);
  state.patchExt = (st.ext && typeof st.ext === "object") ? JSON.parse(JSON.stringify(st.ext)) : null;
  if (!st.perfTake && !st._take) {
    hooks.perfStop();
    hooks.perfClear();
  }
  restoreState(st);
  hooks.renderMediaPanel();
}

export function loadPreset(i) {
  const pr = PRESETS[i];
  if (!pr) return;
  pushHistory();
  hooks.cancelGlide();
  const selPreset = typeof document !== "undefined" ? document.getElementById("selPreset") : null;
  if (pr[1] && pr[1].chan) {
    restoreState(JSON.parse(JSON.stringify(pr[1])));
    if (selPreset) selPreset.value = String(i);
    hooks.toast("Preset: " + pr[0]);
    return;
  }
  resetGlobals();
  applyState(pr[1], pr[2]);
  const sw = state.switches;
  const tg = pr[3];
  sw.flowField = (tg && tg.ff) || 0;
  sw.flowEdge = (tg && tg.fe) || 0;
  if (tg) {
    sw.fbWrap = tg.wrap || 0;
    sw.fbMirror = tg.mir || 0;
    sw.fbBlend = tg.blend || 0;
    sw.fbNL = tg.nl || 0;
    sw.fbInvert = !!tg.inv;
    sw.fbFlip = tg.flip || 0;
    if (tg.model !== undefined) sw.outModel = tg.model;
    if (tg.il !== undefined) sw.ilMode = tg.il;
    if (tg.ilo !== undefined) sw.ilOrder = !!tg.ilo;
    if (tg.recycle !== undefined) sw.moshRecycle = !!tg.recycle;
    if (tg.mixBlend !== undefined) sw.mixBlend = tg.mixBlend;
    if (tg.key !== undefined) sw.mixKey = tg.key;
    if (tg.gm) {
      const tgt = state.linkChans ? CHANNELS : [state.activeChan];
      for (const ch of tgt) state.genMode[ch] = { ...tg.gm };
    }
    if (tg.src) {
      const SRC = hooks.getSources();
      const tgt = state.linkChans ? CHANNELS : [state.activeChan];
      if (SRC) {
        for (const ch of tgt) {
          SRC[ch].mode = tg.src;
          SRC[ch].name = tg.src;
        }
      }
      hooks.syncChanInputUI();
    }
  }
  bumpParams();
  hooks.refreshToggles();
  if (selPreset) selPreset.value = String(i);
  hooks.toast("Preset: " + pr[0] + " \u2192 channel " + (state.linkChans ? "A+B" : state.activeChan));
}

export function initPatch() {
  pushHistory();
  hooks.cancelGlide();
  const perfRec = hooks.getPerf();
  if (perfRec && perfRec.mode !== "off") hooks.perfStop();
  resetGlobals();
  state.osdCounter = 0;
  state.osdLast = "";
  state.multiView = false;
  for (const ch of CHANNELS) for (const p of CLIST) state.chanBase[ch][p.id] = p.def;
  for (const p of MLIST) state.mBase[p.id] = p.def;
  for (const ch of CHANNELS) hooks.setTransport("play", ch);
  modState.morphOverride.clear();
  modState.morphA = null;
  modState.morphB = null;
  if (typeof document !== "undefined") {
    for (const el of ["morphBtnA", "morphBtnB"]) {
      const b = document.getElementById(el);
      if (b) b.classList.remove("on");
    }
  }
  modState.mods = defaultMods();
  hooks.rebuildMODSRC();
  hooks.buildModPage();
  hooks.renderRoutes();
  Object.assign(audioCfg.bass, { lo: 30, hi: 150, gain: 1 });
  Object.assign(audioCfg.mid, { lo: 300, hi: 2200, gain: 1 });
  Object.assign(audioCfg.high, { lo: 4000, hi: 11000, gain: 1 });
  audioCfg.response = 0.5;
  applyState({}, []);
  hooks.refreshToggles();
  hooks.renderChain();
  if (typeof document !== "undefined") {
    const selPreset = document.getElementById("selPreset");
    if (selPreset) selPreset.value = "0";
  }
  hooks.toast("Init patch — everything back to defaults (Z to undo)");
}

export function loadStateFile(f) {
  return f.text().then((txt) => {
    try {
      const s = JSON.parse(txt);
      if (!s || typeof s !== "object" || (s.app !== "bendr" && !s.chan && !s.bases)) {
        hooks.toast("That .json is not a BENDR patch", true);
        return;
      }
      pushHistory();
      loadPatch(s);
      const miss = mediaMissing();
      hooks.toast(
        "State loaded: " + f.name + (miss.length
          ? "  \u00b7  " + miss.length + " file" + (miss.length === 1 ? "" : "s") + " to relink: drop " + (miss.length === 1 ? "it" : "them") + " on the window"
          : ""),
        !!miss.length
      );
    } catch (e) {
      console.error(e);
      hooks.toast("Couldn't load that file: " + e.message, true);
    }
  });
}

function loadUserPresets() {
  try {
    userPresets = JSON.parse(localStorage.getItem("bendr.presets") || "[]") || [];
  } catch (_) {
    userPresets = [];
  }
}

function saveUserPresets() {
  try {
    localStorage.setItem("bendr.presets", JSON.stringify(userPresets));
  } catch (_) {
    hooks.toast("Could not save — this browser's storage is full or blocked", true);
  }
}

export function rebuildPresetList() {
  const selPreset = document.getElementById("selPreset");
  if (!selPreset) return;
  const keep = selPreset.value;
  selPreset.innerHTML = "";
  const fams = new Map();
  PRESETS.forEach((p, i) => {
    const dot = p[0].indexOf(" \u00b7 ");
    const fam = dot > 0 ? p[0].slice(0, dot) : "GENERAL";
    if (!fams.has(fam)) {
      const g = document.createElement("optgroup");
      g.label = fam;
      fams.set(fam, g);
      selPreset.appendChild(g);
    }
    const o = document.createElement("option");
    o.value = String(i);
    o.textContent = (i + 1) + " \u00b7 " + (dot > 0 ? p[0].slice(dot + 3) : p[0]);
    fams.get(fam).appendChild(o);
  });
  if (userPresets.length) {
    const g2 = document.createElement("optgroup");
    g2.label = "SAVED";
    userPresets.forEach((p, i) => {
      const o = document.createElement("option");
      o.value = "u" + i;
      o.textContent = "\u2605 " + p.name;
      g2.appendChild(o);
    });
    selPreset.appendChild(g2);
  }
  if (keep) selPreset.value = keep;
}

/* Register serializer & undo hooks so lower layers / unit tests can call them without circular imports. */
hooks.captureState = captureState;
hooks.serializePatch = serializePatch;
hooks.restoreState = restoreState;
hooks.applyExtras = applyExtras;
hooks.loadPreset = loadPreset;
hooks.resetGlobals = resetGlobals;
hooks.pushHistory = pushHistory;
hooks.armGesture = armGesture;
hooks.undo = undo;
hooks.redo = redo;
hooks.loadStateFile = loadStateFile;

export function initPresets() {
  loadUserPresets();
  rebuildPresetList();

  const selPreset = document.getElementById("selPreset");
  if (selPreset) {
    selPreset.onchange = () => {
      const v = selPreset.value;
      if (v.charAt(0) === "u") {
        const up = userPresets[+v.slice(1)];
        if (up) {
          pushHistory();
          restoreState(JSON.parse(JSON.stringify(up.state)));
          selPreset.value = v;
          hooks.toast("Preset: " + up.name);
        }
      } else {
        loadPreset(+v);
      }
    };
  }

  const btnPresetSave = document.getElementById("btnPresetSave");
  if (btnPresetSave) {
    btnPresetSave.onclick = () => {
      const suggested = "PATCH " + (userPresets.length + 1);
      const name = (prompt("Name this preset", suggested) || "").trim();
      if (!name) return;
      const existing = userPresets.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
      const cs = captureState();
      delete cs._take;
      delete cs.srcFile;
      const entry = { name, state: trimState(cs) };
      if (existing >= 0) userPresets[existing] = entry;
      else userPresets.push(entry);
      saveUserPresets();
      rebuildPresetList();
      if (selPreset) selPreset.value = "u" + (existing >= 0 ? existing : userPresets.length - 1);
      hooks.toast("Saved preset \u201c" + name + "\u201d \u2014 it is in the list under SAVED");
    };
  }

  const btnPresetDel = document.getElementById("btnPresetDel");
  if (btnPresetDel) {
    btnPresetDel.onclick = () => {
      const v = selPreset ? selPreset.value : "";
      if (v.charAt(0) !== "u") {
        hooks.toast("Pick one of your own saved presets to delete", true);
        return;
      }
      const i = +v.slice(1), up = userPresets[i];
      if (!up) return;
      userPresets.splice(i, 1);
      saveUserPresets();
      rebuildPresetList();
      if (selPreset) selPreset.value = "0";
      hooks.toast("Deleted \u201c" + up.name + "\u201d");
    };
  }

  const btnUndo = document.getElementById("btnUndo");
  if (btnUndo) btnUndo.onclick = undo;

  const btnInit = document.getElementById("btnInit");
  if (btnInit) btnInit.onclick = initPatch;

  const btnSave = document.getElementById("btnSave");
  if (btnSave) {
    btnSave.onclick = async () => {
      try { await mediaSettle(); } catch (_) {}
      const st = serializePatch();
      const blob = new Blob([JSON.stringify(st, null, 1)], { type: "application/json" });
      dl(URL.createObjectURL(blob), "bendr-" + stamp() + ".json");
      hooks.toast("State saved");
    };
  }

  const btnLoad = document.getElementById("btnLoad");
  if (btnLoad) {
    btnLoad.onclick = () => {
      const fileIn = document.getElementById("fileIn");
      if (fileIn) {
        fileIn.accept = ".json";
        fileIn.click();
      }
    };
  }
}
