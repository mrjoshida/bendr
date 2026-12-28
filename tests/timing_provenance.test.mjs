/* Phase 4 (P3): Musical timing (BeatGrid, SectionBeat, stem modulators, 5-mutation retime smoke tests,
   zero-drift v09 parity vs mediaphys/timing.py) & deterministic sidecar provenance.json verification. */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  beatGridFromDict,
  resolveMusicalFrame,
  frameToMusicalPos,
  resolveSectionFrame,
  beatsToFrames,
  resolveVocalCue,
  ahdEnvelope,
  nearest,
  prevBefore,
  nextAfter,
  frameToS,
  sToFrame,
  isMusicalAutomate,
  compileMusicalAutomate,
} from "../src/interchange/timing.js";
import {
  PROVENANCE_VERSION,
  getBendrCommit,
  verifyRenderProvenance,
  sha256File,
} from "../cli/lib/provenance.js";
import { startServeDaemon } from "../cli/lib/server.js";

const require = createRequire(import.meta.url);
let playwrightMod = null;
for (const c of [process.env.PLAYWRIGHT_PATH, "playwright"].filter(Boolean)) {
  try { playwrightMod = require(c); break; } catch (_) {}
}
const skipBrowser = playwrightMod ? false : "Playwright not installed";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const CLI = path.join(ROOT, "cli/bendr-render.js");

const V09_BEAT_GRID = "/Users/joshcaldwell/dev/vantest/workspace/shift_engine/v09_beat_grid.json";
const V14_SECTIONS = "/Users/joshcaldwell/dev/vantest/workspace/shift_engine/v14_14_song_sections.json";
const V09_MODULATORS = "/Users/joshcaldwell/dev/vantest/workspace/prod_audio/v09_reaper_modulators_24p.json";
const MEDIAPHYS_ROOT = "/Users/joshcaldwell/dev/vantest/workspace/shift_engine";
const hasV09Fixtures = fs.existsSync(V09_BEAT_GRID) && fs.existsSync(V14_SECTIONS) && fs.existsSync(V09_MODULATORS);

function makeRubatoGrid() {
  const frames = [0, 18, 36, 54, 72, 84, 96, 108];
  const beats = frames.map((fr, idx) => ({
    beat_idx: idx,
    bar_idx: Math.floor(idx / 4),
    beat_in_bar: idx % 4,
    frame: fr,
    time_s: fr / 24.0,
  }));
  return beatGridFromDict({ fps: 24, bpm: 82.0, total_frames: 120, beats });
}

