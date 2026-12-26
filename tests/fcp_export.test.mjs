import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  loadFcpMapping,
  transformValueForFcp,
  analyzeFcpExport,
  buildCompoundMoefXml,
  buildFcpxmlRigXml,
  runFcpExport,
} from "../cli/lib/fcp_export.js";
import { describeEngine } from "../cli/lib/describe.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const CLI = path.join(ROOT, "cli/bendr-render.js");

test("dist/fcp_mapping.json covers all 7 core stateless FxPlug 4 plugins and v39 parity params", () => {
  const map = loadFcpMapping();
  assert.equal(map.counts.plugins, 7);
  assert.equal(Object.keys(map.plugins).length, 7);
  assert.ok(map.counts.fcpTotalParams >= 190, `expected >=190 FCP controls, got ${map.counts.fcpTotalParams}`);
  assert.ok(map.counts.mappedBendrKeys >= 175, `expected >=175 mapped BENDR keys, got ${map.counts.mappedBendrKeys}`);

  // All 7 core plugins have valid UUIDs, effect type, and unique ascending signalOrder
  const orders = new Set();
  for (const pl of Object.values(map.plugins)) {
    assert.match(pl.uuid, /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i);
    assert.equal(pl.type, "effect");
    assert.ok(pl.signalOrder >= 0 && pl.signalOrder < 7);
    assert.ok(!orders.has(pl.signalOrder), `duplicate signalOrder ${pl.signalOrder}`);
    orders.add(pl.signalOrder);
    assert.ok(pl.paramCount > 0, `${pl.name} has 0 params`);
  }

  // Verify v39 parity & core 7 mappings
  assert.equal(map.paramMap.gradeMix.plugin, "BENDR Grade");
  assert.equal(map.paramMap.gradeContrast.plugin, "BENDR Grade");
  assert.equal(map.paramMap.gradePalMethod.plugin, "BENDR Grade");
  assert.equal(map.paramMap.gradePalMethod.transform.op, "offsetInt");
  assert.equal(map.paramMap.gradePalettePreset.plugin, "BENDR Grade");
  assert.equal(map.paramMap.frameGuard.plugin, "BENDR CRT");
  assert.equal(map.paramMap.grainModel.plugin, "BENDR CRT");
  assert.equal(map.paramMap.grainSize.plugin, "BENDR CRT");
  assert.equal(map.paramMap.grainChroma.plugin, "BENDR CRT");
  assert.equal(map.paramMap.grain.bendrMaster, true);
  assert.equal(map.paramMap.gradeContrast.bendrMaster, true);
  assert.equal(map.paramMap.tear.bendrMaster, false);
  assert.equal(map.paramMap.osdMode.bendrDefault, 1);

  // Stateful/temporal stages are explicitly categorized for headless baking
  assert.equal(map.unmapped.fbAmount.reason, "statefulHeadlessOnly");
  assert.equal(map.unmapped.mosh.reason, "statefulHeadlessOnly");
  assert.equal(map.unmapped.scanAmt.reason, "statefulHeadlessOnly");
});

test("transformValueForFcp converts menu offsets, scaled colors, and toggles accurately", () => {
  const map = loadFcpMapping();
  assert.equal(transformValueForFcp(1, map.paramMap.gradePalMethod), 0);
  assert.equal(transformValueForFcp(2, map.paramMap.gradePalMethod), 1);
  assert.equal(transformValueForFcp(5, map.paramMap.gradePalMethod), 4);
  assert.equal(transformValueForFcp(true, { transform: { op: "boolToInt" }, fcpType: "toggle", fcpMin: 0, fcpMax: 1 }), 1);
  assert.equal(transformValueForFcp(0, { transform: { op: "boolToInt" }, fcpType: "toggle", fcpMin: 0, fcpMax: 1 }), 0);
  assert.equal(transformValueForFcp(0.5, { transform: { op: "scaleInt", factor: 7 }, fcpType: "menu", fcpMin: 0, fcpMax: 7 }), 4);
});

