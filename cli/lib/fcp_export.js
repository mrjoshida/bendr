/* Zero-browser BENDR -> Final Cut Pro exporter (.moef compound Motion Template + FCPXML v1.11 rig). */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BENDR_VERSION } from "../../src/core/version.js";
import { P } from "../../src/core/params.js";
import { DISCRETE_SWITCHES, CLI_DISCRETE_SPECS, parseDiscreteValue, parseFlushEvents } from "../../src/core/discrete.js";
import { PRESETS } from "../../src/presets/builtins.js";
import { matchPreset, resolveAutomateSpec, validateAutomateObject } from "./describe.js";
import { probeMedia } from "./media_pipe.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

let cachedMapping = null;

export function loadFcpMapping() {
  if (cachedMapping) return cachedMapping;
  const mapPath = path.join(ROOT, "dist/fcp_mapping.json");
  if (!fs.existsSync(mapPath)) {
    throw new Error(`FCP mapping file not found at ${mapPath}. Run "npm run build:fcp-map" to generate it.`);
  }
  cachedMapping = JSON.parse(fs.readFileSync(mapPath, "utf8"));
  return cachedMapping;
}

export function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function formatNum(v) {
  if (!Number.isFinite(v)) return "0";
  if (Math.abs(v - Math.round(v)) < 1e-6) return String(Math.round(v));
  return String(Number(v.toFixed(6)));
}

export function transformValueForFcp(rawVal, mapEntry, meta = null) {
  const tr = mapEntry.transform || { op: "identity" };
  let out;
  if (tr.op === "boolToInt") {
    out = (rawVal === true || Number(rawVal) >= 0.5) ? 1 : 0;
  } else if (tr.op === "scaleInt") {
    const num = Number(rawVal);
    out = Math.round(clamp(Number.isFinite(num) ? num : 0, 0, 1) * (tr.factor ?? 1));
  } else if (tr.op === "scaleFloor") {
    const num = Number(rawVal);
    out = Math.floor(clamp(Number.isFinite(num) ? num : 0, 0, 1) * (tr.factor ?? 1));
  } else if (tr.op === "offsetInt") {
    const num = Number(rawVal);
    out = Math.round(Number.isFinite(num) ? num : 0) + (tr.delta ?? 0);
  } else if (tr.op === "mapInt") {
    const invalidType = rawVal === null || rawVal === "" || typeof rawVal === "boolean";
    const num = invalidType ? NaN : Math.round(Number(rawVal));
    const key = String(num);
    if (!invalidType && Number.isFinite(num) && tr.map && Object.prototype.hasOwnProperty.call(tr.map, key)) {
      out = tr.map[key];
    } else {
      if (meta) {
        meta.unmappedValue = true;
        meta.rawValue = rawVal;
        meta.reason = (tr.unmappedValues && tr.unmappedValues[key]) || "unmappedDiscreteValue";
      }
      out = mapEntry.fcpDefault ?? 0;
    }
  } else {
    out = Number(rawVal);
  }
  if (!Number.isFinite(out)) out = mapEntry.fcpDefault ?? 0;
  const unclamped = out;
  if (mapEntry.fcpMin !== undefined && mapEntry.fcpMax !== undefined) {
    out = clamp(out, mapEntry.fcpMin, mapEntry.fcpMax);
    if (meta && Math.abs(out - unclamped) > 1e-6) {
      meta.clamped = true;
      meta.from = unclamped;
      meta.to = out;
    }
  }
  if (mapEntry.fcpType === "int" || mapEntry.fcpType === "menu" || mapEntry.fcpType === "toggle") {
    out = Math.round(out);
  }
  return out;
}

function getCanonicalDefault(key) {
  if (P[key]) return P[key].def;
  if (DISCRETE_SWITCHES[key]) return DISCRETE_SWITCHES[key].def;
  if (key === "genShape" || key === "genWave" || key === "genCol" || key === "gradePalettePreset" || key === "frameGuard") return 0;
  return 0;
}

function parseFrameGuardMode(v) {
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (s === "free") return 0;
    if (s === "protected") return 1;
    if (s === "strict") return 2;
  }
  const n = Number(v);
  if (Number.isFinite(n)) return clamp(Math.round(n), 0, 2);
  throw new Error(`Invalid frameGuard value "${v}" (expected free, protected, strict, or 0..2)`);
}

function isNonDefault(key, val) {
  const def = getCanonicalDefault(key);
  if (typeof def === "boolean" || typeof val === "boolean") {
    return Boolean(val) !== Boolean(def);
  }
  return Math.abs(Number(val) - Number(def)) > 1e-5;
}

/**
 * Resolve a BENDR job spec (preset + patch + params + automate) into concrete
 * channel-A + master parameter values, automation curves, and unmapped feature notes.
 */