test("timing.js matches mediaphys/tests/test_timing.py across frames, AHD corners, vocal cues, and mixed meter", () => {
  // 1. Frame <-> second identity
  for (const fps of [24.0, 29.97, 30.0]) {
    for (const f of [0, 1, 24, 5800, 6340]) {
      assert.equal(sToFrame(frameToS(f, fps), fps), f);
    }
  }

  // 2. AHD envelope corners + zero-hold peak + negative validation
  const onset = 10.0, att = 2.0, hold = 3.0, dec = 4.0;
  assert.equal(ahdEnvelope(onset - 1.0, onset, att, hold, dec), 0.0);
  assert.equal(ahdEnvelope(onset, onset, att, hold, dec), 0.0);
  assert.ok(Math.abs(ahdEnvelope(onset + 0.5 * att, onset, att, hold, dec) - 0.5) < 1e-6);
  assert.equal(ahdEnvelope(onset + att, onset, att, hold, dec), 1.0);
  assert.equal(ahdEnvelope(onset + att + 0.5 * hold, onset, att, hold, dec), 1.0);
  assert.equal(ahdEnvelope(onset + att + hold, onset, att, hold, dec), 1.0);
  assert.ok(Math.abs(ahdEnvelope(onset + att + hold + 0.5 * dec, onset, att, hold, dec) - 0.5) < 1e-6);
  assert.equal(ahdEnvelope(onset + att + hold + dec, onset, att, hold, dec), 0.0);

  const envArr = ahdEnvelope([9, 10, 11, 12, 15, 17, 19, 25], onset, att, hold, dec);
  assert.ok(envArr instanceof Float32Array);
  const expArr = [0, 0, 0.5, 1, 1, 0.5, 0, 0];
  for (let i = 0; i < expArr.length; i++) assert.ok(Math.abs(envArr[i] - expArr[i]) < 1e-6);

  assert.equal(ahdEnvelope(12.0, 10.0, 2.0, 0.0, 0.0), 1.0);
  assert.equal(ahdEnvelope(12.0, 10.0, 2.0, 0.0, 4.0), 1.0);
  assert.throws(() => ahdEnvelope(10, 10, -0.1, 1, 1));

  // 3. Lookups
  const beats = [1.0, 2.0, 3.5, 5.0];
  assert.equal(nearest(beats, 2.4), 2.0);
  assert.equal(nearest(beats, 2.8), 3.5);
  assert.equal(prevBefore(beats, 1.0), null);
  assert.equal(prevBefore(beats, 2.0), 1.0);
  assert.equal(nextAfter(beats, 2.0), 3.5);
  assert.equal(nextAfter(beats, 5.0), null);

  // 4. Rubato BeatGrid resolve + inverse round-trip
  const bg = makeRubatoGrid();
  assert.deepEqual(resolveMusicalFrame(bg, 1, 1, 0.0), { frameFloat: 0.0, frameInt: 0 });
  assert.deepEqual(resolveMusicalFrame(bg, 1, 2, 0.5), { frameFloat: 27.0, frameInt: 27 });
  assert.deepEqual(resolveMusicalFrame(bg, 2, 1, 0.5), { frameFloat: 78.0, frameInt: 78 });
  assert.deepEqual(resolveMusicalFrame(bg, 2, 1, -0.5), { frameFloat: 63.0, frameInt: 63 });
  assert.deepEqual(resolveMusicalFrame(bg, 1, 3, 2.5), { frameFloat: 78.0, frameInt: 78 });
  assert.deepEqual(resolveMusicalFrame(bg, 1, 1, -1.0, { clamp: true }), { frameFloat: 0.0, frameInt: 0 });
  assert.deepEqual(resolveMusicalFrame(bg, 2, 4, 2.0, { clamp: true }), { frameFloat: 119.0, frameInt: 119 });

  for (const f of [-9.0, 0.0, 27.0, 63.0, 72.0, 78.0, 108.0, 126.0]) {
    const pos = frameToMusicalPos(bg, f);
    const rt = resolveMusicalFrame(bg, pos.bar1b, pos.beat1b, pos.beatFrac);
    assert.ok(Math.abs(rt.frameFloat - f) < 1e-9);
  }

  // 5. Section + span + vocal cue
  assert.equal(beatsToFrames(bg, 1, 1, 2.0), 36.0);
  assert.equal(beatsToFrames(bg, 2, 1, 2.0), 24.0);
  const secs = { sections: [{ id: "V1", start_bar: 1 }, { id: "C1", start_bar: 2 }] };
  assert.deepEqual(resolveSectionFrame(bg, secs, "C1", 0, 2), { frameFloat: 84.0, frameInt: 84 });

  const vt = {
    phrases: [{
      id: "v1_l1", start_s: 1.5, end_s: 3.0,
      words: [{ w: "White", t0: 1.5, t1: 2.0 }, { w: "knuckles,", t0: 2.0, t1: 3.0 }],
    }],
  };
  assert.equal(resolveVocalCue(vt, bg, "v1_l1", { edge: "start" }), 36);
  assert.equal(resolveVocalCue(vt, bg, "v1_l1", { word: "knuckles", edge: "end" }), 72);
  assert.equal(resolveVocalCue(vt, bg, "v1_l1", { word: "knuckles", edge: "end", offsetBeats: 1.0 }), 84);

  // 6. Mixed-meter interior gap raises + post-end extrapolation
  const mixed = beatGridFromDict({
    fps: 24, bpm: 80.0, total_frames: 200,
    beats: [
      [0, 0, 0], [0, 1, 18], [0, 2, 36], [0, 3, 54],
      [1, 0, 72], [1, 1, 90], [1, 2, 108],
      [2, 0, 126], [2, 1, 144], [2, 2, 162],
    ].map(([b, bt, fr], i) => ({ beat_idx: i, bar_idx: b, beat_in_bar: bt, frame: fr, time_s: fr / 24.0 })),
  });
  assert.throws(() => resolveMusicalFrame(mixed, 2, 4, 0.0), /mixed-meter gap/);
  assert.equal(resolveMusicalFrame(mixed, 0, 4, 0.0).frameFloat, -18.0);
  assert.equal(resolveMusicalFrame(mixed, 3, 4, 0.0).frameFloat, 180.0);
  assert.equal(resolveMusicalFrame(mixed, 4, 1, 0.0).frameFloat, 198.0);
});

