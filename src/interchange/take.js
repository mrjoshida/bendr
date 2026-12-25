/* Pure performance take (v1/v2) & source spec helpers shared by BENDR and bendr-interchange.mjs. */
import { num } from "./grade_math.js";

export const CHANNELS = ["A", "B", "C", "D"];
export const BENDS = ["sync", "roll", "rainbow", "drop", "melt", "kill"];
export const SWITCHES = {
  mix: "mixMode", mix2: "mixMode2", mixM: "mixModeM", wrap: "fbWrap", nl: "fbNL", blend: "fbBlend",
  mir: "fbMirror", ff: "flowField", fe: "flowEdge", model: "outModel", field: "fieldSrc",
  mixB: "mixBlend", mixB2: "mixBlend2", mixBM: "mixBlendM", mixK: "mixKey", mixK2: "mixKey2", mixKM: "mixKeyM",
  inv: "wipeInv", inv2: "wipeInv2", invM: "wipeInvM", meltMd: "meltMode", meltMd2: "meltMode2", meltMdM: "meltModeM",
  edge: "edgeMode", fbinv: "fbInvert", flip: "fbFlip", il: "ilMode", osd: "osdMode", kc: "keyChroma",
  topo: "mixTopo", act: "activeChan", b1a: "busSrc.b1.0", b1b: "busSrc.b1.1", b2a: "busSrc.b2.0", b2b: "busSrc.b2.1",
  pal: "gradePalette", fg: "frameGuard",
};

export function parseKey(k) {
  const c0 = k.charAt(0);
  if (c0 === "#") {
    const n = k.slice(1), i = n.indexOf(":");
    if (i >= 0) return { kind: "switch", name: n.slice(0, i), ch: n.slice(i + 1) };
    return { kind: "switch", name: n };
  }
  if (c0 === "@") return { kind: "macro", id: k.slice(1) };
  const i = k.indexOf(":");
  if (i < 0) return { kind: "unknown" };
  const ch = k.slice(0, i), id = k.slice(i + 1);
  return ch === "M" ? { kind: "master", id } : { kind: "channel", ch, id };
}

export function takeVersion(patch) {
  if (!patch || !Array.isArray(patch.perfTake)) return 0;
  return patch.perfV === 2 ? 2 : 1;
}

export function takeNormalize(take) {
  if (!Array.isArray(take)) return [];
  const out = [];
  for (const f of take) {
    if (!f || typeof f !== "object" || !isFinite(+f.t)) continue;
    const k = { t: Math.max(0, +f.t), v: (f.v && typeof f.v === "object") ? f.v : {} };
    if (f.src && typeof f.src === "object") k.src = f.src;
    if (Array.isArray(f.reset) && f.reset.length) k.reset = f.reset.filter((c) => CHANNELS.indexOf(c) >= 0);
    out.push(k);
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

export function takeLength(take, len) {
  let t = num(len, 0);
  for (const f of take || []) if (f.t > t) t = f.t;
  return t;
}

function cloneState(s) {
  return {
    v: Object.assign({}, s.v),
    src: Object.assign({}, s.src),
    srcAt: Object.assign({}, s.srcAt),
    resetAt: Object.assign({}, s.resetAt),
  };
}

function applyFrame(s, f) {
  for (const k in f.v) s.v[k] = f.v[k];
  if (f.src) for (const ch in f.src) { s.src[ch] = f.src[ch]; s.srcAt[ch] = f.t; }
  if (f.reset) for (const ch of f.reset) s.resetAt[ch] = f.t;
}

export function takeIndex(take, every) {
  take = take || [];
  every = every || 64;
  const marks = [];
  let state = { v: {}, src: {}, srcAt: {}, resetAt: {} };
  for (let i = 0; i < take.length; i++) {
    if (i % every === 0) marks.push({ i, t: take[i].t, state: cloneState(state) });
    applyFrame(state, take[i]);
  }
  return { take, marks, every };
}

export function takeSample(index, t) {
  const take = index.take, marks = index.marks;
  let lo = 0, hi = marks.length - 1, m = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (marks[mid].t <= t) { m = mid; lo = mid + 1; } else hi = mid - 1;
  }
  while (m > 0 && marks[m - 1].t === marks[m].t && marks[m].t > t) m--;
  const s = m >= 0 ? cloneState(marks[m].state) : { v: {}, src: {}, srcAt: {}, resetAt: {} };
  for (let i = m >= 0 ? marks[m].i : 0; i < take.length && take[i].t <= t + 1e-9; i++) applyFrame(s, take[i]);
  return s;
}

export function takeCursor(take, time) {
  let lo = 0, hi = take.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (take[m].t <= time + 1e-9) lo = m + 1; else hi = m; }
  return lo;
}

