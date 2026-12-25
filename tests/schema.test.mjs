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

  assert.equal(BENDR_VERSION, "v39.0");
  assert.ok(SECTIONS.length >= 25);
  assert.equal(PLIST.length, PDEF.length);
  assert.equal(CLIST.length + MLIST.length, PLIST.length);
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
  assert.deepEqual(schema, buildParamsSchema({ discrete: DISCRETE_SWITCHES, cliDiscrete: CLI_DISCRETE_SPECS }));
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