test("v09 BeatGrid + v14_14_song_sections zero-drift parity (max_abs_err === 0 vs Python mediaphys/timing.py)", {
  skip: hasV09Fixtures ? false : "v09 fixtures not present",
}, () => {
  const bgData = JSON.parse(fs.readFileSync(V09_BEAT_GRID, "utf8"));
  const secData = JSON.parse(fs.readFileSync(V14_SECTIONS, "utf8"));
  const bg = beatGridFromDict(bgData);

  const pyScript = `
import json, sys
sys.path.insert(0, ${JSON.stringify(MEDIAPHYS_ROOT)})
from mediaphys import timing
bg = timing.load_beat_grid(${JSON.stringify(V09_BEAT_GRID)})
secs = json.loads(open(${JSON.stringify(V14_SECTIONS)}).read())
out = {"beats": [], "fracs": [], "sections": [], "spans": []}
for b in bg.beats_1b if False else json.loads(open(${JSON.stringify(V09_BEAT_GRID)}).read())["beats"]:
    bar1, beat1 = int(b["bar_idx"]) + 1, int(b["beat_in_bar"]) + 1
    out["beats"].append([bar1, beat1, list(timing.resolve_musical_frame(bg, bar1, beat1, 0.0))])
for frac in (-0.5, 0.25, 0.5, 0.75, 2.5):
    out["fracs"].append([frac, list(timing.resolve_musical_frame(bg, 80, 1, frac))])
for s in secs["sections"]:
    ff, fi = timing.resolve_section_frame(bg, secs, s["id"], delta_bars=1, beat_1b=2, beat_frac=0.5)
    out["sections"].append([s["id"], ff, fi, timing.beats_to_frames(bg, int(s["start_bar"]), 1, 4.0)])
print(json.dumps(out))
`;
  const pyRes = spawnSync("python3", ["-c", pyScript], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  assert.equal(pyRes.status, 0, pyRes.stderr);
  const expected = JSON.parse(pyRes.stdout);

  let maxAbsFloatErr = 0;
  let maxAbsIntErr = 0;
  for (const [bar1, beat1, [pyF, pyI]] of expected.beats) {
    const js = resolveMusicalFrame(bg, bar1, beat1, 0.0);
    maxAbsFloatErr = Math.max(maxAbsFloatErr, Math.abs(js.frameFloat - pyF));
    maxAbsIntErr = Math.max(maxAbsIntErr, Math.abs(js.frameInt - pyI));
  }
  for (const [frac, [pyF, pyI]] of expected.fracs) {
    const js = resolveMusicalFrame(bg, 80, 1, frac);
    maxAbsFloatErr = Math.max(maxAbsFloatErr, Math.abs(js.frameFloat - pyF));
    maxAbsIntErr = Math.max(maxAbsIntErr, Math.abs(js.frameInt - pyI));
  }
  for (const [secId, pyF, pyI, pySpan] of expected.sections) {
    const js = resolveSectionFrame(bg, secData, secId, 1, 2, 0.5);
    const secStartBar = secData.sections.find((s) => s.id === secId).start_bar;
    const jsSpan = beatsToFrames(bg, secStartBar, 1, 4.0);
    maxAbsFloatErr = Math.max(maxAbsFloatErr, Math.abs(js.frameFloat - pyF), Math.abs(jsSpan - pySpan));
    maxAbsIntErr = Math.max(maxAbsIntErr, Math.abs(js.frameInt - pyI));
  }
  assert.equal(maxAbsIntErr, 0, `Expected 0 frame drift, got int err=${maxAbsIntErr}`);
  assert.ok(maxAbsFloatErr < 1e-10, `Expected float err < 1e-10, got ${maxAbsFloatErr}`);
});

test("Musical automate 5-mutation retime suite (+2 bars, -1 bar, 0.95x, 1.08x, +4 bars before Bridge)", {
  skip: hasV09Fixtures ? false : "v09 fixtures not present",
}, () => {
  const baseBg = JSON.parse(fs.readFileSync(V09_BEAT_GRID, "utf8"));
  const baseSecs = JSON.parse(fs.readFileSync(V14_SECTIONS, "utf8"));
  const baseMods = JSON.parse(fs.readFileSync(V09_MODULATORS, "utf8"));

  const resizeMods = (mods, newTotal) => {
    const copy = JSON.parse(JSON.stringify(mods));
    copy.total_frames = newTotal;
    for (const [k, arr] of Object.entries(copy.modulators)) {
      if (arr.length > newTotal) copy.modulators[k] = arr.slice(0, newTotal);
      else if (arr.length < newTotal) {
        const last = arr[arr.length - 1];
        while (arr.length < newTotal) arr.push(last);
      }
    }
    return copy;
  };

  const shiftIntro = (deltaBars) => {
    const bg = JSON.parse(JSON.stringify(baseBg));
    const secs = JSON.parse(JSON.stringify(baseSecs));
    const fps = bg.fps;
    const barF = bg.bar_period_frames || 70.2439;
    const shiftF = Math.round(deltaBars * barF);
    const shiftS = shiftF / fps;
    const deltaBeats = deltaBars * 4;
    let newBeats = [];
    if (deltaBars > 0) {
      const step = shiftF / deltaBeats;
      for (let i = 0; i < deltaBeats; i++) {
        const fr = Math.round(i * step);
        newBeats.push({ beat_idx: i, bar_idx: Math.floor(i / 4), beat_in_bar: i % 4, frame: fr, time_s: fr / fps });
      }
      for (const b of bg.beats) {
        newBeats.push({
          ...b, beat_idx: b.beat_idx + deltaBeats, bar_idx: b.bar_idx + deltaBars,
          frame: b.frame + shiftF, time_s: b.time_s + shiftS,
        });
      }
    } else {
      const drop = -deltaBeats;
      for (const b of bg.beats.slice(drop)) {
        newBeats.push({
          ...b, beat_idx: b.beat_idx - drop, bar_idx: b.bar_idx + deltaBars,
          frame: Math.max(0, b.frame + shiftF), time_s: Math.max(0, b.time_s + shiftS),
        });
      }
    }
    bg.beats = newBeats;
    bg.total_frames += shiftF;
    bg.total_beats = newBeats.length;
    bg.total_bars += deltaBars;
    for (const s of secs.sections) {
      if (s.id === "Intro") s.end_bar += deltaBars;
      else { s.start_bar += deltaBars; s.end_bar += deltaBars; }
    }
    return { bg, secs, mods: resizeMods(baseMods, bg.total_frames) };
  };

  const scaleTempo = (scale) => {
    const durScale = 1 / scale;
    const bg = JSON.parse(JSON.stringify(baseBg));
    const secs = JSON.parse(JSON.stringify(baseSecs));
    let prevF = -1;
    bg.beats = bg.beats.map((b) => {
      let fr = Math.round(b.frame * durScale);
      if (fr <= prevF) fr = prevF + 1;
      prevF = fr;
      return { ...b, frame: fr, time_s: b.time_s * durScale };
    });
    bg.total_frames = Math.max(prevF + 2, Math.round(bg.total_frames * durScale));
    bg.bpm *= scale;
    return { bg, secs, mods: resizeMods(baseMods, bg.total_frames) };
  };

  const insertBeforeBridge = (extraBars) => {
    const bg = JSON.parse(JSON.stringify(baseBg));
    const secs = JSON.parse(JSON.stringify(baseSecs));
    const fps = bg.fps;
    const bridgeBarIdx = secs.sections.find((s) => s.id === "Bridge").start_bar - 1;
    const splitIdx = bg.beats.findIndex((b) => b.bar_idx === bridgeBarIdx && b.beat_in_bar === 0);
    const extraBeats = extraBars * 4;
    const localBeatF = bg.beats[splitIdx].frame - bg.beats[splitIdx - 1].frame;
    const shiftF = Math.round(extraBeats * localBeatF);
    const baseF = bg.beats[splitIdx].frame;
    const baseS = bg.beats[splitIdx].time_s;
    const newBeats = bg.beats.slice(0, splitIdx);
    for (let i = 0; i < extraBeats; i++) {
      let fr = baseF + Math.round(i * localBeatF);
      if (fr <= newBeats[newBeats.length - 1].frame) fr = newBeats[newBeats.length - 1].frame + 1;
      newBeats.push({ beat_idx: splitIdx + i, bar_idx: bridgeBarIdx + Math.floor(i / 4), beat_in_bar: i % 4, frame: fr, time_s: baseS + (fr - baseF) / fps });
    }
    for (const b of bg.beats.slice(splitIdx)) {
      let fr = b.frame + shiftF;
      if (fr <= newBeats[newBeats.length - 1].frame) fr = newBeats[newBeats.length - 1].frame + 1;
      newBeats.push({ ...b, beat_idx: b.beat_idx + extraBeats, bar_idx: b.bar_idx + extraBars, frame: fr, time_s: fr / fps });
    }
    bg.beats = newBeats;
    bg.total_frames += shiftF;
    for (const s of secs.sections) {
      if (s.start_bar > secs.sections.find((x) => x.id === "Bridge").start_bar) {
        s.start_bar += extraBars; s.end_bar += extraBars;
      } else if (s.id === "Bridge") {
        s.start_bar += extraBars; s.end_bar += extraBars;
      }
    }
    return { bg, secs, mods: resizeMods(baseMods, bg.total_frames) };
  };

  const specTemplate = {
    __flush_sections: ["Bridge", "Liftoff", "Space"],
    events: [
      { key: "A:mosh", anchor: { section: "Liftoff", delta_bars: 1, beat: 1, beat_frac: 0.5 }, dur_beats: 4, curve: "ahd", base: 0.0, peak: 0.85 },
      { key: "abMix", anchor: { section: "Bridge", beat: 1 }, dur_beats: 4, curve: "linear", from: 0.0, to: 1.0 },
    ],
    modulator_routes: [
      { key: "A:saturation", modulator: "kick_onset", anchor: { section: "Liftoff", beat: 1 }, dur_beats: 4, base: 1.0, scale: 0.5, min: 1.0, max: 2.0 },
    ],
  };

  const baseRes = compileMusicalAutomate(specTemplate, { beatGrid: baseBg, sections: baseSecs, modulators: baseMods }).compiled;
  const muts = [
    ["+2 bars", shiftIntro(2)],
    ["-1 bar", shiftIntro(-1)],
    ["0.95x tempo", scaleTempo(0.95)],
    ["1.08x tempo", scaleTempo(1.08)],
    ["+4 bars pre-Bridge", insertBeforeBridge(4)],
  ];

  assert.equal(isMusicalAutomate(specTemplate), true);
  assert.equal(isMusicalAutomate({ abMix: [[0, 0], [1, 1]] }), false);

  for (const [label, { bg, secs, mods }] of muts) {
    const maxSec = bg.total_frames / bg.fps + 2;
    const { compiled, meta } = compileMusicalAutomate(specTemplate, { beatGrid: bg, sections: secs, modulators: mods });
    assert.equal(meta.musical, true, label);
    assert.equal(compiled.__flush.length, 3, `${label}: expected 3 section flushes`);
    const expSecFlushes = ["Bridge", "Liftoff", "Space"].map((sid) => {
      const fr = resolveSectionFrame(beatGridFromDict(bg), secs, sid).frameInt;
      return +(fr / bg.fps).toFixed(6);
    });
    assert.deepEqual(compiled.__flush, expSecFlushes, `${label}: section flushes must match exact re-timed BeatGrid`);
    for (let i = 1; i < compiled.__flush.length; i++) {
      assert.ok(compiled.__flush[i] > compiled.__flush[i - 1], `${label}: flushes must strictly increase`);
      assert.ok(compiled.__flush[i] <= maxSec, `${label}: flush in bounds`);
    }
    // Verify timestamps actually shifted away from base v09
    assert.notDeepEqual(compiled.__flush, baseRes.__flush, `${label}: section flushes must re-time`);
    for (const k of ["A:mosh", "abMix", "A:saturation"]) {
      const pts = compiled[k];
      assert.ok(pts.length >= 2, `${label} ${k}`);
      for (let i = 1; i < pts.length; i++) {
        assert.ok(pts[i][0] >= pts[i - 1][0], `${label} ${k}: non-decreasing time`);
        assert.ok(Number.isFinite(pts[i][1]), `${label} ${k}: finite value`);
      }
    }
  }
});

test("compileMusicalAutomate edge cases: fps !== bg.fps, AHD corners, vocal anchor, mid-song modulator brackets", () => {
  // 24p BeatGrid (6 frames/beat = 0.25s/beat) + 24p modulators, rendered at 30fps!
  const beats = Array.from({ length: 16 }, (_, i) => ({
    beat_idx: i, bar_idx: Math.floor(i / 4), beat_in_bar: i % 4, frame: i * 6, time_s: (i * 6) / 24,
  }));
  const bg24 = { fps: 24, bpm: 240, total_frames: 96, beats };
  const secs = { sections: [{ id: "Intro", start_bar: 1 }, { id: "Verse", start_bar: 2 }, { id: "Chorus", start_bar: 3 }] };
  const mods24 = {
    fps: 24,
    total_frames: 96,
    modulators: {
      env: Array.from({ length: 96 }, (_, f) => (f >= 24 && f < 48 ? 0.8 : 0.0)),
    },
  };
  const vt = {
    phrases: [{
      id: "v1_l1", start_s: 1.5, end_s: 3.0,
      words: [{ w: "White", t0: 1.5, t1: 2.0 }, { w: "knuckles,", t0: 2.0, t1: 2.5 }],
    }],
  };

  const { compiled } = compileMusicalAutomate({
    __flush_sections: ["Verse", "Chorus"],
    events: [
      // Verse beat 1 = frame 24 @ 24fps = 1.0s even when render fps is 30!
      { key: "A:hue", anchor: { section: "Verse", beat: 1 }, dur_beats: 2, attack_s: 0, hold_s: 0.25, decay_s: 0, curve: "ahd", base: 0.1, peak: 0.9 },
      // Non-zero beat_frac + beat-based attack/decay (hold omitted -> computed remainder)
      { key: "A:mosh", anchor: { section: "Verse", beat: 1, beat_frac: 0.5 }, dur_beats: 3, attack_beats: 1, decay_beats: 1, curve: "ahd", base: 0.0, peak: 1.0 },
      // Vocal anchor: "knuckles" end @ 2.5s = 60f + 1 beat (6f = 0.25s) -> 2.75s
      { key: "abMix", anchor: { vocal_phrase: "v1_l1", word: "knuckles", edge: "end", offset_beats: 1.0 }, dur_beats: 1, curve: "linear", from: 0.0, to: 1.0 },
    ],
    modulator_routes: [
      // Mid-song modulator spanning Verse (1.0s..2.0s) must bracket with base outside [1.0, 2.0]
      { key: "A:saturation", modulator: "env", anchor: { section: "Verse", beat: 1 }, dur_beats: 4, base: 1.0, scale: 0.5 },
    ],
  }, { beatGrid: bg24, sections: secs, modulators: mods24, vocalTimings: vt, fps: 30 });

  assert.deepEqual(compiled.__flush, [1, 2]);
  // Zero-attack onS=1.0s emits [0, 0.1] and steps cleanly from [0.9999, 0.1] to [1.0, 0.9], zero-decay drops after 1.25s
  assert.deepEqual(compiled["A:hue"][0], [0, 0.1]);
  assert.ok(Math.abs(compiled["A:hue"][1][0] - 0.9999) < 1e-6 && compiled["A:hue"][1][1] === 0.1);
  assert.ok(compiled["A:hue"].some(([t, v]) => t === 1 && v === 0.9));
  assert.ok(Math.abs(compiled["A:hue"][compiled["A:hue"].length - 1][0] - 1.2501) < 1e-6);
  assert.equal(compiled["A:hue"][compiled["A:hue"].length - 1][1], 0.1);
  // AHD with beat_frac=0.5: starts at 1.125s, hits 1.0 after 1 beat @ 1.375s, holds 1 beat -> 1.625s, decays 1 beat -> 1.875s
  const mosh = compiled["A:mosh"];
  assert.ok(mosh.some(([t, v]) => Math.abs(t - 1.125) < 1e-6 && v === 0));
  assert.ok(mosh.some(([t, v]) => Math.abs(t - 1.375) < 1e-6 && v === 1));
  assert.ok(mosh.some(([t, v]) => Math.abs(t - 1.625) < 1e-6 && v === 1));
  assert.ok(mosh.some(([t, v]) => Math.abs(t - 1.875) < 1e-6 && v === 0));
  // Vocal anchor starts at t=2.75s
  assert.ok(Math.abs(compiled.abMix[0][0] - 2.75) < 1e-6);
  // Mid-song modulator must stay at base=1.0 at t=0 and return to base=1.0 right after endS=2.0s
  const sat = compiled["A:saturation"];
  assert.equal(sat[0][0], 0);
  assert.equal(sat[0][1], 1.0);
  assert.ok(sat.some(([t, v]) => Math.abs(t - 1.0) < 1e-6 && Math.abs(v - 1.4) < 1e-5));
  assert.equal(sat[sat.length - 1][1], 1.0);
  assert.ok(sat[sat.length - 1][0] > 2.0);
});

test("getBendrCommit reads PIN.json when .git is absent in vendored subset", () => {
  const tmpPinDir = fs.mkdtempSync(path.join(os.tmpdir(), "bendr-pin-commit-"));
  try {
    fs.writeFileSync(path.join(tmpPinDir, "PIN.json"), JSON.stringify({
      commit: "0123456789abcdef0123456789abcdef01234567",
      branch: "main",
    }));
    assert.deepEqual(getBendrCommit(tmpPinDir), {
      commit: "0123456789abcdef0123456789abcdef01234567",
      dirty: false,
    });
  } finally {
    fs.rmSync(tmpPinDir, { recursive: true, force: true });
  }
});

test("CLI musical --automate + bit-identical provenance.json across runs + fail-closed verifier + --no-provenance", {
  skip: skipBrowser,
}, () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bendr-prov-"));
  const autoPath = path.join(tmpRoot, "musical_auto.json");
  const bgPath = path.join(tmpRoot, "bg.json");
  const secPath = path.join(tmpRoot, "secs.json");
  const modPath = path.join(tmpRoot, "mods.json");
  const outDirA = path.join(tmpRoot, "run_a");
  const outDirB = path.join(tmpRoot, "run_b");
  const outNoProv = path.join(tmpRoot, "run_noprov");
  const outCustomDir = path.join(tmpRoot, "run_custom");
  const customProvPath = path.join(tmpRoot, "custom_sidecar.json");

  try {
    // 2 bars @ 24fps (18f/beat -> 0.75s/beat, bar 2 = 3.0s)
    const beats = Array.from({ length: 8 }, (_, i) => ({
      beat_idx: i, bar_idx: Math.floor(i / 4), beat_in_bar: i % 4, frame: i * 6, time_s: (i * 6) / 24,
    }));
    fs.writeFileSync(bgPath, JSON.stringify({ fps: 24, bpm: 240, total_frames: 48, beats }));
    fs.writeFileSync(secPath, JSON.stringify({ sections: [{ id: "Intro", start_bar: 1 }, { id: "Drop", start_bar: 2 }] }));
    fs.writeFileSync(modPath, JSON.stringify({
      fps: 24, total_frames: 48,
      modulators: { kick_onset: Array.from({ length: 48 }, (_, f) => (f % 6 === 0 ? 1.0 : 0.1)) },
    }));
    fs.writeFileSync(autoPath, JSON.stringify({
      beat_grid: "bg.json",
      sections: "secs.json",
      modulators: "mods.json",
      __flush_sections: ["Drop"],
      events: [
        { key: "A:hue", anchor: { section: "Drop", beat: 1 }, dur_beats: 2, curve: "ahd", base: 0.0, peak: 0.45 },
      ],
      modulator_routes: [
        { key: "A:saturation", modulator: "kick_onset", anchor: { section: "Intro", beat: 1 }, dur_beats: 4, base: 1.0, scale: 0.5 },
      ],
    }));

    const runArgs = (outDir, extra = []) => JSON.parse(execFileSync(process.execPath, [
      CLI,
      "--preset", "CLEAN FEED",
      "--linear-hdr",
      "--seed", "1985",
      "--width", "160", "--height", "90", "--fps", "24", "--duration", "0.5",
      "--automate", autoPath,
      "--out-frames", outDir,
      "--json",
      ...extra,
    ], { cwd: ROOT, env: process.env, encoding: "utf8", timeout: 120000 }));

    const resA = runArgs(outDirA);
    const resB = runArgs(outDirB);
    assert.equal(resA.ok, true);
    assert.equal(resA.timing.musical, true);
    assert.equal(resA.timing.sectionFlushes, 1);
    assert.equal(resA.flushes, 0); // Drop is at t=1.0s (beyond 0.5s clip), so timing resolves cleanly while clip stays deterministic

    const provPathA = path.join(outDirA, "provenance.json");
    const provPathB = path.join(outDirB, "provenance.json");
    assert.equal(resA.outputs.provenance, provPathA);
    assert.ok(fs.existsSync(provPathA) && fs.existsSync(provPathB));

    // Bit-identical provenance.json bytes & SHA-256 digests across separate runs/directories!
    const bytesA = fs.readFileSync(provPathA);
    const bytesB = fs.readFileSync(provPathB);
    assert.equal(Buffer.compare(bytesA, bytesB), 0, "provenance.json must be byte-identical across repeated runs");
    assert.equal(resA.provenanceSha256, resB.provenanceSha256);

    const parsedA = JSON.parse(bytesA.toString("utf8"));
    assert.equal(parsedA.version, PROVENANCE_VERSION);
    assert.equal(parsedA.workingSpace, "linear16f");
    assert.equal(parsedA.float16, true);
    assert.equal(parsedA.seed, 1985);
    assert.ok(parsedA.params_schema_sha256);
    assert.ok(parsedA.inputs_sha256.timing_beat_grid.sha256 === sha256File(bgPath));
    assert.ok(parsedA.inputs_sha256.timing_sections.sha256 === sha256File(secPath));
    assert.ok(parsedA.inputs_sha256.timing_modulators.sha256 === sha256File(modPath));
    assert.equal(parsedA.outputs_sha256.framesDir.count, 12);

    // Fail-closed provenance verification: intact passes, tampered frame fails, missing frame fails
    verifyRenderProvenance(provPathA, { repoRoot: ROOT });

    const frame3 = path.join(outDirB, "frame_000003.png");
    const origBuf = fs.readFileSync(frame3);
    const tampered = Buffer.from(origBuf);
    tampered[tampered.length - 1] ^= 0xff;
    fs.writeFileSync(frame3, tampered);
    assert.throws(() => verifyRenderProvenance(provPathB, { repoRoot: ROOT }), /SHA-256 mismatch/);

    fs.unlinkSync(frame3);
    assert.throws(() => verifyRenderProvenance(provPathB, { repoRoot: ROOT }), /count mismatch|missing output frame/i);

    // Verify tampering output manifest_sha256 or count is also rejected fail-closed
    const tamperedManifestProv = path.join(tmpRoot, "bad_manifest_prov.json");
    const badManifest = JSON.parse(JSON.stringify(parsedA));
    badManifest.outputs_sha256.framesDir.manifest_sha256 = "0".repeat(64);
    fs.writeFileSync(tamperedManifestProv, JSON.stringify(badManifest));
    assert.throws(() => verifyRenderProvenance(tamperedManifestProv, { repoRoot: ROOT, outputTargets: { framesDir: outDirA } }), /manifest/i);

    const badCount = JSON.parse(JSON.stringify(parsedA));
    badCount.outputs_sha256.framesDir.count = 999;
    const badCountProv = path.join(tmpRoot, "bad_count_prov.json");
    fs.writeFileSync(badCountProv, JSON.stringify(badCount));
    assert.throws(() => verifyRenderProvenance(badCountProv, { repoRoot: ROOT, outputTargets: { framesDir: outDirA } }), /count mismatch/i);

    // Changing --param updates provenance.json config & config_sha256
    const outHueDir = path.join(tmpRoot, "run_hue");
    const resHue = runArgs(outHueDir, ["--param", "A:hue=0.25"]);
    assert.notEqual(resHue.provenanceSha256, resA.provenanceSha256);
    const parsedHue = JSON.parse(fs.readFileSync(path.join(outHueDir, "provenance.json"), "utf8"));
    assert.notEqual(parsedHue.config_sha256, parsedA.config_sha256);
    verifyRenderProvenance(path.join(outHueDir, "provenance.json"), { repoRoot: ROOT });

    // Image sequence input (--video seq_%03d.png) is hashed deterministically in inputs_sha256
    const seqDir = path.join(tmpRoot, "seq_in");
    fs.mkdirSync(seqDir, { recursive: true });
    for (let i = 1; i <= 4; i++) {
      fs.copyFileSync(path.join(outDirA, `frame_${String(i).padStart(6, "0")}.png`), path.join(seqDir, `seq_${String(i).padStart(3, "0")}.png`));
    }
    const outSeqDir = path.join(tmpRoot, "run_seq");
    const resSeq = JSON.parse(execFileSync(process.execPath, [
      CLI,
      "--preset", "CLEAN FEED", "--seed", "1985",
      "--video", path.join(seqDir, "seq_%03d.png"),
      "--width", "160", "--height", "90", "--fps", "24", "--duration", "0.25",
      "--out-frames", outSeqDir, "--json",
    ], { cwd: ROOT, env: process.env, encoding: "utf8", timeout: 120000 }));
    assert.equal(resSeq.ok, true);
    const seqProv = JSON.parse(fs.readFileSync(resSeq.outputs.provenance, "utf8"));
    assert.equal(seqProv.inputs_sha256.channel_A.kind, "sequence");
    assert.equal(seqProv.inputs_sha256.channel_A.count, 4);
    assert.ok(seqProv.inputs_sha256.channel_A.manifest_sha256);

    // Failed rerender in an existing --out-frames directory removes any stale provenance.json
    assert.ok(fs.existsSync(provPathA));
    const failRes = spawnSync(process.execPath, [
      CLI, "--preset", "CLEAN FEED", "--seed", "1985",
      "--automate", autoPath,
      "--param", "A:hue=0.1",
      "--strict",
      "--shutter-angle", "180", "--shutter-subframes", "1", "--shutter-strict",
      "--width", "160", "--height", "90", "--fps", "24", "--duration", "0.5",
      "--out-frames", outDirA,
    ], { cwd: ROOT, env: process.env, encoding: "utf8" });
    assert.notEqual(failRes.status, 0);
    // Test mid-execute failure clearing stale provenance by passing invalid runtime timeout (0.001 -> fails mid-render)
    // Note: above validation failure exits before execute; write sentinel + induce runtime failure with --video missing codec/timeout
    fs.writeFileSync(provPathA, JSON.stringify({ stale: true }));
    const runtimeFail = spawnSync(process.execPath, [
      CLI, "--preset", "CLEAN FEED", "--seed", "1985",
      "--source", "synth", "--timeout", "0.001",
      "--width", "160", "--height", "90", "--fps", "24", "--duration", "5",
      "--out-frames", outDirA,
    ], { cwd: ROOT, env: process.env, encoding: "utf8", timeout: 30000 });
    assert.notEqual(runtimeFail.status, 0);
    assert.equal(fs.existsSync(provPathA), false, "failed render must clear stale provenance.json");

    // --no-provenance suppresses sidecar, --provenance writes to explicit custom path
    const resNo = runArgs(outNoProv, ["--no-provenance"]);
    assert.equal(resNo.outputs.provenance, null);
    assert.equal(fs.existsSync(path.join(outNoProv, "provenance.json")), false);

    const resCust = runArgs(outCustomDir, ["--provenance", customProvPath]);
    assert.equal(resCust.outputs.provenance, customProvPath);
    assert.ok(fs.existsSync(customProvPath));
    verifyRenderProvenance(customProvPath, { repoRoot: ROOT, outputTargets: { framesDir: outCustomDir } });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("--serve --work-dir sandbox blocks escaping nested automate.beat_grid, non-string provenance, dangling symlinks, and /export-fcp escapes", {
  skip: skipBrowser,
}, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "bendr-serve-p4-"));
  const outsideBg = path.join(os.tmpdir(), `bendr-outside-bg-${Date.now()}.json`);
  const outsideTarget = path.join(os.tmpdir(), `bendr-outside-sym-${Date.now()}`);
  const danglingSym = path.join(workDir, "dangling_out");
  fs.writeFileSync(outsideBg, JSON.stringify({ fps: 24, bpm: 120, total_frames: 24, beats: [{ beat_idx: 0, bar_idx: 0, beat_in_bar: 0, frame: 0, time_s: 0 }] }));
  fs.symlinkSync(outsideTarget, danglingSym);

  const { readyInfo, shutdown } = await startServeDaemon({ host: "127.0.0.1", port: 0, workDir });
  try {
    const hdr = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${readyInfo.authToken}`,
    };
    const r1 = await fetch(`${readyInfo.url}/render`, {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        preset: "CLEAN FEED", seed: 42,
        outFrames: path.join(workDir, "ok_frames"),
        provenance: "/tmp/evil_prov_escape.json",
      }),
    });
    assert.equal(r1.status, 403);

    const r1b = await fetch(`${readyInfo.url}/render`, {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        preset: "CLEAN FEED", seed: 42,
        outFrames: path.join(workDir, "ok_frames"),
        provenance: ["/tmp/evil_prov_array.json"],
      }),
    });
    assert.equal(r1b.status, 400);

    const r1c = await fetch(`${readyInfo.url}/dry-run`, {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        preset: "CLEAN FEED", seed: 42,
        outFrames: path.join(danglingSym, "frames"),
      }),
    });
    assert.equal(r1c.status, 403);

    const r2 = await fetch(`${readyInfo.url}/dry-run`, {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        preset: "CLEAN FEED", seed: 42,
        automate: {
          beat_grid: outsideBg,
          events: [{ key: "A:hue", anchor: { bar: 1, beat: 1 }, dur_beats: 1, curve: "ahd" }],
        },
        outFrames: path.join(workDir, "ok_frames"),
      }),
    });
    assert.equal(r2.status, 403);

    const r3 = await fetch(`${readyInfo.url}/export-fcp`, {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        preset: "CLEAN FEED",
        automate: {
          beat_grid: outsideBg,
          events: [{ key: "A:hue", anchor: { bar: 1, beat: 1 }, dur_beats: 1, curve: "ahd" }],
        },
      }),
    });
    assert.equal(r3.status, 403);
  } finally {
    await shutdown("test");
    try { fs.unlinkSync(outsideBg); } catch (_) {}
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
