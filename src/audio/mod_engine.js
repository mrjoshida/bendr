/* Modulation engine: LFOs, envelopes, macros, routes, tempo/tap, bends, morph, and applyParams(). */
import { CHANNELS, P, PLIST, CLIST, MLIST } from "../core/params.js";
import { runtimeRandom } from "../core/prng.js";
import { state, paramsRevision } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { guardApplyParams } from "../gl/grade_pass.js";
import { audioState, audioBands } from "./engine.js";
import { stemsState } from "./stems.js";

export const LFOKEYS = ["lfo1", "lfo2", "lfo3", "lfo4", "lfo5", "lfo6", "lfo7", "lfo8"];
export const LFO_DEFAULTS = [
  { rate: 0.3, shape: "sine" }, { rate: 1.7, shape: "snh" },
  { rate: 0.07, shape: "tri" }, { rate: 5.5, shape: "sine" },
  { rate: 0.017, shape: "tri" }, { rate: 0.9, shape: "saw" },
  { rate: 3.1, shape: "sqr" }, { rate: 0.13, shape: "drift" },
];
export const FIXED_SRC = [
  { id: "chaos", name: "CHAOS" }, { id: "drift", name: "DRIFT" }, { id: "spike", name: "SPIKE" },
  { id: "bass", name: "AUD BASS" }, { id: "mid", name: "AUD MID" }, { id: "high", name: "AUD HIGH" },
  { id: "motion", name: "VID MOTION" }, { id: "bright", name: "VID BRIGHT" }, { id: "cut", name: "VID CUT" },
];
export const ENV_TRIGS = [
  ["manual", "MANUAL"], ["pad:sync", "PAD SYNC"], ["pad:roll", "PAD ROLL"],
  ["pad:rainbow", "PAD RAINBOW"], ["pad:drop", "PAD DROPOUT"], ["pad:melt", "PAD MELT"],
  ["pad:kill", "PAD V-HOLD"], ["aud:bass", "AUDIO BASS HIT"], ["aud:mid", "AUDIO MID HIT"],
  ["aud:high", "AUDIO HIGH HIT"], ["cut", "SCENE CUT"], ["tempo", "EVERY BEAT"],
  ["tempo2", "EVERY 2 BEATS"], ["tempo4", "EVERY BAR"],
];
export const ENV_MODES = [["once", "ONE SHOT"], ["gate", "GATE"], ["loop", "LOOP"]];
export const LFO_SHAPES = ["sine", "tri", "saw", "ramp", "sqr", "pulse", "snh", "exp", "sine2", "drift"];
export const SYNC_DIVS = [
  ["0", "FREE"],
  ["512", "\u00f7512 \u00b7 128 BAR"], ["256", "\u00f7256 \u00b7 64 BAR"],
  ["128", "\u00f7128 \u00b7 32 BAR"], ["64", "\u00f764 \u00b7 16 BAR"],
  ["32", "\u00f732 \u00b7 8 BAR"], ["16", "\u00f716 \u00b7 4 BAR"], ["12", "\u00f712 \u00b7 3 BAR"],
  ["8", "\u00f78 \u00b7 2 BAR"], ["6", "\u00f76 \u00b7 1.5 BAR"], ["4", "\u00f74 \u00b7 1 BAR"],
  ["3", "1/2 DOT"], ["2.6667", "1 BAR TRIP"], ["2", "1/2"],
  ["1.5", "1/4 DOT"], ["1.3333", "1/2 TRIP"], ["1", "1/4"], ["0.75", "1/8 DOT"],
  ["0.6667", "1/4 TRIP"], ["0.5", "1/8"], ["0.3333", "1/8 TRIP"], ["0.25", "1/16"],
  ["0.1667", "1/16 TRIP"], ["0.125", "1/32"], ["0.0833", "1/32 TRIP"],
  ["0.0625", "1/64"], ["0.0417", "1/64 TRIP"], ["0.03125", "1/128"],
];
export const ROUTE_CURVES = ["LIN", "EXP", "LOG", "S", "STEP"];
export const STRIP_PARAMS = new Set(["abMix", "cdMix", "busMix"]);
export const SEC_NEUTRAL = {
  crt: { scanlines: 0, aperture: 0, curvature: 0, cornerRound: 0, vignette: 0, bloomRad: 0.4 },
};
export const BENDS = {
  sync: { tear: 1.0, hWobble: 0.85, jitter: 0.8 },
  roll: { vRoll: 0.55, humBar: 0.7 },
  rainbow: { colorize: 0.95, colorBands: 2.2, lumaHue: 0.35, saturation: 1.9, glow: 0.5 },
  drop: { dropout: 1.0, tracking: 0.85, signalNoise: 0.4 },
  melt: { fbAmount: 0.955, fbZoom: 0.35, fbHue: 0.22 },
  kill: { vRoll: -0.9, tear: 0.7, tearSize: 0.9, brightness: -0.15 },
};
export const MODHIST_N = 140;

