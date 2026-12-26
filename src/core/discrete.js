/* Canonical registry for all discrete mixer, routing, chain, feedback, scan, and display switches.
   Shared by the browser app, patch v5 serializer (zero eval), dist/params_schema.json, and cli/bendr-render.js. */

export const CHANNELS = ["A", "B", "C", "D"];
export const VALID_CHANNELS = new Set(CHANNELS);

export const MELTMODES = ["EDGE", "FRAME", "MOTION", "MELD", "DRIP", "BLEED"];
export const TOPOLOGIES = ["BUSES", "LAYERS"];
export const LAYKEYS = ["KEY OFF", "KEY WHITE", "KEY BLACK", "KEY CHROMA"];
export const GEN_SHAPES = ["SCAN", "RADIAL", "SPIRAL", "PLASMA", "LISSAJOUS", "RINGS", "STARBURST", "GRID", "TUNNEL", "CELLS", "INTERFERE", "POLYGON"];
export const GEN_WAVES = ["SINE", "TRIANGLE", "SAW", "SQUARE", "PULSE", "S&H"];
export const GEN_COLS = ["MONO", "RGB PHASE", "HSV SWEEP", "DUOTONE", "BANDS"];
export const CHAIN_STAGES = ["sig", "col", "glitch", "lab", "flow", "scan", "dct", "tdisp"];

export const MIXP = [
  "abMix", "wipeSoft", "wipeDetail", "wipeX", "wipeY", "mixKeyThresh", "mixKeySoft", "mixKeyInv", "mixKeyHue",
  "pipX", "pipY", "pipSize", "pipBorder",
  "edgeAmt", "edgeWidth", "edgeHold", "edgeSwirl", "edgeChroma", "edgeCreep",
  "wipeBord", "wipeBordCol", "wipeRep", "mixKeyGain", "mixKeyDens", "mixKeyEdge", "mixKeyEdgeCol", "mixKeyShadow",
  "mixDirt", "mixDirtRate", "mixDirtDrop", "mixDirtCut", "mixDirtKnock", "mixDirtNoise",
  "meltZoom", "meltHue", "meltSoft", "mixKeySrc",
];
export const MIXP_EDGE = 13;

export const MIXBUS = {
  b1: MIXP,
  b2: [
    "cdMix", "wipeSoft2", "wipeDetail2", "wipeX2", "wipeY2", "mixKeyThresh2", "mixKeySoft2", "mixKeyInv2", "mixKeyHue2",
    "pipX2", "pipY2", "pipSize2", "pipBorder2",
    "edgeAmt2", "edgeWidth2", "edgeHold2", "edgeSwirl2", "edgeChroma2", "edgeCreep2",
    "wipeBord2", "wipeBordCol2", "wipeRep2", "mixKeyGain2", "mixKeyDens2", "mixKeyEdge2", "mixKeyEdgeCol2", "mixKeyShadow2",
    "mixDirt2", "mixDirtRate2", "mixDirtDrop2", "mixDirtCut2", "mixDirtKnock2", "mixDirtNoise2",
    "meltZoom2", "meltHue2", "meltSoft2", "mixKeySrc2",
  ],
  bM: [
    "busMix", "wipeSoftM", "wipeDetailM", "wipeXM", "wipeYM", "mixKeyThreshM", "mixKeySoftM", "mixKeyInvM", "mixKeyHueM",
    "pipXM", "pipYM", "pipSizeM", "pipBorderM",
    "edgeAmtM", "edgeWidthM", "edgeHoldM", "edgeSwirlM", "edgeChromaM", "edgeCreepM",
    "wipeBordM", "wipeBordColM", "wipeRepM", "mixKeyGainM", "mixKeyDensM", "mixKeyEdgeM", "mixKeyEdgeColM", "mixKeyShadowM",
    "mixDirtM", "mixDirtRateM", "mixDirtDropM", "mixDirtCutM", "mixDirtKnockM", "mixDirtNoiseM",
    "meltZoomM", "meltHueM", "meltSoftM", "mixKeySrcM",
  ],
};

