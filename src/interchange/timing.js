/* Pure musical timing engine: BeatGrid, SectionBeat, vocal cues, AHD envelopes, modulator curves,
   and declarative musical automate compilation. Zero DOM/Node-fs/WebGL dependencies.
   Matches workspace/shift_engine/mediaphys/timing.py with exact Python half-to-even rounding. */

export const AUTOMATE_META_KEYS = new Set([
  "beat_grid",
  "sections",
  "modulators",
  "vocal_timings",
  "__flush",
  "__flush_sections",
  "__flush_anchors",
  "events",
  "modulator_routes",
  "time_offset_s",
  "fps",
]);

export const MUSICAL_AUTOMATE_TRIGGER_KEYS = [
  "beat_grid",
  "sections",
  "modulators",
  "vocal_timings",
  "__flush_sections",
  "__flush_anchors",
  "events",
  "modulator_routes",
];

function reqNum(v, label) {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new Error(`${label} must be a finite number, got ${JSON.stringify(v)}`);
  }
  return v;
}

function reqInt(v, label) {
  if (typeof v !== "number" || !Number.isInteger(v)) {
    throw new Error(`${label} must be an integer, got ${JSON.stringify(v)}`);
  }
  return v;
}

/** Python 3 round-half-to-even parity so JS frame rounding matches mediaphys/timing.py exactly. */
export function roundHalfToEven(x) {
  const v = Number(x);
  if (!Number.isFinite(v)) {
    throw new Error(`roundHalfToEven requires a finite number, got ${x}`);
  }
  const fl = Math.floor(v);
  const diff = v - fl;
  let r;
  if (diff > 0.5) r = fl + 1;
  else if (diff < 0.5) r = fl;
  else r = (Math.abs(fl % 2) === 0) ? fl : (fl + 1);
  return r === 0 ? 0 : r;
}

/** Construct and validate a BeatGrid from a parsed beat-grid dictionary. */
export function beatGridFromDict(data) {
  if (!data || typeof data !== "object") {
    throw new Error("BeatGrid expects a dictionary object");
  }
  const beats = data.beats;
  if (!Array.isArray(beats) || beats.length === 0) {
    throw new Error("BeatGrid requires a non-empty 'beats' list");
  }
  const fps = Number(data.fps) || 0;
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new Error(`BeatGrid fps must be positive, got ${data.fps}`);
  }
  const bpm = Number(data.bpm) || 0;
  if (!Number.isFinite(bpm) || bpm <= 0) {
    throw new Error(`BeatGrid bpm must be positive, got ${data.bpm}`);
  }

  const n = beats.length;
  const frames = new Float64Array(n);
  const timesS = new Float64Array(n);
  const bars1b = new Int32Array(n);
  const beats1b = new Int32Array(n);
  const indexByBarBeat = new Map();
  let beatsPerBar = 1;

  for (let i = 0; i < n; i++) {
    const b = beats[i];
    if (!b || typeof b !== "object") {
      throw new Error(`BeatGrid beat entry ${i} must be an object`);
    }
    const f = reqNum(b.frame, `BeatGrid.beats[${i}].frame`);
    const ts = reqNum(b.time_s, `BeatGrid.beats[${i}].time_s`);
    const barRaw = reqInt(b.bar_idx, `BeatGrid.beats[${i}].bar_idx`);
    const beatRaw = reqInt(b.beat_in_bar, `BeatGrid.beats[${i}].beat_in_bar`);
    frames[i] = f;
    timesS[i] = ts;
    const bar1 = barRaw + 1;
    const beat1 = beatRaw + 1;
    bars1b[i] = bar1;
    beats1b[i] = beat1;
    if (beat1 > beatsPerBar) beatsPerBar = beat1;
    if (i > 0) {
      if (!(frames[i] > frames[i - 1])) {
        throw new Error("BeatGrid beat frames must be strictly monotonically increasing");
      }
      if (!(timesS[i] > timesS[i - 1])) {
        throw new Error("BeatGrid beat times_s must be strictly monotonically increasing");
      }
    }
    indexByBarBeat.set(`${bar1}:${beat1}`, i);
  }

  const totalFramesRaw = data.total_frames !== undefined && data.total_frames !== null
    ? reqInt(data.total_frames, "BeatGrid.total_frames")
    : (roundHalfToEven(frames[n - 1]) + 1);
  if (totalFramesRaw <= 0) {
    throw new Error(`BeatGrid total_frames must be positive, got ${data.total_frames}`);
  }

  return Object.freeze({
    fps,
    totalFrames: totalFramesRaw,
    bpm,
    beatsPerBar,
    frames,
    timesS,
    bars1b,
    beats1b,
    indexByBarBeat,
    beatFrame(bar1b, beat1b) {
      const bi = reqInt(bar1b, "bar1b");
      const bti = reqInt(beat1b, "beat1b");
      const idx = indexByBarBeat.get(`${bi}:${bti}`);
      if (idx === undefined) {
        throw new Error(`Beat (${bi}, ${bti}) not found in BeatGrid`);
      }
      return frames[idx];
    },
  });
}

function compareBarBeat(aBar, aBeat, bBar, bBeat) {
  if (aBar !== bBar) return aBar < bBar ? -1 : 1;
  if (aBeat !== bBeat) return aBeat < bBeat ? -1 : 1;
  return 0;
}