export function resolveBendrStateForFcp(job, opts = {}) {
  const baseDir = opts.baseDir || process.cwd();
  const resolveFile = (f) => (path.isAbsolute(f) ? f : path.resolve(baseDir, f));

  const values = {};
  for (const [k, def] of Object.entries(P)) values[k] = def.def;
  for (const [k, sw] of Object.entries(DISCRETE_SWITCHES)) {
    if (values[k] === undefined) values[k] = sw.def;
  }
  values.genShape = 0;
  values.genWave = 0;
  values.genCol = 0;
  values.gradePalettePreset = 0;
  values.frameGuard = 0;

  const unmappedActiveParams = [];
  const unmappedFeatures = [];
  const warnings = [];
  let resolvedPresetName = null;

  const applyKv = (k, v) => {
    if (k in values) {
      values[k] = v;
    } else if (k === "gradePalPreset") {
      values.gradePalettePreset = Number(v);
    }
  };

  // 1. Apply --preset
  if (job.preset !== undefined && job.preset !== null && job.preset !== "") {
    const matched = matchPreset(job.preset);
    if (!matched) {
      throw new Error(`Preset not found: "${job.preset}"`);
    }
    resolvedPresetName = matched.name;
    const [, pSpec, routes, extra] = PRESETS[matched.index];
    if (pSpec && typeof pSpec === "object") {
      if (pSpec.chan || pSpec.master) {
        if (pSpec.chan && pSpec.chan.A) {
          for (const [k, v] of Object.entries(pSpec.chan.A)) applyKv(k, v);
        }
        if (pSpec.master) {
          for (const [k, v] of Object.entries(pSpec.master)) applyKv(k, v);
        }
        for (const [k, v] of Object.entries(pSpec)) {
          if (k === "chan" || k === "master" || k === "routes" || k === "genMode" || k === "srcMode") continue;
          if (k in DISCRETE_SWITCHES) applyKv(k, v);
        }
        if (pSpec.genMode && pSpec.genMode.A) {
          if (pSpec.genMode.A.shape !== undefined) values.genShape = pSpec.genMode.A.shape;
          if (pSpec.genMode.A.wave !== undefined) values.genWave = pSpec.genMode.A.wave;
          if (pSpec.genMode.A.col !== undefined) values.genCol = pSpec.genMode.A.col;
        }
        if (pSpec.routes && pSpec.routes.length > 0) {
          unmappedFeatures.push({ feature: "modulationRoutes", count: pSpec.routes.length, reason: "Live LFO/audio modulation routes are not executed natively inside FCP Motion templates" });
        }
        if (pSpec.master && Number(pSpec.master.abMix || 0) > 1e-4) {
          unmappedFeatures.push({ feature: "multiChannelMix", reason: "Preset mixes multiple BENDR channels (A/B/C/D)" });
        }
      } else {
        for (const [k, v] of Object.entries(pSpec)) applyKv(k, v);
      }
    }
    if (Array.isArray(routes) && routes.length > 0) {
      unmappedFeatures.push({ feature: "modulationRoutes", count: routes.length, reason: "Live LFO/audio modulation routes are not executed natively inside FCP Motion templates" });
    }
    if (extra && typeof extra === "object") {
      if (extra.gm) {
        if (extra.gm.shape !== undefined) values.genShape = extra.gm.shape;
        if (extra.gm.wave !== undefined) values.genWave = extra.gm.wave;
        if (extra.gm.col !== undefined) values.genCol = extra.gm.col;
      }
      if (extra.ff !== undefined) values.flowField = extra.ff;
      if (extra.fe !== undefined) values.flowEdge = extra.fe;
    }
  }

  // 2. Apply --patch
  if (job.patch) {
    let patchObj = null;
    if (typeof job.patch === "string") {
      const pp = resolveFile(job.patch);
      if (!fs.existsSync(pp)) throw new Error(`File not found for --patch: ${job.patch}`);
      patchObj = JSON.parse(fs.readFileSync(pp, "utf8"));
    } else if (typeof job.patch === "object" && !Array.isArray(job.patch)) {
      patchObj = job.patch;
    } else {
      throw new Error("Invalid patch specification (expected file path or JSON object)");
    }
    // Migrate legacy single-field mixMode (13..19) when mixBlend is absent (matching serializer.js:migrateMixMode).
    const srcPatch = patchObj.mixBlend === undefined ? { ...patchObj } : patchObj;
    if (srcPatch.mixBlend === undefined) {
      const unpackMix = (v) => {
        const n = v || 0;
        if (n <= 12) return { mode: n, blend: 0, key: 0 };
        if (n === 13) return { mode: 0, blend: 0, key: 1 };
        if (n === 14) return { mode: 0, blend: 0, key: 3 };
        return { mode: 0, blend: [1, 3, 4, 5, 2][n - 15] || 0, key: 0 };
      };
      const a = unpackMix(srcPatch.mixMode), b = unpackMix(srcPatch.mixMode2), c = unpackMix(srcPatch.mixModeM);
      srcPatch.mixMode = a.mode; srcPatch.mixBlend = a.blend; srcPatch.mixKey = a.key;
      srcPatch.mixMode2 = b.mode; srcPatch.mixBlend2 = b.blend; srcPatch.mixKey2 = b.key;
      srcPatch.mixModeM = c.mode; srcPatch.mixBlendM = c.blend; srcPatch.mixKeyM = c.key;
    }
    if (srcPatch.chan && srcPatch.chan.A) {
      for (const [k, v] of Object.entries(srcPatch.chan.A)) applyKv(k, v);
    }
    if (srcPatch.master) {
      for (const [k, v] of Object.entries(srcPatch.master)) {
        if (k === "moshRate") {
          // Legacy v38 master.moshRate belonged to codec (now codecRate), never flow.moshRate.
          if (srcPatch.master.codecRate === undefined) applyKv("codecRate", v);
          continue;
        }
        applyKv(k, v);
      }
    }
    for (const [k, v] of Object.entries(srcPatch)) {
      if (k in values && k !== "chan" && k !== "master") applyKv(k, v);
    }
    if (patchObj.genMode && patchObj.genMode.A) {
      if (patchObj.genMode.A.shape !== undefined) values.genShape = patchObj.genMode.A.shape;
      if (patchObj.genMode.A.wave !== undefined) values.genWave = patchObj.genMode.A.wave;
      if (patchObj.genMode.A.col !== undefined) values.genCol = patchObj.genMode.A.col;
    }
    if (patchObj.frameGuard && typeof patchObj.frameGuard === "object" && patchObj.frameGuard.mode !== undefined) {
      values.frameGuard = parseFrameGuardMode(patchObj.frameGuard.mode);
    }
    if (Array.isArray(patchObj.routes) && patchObj.routes.length > 0) {
      unmappedFeatures.push({ feature: "modulationRoutes", count: patchObj.routes.length, reason: "Patch modulation routes require FCP keyframes or headless BENDR bake" });
    }
    if (Array.isArray(patchObj.gradePalette) && patchObj.gradePalette.length > 0 && patchObj.gradePalettePreset === undefined) {
      unmappedFeatures.push({ feature: "customGradePalette", count: patchObj.gradePalette.length, reason: "Custom hex gradePalette arrays map to one of the 9 built-in BENDR Grade presets in FCP" });
    }
  }

  // 3. Apply --param overrides
  for (const p of job.params || []) {
    if (p.hasPrefix && p.ch && p.ch !== "A") {
      unmappedActiveParams.push({ key: `${p.ch}:${p.key}`, value: p.val, reason: "multiChannelInput" });
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(CLI_DISCRETE_SPECS, p.key)) {
      const parsed = parseDiscreteValue(p.key, p.val, false);
      applyKv(p.key, parsed);
    } else if (p.key === "gradePalettePreset" || p.key === "gradePalPreset") {
      const n = Number(p.val);
      if (!Number.isFinite(n)) throw new Error(`Non-numeric value for ${p.key}: ${p.val}`);
      values.gradePalettePreset = n;
    } else if (p.key === "frameGuard") {
      values.frameGuard = parseFrameGuardMode(p.val);
    } else if (p.key === "genShape" || p.key === "genWave" || p.key === "genCol") {
      const n = Number(p.val);
      if (!Number.isFinite(n)) throw new Error(`Non-numeric value for ${p.key}: ${p.val}`);
      values[p.key] = Math.round(n);
    } else if (DISCRETE_SWITCHES[p.key]) {
      const sw = DISCRETE_SWITCHES[p.key];
      if (sw.kind === "bool") {
        values[p.key] = (p.val === true || p.val === "true" || Number(p.val) >= 0.5);
      } else {
        const n = Number(p.val);
        if (!Number.isFinite(n)) throw new Error(`Non-numeric value for discrete switch ${p.key}: ${p.val}`);
        values[p.key] = n;
      }
    } else if (P[p.key]) {
      if (!Number.isFinite(p.val)) throw new Error(`Non-numeric value for parameter ${p.key}: ${p.val}`);
      values[p.key] = p.val;
    } else {
      throw new Error(`Unknown BENDR parameter: ${p.raw || p.key}`);
    }
  }

  // 4. Apply --automate
  const automation = {};
  const unmappedAutomationKeys = [];
  let flushEvents = [];
  if (job.automate) {
    const resolvedAuto = resolveAutomateSpec(job.automate, {
      baseDir,
      fps: Number(job.fps) > 0 ? Number(job.fps) : 30,
      assertAllowedPath: opts.assertAllowedPath || null,
    });
    const autoObj = resolvedAuto.autoObj;
    warnings.push(...validateAutomateObject(autoObj));
    for (const [k, pts] of Object.entries(autoObj)) {
      if (k === "__flush") {
        flushEvents = parseFlushEvents(pts);
        continue;
      }
      const ci = k.indexOf(":");
      if (ci >= 0) {
        const ch = k.slice(0, ci).toUpperCase();
        const id = k.slice(ci + 1);
        if (ch !== "A") {
          unmappedAutomationKeys.push({ key: k, reason: "multiChannelInput" });
          continue;
        }
        automation[id] = pts;
      } else {
        automation[k] = pts;
      }
    }
  }

  // Check multi-channel media inputs
  const channels = job.channels || {};
  for (const ch of ["B", "C", "D"]) {
    if (channels[ch]) {
      unmappedFeatures.push({ feature: `channel_${ch}`, reason: `Multi-channel input ${ch} is not wired into a single-clip FCP effect template` });
    }
  }

  const title = job.fcpName || (resolvedPresetName ? `BENDR - ${resolvedPresetName}` : "BENDR Custom Rig");

  return {
    title,
    preset: resolvedPresetName,
    values,
    automation,
    flushEvents,
    hasChannelA: Boolean(channels.A),
    hasChannelB: Boolean(channels.B),
    unmappedActiveParams,
    unmappedAutomationKeys,
    unmappedFeatures,
    warnings,
  };
}

/**
 * Compute active FCP FxPlug plugins, transformed overrides, keyframes, and coverage report.
 */
