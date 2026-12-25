/* Patch randomization, per-section roll, and subtle mutation. */
import { CHANNELS, SECTIONS, PLIST, CLIST, MLIST } from "../core/params.js";
import { state, getBase, bumpParams } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { rollGrade } from "../gl/grade_pass.js";
import { modState } from "../audio/mod_engine.js";
import { pushHistory } from "./undo.js";

export const rndOpts = { scope: "link", keepSrc: false, keepMod: false, keepMix: false };
export const SRC_SECS = new Set(["gen", "frame"]);
const ROLL_DSTS = PLIST.filter((p) => p.sec !== "grade" && p.sec !== "guard");

export function rndTargets() {
  if (rndOpts.scope === "active") return [state.activeChan];
  if (rndOpts.scope === "all") return CHANNELS.slice();
  return state.linkChans ? CHANNELS.slice() : [state.activeChan];
}

export function rollValue(p) {
  if (p.id === "kaleido") return Math.random() < 0.78 ? 0 : 0.5 + Math.random() * 0.5;
  if (p.id === "kaleidoN") return 2 + Math.floor(Math.random() * 7);
  if (p.sec === "frame") return Math.random() < 0.7 ? p.def : p.def + (Math.random() * 2 - 1) * 0.3 * (p.max - p.min);
  if (p.id === "contour") return Math.random() < 0.6 ? 0 : Math.random() * 0.9;
  if (p.sec === "contour") return Math.random() < 0.5 ? p.def : p.min + Math.random() * (p.max - p.min);
  if (p.sec === "lab") return Math.random() < 0.6 ? p.def : p.min + Math.pow(Math.random(), 1.8) * (p.max - p.min);
  if (p.id === "mosh") return Math.random() < 0.6 ? 0 : Math.random() * 0.85;
  if (p.sec === "glitch" || p.sec === "flow") return Math.random() < 0.45 ? p.def : p.min + Math.pow(Math.random(), 1.5) * (p.max - p.min);
  if (p.id === "fbAmount") return Math.random() < 0.5 ? Math.random() * 0.5 : 0.5 + Math.random() * 0.45;
  if (p.id === "vRoll") return Math.random() < 0.75 ? 0 : (Math.random() * 2 - 1) * 0.3;
  if (p.id === "saturation") return 0.6 + Math.random() * 1.6;
  if (p.id === "contrast") return 0.8 + Math.random() * 0.7;
  if (p.id === "brightness") return (Math.random() * 2 - 1) * 0.25;
  const bias = Math.pow(Math.random(), 1.6);
  let v = p.min + bias * (p.max - p.min);
  if (p.min < 0 && Math.random() < 0.5) v = -v * 0.8;
  return Math.min(p.max, Math.max(p.min, v));
}

export function rollChannel(ch) {
  const bases = {};
  for (const p of PLIST) {
    let v = (p.sec === "crt" || p.sec === "mixer" || p.sec === "morph" || p.sec === "overlay" || p.sec === "grade" || p.sec === "guard")
      ? getBase(p.id)
      : rollValue(p);
    if (rndOpts.keepSrc && SRC_SECS.has(p.sec)) v = getBase(p.id, p.master ? undefined : ch);
    bases[p.id] = v;
  }
  return bases;
}