const CIDS = CLIST.map((p) => p.id);
const MIDS = MLIST.map((p) => p.id);

export const modState = {
  mods: [],
  modSeq: 0,
  MODSRC: [],
  modVal: {},
  modHist: {},
  routes: [],
  bendMix: { sync: 0, roll: 0, rainbow: 0, drop: 0, melt: 0, kill: 0 },
  bendHeld: { sync: false, roll: false, rainbow: false, drop: false, melt: false, kill: false },
  morphA: null,
  morphB: null,
  morphOverride: new Set(),
  extClockAt: -1e9,
  clockEma: 0,
  isGliding: () => false,
};

let beatPhase = 0, beatCount = 0;
const tapTimes = [];
const chaosState = { cur: 0, target: 0, timer: 0 };
let spikeV = 0;
let curSynced = -1;
const curTouched = new Set();

export function envTrigList() {
  return ENV_TRIGS.concat(
    audioState.audioTaps.map((t) => ["aud:" + t.id, t.name.toUpperCase() + " HIT"]),
    stemsState.stems.map((st) => ["aud:" + st.id, st.name.toUpperCase() + " HIT"])
  );
}

export function mkLfo(o) {
  return Object.assign({
    id: "lfo" + (++modState.modSeq) + "x",
    type: "lfo",
    name: "LFO " + modState.modSeq,
    rate: 0.4, shape: "sine", phase: runtimeRandom(), snh: 0, sync: 0,
  }, o || {});
}

export function mkEnv(o) {
  return Object.assign({
    id: "env" + (++modState.modSeq),
    type: "env",
    name: "ENV " + modState.modSeq,
    a: 0.02, d: 0.5, trig: "pad:sync", mode: "once",
    level: 0, stage: "d", gate: false, prevGate: false, avg: 0, beat: 0, manual: false,
  }, o || {});
}

export function mkMacro(o) {
  return Object.assign({
    id: "mac" + (++modState.modSeq),
    type: "macro",
    name: "MACRO " + modState.modSeq,
    val: 0,
  }, o || {});
}

export function defaultMods() {
  modState.modSeq = 8;
  return LFOKEYS.map((k, i) => ({
    id: k, type: "lfo", name: "LFO " + (i + 1),
    rate: LFO_DEFAULTS[i].rate, shape: LFO_DEFAULTS[i].shape,
    phase: runtimeRandom(), snh: 0, sync: 0,
  }));
}

export function modById(id) {
  return modState.mods.find((m) => m.id === id);
}

export const lfoState = new Proxy({}, {
  get(_, k) { return modById(k) || { rate: 0, shape: "sine", phase: 0, sync: 0 }; },
  has(_, k) { return !!modById(k); },
});

export function rebuildMODSRC() {
  modState.MODSRC.length = 0;
  for (const m of modState.mods) modState.MODSRC.push({ id: m.id, name: m.name, type: m.type });
  for (const t of audioState.audioTaps) modState.MODSRC.push({ id: t.id, name: t.name, type: "audtap" });
  for (const st of stemsState.stems) modState.MODSRC.push({ id: st.id, name: st.name, type: "stem" });
  for (const f of FIXED_SRC) modState.MODSRC.push({ id: f.id, name: f.name, type: "fixed" });
  for (const m of modState.MODSRC) {
    if (modState.modVal[m.id] === undefined) modState.modVal[m.id] = 0;
    if (!modState.modHist[m.id]) modState.modHist[m.id] = { buf: new Float32Array(MODHIST_N), w: 0 };
  }
}

export function pushModHistory() {
  for (const id in modState.modHist) {
    const h = modState.modHist[id];
    h.buf[h.w] = modState.modVal[id] || 0;
    h.w = (h.w + 1) % MODHIST_N;
  }
}

function advanceBeat(dt) {
  beatPhase += dt * (state.bpm / 60);
  if (beatPhase >= 1) {
    beatPhase -= Math.floor(beatPhase);
    beatCount = (beatCount + 1) % 4;
    const led = typeof document !== "undefined" ? document.getElementById("beatLed") : null;
    if (led) {
      led.classList.remove("hit", "bar");
      void led.offsetWidth;
      led.classList.add(beatCount === 0 ? "bar" : "hit");
    }
  }
}