function lookupBeatIndex(bg, bar1b, beat1b) {
  const bBar = reqInt(bar1b, "bar1b");
  const bBeat = reqInt(beat1b, "beat1b");
  if (bBeat < 1 || bBeat > bg.beatsPerBar) {
    throw new Error(`beat_1b must be in [1, ${bg.beatsPerBar}], got ${beat1b}`);
  }
  const key = `${bBar}:${bBeat}`;
  const found = bg.indexByBarBeat.get(key);
  if (found !== undefined) return found;

  const firstBar = bg.bars1b[0];
  const firstBeat = bg.beats1b[0];
  const lastIdx = bg.frames.length - 1;
  const lastBar = bg.bars1b[lastIdx];
  const lastBeat = bg.beats1b[lastIdx];

  if (compareBarBeat(bBar, bBeat, firstBar, firstBeat) < 0) {
    return (bBar - firstBar) * bg.beatsPerBar + (bBeat - firstBeat);
  }
  if (compareBarBeat(bBar, bBeat, lastBar, lastBeat) > 0) {
    return lastIdx + (bBar - lastBar) * bg.beatsPerBar + (bBeat - lastBeat);
  }
  throw new Error(
    `Beat (${bBar}, ${bBeat}) is missing inside beat grid span [(${firstBar}, ${firstBeat}) .. (${lastBar}, ${lastBeat})] (mixed-meter gap)`
  );
}

/**
 * Resolve (bar1b, beat1b, beatFrac) via piecewise-linear beat interpolation.
 * Returns { frameFloat, frameInt }.
 */
export function resolveMusicalFrame(bg, bar1b, beat1b, beatFrac = 0.0, { clamp = false } = {}) {
  const bf = (beatFrac === undefined || beatFrac === null) ? 0.0 : reqNum(beatFrac, "beatFrac");
  const n = bg.frames.length;
  const u = lookupBeatIndex(bg, bar1b, beat1b) + bf;
  const defaultPeriod = bg.fps * (60.0 / bg.bpm);
  let fFloat;

  if (n === 1) {
    fFloat = bg.frames[0] + u * defaultPeriod;
  } else if (u < 0.0) {
    const period0 = bg.frames[1] - bg.frames[0];
    fFloat = bg.frames[0] + u * period0;
  } else if (u >= n - 1) {
    const periodEnd = bg.frames[n - 1] - bg.frames[n - 2];
    fFloat = bg.frames[n - 1] + (u - (n - 1)) * periodEnd;
  } else {
    const k = Math.floor(u);
    const frac = u - k;
    fFloat = (1.0 - frac) * bg.frames[k] + frac * bg.frames[k + 1];
  }

  if (clamp) {
    fFloat = Math.max(0.0, Math.min(bg.totalFrames - 1, fFloat));
  }
  let fInt = roundHalfToEven(fFloat);
  if (clamp) {
    fInt = Math.max(0, Math.min(bg.totalFrames - 1, fInt));
  }
  return { frameFloat: fFloat, frameInt: fInt };
}

/** Inverse of resolveMusicalFrame: map frame `f` -> { bar1b, beat1b, beatFrac }. */
export function frameToMusicalPos(bg, f) {
  const n = bg.frames.length;
  const ff = reqNum(f, "frame");
  const defaultPeriod = bg.fps * (60.0 / bg.bpm);

  if (n === 1) {
    return {
      bar1b: bg.bars1b[0],
      beat1b: bg.beats1b[0],
      beatFrac: (ff - bg.frames[0]) / defaultPeriod,
    };
  }
  if (ff < bg.frames[0]) {
    const period0 = bg.frames[1] - bg.frames[0];
    return {
      bar1b: bg.bars1b[0],
      beat1b: bg.beats1b[0],
      beatFrac: (ff - bg.frames[0]) / period0,
    };
  }
  if (ff >= bg.frames[n - 1]) {
    const periodEnd = bg.frames[n - 1] - bg.frames[n - 2];
    return {
      bar1b: bg.bars1b[n - 1],
      beat1b: bg.beats1b[n - 1],
      beatFrac: (ff - bg.frames[n - 1]) / periodEnd,
    };
  }

  let lo = 0, hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bg.frames[mid] <= ff) lo = mid + 1;
    else hi = mid;
  }
  const k = Math.max(0, Math.min(n - 2, lo - 1));
  const span = bg.frames[k + 1] - bg.frames[k];
  return {
    bar1b: bg.bars1b[k],
    beat1b: bg.beats1b[k],
    beatFrac: (ff - bg.frames[k]) / span,
  };
}

/** Normalize section definitions (dict with .sections list, map by id, or array) into Map<string, object>. */
export function indexSections(sections) {
  const out = new Map();
  if (!sections) return out;
  if (Array.isArray(sections)) {
    for (const s of sections) {
      if (s && typeof s === "object" && s.id !== undefined) out.set(String(s.id), s);
    }
    return out;
  }
  if (typeof sections === "object") {
    if (Array.isArray(sections.sections)) {
      for (const s of sections.sections) {
        if (s && typeof s === "object" && s.id !== undefined) out.set(String(s.id), s);
      }
      return out;
    }
    for (const [k, v] of Object.entries(sections)) {
      if (v && typeof v === "object") out.set(String(k), v);
    }
  }
  return out;
}

