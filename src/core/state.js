/* Centralized mutable runtime state for BENDR.
   Replaces scattered top-level `let` bindings and `eval()` state restoration. */
import { CHANNELS, P, CLIST, MLIST } from "./params.js";
import { CHAIN_STAGES, CLI_DISCRETE_SPECS, defaultSwitches, parseDiscreteValue } from "./discrete.js";
import BI from "../interchange/index.js";

export const BUSPAIR = { A: "B", B: "A", C: "D", D: "C" };
export const SNAP_N = 8;

let _paramsRev = 1;
export function bumpParams() { _paramsRev++; }
export function paramsRevision() { return _paramsRev; }

function createChanMap() {
  const base = {}, cur = {};
  for (const ch of CHANNELS) {
    base[ch] = {};
    cur[ch] = {};
    for (const p of CLIST) {
      base[ch][p.id] = p.def;
      cur[ch][p.id] = p.def;
    }
  }
  return { base, cur };
}

function createMasterMap() {
  const base = {}, cur = {};
  for (const p of MLIST) {
    base[p.id] = p.def;
    cur[p.id] = p.def;
  }
  return { base, cur };
}

export function createInitialState() {
  const ch = createChanMap();
  const m = createMasterMap();
  const genMode = {};
  for (const c of CHANNELS) genMode[c] = { shape: 0, wave: 0, col: 1 };
  return {
    chanBase: ch.base,
    chanCur: ch.cur,
    mBase: m.base,
    mCur: m.cur,
    switches: defaultSwitches(),
    activeChan: "A",
    linkChans: false,
    copyDest: "B",
    copyMode: "all",
    chainOrder: CHAIN_STAGES.slice(),
    stageEnabled: { sig: true, col: true, glitch: true, lab: true, flow: true, scan: true, dct: true, tdisp: true },
    secBypass: {},
    secBypassOn: false,
    genMode,
    multiView: false,
    bypass: 0,
    offline: false,
    floatRT: false,
    workingSpace: "srgb8",
    hdrBoost: 0,
    linearOdt: true,
    frameNo: 0,
    osdCounter: 0,
    osdLast: "",
    vrollpos: { A: 0, B: 0, C: 0, D: 0 },
    humpos: { A: 0, B: 0, C: 0, D: 0 },
    procAR: 16 / 9,
    procRes: 1080,
    procW: 1920,
    procH: 1080,
    gradePalette: [],
    gradeHuePhase: 0,
    gradeLast: null,
    frameGuard: BI.guardDefault("free"),
    frameGuardCh: {},
    engineRate: 0,
    rateAcc: 0,
    perfModeOn: false,
    isTouch: false,
    recLocked: false,
    dockTab: "mix",
    ctxLost: false,
    liveList: "A",
    liveNow: { A: true, B: false, C: false, D: false },
    patchDirty: 0,
    patchExt: null,
    bpm: 120,
    audioMode: "off",
    midiMap: {},
    snapSlots: Array(8).fill(null),
    snapGlide: 0.6,
    outTrack: null,
    recorder: null,
  };
}

export const state = createInitialState();

export function getBase(id, ch) {
  const p = P[id];
  return p.master ? state.mBase[id] : state.chanBase[ch || state.activeChan][id];
}

export function setBase(id, v, ch) {
  const p = P[id];
  if (!p) return;
  v = Math.min(p.max, Math.max(p.min, v));
  bumpParams();
  if (p.master) { state.mBase[id] = v; return; }
  if (ch) { state.chanBase[ch][id] = v; return; }
  if (state.linkChans) { for (const c of CHANNELS) state.chanBase[c][id] = v; }
  else state.chanBase[state.activeChan][id] = v;
}

export function getCur(id, ch) {
  const p = P[id];
  return p.master ? state.mCur[id] : state.chanCur[ch || state.activeChan][id];
}

