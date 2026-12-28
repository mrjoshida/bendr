/* Zero-browser introspection (--describe) and job validation (--dry-run) built directly on BENDR's schema & presets. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BENDR_VERSION } from "../../src/core/version.js";
import { P, SECTIONS, PLIST, buildParamsSchema } from "../../src/core/params.js";
import { VALID_CHANNELS, CHAIN_STAGES, DISCRETE_SWITCHES, CLI_DISCRETE_SPECS, parseDiscreteValue, parseFlushEvents } from "../../src/core/discrete.js";
import { PRESETS } from "../../src/presets/builtins.js";
import { extractFcpxmlCuts } from "./fcpxml_cuts.js";
import { probeMedia, hasFfmpegTools } from "./media_pipe.js";
import { isMusicalAutomate, compileMusicalAutomate } from "../../src/interchange/timing.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

export const CLI_CAPABILITIES = {
  version: BENDR_VERSION,
  float16: true,
  linearHdr: true,
  workingSpaces: ["srgb8", "linear16f"],
  prores: ["hq", "4444"],
  mp4: true,
  pngSequence: ["8bit", "16bit"],
  exrSequence: true,
  shutterIntegration: true,
  musicalTiming: true,
  provenance: true,
  pipedInputs: ["video", "prores", "image-sequence", "still", "exr"],
  batch: true,
  serve: true,
  contactSheet: true,
  fcpxmlCuts: true,
  fcpExport: ["moef", "fcpxml-rig"],
  deterministicSeed: true,
};

export function loadSchemaObject() {
  const schemaPath = path.join(ROOT, "dist/params_schema.json");
  if (fs.existsSync(schemaPath)) {
    return JSON.parse(fs.readFileSync(schemaPath, "utf8"));
  }
  const presets = PRESETS.map((p, index) => ({ index, name: p[0] }));
  return buildParamsSchema({ discrete: DISCRETE_SWITCHES, cliDiscrete: CLI_DISCRETE_SPECS, presets });
}

export function matchPreset(query) {
  if (query === undefined || query === null || query === "") return null;
  if (typeof query === "number" && Number.isInteger(query)) {
    return PRESETS[query] ? { index: query, name: PRESETS[query][0] } : null;
  }
  const q = String(query).toLowerCase();
  const exact = PRESETS.findIndex((p) => p[0].toLowerCase() === q);
  if (exact >= 0) return { index: exact, name: PRESETS[exact][0] };
  const sub = PRESETS.findIndex((p) => p[0].toLowerCase().includes(q));
  return sub >= 0 ? { index: sub, name: PRESETS[sub][0] } : null;
}

/**
 * Return structured metadata for --describe [filter].
 * Filters:
 *  - "" / null / "all": full schema, presets, capabilities
 *  - "presets": preset list only
 *  - "params": parameter list only
 *  - "sections": section list only
 *  - "discrete": discrete switch + CLI mixer key specs
 *  - "capabilities": CLI capability summary
 *  - "section=<id>": section metadata + params in that section
 *  - "param=<query>": params matching substring on id or label
 *  - "preset=<query>": presets matching substring
 */