export function updateTempoUI() {
  if (typeof document === "undefined") return;
  const el = document.getElementById("bpmVal");
  if (el && document.activeElement !== el) el.value = state.bpm.toFixed(1);
  const ex = document.getElementById("bpmExt");
  if (ex) ex.textContent = (performance.now() - modState.extClockAt < 2000) ? "EXT" : "";
}

export function tapTempo() {
  beatPhase = 0;
  beatCount = 3;
  const now = performance.now();
  if (tapTimes.length && now - tapTimes[tapTimes.length - 1] > 2200) tapTimes.length = 0;
  tapTimes.push(now);
  if (tapTimes.length >= 2) {
    const ds = [];
    for (let i = 1; i < tapTimes.length; i++) ds.push(tapTimes[i] - tapTimes[i - 1]);
    const avg = ds.slice(-6).reduce((a, b) => a + b, 0) / Math.min(ds.length, 6);
    state.bpm = Math.min(300, Math.max(30, 60000 / avg));
    updateTempoUI();
  }
  if (tapTimes.length > 8) tapTimes.shift();
}

export function setTempo(v, fromField) {
  if (!isFinite(v)) return false;
  state.bpm = Math.min(300, Math.max(30, v));
  tapTimes.length = 0;
  if (!fromField) updateTempoUI();
  return true;
}

export function initTempoField() {
  const el = document.getElementById("bpmVal");
  if (!el) return;
  let held = "120.0";
  el.addEventListener("focus", () => { held = el.value; el.select(); });
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { commit(); el.blur(); return; }
    if (e.key === "Escape") { el.value = held; el.blur(); return; }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const step = e.shiftKey ? 0.1 : 1;
      const cur = parseFloat(el.value);
      if (setTempo((isFinite(cur) ? cur : state.bpm) + (e.key === "ArrowUp" ? step : -step))) {
        el.value = state.bpm.toFixed(1);
      }
      return;
    }
    e.stopPropagation();
  });
  el.addEventListener("blur", commit);
  function commit() {
    const v = parseFloat(el.value.replace(/[^0-9.\-]/g, ""));
    if (!setTempo(v, true)) { el.value = state.bpm.toFixed(1); return; }
    el.value = state.bpm.toFixed(1);
    held = el.value;
  }
}

export function lfoOut(st, dt) {
  st.phase = (st.phase + st.rate * dt) % 1;
  const ph = st.phase;
  switch (st.shape) {
    case "sine": return Math.sin(ph * Math.PI * 2);
    case "tri": return 1 - 4 * Math.abs(ph - 0.5);
    case "saw": return ph * 2 - 1;
    case "sqr": return ph < 0.5 ? 1 : -1;
    case "snh":
      if (st.phase < st.rate * dt || st.lastPh > ph) { st.snh = runtimeRandom() * 2 - 1; }
      st.lastPh = ph;
      return st.snh;
    case "exp": return Math.exp(-ph * 4) * 2 - 1;
    case "ramp": return 1 - ph * 2;
    case "pulse": return ph < 0.15 ? 1 : -1;
    case "sine2": return Math.sin(ph * Math.PI * 4);
    case "drift":
      st.d = (st.d || 0) * 0.97 + (runtimeRandom() * 2 - 1) * 0.03;
      return Math.max(-1, Math.min(1, st.d * 6));
  }
  return 0;
}

export function shapeMod(v, curve) {
  if (!curve) return v;
  const sg = v < 0 ? -1 : 1, u = Math.min(1, Math.abs(v));
  if (curve === 1) return sg * u * u;
  if (curve === 2) return sg * Math.sqrt(u);
  if (curve === 3) return sg * u * u * (3 - 2 * u);
  return sg * Math.round(u * 4) / 4;
}

function envFired(m, dt) {
  if (m.trig === "manual") {
    if (m.manual) { m.manual = false; m.gate = true; return true; }
    m.gate = false; return false;
  }
  if (m.trig.indexOf("pad:") === 0) {
    const on = !!modState.bendHeld[m.trig.slice(4)];
    const fired = on && !m.prevGate;
    m.prevGate = on; m.gate = on;
    return fired;
  }
  if (m.trig === "cut") {
    const on = (modState.modVal.cut || 0) > 0.45;
    const fired = on && !m.prevGate;
    m.prevGate = on; m.gate = on;
    return fired;
  }
  if (m.trig.indexOf("aud:") === 0) {
    const v = modState.modVal[m.trig.slice(4)] || 0;
    m.avg = m.avg * 0.92 + v * 0.08;
    const on = v > m.avg * 1.45 + 0.05;
    const fired = on && !m.prevGate;
    m.prevGate = on; m.gate = on;
    return fired;
  }
  if (m.trig.indexOf("tempo") === 0) {
    const every = m.trig === "tempo4" ? 4 : m.trig === "tempo2" ? 2 : 1;
    m.beat = (m.beat || 0) + dt * (state.bpm / 60);
    if (m.beat >= every) { m.beat -= every; m.gate = true; return true; }
    m.gate = false;
    return false;
  }
  return false;
}

