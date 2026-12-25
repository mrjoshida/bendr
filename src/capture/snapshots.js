/* 8-slot performance snapshot bank with smoothstep glide and zero-eval switch recall. */
import { CHANNELS, P, CLIST, MLIST } from "../core/params.js";
import { state, bumpParams, SNAP_N, snapshotAll } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { modState, mkLfo } from "../audio/mod_engine.js";
import { pushHistory } from "../presets/undo.js";

const SNAP_INT_KEYS = [
  "mixMode", "mixMode2", "mixModeM", "mixBlend", "mixBlend2", "mixBlendM",
  "mixKey", "mixKey2", "mixKeyM", "osdMode", "osdDate", "fbWrap", "fbMirror", "fbBlend", "fbNL",
  "edgeMode", "fieldSrc", "flowField", "flowEdge", "outModel",
];
const SNAP_BOOL_KEYS = [
  "wipeInv", "wipeInv2", "wipeInvM", "fbInvert", "fbTrailMode", "rescanMode", "keyChroma",
];

let snapStoreArm = false;
let glideFrom = null;
let glideTo = null;
let glideT = 0;
let glideLen = 0;

export function getSnapStoreArm() { return snapStoreArm; }
export function setSnapStoreArm(v) { snapStoreArm = !!v; }
export function isGliding() { return !!glideTo; }

export function snapCapture() {
  const st = snapshotAll();
  const sw = state.switches;
  const g = {
    b1: sw.busSrc.b1.slice(),
    b2: sw.busSrc.b2.slice(),
    mixTopo: sw.mixTopo,
    lsrc: sw.laySrc.slice(),
    lbl: sw.layBlend.slice(),
    lky: sw.layKeyMode.slice(),
  };
  for (const k of SNAP_INT_KEYS) g[k] = sw[k];
  for (const k of SNAP_BOOL_KEYS) g[k] = sw[k];
  return {
    chan: st.chan,
    master: st.master,
    g,
    chain: state.chainOrder.slice(),
    stages: { ...state.stageEnabled },
  };
}

export function applySnapValues(to, m, from) {
  for (const ch of CHANNELS) {
    const t = to.chan && to.chan[ch];
    if (!t) continue;
    const f = from && from.chan && from.chan[ch];
    for (const p of CLIST) {
      if (t[p.id] === undefined) continue;
      const a = (f && f[p.id] !== undefined) ? f[p.id] : state.chanBase[ch][p.id];
      state.chanBase[ch][p.id] = a + (t[p.id] - a) * m;
    }
  }
  if (to.master) {
    for (const p of MLIST) {
      let tv = to.master[p.id];
      if (tv === undefined && p.id === "codecRate" && to.master.moshRate !== undefined) tv = to.master.moshRate;
      if (tv === undefined) continue;
      const fm = from && from.master;
      let fv = fm ? fm[p.id] : undefined;
      if (fv === undefined && p.id === "codecRate" && fm && fm.moshRate !== undefined) fv = fm.moshRate;
      const a = (fv !== undefined) ? fv : state.mBase[p.id];
      state.mBase[p.id] = a + (tv - a) * m;
    }
  }
  bumpParams();
}

export function snapStore(i) {
  state.snapSlots[i] = snapCapture();
  refreshSnapUI();
  hooks.toast("Snapshot " + (i + 1) + " stored");
}

export function snapRecall(i) {
  const st = state.snapSlots[i];
  if (!st) {
    hooks.toast("Snapshot " + (i + 1) + " is empty — arm STORE and click it", true);
    return;
  }
  pushHistory();
  const sw = state.switches;
  const g = st.g || {};
  if (g.b1) sw.busSrc.b1 = g.b1.slice();
  if (g.b2) sw.busSrc.b2 = g.b2.slice();
  if (g.lsrc) sw.laySrc = g.lsrc.slice();
  if (g.lbl) sw.layBlend = g.lbl.slice();
  if (g.lky) sw.layKeyMode = g.lky.slice();
  if (g.mixTopo !== undefined) sw.mixTopo = g.mixTopo;
  hooks.refreshLayerUI();
  for (const k of SNAP_INT_KEYS) {
    if (g[k] !== undefined) sw[k] = g[k];
  }
  for (const k of SNAP_BOOL_KEYS) {
    if (g[k] !== undefined) sw[k] = g[k];
  }
  if (st.chain) state.chainOrder = st.chain.slice();
  if (st.stages) state.stageEnabled = { ...state.stageEnabled, ...st.stages };
  if (state.snapGlide < 0.02) {
    applySnapValues(st, 1, null);
    glideFrom = glideTo = null;
  } else {
    glideFrom = snapCapture();
    glideTo = st;
    glideT = 0;
    glideLen = state.snapGlide;
  }
  modState.morphOverride.clear();
  bumpParams();
  hooks.refreshUI();
  hooks.refreshToggles();
  hooks.renderChain();
  refreshSnapUI();
  hooks.refreshBusUI();
  hooks.toast("Snapshot " + (i + 1) + (state.snapGlide >= 0.02 ? " — gliding over " + state.snapGlide.toFixed(1) + "s" : ""));
}

export function cancelGlide() {
  glideFrom = glideTo = null;
}

export function updateGlide(dt) {
  if (!glideTo) return;
  glideT = Math.min(1, glideT + dt / Math.max(0.02, glideLen));
  const m = glideT * glideT * (3 - 2 * glideT);
  applySnapValues(glideTo, m, glideFrom);
  if (glideT >= 1) {
    glideFrom = glideTo = null;
    hooks.refreshUI();
  }
}

export function refreshSnapUI() {
  if (typeof document === "undefined") return;
  for (let i = 0; i < SNAP_N; i++) {
    const b = document.getElementById("snap" + i);
    if (b) b.classList.toggle("full", !!state.snapSlots[i]);
  }
  const sb = document.getElementById("snapStoreBtn");
  if (sb) sb.classList.toggle("on", snapStoreArm);
}

hooks.snapCapture = snapCapture;
hooks.cancelGlide = cancelGlide;
hooks.updateGlide = updateGlide;
hooks.refreshSnapUI = refreshSnapUI;
modState.isGliding = isGliding;

export function initSnapshots() {
  hooks.animateParam = function (pid) {
    const m = mkLfo({ rate: 0.25, shape: "sine" });
    modState.mods.push(m);
    hooks.rebuildMODSRC();
    hooks.buildModPage();
    hooks.addRoute(m.id, pid);
    hooks.toast(m.name + " \u2192 " + P[pid].name + " \u2014 shape it on the MOD tab");
  };
  hooks.snapHit = (i) => {
    if (snapStoreArm) {
      snapStore(i);
      snapStoreArm = false;
    } else {
      snapRecall(i);
    }
    refreshSnapUI();
  };
}