/** Resolve a frame relative to a named musical section's start_bar. */
export function resolveSectionFrame(
  bg,
  sections,
  sectionId,
  deltaBars = 0,
  beat1b = 1,
  beatFrac = 0.0,
  { clamp = false } = {}
) {
  const secMap = indexSections(sections);
  const sec = secMap.get(String(sectionId));
  if (!sec) {
    throw new Error(`Unknown section_id: ${JSON.stringify(sectionId)}`);
  }
  const db = (deltaBars === undefined || deltaBars === null) ? 0 : reqInt(deltaBars, "deltaBars");
  const targetBar = reqInt(sec.start_bar, "section.start_bar") + db;
  return resolveMusicalFrame(bg, targetBar, beat1b, beatFrac, { clamp });
}

/** Convert `nBeats` starting at `(bar1b, beat1b)` to frames using local beat periods. */
export function beatsToFrames(bg, bar1b, beat1b, nBeats, startBeatFrac = 0.0) {
  const nb = reqNum(nBeats, "nBeats");
  if (nb < 0) {
    throw new Error(`n_beats must be non-negative, got ${nBeats}`);
  }
  const bf = reqNum(startBeatFrac, "startBeatFrac");
  const f0 = resolveMusicalFrame(bg, bar1b, beat1b, bf, { clamp: false }).frameFloat;
  const f1 = resolveMusicalFrame(bg, bar1b, beat1b, bf + nb, { clamp: false }).frameFloat;
  return Math.max(0.0, f1 - f0);
}