export function updateMod(dt, t) {
  advanceBeat(dt);
  for (const m of modState.mods) {
    if (m.type === "lfo") {
      if (m.sync > 0) m.rate = (state.bpm / 60) / m.sync;
      modState.modVal[m.id] = lfoOut(m, dt);
    } else if (m.type === "env") {
      if (envFired(m, dt)) m.stage = "a";
      if (m.stage === "a") {
        m.level = Math.min(1, m.level + dt / Math.max(0.005, m.a));
        if (m.level >= 1) m.stage = "d";
      } else if (!(m.mode === "gate" && m.gate)) {
        m.level *= Math.exp(-dt / Math.max(0.02, m.d));
        if (m.mode === "loop" && m.level < 0.02) m.stage = "a";
      }
      modState.modVal[m.id] = m.level;
    } else {
      modState.modVal[m.id] = m.val;
    }
  }
  chaosState.timer -= dt;
  if (chaosState.timer <= 0) {
    chaosState.target = runtimeRandom() * 2 - 1;
    chaosState.timer = 0.12 + runtimeRandom() * 0.5;
  }
  chaosState.cur += (chaosState.target - chaosState.cur) * Math.min(1, dt * 7);
  modState.modVal.chaos = chaosState.cur;
  modState.modVal.drift = 0.55 * Math.sin(t * 0.31) + 0.3 * Math.sin(t * 0.113 + 1.7) + 0.15 * Math.sin(t * 0.53 + 4.1);
  if (runtimeRandom() < dt * 1.6) spikeV = 0.7 + runtimeRandom() * 0.3;
  spikeV *= Math.exp(-dt * 9);
  modState.modVal.spike = spikeV;
  modState.modVal.bass = audioBands.bass;
  modState.modVal.mid = audioBands.mid;
  modState.modVal.high = audioBands.high;
}