export function describeEngine(filter = "") {
  const schema = loadSchemaObject();
  const presets = schema.presets || PRESETS.map((p, index) => ({ index, name: p[0] }));
  const tools = hasFfmpegTools();
  const capabilities = { ...CLI_CAPABILITIES, ffmpeg: tools.ffmpeg, ffprobe: tools.ffprobe };

  const f = String(filter || "").trim();
  if (!f || f === "all") {
    return {
      ok: true,
      version: schema.version,
      capabilities,
      counts: {
        sections: schema.sections.length,
        params: schema.params.length,
        discrete: Object.keys(schema.discrete).length,
        cliDiscrete: Object.keys(schema.cliDiscrete).length,
        presets: presets.length,
      },
      sections: schema.sections,
      params: schema.params,
      discrete: schema.discrete,
      cliDiscrete: schema.cliDiscrete,
      presets,
    };
  }
  if (f === "presets") return { ok: true, version: schema.version, count: presets.length, presets };
  if (f === "params") return { ok: true, version: schema.version, count: schema.params.length, params: schema.params };
  if (f === "sections") return { ok: true, version: schema.version, count: schema.sections.length, sections: schema.sections };
  if (f === "discrete") return { ok: true, version: schema.version, discrete: schema.discrete, cliDiscrete: schema.cliDiscrete };
  if (f === "capabilities") return { ok: true, version: schema.version, capabilities };
  if (f === "fcp") {
    const mapPath = path.join(ROOT, "dist/fcp_mapping.json");
    if (!fs.existsSync(mapPath)) {
      throw new Error("FCP mapping file dist/fcp_mapping.json not found");
    }
    const fcpMap = JSON.parse(fs.readFileSync(mapPath, "utf8"));
    return {
      ok: true,
      version: fcpMap.version,
      groupUUID: fcpMap.groupUUID,
      counts: fcpMap.counts,
      signalOrder: fcpMap.signalOrder,
      plugins: Object.values(fcpMap.plugins).map((p) => ({
        name: p.name,
        uuid: p.uuid,
        type: p.type,
        signalOrder: p.signalOrder,
        paramCount: p.paramCount,
        desc: p.desc,
      })),
    };
  }

  const eq = f.indexOf("=");
  if (eq > 0) {
    const kind = f.slice(0, eq).toLowerCase();
    const q = f.slice(eq + 1).trim().toLowerCase();
    if (kind === "section") {
      const secs = schema.sections.filter((s) => s.id.toLowerCase() === q || s.id.toLowerCase().includes(q) || s.name.toLowerCase().includes(q));
      const secIds = new Set(secs.map((s) => s.id));
      const params = schema.params.filter((p) => secIds.has(p.section));
      return { ok: true, version: schema.version, filter: f, sections: secs, count: params.length, params };
    }
    if (kind === "param") {
      const params = schema.params.filter((p) => p.id.toLowerCase().includes(q) || p.label.toLowerCase().includes(q));
      const cliDiscrete = Object.fromEntries(Object.entries(schema.cliDiscrete).filter(([k]) => k.toLowerCase().includes(q)));
      return { ok: true, version: schema.version, filter: f, count: params.length, params, cliDiscrete };
    }
    if (kind === "preset") {
      const matched = presets.filter((p) => p.name.toLowerCase().includes(q));
      return { ok: true, version: schema.version, filter: f, count: matched.length, presets: matched };
    }
  }
  throw new Error(`Unknown --describe filter "${filter}". Expected: all, presets, params, sections, discrete, capabilities, fcp, section=<id>, param=<query>, or preset=<query>.`);
}

export function validateAutomateObject(autoObj) {
  if (!autoObj || typeof autoObj !== "object" || Array.isArray(autoObj)) {
    throw new Error("Automation must be a JSON object {key: [[t, val], ...]}");
  }
  const warnings = [];
  for (const [k, pts] of Object.entries(autoObj)) {
    if (k === "__flush") {
      parseFlushEvents(pts);
      continue;
    }
    if (!Array.isArray(pts) || pts.length === 0) {
      throw new Error(`Automation key "${k}" must be a non-empty array of [t, val] pairs`);
    }
    const isDisc = Object.prototype.hasOwnProperty.call(CLI_DISCRETE_SPECS, k);
    let paramDef = null;
    if (!isDisc) {
      const ci = k.indexOf(":");
      if (ci >= 0) {
        const ch = k.slice(0, ci).toUpperCase();
        const id = k.slice(ci + 1);
        if (!VALID_CHANNELS.has(ch)) {
          throw new Error(`Unknown channel "${k.slice(0, ci)}" in automation key "${k}"`);
        }
        paramDef = P[id];
        if (!paramDef) throw new Error(`Unknown automation parameter: "${k}"`);
        if (paramDef.master) {
          throw new Error(`Master parameter "${id}" is global and cannot take channel prefix "${ch}:" in automation`);
        }
      } else {
        paramDef = P[k];
        if (!paramDef) throw new Error(`Unknown automation parameter: "${k}"`);
      }
    }
    for (const pt of pts) {
      if (!Array.isArray(pt) || pt.length !== 2 || typeof pt[0] !== "number" || !Number.isFinite(pt[0])) {
        throw new Error(
          isDisc
            ? `Discrete key "${k}" requires [t, value] step pairs (no interpolation); got ${JSON.stringify(pt)}`
            : `Invalid automation point for "${k}": ${JSON.stringify(pt)}`
        );
      }
      if (isDisc) {
        parseDiscreteValue(k, pt[1], false);
      } else {
        if (typeof pt[1] !== "number" || !Number.isFinite(pt[1])) {
          throw new Error(`Non-numeric value in automation for "${k}": ${JSON.stringify(pt[1])}`);
        }
        if (paramDef && (pt[1] < paramDef.min - 1e-6 || pt[1] > paramDef.max + 1e-6)) {
          warnings.push(`Automation "${k}" value ${pt[1]} at t=${pt[0]} is outside [${paramDef.min}, ${paramDef.max}]`);
        }
      }
    }
  }
  return warnings;
}