/** Resolve a vocal phrase or word boundary + beat offset into an integer frame index. */
export function resolveVocalCue(
  vocalTimings,
  bg,
  phraseId,
  { word = null, edge = "start", offsetBeats = 0.0, clamp = false } = {}
) {
  if (edge !== "start" && edge !== "end") {
    throw new Error(`edge must be 'start' or 'end', got ${JSON.stringify(edge)}`);
  }
  const phrases = vocalTimings && vocalTimings.phrases;
  if (!Array.isArray(phrases)) {
    throw new Error("vocal_timings missing 'phrases' list");
  }
  const phrase = phrases.find((p) => p && String(p.id) === String(phraseId));
  if (!phrase) {
    throw new Error(`Unknown vocal phrase_id: ${JSON.stringify(phraseId)}`);
  }

  let tS;
  if (word === null || word === undefined) {
    tS = reqNum(phrase[edge === "start" ? "start_s" : "end_s"], `phrase.${edge}_s`);
  } else {
    const words = phrase.words;
    if (!Array.isArray(words) || !words.length) {
      throw new Error(`Phrase ${JSON.stringify(phraseId)} has no 'words' list to match ${JSON.stringify(word)}`);
    }
    const trimPunct = (s) => String(s || "").trim().toLowerCase().replace(/^[.,!?"']+|[.,!?"']+$/g, "");
    const target = trimPunct(word);
    let matched = words.find((w) => String(w && w.w) === String(word));
    if (!matched) matched = words.find((w) => trimPunct(w && w.w) === target);
    if (!matched) {
      throw new Error(`Word ${JSON.stringify(word)} not found in vocal phrase ${JSON.stringify(phraseId)}`);
    }
    tS = reqNum(matched[edge === "start" ? "t0" : "t1"], `word.${edge}`);
  }

  const fBase = tS * bg.fps;
  const offB = reqNum(offsetBeats || 0, "offsetBeats");
  if (offB === 0) {
    const ff = clamp ? Math.max(0.0, Math.min(bg.totalFrames - 1, fBase)) : fBase;
    const fi = roundHalfToEven(ff);
    return clamp ? Math.max(0, Math.min(bg.totalFrames - 1, fi)) : fi;
  }
  const pos = frameToMusicalPos(bg, fBase);
  return resolveMusicalFrame(bg, pos.bar1b, pos.beat1b, pos.beatFrac + offB, { clamp }).frameInt;
}

function smoothstep01(u) {
  return u * u * (3.0 - 2.0 * u);
}

/** Evaluate smoothstep Attack-Hold-Decay (AHD) modulation envelope in [0, 1]. */
export function ahdEnvelope(t, onsetS, attackS, holdS, decayS) {
  const a = reqNum(attackS, "attackS");
  const h = reqNum(holdS, "holdS");
  const d = reqNum(decayS, "decayS");
  const on = reqNum(onsetS, "onsetS");
  if (a < 0 || h < 0 || d < 0) {
    throw new Error(`ahdEnvelope durations must be non-negative, got (${attackS}, ${holdS}, ${decayS})`);
  }
  const evalScalar = (tv) => {
    const dt = reqNum(tv, "t") - on;
    const tHoldStart = a;
    const tHoldEnd = a + h;
    const tEnd = a + h + d;
    if (h > 0) {
      if (dt >= tHoldStart && dt <= tHoldEnd) return 1.0;
    } else if ((a > 0 || d > 0) && dt === tHoldStart) {
      return 1.0;
    }
    if (a > 0 && dt > 0 && dt < tHoldStart) return smoothstep01(dt / a);
    if (d > 0 && dt > tHoldEnd && dt < tEnd) return 1.0 - smoothstep01((dt - tHoldEnd) / d);
    return 0.0;
  };

  if (typeof t === "number") return evalScalar(t);
  if (!Array.isArray(t) && !(ArrayBuffer.isView(t) && !(t instanceof DataView))) {
    throw new Error(`ahdEnvelope t must be a number or numeric array, got ${typeof t}`);
  }
  const n = t.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = evalScalar(t[i]);
  return out;
}

export function nearest(times, t) {
  const n = times ? times.length : 0;
  if (!n) throw new Error("nearest: times must be non-empty");
  const tf = reqNum(t, "t");
  let bestIdx = 0;
  let bestDist = Math.abs(reqNum(times[0], "times[0]") - tf);
  for (let i = 1; i < n; i++) {
    const d = Math.abs(reqNum(times[i], `times[${i}]`) - tf);
    if (d < bestDist) { bestDist = d; bestIdx = i; }
  }
  return Number(times[bestIdx]);
}

export function prevBefore(times, t, inclusive = false) {
  const tf = reqNum(t, "t");
  let best = null;
  for (let i = 0; i < times.length; i++) {
    const v = reqNum(times[i], `times[${i}]`);
    if (inclusive ? (v <= tf) : (v < tf)) {
      if (best === null || v > best) best = v;
    }
  }
  return best;
}

export function nextAfter(times, t, inclusive = false) {
  const tf = reqNum(t, "t");
  let best = null;
  for (let i = 0; i < times.length; i++) {
    const v = reqNum(times[i], `times[${i}]`);
    if (inclusive ? (v >= tf) : (v > tf)) {
      if (best === null || v < best) best = v;
    }
  }
  return best;
}

export function frameToS(frame, fps = 24.0) {
  const fpsF = reqNum(fps, "fps");
  if (fpsF <= 0) throw new Error(`fps must be positive, got ${fps}`);
  if (typeof frame === "number") return frame / fpsF;
  if (!Array.isArray(frame) && !(ArrayBuffer.isView(frame) && !(frame instanceof DataView))) {
    throw new Error(`frameToS expects number or numeric array, got ${typeof frame}`);
  }
  const out = new Float32Array(frame.length);
  for (let i = 0; i < frame.length; i++) out[i] = reqNum(frame[i], `frame[${i}]`) / fpsF;
  return out;
}

export function sToFrame(tS, fps = 24.0) {
  const fpsF = reqNum(fps, "fps");
  if (fpsF <= 0) throw new Error(`fps must be positive, got ${fps}`);
  if (typeof tS === "number") return roundHalfToEven(tS * fpsF);
  if (!Array.isArray(tS) && !(ArrayBuffer.isView(tS) && !(tS instanceof DataView))) {
    throw new Error(`sToFrame expects number or numeric array, got ${typeof tS}`);
  }
  const out = new Int32Array(tS.length);
  for (let i = 0; i < tS.length; i++) out[i] = roundHalfToEven(reqNum(tS[i], `tS[${i}]`) * fpsF);
  return out;
}

/** Return true iff rawAuto uses declarative musical timing keys rather than legacy [[t, val]] only. */
export function isMusicalAutomate(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  for (const k of MUSICAL_AUTOMATE_TRIGGER_KEYS) {
    if (Object.prototype.hasOwnProperty.call(obj, k)) return true;
  }
  return false;
}

function resolveAnchorPoint(anchor, { bg, sections, vocalTimings, frameAnchorFps, timeOffsetS }) {
  if (!anchor || typeof anchor !== "object") {
    throw new Error(`Musical anchor must be an object, got ${JSON.stringify(anchor)}`);
  }
  if (anchor.time_s !== undefined) {
    const ts = reqNum(anchor.time_s, "anchor.time_s");
    const bgFrame = bg ? ts * bg.fps : null;
    const musicalPos = bg ? frameToMusicalPos(bg, bgFrame) : null;
    return { timeS: ts + timeOffsetS, frameFloat: bg ? bgFrame : ts * frameAnchorFps, musicalPos };
  }
  if (anchor.frame !== undefined) {
    const fr = reqNum(anchor.frame, "anchor.frame");
    const fFps = anchor.fps !== undefined ? reqNum(anchor.fps, "anchor.fps") : (bg ? bg.fps : frameAnchorFps);
    const relSec = fr / fFps;
    const bgFrame = bg ? relSec * bg.fps : fr;
    const musicalPos = bg ? frameToMusicalPos(bg, bgFrame) : null;
    return { timeS: relSec + timeOffsetS, frameFloat: bgFrame, musicalPos };
  }
  if (anchor.section !== undefined) {
    if (!bg) throw new Error(`Section anchor ${JSON.stringify(anchor.section)} requires beat_grid`);
    if (!sections) throw new Error(`Section anchor ${JSON.stringify(anchor.section)} requires sections`);
    const secMap = indexSections(sections);
    const sec = secMap.get(String(anchor.section));
    if (!sec) throw new Error(`Unknown section_id: ${JSON.stringify(anchor.section)}`);
    const deltaBars = anchor.delta_bars !== undefined ? reqInt(anchor.delta_bars, "anchor.delta_bars") : 0;
    const bar1b = reqInt(sec.start_bar, "section.start_bar") + deltaBars;
    const beat1b = anchor.beat !== undefined ? reqInt(anchor.beat, "anchor.beat") : 1;
    const beatFrac = anchor.beat_frac !== undefined ? reqNum(anchor.beat_frac, "anchor.beat_frac") : 0.0;
    const { frameFloat } = resolveMusicalFrame(bg, bar1b, beat1b, beatFrac, { clamp: false });
    return {
      timeS: frameFloat / bg.fps + timeOffsetS,
      frameFloat,
      musicalPos: { bar1b, beat1b, beatFrac },
    };
  }
  if (anchor.bar !== undefined) {
    if (!bg) throw new Error("Bar anchor requires beat_grid");
    const bar1b = reqInt(anchor.bar, "anchor.bar");
    const beat1b = anchor.beat !== undefined ? reqInt(anchor.beat, "anchor.beat") : 1;
    const beatFrac = anchor.beat_frac !== undefined ? reqNum(anchor.beat_frac, "anchor.beat_frac") : 0.0;
    const { frameFloat } = resolveMusicalFrame(bg, bar1b, beat1b, beatFrac, { clamp: false });
    return {
      timeS: frameFloat / bg.fps + timeOffsetS,
      frameFloat,
      musicalPos: { bar1b, beat1b, beatFrac },
    };
  }
  if (anchor.vocal_phrase !== undefined) {
    if (!bg) throw new Error("Vocal phrase anchor requires beat_grid");
    if (!vocalTimings) throw new Error("Vocal phrase anchor requires vocal_timings");
    const offsetBeats = anchor.offset_beats !== undefined ? reqNum(anchor.offset_beats, "anchor.offset_beats") : 0.0;
    const fi = resolveVocalCue(vocalTimings, bg, anchor.vocal_phrase, {
      word: anchor.word ?? null,
      edge: anchor.edge || "start",
      offsetBeats,
      clamp: false,
    });
    return {
      timeS: fi / bg.fps + timeOffsetS,
      frameFloat: fi,
      musicalPos: frameToMusicalPos(bg, fi),
    };
  }
  throw new Error(`Unsupported musical anchor: ${JSON.stringify(anchor)}`);
}

function evalPiecewiseAt(pts, t) {
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (t <= pts[i][0]) {
      const span = pts[i][0] - pts[i - 1][0];
      if (span <= 1e-12) return pts[i][1];
      const a = (t - pts[i - 1][0]) / span;
      return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * a;
    }
  }
  return pts[pts.length - 1][1];
}

function dedupPts(pts) {
  pts.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [t, v] of pts) {
    if (out.length && Math.abs(t - out[out.length - 1][0]) < 1e-7) {
      out[out.length - 1][1] = v;
    } else {
      out.push([+t.toFixed(6), v]);
    }
  }
  return out;
}