export function analyzeFcpExport(job, opts = {}) {
  const mapping = loadFcpMapping();
  const resolved = resolveBendrStateForFcp(job, opts);
  const crtSharedSet = new Set(mapping.crtOpticsShared || []);

  // Gather all active keys (non-default value OR animated)
  const activeKeySet = new Set();
  for (const [k, v] of Object.entries(resolved.values)) {
    if (isNonDefault(k, v)) activeKeySet.add(k);
  }
  for (const k of Object.keys(resolved.automation)) {
    activeKeySet.add(k);
  }

  // Check whether any CRT-exclusive param is active.
  // If NOT, route shared CRT/Optics params (grain, halation, bloom, vignette, etc.)
  // to BENDR Optics so clean film/lens looks do not drag in BENDR CRT.
  let hasCrtExclusive = false;
  for (const k of activeKeySet) {
    const entry = mapping.paramMap[k];
    if (entry && entry.plugin === "BENDR CRT" && !crtSharedSet.has(k)) {
      hasCrtExclusive = true;
      break;
    }
  }

  const perPlugin = new Map();
  const mappedParams = [];
  const unmappedActiveParams = [...resolved.unmappedActiveParams];
  const unmappedAutomationKeys = [...resolved.unmappedAutomationKeys];
  const warnings = [...resolved.warnings];

  const resolveEffectiveMapping = (key) => {
    const entry = mapping.paramMap[key];
    if (!entry) return null;
    if (!hasCrtExclusive && entry.plugin === "BENDR CRT" && crtSharedSet.has(key)) {
      const optAlt = (entry.alternateOwners || []).find((a) => a.plugin === "BENDR Optics");
      if (optAlt) {
        return {
          ...entry,
          plugin: optAlt.plugin,
          uuid: optAlt.uuid,
          paramID: optAlt.paramID,
          enumCase: optAlt.enumCase,
          fcpName: optAlt.name,
          fcpType: optAlt.type,
          fcpDefault: optAlt.default,
          fcpMin: optAlt.min !== undefined ? optAlt.min : entry.fcpMin,
          fcpMax: optAlt.max !== undefined ? optAlt.max : entry.fcpMax,
          transform: optAlt.transform !== undefined ? optAlt.transform : entry.transform,
        };
      }
    }
    return entry;
  };

  for (const k of activeKeySet) {
    const entry = resolveEffectiveMapping(k);
    if (!entry) {
      const unm = mapping.unmapped[k];
      const reason = unm ? unm.reason : "noNativePlugin";
      if (isNonDefault(k, resolved.values[k])) {
        unmappedActiveParams.push({ key: k, value: resolved.values[k], reason });
      }
      if (resolved.automation[k]) {
        unmappedAutomationKeys.push({ key: k, reason });
      }
      continue;
    }

    const isStaticActive = isNonDefault(k, resolved.values[k]);
    const clampMeta = {};
    const fcpVal = transformValueForFcp(resolved.values[k], entry, clampMeta);
    if (clampMeta.unmappedValue) {
      if (isStaticActive) {
        unmappedActiveParams.push({ key: k, value: resolved.values[k], reason: clampMeta.reason });
      }
      if (resolved.automation[k]) {
        unmappedAutomationKeys.push({ key: k, reason: clampMeta.reason });
      }
      continue;
    }

    let mappedAutoPts = null;
    if (resolved.automation[k]) {
      let badAutoReason = null;
      mappedAutoPts = resolved.automation[k].map(([t, v]) => {
        const ptMeta = {};
        const tv = transformValueForFcp(v, entry, ptMeta);
        if (ptMeta.unmappedValue && !badAutoReason) badAutoReason = ptMeta.reason;
        return [t, tv];
      });
      if (badAutoReason) {
        unmappedAutomationKeys.push({ key: k, reason: badAutoReason });
        mappedAutoPts = null;
      }
    }

    if (!isStaticActive && !mappedAutoPts) {
      continue;
    }

    const pluginMeta = mapping.plugins[entry.plugin];
    if (!perPlugin.has(entry.plugin)) {
      perPlugin.set(entry.plugin, {
        name: pluginMeta.name,
        shortName: pluginMeta.shortName,
        uuid: pluginMeta.uuid,
        type: pluginMeta.type,
        signalOrder: pluginMeta.signalOrder,
        overrides: {},
        overrideList: [],
        keyframes: [],
      });
    }
    const bucket = perPlugin.get(entry.plugin);
    if (clampMeta.clamped) {
      warnings.push(`Clamped "${k}" (${clampMeta.from}) to ${entry.plugin} range [${entry.fcpMin}, ${entry.fcpMax}] -> ${clampMeta.to}`);
    }
    bucket.overrides[entry.enumCase] = fcpVal;
    bucket.overrideList.push({
      bendrKey: k,
      bendrValue: resolved.values[k],
      paramID: entry.paramID,
      enumCase: entry.enumCase,
      fcpName: entry.fcpName,
      fcpType: entry.fcpType,
      fcpValue: fcpVal,
    });
    mappedParams.push({
      bendrKey: k,
      plugin: entry.plugin,
      paramID: entry.paramID,
      enumCase: entry.enumCase,
      fcpValue: fcpVal,
    });

    if (mappedAutoPts) {
      bucket.keyframes.push({
        bendrKey: k,
        paramID: entry.paramID,
        enumCase: entry.enumCase,
        fcpName: entry.fcpName,
        fcpType: entry.fcpType,
        points: mappedAutoPts,
      });
    }
  }

  // Sync non-neutral FxPlug defaults on every active plugin so built-in plugin defaults
  // (e.g., BENDR CRT bloom=0.3 / outModel=1, BENDR Optics vignette=0.3) never bleed into
  // exported looks, AND zero out overlapping secondary controls (e.g., BENDR Optics vignette
  // when both BENDR Optics and BENDR CRT are stacked) so shared effects are never double-applied.
  for (const [bKey, rawEntry] of Object.entries(mapping.paramMap)) {
    const entry = resolveEffectiveMapping(bKey);
    if (!entry) continue;
    // 1. Primary owner default sync (skip abMix on BENDR Transition because FCP drives progress unless automated)
    if (perPlugin.has(entry.plugin) && !(bKey === "abMix" && entry.plugin === "BENDR Transition")) {
      const bucket = perPlugin.get(entry.plugin);
      if (!Object.prototype.hasOwnProperty.call(bucket.overrides, entry.enumCase)) {
        const resolvedVal = (bKey in resolved.values) ? resolved.values[bKey] : entry.bendrDefault;
        const syncMeta = {};
        const fcpVal = transformValueForFcp(resolvedVal, entry, syncMeta);
        if (!syncMeta.unmappedValue && Math.abs(fcpVal - entry.fcpDefault) > 1e-5) {
          bucket.overrides[entry.enumCase] = fcpVal;
          bucket.overrideList.push({
            bendrKey: bKey,
            bendrValue: resolvedVal,
            paramID: entry.paramID,
            enumCase: entry.enumCase,
            fcpName: entry.fcpName,
            fcpType: entry.fcpType,
            fcpValue: fcpVal,
            fromDefaultSync: true,
          });
        }
      }
    }
    // 2. Neutralize non-primary alternate owners if BOTH primary and alternate plugins are active
    const SECONDARY_BYPASS_ZERO_KEYS = new Set([
      "bloom", "halation", "vignette", "dust", "scratches", "grain", "osdShow", "osdGlow",
    ]);
    const altList = [
      ...(rawEntry.alternateOwners || []),
      ...(entry.plugin !== rawEntry.plugin ? [{
        plugin: rawEntry.plugin,
        paramID: rawEntry.paramID,
        enumCase: rawEntry.enumCase,
        name: rawEntry.fcpName,
        type: rawEntry.fcpType,
        default: rawEntry.fcpDefault,
      }] : []),
    ];
    for (const alt of altList) {
      if (alt.plugin === entry.plugin || !perPlugin.has(alt.plugin)) continue;
      const altBucket = perPlugin.get(alt.plugin);
      if (Object.prototype.hasOwnProperty.call(altBucket.overrides, alt.enumCase)) continue;
      const rawNeutral = SECONDARY_BYPASS_ZERO_KEYS.has(bKey) ? 0 : getCanonicalDefault(bKey);
      const neutralVal = transformValueForFcp(rawNeutral, { ...rawEntry, fcpDefault: alt.default, fcpType: alt.type });
      if (Math.abs(neutralVal - alt.default) > 1e-5) {
        altBucket.overrides[alt.enumCase] = neutralVal;
        altBucket.overrideList.push({
          bendrKey: bKey,
          bendrValue: rawNeutral,
          paramID: alt.paramID,
          enumCase: alt.enumCase,
          fcpName: alt.name,
          fcpType: alt.type,
          fcpValue: neutralVal,
          fromDefaultSync: true,
        });
      }
    }
  }

  const allActivePlugins = [...perPlugin.values()].sort((a, b) => a.signalOrder - b.signalOrder);
  const unmappedFeatures = [...resolved.unmappedFeatures];

  // Separate single-clip effect plugins from transition-type (.motr) plugins.
  const activePlugins = [];
  const transitionPlugins = [];
  for (const pl of allActivePlugins) {
    if (pl.type === "transition") {
      transitionPlugins.push(pl);
    } else {
      activePlugins.push(pl);
    }
  }

  const hasTwoClipTransition = Boolean(
    transitionPlugins.length > 0 && resolved.hasChannelA && resolved.hasChannelB && !opts.singleClipOnly
  );
  const effectiveUnmappedFeatures = hasTwoClipTransition
    ? unmappedFeatures.filter((f) => f.feature !== "channel_B" && f.feature !== "multiChannelMix")
    : unmappedFeatures;

  if (hasTwoClipTransition) {
    const transBucket = transitionPlugins[0];
    const hasAbMixKf = transBucket.keyframes.some((kf) => kf.enumCase === "abMix");
    if (hasAbMixKf) {
      if (!Object.prototype.hasOwnProperty.call(transBucket.overrides, "manualProgress")) {
        transBucket.overrides.manualProgress = 1;
        transBucket.overrideList.push({
          bendrKey: "manualProgress",
          bendrValue: true,
          paramID: 9205,
          enumCase: "manualProgress",
          fcpName: "Manual Progress",
          fcpType: "toggle",
          fcpValue: 1,
          fromDefaultSync: true,
        });
      }
    } else {
      if (!Object.prototype.hasOwnProperty.call(transBucket.overrides, "easeCurve")) {
        transBucket.overrides.easeCurve = 0;
        transBucket.overrideList.push({
          bendrKey: "easeCurve",
          bendrValue: 0,
          paramID: 9204,
          enumCase: "easeCurve",
          fcpName: "Easing Curve",
          fcpType: "menu",
          fcpValue: 0,
          fromDefaultSync: true,
        });
      }
      if (Object.prototype.hasOwnProperty.call(transBucket.overrides, "abMix") && Number(transBucket.overrides.abMix) > 0) {
        delete transBucket.overrides.abMix;
        transBucket.overrideList = transBucket.overrideList.filter((ov) => ov.enumCase !== "abMix");
        warnings.push("FCP drives BENDR Transition progress automatically from 0 to 1 across the transition duration; static abMix is ignored unless automated via --automate.");
      }
    }
  } else {
    for (const pl of transitionPlugins) {
      effectiveUnmappedFeatures.push({
        feature: "transitionPlugin",
        plugin: pl.name,
        reason: `${pl.name} is an FCP transition (.motr) applied between two clips and is excluded from single-clip .moef / <filter-video> stacks`,
      });
      warnings.push(`${pl.name} is an FCP transition (.motr) and was excluded from single-clip effect/filter export; apply it between two clips in FCP or bake via headless BENDR.`);
    }
  }

  if (activePlugins.length === 0 && !hasTwoClipTransition) {
    warnings.push("No non-default single-clip effect parameters mapped to native FCP plugins; exporting passthrough BENDR Grade template.");
  }

  const totalActive = mappedParams.length + unmappedActiveParams.length;
  const coverageRatio = totalActive === 0 ? 1 : +(mappedParams.length / totalActive).toFixed(4);
  const needsHeadlessBake =
    unmappedActiveParams.length > 0 ||
    unmappedAutomationKeys.length > 0 ||
    effectiveUnmappedFeatures.length > 0;

  return {
    ok: true,
    version: BENDR_VERSION,
    title: resolved.title,
    preset: resolved.preset,
    activePlugins,
    transitionPlugins,
    hasTwoClipTransition,
    mappedParams,
    unmappedActiveParams,
    unmappedAutomationKeys,
    unmappedFeatures: effectiveUnmappedFeatures,
    flushEvents: resolved.flushEvents,
    coverageRatio,
    needsHeadlessBake,
    warnings,
  };
}

