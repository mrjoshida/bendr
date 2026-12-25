/* WebMIDI CC learn, MIDI Auto-Map with LRU eviction, note bend pads, clock sync, and map file I/O. */
import { BENDR_VERSION } from "../core/version.js";
import { P } from "../core/params.js";
import { state, setBase } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { audioState, mkAudTap } from "../audio/engine.js";
import { stemsState } from "../audio/stems.js";
import { modState } from "../audio/mod_engine.js";
import { stamp, dl } from "../presets/serializer.js";
import { pushHistory } from "../presets/undo.js";

let midiReady = false;
let midiLearnMode = false;
let midiLearnTarget = null;

let autoMapMode = false;
let autoMapPool = [];
let autoMapPoolIdx = 0;
let autoMapCandidates = {};
let autoMapActivity = {};
const autoMapLocked = new Set();
const AUTO_CONFIRM = 3;

export const AUTO_GROUPS = [
  ["fbAmount", "fbZoom", "fbRotate", "fbHue"],
  ["hue", "saturation", "contrast", "negative"],
  ["pixelSort", "blockShift", "bitCrush", "slitscan"],
  ["mosh", "melt", "swirl", "moshAmt"],
  ["scanAmt", "scanLines", "scanHue", "colorize"],
  ["hWobble", "tear", "vRoll", "tracking", "dropout"],
  ["abMix", "edgeAmt", "rgbSep", "fbDrive"],
];

const NOTE_BENDS = { 36: "sync", 37: "roll", 38: "rainbow", 39: "drop", 40: "melt", 41: "kill" };

export function isMidiLearnMode() { return midiLearnMode; }
export function getMidiLearnTarget() { return midiLearnTarget; }
export function isAutoMapMode() { return autoMapMode; }

export function buildAutoPool() {
  const bound = new Set(Object.values(state.midiMap));
  const flat = AUTO_GROUPS.flat().filter((id) => P[id] && !bound.has(id));
  for (let i = flat.length - 1; i > 0; i--) {
    const j = Math.random() * (i + 1) | 0;
    [flat[i], flat[j]] = [flat[j], flat[i]];
  }
  return flat;
}

export function markMappedLabels() {
  const uiRefs = hooks.getUiRefs();
  const mapped = new Set(Object.values(state.midiMap));
  for (const id in uiRefs) {
    const r = uiRefs[id];
    if (r && r.label) r.label.classList.toggle("mapped", mapped.has(id));
  }
}

export function mapPayload() {
  return {
    kind: "bendr-map",
    version: BENDR_VERSION,
    saved: new Date().toISOString(),
    midiMap: { ...state.midiMap },
    routes: modState.routes.map((r) => ({ ...r })),
    mods: JSON.parse(JSON.stringify(modState.mods)),
    audioTaps: audioState.audioTaps.map((t) => ({
      id: t.id, name: t.name, chan: t.chan, lo: t.lo, hi: t.hi, gain: t.gain, resp: t.resp,
    })),
    stems: stemsState.stems.map((x) => ({ id: x.id, name: x.name, level: x.level })),
  };
}

export function saveMapFile() {
  const n = Object.keys(state.midiMap).length, r = modState.routes.length;
  if (!n && !r) { hooks.toast("Nothing mapped or patched yet", true); return; }
  const blob = new Blob([JSON.stringify(mapPayload(), null, 1)], { type: "application/json" });
  dl(URL.createObjectURL(blob), "bendr-map-" + stamp() + ".json");
  hooks.toast("Saved " + n + " MIDI mapping" + (n === 1 ? "" : "s") + " and " + r + " route" + (r === 1 ? "" : "s"));
}

