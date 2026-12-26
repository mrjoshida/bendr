#!/usr/bin/env node
/**
 * Generates dist/fcp_mapping.json: the canonical crosswalk between BENDR's
 * parameter/discrete schema (dist/params_schema.json) and the 15 native
 * Final Cut Pro FxPlug 4 plugins in bendr-fcp.
 *
 * Usage:
 *   node scripts/build_fcp_mapping.mjs [--fcp-dir ../bendr-fcp] [--out dist/fcp_mapping.json]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const GROUP_UUID = "B4C2D1E0-4567-4890-ABCD-EF0123456789";

// Canonical BENDR signal-chain order for stacking FxPlug filters in FCP
const SIGNAL_ORDER = [
  "BENDR Synth",
  "BENDR Spatial",
  "BENDR Feedback",
  "BENDR VHS",
  "BENDR Colour",
  "BENDR Corrupt",
  "BENDR Signal Lab",
  "BENDR Flow",
  "BENDR Melt",
  "BENDR Scan",
  "BENDR Dirty",
  "BENDR Transition",
  "BENDR Grade",
  "BENDR Optics",
  "BENDR CRT",
];

// Explicit BENDR param/switch name -> { plugin, enumCase, transform? } overrides
// Handles naming aliases, discrete switches, and primary ownership for shared params
const EXPLICIT_ALIASES = {
  // Synth discrete switches
  genShape: { plugin: "BENDR Synth", enumCase: "shape" },
  genWave: { plugin: "BENDR Synth", enumCase: "wave" },
  genCol: { plugin: "BENDR Synth", enumCase: "colmode" },
  // Feedback aliases
  delayF: { plugin: "BENDR Feedback", enumCase: "delayFrames" },
  // Grade palette preset (virtual/export knob)
  gradePalettePreset: { plugin: "BENDR Grade", enumCase: "gradePalettePreset" },
  // Transition value transforms (0..1 -> 0..7 menu)
  wipeBordCol: { plugin: "BENDR Transition", enumCase: "wipeBordCol", transform: { op: "scaleInt", factor: 7 } },
  mixKeyEdgeCol: { plugin: "BENDR Transition", enumCase: "mixKeyEdgeCol", transform: { op: "scaleInt", factor: 7 } },
  // Grade palette method transform (BENDR 1..5 -> FCP 0..4 popup)
  gradePalMethod: { plugin: "BENDR Grade", enumCase: "gradePalMethod", transform: { op: "offsetInt", delta: -1, min: 0, max: 4 } },
};

// Preferred primary plugin when multiple FCP plugins expose the same BENDR parameter
const PREFERRED_OWNER = {
  // Spatial owns framing / geometry / mirror / kaleidoscope (avoids double-transform with Feedback)
  srcZoom: "BENDR Spatial",
  srcX: "BENDR Spatial",
  srcY: "BENDR Spatial",
  srcRot: "BENDR Spatial",
  flipMode: "BENDR Spatial",
  mirrorMode: "BENDR Spatial",
  multiN: "BENDR Spatial",
  edgeMode: "BENDR Spatial",
  kaleido: "BENDR Spatial",
  kaleidoN: "BENDR Spatial",
  kaleidoRot: "BENDR Spatial",
  kaleidoX: "BENDR Spatial",
  kaleidoY: "BENDR Spatial",
  shake: "BENDR Spatial",
  shakeRate: "BENDR Spatial",
  // Flow owns meltDir / meltGate when both Flow and Melt expose them; Melt owns edge* + meltMode/meltZoom/meltSoft/meltHue
  meltDir: "BENDR Flow",
  meltGate: "BENDR Flow",
  // Optics owns pure lens/HUD/film effects; CRT owns display + shared CRT/Optics defaults (with dynamic Optics fallback in exporter)
  lensCA: "BENDR Optics",
  lensStreak: "BENDR Optics",
  streakHue: "BENDR Optics",
  lensSmudge: "BENDR Optics",
  lightLeak: "BENDR Optics",
  leakHue: "BENDR Optics",
  gateHair: "BENDR Optics",
  lcdGrid: "BENDR Optics",
  osdMode: "BENDR Optics",
  bloom: "BENDR CRT",
  bloomRad: "BENDR CRT",
  halation: "BENDR CRT",
  vignette: "BENDR CRT",
  dust: "BENDR CRT",
  scratches: "BENDR CRT",
  grain: "BENDR CRT",
  grainModel: "BENDR CRT",
  grainSize: "BENDR CRT",
  grainChroma: "BENDR CRT",
  osdShow: "BENDR CRT",
  osdGlow: "BENDR CRT",
};

// Parameters shared between BENDR CRT and BENDR Optics that can route cleanly to
// BENDR Optics when no CRT-exclusive display controls are active.
const CRT_OPTICS_SHARED = [
  "bloom", "bloomRad", "halation", "vignette", "dust", "scratches",
  "grain", "grainModel", "grainSize", "grainChroma", "osdShow", "osdGlow",
];

function parseArgs(argv) {
  let fcpDir = path.resolve(ROOT, "../bendr-fcp");
  let outPath = path.join(ROOT, "dist/fcp_mapping.json");
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--fcp-dir" && argv[i + 1]) fcpDir = path.resolve(argv[++i]);
    else if (argv[i] === "--out" && argv[i + 1]) outPath = path.resolve(argv[++i]);
  }
  return { fcpDir, outPath };
}

function parseMakeTemplatesPlugins(fcpDir) {
  const file = path.join(fcpDir, "Scripts/make_templates.py");
  const text = fs.readFileSync(file, "utf8");
  const plugins = [];
  const re = /\{"name":\s*"([^"]+)",\s*"uuid":\s*"([^"]+)",\s*"type":\s*"([^"]+)",\s*"desc":\s*"([^"]+)"\}/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    plugins.push({
      name: m[1],
      uuid: m[2],
      type: m[3],
      desc: m[4],
      signalOrder: SIGNAL_ORDER.indexOf(m[1]),
    });
  }
  plugins.sort((a, b) => a.signalOrder - b.signalOrder);
  return plugins;
}

function parseSwiftPluginParams(fcpDir, pluginName) {
  const cleanName = pluginName.replace(/\s+/g, "");
  const paramFile = path.join(fcpDir, `${cleanName}Service`, `${cleanName}Params.swift`);
  const filterFile = path.join(fcpDir, `${cleanName}Service`, `${cleanName}Filter.swift`);
  const pText = fs.readFileSync(paramFile, "utf8");
  const fText = fs.readFileSync(filterFile, "utf8");

  const idMap = {};
  for (const m of pText.matchAll(/case\s+(\w+)\s*=\s*(\d+)/g)) {
    idMap[m[1]] = parseInt(m[2], 10);
  }

  const params = [];
  const seenIds = new Set();

  // Float sliders
  const floatRe = /addFloatSlider\(\s*withName:\s*"([^"]+)",\s*parameterID:\s*\w+ParamID\.(\w+)\.rawValue,\s*defaultValue:\s*([0-9.\-]+),\s*parameterMin:\s*([0-9.\-]+),\s*parameterMax:\s*([0-9.\-]+)/g;
  for (const m of fText.matchAll(floatRe)) {
    const id = idMap[m[2]];
    if (id && !seenIds.has(id)) {
      seenIds.add(id);
      params.push({
        id,
        enumCase: m[2],
        name: m[1],
        type: "float",
        default: parseFloat(m[3]),
        min: parseFloat(m[4]),
        max: parseFloat(m[5]),
      });
    }
  }

  // Int sliders
  const intRe = /addIntSlider\(\s*withName:\s*"([^"]+)",\s*parameterID:\s*\w+ParamID\.(\w+)\.rawValue,\s*defaultValue:\s*([0-9\-]+),\s*parameterMin:\s*([0-9\-]+),\s*parameterMax:\s*([0-9\-]+)/g;
  for (const m of fText.matchAll(intRe)) {
    const id = idMap[m[2]];
    if (id && !seenIds.has(id)) {
      seenIds.add(id);
      params.push({
        id,
        enumCase: m[2],
        name: m[1],
        type: "int",
        default: parseInt(m[3], 10),
        min: parseInt(m[4], 10),
        max: parseInt(m[5], 10),
      });
    }
  }

  // Popup menus
  const popupRe = /addPopupMenu\(\s*withName:\s*"([^"]+)",\s*parameterID:\s*\w+ParamID\.(\w+)\.rawValue,\s*defaultValue:\s*(\d+),\s*menuEntries:\s*\[([^\]]*)\]/gs;
  for (const m of fText.matchAll(popupRe)) {
    const id = idMap[m[2]];
    if (id && !seenIds.has(id)) {
      seenIds.add(id);
      const entries = [...m[4].matchAll(/"([^"]+)"/g)].map((e) => e[1]);
      params.push({
        id,
        enumCase: m[2],
        name: m[1],
        type: "menu",
        default: parseInt(m[3], 10),
        min: 0,
        max: Math.max(0, entries.length - 1),
        entries,
      });
    }
  }

  // Toggle buttons
  const toggleRe = /addToggleButton\(\s*withName:\s*"([^"]+)",\s*parameterID:\s*\w+ParamID\.(\w+)\.rawValue,\s*defaultValue:\s*(true|false)/g;
  for (const m of fText.matchAll(toggleRe)) {
    const id = idMap[m[2]];
    if (id && !seenIds.has(id)) {
      seenIds.add(id);
      params.push({
        id,
        enumCase: m[2],
        name: m[1],
        type: "toggle",
        default: m[3] === "true" ? 1 : 0,
        min: 0,
        max: 1,
      });
    }
  }

  params.sort((a, b) => a.id - b.id);
  return params;
}

function classifyUnmapped(key, section) {
  if (section === "layers" || /^lay/.test(key)) return "layerStack";
  if (section === "mixer2" || section === "mixerM" || /^busSrc/.test(key) || /2$|M$/.test(key)) return "multiChannelMixer";
  if (section === "txt") return "textShapes";
  if (section === "field" || /^il[A-Z]/.test(key) || (/^field/.test(key) && section !== "lab")) return "interlaceField";
  if (section === "codec" || /^codec/.test(key)) return "codecSim";
  if (section === "key" || section === "keyer") return "channelKeyer";
  if (section === "time") return "timeBase";
  if (section === "audio") return "audioReactive";
  return "noNativePlugin";
}

function run() {
  const { fcpDir, outPath } = parseArgs(process.argv);
  const schemaPath = path.join(ROOT, "dist/params_schema.json");
  const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));

  const pluginList = parseMakeTemplatesPlugins(fcpDir);
  if (pluginList.length !== 15) {
    throw new Error(`Expected 15 plugins in bendr-fcp/Scripts/make_templates.py, found ${pluginList.length}`);
  }

  const plugins = {};
  const byEnumCase = new Map(); // enumCase -> [{ plugin, param }]

  for (const pl of pluginList) {
    const params = parseSwiftPluginParams(fcpDir, pl.name);
    plugins[pl.name] = {
      name: pl.name,
      shortName: pl.name.replace(/^BENDR\s+/, ""),
      uuid: pl.uuid,
      type: pl.type,
      desc: pl.desc,
      signalOrder: pl.signalOrder,
      paramCount: params.length,
      params,
    };
    for (const p of params) {
      if (!byEnumCase.has(p.enumCase)) byEnumCase.set(p.enumCase, []);
      byEnumCase.get(p.enumCase).push({ plugin: pl.name, param: p });
    }
  }

  // Collect all BENDR keys (continuous params + discrete switches)
  const bendrKeys = [];
  for (const p of schema.params) {
    bendrKeys.push({
      key: p.id,
      kind: "param",
      section: p.section,
      master: p.scope === "master",
      default: p.default,
      min: p.min,
      max: p.max,
      step: p.step,
    });
  }
  for (const [k, d] of Object.entries(schema.discrete || {})) {
    if (schema.params.some((p) => p.id === k)) continue;
    const defVal = d.def !== undefined ? d.def : d.default;
    bendrKeys.push({
      key: k,
      kind: "discrete",
      section: d.section || "discrete",
      master: true,
      default: defVal,
      min: d.min ?? 0,
      max: d.max ?? 1,
      type: d.kind || d.type,
    });
  }
  // Include virtual/CLI discrete switches
  for (const [k, spec] of Object.entries(schema.cliDiscrete || {})) {
    if (bendrKeys.some((x) => x.key === k)) continue;
    bendrKeys.push({
      key: k,
      kind: "cliDiscrete",
      section: "cliDiscrete",
      master: true,
      default: 0,
      values: spec.values || null,
    });
  }
  // Ensure virtual synth mode switches (genMode.A -> genShape / genWave / genCol) are included
  for (const [k, def] of [["genShape", 0], ["genWave", 0], ["genCol", 0]]) {
    if (!bendrKeys.some((x) => x.key === k)) {
      bendrKeys.push({
        key: k,
        kind: "virtual",
        section: "gen",
        master: false,
        default: def,
      });
    }
  }

  const paramMap = {};
  const unmapped = {};

  for (const bk of bendrKeys) {
    const alias = EXPLICIT_ALIASES[bk.key];
    let targetPlugin = null;
    let targetParam = null;
    let transform = { op: "identity" };
    let alternateOwners = [];

    if (alias) {
      const pl = plugins[alias.plugin];
      targetParam = pl.params.find((p) => p.enumCase === alias.enumCase) || null;
      if (targetParam) {
        targetPlugin = alias.plugin;
        if (alias.transform) transform = alias.transform;
      }
    } else if (byEnumCase.has(bk.key)) {
      const candidates = byEnumCase.get(bk.key);
      const preferred = PREFERRED_OWNER[bk.key];
      const chosen = preferred
        ? (candidates.find((c) => c.plugin === preferred) || candidates[0])
        : candidates[0];
      targetPlugin = chosen.plugin;
      targetParam = chosen.param;
      alternateOwners = candidates
        .filter((c) => c.plugin !== targetPlugin)
        .map((c) => ({
          plugin: c.plugin,
          uuid: plugins[c.plugin].uuid,
          paramID: c.param.id,
          enumCase: c.param.enumCase,
          name: c.param.name,
          type: c.param.type,
          default: c.param.default,
        }));
    }

    if (targetPlugin && targetParam) {
      if (transform.op === "identity" && targetParam.type === "toggle") {
        transform = { op: "boolToInt" };
      }
      paramMap[bk.key] = {
        bendrKey: bk.key,
        bendrKind: bk.kind,
        bendrSection: bk.section,
        bendrMaster: bk.master,
        bendrDefault: bk.default,
        plugin: targetPlugin,
        uuid: plugins[targetPlugin].uuid,
        paramID: targetParam.id,
        enumCase: targetParam.enumCase,
        fcpName: targetParam.name,
        fcpType: targetParam.type,
        fcpDefault: targetParam.default,
        fcpMin: targetParam.min,
        fcpMax: targetParam.max,
        transform,
        ...(alternateOwners.length ? { alternateOwners } : {}),
      };
    } else {
      unmapped[bk.key] = {
        bendrKey: bk.key,
        bendrKind: bk.kind,
        bendrSection: bk.section,
        reason: classifyUnmapped(bk.key, bk.section),
      };
    }
  }

  // Also include explicit virtual mappings for patch-level BENDR Grade palette preset & Frame Guard
  const gradePalParam = plugins["BENDR Grade"].params.find((p) => p.enumCase === "gradePalettePreset");
  if (gradePalParam) {
    paramMap.gradePalettePreset = {
      bendrKey: "gradePalettePreset",
      bendrKind: "virtual",
      bendrSection: "grade",
      bendrMaster: true,
      bendrDefault: 0,
      plugin: "BENDR Grade",
      uuid: plugins["BENDR Grade"].uuid,
      paramID: gradePalParam.id,
      enumCase: gradePalParam.enumCase,
      fcpName: gradePalParam.name,
      fcpType: gradePalParam.type,
      fcpDefault: gradePalParam.default,
      fcpMin: gradePalParam.min,
      fcpMax: gradePalParam.max,
      transform: { op: "identity" },
    };
  }
  const frameGuardParam = plugins["BENDR CRT"].params.find((p) => p.enumCase === "frameGuard");
  if (frameGuardParam) {
    paramMap.frameGuard = {
      bendrKey: "frameGuard",
      bendrKind: "virtual",
      bendrSection: "crt",
      bendrMaster: true,
      bendrDefault: 0,
      plugin: "BENDR CRT",
      uuid: plugins["BENDR CRT"].uuid,
      paramID: frameGuardParam.id,
      enumCase: frameGuardParam.enumCase,
      fcpName: frameGuardParam.name,
      fcpType: frameGuardParam.type,
      fcpDefault: frameGuardParam.default,
      fcpMin: frameGuardParam.min,
      fcpMax: frameGuardParam.max,
      transform: { op: "identity" },
    };
  }

  const out = {
    version: schema.version,
    schemaVersion: 1,
    groupUUID: GROUP_UUID,
    signalOrder: SIGNAL_ORDER,
    crtOpticsShared: CRT_OPTICS_SHARED,
    counts: {
      plugins: pluginList.length,
      fcpTotalParams: Object.values(plugins).reduce((n, p) => n + p.paramCount, 0),
      mappedBendrKeys: Object.keys(paramMap).length,
      unmappedBendrKeys: Object.keys(unmapped).length,
    },
    plugins,
    paramMap,
    unmapped,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n", "utf8");
  console.log(
    `built ${path.relative(ROOT, outPath)} (${out.counts.plugins} plugins, ${out.counts.fcpTotalParams} FCP controls, ${out.counts.mappedBendrKeys} mapped BENDR keys, ${out.counts.unmappedBendrKeys} unmapped)`
  );
}

run();
