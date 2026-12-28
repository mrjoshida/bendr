import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

test("src/core/params.js & dist/params_schema.json expose valid schema", async () => {
  const { BENDR_VERSION } = await import("../src/core/version.js");
  const { SECTIONS, PDEF, P, PLIST, CLIST, MLIST, buildParamsSchema } = await import("../src/core/params.js");
  const { DISCRETE_SWITCHES, CLI_DISCRETE_SPECS } = await import("../src/core/discrete.js");
  const { PRESETS } = await import("../src/presets/builtins.js");

  assert.equal(BENDR_VERSION, "v39.0");
  assert.ok(SECTIONS.length >= 25);
  assert.equal(PLIST.length, PDEF.length);
  assert.equal(CLIST.length + MLIST.length, PLIST.length);
  // Enforce zero duplicate parameter IDs across channel and master sections
  const seenIds = new Map();
  for (const p of PLIST) seenIds.set(p.id, (seenIds.get(p.id) || 0) + 1);
  const dupIds = [...seenIds.entries()].filter(([, n]) => n > 1).map(([id]) => id);
  assert.deepEqual(dupIds, [], `unexpected duplicate parameter IDs: ${dupIds.join(", ")}`);
  assert.equal(P.moshRate.master, false, "flow moshRate must be per-channel");
  assert.equal(P.codecRate.master, true, "codec codecRate must be master");
  for (const p of PLIST) {
    assert.ok(P[p.id], `missing P[${p.id}]`);
    assert.equal(P[p.id].id, p.id);
    assert.ok(p.min <= p.def && p.def <= p.max, `default out of bounds for ${p.id}`);
  }
  // Check both fork and upstream v39.0 + f9def68 params exist
  for (const id of ["grainModel", "grainSize", "grainChroma", "grainStage", "mixAlphaLaw", "gradeMix", "gradeExposure", "txtSize", "shpCount"]) {
    assert.ok(P[id], `missing parameter ${id}`);
  }

  const schemaPath = path.join(ROOT, "dist/params_schema.json");
  assert.ok(fs.existsSync(schemaPath), "dist/params_schema.json must exist");
  const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
  assert.equal(schema.version, BENDR_VERSION);
  assert.equal(schema.params.length, PLIST.length);
  assert.equal(Object.keys(schema.cliDiscrete).length, 32);
  const presets = PRESETS.map((p, index) => ({ index, name: p[0] }));
  assert.deepEqual(schema, buildParamsSchema({ discrete: DISCRETE_SWITCHES, cliDiscrete: CLI_DISCRETE_SPECS, presets }));
  assert.equal(schema.presets.length, PRESETS.length);
});

test("src/core/discrete.js covers all 32 CLI discrete specs and validates cleanly", async () => {
  const { CLI_DISCRETE_SPECS, DISCRETE_SWITCHES, parseDiscreteValue } = await import("../src/core/discrete.js");

  const expectedCliKeys = [
    "mixTopo", "mixMode", "mixMode2", "mixModeM",
    "wipeInv", "wipeInv2", "wipeInvM",
    "mixBlend", "mixBlend2", "mixBlendM",
    "mixKey", "mixKey2", "mixKeyM",
    "meltMode", "meltMode2", "meltModeM",
    "busSrc1A", "busSrc1B", "busSrc2A", "busSrc2B",
    "laySrc1", "laySrc2", "laySrc3", "laySrc4",
    "layBlend1", "layBlend2", "layBlend3", "layBlend4",
    "layKeyMode1", "layKeyMode2", "layKeyMode3", "layKeyMode4",
  ];
  assert.equal(expectedCliKeys.length, 32);
  for (const k of expectedCliKeys) {
    assert.ok(CLI_DISCRETE_SPECS[k], `missing CLI discrete key ${k}`);
  }
  assert.ok("fbWrap" in DISCRETE_SWITCHES);
  assert.ok("scanRevH" in DISCRETE_SWITCHES);
  assert.ok("moshRecycle" in DISCRETE_SWITCHES);

  assert.equal(parseDiscreteValue("mixMode", "5", true), 5);
  assert.equal(parseDiscreteValue("busSrc1A", "c", true), "C");
  assert.equal(parseDiscreteValue("wipeInv", "true", true), 1);
  assert.equal(parseDiscreteValue("wipeInv", false, false), 0);
  assert.throws(() => parseDiscreteValue("mixMode", 99, false));
  assert.throws(() => parseDiscreteValue("busSrc1A", "Z", false));
  assert.throws(() => parseDiscreteValue("mixMode", 1.5, false));
});

test("src/core/state.js initializes defaults, clamps setBase, and tracks revisions without eval", async () => {
  const { state, getBase, setBase, paramsRevision, resetSwitchDefaults, setDiscreteSwitch, getDiscreteSwitch } = await import("../src/core/state.js");
  resetSwitchDefaults();
  assert.equal(state.switches.mixMode, 0);
  assert.equal(state.switches.osdMode, 1);
  assert.equal(state.switches.fbWrap, 0);
  assert.deepEqual(state.switches.busSrc, { b1: ["A", "B"], b2: ["C", "D"] });

  const rev0 = paramsRevision();
  setBase("hue", 99, "A");
  assert.equal(getBase("hue", "A"), 1);
  assert.ok(paramsRevision() > rev0);

  setBase("hue", 0, "A");
  state.linkChans = true;
  setBase("hue", 0.42);
  assert.equal(getBase("hue", "A"), 0.42);
  assert.equal(getBase("hue", "D"), 0.42);
  state.linkChans = false;

  setDiscreteSwitch("busSrc1B", "D");
  assert.equal(getDiscreteSwitch("busSrc1B"), "D");
  assert.equal(state.switches.busSrc.b1[1], "D");
  resetSwitchDefaults();
  assert.equal(getDiscreteSwitch("busSrc1B"), "B");
});