test("smart CRT vs Optics routing avoids double-application and unwanted CRT stacking", () => {
  // Film look: Grade + Optics + 35mm grain (NO CRT-exclusive params) -> BENDR Grade + BENDR Optics only
  const filmAnalysis = analyzeFcpExport({
    params: [
      { key: "gradeContrast", val: 1.25, ch: "A", hasPrefix: false },
      { key: "gradeWarmth", val: 0.2, ch: "A", hasPrefix: false },
      { key: "lensCA", val: 0.3, ch: "A", hasPrefix: false },
      { key: "halation", val: 0.55, ch: "A", hasPrefix: false },
      { key: "grain", val: 0.45, ch: "A", hasPrefix: false },
      { key: "grainModel", val: 1, ch: "A", hasPrefix: false },
      { key: "grainSize", val: 1.35, ch: "A", hasPrefix: false },
      { key: "grainChroma", val: 0.4, ch: "A", hasPrefix: false },
    ],
  });
  const filmPlugins = filmAnalysis.activePlugins.map((p) => p.name);
  assert.deepEqual(filmPlugins, ["BENDR Grade", "BENDR Optics"]);
  assert.equal(filmAnalysis.needsHeadlessBake, false);
  assert.equal(filmAnalysis.coverageRatio, 1);

  // CRT look: scanlines + curvature + grain + frameGuard -> BENDR CRT owns shared grain/halation
  const crtAnalysis = analyzeFcpExport({
    params: [
      { key: "scanlines", val: 0.6, ch: "A", hasPrefix: false },
      { key: "curvature", val: 0.3, ch: "A", hasPrefix: false },
      { key: "grain", val: 0.35, ch: "A", hasPrefix: false },
      { key: "grainModel", val: 1, ch: "A", hasPrefix: false },
      { key: "frameGuard", val: 1, ch: "A", hasPrefix: false },
    ],
  });
  const crtPlugins = crtAnalysis.activePlugins.map((p) => p.name);
  assert.deepEqual(crtPlugins, ["BENDR CRT"]);
  assert.equal(crtAnalysis.coverageRatio, 1);
});

test("multi-plugin signal chain ordering and unmapped stateful coverage reporting", () => {
  const analysis = analyzeFcpExport({
    fcpName: "Test & Rig <v1>",
    params: [
      { key: "scanlines", val: 0.4, ch: "A", hasPrefix: false },
      { key: "gradeContrast", val: 1.3, ch: "A", hasPrefix: false },
      { key: "chromaBleed", val: 0.5, ch: "A", hasPrefix: false },
      { key: "pixelSort", val: 0.7, ch: "A", hasPrefix: false },
      { key: "fbAmount", val: 0.8, ch: "A", hasPrefix: false },
      { key: "txtSize", val: 0.8, ch: "A", hasPrefix: false },
      { key: "tear", val: 0.4, ch: "B", hasPrefix: true },
    ],
    automate: {
      "A:chromaBleed": [[0, 0.2], [2.5, 0.8]],
      "B:tear": [[0, 0.1], [1.0, 0.5]],
      "__flush": [1.5],
    },
  });

  assert.deepEqual(
    analysis.activePlugins.map((p) => p.name),
    ["BENDR VHS", "BENDR Corrupt", "BENDR Grade", "BENDR CRT"]
  );
  assert.equal(analysis.needsHeadlessBake, true);
  assert.ok(analysis.unmappedActiveParams.some((u) => u.key === "fbAmount" && u.reason === "statefulHeadlessOnly"));
  assert.ok(analysis.unmappedActiveParams.some((u) => u.key === "txtSize" && u.reason === "textShapes"));
  assert.ok(analysis.unmappedActiveParams.some((u) => u.key === "B:tear" && u.reason === "multiChannelInput"));
  assert.ok(analysis.unmappedAutomationKeys.some((u) => u.key === "B:tear"));

  // Validate compound .moef XML
  const moef = buildCompoundMoefXml(analysis, { width: 1920, height: 1080, fps: 24 });
  assert.ok(moef.includes('<ozml version="5.11">'));
  assert.ok(moef.includes("Test &amp; Rig &lt;v1&gt;"));
  assert.ok(moef.includes('id="10010" factoryID="7" pluginUUID="B4C2D1E0-4567-4890-ABCD-EF0123456780"'));
  assert.ok(moef.includes('id="10011" factoryID="7" pluginUUID="C3A2B3C4-D5E6-4789-8A1B-2C3D4E5F6A7A"'));
  assert.ok(moef.includes('id="10012" factoryID="7" pluginUUID="F9A2B3C4-D5E6-4789-8A1B-2C3D4E5F6A78"'));
  assert.ok(moef.includes('id="10013" factoryID="7" pluginUUID="B4C2D1E0-4567-4890-ABCD-EF0123456781"'));
  assert.ok(moef.includes('name="Corrupt - Pixel Sort"'));
  assert.ok(moef.includes('name="Grade - Contrast"'));

  // Validate FCPXML v1.11 rig XML + keyframes
  const map = loadFcpMapping();
  const fcpxml = buildFcpxmlRigXml(analysis, { width: 1920, height: 1080, fps: 23.976, duration: 5 });
  assert.ok(fcpxml.includes('<fcpxml version="1.11">'));
  assert.ok(fcpxml.includes('frameDuration="1001/24000s"'));
  assert.ok(fcpxml.includes('name="BENDR Grade"'));
  assert.ok(fcpxml.includes("<keyframeAnimation>"));
  assert.ok(fcpxml.includes(`key="9999/10010/${map.paramMap.chromaBleed.paramID}"`));
  assert.ok(fcpxml.includes('value="0.8"'));
});