export function takeKeys(take) {
  const n = {};
  for (const f of take || []) for (const k in f.v) n[k] = (n[k] || 0) + 1;
  return n;
}

export function takeDiff(prev, now) {
  const d = {};
  let n = 0;
  for (const k in now) {
    const a = prev[k], b = now[k];
    if (a !== b && !(typeof a === "number" && typeof b === "number" && Math.abs(a - b) < 1e-12)) { d[k] = b; n++; }
  }
  return n ? d : null;
}

export function takeLane(take, key) {
  const out = [];
  for (const f of take || []) if (key in f.v) out.push([f.t, f.v[key]]);
  return out;
}

export function takeSetLane(take, key, lane) {
  const map = new Map();
  const out = [];
  for (const f of take) {
    const g = { t: f.t, v: Object.assign({}, f.v) };
    if (f.src) g.src = f.src;
    if (f.reset) g.reset = f.reset;
    delete g.v[key];
    out.push(g); map.set(f.t, g);
  }
  for (const [t, v] of lane) {
    let g = map.get(t);
    if (!g) { g = { t, v: {} }; out.push(g); map.set(t, g); }
    g.v[key] = v;
  }
  out.sort((a, b) => a.t - b.t);
  return out.filter((f, i) => i === 0 || Object.keys(f.v).length || f.src || f.reset);
}

export function takeClearKey(take, key, value) {
  if (!take.length) return take;
  const v = value !== undefined ? value : (take[0].v[key] !== undefined ? take[0].v[key] : undefined);
  return takeSetLane(take, key, v === undefined ? [] : [[take[0].t, v]]);
}

export function takeRestoreKey(take, orig, key) {
  return takeSetLane(take, key, takeLane(orig, key));
}

export function takeOverdub(take, key, points, t0, t1) {
  const lane = takeLane(take, key);
  const before = lane.filter((p) => p[0] < t0);
  const after = lane.filter((p) => p[0] > t1);
  let resume = null;
  for (const p of lane) if (p[0] <= t1) resume = p[1];
  const mid = points.filter((p) => p[0] >= t0 && p[0] <= t1);
  const next = before.concat(mid);
  if (resume !== null && (!after.length || after[0][0] > t1 + 1e-6)) next.push([t1 + 1e-4, resume]);
  return takeSetLane(take, key, next.concat(after));
}

export function takeSlice(take, a, b) {
  const idx = takeIndex(take);
  const s = takeSample(idx, a);
  const f0 = { t: 0, v: Object.assign({}, s.v) };
  if (Object.keys(s.src).length) f0.src = Object.assign({}, s.src);
  const out = [f0];
  for (const f of take) {
    if (f.t > a && f.t <= b) {
      const g = { t: Math.round((f.t - a) * 1e4) / 1e4, v: Object.assign({}, f.v) };
      if (f.src) g.src = f.src;
      if (f.reset) g.reset = f.reset;
      out.push(g);
    }
  }
  return out;
}

export const SOURCE_KINDS = ["pattern", "synth", "text", "glsl", "feed", "file", "none"];

export function sourceNormalize(s) {
  if (!s || typeof s !== "object" || SOURCE_KINDS.indexOf(s.kind) < 0) return null;
  const o = { kind: s.kind };
  if (s.kind === "pattern") o.pattern = String(s.pattern || "bars");
  if (s.kind === "synth") { const g = s.gen || {}; o.gen = { shape: g.shape | 0, wave: g.wave | 0, col: (g.col === undefined ? 1 : g.col | 0) }; }
  if (s.kind === "text") o.text = Object.assign({}, s.text || {});
  if (s.kind === "glsl") { o.code = String(s.code || ""); o.f0 = s.f0 || "none"; o.f2 = s.f2 || "none"; }
  if (s.kind === "feed") o.feed = String(s.feed || "PGM");
  if (s.kind === "file") {
    o.media = String(s.media || "");
    o.in = num(s.in, 0); o.speed = num(s.speed, 1);
    if (s.still) o.still = true;
    if (s.animated) o.animated = true;
    if (s.loop === false) o.loop = false;
  }
  if (isFinite(+s.clock)) o.clock = +s.clock;
  return o;
}

export function sourceKey(s) {
  return JSON.stringify(sourceNormalize(s));
}