test("src/gl/shader_sources.js and 25 .glsl files bundle cleanly with valid GLSL ES 3.00", async () => {
  const esbuild = await import("esbuild");
  const res = await esbuild.build({
    entryPoints: [path.join(ROOT, "src/gl/shader_sources.js")],
    bundle: true,
    write: false,
    format: "esm",
    loader: { ".glsl": "text" },
  });
  const modUrl = "data:text/javascript;base64," + Buffer.from(res.outputFiles[0].text, "utf8").toString("base64");
  const S = await import(modUrl);

  const expectedShaders = [
    "VS", "FS_FB", "FS_MIX", "VS_SCAN", "FS_SCAN", "FS_PHOS", "FS_FIELD",
    "FS_DCT", "FS_TDISP", "FS_SIG", "FS_COL", "FS_CRT", "FS_GLITCH",
    "FS_FLOW", "FS_LAB", "FS_GEN", "FS_MULTI", "FS_COPY", "FS_LAYER", "FS_TILE", "FS_GRADE", "FS_UNPACK16", "FS_UNPACK_F32P",
    "FS_GAUSS1D", "FS_FILM_LIN_HDR", "FS_FILM_MTF", "FS_FILM_EXCITE",
    "FS_FILM_GRAIN_GEN", "FS_FILM_GRAIN_BLUR", "FS_FILM_FINAL",
    "FS_TAPE", "FS_DISC_PSF", "FS_PSF_MIX", "FS_LEAK", "FS_SHUTTER_ACC",
  ];
  for (const name of expectedShaders) {
    assert.equal(typeof S[name], "string", `${name} must be a string`);
    assert.ok(S[name].includes("#version 300 es"), `${name} must start with #version 300 es`);
    assert.ok(S.SHADER_FILES[name], `SHADER_FILES must map ${name} to a .glsl filename`);
    const filePath = path.join(ROOT, "src/gl/shaders", S.SHADER_FILES[name]);
    assert.ok(fs.existsSync(filePath), `missing .glsl file ${filePath}`);
  }
  const glslCount = fs.readdirSync(path.join(ROOT, "src/gl/shaders")).filter((f) => f.endsWith(".glsl")).length;
  assert.equal(glslCount, 39);
});

test("src/shell/template.html and modular CSS bundle cleanly with required desktop/CLI hooks", async () => {
  const esbuild = await import("esbuild");
  const tpl = fs.readFileSync(path.join(ROOT, "src/shell/template.html"), "utf8");
  for (const marker of ['<link rel="icon" href="data:,">', "<!-- BENDR:CSS -->", "<!-- BENDR:MUXER -->", "<!-- BENDR:APP -->", 'id="glcanvas"', 'id="btnPop"', 'id="fileIn"', 'id="audioFileIn"', "</body>"]) {
    assert.ok(tpl.includes(marker), `template.html missing ${marker}`);
  }
  const cssRes = await esbuild.build({
    entryPoints: [path.join(ROOT, "src/shell/styles/index.css")],
    bundle: true,
    write: false,
  });
  const css = cssRes.outputFiles[0].text;
  for (const v of ["--panel2", "--line", "--dim", "--txt", "--font", "--red"]) {
    assert.ok(css.includes(v), `bundled CSS missing custom property ${v}`);
  }
});

test("src/gl/context.js initGLContext catches shader failure, reports .glsl filename, and returns null gracefully", async () => {
  const { initGLContext } = await import("../src/gl/context.js");
  const { hooks } = await import("../src/core/hooks.js");
  const toasted = [];
  const prevToast = hooks.toast;
  hooks.toast = (msg, err) => toasted.push({ msg, err });
  const fakeGl = {
    VERTEX_SHADER: 0x8B31,
    FRAGMENT_SHADER: 0x8B30,
    COMPILE_STATUS: 0x8B81,
    LINK_STATUS: 0x8B82,
    MAX_TEXTURE_SIZE: 0x0D33,
    getExtension: () => null,
    getParameter: () => 4096,
    createShader: (type) => ({ type }),
    shaderSource: () => {},
    compileShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getShaderParameter: (s) => s.type === 0x8B31, // fail fragment shader
    getShaderInfoLog: () => "ERROR: 0:12: syntax error",
    getProgramParameter: () => true,
    getProgramInfoLog: () => "",
  };
  const fakeCanvas = {
    getContext: () => fakeGl,
    addEventListener: () => {},
  };
  const origErr = console.error;
  const logged = [];
  console.error = (...a) => logged.push(a.join(" "));
  try {
    const res = initGLContext(fakeCanvas, {
      VS: "#version 300 es\nvoid main(){}",
      FS_FB: "bad glsl",
      SHADER_FILES: { VS: "quad.vert.glsl", FS_FB: "feedback.frag.glsl" },
    });
    assert.equal(res, null, "initGLContext must return null instead of throwing uncaught on shader compile failure");
    assert.ok(logged.some((m) => m.includes("feedback.frag.glsl") && m.includes("syntax error")), "console error must name .glsl file");
    assert.ok(toasted.some((t) => t.err && t.msg.includes("feedback.frag.glsl")), "toast must name .glsl file");
  } finally {
    console.error = origErr;
    hooks.toast = prevToast;
  }
});