export function snapshotAll() {
  const st = { chan: {}, master: {} };
  for (const ch of CHANNELS) {
    st.chan[ch] = {};
    for (const p of CLIST) st.chan[ch][p.id] = state.chanBase[ch][p.id];
  }
  for (const p of MLIST) st.master[p.id] = state.mBase[p.id];
  return st;
}

export function copyChannel(from, to, mode, copySourceFn) {
  if (from === to) return;
  for (const p of CLIST) state.chanBase[to][p.id] = state.chanBase[from][p.id];
  if ((mode || state.copyMode) === "all" && typeof copySourceFn === "function") copySourceFn(from, to);
  bumpParams();
}

export function swapChannels(a, b) {
  if (a === b) return;
  for (const p of CLIST) {
    const t = state.chanBase[a][p.id];
    state.chanBase[a][p.id] = state.chanBase[b][p.id];
    state.chanBase[b][p.id] = t;
  }
  bumpParams();
}

export function resetSwitchDefaults() {
  Object.assign(state.switches, defaultSwitches());
  bumpParams();
}

export function getDiscreteSwitch(key) {
  const sw = state.switches;
  switch (key) {
    case "busSrc1A": return sw.busSrc.b1[0];
    case "busSrc1B": return sw.busSrc.b1[1];
    case "busSrc2A": return sw.busSrc.b2[0];
    case "busSrc2B": return sw.busSrc.b2[1];
    case "laySrc1": return sw.laySrc[0];
    case "laySrc2": return sw.laySrc[1];
    case "laySrc3": return sw.laySrc[2];
    case "laySrc4": return sw.laySrc[3];
    case "layBlend1": return sw.layBlend[0];
    case "layBlend2": return sw.layBlend[1];
    case "layBlend3": return sw.layBlend[2];
    case "layBlend4": return sw.layBlend[3];
    case "layKeyMode1": return sw.layKeyMode[0];
    case "layKeyMode2": return sw.layKeyMode[1];
    case "layKeyMode3": return sw.layKeyMode[2];
    case "layKeyMode4": return sw.layKeyMode[3];
    case "wipeInv": return sw.wipeInv ? 1 : 0;
    case "wipeInv2": return sw.wipeInv2 ? 1 : 0;
    case "wipeInvM": return sw.wipeInvM ? 1 : 0;
    default: return sw[key];
  }
}

export function setDiscreteSwitch(key, rawVal, fromCliString = false) {
  const v = Object.prototype.hasOwnProperty.call(CLI_DISCRETE_SPECS, key)
    ? parseDiscreteValue(key, rawVal, fromCliString)
    : rawVal;
  const sw = state.switches;
  switch (key) {
    case "busSrc1A": sw.busSrc.b1[0] = v; break;
    case "busSrc1B": sw.busSrc.b1[1] = v; break;
    case "busSrc2A": sw.busSrc.b2[0] = v; break;
    case "busSrc2B": sw.busSrc.b2[1] = v; break;
    case "laySrc1": sw.laySrc[0] = v; break;
    case "laySrc2": sw.laySrc[1] = v; break;
    case "laySrc3": sw.laySrc[2] = v; break;
    case "laySrc4": sw.laySrc[3] = v; break;
    case "layBlend1": sw.layBlend[0] = v; break;
    case "layBlend2": sw.layBlend[1] = v; break;
    case "layBlend3": sw.layBlend[2] = v; break;
    case "layBlend4": sw.layBlend[3] = v; break;
    case "layKeyMode1": sw.layKeyMode[0] = v; break;
    case "layKeyMode2": sw.layKeyMode[1] = v; break;
    case "layKeyMode3": sw.layKeyMode[2] = v; break;
    case "layKeyMode4": sw.layKeyMode[3] = v; break;
    case "wipeInv": sw.wipeInv = !!v; break;
    case "wipeInv2": sw.wipeInv2 = !!v; break;
    case "wipeInvM": sw.wipeInvM = !!v; break;
    default: sw[key] = v; break;
  }
  bumpParams();
  return v;
}