export function resolveAutomateSpec(rawAutomate, { baseDir = process.cwd(), fps = 30, assertAllowedPath = null } = {}) {
  if (!rawAutomate) {
    return { autoObj: null, timingMeta: null, timingAssets: {}, automateFile: null, warnings: [] };
  }
  const resolveFile = (f, dir = baseDir) => (path.isAbsolute(f) ? f : path.resolve(dir, f));
  let obj = null;
  let assetBaseDir = baseDir;
  let automateFile = null;

  if (typeof rawAutomate === "string") {
    const ap = resolveFile(rawAutomate, baseDir);
    if (assertAllowedPath) assertAllowedPath(ap, "automate");
    if (!fs.existsSync(ap)) throw new Error(`File not found for --automate: ${rawAutomate}`);
    automateFile = ap;
    assetBaseDir = path.dirname(ap);
    obj = JSON.parse(fs.readFileSync(ap, "utf8"));
  } else if (typeof rawAutomate === "object" && !Array.isArray(rawAutomate)) {
    obj = JSON.parse(JSON.stringify(rawAutomate));
  } else {
    throw new Error("Invalid automate specification (expected file path or JSON object)");
  }

  let timingMeta = null;
  const timingAssets = {};
  let compiled = obj;
  if (isMusicalAutomate(obj)) {
    const loaded = {};
    for (const [assetKey, optKey] of [
      ["beat_grid", "beatGrid"],
      ["sections", "sections"],
      ["modulators", "modulators"],
      ["vocal_timings", "vocalTimings"],
    ]) {
      const val = obj[assetKey];
      if (typeof val === "string") {
        const assetPath = resolveFile(val, assetBaseDir);
        if (assertAllowedPath) assertAllowedPath(assetPath, `automate.${assetKey}`);
        if (!fs.existsSync(assetPath)) {
          throw new Error(`Musical automate file not found for "${assetKey}": ${val}`);
        }
        timingAssets[assetKey] = assetPath;
        loaded[optKey] = JSON.parse(fs.readFileSync(assetPath, "utf8"));
      }
    }
    const res = compileMusicalAutomate(obj, {
      ...loaded,
      fps,
      discreteKeys: new Set(Object.keys(CLI_DISCRETE_SPECS)),
    });
    compiled = res.compiled;
    timingMeta = res.meta;
  }

  const warnings = validateAutomateObject(compiled);
  return { autoObj: compiled, timingMeta, timingAssets, automateFile, warnings };
}

/**
 * Validate a normalized job object without launching Chromium.
 * Also probes inputs via ffprobe (optional via opts.probe=true) and parses --fcpxml-cuts.
 */