test("src/presets/serializer.js has zero eval(), restores switches, migrates legacy patches, and preserves ext/_take", async () => {
  const serSrc = fs.readFileSync(path.join(ROOT, "src/presets/serializer.js"), "utf8");
  assert.equal(/\beval\s*\(/.test(serSrc), false, "serializer.js must never call eval()");

  const { state } = await import("../src/core/state.js");
  const { PRESETS } = await import("../src/presets/builtins.js");
  const {
    captureState, serializePatch, restoreState, migrateMixMode, resetGlobals, loadPatch,
  } = await import("../src/presets/serializer.js");
  const { pushHistory, undo, redo } = await import("../src/presets/undo.js");
  const { randomizeAll } = await import("../src/presets/randomize.js");

  assert.ok(Array.isArray(PRESETS) && PRESETS.length >= 40, "PRESETS must contain all built-in presets");

  // resetGlobals sets meltMode* = 3
  resetGlobals();
  assert.equal(state.switches.meltMode, 3);
  assert.equal(state.switches.meltMode2, 3);
  assert.equal(state.switches.meltModeM, 3);

  // restoreState restores switches without eval and defaults legacy pre-melt patches to meltMode = 0
  const legacyPatch = {
    chan: { A: { hue: 0.25 } },
    master: { abMix: 0.6 },
    fbWrap: 2,
    scanRevH: true,
    moshRecycle: true,
    ilMode: 2,
    mixMode: 14, // legacy chroma key -> key=3, mode=0, blend=0
    ext: { customApp: { flag: 42 } },
  };
  loadPatch(legacyPatch);
  assert.equal(state.switches.fbWrap, 2);
  assert.equal(state.switches.scanRevH, true);
  assert.equal(state.switches.moshRecycle, true);
  assert.equal(state.switches.ilMode, 2);
  assert.equal(state.switches.mixMode, 0);
  assert.equal(state.switches.mixKey, 3);
  assert.equal(state.switches.meltMode, 0, "pre-melt patch must default meltMode to 0");
  assert.equal(state.switches.meltMode2, 0);
  assert.equal(state.switches.meltModeM, 0);
  assert.equal(state.chanBase.A.hue, 0.25);
  assert.equal(state.mBase.abMix, 0.6);

  // migrateMixMode handles blend 15..19
  const legBlend = { mixMode: 16, mixMode2: 13, mixModeM: 5 };
  migrateMixMode(legBlend);
  assert.equal(legBlend.mixMode, 0);
  assert.equal(legBlend.mixBlend, 3);
  assert.equal(legBlend.mixKey2, 1);
  assert.equal(legBlend.mixModeM, 5);

  // captureState _take is non-enumerable; serializePatch preserves ext
  const cs = captureState();
  assert.equal(Object.prototype.propertyIsEnumerable.call(cs, "_take"), false);
  assert.ok("_take" in cs);
  const ser = serializePatch();
  assert.equal(ser.app, "bendr");
  assert.equal(ser.v, 5);
  assert.deepEqual(ser.ext, { customApp: { flag: 42 } });
  assert.equal("_take" in ser, false);

  // undo / redo round-trip
  pushHistory();
  state.chanBase.A.hue = 0.77;
  state.switches.fbWrap = 1;
  undo();
  assert.equal(state.chanBase.A.hue, 0.25);
  assert.equal(state.switches.fbWrap, 2);
  redo();
  assert.equal(state.chanBase.A.hue, 0.77);
  assert.equal(state.switches.fbWrap, 1);

  // randomizeAll leaves grade and guard parameters untouched
  state.mBase.gradeExposure = 0.42;
  state.mBase.gradeMix = 0.88;
  randomizeAll();
  assert.equal(state.mBase.gradeExposure, 0.42);
  assert.equal(state.mBase.gradeMix, 0.88);

  // Minimal patch restores fbTrailMode and procRes without needing mods/procAR
  const { hooks } = await import("../src/core/hooks.js");
  let resCalled = null;
  const prevSetProcRes = hooks.setProcRes;
  hooks.setProcRes = (res, ar) => { resCalled = { res, ar }; return true; };
  try {
    state.procRes = 1080;
    restoreState({ chan: { A: {} }, master: {}, fbTrailMode: true, procRes: 720 });
    assert.equal(state.switches.fbTrailMode, true, "minimal patch must restore fbTrailMode");
    assert.deepEqual(resCalled, { res: 720, ar: state.procAR }, "minimal patch must restore procRes without procAR");
  } finally {
    hooks.setProcRes = prevSetProcRes;
  }
});

test("src/capture/ modules have zero eval(), validate automate maps via shared discrete schema, and handle snapshots/perf switches", async () => {
  for (const f of ["src/capture/snapshots.js", "src/capture/perf_take.js", "src/capture/offline_render.js"]) {
    const src = fs.readFileSync(path.join(ROOT, f), "utf8");
    assert.equal(/\beval\s*\(/.test(src), false, `${f} must never call eval()`);
  }

  const { state } = await import("../src/core/state.js");
  const { validateAutomateMap } = await import("../src/capture/offline_render.js");
  const { snapStore, snapRecall } = await import("../src/capture/snapshots.js");
  const { swGet, swSet, perfApply } = await import("../src/capture/perf_take.js");

  // validateAutomateMap accepts valid continuous + discrete keys
  assert.doesNotThrow(() => validateAutomateMap({
    abMix: [[0, 0], [1, 1]],
    "A:saturation": [[0, 1], [1, 1.5]],
    "b:hue": [[0, 0], [0.5, 0.25]],
    mixMode: [[0, 0], [0.5, 5]],
    busSrc1A: [[0, "A"], [0.5, "c"]],
    wipeInv: [[0, false], [0.5, 1]],
    layBlend2: [[0, 0], [1, 23]],
  }));

  // Rejects bad maps / values
  assert.throws(() => validateAutomateMap([]));
  assert.throws(() => validateAutomateMap({ bogusParamXYZ: [[0, 1]] }));
  assert.throws(() => validateAutomateMap({ abMix: [] }));
  assert.throws(() => validateAutomateMap({ abMix: [[0, "bad"]] }));
  assert.throws(() => validateAutomateMap({ mixMode: [[0, 1.5]] }));
  assert.throws(() => validateAutomateMap({ mixMode: [[0, 99]] }));
  assert.throws(() => validateAutomateMap({ busSrc1A: [[0, "Z"]] }));
  assert.throws(() => validateAutomateMap({ wipeInv: [[0, 2]] }));

  // Snapshots capture and recall switches cleanly without eval
  state.snapGlide = 0;
  state.switches.mixMode = 7;
  state.switches.fbInvert = true;
  state.chanBase.A.hue = 0.33;
  snapStore(0);
  state.switches.mixMode = 0;
  state.switches.fbInvert = false;
  state.chanBase.A.hue = 0;
  snapRecall(0);
  assert.equal(state.switches.mixMode, 7);
  assert.equal(state.switches.fbInvert, true);
  assert.equal(state.chanBase.A.hue, 0.33);

  // perf_take swGet / swSet / perfApply work cleanly without eval
  swSet("wrap", 2);
  assert.equal(swGet("wrap"), 2);
  assert.equal(state.switches.fbWrap, 2);
  swSet("b1b", "D");
  assert.equal(swGet("b1b"), "D");
  assert.equal(state.switches.busSrc.b1[1], "D");
  perfApply("#mix", 4);
  assert.equal(state.switches.mixMode, 4);
});

test("Task 11: src/io/* and ESM cli/bendr-render.js share discrete schema, enforce prefix rules, and support MIDI Auto-Map", async () => {
  const cliSrc = fs.readFileSync(path.join(ROOT, "cli/bendr-render.js"), "utf8");
  assert.equal(cliSrc.includes("const DISCRETE_SPECS"), false, "cli/bendr-render.js must import CLI_DISCRETE_SPECS instead of duplicating it");
  assert.ok(cliSrc.includes("../src/core/discrete.js"), "cli/bendr-render.js must import from ../src/core/discrete.js");

  const { parseParamSpec, validateAutomate } = await import("../cli/bendr-render.js");
  assert.deepEqual(parseParamSpec("mixMode=5"), { ch: "A", key: "mixMode", val: 5, raw: "mixMode" });
  assert.deepEqual(parseParamSpec("busSrc1A=c"), { ch: "A", key: "busSrc1A", val: "C", raw: "busSrc1A" });
  assert.deepEqual(parseParamSpec("wipeInv=true"), { ch: "A", key: "wipeInv", val: 1, raw: "wipeInv" });
  assert.deepEqual(parseParamSpec("B:saturation=1.4"), { ch: "B", key: "saturation", val: 1.4, hasPrefix: true, raw: "B:saturation" });
  assert.throws(() => parseParamSpec("A:mixMode=5"), /global/);
  assert.throws(() => parseParamSpec("Z:hue=0.2"), /Unknown channel/);
  assert.throws(() => parseParamSpec("mixMode=99"));
  assert.throws(() => parseParamSpec("mixMode=1.5"));
  assert.throws(() => validateAutomate({ mixMode: [[0, 1.5]] }));

  const { state } = await import("../src/core/state.js");
  const { createHeadlessBridge } = await import("../src/io/headless.js");
  const B = createHeadlessBridge();
  assert.equal(B.setParam("mixMode", 3, "A", false), true);
  assert.equal(state.switches.mixMode, 3);
  assert.throws(() => B.setParam("mixMode", 3, "A", true), /global/);
  assert.throws(() => B.setParam("abMix", 0.5, "A", true), /global/);
  assert.equal(B.setParam("saturation", 1.33, "B", true), true);
  assert.equal(state.chanBase.B.saturation, 1.33);
  assert.equal(B.setParam("noSuchParamXYZ", 1, "A", false), false);

  const { onMidi, setAutoMapModeForTest, resetMidiForTest } = await import("../src/io/midi.js");
  resetMidiForTest();
  setAutoMapModeForTest(true);
  // 3 CC messages on ch0 CC 74 with changing values -> auto-maps to a param in state.midiMap
  onMidi({ data: [0xB0, 74, 10], timeStamp: 100 });
  onMidi({ data: [0xB0, 74, 40], timeStamp: 120 });
  onMidi({ data: [0xB0, 74, 90], timeStamp: 140 });
  assert.ok(state.midiMap["0:74"], "MIDI Auto-Map should bind 0:74 after 3 distinct values");
  resetMidiForTest();

  const { BENDR_API } = await import("../src/io/api.js");
  assert.equal(BENDR_API.version, 1);
  assert.equal(BENDR_API.app, "bendr");
  assert.ok(BENDR_API.describe().params.length > 400);
});

test("zero eval() calls anywhere in src/ (excluding vendor)", () => {
  function walk(dir, out = []) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === "vendor") continue;
        walk(full, out);
      } else if (ent.name.endsWith(".js") || ent.name.endsWith(".mjs")) {
        out.push(full);
      }
    }
    return out;
  }
  const files = walk(path.join(ROOT, "src"));
  assert.ok(files.length >= 25, "expected modular src/ tree");
  for (const f of files) {
    const raw = fs.readFileSync(f, "utf8");
    const noComments = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.equal(/\beval\s*\(/.test(noComments), false, `forbidden eval() in ${path.relative(ROOT, f)}`);
  }
});