/* Every scalar/boolean discrete switch previously restored via top-level `let` + `eval()`. */
export const DISCRETE_SWITCHES = {
  mixTopo:     { kind: "int",  min: 0, max: 1,  def: 0 },
  mixMode:     { kind: "int",  min: 0, max: 20, def: 0 },
  mixMode2:    { kind: "int",  min: 0, max: 20, def: 0 },
  mixModeM:    { kind: "int",  min: 0, max: 20, def: 0 },
  wipeInv:     { kind: "bool", min: 0, max: 1,  def: false },
  wipeInv2:    { kind: "bool", min: 0, max: 1,  def: false },
  wipeInvM:    { kind: "bool", min: 0, max: 1,  def: false },
  mixBlend:    { kind: "int",  min: 0, max: 23, def: 0 },
  mixBlend2:   { kind: "int",  min: 0, max: 23, def: 0 },
  mixBlendM:   { kind: "int",  min: 0, max: 23, def: 0 },
  mixKey:      { kind: "int",  min: 0, max: 4,  def: 0 },
  mixKey2:     { kind: "int",  min: 0, max: 4,  def: 0 },
  mixKeyM:     { kind: "int",  min: 0, max: 4,  def: 0 },
  meltMode:    { kind: "int",  min: 0, max: 5,  def: 0 },
  meltMode2:   { kind: "int",  min: 0, max: 5,  def: 0 },
  meltModeM:   { kind: "int",  min: 0, max: 5,  def: 0 },
  fbTrailMode: { kind: "bool", min: 0, max: 1,  def: false },
  rescanMode:  { kind: "bool", min: 0, max: 1,  def: false },
  keyChroma:   { kind: "bool", min: 0, max: 1,  def: false },
  showKeyMatte:{ kind: "bool", min: 0, max: 1,  def: false },
  edgeMode:    { kind: "int",  min: 0, max: 2,  def: 0 },
  fbWrap:      { kind: "int",  min: 0, max: 2,  def: 0 },
  fbMirror:    { kind: "int",  min: 0, max: 3,  def: 0 },
  fbBlend:     { kind: "int",  min: 0, max: 5,  def: 0 },
  fbNL:        { kind: "int",  min: 0, max: 3,  def: 0 },
  fbInvert:    { kind: "bool", min: 0, max: 1,  def: false },
  fbFlip:      { kind: "int",  min: 0, max: 3,  def: 0 },
  fbTap:       { kind: "int",  min: 0, max: 1,  def: 0 },
  probeMode:   { kind: "int",  min: 0, max: 12, def: 0 },
  moshRecycle: { kind: "bool", min: 0, max: 1,  def: false },
  ilMode:      { kind: "int",  min: 0, max: 2,  def: 0 },
  ilOrder:     { kind: "bool", min: 0, max: 1,  def: false },
  scanRevH:    { kind: "bool", min: 0, max: 1,  def: false },
  scanRevV:    { kind: "bool", min: 0, max: 1,  def: false },
  syncLatch:   { kind: "bool", min: 0, max: 1,  def: false },
  fbNoServo:   { kind: "bool", min: 0, max: 1,  def: false },
  fieldSrc:    { kind: "int",  min: 0, max: 12, def: 0 },
  flowField:   { kind: "int",  min: 0, max: 6,  def: 0 },
  flowEdge:    { kind: "int",  min: 0, max: 2,  def: 0 },
  outModel:    { kind: "int",  min: 0, max: 12, def: 0 },
  osdMode:     { kind: "int",  min: 0, max: 5,  def: 1 },
  osdDate:     { kind: "int",  min: 0, max: 2,  def: 0 },
};

/* The 32 CLI-exposed discrete mixer/routing keys (used by cli/bendr-render.js and offline_render.js). */
export const CLI_DISCRETE_SPECS = {
  mixTopo:     { kind: "int",  min: 0, max: 1 },
  mixMode:     { kind: "int",  min: 0, max: 20 },
  mixMode2:    { kind: "int",  min: 0, max: 20 },
  mixModeM:    { kind: "int",  min: 0, max: 20 },
  wipeInv:     { kind: "bool", min: 0, max: 1 },
  wipeInv2:    { kind: "bool", min: 0, max: 1 },
  wipeInvM:    { kind: "bool", min: 0, max: 1 },
  mixBlend:    { kind: "int",  min: 0, max: 23 },
  mixBlend2:   { kind: "int",  min: 0, max: 23 },
  mixBlendM:   { kind: "int",  min: 0, max: 23 },
  mixKey:      { kind: "int",  min: 0, max: 4 },
  mixKey2:     { kind: "int",  min: 0, max: 4 },
  mixKeyM:     { kind: "int",  min: 0, max: 4 },
  meltMode:    { kind: "int",  min: 0, max: 5 },
  meltMode2:   { kind: "int",  min: 0, max: 5 },
  meltModeM:   { kind: "int",  min: 0, max: 5 },
  busSrc1A:    { kind: "chan" },
  busSrc1B:    { kind: "chan" },
  busSrc2A:    { kind: "chan" },
  busSrc2B:    { kind: "chan" },
  laySrc1:     { kind: "chan" },
  laySrc2:     { kind: "chan" },
  laySrc3:     { kind: "chan" },
  laySrc4:     { kind: "chan" },
  layBlend1:   { kind: "int",  min: 0, max: 23 },
  layBlend2:   { kind: "int",  min: 0, max: 23 },
  layBlend3:   { kind: "int",  min: 0, max: 23 },
  layBlend4:   { kind: "int",  min: 0, max: 23 },
  layKeyMode1: { kind: "int",  min: 0, max: 3 },
  layKeyMode2: { kind: "int",  min: 0, max: 3 },
  layKeyMode3: { kind: "int",  min: 0, max: 3 },
  layKeyMode4: { kind: "int",  min: 0, max: 3 },
};