test("--describe fcp and zero-browser CLI --export-fcp-moef / --export-fcpxml-rig end-to-end", () => {
  const desc = describeEngine("fcp");
  assert.equal(desc.ok, true);
  assert.equal(desc.counts.plugins, 7);
  assert.equal(desc.plugins.length, 7);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bendr-fcp-export-"));
  try {
    const outMoef = path.join(tmpDir, "look.moef");
    const outFcpxml = path.join(tmpDir, "rig.fcpxml");
    const autoPath = path.join(tmpDir, "auto.json");
    fs.writeFileSync(autoPath, JSON.stringify({ gradeExposure: [[0, 0], [2, 0.5]], grain: [[0, 0.1], [2, 0.6]] }), "utf8");

    const stdout = execFileSync(process.execPath, [
      CLI,
      "--preset", "CLEAN FEED",
      "--param", "gradeContrast=1.22",
      "--param", "gradePalMethod=2",
      "--param", "grain=0.4",
      "--param", "grainModel=1",
      "--automate", autoPath,
      "--width", "1920",
      "--height", "1080",
      "--fps", "24",
      "--duration", "4",
      "--fcp-name", "CLI Export Smoke",
      "--export-fcp-moef", outMoef,
      "--export-fcpxml-rig", outFcpxml,
      "--json",
    ], { encoding: "utf8" });

    const res = JSON.parse(stdout);
    assert.equal(res.ok, true);
    assert.equal(res.mode, "fcp-export");
    assert.equal(res.title, "CLI Export Smoke");
    assert.ok(fs.existsSync(outMoef));
    assert.ok(fs.existsSync(outFcpxml));
    assert.ok(res.coverage.activePlugins.some((p) => p.name === "BENDR Grade"));
    assert.ok(res.coverage.activePlugins.some((p) => p.name === "BENDR CRT"));

    const moefText = fs.readFileSync(outMoef, "utf8");
    const fcpxmlText = fs.readFileSync(outFcpxml, "utf8");
    assert.ok(moefText.includes('pluginUUID="F9A2B3C4-D5E6-4789-8A1B-2C3D4E5F6A78"'));
    assert.ok(fcpxmlText.includes('frameDuration="100/2400s"'));
    assert.ok(fcpxmlText.includes("<keyframeAnimation>"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runFcpExport returns XML strings directly for HTTP API usage without writing files", () => {
  const res = runFcpExport({
    params: [
      { key: "gradeExposure", val: 0.4, ch: "A", hasPrefix: false },
      { key: "gradePalettePreset", val: 8, ch: "A", hasPrefix: false },
    ],
  }, { returnXml: true });
  assert.equal(res.ok, true);
  assert.equal(res.outputs.moef, null);
  assert.equal(res.outputs.fcpxml, null);
  assert.ok(res.moefXml.includes("<ozml version=\"5.11\">"));
  assert.ok(res.fcpxmlXml.includes("<fcpxml version=\"1.11\">"));
  assert.equal(res.coverage.activePluginCount, 1);
  assert.equal(res.coverage.activePlugins[0].name, "BENDR Grade");
});

test("adversarial regressions: default sync, FCPXML DTD <video>, URL encoding, 4K format, sorted keyframes, string params", () => {
  // 1. Non-neutral FxPlug default sync prevents BENDR CRT bloom=0.3 / outModel=1 bleed on CLEAN FEED
  const cleanRes = runFcpExport({ preset: "CLEAN FEED" }, { returnXml: true });
  const crt = cleanRes.coverage.activePlugins.find((p) => p.name === "BENDR CRT");
  assert.ok(crt, "CLEAN FEED should activate BENDR CRT");
  const bloomSync = crt.overrides.find((o) => o.enumCase === "bloom");
  const modelSync = crt.overrides.find((o) => o.enumCase === "outModel");
  assert.ok(bloomSync && bloomSync.fcpValue === 0 && bloomSync.fromDefaultSync, "BENDR CRT bloom must sync to 0");
  assert.ok(modelSync && modelSync.fcpValue === 0 && modelSync.fromDefaultSync, "BENDR CRT outModel must sync to 0");

  // 2. Default FCPXML uses 1920x1080 (FFVideoFormat1080p30) and <video>, never <gap><filter-video>
  assert.ok(cleanRes.fcpxmlXml.includes('name="FFVideoFormat1080p30"'));
  assert.ok(!cleanRes.fcpxmlXml.includes("<gap"));
  assert.ok(cleanRes.fcpxmlXml.includes("<video "));

  // 3. Multi-channel / transition params cleanly flag needsHeadlessBake without emitting .motr
  const transRes = runFcpExport({
    params: [{ key: "abMix", val: 0.5, ch: "A", hasPrefix: false }],
  }, { returnXml: true });
  assert.equal(transRes.coverage.needsHeadlessBake, true);
  assert.ok(!transRes.fcpxmlXml.includes(".motr"));

  // 4. 4K UHD format name, special chars (#, %) in file:// URL, and unsorted/duplicate keyframe normalization
  const specialAnalysis = analyzeFcpExport({
    params: [
      { key: "frameGuard", val: "protected", ch: "A", hasPrefix: false },
      { key: "fbInvert", val: "true", ch: "A", hasPrefix: false },
    ],
    automate: {
      "A:chromaBleed": [[2.0, 0.9], [0.0, 0.1], [2.0, 0.7]],
    },
  });
  const xml4k = buildFcpxmlRigXml(specialAnalysis, {
    width: 3840,
    height: 2160,
    fps: 24,
    duration: 4,
    videoPath: "/tmp/Shot #1 100%.mov",
  });
  assert.ok(xml4k.includes('name="FFVideoFormat3840x2160p24"'));
  assert.ok(xml4k.includes("Shot%20%231%20100%25.mov"), "special chars # and % must be percent-encoded");
  const kf0 = xml4k.indexOf('time="0s" value="0.1"');
  const kf2 = xml4k.indexOf('time="4800/2400s" value="0.7"');
  assert.ok(kf0 > 0 && kf2 > kf0, "keyframes must be sorted ascending and deduplicated to last value per frame");
  assert.ok(!xml4k.includes('value="0.9"'), "duplicate frame keyframe should be deduplicated");

  // 5. Stacking BENDR Optics + BENDR CRT must zero BENDR Optics's built-in vignette=0.3 so vignette never double-applies
  const bothRes = runFcpExport({
    params: [
      { key: "scanlines", val: 0.5, ch: "A", hasPrefix: false },
      { key: "lensCA", val: 0.35, ch: "A", hasPrefix: false },
      { key: "vignette", val: 0.25, ch: "A", hasPrefix: false },
    ],
  }, { returnXml: true });
  const optPl = bothRes.coverage.activePlugins.find((p) => p.name === "BENDR Optics");
  const crtPl = bothRes.coverage.activePlugins.find((p) => p.name === "BENDR CRT");
  assert.ok(optPl && crtPl, "both Optics and CRT should be active");
  const optVig = optPl.overrides.find((o) => o.enumCase === "vignette");
  const crtVig = crtPl.overrides.find((o) => o.enumCase === "vignette");
  assert.ok(optVig && optVig.fcpValue === 0 && optVig.fromDefaultSync, "BENDR Optics vignette must be zeroed when CRT owns vignette");
  assert.ok(crtVig && Math.abs(crtVig.fcpValue - 0.25) < 1e-5, "BENDR CRT owns vignette=0.25");
});

test("review regressions: legacy master.moshRate migration, migrateMixMode, genShape, NTSC ticks, non-broadcast fps, clamp warnings", () => {
  const legacyPatch = {
    app: "bendr",
    v: 5,
    chan: { A: { moshRate: 0.13 } },
    master: { moshRate: 0.5 },
    mixMode: 13, // legacy luma key (no mixBlend)
  };
  const res = analyzeFcpExport({
    patch: legacyPatch,
    params: [
      { key: "genShape", val: 2, hasPrefix: false },
      { key: "scanlines", val: 0.4, hasPrefix: false },
    ],
  });
  const names = res.activePlugins.map((p) => p.name);
  assert.ok(!names.includes("BENDR Flow"), `master.moshRate must not activate BENDR Flow (got ${names.join(", ")})`);
  assert.ok(
    res.unmappedActiveParams.some((u) => u.key === "genShape") && res.needsHeadlessBake,
    "genShape override must be accepted and routed to headless bake"
  );

  const moef24 = buildCompoundMoefXml(res, { width: 1920, height: 1080, fps: 24 });
  assert.ok(moef24.includes("<frameRate>24</frameRate>") && moef24.includes("<NTSC>0</NTSC>"));
  assert.ok(moef24.includes("5000 120000 1 0"));
  const moef2997 = buildCompoundMoefXml(res, { width: 1920, height: 1080, fps: 29.97 });
  assert.ok(moef2997.includes("<NTSC>1</NTSC>"));

  const clamped = analyzeFcpExport({ params: [{ key: "outModel", val: 6, hasPrefix: false }] });
  assert.ok(clamped.warnings.some((w) => w.includes("Clamped") && w.includes("outModel")));

  const xml10 = buildFcpxmlRigXml(clamped, { width: 1920, height: 1080, fps: 10, duration: 2 });
  assert.ok(xml10.includes('name="FFVideoFormatRateUndefined"'));
});