test("src/core/prng.js & src/gl/sync_model.js deterministic seeding", async () => {
  const { createPrng } = await import("../src/core/prng.js");
  const { setSyncSeed, getSyncSeed, updateSyncChannel, dispData } = await import("../src/gl/sync_model.js");
  const { state } = await import("../src/core/state.js");

  const r1 = createPrng(12345), r2 = createPrng(12345), r3 = createPrng(99999);
  const seq1 = Array.from({ length: 16 }, () => r1());
  const seq2 = Array.from({ length: 16 }, () => r2());
  const seq3 = Array.from({ length: 16 }, () => r3());
  assert.deepEqual(seq1, seq2);
  assert.notDeepEqual(seq1, seq3);

  state.chanCur.A.tear = 0.7;
  state.chanCur.A.jitter = 0.8;
  state.chanCur.A.tracking = 0.5;

  setSyncSeed(77);
  assert.equal(getSyncSeed(), 77);
  for (let i = 0; i < 10; i++) updateSyncChannel("A", 0, 1 / 30, i / 30);
  const snap1 = dispData.slice(0, 576 * 4);

  setSyncSeed(77);
  for (let i = 0; i < 10; i++) updateSyncChannel("A", 0, 1 / 30, i / 30);
  const snap2 = dispData.slice(0, 576 * 4);

  setSyncSeed(88);
  for (let i = 0; i < 10; i++) updateSyncChannel("A", 0, 1 / 30, i / 30);
  const snap3 = dispData.slice(0, 576 * 4);

  assert.deepEqual(Array.from(snap1), Array.from(snap2));
  assert.notDeepEqual(Array.from(snap1), Array.from(snap3));
  setSyncSeed(null);
  assert.equal(getSyncSeed(), null);
});