function combineContinuousLayers(layers) {
  const nonEmpty = layers
    .filter((l) => l.pts && l.pts.length > 0)
    .map((l) => ({ ...l, pts: dedupPts(l.pts.map(([t, v]) => [Number(t), Number(v)])) }));
  if (!nonEmpty.length) return [];
  if (nonEmpty.length === 1) return nonEmpty[0].pts;

  const rawT = [];
  for (const l of nonEmpty) {
    for (const [t] of l.pts) rawT.push(t);
  }
  rawT.sort((a, b) => a - b);
  const times = [];
  for (const t of rawT) {
    if (!times.length || Math.abs(t - times[times.length - 1]) >= 1e-7) times.push(t);
  }

  return times.map((t) => {
    let val = evalPiecewiseAt(nonEmpty[0].pts, t);
    for (let i = 1; i < nonEmpty.length; i++) {
      const L = nonEmpty[i];
      const v = evalPiecewiseAt(L.pts, t);
      if (L.combine === "max") val = Math.max(val, v);
      else if (L.combine === "override") val = v;
      else val += (v - (L.base || 0));
    }
    return [+t.toFixed(6), val];
  });
}

function compileSingleEvent(ev, ctx, isDiscrete) {
  const { bg, modulators, bgFps, modFps, sampleFps, timeOffsetS } = ctx;
  if (!ev || typeof ev !== "object") throw new Error("Event entry must be an object");
  if (!ev.key || typeof ev.key !== "string") throw new Error(`Event missing string "key": ${JSON.stringify(ev)}`);
  const curve = String(ev.curve || (ev.modulator ? "modulator" : (isDiscrete ? "step" : "ahd"))).toLowerCase();

  const startPt = ev.anchor
    ? resolveAnchorPoint(ev.anchor, ctx)
    : { timeS: timeOffsetS, frameFloat: 0, musicalPos: bg ? frameToMusicalPos(bg, 0) : null };

  const resolveDurationS = () => {
    if (ev.end_anchor) {
      const endPt = resolveAnchorPoint(ev.end_anchor, ctx);
      return Math.max(0.0, endPt.timeS - startPt.timeS);
    }
    if (ev.dur_s !== undefined) {
      const ds = reqNum(ev.dur_s, "event.dur_s");
      if (ds < 0) throw new Error(`Invalid event.dur_s: ${ev.dur_s}`);
      return ds;
    }
    if (ev.dur_beats !== undefined) {
      const db = reqNum(ev.dur_beats, "event.dur_beats");
      if (db < 0) throw new Error(`Invalid event.dur_beats: ${ev.dur_beats}`);
      if (!bg) throw new Error(`Event for "${ev.key}" uses dur_beats without beat_grid`);
      if (startPt.musicalPos) {
        return beatsToFrames(bg, startPt.musicalPos.bar1b, startPt.musicalPos.beat1b, db, startPt.musicalPos.beatFrac) / bg.fps;
      }
      return db * (60.0 / bg.bpm);
    }
    return null;
  };

  if (curve === "modulator") {
    if (!modulators || !modulators.modulators || typeof modulators.modulators !== "object") {
      throw new Error(`Event for "${ev.key}" uses modulator curve without modulators`);
    }
    const modName = ev.modulator || ev.source;
    const modArr = modulators.modulators[modName];
    if (!Array.isArray(modArr) || modArr.length === 0) {
      throw new Error(`Unknown or empty modulator "${modName}"`);
    }
    const durS = resolveDurationS();
    const scale = ev.scale !== undefined ? reqNum(ev.scale, "event.scale") : 1.0;
    const base = ev.base !== undefined ? reqNum(ev.base, "event.base") : 0.0;
    const minV = ev.min !== undefined ? reqNum(ev.min, "event.min") : -Infinity;
    const maxV = ev.max !== undefined ? reqNum(ev.max, "event.max") : Infinity;
    const relStartS = startPt.timeS - timeOffsetS;
    const startF = Math.max(0, Math.floor(relStartS * modFps + 1e-9));
    const endF = durS !== null
      ? Math.min(modArr.length - 1, Math.ceil((relStartS + durS) * modFps - 1e-9))
      : (modArr.length - 1);

    if (startF > endF || startF >= modArr.length) {
      return { pts: [[Math.max(0, startPt.timeS), base]], base, combine: ev.combine || "add" };
    }

    const pts = [];
    if (startPt.timeS > 1e-4) {
      pts.push([0, base]);
      pts.push([Math.max(0, startPt.timeS - 1e-4), base]);
    }
    for (let f = startF; f <= endF; f++) {
      let v = base + scale * Number(modArr[f]);
      if (v < minV) v = minV;
      if (v > maxV) v = maxV;
      pts.push([f / modFps + timeOffsetS, v]);
    }
    if (durS !== null) {
      const endS = startPt.timeS + durS;
      pts.push([endS + 1e-4, base]);
    }
    return { pts, base, combine: ev.combine || "add" };
  }

  if (curve === "step" || curve === "hold") {
    const val = ev.value !== undefined ? ev.value : (ev.peak !== undefined ? ev.peak : (isDiscrete ? ev.val : 1.0));
    const durS = resolveDurationS();
    const t0 = startPt.timeS;
    if (isDiscrete) {
      if (durS !== null && durS > 0 && ev.base !== undefined) {
        return { pts: [[t0, val], [t0 + durS, ev.base]], base: ev.base, combine: "override" };
      }
      return { pts: [[t0, val]], base: val, combine: "override" };
    }
    const base = ev.base !== undefined ? reqNum(ev.base, "event.base") : 0.0;
    const valNum = reqNum(val, "event.value");
    if (durS === null || durS <= 0) {
      return { pts: t0 > 1e-4 ? [[0, base], [Math.max(0, t0 - 1e-4), base], [t0, valNum]] : [[t0, valNum]], base, combine: ev.combine || "add" };
    }
    const endS = t0 + durS;
    const pts = t0 > 1e-4
      ? [[0, base], [Math.max(0, t0 - 1e-4), base], [t0, valNum], [Math.max(t0, endS - 1e-4), valNum], [endS, base]]
      : [[t0, valNum], [Math.max(t0, endS - 1e-4), valNum], [endS, base]];
    return { pts, base, combine: ev.combine || "add" };
  }

  if (isDiscrete) {
    throw new Error(`Discrete key "${ev.key}" only supports "step"/"hold" curves, got "${curve}"`);
  }

  if (curve === "ramp" || curve === "linear") {
    const durS = resolveDurationS();
    if (durS === null) throw new Error(`Ramp event for "${ev.key}" requires dur_beats, dur_s, or end_anchor`);
    const fromVal = ev.from !== undefined ? reqNum(ev.from, "event.from") : (ev.base !== undefined ? reqNum(ev.base, "event.base") : 0.0);
    const toVal = ev.to !== undefined ? reqNum(ev.to, "event.to") : (ev.peak !== undefined ? reqNum(ev.peak, "event.peak") : 1.0);
    return {
      pts: [[startPt.timeS, fromVal], [startPt.timeS + durS, toVal]],
      base: fromVal,
      combine: ev.combine || "add",
    };
  }

  if (curve === "ahd") {
    const durS = resolveDurationS();
    let curBeatOffset = 0.0;
    const resolveSpan = (keyS, keyBeats, keyFrac) => {
      if (ev[keyS] !== undefined) {
        const s = reqNum(ev[keyS], `event.${keyS}`);
        if (s < 0) throw new Error(`Invalid negative event.${keyS}: ${s}`);
        return { sec: s, hasExplicit: true };
      }
      if (ev[keyBeats] !== undefined) {
        if (!bg) throw new Error(`Event "${ev.key}" uses ${keyBeats} without beat_grid`);
        const nb = reqNum(ev[keyBeats], `event.${keyBeats}`);
        if (nb < 0) throw new Error(`Invalid negative event.${keyBeats}: ${nb}`);
        let sec;
        if (startPt.musicalPos) {
          sec = beatsToFrames(
            bg,
            startPt.musicalPos.bar1b,
            startPt.musicalPos.beat1b,
            nb,
            startPt.musicalPos.beatFrac + curBeatOffset
          ) / bg.fps;
        } else {
          sec = nb * (60.0 / bg.bpm);
        }
        curBeatOffset += nb;
        return { sec, hasExplicit: true };
      }
      if (ev[keyFrac] !== undefined) {
        if (durS === null) throw new Error(`Event "${ev.key}" uses ${keyFrac} without total duration`);
        const fr = reqNum(ev[keyFrac], `event.${keyFrac}`);
        if (fr < 0) throw new Error(`Invalid negative event.${keyFrac}: ${fr}`);
        return { sec: durS * fr, hasExplicit: true };
      }
      return { sec: null, hasExplicit: false };
    };

    const rAtt = resolveSpan("attack_s", "attack_beats", "attack_frac");
    const rHold = resolveSpan("hold_s", "hold_beats", "hold_frac");
    const rDec = resolveSpan("decay_s", "decay_beats", "decay_frac");

    let attS = rAtt.sec;
    let holdS = rHold.sec;
    let decS = rDec.sec;
    if (!rAtt.hasExplicit && !rHold.hasExplicit && !rDec.hasExplicit) {
      if (durS === null) throw new Error(`AHD event for "${ev.key}" requires dur_beats/dur_s or attack/hold/decay`);
      attS = durS * 0.25;
      holdS = durS * 0.5;
      decS = durS * 0.25;
    } else {
      if (attS === null) attS = 0.0;
      if (decS === null) decS = 0.0;
      if (!rHold.hasExplicit && ev.dur_beats !== undefined && ev.decay_beats !== undefined && startPt.musicalPos) {
        const dbTot = reqNum(ev.dur_beats, "event.dur_beats");
        const decB = reqNum(ev.decay_beats, "event.decay_beats");
        const holdStartFrac = startPt.musicalPos.beatFrac + Math.max(0.0, dbTot - decB);
        decS = beatsToFrames(bg, startPt.musicalPos.bar1b, startPt.musicalPos.beat1b, decB, holdStartFrac) / bg.fps;
      }
      if (holdS === null) {
        holdS = durS !== null ? Math.max(0.0, durS - attS - decS) : 0.0;
      }
    }

    const totalEnvS = attS + holdS + decS;
    if (totalEnvS <= 0) throw new Error(`AHD event for "${ev.key}" resolved to zero duration`);

    const base = ev.base !== undefined ? reqNum(ev.base, "event.base") : 0.0;
    const peak = ev.peak !== undefined ? reqNum(ev.peak, "event.peak") : 1.0;
    const onS = startPt.timeS;
    const endS = onS + totalEnvS;

    const sampleT = new Set([onS, onS + attS, onS + attS + holdS, endS]);
    const steps = Math.max(4, Math.min(240, Math.ceil(totalEnvS * Math.max(sampleFps, bgFps, 24))));
    for (let i = 0; i <= steps; i++) {
      sampleT.add(onS + (totalEnvS * i) / steps);
    }
    const sortedT = Array.from(sampleT).sort((a, b) => a - b);
    const pts = [];
    if (onS > 1e-4) {
      pts.push([0, base]);
      if (attS === 0) pts.push([Math.max(0, onS - 1e-4), base]);
    }
    for (const ts of sortedT) {
      const envVal = ahdEnvelope(ts, onS, attS, holdS, decS);
      pts.push([ts, base + (peak - base) * envVal]);
    }
    if (decS === 0) {
      pts.push([endS + 1e-4, base]);
    }
    return { pts, base, combine: ev.combine || "add" };
  }

  throw new Error(`Unsupported musical event curve "${ev.curve}" for key "${ev.key}"`);
}