/**
 * Emit a compound OzML v5.11 Motion Effect Template (.moef) stacking all active
 * BENDR FxPlug filters in canonical signal-chain order on Effect Source.
 */
export function buildCompoundMoefXml(analysis, opts = {}) {
  const mapping = loadFcpMapping();
  const width = opts.width || 1920;
  const height = opts.height || 1080;
  const fps = opts.fps || 30;
  const isNtsc = Math.abs(fps - 23.976) < 0.01 || Math.abs(fps - 29.97) < 0.01 || Math.abs(fps - 59.94) < 0.01;
  const baseFps = Math.max(1, Math.round(fps));
  const frameTick = isNtsc ? Math.round((120000 * 1001) / (baseFps * 1000)) : Math.round(120000 / baseFps);
  const totalFrames = 300;
  const durTicks = frameTick * totalFrames;
  const lastFrameTicks = frameTick * (totalFrames - 1);
  const desc = escapeXml(
    opts.description ||
      `${analysis.title} (${analysis.activePlugins.map((p) => p.shortName).join(" -> ") || "Passthrough"})`
  );

  // If no plugins are active, fall back to a neutral BENDR Grade node so the .moef is valid in FCP
  const stack = analysis.activePlugins.length > 0
    ? analysis.activePlugins
    : [{
        name: "BENDR Grade",
        shortName: "Grade",
        uuid: mapping.plugins["BENDR Grade"].uuid,
        type: "effect",
        signalOrder: mapping.plugins["BENDR Grade"].signalOrder,
        overrides: {},
        overrideList: [],
        keyframes: [],
      }];

  const multiFilter = stack.length > 1;
  const publishTargets = [];
  const filterNodes = [];

  stack.forEach((active, idx) => {
    const filterObjId = 10010 + idx;
    const pluginDef = mapping.plugins[active.name];
    const pNameXml = escapeXml(active.name);
    const shortPrefix = multiFilter ? `${active.shortName} - ` : "";
    const overrideSet = new Set(Object.keys(active.overrides || {}));

    const paramNodes = [
      `\t\t\t\t<parameter name="Mix" id="10001" flags="12901679104" default="1" value="1"/>`,
    ];
    publishTargets.push(
      `\t\t<target object="${filterObjId}" channel="./10001" name="${escapeXml(shortPrefix + "Mix")}"/>`
    );

    for (const p of pluginDef.params) {
      const pLabel = escapeXml(p.name);
      const val = Object.prototype.hasOwnProperty.call(active.overrides || {}, p.enumCase)
        ? active.overrides[p.enumCase]
        : p.default;

      if (p.type === "menu") {
        paramNodes.push(
          `\t\t\t\t<parameter name="${pLabel}" id="${p.id}" flags="8606777360" default="${Math.round(p.default)}" value="${Math.round(val)}"/>`
        );
      } else if (p.type === "int" || p.type === "toggle") {
        paramNodes.push(
          `\t\t\t\t<parameter name="${pLabel}" id="${p.id}" flags="8606711824" default="${Math.round(p.default)}" value="${Math.round(val)}"/>`
        );
      } else {
        paramNodes.push(
          `\t\t\t\t<parameter name="${pLabel}" id="${p.id}" flags="8606711824" default="${formatNum(p.default)}" value="${formatNum(val)}"/>`
        );
      }

      // Single-filter template publishes all controls; compound multi-filter publishes active overrides cleanly
      if (!multiFilter || overrideSet.has(p.enumCase)) {
        publishTargets.push(
          `\t\t<target object="${filterObjId}" channel="./${p.id}" name="${escapeXml(shortPrefix + p.name)}"/>`
        );
      }
    }

    filterNodes.push(
      [
        `\t\t\t<filter name="${pNameXml}" id="${filterObjId}" factoryID="7" pluginUUID="${active.uuid}" pluginVersion="1.0" pluginName="${pNameXml}" pluginDynamicParams="0">`,
        `\t\t\t\t<timing in="0 1 1 0" out="${lastFrameTicks} 120000 1 0" offset="0 1 1 0"/>`,
        `\t\t\t\t<baseFlags>8589934608</baseFlags>`,
        ...paramNodes,
        `\t\t\t</filter>`,
      ].join("\n")
    );
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE ozxmlscene>
<ozml version="5.11">

<displayversion>5.4.6.1</displayversion>

<factory id="1" uuid="46c844a813d311d8a438000a95af9f7e">
\t<description>Channel</description>
\t<manufacturer>Apple</manufacturer>
\t<version>1</version>
</factory>

<factory id="2" uuid="65cb4dc9d4504fa281921f5f751fba06">
\t<description>Widget</description>
\t<manufacturer>Apple</manufacturer>
\t<version>1</version>
</factory>

<factory id="3" uuid="66fc0d6af6a911d6a7a7000393670732">
\t<description>Image</description>
\t<manufacturer>Apple</manufacturer>
\t<version>1</version>
</factory>

<factory id="4" uuid="6b337e9c21aa11d7a08700039375d2ba">
\t<description>Master</description>
\t<manufacturer>Apple</manufacturer>
\t<version>1</version>
</factory>

<factory id="5" uuid="7d468273c013498e9806a0d7bc32fddf">
\t<description>Project</description>
\t<manufacturer>Apple</manufacturer>
\t<version>1</version>
</factory>

<factory id="6" uuid="dbca752470fd11d7980100039389b702">
\t<description>Channel</description>
\t<manufacturer>Apple</manufacturer>
\t<version>1</version>
</factory>

<factory id="7" uuid="deca4859b16011d7a12d0003936f6f92">
\t<description>ProPlugin Filter</description>
\t<manufacturer>Apple</manufacturer>
\t<version>1</version>
</factory>

<template>
\t<flags>1</flags>
</template>

<build></build>

<description>${desc}</description>

<scene>
\t<renderModel>0</renderModel>
\t<sceneSettings>
\t\t<width>${width}</width>
\t\t<height>${height}</height>
\t\t<duration>300</duration>
\t\t<shouldOverrideFCDuration>0</shouldOverrideFCDuration>
\t\t<frameRate>${baseFps}</frameRate>
\t\t<NTSC>${isNtsc ? 1 : 0}</NTSC>
\t\t<pixelAspectRatio>1</pixelAspectRatio>
\t\t<workingGamut>0</workingGamut>
\t\t<viewGamut>-1</viewGamut>
\t\t<optimizeForDisplay>0</optimizeForDisplay>
\t\t<backgroundColor red="0" green="0" blue="0" alpha="1"/>
\t\t<audioChannels>2</audioChannels>
\t\t<audioBitsPerSample>32</audioBitsPerSample>
\t\t<fieldRenderingMode>0</fieldRenderingMode>
\t\t<motionBlurSamples>8</motionBlurSamples>
\t\t<motionBlurDuration>1</motionBlurDuration>
\t\t<sharpScaling>0</sharpScaling>
\t\t<startTimecode>0</startTimecode>
\t\t<backgroundMode>0</backgroundMode>
\t\t<reflectionRecursionLimit>2</reflectionRecursionLimit>
\t\t<glyphOSCMode>0</glyphOSCMode>
\t\t<animateFlag>0</animateFlag>
\t\t<parameterColorSpaceID>3</parameterColorSpaceID>
\t\t<savePreviewMovie>0</savePreviewMovie>
\t\t<Object3DEnvironments>100</Object3DEnvironments>
\t\t<DRTSupport>1</DRTSupport>
\t</sceneSettings>
\t<publishSettings>
\t\t<version>2</version>
${publishTargets.join("\n")}
\t</publishSettings>
\t<timeRange offset="0 1 1 0" duration="${durTicks} 120000 1 0"/>
\t<playRange offset="0 1 1 0" duration="${durTicks} 120000 1 0"/>
\t<flags>1</flags>
\t<audioTracks>0</audioTracks>
\t<timemarkerset>
\t\t<timemarker>
\t\t\t<inpoint>${frameTick} 120000 1 0</inpoint>
\t\t\t<color>1</color>
\t\t\t<type>7</type>
\t\t</timemarker>
\t</timemarkerset>
\t<guideset/>
\t<curvesets selected="1"/>
\t<scenenode name="Project" id="10000" factoryID="5" version="5">
\t\t<scenenode name="Widget" id="10002" factoryID="2" version="5">
\t\t\t<flags>0</flags>
\t\t\t<timing in="0 1 1 0" out="-${frameTick} 120000 1 0" offset="0 1 1 0"/>
\t\t\t<foldFlags>0</foldFlags>
\t\t\t<baseFlags>16</baseFlags>
\t\t\t<parameter name="Properties" id="1" flags="8589938704"/>
\t\t\t<parameter name="Object" id="2" flags="8589938704">
\t\t\t\t<parameter name="Options" id="103" flags="8589938688"/>
\t\t\t\t<parameter name="Hidden" id="102" flags="8589934608" default="0" value="1"/>
\t\t\t\t<parameter name="Snapshots" id="101" flags="8589938706"/>
\t\t\t\t<parameter name="Widget" id="100" flags="8589934608" default="1.7777777777777777" value="1.7777777777777777"/>
\t\t\t</parameter>
\t\t</scenenode>
\t\t<flags>0</flags>
\t\t<timing in="0 1 1 0" out="-${frameTick} 120000 1 0" offset="0 1 1 0"/>
\t\t<foldFlags>0</foldFlags>
\t\t<baseFlags>16</baseFlags>
\t\t<parameter name="Properties" id="1" flags="8589938704">
\t\t\t<parameter name="HDR White Level" id="103" default="0.75" value="0.75"/>
\t\t</parameter>
\t\t<parameter name="Object" id="2" flags="8589938704"/>
\t</scenenode>
\t<layer name="Group" id="10003">
\t\t<scenenode name="Effect Source" id="10007" factoryID="3" version="5">
\t\t\t<validTracks>1</validTracks>
\t\t\t<aspectRatio>1</aspectRatio>
\t\t\t<flags>0</flags>
\t\t\t<timing in="0 1 1 0" out="${lastFrameTicks} 120000 1 0" offset="0 1 1 0"/>
\t\t\t<foldFlags>16384</foldFlags>
\t\t\t<baseFlags>524304</baseFlags>
\t\t\t<parameter name="Properties" id="1" flags="8589938704">
\t\t\t\t<parameter name="Media" id="324" flags="8589938704">
\t\t\t\t\t<foldFlags>4</foldFlags>
\t\t\t\t\t<parameter name="Source Media" id="300" flags="81621221392" default="999209238" value="999209238"/>
\t\t\t\t\t<parameter name="Source Media" id="325" flags="8590000146"/>
\t\t\t\t</parameter>
\t\t\t\t<parameter name="Page Number" id="301" flags="8589934610" default="1" value="1"/>
\t\t\t\t<parameter name="Duration Cache" id="320" flags="8589934610" default="0" value="300"/>
\t\t\t</parameter>
\t\t\t<parameter name="Object" id="2" flags="8589938704">
\t\t\t\t<parameter name="Drop Zone" id="311" flags="8589934738" default="0" value="1"/>
\t\t\t\t<parameter name="Type" id="321" flags="8590000146" default="0" value="3"/>
\t\t\t\t<parameter name="Fill Opaque" id="328" flags="8606711824" default="0" value="0"/>
\t\t\t\t<parameter name="Clear" id="315" flags="8606777360" default="0" value="0"/>
\t\t\t\t<parameter name="Width" id="313" flags="8589934610" default="1" value="${width}"/>
\t\t\t\t<parameter name="Height" id="314" flags="8589934610" default="1" value="${height}"/>
\t\t\t</parameter>
${filterNodes.join("\n")}
\t\t</scenenode>
\t\t<aspectRatio>1</aspectRatio>
\t\t<flags>0</flags>
\t\t<timing in="0 1 1 0" out="${lastFrameTicks} 120000 1 0" offset="0 1 1 0"/>
\t\t<foldFlags>0</foldFlags>
\t\t<baseFlags>524304</baseFlags>
\t\t<parameter name="Properties" id="1" flags="8589938704"/>
\t\t<parameter name="Object" id="2" flags="8589938704">
\t\t\t<parameter name="Fixed Width" id="302" flags="12884901908" default="${width}" value="${width}"/>
\t\t\t<parameter name="Fixed Height" id="303" flags="12884901908" default="${height}" value="${height}"/>
\t\t\t<parameter name="Flatten" id="311" flags="8589934610" default="0" value="0"/>
\t\t\t<parameter name="Layer Order" id="305" flags="8589934610" default="0" value="0"/>
\t\t\t<parameter name="Aperture Width" id="312" flags="12884901906" default="${width}" value="${width}"/>
\t\t\t<parameter name="Aperture Height" id="313" flags="12884901906" default="${height}" value="${height}"/>
\t\t\t<parameter name="New Fixed Res Behavior" id="315" flags="8594194480" default="1" value="0"/>
\t\t</parameter>
\t</layer>
\t<audio name="Audio Layer" id="999209204">
\t\t<scenenode name="Master" id="999209205" factoryID="4" version="5">
\t\t\t<flags>0</flags>
\t\t\t<timing in="0 1 1 0" out="${lastFrameTicks} 120000 1 0" offset="0 1 1 0"/>
\t\t\t<foldFlags>0</foldFlags>
\t\t\t<baseFlags>524304</baseFlags>
\t\t\t<parameter name="Properties" id="1" flags="8589938704"/>
\t\t\t<parameter name="Object" id="2" flags="8589938704"/>
\t\t</scenenode>
\t\t<flags>0</flags>
\t\t<timing in="0 1 1 0" out="${lastFrameTicks} 120000 1 0" offset="0 1 1 0"/>
\t\t<foldFlags>0</foldFlags>
\t\t<baseFlags>524304</baseFlags>
\t\t<parameter name="Properties" id="1" flags="8589938704"/>
\t\t<parameter name="Object" id="2" flags="8589938704"/>
\t</audio>
\t<footage name="Media Layer" id="10006">
\t\t<clip name="Drop Zone" id="999209238">
\t\t\t<pathURL>Drop Zone.tiff</pathURL>
\t\t\t<missingWidth>1200</missingWidth>
\t\t\t<missingHeight>1200</missingHeight>
\t\t\t<missingDuration>0.033333333333333333</missingDuration>
\t\t\t<creationDuration>1</creationDuration>
\t\t\t<mediaID></mediaID>
\t\t\t<flags>0</flags>
\t\t\t<timing in="0 1 1 0" out="0 120000 1 0" offset="0 1 1 0"/>
\t\t\t<foldFlags>0</foldFlags>
\t\t\t<baseFlags>524304</baseFlags>
\t\t\t<parameter name="Properties" id="1" flags="8589938704"/>
\t\t\t<parameter name="Object" id="2" flags="8589938704">
\t\t\t\t<parameter name="Pixel Aspect Ratio" id="104" flags="12884901888" default="1" value="1"/>
\t\t\t\t<parameter name="Frame Rate" id="107" flags="8589934592" default="0" value="${Math.round(fps)}"/>
\t\t\t\t<parameter name="Fixed Width" id="114" flags="12884901888" default="600" value="600"/>
\t\t\t\t<parameter name="Fixed Height" id="115" flags="12884901888" default="600" value="600"/>
\t\t\t\t<parameter name="Use Background Color" id="116" flags="8589934594" default="0" value="0"/>
\t\t\t\t<parameter name="Missing Is Still" id="128" flags="8589934610" default="0" value="1"/>
\t\t\t</parameter>
\t\t</clip>
\t\t<flags>0</flags>
\t\t<timing in="0 1 1 0" out="${lastFrameTicks} 120000 1 0" offset="0 1 1 0"/>
\t\t<foldFlags>0</foldFlags>
\t\t<baseFlags>524304</baseFlags>
\t\t<parameter name="Properties" id="1" flags="8589938704"/>
\t\t<parameter name="Object" id="2" flags="8589938704"/>
\t</footage>
</scene>

</ozml>
`;
}

function rationalFrameSpec(fps) {
  const f = Number(fps) || 30;
  if (Math.abs(f - 23.976) < 0.01) return { num: 1001, den: 24000, label: "2398" };
  if (Math.abs(f - 29.97) < 0.01) return { num: 1001, den: 30000, label: "2997" };
  if (Math.abs(f - 59.94) < 0.01) return { num: 1001, den: 60000, label: "5994" };
  const r = Math.round(f);
  return { num: 100, den: r * 100, label: String(r) };
}

const VALID_FCP_FPS_LABELS = new Set(["2398", "24", "25", "2997", "30", "50", "5994", "60"]);

function fcpxmlFormatName(width, height, frameSpec) {
  if (!VALID_FCP_FPS_LABELS.has(frameSpec.label)) return "FFVideoFormatRateUndefined";
  if (width === 1280 && height === 720) return `FFVideoFormat720p${frameSpec.label}`;
  if (width === 1920 && height === 1080) return `FFVideoFormat1080p${frameSpec.label}`;
  if (width === 3840 && height === 2160) return `FFVideoFormat3840x2160p${frameSpec.label}`;
  if (width === 4096 && height === 2160) return `FFVideoFormat4096x2160p${frameSpec.label}`;
  return "FFVideoFormatRateUndefined";
}

function secondsToFcpxmlFrames(sec, frameSpec) {
  return Math.max(0, Math.round((Number(sec) || 0) * frameSpec.den / frameSpec.num));
}

function framesToFcpxmlTime(frames, frameSpec) {
  if (frames === 0) return "0s";
  return `${frames * frameSpec.num}/${frameSpec.den}s`;
}

function secondsToFcpxmlTime(sec, frameSpec) {
  return framesToFcpxmlTime(secondsToFcpxmlFrames(sec, frameSpec), frameSpec);
}

/**
 * Emit a standards-compliant FCPXML v1.11 project rig referencing native BENDR
 * FxPlug effect templates and keyframeAnimation curves from --automate.
 */
export function buildFcpxmlRigXml(analysis, opts = {}) {
  const mapping = loadFcpMapping();
  const width = opts.width || 1920;
  const height = opts.height || 1080;
  const fps = opts.fps || 30;
  const durationSec = (typeof opts.duration === "number" && opts.duration > 0) ? opts.duration : 10;
  const frameSpec = rationalFrameSpec(fps);
  const frameDur = `${frameSpec.num}/${frameSpec.den}s`;
  const totalDur = secondsToFcpxmlTime(durationSec, frameSpec);
  const titleXml = escapeXml(analysis.title);
  const fmtName = fcpxmlFormatName(width, height, frameSpec);

  const effectPlugins = (analysis.activePlugins || []).filter((p) => p.type !== "transition");
  const emitTwoClipTransition = Boolean(
    analysis.hasTwoClipTransition &&
      analysis.transitionPlugins &&
      analysis.transitionPlugins.length > 0 &&
      opts.videoPath &&
      opts.videoPathB
  );
  const stack = effectPlugins.length > 0 || emitTwoClipTransition
    ? effectPlugins
    : [{
        name: "BENDR Grade",
        shortName: "Grade",
        uuid: mapping.plugins["BENDR Grade"].uuid,
        type: "effect",
        overrideList: [],
        keyframes: [],
      }];

  const effectResources = [];
  const totalFrames = emitTwoClipTransition
    ? Math.max(4, secondsToFcpxmlFrames(durationSec, frameSpec))
    : secondsToFcpxmlFrames(durationSec, frameSpec);
  const seqDur = emitTwoClipTransition ? framesToFcpxmlTime(totalFrames, frameSpec) : totalDur;

  const renderParamLines = (active, keyPrefix, timeOpts = {}) => {
    const timeOffsetFrames = timeOpts.timeOffsetFrames || 0;
    const maxFrames = timeOpts.maxFrames !== undefined && timeOpts.maxFrames !== null ? timeOpts.maxFrames : null;
    const clampToRange = Boolean(timeOpts.clampToRange);
    const kfByParamId = new Map();
    for (const kf of active.keyframes || []) {
      kfByParamId.set(kf.paramID, kf);
    }
    const manualProgOn = Boolean(active.overrides && Number(active.overrides.manualProgress) >= 0.5);
    const paramLines = [];
    for (const ov of active.overrideList || []) {
      const kf = kfByParamId.get(ov.paramID);
      if (active.type === "transition" && ov.enumCase === "abMix" && !manualProgOn && !(kf && kf.points.length > 0)) {
        continue;
      }
      const keyAttr = `${keyPrefix}/${ov.paramID}`;
      if (kf && kf.points.length > 0) {
        const sortedPts = [...kf.points].sort((a, b) => a[0] - b[0]);
        const shiftedPts = sortedPts.map(([t, v]) => [secondsToFcpxmlFrames(t, frameSpec) - timeOffsetFrames, v]);
        const byFrame = new Map();

        if (clampToRange && maxFrames !== null) {
          for (const [fr, v] of shiftedPts) {
            byFrame.set(clamp(fr, 0, maxFrames), v);
          }
        } else if (maxFrames !== null || timeOffsetFrames !== 0) {
          const evalAt = (targetFr) => {
            if (targetFr <= shiftedPts[0][0]) return shiftedPts[0][1];
            if (targetFr >= shiftedPts[shiftedPts.length - 1][0]) return shiftedPts[shiftedPts.length - 1][1];
            for (let i = 1; i < shiftedPts.length; i++) {
              const [f0, v0] = shiftedPts[i - 1];
              const [f1, v1] = shiftedPts[i];
              if (targetFr <= f1) {
                if (f1 === f0) return v1;
                return v0 + (v1 - v0) * ((targetFr - f0) / (f1 - f0));
              }
            }
            return shiftedPts[shiftedPts.length - 1][1];
          };
          const inRange = shiftedPts.filter(([fr]) => fr >= 0 && (maxFrames === null || fr <= maxFrames));
          for (const [fr, v] of inRange) byFrame.set(fr, v);
          const hasBefore = shiftedPts.some(([fr]) => fr < 0);
          const hasAfter = maxFrames !== null && shiftedPts.some(([fr]) => fr > maxFrames);
          if (hasBefore && !byFrame.has(0)) byFrame.set(0, evalAt(0));
          if (hasAfter && maxFrames !== null && !byFrame.has(maxFrames)) byFrame.set(maxFrames, evalAt(maxFrames));
          if (byFrame.size === 0) {
            byFrame.set(0, shiftedPts[0][0] > (maxFrames ?? 0) ? shiftedPts[0][1] : shiftedPts[shiftedPts.length - 1][1]);
          }
        } else {
          for (const [fr, v] of shiftedPts) {
            byFrame.set(fr, v);
          }
        }

        const kfLines = [...byFrame.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([fr, v]) => `                        <keyframe time="${framesToFcpxmlTime(fr, frameSpec)}" value="${formatNum(v)}"/>`);
        paramLines.push(
          [
            `                <param name="${escapeXml(ov.fcpName)}" key="${keyAttr}" value="${formatNum(ov.fcpValue)}">`,
            `                    <keyframeAnimation>`,
            ...kfLines,
            `                    </keyframeAnimation>`,
            `                </param>`,
          ].join("\n")
        );
      } else {
        paramLines.push(
          `                <param name="${escapeXml(ov.fcpName)}" key="${keyAttr}" value="${formatNum(ov.fcpValue)}"/>`
        );
      }
    }
    return paramLines;
  };

  stack.forEach((active, idx) => {
    const refId = `r${idx + 2}`;
    const nameXml = escapeXml(active.name);
    const uid = `~/Effects.localized/BENDR/${active.name}/${active.name}.moef`;
    effectResources.push(
      `        <effect id="${refId}" name="${nameXml}" uid="${escapeXml(uid)}"/>`
    );
  });

  const buildFilterNodesForSpan = (timeOpts = {}) => stack.map((active, idx) => {
    const refId = `r${idx + 2}`;
    const nameXml = escapeXml(active.name);
    const paramLines = renderParamLines(active, "9999/10010", timeOpts);
    if (paramLines.length > 0) {
      return [
        `            <filter-video ref="${refId}" name="${nameXml}">`,
        ...paramLines,
        `            </filter-video>`,
      ].join("\n");
    }
    return `            <filter-video ref="${refId}" name="${nameXml}"/>`;
  });

  const mediaPath = opts.videoPath ? path.resolve(opts.videoPath) : null;
  const mediaPathB = opts.videoPathB ? path.resolve(opts.videoPathB) : null;
  let extraResourceXml = "";
  let spineClipXml = "";

  if (emitTwoClipTransition && mediaPath && mediaPathB) {
    const transActive = analysis.transitionPlugins[0];
    const transRef = `r${stack.length + 2}`;
    const assetARef = `r${stack.length + 3}`;
    const assetBRef = `r${stack.length + 4}`;
    const transNameXml = escapeXml(transActive.name);
    const transUid = `~/Transitions.localized/BENDR/${transActive.name}/${transActive.name}.motr`;
    effectResources.push(
      `        <effect id="${transRef}" name="${transNameXml}" uid="${escapeXml(transUid)}"/>`
    );

    const transDurSec = (typeof opts.transitionDuration === "number" && opts.transitionDuration > 0)
      ? opts.transitionDuration
      : Math.min(1, durationSec / 3);
    const halfFrames = Math.max(
      1,
      Math.min(Math.floor((totalFrames - 2) / 2), Math.floor(secondsToFcpxmlFrames(transDurSec, frameSpec) / 2))
    );
    const transFrames = halfFrames * 2;
    const midFrames = Math.floor(totalFrames / 2);

    const assetADur = framesToFcpxmlTime(Math.max(totalFrames, midFrames + halfFrames), frameSpec);
    const assetBDur = framesToFcpxmlTime(Math.max(totalFrames, totalFrames - midFrames + halfFrames), frameSpec);
    const clipAName = escapeXml(path.basename(mediaPath, path.extname(mediaPath)));
    const clipBName = escapeXml(path.basename(mediaPathB, path.extname(mediaPathB)));
    const fileAUrl = escapeXml(pathToFileURL(mediaPath).href);
    const fileBUrl = escapeXml(pathToFileURL(mediaPathB).href);

    extraResourceXml =
      `\n        <asset id="${assetARef}" name="${clipAName}" start="0s" duration="${assetADur}" hasVideo="1" format="r1">\n            <media-rep kind="original-media" src="${fileAUrl}"/>\n        </asset>` +
      `\n        <asset id="${assetBRef}" name="${clipBName}" start="0s" duration="${assetBDur}" hasVideo="1" format="r1">\n            <media-rep kind="original-media" src="${fileBUrl}"/>\n        </asset>`;

    const transParamLines = renderParamLines(transActive, "9999/10002/10009/3/10010", {
      timeOffsetFrames: 0,
      maxFrames: transFrames,
      clampToRange: true,
    });
    const transFilterXml = transParamLines.length > 0
      ? [
          `                        <filter-video ref="${transRef}" name="${transNameXml}">`,
          ...transParamLines.map((l) => "            " + l),
          `                        </filter-video>`,
        ].join("\n")
      : `                        <filter-video ref="${transRef}" name="${transNameXml}"/>`;

    const indentedFiltersA = buildFilterNodesForSpan({
      timeOffsetFrames: 0,
      maxFrames: midFrames + halfFrames,
    }).map((n) => "        " + n.replace(/\n/g, "\n        "));
    const indentedFiltersB = buildFilterNodesForSpan({
      timeOffsetFrames: midFrames - halfFrames,
      maxFrames: totalFrames - midFrames + halfFrames,
    }).map((n) => "        " + n.replace(/\n/g, "\n        "));
    spineClipXml = [
      `                    <asset-clip ref="${assetARef}" offset="0s" name="${clipAName}" duration="${framesToFcpxmlTime(midFrames, frameSpec)}" start="0s">`,
      ...indentedFiltersA,
      `                    </asset-clip>`,
      `                    <transition name="${transNameXml}" offset="${framesToFcpxmlTime(midFrames - halfFrames, frameSpec)}" duration="${framesToFcpxmlTime(transFrames, frameSpec)}">`,
      transFilterXml,
      `                    </transition>`,
      `                    <asset-clip ref="${assetBRef}" offset="${framesToFcpxmlTime(midFrames, frameSpec)}" name="${clipBName}" duration="${framesToFcpxmlTime(totalFrames - midFrames, frameSpec)}" start="${framesToFcpxmlTime(halfFrames, frameSpec)}">`,
      ...indentedFiltersB,
      `                    </asset-clip>`,
    ].join("\n");
  } else if (mediaPath) {
    const filterNodes = buildFilterNodesForSpan();
    const assetRef = `r${stack.length + 2}`;
    const clipName = escapeXml(path.basename(mediaPath, path.extname(mediaPath)));
    const fileUrl = escapeXml(pathToFileURL(mediaPath).href);
    extraResourceXml = `\n        <asset id="${assetRef}" name="${clipName}" start="0s" duration="${totalDur}" hasVideo="1" format="r1">\n            <media-rep kind="original-media" src="${fileUrl}"/>\n        </asset>`;
    spineClipXml = [
      `                    <asset-clip ref="${assetRef}" offset="0s" name="${clipName}" duration="${totalDur}" start="0s">`,
      ...filterNodes.map((n) => "        " + n.replace(/\n/g, "\n        ")),
      `                    </asset-clip>`,
    ].join("\n");
  } else {
    const filterNodes = buildFilterNodesForSpan();
    // FCPXML v1.11 DTD forbids <filter-video> inside <gap>; mount filters on a standard Custom generator <video> clip.
    const genRef = `r${stack.length + 2}`;
    extraResourceXml = `\n        <effect id="${genRef}" name="Custom" uid=".../Generators.localized/Solids.localized/Custom.localized/Custom.motn"/>`;
    spineClipXml = [
      `                    <video ref="${genRef}" offset="0s" name="${titleXml}" duration="${totalDur}" start="0s">`,
      ...filterNodes.map((n) => "        " + n.replace(/\n/g, "\n        ")),
      `                    </video>`,
    ].join("\n");
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.11">
    <resources>
        <format id="r1" name="${fmtName}" frameDuration="${frameDur}" width="${width}" height="${height}" colorSpace="1-1-1 (Rec. 709)"/>
${effectResources.join("\n")}${extraResourceXml}
    </resources>
    <library>
        <event name="${titleXml}">
            <project name="${titleXml}">
                <sequence format="r1" duration="${seqDur}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
                    <spine>
${spineClipXml}
                    </spine>
                </sequence>
            </project>
        </event>
    </library>
</fcpxml>
`;
}

/**
 * High-level zero-browser export entry point used by both CLI and HTTP API.
 */
export function runFcpExport(job, opts = {}) {
  const baseDir = opts.baseDir || process.cwd();
  const resolveFile = (f) => (path.isAbsolute(f) ? f : path.resolve(baseDir, f));
  const singleClipOnly = Boolean(opts.singleClipOnly ?? (job.exportFcpMoef && !job.exportFcpxmlRig && !opts.returnXml));
  const analysis = analyzeFcpExport(job, { ...opts, singleClipOnly });

  const width = job._explicitWidth === false ? 1920 : (job.width || 1920);
  const height = job._explicitHeight === false ? 1080 : (job.height || 1080);
  const fps = job.fps || 30;
  const videoPath = job.channels && job.channels.A ? resolveFile(job.channels.A) : null;
  const videoPathB = job.channels && job.channels.B ? resolveFile(job.channels.B) : null;
  let duration = 10;
  if (typeof job.duration === "string" && job.duration.toLowerCase() === "auto" && videoPath) {
    try {
      const info = probeMedia(videoPath);
      if (info && info.duration > 0) duration = info.duration;
      else if (info && info.frameCount > 0) duration = info.frameCount / fps;
    } catch (_) { /* fall back to 10s */ }
  } else if (job._explicitDuration !== false && typeof job.duration === "number" && job.duration > 0) {
    duration = job.duration;
  }

  let moefPath = null;
  let moefXml = null;
  let fcpxmlPath = null;
  let fcpxmlXml = null;
  const warnings = [...analysis.warnings];

  if (job.exportFcpMoef || opts.returnXml) {
    if (job.exportFcpMoef && analysis.hasTwoClipTransition) {
      warnings.push("BENDR Transition and Channel B were exported in the FCPXML rig and omitted from the single-clip .moef template.");
    }
    moefXml = buildCompoundMoefXml(analysis, { width, height, fps });
    if (job.exportFcpMoef) {
      moefPath = resolveFile(job.exportFcpMoef);
      fs.mkdirSync(path.dirname(moefPath), { recursive: true });
      fs.writeFileSync(moefPath, moefXml, "utf8");
    }
  }

  if (job.exportFcpxmlRig || opts.returnXml) {
    if (analysis.hasTwoClipTransition && analysis.transitionPlugins.length > 0) {
      const effectiveTransDurSec = (typeof job.transitionDuration === "number" && job.transitionDuration > 0)
        ? job.transitionDuration
        : Math.min(1, duration / 3);
      const abKf = (analysis.transitionPlugins[0].keyframes || []).find((kf) => kf.enumCase === "abMix");
      if (abKf && abKf.points.length > 0) {
        const maxT = Math.max(...abKf.points.map(([t]) => t));
        if (maxT > effectiveTransDurSec + 1e-6) {
          warnings.push(`Transition abMix keyframe at ${formatNum(maxT)}s exceeds transition duration (${formatNum(effectiveTransDurSec)}s) and was clamped to the transition span.`);
        }
      }
    }
    fcpxmlXml = buildFcpxmlRigXml(analysis, {
      width,
      height,
      fps,
      duration,
      videoPath,
      videoPathB,
      transitionDuration: job.transitionDuration,
    });
    if (job.exportFcpxmlRig) {
      fcpxmlPath = resolveFile(job.exportFcpxmlRig);
      fs.mkdirSync(path.dirname(fcpxmlPath), { recursive: true });
      fs.writeFileSync(fcpxmlPath, fcpxmlXml, "utf8");
    }
  }

  return {
    ok: true,
    mode: "fcp-export",
    version: BENDR_VERSION,
    title: analysis.title,
    preset: analysis.preset,
    outputs: {
      moef: moefPath,
      fcpxml: fcpxmlPath,
    },
    coverage: {
      activePluginCount: analysis.activePlugins.length,
      activePlugins: analysis.activePlugins.map((p) => ({
        name: p.name,
        uuid: p.uuid,
        type: p.type,
        signalOrder: p.signalOrder,
        overrideCount: p.overrideList.length,
        keyframeCount: p.keyframes.length,
        overrides: p.overrideList,
      })),
      transitionPluginCount: analysis.transitionPlugins.length,
      transitionPlugins: analysis.transitionPlugins.map((p) => ({
        name: p.name,
        uuid: p.uuid,
        type: p.type,
        signalOrder: p.signalOrder,
        overrideCount: p.overrideList.length,
        keyframeCount: p.keyframes.length,
        overrides: p.overrideList,
      })),
      hasTwoClipTransition: analysis.hasTwoClipTransition,
      mappedParamCount: analysis.mappedParams.length,
      unmappedActiveParamCount: analysis.unmappedActiveParams.length,
      unmappedActiveParams: analysis.unmappedActiveParams,
      unmappedAutomationKeys: analysis.unmappedAutomationKeys,
      unmappedFeatures: analysis.unmappedFeatures,
      coverageRatio: analysis.coverageRatio,
      needsHeadlessBake: analysis.needsHeadlessBake,
    },
    warnings,
    ...(opts.returnXml ? { moefXml, fcpxmlXml } : {}),
  };
}