test("declarative __flush cut events parse and validate across discrete, offline_render, and CLI", async () => {
  const { parseFlushEvents } = await import("../src/core/discrete.js");
  const { validateAutomateMap } = await import("../src/capture/offline_render.js");
  const { validateAutomate } = await import("../cli/bendr-render.js");

  assert.deepEqual(parseFlushEvents([2.5, 0.5, 1.0]), [0.5, 1.0, 2.5]);
  assert.deepEqual(parseFlushEvents([[2.0, 1], [0.5, 0], [1.2, 1]]), [1.2, 2.0]);
  assert.deepEqual(parseFlushEvents([]), []);
  assert.throws(() => parseFlushEvents("bad"), /__flush/);
  assert.throws(() => parseFlushEvents([-1]), /Invalid "__flush"/);
  assert.throws(() => parseFlushEvents([[1, "yes"]]), /Invalid "__flush"/);

  const valid = { "A:hue": [[0, 0], [1, 0.5]], __flush: [0.5, [0.9, 1]] };
  assert.doesNotThrow(() => validateAutomateMap(valid));
  assert.doesNotThrow(() => validateAutomate(valid));

  const { parseArgs } = await import("../cli/bendr-render.js");
  const parsed = parseArgs([
    "node", "cli/bendr-render.js",
    "--seed", "42",
    "--float16",
    "--out-frames", "/tmp/f",
    "--out-prores", "/tmp/out.mov",
    "--prores-profile", "4444",
  ]);
  assert.equal(parsed.seed, 42);
  assert.equal(parsed.float16, true);
  assert.equal(parsed.outFrames, "/tmp/f");
  assert.equal(parsed.outProres, "/tmp/out.mov");
  assert.equal(parsed.proresProfile, "4444");
  assert.throws(() => parseArgs(["node", "cli/bendr-render.js", "--out-prores", "/tmp/a.mov", "--prores-profile", "bad"]), /Invalid --prores-profile/);
  assert.throws(() => parseArgs(["node", "cli/bendr-render.js", "--png", "/tmp/a.png", "--seed", "42abc"]), /Invalid integer/);
  assert.throws(() => parseArgs(["node", "cli/bendr-render.js", "--png", "/tmp/a.png", "--width", "3.5"]), /Invalid integer/);

  // Legacy master.moshRate -> codecRate migration (patch, snapshots, and perfTake) without polluting mBase.moshRate
  const { state } = await import("../src/core/state.js");
  const { restoreState } = await import("../src/presets/serializer.js");
  const { perfSeek } = await import("../src/capture/perf_take.js");
  restoreState({
    app: "bendr", v: 5,
    chan: { A: { moshRate: 0.22 } },
    master: { moshRate: 0.77 },
    snapSlots: [{ master: { moshRate: 0.88 }, chan: {} }],
    perfV: 2,
    perfTake: [{ t: 0, v: { "M:moshRate": 0.91, "A:moshRate": 0.33 } }],
    perfLen: 1,
  });
  assert.equal(state.chanBase.A.moshRate, 0.22);
  assert.equal(state.mBase.codecRate, 0.77);
  assert.equal("moshRate" in state.mBase, false, "state.mBase must never have a moshRate property");
  assert.equal(state.snapSlots[0].master.codecRate, 0.88);
  assert.equal("moshRate" in state.snapSlots[0].master, false);
  perfSeek(0);
  assert.equal(state.mBase.codecRate, 0.91);
  assert.equal(state.chanBase.A.moshRate, 0.33);
  assert.equal("moshRate" in state.mBase, false, "perfApply(M:moshRate) must not pollute state.mBase");
});