export function morphModExtra() {
  let v = 0;
  for (const r of modState.routes) {
    if (r.dst === "morph") v += r.amt * (P.morph.max - P.morph.min) * (modState.modVal[r.src] || 0);
  }
  return v;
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

function syncAllCur() {
  for (const ch of CHANNELS) {
    const cb = state.chanBase[ch], cc = state.chanCur[ch];
    for (let i = 0; i < CIDS.length; i++) cc[CIDS[i]] = cb[CIDS[i]];
  }
  for (let i = 0; i < MIDS.length; i++) state.mCur[MIDS[i]] = state.mBase[MIDS[i]];
}

export function applyParams(dt) {
  const morphing = !!(modState.morphA && modState.morphB);
  const rev = paramsRevision();
  const full = curSynced !== rev || morphing || modState.isGliding() || (state.frameNo % 30) === 0;
  if (full) {
    syncAllCur();
    curSynced = rev;
    curTouched.clear();
  } else {
    for (const k of curTouched) {
      const ci = k.indexOf(":");
      const ch = k.slice(0, ci), id = k.slice(ci + 1);
      if (ch === "M") state.mCur[id] = state.mBase[id];
      else state.chanCur[ch][id] = state.chanBase[ch][id];
    }
    curTouched.clear();
  }

  if (modState.morphA && modState.morphB) {
    const m = Math.min(1, Math.max(0, state.mBase.morph + morphModExtra()));
    for (const ch of CHANNELS) {
      const a = modState.morphA.chan && modState.morphA.chan[ch];
      const b = modState.morphB.chan && modState.morphB.chan[ch];
      if (!a || !b) continue;
      for (const p of CLIST) {
        if (modState.morphOverride.has(ch + ":" + p.id)) continue;
        if (a[p.id] !== undefined && b[p.id] !== undefined) state.chanCur[ch][p.id] = a[p.id] + (b[p.id] - a[p.id]) * m;
      }
    }
    if (modState.morphA.master && modState.morphB.master) {
      for (const p of MLIST) {
        if (p.id === "morph" || modState.morphOverride.has("M:" + p.id)) continue;
        const av = modState.morphA.master[p.id], bv = modState.morphB.master[p.id];
        if (av !== undefined && bv !== undefined) state.mCur[p.id] = av + (bv - av) * m;
      }
    }
  }

  for (const r of modState.routes) {
    const p = P[r.dst];
    if (!p) continue;
    let mv = modState.modVal[r.src] || 0;
    if (r.ac) {
      const f = 0.4 + (r.acHz || 0.5) * 12;
      if (r.acS === undefined) r.acS = mv;
      r.acS += (mv - r.acS) * Math.min(1, dt * f);
      mv = mv - r.acS;
    } else if (r.acS !== undefined) {
      r.acS = undefined;
    }
    if (r.inv) mv = -mv;
    mv = shapeMod(mv, r.curve || 0);
    const d = (p.max - p.min) * (r.amt * mv + (r.off || 0));
    if (p.master) {
      state.mCur[p.id] += d;
      curTouched.add("M:" + p.id);
    } else {
      const rc = r.ch || "A";
      if (rc === "AB") {
        for (const ch of CHANNELS) { state.chanCur[ch][p.id] += d; curTouched.add(ch + ":" + p.id); }
      } else {
        state.chanCur[rc][p.id] += d;
        curTouched.add(rc + ":" + p.id);
      }
    }
  }

  const bendTargets = state.linkChans ? CHANNELS : [state.activeChan];
  for (const b in modState.bendMix) {
    const target = modState.bendHeld[b] ? 1 : 0;
    modState.bendMix[b] += (target - modState.bendMix[b]) * Math.min(1, dt * (target ? 24 : 7));
    if (modState.bendMix[b] > 0.002) {
      for (const pid in BENDS[b]) {
        const p = P[pid];
        if (!p) continue;
        if (p.master) {
          state.mCur[pid] = state.mCur[pid] + (BENDS[b][pid] - state.mCur[pid]) * modState.bendMix[b];
          curTouched.add("M:" + pid);
        } else {
          for (const ch of bendTargets) {
            state.chanCur[ch][pid] = state.chanCur[ch][pid] + (BENDS[b][pid] - state.chanCur[ch][pid]) * modState.bendMix[b];
            curTouched.add(ch + ":" + pid);
          }
        }
      }
    }
  }

  if (state.secBypassOn) {
    for (const p of PLIST) {
      if (!state.secBypass[p.sec]) continue;
      if (STRIP_PARAMS.has(p.id)) continue;
      const nz = SEC_NEUTRAL[p.sec];
      const v = (nz && nz[p.id] !== undefined) ? nz[p.id] : p.def;
      if (p.master) { state.mCur[p.id] = v; curTouched.add("M:" + p.id); }
      else for (const ch of CHANNELS) { state.chanCur[ch][p.id] = v; curTouched.add(ch + ":" + p.id); }
    }
  }

  if (full || morphing) {
    for (const ch of CHANNELS) {
      const cc = state.chanCur[ch];
      for (const p of CLIST) cc[p.id] = Math.min(p.max, Math.max(p.min, cc[p.id]));
    }
    for (const p of MLIST) state.mCur[p.id] = Math.min(p.max, Math.max(p.min, state.mCur[p.id]));
  } else {
    for (const k of curTouched) {
      const ci = k.indexOf(":");
      const ch = k.slice(0, ci), id = k.slice(ci + 1), p = P[id];
      if (!p) continue;
      if (ch === "M") state.mCur[id] = Math.min(p.max, Math.max(p.min, state.mCur[id]));
      else state.chanCur[ch][id] = Math.min(p.max, Math.max(p.min, state.chanCur[ch][id]));
    }
  }

  if (!state.secBypass.guard) guardApplyParams(curTouched);
}

export function resetModEngine() {
  beatPhase = 0;
  beatCount = 0;
  chaosState.cur = 0;
  chaosState.target = 0;
  chaosState.timer = 0;
  spikeV = 0;
  for (const m of modState.mods) {
    if (m.type === "lfo") { m.phase = 0; m.snh = 0; m.lastPh = 0; m.d = 0; }
    else if (m.type === "env") { m.level = 0; m.stage = "d"; m.prevGate = false; m.gate = false; m.avg = 0; m.beat = 0; }
  }
  for (const r of modState.routes) r.acS = undefined;
  for (const k in modState.modVal) modState.modVal[k] = 0;
}

export function initModEngine() {
  modState.mods = defaultMods();
  rebuildMODSRC();
  hooks.updateMod = updateMod;
  hooks.pushModHistory = pushModHistory;
  hooks.applyParams = applyParams;
  hooks.updateTempoUI = updateTempoUI;
  hooks.rebuildMODSRC = rebuildMODSRC;
  hooks.getMod = () => modState;
}
