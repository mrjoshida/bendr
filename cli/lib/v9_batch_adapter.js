/* Adapter converting legacy render_v9_bendr_tasks.mjs manifests into native cli/bendr-render.js --batch manifests. */
import assert from "node:assert/strict";
import path from "node:path";

export const V9_BANNED_GLITCH_PARAMS = [
  "pixelSort",
  "blockShift",
  "bitCrush",
  "moshBlock",
  "driftWarp",
  "fmWarp",
];

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

function assertZeroBannedGlitch(map, ctxLabel = "") {
  for (const k of V9_BANNED_GLITCH_PARAMS) {
    if (map[k] !== undefined && Number(map[k]) !== 0) {
      throw new Error(`Banned glitch parameter "${k}" must be 0 (${ctxLabel})`);
    }
  }
}

function resolvePath(workRoot, relOrAbs) {
  if (!relOrAbs) return null;
  return path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(workRoot, relOrAbs);
}

/**
 * Convert an array of numbered frame paths (or a single string pattern/file) into a pipe-compatible sequence spec.
 */
function resolveSequenceInput(workRoot, rawInput) {
  if (typeof rawInput === "string") return resolvePath(workRoot, rawInput);
  if (!Array.isArray(rawInput) || rawInput.length === 0) {
    throw new Error("Input list must be a non-empty array or path string");
  }
  const absList = rawInput.map((p) => resolvePath(workRoot, p));
  if (absList.length === 1) return absList[0];

  const parsed = absList.map((p) => {
    const dir = path.dirname(p);
    const base = path.basename(p);
    const m = /^(.*?)(\d+)(\.[^.]+)$/.exec(base);
    return m ? { dir, prefix: m[1], num: parseInt(m[2], 10), digits: m[2].length, ext: m[3] } : null;
  });
  if (parsed.every(Boolean)) {
    const p0 = parsed[0];
    const contiguous = parsed.every((x, idx) => (
      x.dir === p0.dir && x.prefix === p0.prefix && x.ext === p0.ext && x.num === p0.num + idx
    ));
    if (contiguous) {
      const padded = absList.some((p) => path.basename(p).slice(p0.prefix.length).startsWith("0"));
      const fmt = padded ? `%0${p0.digits}d` : `%d`;
      return path.join(p0.dir, `${p0.prefix}${fmt}${p0.ext}`);
    }
  }
  throw new Error(`Non-contiguous input frame list cannot be piped as a single sequence: ${absList[0]} .. ${absList[absList.length - 1]}`);
}

function resolveOutputFramesDir(workRoot, rawOutList) {
  if (typeof rawOutList === "string") return { outFrames: resolvePath(workRoot, rawOutList), outFramesStart: 1, outFramesPattern: null };
  if (!Array.isArray(rawOutList) || rawOutList.length === 0) {
    throw new Error("Task output list must be a non-empty array or directory path");
  }
  const absList = rawOutList.map((p) => resolvePath(workRoot, p));
  const first = absList[0];
  const dir = path.dirname(first);
  const base = path.basename(first);
  const m = /^(.*?)(\d+)(\.[^.]+)$/.exec(base);
  const startNum = m ? parseInt(m[2], 10) : 1;
  let outFramesPattern = null;
  if (m) {
    const ext = m[3].toLowerCase() === ".png" ? m[3] : ".png";
    const padded = absList.some((p) => path.basename(p).slice(m[1].length).startsWith("0"));
    const fmt = padded ? `%0${m[2].length}d` : "%d";
    outFramesPattern = `${m[1]}${fmt}${ext}`;
  }
  return { outFrames: dir, outFramesStart: startNum, outFramesPattern };
}

function pushPoint(auto, key, t, val) {
  if (!auto[key]) auto[key] = [];
  auto[key].push([+t.toFixed(6), val]);
}

/**
 * Convert one legacy render_v9_bendr_tasks.mjs task into a native bendr-render.js job spec.
 */