export function applyMapPayload(m, mode) {
  if (!m || m.kind !== "bendr-map") { hooks.toast("That is not a BENDR map file", true); return false; }
  pushHistory();
  const add = mode === "merge";
  if (!add) { for (const k in state.midiMap) delete state.midiMap[k]; }
  Object.assign(state.midiMap, m.midiMap || {});
  if (m.mods) {
    const have = new Set(modState.mods.map((x) => x.id));
    for (const x of m.mods) {
      if (!add || !have.has(x.id)) {
        const i = modState.mods.findIndex((y) => y.id === x.id);
        if (i >= 0) modState.mods[i] = JSON.parse(JSON.stringify(x));
        else modState.mods.push(JSON.parse(JSON.stringify(x)));
      }
    }
  }
  if (m.audioTaps) {
    for (const t of m.audioTaps) {
      if (!audioState.audioTaps.some((x) => x.id === t.id)) audioState.audioTaps.push(mkAudTap({ ...t }));
    }
    hooks.wireTaps();
  }
  if (m.stems) {
    for (const x of m.stems) {
      if (!stemsState.stems.some((y) => y.id === x.id)) {
        stemsState.stems.push({
          id: x.id, name: x.name, level: (x.level === undefined ? 1 : x.level), buf: null, missing: true,
          val: 0, raw: 0, peak: 0.05, avg: 0.02, hit: 0, src: null, lv: null, an: null, data: null,
        });
      }
    }
  }
  if (m.routes) {
    if (!add) modState.routes = [];
    const seen = new Set(modState.routes.map((r) => r.src + ">" + r.dst + ">" + (r.ch || "A")));
    for (const r of m.routes) {
      const k = r.src + ">" + r.dst + ">" + (r.ch || "A");
      if (add && seen.has(k)) continue;
      seen.add(k);
      modState.routes.push({ ...r });
    }
  }
  hooks.rebuildMODSRC();
  hooks.renderRoutes();
  renderMidiMap();
  markMappedLabels();
  hooks.buildModPage();
  hooks.buildAudTapList();
  hooks.buildStemList();
  hooks.refreshStemUI();
  const mc = Object.keys(m.midiMap || {}).length;
  const rc = (m.routes || []).length;
  hooks.toast(
    (add ? "Merged " : "Loaded ") + mc + " mapping" + (mc === 1 ? "" : "s")
    + " and " + rc + " route" + (rc === 1 ? "" : "s")
    + (m.version ? "  \u00b7  saved from " + m.version : "")
  );
  return true;
}

export function loadMapFile(f, mode) {
  if (!f) return;
  const fr = new FileReader();
  fr.onload = () => {
    let m = null;
    try { m = JSON.parse(fr.result); } catch (_) { hooks.toast("That file will not parse as JSON", true); return; }
    applyMapPayload(m, mode);
  };
  fr.readAsText(f);
}

export function toggleAutoMapLock(key) {
  if (autoMapLocked.has(key)) autoMapLocked.delete(key);
  else autoMapLocked.add(key);
  renderMidiMap();
}

export function renderMidiMap() {
  if (typeof document === "undefined") return;
  const host = document.getElementById("midimap");
  if (!host) return;
  host.innerHTML = "";
  const keys = Object.keys(state.midiMap);
  if (!keys.length) {
    const d = document.createElement("div");
    d.style.cssText = "color:var(--dim); font-size:8.5px; padding:3px 0;";
    d.textContent = "Nothing mapped yet. Turn on MIDI LEARN under ENGINE, click a parameter name, then move a control.";
    host.appendChild(d);
    return;
  }
  keys.sort((a, b) => {
    const [ac, an] = a.split(":").map(Number);
    const [bc, bn] = b.split(":").map(Number);
    return ac - bc || an - bn;
  });
  const uiRefs = hooks.getUiRefs();
  for (const k of keys) {
    const [ch, cc] = k.split(":");
    const pid = state.midiMap[k], p = P[pid];
    const row = document.createElement("div");
    row.className = "mmaprow";
    const src = document.createElement("span");
    src.className = "mmapcc";
    src.textContent = "CH " + (parseInt(ch, 10) + 1) + "  CC " + cc;
    const arrow = document.createElement("span");
    arrow.className = "arrow";
    arrow.textContent = "\u2192";
    const dst = document.createElement("span");
    dst.className = "mmapdst";
    dst.textContent = p ? p.name + "  (" + p.sec + ")" : pid;
    const go = document.createElement("button");
    go.className = "rgo";
    go.textContent = "\u25ce";
    hooks.attachTip(go, "SHOW THIS PARAMETER", "Scrolls to the control this is mapped onto and flashes it.");
    go.onclick = () => hooks.focusParam(pid);
    const rm = document.createElement("button");
    rm.textContent = "\u2715";
    hooks.attachTip(rm, "UNMAP", "Forgets this mapping. The control itself is untouched.");
    rm.onclick = () => {
      delete state.midiMap[k];
      delete autoMapActivity[k];
      autoMapLocked.delete(k);
      const r = uiRefs[pid];
      if (r && r.label && !Object.values(state.midiMap).includes(pid)) r.label.classList.remove("mapped");
      renderMidiMap();
    };
    row.appendChild(src);
    row.appendChild(arrow);
    row.appendChild(dst);
    row.appendChild(go);
    row.appendChild(rm);
    if (autoMapActivity[k] !== undefined) {
      row.classList.add("auto");
      if (autoMapLocked.has(k)) row.classList.add("locked");
      const lb = document.createElement("button");
      lb.className = "rgo";
      lb.textContent = autoMapLocked.has(k) ? "\ud83d\udd13" : "\ud83d\udd12";
      lb.title = autoMapLocked.has(k) ? "Unlock (allow eviction)" : "Lock (prevent eviction)";
      lb.onclick = () => toggleAutoMapLock(k);
      row.appendChild(lb);
    }
    host.appendChild(row);
  }
}