/* Keys restored from patch JSON onto state.switches (exact replacement for legacy eval() list). */
export const RESTORE_SWITCH_KEYS = [
  "fbTrailMode", "fbWrap", "fbMirror", "fbBlend", "fbNL", "fbFlip", "fbTap", "outModel", "osdMode", "osdDate",
  "fieldSrc", "flowField", "flowEdge",
  "mixMode2", "mixModeM", "mixBlend", "mixBlend2", "mixBlendM",
  "mixKey", "mixKey2", "mixKeyM", "meltMode", "meltMode2", "meltModeM",
  "scanRevH", "scanRevV", "syncLatch", "fbNoServo", "ilMode", "ilOrder", "moshRecycle",
];

export function defaultSwitches() {
  const sw = {};
  for (const [k, sp] of Object.entries(DISCRETE_SWITCHES)) sw[k] = sp.def;
  sw.busSrc = { b1: ["A", "B"], b2: ["C", "D"] };
  sw.laySrc = ["A", "B", "C", "D"];
  sw.layBlend = [0, 0, 0, 0];
  sw.layKeyMode = [0, 0, 0, 0];
  return sw;
}

export function parseDiscreteValue(key, rawVal, fromCliString = false) {
  const sp = CLI_DISCRETE_SPECS[key];
  if (!sp) throw new Error(`Unknown discrete key: ${key}`);
  if (sp.kind === "chan") {
    if (typeof rawVal !== "string") {
      throw new Error(`Discrete key "${key}" requires channel A, B, C, or D (got ${JSON.stringify(rawVal)})`);
    }
    const u = rawVal.toUpperCase();
    if (!VALID_CHANNELS.has(u)) {
      throw new Error(`Illegal channel "${rawVal}" for "${key}" (expected A, B, C, or D)`);
    }
    return u;
  }
  if (sp.kind === "bool") {
    if (fromCliString) {
      if (rawVal === "0" || rawVal === "false") return 0;
      if (rawVal === "1" || rawVal === "true") return 1;
      throw new Error(`Illegal boolean "${rawVal}" for "${key}" (expected 0, 1, false, or true)`);
    }
    if (typeof rawVal === "boolean") return rawVal ? 1 : 0;
    if (typeof rawVal === "number" && (rawVal === 0 || rawVal === 1)) return rawVal;
    throw new Error(`Illegal boolean ${JSON.stringify(rawVal)} for "${key}" (expected 0, 1, false, or true)`);
  }
  let n = rawVal;
  if (fromCliString) {
    if (typeof rawVal !== "string" || !/^-?\d+$/.test(rawVal)) {
      throw new Error(`Discrete key "${key}" requires integer in [${sp.min}..${sp.max}] (got ${JSON.stringify(rawVal)})`);
    }
    n = parseInt(rawVal, 10);
  } else if (typeof n !== "number" || !Number.isFinite(n) || !Number.isInteger(n)) {
    throw new Error(`Discrete key "${key}" requires integer step in [${sp.min}..${sp.max}] (got ${JSON.stringify(rawVal)})`);
  }
  if (n < sp.min || n > sp.max) {
    throw new Error(`Illegal value ${n} for "${key}" (allowed: ${sp.min}..${sp.max})`);
  }
  return n;
}

export function parseFlushEvents(raw) {
  if (!Array.isArray(raw)) {
    throw new Error('Automation key "__flush" must be an array of timestamps [t1, t2] or [[t, 1], ...]');
  }
  const times = [];
  for (const item of raw) {
    if (typeof item === "number") {
      if (!Number.isFinite(item) || item < 0) {
        throw new Error(`Invalid "__flush" timestamp: ${JSON.stringify(item)}`);
      }
      times.push(item);
    } else if (
      Array.isArray(item) && item.length === 2
      && typeof item[0] === "number" && Number.isFinite(item[0]) && item[0] >= 0
      && typeof item[1] === "number" && Number.isFinite(item[1])
    ) {
      if (item[1] > 0) times.push(item[0]);
    } else {
      throw new Error(`Invalid "__flush" entry (expected timestamp or [t, val]): ${JSON.stringify(item)}`);
    }
  }
  times.sort((a, b) => a - b);
  return times;
}