export function randomizeAll() {
  pushHistory();
  const targets = rndTargets();
  const perChannel = rndOpts.scope === "all";
  const shared = perChannel ? null : rollChannel(targets[0]);
  for (const ch of targets) {
    const bases = perChannel ? rollChannel(ch) : shared;
    for (const p of CLIST) state.chanBase[ch][p.id] = bases[p.id];
    if (ch === targets[0] && !rndOpts.keepMix) {
      for (const p of MLIST) if (!SRC_SECS.has(p.sec)) state.mBase[p.id] = bases[p.id];
    }
  }
  if (!rndOpts.keepMod && modState.MODSRC.length) {
    const nR = 2 + Math.floor(Math.random() * 4);
    const rts = [];
    const srcCount = Math.min(7, modState.MODSRC.length);
    for (let i = 0; i < nR; i++) {
      rts.push({
        ch: targets[Math.floor(Math.random() * targets.length)],
        src: modState.MODSRC[Math.floor(Math.random() * srcCount)].id,
        dst: ROLL_DSTS[Math.floor(Math.random() * ROLL_DSTS.length)].id,
        amt: (Math.random() * 2 - 1) * 0.55,
      });
    }
    modState.routes = modState.routes.filter((r) => targets.indexOf(r.ch || "A") < 0).concat(rts);
    for (const m of modState.mods) {
      if (m.type !== "lfo") continue;
      m.rate = Math.pow(10, -1.5 + Math.random() * 2.2);
      if (Math.random() < 0.4) m.shape = ["sine", "tri", "saw", "sqr", "snh"][Math.floor(Math.random() * 5)];
    }
  }
  if (!rndOpts.keepMix) {
    if (Math.random() < 0.35) {
      const arr = state.chainOrder.slice();
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      state.chainOrder = arr;
    }
    if (Math.random() < 0.5) state.switches.flowField = Math.floor(Math.random() * 7);
    if (Math.random() < 0.3) state.switches.flowEdge = Math.floor(Math.random() * 3);
  }
  bumpParams();
  hooks.cancelGlide();
  hooks.refreshUI();
  hooks.renderRoutes();
  hooks.refreshLfoUI();
  hooks.renderChain();
  hooks.toast(
    "Randomized " + (targets.length === 1 ? "channel " + targets[0] : targets.join("+"))
    + (rndOpts.keepSrc ? " \u00b7 source kept" : "")
    + (rndOpts.keepMod ? " \u00b7 mod kept" : "")
    + (rndOpts.keepMix ? " \u00b7 output kept" : "")
  );
}

export function randomizeSection(id) {
  if (id === "grade") {
    pushHistory();
    rollGrade(modState.morphOverride);
    bumpParams();
    hooks.cancelGlide();
    hooks.refreshUI();
    hooks.toast("Randomized GRADE");
    return;
  }
  const secParams = PLIST.filter((p) => p.sec === id);
  if (!secParams.length) return;
  pushHistory();
  const targets = rndTargets();
  const perChannel = rndOpts.scope === "all";
  for (const p of secParams) {
    if (p.master) {
      state.mBase[p.id] = rollValue(p);
      modState.morphOverride.add("M:" + p.id);
      continue;
    }
    if (perChannel) {
      for (const ch of targets) {
        state.chanBase[ch][p.id] = rollValue(p);
        modState.morphOverride.add(ch + ":" + p.id);
      }
    } else {
      const v = rollValue(p);
      for (const ch of targets) {
        state.chanBase[ch][p.id] = v;
        modState.morphOverride.add(ch + ":" + p.id);
      }
    }
  }
  bumpParams();
  hooks.cancelGlide();
  hooks.refreshUI();
  hooks.refreshToggles();
  const sec = SECTIONS.find((x) => x.id === id);
  hooks.toast("Randomized " + (sec ? sec.name : id.toUpperCase()) + (targets.length > 1 ? " \u00b7 " + targets.join("+") : ""));
}

export function mutate() {
  pushHistory();
  const targets = rndTargets();
  for (const p of CLIST) {
    if (rndOpts.keepSrc && SRC_SECS.has(p.sec)) continue;
    for (const ch of targets) {
      state.chanBase[ch][p.id] = Math.min(
        p.max,
        Math.max(p.min, state.chanBase[ch][p.id] + (Math.random() * 2 - 1) * 0.09 * (p.max - p.min))
      );
    }
  }
  if (!rndOpts.keepMod) {
    for (const r of modState.routes) {
      r.amt = Math.min(1, Math.max(-1, r.amt + (Math.random() * 2 - 1) * 0.15));
    }
  }
  bumpParams();
  hooks.refreshUI();
  hooks.renderRoutes();
}

hooks.randomizeAll = randomizeAll;
hooks.randomizeSection = randomizeSection;