export function armMidiLearn(pid) {
  midiLearnTarget = pid;
  const uiRefs = hooks.getUiRefs();
  for (const id in uiRefs) {
    if (uiRefs[id] && uiRefs[id].label) uiRefs[id].label.classList.toggle("learn", id === pid);
  }
  hooks.toast("Move a MIDI control to map \u2192 " + P[pid].name);
}

function setMidiLearnUI(on) {
  midiLearnMode = on;
  const uiRefs = hooks.getUiRefs();
  if (!on) {
    midiLearnTarget = null;
    for (const id in uiRefs) {
      if (uiRefs[id] && uiRefs[id].label) uiRefs[id].label.classList.remove("learn");
    }
  }
  if (typeof document !== "undefined") {
    const b = document.getElementById("btnMidi");
    if (b) b.classList.toggle("on", on);
    document.body.classList.toggle("midilearn", on);
  }
}

function setAutoMapUI(on) {
  autoMapMode = on;
  if (typeof document !== "undefined") {
    const b = document.getElementById("btnAutoMap");
    if (b) b.classList.toggle("on", on);
    document.body.classList.toggle("automap", on);
  }
}

export async function initMidi() {
  if (typeof navigator === "undefined" || !navigator.requestMIDIAccess) {
    hooks.toast("WebMIDI not available (use Chrome)", true);
    return;
  }
  try {
    const access = await navigator.requestMIDIAccess();
    const hook = (inp) => { inp.onmidimessage = onMidi; };
    access.inputs.forEach(hook);
    access.onstatechange = (e) => { if (e.port.type === "input" && e.port.state === "connected") hook(e.port); };
    midiReady = true;
    hooks.toast("MIDI connected \u2014 click a parameter name to learn");
  } catch (_) {
    hooks.toast("MIDI access denied", true);
  }
}

export async function toggleMidiLearn() {
  if (!midiReady) {
    await initMidi();
    if (!midiReady) return;
  }
  const next = !midiLearnMode;
  if (next && autoMapMode) setAutoMapUI(false);
  setMidiLearnUI(next);
  hooks.toast(midiLearnMode ? "MIDI learn on \u2014 click a parameter name, then move a control" : "MIDI learn off");
}

export async function toggleAutoMap() {
  if (!midiReady) {
    await initMidi();
    if (!midiReady) return;
  }
  const next = !autoMapMode;
  if (next) {
    if (midiLearnMode) setMidiLearnUI(false);
    autoMapPool = buildAutoPool();
    autoMapPoolIdx = 0;
    autoMapCandidates = {};
  }
  setAutoMapUI(next);
  hooks.toast(autoMapMode ? "Auto-map on \u2014 new MIDI controls will map automatically" : "Auto-map off");
}

function autoMapEvict() {
  let oldestKey = null, oldestTime = Infinity;
  for (const k in autoMapActivity) {
    if (autoMapLocked.has(k)) continue;
    if (!(k in state.midiMap)) continue;
    if (autoMapActivity[k] < oldestTime) {
      oldestTime = autoMapActivity[k];
      oldestKey = k;
    }
  }
  if (!oldestKey) return false;
  const evictedPid = state.midiMap[oldestKey];
  delete state.midiMap[oldestKey];
  delete autoMapActivity[oldestKey];
  if (autoMapPoolIdx > 0) autoMapPool[--autoMapPoolIdx] = evictedPid;
  else autoMapPool.unshift(evictedPid);
  const ep = P[evictedPid];
  hooks.toast("\u267b Recycled: " + (ep ? ep.name : evictedPid) + " is now available");
  const uiRefs = hooks.getUiRefs();
  const r = uiRefs[evictedPid];
  if (r && r.label && !Object.values(state.midiMap).includes(evictedPid)) r.label.classList.remove("mapped");
  renderMidiMap();
  return true;
}