export function validateJobSpec(job, opts = {}) {
  const warnings = [];
  const baseDir = opts.baseDir || process.cwd();
  const resolveFile = (f) => (path.isAbsolute(f) ? f : path.resolve(baseDir, f));

  if (!job || typeof job !== "object") throw new Error("Job specification must be an object");

  // Preset check
  let matchedPreset = null;
  if (job.preset !== undefined && job.preset !== null && job.preset !== "") {
    matchedPreset = matchPreset(job.preset);
    if (!matchedPreset) {
      throw new Error(`Preset not found: "${job.preset}". Available: ${PRESETS.slice(0, 12).map((p) => p[0]).join(", ")}...`);
    }
  }

  // Patch check
  let patchObj = null;
  if (job.patch) {
    if (typeof job.patch === "string") {
      const pp = resolveFile(job.patch);
      if (!fs.existsSync(pp)) throw new Error(`File not found for --patch: ${job.patch}`);
      patchObj = JSON.parse(fs.readFileSync(pp, "utf8"));
    } else if (typeof job.patch === "object" && !Array.isArray(job.patch)) {
      patchObj = job.patch;
    } else {
      throw new Error("Invalid patch specification (expected file path or JSON object)");
    }
  }

  // Numeric checks (duration="auto" resolved after media probing below)
  const width = job.width ?? 1280;
  const height = job.height ?? 960;
  const fps = job.fps ?? 30;
  const warmup = job.warmup ?? 24;
  const timeout = job.timeout ?? 0;

  for (const [k, v] of [["width", width], ["height", height], ["fps", fps], ["warmup", warmup], ["timeout", timeout]]) {
    if (!Number.isFinite(v) || (k !== "warmup" && k !== "timeout" && v <= 0) || v < 0) {
      throw new Error(`Invalid numeric value for --${k}: ${v}`);
    }
  }
  if ((job.out || job.outProres) && (width % 2 !== 0 || height % 2 !== 0)) {
    throw new Error(`Even --width and --height are required for MP4/ProRes encoding (got ${width}x${height})`);
  }
  if (job.sheetCols !== undefined && (!Number.isInteger(job.sheetCols) || job.sheetCols < 1)) {
    throw new Error(`Invalid value for --sheet-cols: ${job.sheetCols} (expected positive integer)`);
  }
  if (job.sheetTimes && (!Array.isArray(job.sheetTimes) || job.sheetTimes.some((t) => !Number.isFinite(t) || t < 0))) {
    throw new Error(`Invalid --sheet-times: ${JSON.stringify(job.sheetTimes)}`);
  }
  if (job.seed !== undefined && job.seed !== null && (!Number.isInteger(job.seed) || !Number.isFinite(job.seed))) {
    throw new Error(`Invalid integer value for --seed: ${job.seed}`);
  }
  if (job.pngAt !== undefined && job.pngAt !== null && (!Number.isFinite(job.pngAt) || job.pngAt < 0)) {
    throw new Error(`Invalid value for --png-at: ${job.pngAt}`);
  }

  // Validate sweep / sweepPresets upfront so --dry-run catches errors without Chromium
  if (job.sweep) {
    const sw = job.sweep;
    if (!sw.param || !Array.isArray(sw.values) || !sw.values.length) {
      throw new Error("Invalid --sweep specification (expected key=v1,v2,...)");
    }
    const colon = sw.param.indexOf(":");
    const hasPrefix = colon >= 0;
    const ch = hasPrefix ? sw.param.slice(0, colon).toUpperCase() : "A";
    const key = hasPrefix ? sw.param.slice(colon + 1) : sw.param;
    if (hasPrefix && !VALID_CHANNELS.has(ch)) {
      throw new Error(`Unknown channel "${sw.param.slice(0, colon)}" in --sweep`);
    }
    if (Object.prototype.hasOwnProperty.call(CLI_DISCRETE_SPECS, key)) {
      if (hasPrefix) throw new Error(`Discrete mixer key "${key}" is global and cannot take channel prefix "${ch}:" in --sweep`);
      for (const rv of sw.values) parseDiscreteValue(key, String(rv), true);
    } else {
      const def = P[key];
      if (!def) throw new Error(`Unknown BENDR parameter in --sweep: ${sw.param}`);
      if (def.master && hasPrefix) throw new Error(`Master parameter "${key}" is global and cannot take channel prefix "${ch}:" in --sweep`);
      for (const rv of sw.values) {
        const nv = parseFloat(rv);
        if (!Number.isFinite(nv)) throw new Error(`Non-numeric value "${rv}" in --sweep ${sw.param}`);
      }
    }
  }
  if (job.sweepPresets && job.sweepPresets.length) {
    for (const pname of job.sweepPresets) {
      if (!matchPreset(pname)) {
        throw new Error(`Preset not found in --sweep-presets: "${pname}"`);
      }
    }
  }

  // Params validation against canonical schema
  const allowFcpVirtual = Boolean(opts.allowFcpVirtual || job.exportFcpMoef || job.exportFcpxmlRig);
  const params = job.params || [];
  for (const p of params) {
    if (Object.prototype.hasOwnProperty.call(CLI_DISCRETE_SPECS, p.key)) {
      if (p.hasPrefix) {
        throw new Error(`Discrete mixer key "${p.key}" is global and cannot take channel prefix "${p.ch}:"`);
      }
      parseDiscreteValue(p.key, p.val, false);
      continue;
    }
    if (p.key === "frameGuard") {
      if (p.hasPrefix) throw new Error(`frameGuard is global and cannot take channel prefix "${p.ch}:"`);
      const ok = (p.val === 0 || p.val === 1 || p.val === 2 || p.val === "free" || p.val === "protected" || p.val === "strict");
      if (!ok) throw new Error(`Invalid frameGuard value: ${p.val}`);
      continue;
    }
    if (allowFcpVirtual && (p.key === "gradePalettePreset" || p.key === "gradePalPreset" || p.key === "genShape" || p.key === "genWave" || p.key === "genCol")) {
      if (!Number.isFinite(Number(p.val))) throw new Error(`Non-numeric value for parameter ${p.key}: ${p.val}`);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(DISCRETE_SWITCHES, p.key)) {
      if (p.hasPrefix) {
        throw new Error(`Discrete switch "${p.key}" is global and cannot take channel prefix "${p.ch}:"`);
      }
      const spec = DISCRETE_SWITCHES[p.key];
      if (spec.kind === "bool") {
        const s = typeof p.val === "string" ? p.val.trim().toLowerCase() : null;
        const ok = typeof p.val === "boolean" || p.val === 0 || p.val === 1
          || (s !== null && (s === "true" || s === "false" || s === "on" || s === "off" || s === "0" || s === "1"));
        if (!ok) throw new Error(`Invalid boolean value for discrete switch "${p.key}": ${p.val}`);
      } else {
        const nv = Number(p.val);
        if (!Number.isInteger(nv) || (spec.min !== undefined && nv < spec.min) || (spec.max !== undefined && nv > spec.max)) {
          throw new Error(`Invalid value for discrete switch "${p.key}": ${p.val}`);
        }
      }
      continue;
    }
    const def = P[p.key];
    if (!def) throw new Error(`Unknown BENDR parameter: ${p.raw || p.key}`);
    if (def.master && p.hasPrefix) {
      throw new Error(`Master parameter "${p.key}" is global and cannot take channel prefix "${p.ch}:"`);
    }
    if (!Number.isFinite(p.val)) {
      throw new Error(`Non-numeric value for parameter ${p.key}: ${p.val}`);
    }
    if (p.val < def.min - 1e-6 || p.val > def.max + 1e-6) {
      warnings.push(`Parameter "${p.raw || p.key}"=${p.val} is outside [${def.min}, ${def.max}]`);
    }
  }

  // Automation + Musical Timing + FCPXML cuts merge
  const resolvedAuto = resolveAutomateSpec(job.automate, {
    baseDir,
    fps,
    assertAllowedPath: opts.assertAllowedPath || null,
  });
  let autoObj = resolvedAuto.autoObj;
  const timingMeta = resolvedAuto.timingMeta;
  const timingAssets = resolvedAuto.timingAssets;
  const automateFile = resolvedAuto.automateFile;
  warnings.push(...resolvedAuto.warnings);

  let fcpxmlInfo = null;
  if (job.fcpxmlCuts) {
    const fp = resolveFile(job.fcpxmlCuts);
    if (!fs.existsSync(fp)) throw new Error(`File not found for --fcpxml-cuts: ${job.fcpxmlCuts}`);
    fcpxmlInfo = extractFcpxmlCuts(fs.readFileSync(fp, "utf8"), { project: job.fcpxmlProject || null });
    if (fcpxmlInfo.cuts.length > 0) {
      if (!autoObj) autoObj = {};
      const existing = autoObj.__flush !== undefined ? parseFlushEvents(autoObj.__flush) : [];
      const merged = [...existing, ...fcpxmlInfo.cuts].sort((a, b) => a - b);
      const dedup = [];
      for (const t of merged) {
        if (!dedup.length || Math.abs(t - dedup[dedup.length - 1]) >= 1e-4) dedup.push(t);
      }
      autoObj.__flush = dedup;
    }
  }

  // Channels & media probing
  const channels = job.channels || {};
  if (job.audioChannel && !channels[job.audioChannel]) {
    throw new Error(`--audio-channel ${job.audioChannel} has no video file loaded`);
  }
  if (job.audio) {
    const ap = resolveFile(job.audio);
    if (!fs.existsSync(ap)) throw new Error(`File not found for --audio: ${job.audio}`);
  }

  const workingSpace = job.workingSpace || (job.linearHdr || job.outExr ? "linear16f" : "srgb8");
  if (workingSpace !== "srgb8" && workingSpace !== "linear16f") {
    throw new Error(`Invalid workingSpace "${workingSpace}" (expected "srgb8" or "linear16f")`);
  }
  const hdrBoost = job.hdrBoost !== undefined ? Number(job.hdrBoost) : 0;
  if (!Number.isFinite(hdrBoost) || hdrBoost < 0) {
    throw new Error(`Invalid --hdr-boost value: ${job.hdrBoost}`);
  }
  const shutterAngle = job.shutterAngle !== undefined ? Number(job.shutterAngle) : 0;
  const shutterSweep = job.shutterSweep !== undefined ? Number(job.shutterSweep) : 0;
  const shutterSubframes = job.shutterSubframes !== undefined ? Number(job.shutterSubframes) : 0;
  const pxPerSample = job.pxPerSample !== undefined ? Number(job.pxPerSample) : 0.35;
  const shutterNMin = job.shutterNMin !== undefined ? Number(job.shutterNMin) : 4;
  const shutterNMax = job.shutterNMax !== undefined ? Number(job.shutterNMax) : 64;
  const shutterRamp = job.shutterRamp || null;
  if (!Number.isFinite(shutterAngle) || shutterAngle < 0) {
    throw new Error(`Invalid --shutter-angle value: ${job.shutterAngle}`);
  }
  if (!Number.isFinite(shutterSweep) || shutterSweep < 0) {
    throw new Error(`Invalid --shutter-sweep value: ${job.shutterSweep}`);
  }
  if (!Number.isInteger(shutterSubframes) || shutterSubframes < 0) {
    throw new Error(`Invalid --shutter-subframes value: ${job.shutterSubframes}`);
  }
  if (!Number.isFinite(pxPerSample) || pxPerSample <= 0) {
    throw new Error(`Invalid --px-per-sample value: ${job.pxPerSample}`);
  }
  if (!Number.isInteger(shutterNMin) || shutterNMin < 1) {
    throw new Error(`Invalid --shutter-n-min value: ${job.shutterNMin}`);
  }
  if (!Number.isInteger(shutterNMax) || shutterNMax < shutterNMin) {
    throw new Error(`Invalid --shutter-n-max value: ${job.shutterNMax}`);
  }
  if (shutterRamp !== null) {
    if (!Array.isArray(shutterRamp) || shutterRamp.length !== 2
        || !Number.isInteger(shutterRamp[0]) || !Number.isInteger(shutterRamp[1])
        || shutterRamp[0] < 0 || shutterRamp[1] <= shutterRamp[0]) {
      throw new Error(`Invalid --shutter-ramp value: ${JSON.stringify(shutterRamp)}`);
    }
    if (!(shutterAngle > 0)) {
      throw new Error("--shutter-ramp requires positive --shutter-angle > 0");
    }
  }
  if (job.extraLayers !== undefined && job.extraLayers !== null) {
    if (!Array.isArray(job.extraLayers)) {
      throw new Error("extraLayers must be an array of layer motion descriptors");
    }
    for (let i = 0; i < job.extraLayers.length; i++) {
      const ly = job.extraLayers[i];
      if (!ly || typeof ly !== "object") {
        throw new Error(`extraLayers[${i}] must be an object`);
      }
      if (ly.pointsT0 !== undefined || ly.pointsT1 !== undefined) {
        if (!Array.isArray(ly.pointsT0) || !Array.isArray(ly.pointsT1) || ly.pointsT0.length !== ly.pointsT1.length) {
          throw new Error(`extraLayers[${i}] requires matching pointsT0 and pointsT1 coordinate arrays`);
        }
      }
      if (ly.velocityPxPerSec !== undefined && !Number.isFinite(Number(ly.velocityPxPerSec))) {
        throw new Error(`Invalid velocityPxPerSec in extraLayers[${i}]: ${ly.velocityPxPerSec}`);
      }
    }
  }
  const shutterActive = shutterAngle > 0 || shutterSweep > 0;
  if (shutterActive) {
    if (job.legacyWebcodecs) {
      throw new Error("--shutter-angle/--shutter-sweep cannot be used with --legacy-webcodecs");
    }
    if (job.shutterStrict && shutterSubframes === 1) {
      throw new Error("--shutter-subframes 1 cannot satisfy --shutter-strict");
    }
    if (shutterSubframes === 1) {
      warnings.push("--shutter-subframes 1 disables multi-sample temporal blur");
    }
    if (shutterAngle + shutterSweep > 360) {
      warnings.push(`Shutter span (${shutterAngle + shutterSweep} deg) exceeds 360 deg and overlaps adjacent frame intervals`);
    }
    if (workingSpace !== "linear16f") {
      warnings.push("Shutter accumulation works best with --linear-hdr (linear16f); combining shutter with srgb8 mode may clip HDR light or legacy 8-bit stages");
    }
    const hasTimelineOut = Boolean(job.out || job.outProres || job.outFrames || job.outExr);
    if (!hasTimelineOut && (job.png || job.contactSheet)) {
      warnings.push("--shutter-angle/--shutter-sweep only integrates timeline outputs (--out/--out-prores/--out-frames/--out-exr); --png and --contact-sheet render single samples");
    }
  }
  if (job.stageEnabled && typeof job.stageEnabled === "object") {
    const validStages = new Set([...CHAIN_STAGES, "melt"]);
    for (const k of Object.keys(job.stageEnabled)) {
      if (!validStages.has(k)) throw new Error(`Unknown stage in stageEnabled: "${k}"`);
    }
  }

  const probedChannels = {};
  for (const ch of ["A", "B", "C", "D"]) {
    const src = channels[ch];
    if (!src) continue;
    const resolved = resolveFile(src);
    if (opts.probe !== false) {
      probedChannels[ch] = probeMedia(resolved, opts.probeCache || null);
    } else {
      if (!/%0?\d*d/.test(resolved) && !fs.existsSync(resolved)) {
        throw new Error(`Media file not found for channel ${ch}: ${src}`);
      }
      probedChannels[ch] = { path: resolved };
    }
  }

  const probedPrimes = {};
  if (job.flowPrime && typeof job.flowPrime === "object") {
    for (const [rawCh, spec] of Object.entries(job.flowPrime)) {
      const ch = rawCh.toUpperCase();
      if (!VALID_CHANNELS.has(ch)) throw new Error(`Unknown channel "${rawCh}" in flowPrime`);
      if (!spec || !spec.prev) throw new Error(`flowPrime.${ch} requires a "prev" image path`);
      const prevPath = resolveFile(spec.prev);
      const refPath = spec.ref ? resolveFile(spec.ref) : null;
      if (opts.probe !== false) {
        probedPrimes[ch] = {
          prev: probeMedia(prevPath, opts.probeCache || null),
          ref: refPath ? probeMedia(refPath, opts.probeCache || null) : null,
        };
      } else {
        if (!fs.existsSync(prevPath)) throw new Error(`flowPrime.${ch}.prev not found: ${spec.prev}`);
        if (refPath && !fs.existsSync(refPath)) throw new Error(`flowPrime.${ch}.ref not found: ${spec.ref}`);
        probedPrimes[ch] = { prev: { path: prevPath }, ref: refPath ? { path: refPath } : null };
      }
    }
  }

  let duration = job.duration ?? 4;
  if (typeof duration === "string" && duration.toLowerCase() === "auto") {
    const primary = probedChannels.A || Object.values(probedChannels)[0];
    if (primary && primary.duration > 0) duration = primary.duration;
    else if (primary && primary.frameCount > 0) duration = primary.frameCount / fps;
    else duration = 4;
  }
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`Invalid numeric value for --duration: ${job.duration}`);
  }

  const hasOutputs = Boolean(job.png || job.out || job.outFrames || job.outProres || job.contactSheet || job.outExr);
  if (!hasOutputs && !opts.allowNoOutputs) {
    throw new Error("Specify at least one output: --png, --out, --out-frames, --out-prores, --out-exr, and/or --contact-sheet");
  }
  if (!opts.allowNoSeed && (hasOutputs || opts.requireSeed !== false)) {
    if (job.seed === undefined || job.seed === null || !Number.isInteger(job.seed)) {
      throw new Error("Missing required --seed <int> for deterministic headless render");
    }
  }

  const float16 = Boolean(job.float16 || job.outProres || workingSpace === "linear16f" || job.outExr);
  const frames = Math.max(1, Math.floor(duration * fps));
  const bytesPerFrame = width * height * (job.outExr ? 16 : (float16 ? 8 : 4));
  const flushes = (autoObj && autoObj.__flush !== undefined) ? parseFlushEvents(autoObj.__flush) : [];

  return {
    ok: true,
    warnings,
    patchObj,
    autoObj,
    timingMeta,
    timingAssets,
    automateFile,
    fcpxmlInfo,
    matchedPreset,
    probedChannels,
    probedPrimes,
    resolved: {
      version: BENDR_VERSION,
      preset: matchedPreset ? matchedPreset.name : null,
      width,
      height,
      fps,
      duration,
      frames,
      warmup,
      float16,
      workingSpace,
      hdrBoost,
      shutter: {
        enabled: shutterAngle > 0 || shutterSweep > 0,
        angleDeg: shutterAngle,
        sweepDeg: shutterSweep,
        subframes: shutterSubframes,
        pxPerSample,
        nMin: shutterNMin,
        nMax: shutterNMax,
        ramp: shutterRamp,
        strict: Boolean(job.shutterStrict),
      },
      timing: timingMeta,
      provenance: job.noProvenance ? false : (job.provenance ? resolveFile(job.provenance) : "auto"),
      seed: job.seed ?? null,
      flushes: flushes.length,
      flushTimes: flushes,
      bytesPerFrame,
      estimatedRawMB: +((bytesPerFrame * frames) / (1024 * 1024)).toFixed(2),
      inputs: probedChannels,
      outputs: {
        png: job.png ? resolveFile(job.png) : null,
        mp4: job.out ? resolveFile(job.out) : null,
        prores: job.outProres ? resolveFile(job.outProres) : null,
        framesDir: job.outFrames ? resolveFile(job.outFrames) : null,
        exrDir: job.outExr ? resolveFile(job.outExr) : null,
        contactSheet: job.contactSheet ? resolveFile(job.contactSheet) : null,
      },
    },
  };
}