/**
 * Compile a declarative musical automate object (`beat_grid`, `sections`, `modulators`, `vocal_timings`,
 * `__flush_sections`, `__flush_anchors`, `events`, `modulator_routes`) into standard `{ key: [[t_sec, val]], __flush }`.
 */
export function compileMusicalAutomate(rawAuto, opts = {}) {
  if (!rawAuto || typeof rawAuto !== "object" || Array.isArray(rawAuto)) {
    throw new Error("Automation must be a JSON object");
  }
  const hasMusical = isMusicalAutomate(rawAuto);

  const rawBg = opts.beatGrid ?? rawAuto.beat_grid;
  const rawSec = opts.sections ?? rawAuto.sections;
  const rawMod = opts.modulators ?? rawAuto.modulators;
  const rawVoc = opts.vocalTimings ?? rawAuto.vocal_timings;
  for (const [label, v] of [["beat_grid", rawBg], ["sections", rawSec], ["modulators", rawMod], ["vocal_timings", rawVoc]]) {
    if (typeof v === "string") {
      throw new Error(`Unresolved file path for "${label}": "${v}". Resolve via resolveAutomateSpec() or pass parsed object.`);
    }
  }

  const bg = rawBg ? beatGridFromDict(rawBg) : null;
  const sections = rawSec || null;
  const modulators = rawMod || null;
  const vocalTimings = rawVoc || null;

  const sampleFps = Number(opts.fps ?? rawAuto.fps ?? (bg && bg.fps) ?? (modulators && modulators.fps) ?? 30);
  if (!Number.isFinite(sampleFps) || sampleFps <= 0) throw new Error(`Invalid fps in musical automate: ${sampleFps}`);
  const bgFps = bg ? bg.fps : sampleFps;
  const modFps = modulators && modulators.fps ? Number(modulators.fps) : bgFps;
  const frameAnchorFps = Number(rawAuto.fps ?? opts.fps ?? bgFps);
  const timeOffsetS = Number(rawAuto.time_offset_s ?? opts.timeOffsetS ?? 0);
  const discreteKeys = opts.discreteKeys instanceof Set ? opts.discreteKeys : new Set();

  if (!hasMusical) {
    const out = {};
    for (const [k, v] of Object.entries(rawAuto)) out[k] = v;
    return {
      compiled: out,
      meta: {
        musical: false,
        bpm: bg ? bg.bpm : null,
        fps: sampleFps,
        beatGridFps: bg ? bg.fps : null,
        modulatorFps: modulators ? modFps : null,
        totalFrames: bg ? bg.totalFrames : null,
        sectionFlushes: 0,
        anchorFlushes: 0,
        eventCount: 0,
        modulatorRouteCount: 0,
      },
    };
  }

  const ctx = { bg, sections, modulators, vocalTimings, bgFps, modFps, sampleFps, frameAnchorFps, timeOffsetS };
  const byKey = new Map();

  for (const [k, v] of Object.entries(rawAuto)) {
    if (AUTOMATE_META_KEYS.has(k)) continue;
    byKey.set(k, [{ pts: v, base: Array.isArray(v) && v.length ? Number(v[0][1]) || 0 : 0, combine: "override" }]);
  }

  const flushTimes = [];
  if (rawAuto.__flush !== undefined) {
    const arr = Array.isArray(rawAuto.__flush) ? rawAuto.__flush : [];
    for (const item of arr) {
      if (typeof item === "number") flushTimes.push(item);
      else if (Array.isArray(item) && item.length === 2 && Number(item[1]) > 0) flushTimes.push(Number(item[0]));
    }
  }
  const secFlushes = Array.isArray(rawAuto.__flush_sections) ? rawAuto.__flush_sections : [];
  for (const secSpec of secFlushes) {
    if (!bg || !sections) throw new Error("__flush_sections requires both beat_grid and sections");
    const anchor = typeof secSpec === "string"
      ? { section: secSpec, delta_bars: 0, beat: 1, beat_frac: 0 }
      : { section: secSpec.section, delta_bars: secSpec.delta_bars || 0, beat: secSpec.beat || 1, beat_frac: secSpec.beat_frac || 0 };
    const pt = resolveAnchorPoint(anchor, ctx);
    if (pt.timeS >= 0) flushTimes.push(+pt.timeS.toFixed(6));
  }
  const ancFlushes = Array.isArray(rawAuto.__flush_anchors) ? rawAuto.__flush_anchors : [];
  for (const anc of ancFlushes) {
    const pt = resolveAnchorPoint(anc, ctx);
    if (pt.timeS >= 0) flushTimes.push(+pt.timeS.toFixed(6));
  }

  const events = Array.isArray(rawAuto.events) ? rawAuto.events : [];
  for (const ev of events) {
    const isDisc = discreteKeys.has(ev.key);
    const layer = compileSingleEvent(ev, ctx, isDisc);
    if (!byKey.has(ev.key)) byKey.set(ev.key, []);
    byKey.get(ev.key).push(layer);
  }

  const routes = Array.isArray(rawAuto.modulator_routes) ? rawAuto.modulator_routes : [];
  for (const rt of routes) {
    const isDisc = discreteKeys.has(rt.key);
    if (isDisc) throw new Error(`modulator_routes cannot target discrete key "${rt.key}"`);
    const layer = compileSingleEvent({ ...rt, curve: "modulator" }, ctx, false);
    if (!byKey.has(rt.key)) byKey.set(rt.key, []);
    byKey.get(rt.key).push(layer);
  }

  const compiled = {};
  for (const [k, layers] of byKey.entries()) {
    if (discreteKeys.has(k)) {
      const merged = [];
      for (const l of layers) merged.push(...l.pts);
      merged.sort((a, b) => a[0] - b[0]);
      compiled[k] = merged.map(([t, v]) => [+t.toFixed(6), v]);
    } else {
      compiled[k] = combineContinuousLayers(layers);
    }
  }

  if (flushTimes.length > 0 || rawAuto.__flush !== undefined) {
    flushTimes.sort((a, b) => a - b);
    const dedupFlush = [];
    for (const t of flushTimes) {
      if (!dedupFlush.length || Math.abs(t - dedupFlush[dedupFlush.length - 1]) >= 1e-4) {
        dedupFlush.push(+t.toFixed(6));
      }
    }
    compiled.__flush = dedupFlush;
  }

  return {
    compiled,
    meta: {
      musical: true,
      bpm: bg ? bg.bpm : (modulators ? modulators.bpm || null : null),
      fps: sampleFps,
      beatGridFps: bg ? bg.fps : null,
      modulatorFps: modulators ? modFps : null,
      totalFrames: bg ? bg.totalFrames : (modulators ? modulators.total_frames || null : null),
      sectionFlushes: secFlushes.length,
      anchorFlushes: ancFlushes.length,
      eventCount: events.length,
      modulatorRouteCount: routes.length,
    },
  };
}