test("cli/lib/fcpxml_cuts.js extracts rational spine cuts accurately", async () => {
  const { parseFcpTime, extractFcpxmlCuts } = await import("../cli/lib/fcpxml_cuts.js");
  assert.equal(parseFcpTime("0s"), 0);
  assert.equal(parseFcpTime("3600/2400s"), 1.5);
  assert.ok(Math.abs(parseFcpTime("1001/24000s") - (1001 / 24000)) < 1e-9);
  assert.equal(parseFcpTime("12.5s"), 12.5);
  assert.equal(parseFcpTime("bad/0s"), null);

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <fcpxml version="1.11">
    <resources>
      <media id="r2" name="CompoundClip"><sequence duration="10/1s"><spine>
        <asset-clip offset="0s" duration="3/1s"/><asset-clip offset="3/1s" duration="7/1s"/>
      </spine></sequence></media>
    </resources>
    <library><event name="E"><project name="MainCut"><sequence duration="14400/2400s">
      <spine>
        <asset-clip name="Intro > Main" offset="3600/1s" duration="4800/2400s">
          <video offset="0s" duration="4800/2400s"/>
        </asset-clip>
        <asset-clip name="Shot2" offset="3602/1s" duration="6000/2400s"/>
        <gap name="Gap" offset="7209/2s" duration="3600/2400s"/>
      </spine>
    </sequence></project></event></library>
  </fcpxml>`;
  const res = extractFcpxmlCuts(xml);
  assert.equal(res.clipCount, 3, "must pick <project> spine over <resources> compound clip spine");
  assert.equal(res.spineDuration, 6);
  assert.deepEqual(res.cuts, [2, 4.5]);
  assert.throws(() => extractFcpxmlCuts(xml, { project: "NoSuchProject" }), /not found/);

  // Transition collapses adjacent clip boundaries to a single midpoint flush
  const transXml = `<fcpxml version="1.11"><library><event><project name="T"><sequence><spine>
    <asset-clip offset="0s" duration="1.5s"/>
    <transition offset="1.5s" duration="1s"/>
    <asset-clip offset="2.5s" duration="1.5s"/>
  </spine></sequence></project></event></library></fcpxml>`;
  assert.deepEqual(extractFcpxmlCuts(transXml).cuts, [2]);

  // Self-closing empty <spine/>
  assert.deepEqual(extractFcpxmlCuts(`<fcpxml><project><sequence><spine/></sequence></project></fcpxml>`).cuts, []);
});

test("cli/lib/describe.js, parseArgs, and serve security guards validate cleanly without browser", async () => {
  const { describeEngine, validateJobSpec } = await import("../cli/lib/describe.js");
  const { parseArgs } = await import("../cli/bendr-render.js");
  const { normalizeJobSpec } = await import("../cli/lib/worker.js");

  const full = describeEngine();
  assert.equal(full.ok, true);
  assert.equal(full.counts.params, 512);
  assert.ok(full.counts.presets >= 100);
  const grain = describeEngine("param=grain");
  assert.ok(grain.params.some((p) => p.id === "grainModel"));
  assert.ok(grain.params.some((p) => p.id === "grainStage"));
  for (const pid of ["filmStock", "sigModel", "tubeLagModel", "lensPsfModel", "leakModel"]) {
    const res = describeEngine(`param=${pid}`);
    assert.ok(res.params.some((p) => p.id === pid), `describeEngine must find param=${pid}`);
  }
  const crt = describeEngine("section=crt");
  assert.ok(crt.params.length > 5);
  assert.throws(() => describeEngine("bogus=1"), /Unknown --describe filter/);

  // Dry-run validation catches bad params/prefixes and warns on out-of-range
  const good = validateJobSpec(normalizeJobSpec({
    preset: "CLEAN FEED",
    params: ["A:saturation=3.5", "grainModel=1"],
    width: 320, height: 180, fps: 10, duration: 1, seed: 42,
    png: "/tmp/out.png",
  }), { probe: false });
  assert.equal(good.ok, true);
  assert.equal(good.resolved.preset, "CLEAN FEED");
  assert.ok(good.warnings.some((w) => w.includes("saturation")), "out-of-range param should emit warning");

  assert.throws(() => validateJobSpec(normalizeJobSpec({
    preset: "CLEAN FEED",
    png: "/tmp/out.png",
  }), { probe: false }), /--seed/);

  assert.throws(() => validateJobSpec(normalizeJobSpec({
    params: ["noSuchKnob=1"], seed: 42, png: "/tmp/out.png",
  }), { probe: false }), /Unknown BENDR parameter/);

  assert.throws(() => validateJobSpec(normalizeJobSpec({
    params: ["A:grainModel=1"], seed: 42, png: "/tmp/out.png",
  }), { probe: false }), /global/);

  // New CLI flags & non-loopback --serve guard
  const d = parseArgs(["node", "cli/bendr-render.js", "--describe", "presets"]);
  assert.equal(d.describe, "presets");
  const s = parseArgs(["node", "cli/bendr-render.js", "--serve", "--port", "0", "--idle-timeout", "30"]);
  assert.equal(s.serve, true);
  assert.equal(s.port, 0);
  assert.equal(s.idleTimeout, 30);
  assert.throws(() => parseArgs(["node", "cli/bendr-render.js", "--serve", "--host", "0.0.0.0"]), /allow-remote/);
  assert.throws(() => parseArgs(["node", "cli/bendr-render.js", "--serve", "--host", "0.0.0.0", "--allow-remote"]), /auth-token/);
  assert.doesNotThrow(() => parseArgs(["node", "cli/bendr-render.js", "--serve", "--host", "0.0.0.0", "--allow-remote", "--auth-token", "secret"]));

  const cs = parseArgs(["node", "cli/bendr-render.js", "--contact-sheet", "/tmp/g.png", "--sweep", "grain=0,0.5,1", "--fps", "23.976", "--json"]);
  assert.equal(cs.json, true);
  assert.equal(cs.fps, 23.976);
  assert.deepEqual(cs.sweep, { param: "grain", values: ["0", "0.5", "1"] });
  assert.throws(() => parseArgs(["node", "cli/bendr-render.js", "--contact-sheet", "/tmp/g.png", "--sheet-cols", "-2"]), /sheet-cols/);
  assert.throws(() => validateJobSpec(normalizeJobSpec({ width: 161, height: 90, seed: 42, out: "/tmp/a.mp4" }), { probe: false }), /Even/);
  assert.throws(() => validateJobSpec(normalizeJobSpec({ sweep: "bogusParam=0,1", seed: 42, contactSheet: "/tmp/g.png" }), { probe: false }), /Unknown BENDR parameter/);
  assert.throws(() => validateJobSpec(normalizeJobSpec({ sweepPresets: ["NO_SUCH_PRESET_XYZ"], seed: 42, contactSheet: "/tmp/g.png" }), { probe: false }), /Preset not found/);

  // Discrete switches & frameGuard accepted in validateJobSpec; FCP virtual keys accepted with allowFcpVirtual
  assert.doesNotThrow(() => validateJobSpec(normalizeJobSpec({
    params: ["fbInvert=true", "frameGuard=protected", "outModel=2"],
    seed: 42,
    png: "/tmp/out.png",
  }), { probe: false }));
  assert.doesNotThrow(() => validateJobSpec(normalizeJobSpec({
    params: ["gradePalettePreset=1", "genShape=2"],
    seed: 42,
    png: "/tmp/out.png",
  }), { probe: false, allowFcpVirtual: true }));
  assert.throws(() => validateJobSpec(normalizeJobSpec({
    params: ["A:fbInvert=true"],
    seed: 42,
    png: "/tmp/out.png",
  }), { probe: false }), /global/);

  // fcpxml_cuts honors <sequence tcStart>, self-closing <project/>, and XML entities
  const { extractFcpxmlCuts } = await import("../cli/lib/fcpxml_cuts.js");
  const cutsRes = extractFcpxmlCuts(`<fcpxml version="1.11"><library><event>
    <project name="Empty"/>
    <project name="A &amp; B"><sequence tcStart="3600s" duration="6s"><spine>
      <asset-clip offset="3602s" duration="2s"/>
      <asset-clip offset="3604s" duration="2s"/>
    </spine></sequence></project>
  </event></library></fcpxml>`, { project: "A & B" });
  assert.deepEqual(cutsRes.cuts, [2, 4]);

  // Phase 1 flags & workingSpace validation
  const hdrParsed = parseArgs(["node", "cli/bendr-render.js", "--linear-hdr", "--hdr-boost", "0.5", "--seed", "1985", "--out-exr", "/tmp/exr_out"]);
  assert.equal(hdrParsed.linearHdr, true);
  assert.equal(hdrParsed.float16, true);
  assert.equal(hdrParsed.workingSpace, "linear16f");
  assert.equal(hdrParsed.hdrBoost, 0.5);
  assert.equal(hdrParsed.outExr, "/tmp/exr_out");

  assert.doesNotThrow(() => validateJobSpec(normalizeJobSpec({
    preset: "CLEAN FEED", linearHdr: true, seed: 1985, outExr: "/tmp/exr_out",
  }), { probe: false }));
  assert.throws(() => validateJobSpec(normalizeJobSpec({
    preset: "CLEAN FEED", workingSpace: "rec2020_bogus", seed: 1985, png: "/tmp/x.png",
  }), { probe: false }), /Invalid workingSpace/);

  // Phase 3 shutter flags & validation
  const shParsed = parseArgs([
    "node", "cli/bendr-render.js",
    "--linear-hdr", "--seed", "42",
    "--shutter-angle", "180", "--shutter-sweep", "90", "--shutter-subframes", "0",
    "--px-per-sample", "0.35", "--shutter-n-min", "4", "--shutter-n-max", "64",
    "--shutter-ramp", "10,34", "--shutter-strict",
    "--out-frames", "/tmp/sh_out",
  ]);
  assert.equal(shParsed.shutterAngle, 180);
  assert.equal(shParsed.shutterSweep, 90);
  assert.equal(shParsed.shutterSubframes, 0);
  assert.equal(shParsed.pxPerSample, 0.35);
  assert.equal(shParsed.shutterNMin, 4);
  assert.equal(shParsed.shutterNMax, 64);
  assert.deepEqual(shParsed.shutterRamp, [10, 34]);
  assert.equal(shParsed.shutterStrict, true);

  assert.throws(() => parseArgs([
    "node", "cli/bendr-render.js", "--seed", "42", "--shutter-ramp", "20,10", "--out-frames", "/tmp/sh",
  ]), /--shutter-ramp/);
  assert.throws(() => parseArgs([
    "node", "cli/bendr-render.js", "--seed", "42", "--px-per-sample", "0", "--out-frames", "/tmp/sh",
  ]), /--px-per-sample/);
  assert.throws(() => parseArgs([
    "node", "cli/bendr-render.js", "--seed", "42", "--shutter-n-min", "16", "--shutter-n-max", "8", "--out-frames", "/tmp/sh",
  ]), /--shutter-n-max/);
  assert.throws(() => validateJobSpec(normalizeJobSpec({
    preset: "CLEAN FEED", shutterAngle: -5, seed: 42, outFrames: "/tmp/sh",
  }), { probe: false }), /--shutter-angle/);
  assert.throws(() => validateJobSpec(normalizeJobSpec({
    preset: "CLEAN FEED", shutterRamp: [2, 10], seed: 42, outFrames: "/tmp/sh",
  }), { probe: false }), /--shutter-angle/);
  assert.throws(() => normalizeJobSpec({ shutterRamp: [null, 10] }), /--shutter-ramp/);
  assert.throws(() => normalizeJobSpec({ shutterAngle: "" }), /shutterAngle/);
  assert.equal(normalizeJobSpec({ shutterStrict: "false" }).shutterStrict, false);
  assert.throws(() => validateJobSpec(normalizeJobSpec({
    preset: "CLEAN FEED", shutterAngle: 180, shutterSubframes: 1, shutterStrict: true, seed: 42, outFrames: "/tmp/sh",
  }), { probe: false }), /--shutter-subframes 1/);
  assert.throws(() => validateJobSpec(normalizeJobSpec({
    preset: "CLEAN FEED", shutterAngle: 180, legacyWebcodecs: true, seed: 42, out: "/tmp/sh.mp4",
  }), { probe: false }), /legacy-webcodecs/);
  assert.doesNotThrow(() => validateJobSpec(normalizeJobSpec({
    preset: "CLEAN FEED", shutterAngle: 180, extraLayers: [{ id: "VH", pointsT0: [[10, 20, 30]], pointsT1: [[25, 20, 30]] }],
    seed: 42, outFrames: "/tmp/sh",
  }), { probe: false }));
  assert.throws(() => validateJobSpec(normalizeJobSpec({
    preset: "CLEAN FEED", shutterAngle: 180, extraLayers: [{ id: "bad", pointsT0: [[0, 0]], pointsT1: [] }],
    seed: 42, outFrames: "/tmp/sh",
  }), { probe: false }), /extraLayers\[0\]/);
  const shWarn = validateJobSpec(normalizeJobSpec({
    preset: "CLEAN FEED", shutterAngle: 240, shutterSweep: 180, seed: 42, png: "/tmp/sh.png",
  }), { probe: false });
  assert.ok(shWarn.warnings.some((w) => w.includes("exceeds 360")));
  assert.ok(shWarn.warnings.some((w) => w.includes("linear-hdr")));
  assert.ok(shWarn.warnings.some((w) => w.includes("timeline outputs")));

  // Phase 4 musical timing & provenance CLI flags + capabilities
  const caps = describeEngine("capabilities").capabilities;
  assert.equal(caps.musicalTiming, true);
  assert.equal(caps.provenance, true);

  const provParsed = parseArgs([
    "node", "cli/bendr-render.js", "--seed", "42", "--provenance", "/tmp/custom_prov.json", "--out-frames", "/tmp/p_out",
  ]);
  assert.equal(provParsed.provenance, "/tmp/custom_prov.json");
  assert.equal(provParsed.noProvenance, false);

  const noProvParsed = parseArgs([
    "node", "cli/bendr-render.js", "--seed", "42", "--no-provenance", "--png", "/tmp/p.png",
  ]);
  assert.equal(noProvParsed.noProvenance, true);
  assert.throws(() => parseArgs(["node", "cli/bendr-render.js", "--seed", "42", "--provenance", "", "--png", "/tmp/p.png"]), /Empty path/);
  assert.throws(() => normalizeJobSpec({ provenance: ["/tmp/evil.json"] }), /Invalid provenance/);
  assert.throws(() => normalizeJobSpec({ provenance: "" }), /Invalid provenance/);
  assert.equal(normalizeJobSpec({ provenance: false }).noProvenance, true);

  const musicalBeats = Array.from({ length: 8 }, (_, i) => ({
    beat_idx: i, bar_idx: Math.floor(i / 4), beat_in_bar: i % 4, frame: i * 18, time_s: (i * 18) / 24,
  }));
  const musicalVal = validateJobSpec(normalizeJobSpec({
    preset: "CLEAN FEED",
    fps: 24,
    duration: 4,
    seed: 42,
    automate: {
      beat_grid: { fps: 24, bpm: 80, total_frames: 150, beats: musicalBeats },
      sections: { sections: [{ id: "Intro", start_bar: 1 }, { id: "Liftoff", start_bar: 2 }] },
      __flush_sections: ["Liftoff"],
      events: [{ key: "A:mosh", anchor: { section: "Liftoff", delta_bars: 0, beat: 1 }, dur_beats: 2, curve: "ahd", peak: 0.7 }],
    },
    outFrames: "/tmp/m_out",
  }), { probe: false });
  assert.equal(musicalVal.ok, true);
  assert.equal(musicalVal.resolved.timing.musical, true);
  assert.deepEqual(musicalVal.resolved.flushTimes, [3]);
});