function autoMapAssign(key) {
  if (autoMapPoolIdx >= autoMapPool.length) {
    if (!autoMapEvict()) {
      hooks.toast("Auto-map: all slots locked — unlock or unmap to free space", true);
      return;
    }
  }
  const pid = autoMapPool[autoMapPoolIdx++];
  state.midiMap[key] = pid;
  autoMapActivity[key] = Date.now();
  const p = P[pid];
  hooks.toast("\u26a1 Auto-mapped CC" + key.split(":")[1] + " \u2192 " + (p ? p.name : pid));
  const uiRefs = hooks.getUiRefs();
  const r = uiRefs[pid];
  if (r && r.label) {
    r.label.classList.add("automap-flash", "mapped");
    setTimeout(() => r.label.classList.remove("automap-flash"), 600);
  }
  renderMidiMap();
}

function autoMapDiscover(ch, cc, val) {
  const key = ch + ":" + cc;
  if (key in state.midiMap) return;
  if (!autoMapCandidates[key]) {
    autoMapCandidates[key] = { count: 1, firstSeen: Date.now(), lastVal: val };
    return;
  }
  const c = autoMapCandidates[key];
  c.count++;
  if (c.count >= AUTO_CONFIRM && val !== c.lastVal) {
    autoMapAssign(key);
    delete autoMapCandidates[key];
  }
  c.lastVal = val;
}

export function onMidi(e) {
  const st = e.data[0];
  if (st === 0xF8) {
    const ts = e.timeStamp;
    if (onMidi._lastClock) {
      const d = ts - onMidi._lastClock;
      if (d > 5 && d < 200) {
        modState.clockEma = modState.clockEma ? modState.clockEma * 0.9 + d * 0.1 : d;
        state.bpm = Math.min(300, Math.max(30, 60000 / (modState.clockEma * 24)));
        modState.extClockAt = performance.now();
        if (!onMidi._uiT || performance.now() - onMidi._uiT > 500) {
          onMidi._uiT = performance.now();
          hooks.updateTempoUI();
        }
      }
    }
    onMidi._lastClock = ts;
    return;
  }
  if (st === 0xFA) {
    for (const m of modState.mods) if (m.type === "lfo") m.phase = 0;
    return;
  }
  if (st >= 0xF0) return;
  const d1 = e.data[1], d2 = e.data[2];
  const type = st & 0xf0;
  if (type === 0x90 || type === 0x80) {
    const b = NOTE_BENDS[d1];
    if (b) {
      const on = (type === 0x90 && d2 > 0);
      modState.bendHeld[b] = on;
      hooks.markBend(b, on);
    }
    return;
  }
  if (type !== 0xB0) return;
  const key = (st & 0x0f) + ":" + d1;
  const uiRefs = hooks.getUiRefs();
  if (midiLearnMode && midiLearnTarget) {
    state.midiMap[key] = midiLearnTarget;
    delete autoMapActivity[key];
    autoMapLocked.delete(key);
    renderMidiMap();
    const lr = uiRefs[midiLearnTarget];
    if (lr && lr.label) { lr.label.classList.remove("learn"); lr.label.classList.add("mapped"); }
    const lp = P[midiLearnTarget];
    hooks.toast("Mapped CC" + d1 + " \u2192 " + (lp ? lp.name : midiLearnTarget));
    midiLearnTarget = null;
    return;
  }
  const pid = state.midiMap[key];
  if (pid) {
    const p = P[pid];
    const v = p.min + (d2 / 127) * (p.max - p.min);
    setBase(pid, v);
    const r = uiRefs[pid];
    if (r) { r.slider.value = v; hooks.setReadout(r.val, hooks.fmt(p, v)); }
    if (autoMapActivity[key] !== undefined) autoMapActivity[key] = Date.now();
  } else if (autoMapMode) {
    autoMapDiscover(st & 0x0f, d1, d2);
  }
}

export function setAutoMapModeForTest(on) {
  autoMapMode = !!on;
  if (autoMapMode) {
    autoMapPool = buildAutoPool();
    autoMapPoolIdx = 0;
    autoMapCandidates = {};
  }
}

export function resetMidiForTest() {
  for (const k in state.midiMap) delete state.midiMap[k];
  midiLearnMode = false;
  midiLearnTarget = null;
  autoMapMode = false;
  autoMapPool = [];
  autoMapPoolIdx = 0;
  autoMapCandidates = {};
  autoMapActivity = {};
  autoMapLocked.clear();
}

hooks.renderMidiMap = renderMidiMap;
hooks.markMappedLabels = markMappedLabels;
hooks.onMidi = onMidi;
hooks.saveMapFile = saveMapFile;
hooks.loadMapFile = loadMapFile;

export function initMidiIO() {
  const mb = document.getElementById("btnMidi");
  if (mb) mb.onclick = () => toggleMidiLearn();
  const ab = document.getElementById("btnAutoMap");
  if (ab) ab.onclick = () => toggleAutoMap();
}