export function convertV9TaskToJob(task, opts = {}) {
  const workRoot = opts.workRoot ? path.resolve(opts.workRoot) : process.cwd();
  const fps = Number(opts.fps || task.fps || 24);
  const width = Number(opts.width || task.width || 1280);
  const height = Number(opts.height || task.height || 720);
  const count = Number(task.count || (Array.isArray(task.frames) ? task.frames.length : 0));
  if (!(count > 0)) throw new Error(`Task "${task.id}" has invalid frame count: ${count}`);
  const startFrame = Number(task.startFrame || 0);
  const duration = count / fps;

  const params = [];
  const automate = {};
  const channels = {};
  const stageEnabled = { sig: true, col: true, glitch: true, lab: true, flow: true, scan: true, dct: true, tdisp: true, melt: true };
  let flowPrime = null;
  let outPaths = null;

  if (task.kind === "analog_hiss") {
    channels.A = resolveSequenceInput(workRoot, task.inA);
    outPaths = resolveOutputFramesDir(workRoot, task.out);
    params.push("A:snowAniso=0.78", "A:trackHunt=0.25", "A:wobbleFreq=0.26");
    const isOverlay = Boolean(task.isOverlay);
    for (let i = 0; i < count; i++) {
      const t = i / fps;
      const fGlobal = startFrame + i;
      const e = Array.isArray(task.amts)
        ? Number(task.amts[i])
        : (task.maxAmt ?? 0.34) * smoothstep(0, Math.max(1, count - 1), i);
      const pulse = 0.5 + 0.5 * Math.sin(2 * Math.PI * (fGlobal / fps) * 1.36667);

      pushPoint(automate, "A:hiss", t, e * (isOverlay ? 1.15 : 0.92));
      pushPoint(automate, "A:snow", t, e * (isOverlay ? 0.90 : 0.65) * (0.85 + 0.30 * pulse));
      pushPoint(automate, "A:signalNoise", t, e * 0.20);
      pushPoint(automate, "A:chromaNoise", t, e * 0.14);
      pushPoint(automate, "A:chromaBleed", t, e * 0.28);
      pushPoint(automate, "A:chromaDelay", t, e * 0.20);
      pushPoint(automate, "A:tracking", t, e * (isOverlay ? 0.16 : 0.22));
      pushPoint(automate, "A:trackPhase", t, (i * 0.019) % 1.0);
      pushPoint(automate, "A:hWobble", t, e * 0.12);
      pushPoint(automate, "A:flutter", t, e * 0.18);
      pushPoint(automate, "grain", t, e * 0.32);
    }
  } else if (task.kind === "melt_bleed_c1") {
    const frames = task.frames || [];
    assert.equal(frames.length, count, `Task "${task.id}" frames length mismatch`);
    channels.A = resolveSequenceInput(workRoot, frames.map((f) => f.srcA));
    outPaths = resolveOutputFramesDir(workRoot, frames.map((f) => f.out));
    params.push(
      "flowField=1", "meltMode=2",
      "A:meltDir=0.18", "A:swirlScale=0.22", "A:swirlSpeed=0.12", "A:flowSharp=0.18",
      "edgeWidth=0.35", "meltSoft=0.68"
    );
    if (task.primeA) {
      flowPrime = {
        A: {
          prev: resolvePath(workRoot, task.primeA),
          ...(task.primeRef ? { ref: resolvePath(workRoot, task.primeRef) } : {}),
        },
      };
    }
    for (let i = 0; i < count; i++) {
      const t = i / fps;
      const fr = frames[i];
      const env = Number(fr.env ?? 0);
      const beatPulse = Number(fr.pulse ?? 0);
      const mosh = clamp(0.68 * env, 0, 0.90);
      assert(mosh < 0.96, "mosh pers must stay < 0.96");
      pushPoint(automate, "A:mosh", t, mosh);
      pushPoint(automate, "A:moshVec", t, round4(0.74 * env + 0.12 * beatPulse));
      pushPoint(automate, "A:flowGain", t, round4(1.0 + 0.25 * env));
      pushPoint(automate, "A:melt", t, round4(0.18 * env));
      pushPoint(automate, "A:swirl", t, round4(0.26 * env));
      pushPoint(automate, "A:flowHue", t, round4(0.14 * env));
      pushPoint(automate, "edgeAmt", t, round4(0.42 * env));
      pushPoint(automate, "edgeHold", t, round4(0.68 * env));
      pushPoint(automate, "edgeChroma", t, round4(0.48 * env));
      pushPoint(automate, "meltHue", t, round4(0.08 * env));
    }
  } else if (task.kind === "fs_flow_spiral") {
    const frames = task.frames || [];
    assert.equal(frames.length, count, `Task "${task.id}" frames length mismatch`);
    channels.A = resolveSequenceInput(workRoot, frames.map((f) => f.srcA));
    outPaths = resolveOutputFramesDir(workRoot, frames.map((f) => f.out));
    const ff = frames[0].flowField ?? 4;
    assert(ff >= 1, "flowField must be >= 1 for liquid FS_FLOW");
    for (let i = 1; i < frames.length; i++) {
      const ffI = frames[i].flowField ?? ff;
      if (ffI !== ff) {
        throw new Error(`Task "${task.id}" changes flowField mid-sequence (${ff} -> ${ffI}); split into separate jobs`);
      }
    }
    params.push(`flowField=${ff}`);
    if (task.primeA) {
      flowPrime = {
        A: {
          prev: resolvePath(workRoot, task.primeA),
          ...(task.primeRef ? { ref: resolvePath(workRoot, task.primeRef) } : {}),
        },
      };
    }
    const neutralChanDefaults = {
      flowGain: 1.0, rGain: 1.0, gGain: 1.0, bGain: 1.0, saturation: 1.0, contrast: 1.0,
      swirlScale: 0.18, swirlSpeed: 0.08, moshBlockSize: 0.68, moshRate: 0.13,
      bleedDir: 0.5, wobbleFreq: 0.2, tearSize: 0.4, dropoutLen: 0.35, creasePos: 0.5,
      wowRate: 0.25, genCount: 1, sortThresh: 0.45, blockSize: 0.35, dotSize: 0.4,
      jitThresh: 0.7, snowAniso: 0.4, echoSpace: 0.3, multiN: 1,
    };
    const keySet = new Set();
    for (const fr of frames) {
      const ca = fr.chanA || {};
      assertZeroBannedGlitch(ca, task.id);
      if (ca.mosh !== undefined) assert(ca.mosh < 0.96, "mosh pers must stay < 0.96");
      for (const k of Object.keys(ca)) keySet.add(k);
    }
    for (let i = 0; i < count; i++) {
      const t = i / fps;
      const ca = frames[i].chanA || {};
      for (const k of keySet) {
        const fallback = Object.prototype.hasOwnProperty.call(neutralChanDefaults, k) ? neutralChanDefaults[k] : 0.0;
        const val = ca[k] !== undefined ? Number(ca[k]) : fallback;
        pushPoint(automate, `A:${k}`, t, val);
      }
    }
  } else if (task.kind === "luma_key_bleed") {
    channels.A = resolveSequenceInput(workRoot, task.inA);
    channels.B = resolveSequenceInput(workRoot, task.inB);
    outPaths = resolveOutputFramesDir(workRoot, task.out);
    params.push(
      "mixKey=1",
      "mixKeySrc=1",
      "mixKeyInv=1",
      `mixKeySoft=${task.mixKeySoft ?? 0.25}`,
      `mixKeyGain=${task.mixKeyGain ?? 0.55}`,
      "mixKeyDens=1"
    );
    for (let i = 0; i < count; i++) {
      const t = i / fps;
      const u = (i + 1) / (count + 1);
      const ab = smoothstep(0, 1, u);
      pushPoint(automate, "abMix", t, ab);
      pushPoint(automate, "mixKeyThresh", t, 1.15 - 1.35 * ab);
    }
  } else if (task.kind === "bridge_liquid_melt") {
    channels.A = resolveSequenceInput(workRoot, task.inA);
    outPaths = resolveOutputFramesDir(workRoot, task.out);
    params.push("A:swirlScale=0.18", "A:swirlSpeed=0.08");
    for (let i = 0; i < count; i++) {
      const t = i / fps;
      const fGlobal = startFrame + i;
      const env = Array.isArray(task.envs) ? Number(task.envs[i]) : smoothstep(0, 16, i);
      const pulse = 0.5 + 0.5 * Math.sin((2 * Math.PI * (fGlobal / fps)) / 0.54878);
      pushPoint(automate, "A:melt", t, env * (0.09 + 0.04 * pulse));
      pushPoint(automate, "A:swirl", t, env * (0.09 + 0.04 * pulse));
      pushPoint(automate, "A:flowStretch", t, env * 0.07);
    }
  } else {
    throw new Error(`Unknown v9 task kind: ${task.kind}`);
  }

  return {
    id: task.id || task.kind,
    neutralBase: true,
    stageEnabled,
    channels,
    ...(flowPrime ? { flowPrime } : {}),
    params,
    automate,
    width,
    height,
    fps,
    duration,
    warmup: 0,
    float16: Boolean(opts.float16 || opts.linearHdr),
    ...(opts.linearHdr ? { linearHdr: true, workingSpace: "linear16f" } : {}),
    seed: opts.seed !== undefined ? Number(opts.seed) : 1985,
    ...outPaths,
  };
}

/**
 * Convert a legacy render_v9_bendr_tasks.mjs manifest into a native cli/bendr-render.js --batch manifest.
 */
export function convertV9ManifestToBatch(manifest, opts = {}) {
  const workRoot = opts.workRoot || manifest.workRoot || process.cwd();
  const fps = Number(opts.fps || 24);
  const width = Number(opts.width || 1280);
  const height = Number(opts.height || 720);
  const seed = opts.seed !== undefined ? Number(opts.seed) : 1985;
  const tasks = manifest.tasks || [];
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new Error("v9 manifest must contain a non-empty tasks array");
  }
  return {
    defaults: {
      fps,
      width,
      height,
      float16: Boolean(opts.float16 || opts.linearHdr),
      ...(opts.linearHdr ? { linearHdr: true, workingSpace: "linear16f" } : {}),
      seed,
      neutralBase: true,
      warmup: 0,
    },
    jobs: tasks.map((t) => convertV9TaskToJob(t, {
      workRoot,
      fps,
      width,
      height,
      seed,
      float16: Boolean(opts.float16),
      linearHdr: Boolean(opts.linearHdr),
    })),
  };
}
