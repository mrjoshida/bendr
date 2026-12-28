/* BENDR interchange module, built from src/interchange/ by scripts/build.mjs. MIT. */

// src/interchange/grade_math.js
var clamp01 = (v) => Math.max(0, Math.min(1, v));
var num = (v, d) => typeof v === "number" && isFinite(v) ? v : d;
function clone(o) {
  return o === void 0 ? void 0 : JSON.parse(JSON.stringify(o));
}
var GRADE_NEUTRAL = {
  gradeMix: 1,
  gradeExposure: 0,
  gradeBlack: 0,
  gradeWhite: 1,
  gradeContrast: 1,
  gradeBright: 0,
  gradeGamma: 1,
  gradeSat: 1,
  gradeVib: 0,
  gradeHue: 0,
  gradeR: 1,
  gradeG: 1,
  gradeB: 1,
  gradeWarmth: 0,
  gradeTint: 0,
  gradeCycle: 0,
  gradeSwap: 0,
  gradeSwapOrder: 1,
  gradeIso: 0,
  gradeIsoCh: 0,
  gradeFalse: 0,
  gradeThresh: 0,
  gradeSpot: 0,
  gradeGradMap: 0,
  gradeRestrict: 0,
  gradeDither: 0,
  gradeDitherKind: 1,
  gradePal: 0,
  gradePalMethod: 1,
  gradePalSmooth: 1
};
var GRADE_CORRECT = [
  "gradeExposure",
  "gradeBlack",
  "gradeWhite",
  "gradeContrast",
  "gradeBright",
  "gradeGamma",
  "gradeSat",
  "gradeVib",
  "gradeHue",
  "gradeR",
  "gradeG",
  "gradeB",
  "gradeWarmth",
  "gradeTint"
];
var GRADE_DAMAGE = [
  "gradeSwap",
  "gradeIso",
  "gradeFalse",
  "gradeThresh",
  "gradeGradMap",
  "gradeRestrict",
  "gradeDither",
  "gradePal"
];
var PAL_METHODS = ["NONE", "GUIDE", "MAP", "RESTRICT", "DITHER", "TINT"];
var DITHER_KINDS = ["BAYER 2", "BAYER 4", "BAYER 8", "NOISE"];
var SWAP_ORDERS = ["RGB", "RBG", "GRB", "GBR", "BRG", "BGR"];
var ISO_CHANNELS = ["RED", "GREEN", "BLUE"];
var DEFAULT_RESTRICT = ["#000000", "#ffffff", "#ff0055", "#00e0ff", "#ffe600", "#2b00ff", "#00c853", "#ff7a00"];
function hexToRgb(h) {
  const s = String(h || "").replace("#", "");
  const n = parseInt(s.length === 3 ? s.split("").map((c) => c + c).join("") : s.slice(0, 6), 16);
  if (!isFinite(n)) return [0, 0, 0];
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
}
function rgbToHex(c) {
  return "#" + c.map((v) => Math.round(clamp01(v) * 255).toString(16).padStart(2, "0")).join("");
}
function oklabToRgb(lab) {
  const L = lab[0], a = lab[1], b = lab[2];
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  ];
  return lin.map((v) => {
    const c = Math.max(0, Math.min(1, v));
    return c <= 31308e-7 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  });
}
function spotRgb(h) {
  const a = h * 2 * Math.PI;
  return oklabToRgb([0.72, 0.2 * Math.cos(a), 0.2 * Math.sin(a)]);
}
function lumaOf(c) {
  return c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
}
function sortedPalette(cols) {
  return (cols || []).slice(0, 32).map(hexToRgb).sort((a, b) => lumaOf(a) - lumaOf(b));
}
function paletteString(cols) {
  return (cols || []).map((c) => String(c).toLowerCase()).join(",");
}
function paletteFrom(s) {
  if (Array.isArray(s)) {
    return s.filter((x) => /^#?[0-9a-f]{3,6}$/i.test(String(x))).map((x) => (x[0] === "#" ? x : "#" + x).toLowerCase()).slice(0, 32);
  }
  if (typeof s !== "string" || !s) return [];
  return paletteFrom(s.split(/[\s,;]+/));
}
function gradeIsNeutral(f) {
  const e = 1e-5;
  return Math.abs(f.exposure) < e && Math.abs(f.gain[0] - 1) < e && Math.abs(f.gain[1] - 1) < e && Math.abs(f.gain[2] - 1) < e && Math.abs(f.black) < e && Math.abs(f.white - 1) < e && Math.abs(f.contrast - 1) < e && Math.abs(f.bright) < e && Math.abs(f.gamma - 1) < e && Math.abs(f.sat - 1) < e && Math.abs(f.vib) < e && Math.abs(f.hue - Math.round(f.hue)) < e && f.swapAmt < e && f.isoAmt < e && f.falseCol < e && f.thresh < e && f.gradMap < e && (f.palMethod === 0 || f.palAmt < e) && f.ditherAmt < e;
}
function gradeUniforms(g, pal, hueTurns) {
  const v = (id) => num(g(id), GRADE_NEUTRAL[id]);
  const a = clamp01(v("gradeMix"));
  if (a <= 0) return null;
  const c = (id) => {
    const n = GRADE_NEUTRAL[id];
    return n + (v(id) - n) * a;
  };
  const d = (id) => Math.max(0, v(id)) * a;
  const warm = c("gradeWarmth"), tint = c("gradeTint");
  const gain = [
    c("gradeR") * (1 + 0.22 * warm) * (1 + 0.1 * tint),
    c("gradeG") * (1 - 0.2 * tint),
    c("gradeB") * (1 - 0.22 * warm) * (1 + 0.1 * tint)
  ];
  const cols = paletteFrom(pal);
  const palAmt0 = d("gradePal");
  const hasPal = cols.length > 0 && palAmt0 > 0;
  let palMethod = hasPal ? Math.max(1, Math.min(5, Math.round(v("gradePalMethod")))) : 0;
  let palAmt = hasPal ? clamp01(palAmt0) : 0;
  let use = hasPal ? cols : [];
  const restrict = d("gradeRestrict");
  if (restrict > 0 && palMethod !== 3 && palMethod !== 4) {
    palMethod = d("gradeDither") > 0 ? 4 : 3;
    palAmt = restrict;
    if (!use.length) use = cols.length ? cols : DEFAULT_RESTRICT;
  }
  const sorted = sortedPalette(use);
  const flat = [];
  for (const s of sorted) flat.push(s[0], s[1], s[2]);
  const u = {
    exposure: c("gradeExposure"),
    gain,
    black: c("gradeBlack"),
    white: c("gradeWhite"),
    contrast: c("gradeContrast"),
    bright: c("gradeBright"),
    gamma: c("gradeGamma"),
    sat: c("gradeSat"),
    vib: c("gradeVib"),
    hue: c("gradeHue") + (hueTurns || 0),
    swap: Math.max(0, Math.min(5, Math.round(v("gradeSwapOrder")))),
    swapAmt: 0,
    iso: Math.max(0, Math.min(2, Math.round(v("gradeIsoCh")))),
    isoAmt: d("gradeIso"),
    falseCol: d("gradeFalse"),
    thresh: d("gradeThresh"),
    spot: spotRgb(v("gradeSpot")),
    gradMap: d("gradeGradMap"),
    palMethod,
    palAmt,
    palSmooth: v("gradePalSmooth"),
    ditherKind: Math.max(0, Math.min(3, Math.round(v("gradeDitherKind")))),
    ditherAmt: Math.max(d("gradeDither"), palMethod === 4 ? 1 : 0),
    pal: flat,
    palN: sorted.length
  };
  u.swapAmt = u.swap ? d("gradeSwap") : 0;
  return gradeIsNeutral(u) ? null : u;
}

// src/interchange/guard_math.js
var GUARD_MODES = ["free", "protected", "strict"];
var GUARD_EDGES = ["overscan", "mirror", "wrap", "clamp", "black"];
var GUARD_EDGE_MODE = { black: 0, overscan: 0, clamp: 0, mirror: 2, wrap: 1 };
var GUARD_FEATURES = [
  {
    id: "perspective",
    label: "PERSPECTIVE",
    ch: { scanPersp: 0 },
    protected: false,
    strict: false,
    tip: "The scan processor drawing its raster in perspective: the picture becomes a plane floating on black."
  },
  {
    id: "rasterPerspective",
    label: "RASTER PERSPECTIVE",
    ch: { scanTiltX: 0, scanTiltY: 0 },
    protected: false,
    strict: false,
    tip: "Tilting the scan processor raster towards or away from the viewer."
  },
  {
    id: "scanTilt",
    label: "SCAN PROCESSOR TILT",
    ch: { scanSkew: 0, scanCurve: 0, scanWobAmt: 0, scanLissa: 0, scanCollapse: 0 },
    protected: false,
    strict: false,
    tip: "Skew, S-curve, wobble, Lissajous and collapse of the scan processor raster, which pull its edges in. The line displacement itself stays."
  },
  {
    id: "frameRotation",
    label: "FRAME ROTATION",
    ch: { srcRot: 0 },
    protected: true,
    strict: true,
    motion: true,
    tip: "Rotating the whole source frame. Rotation of the content inside the frame (kaleidoscope, feedback) is internal and always allowed."
  },
  {
    id: "frameSkew",
    label: "OUTER IMAGE SKEW",
    ch: { fbShearX: 0, fbShearY: 0 },
    protected: true,
    strict: false,
    tip: "Feedback shear applied to the whole frame when it pulls the picture off its edges."
  },
  {
    id: "framePosition",
    label: "FRAME POSITION",
    ch: { srcX: 0, srcY: 0 },
    protected: true,
    strict: true,
    motion: true,
    tip: "Moving the source frame, including footage framing offsets."
  },
  {
    id: "frameZoomOut",
    label: "FRAME ZOOM-OUT",
    protected: false,
    strict: false,
    tip: "Shrinking the source frame below full size, which shows blanking round it."
  },
  {
    id: "crtCurvature",
    label: "CRT CURVATURE",
    m: { curvature: 0, hvSag: 0 },
    protected: false,
    strict: false,
    tip: "Barrel curvature of the tube and high-voltage sag."
  },
  {
    id: "roundedCorners",
    label: "ROUNDED CORNERS",
    m: { cornerRound: 0 },
    protected: false,
    strict: false,
    tip: "The rounded mask of the picture tube."
  },
  {
    id: "bezel",
    label: "BEZEL",
    m: { bezel: 0 },
    protected: true,
    strict: false,
    tip: "The monitor bezel drawn round the picture."
  },
  {
    id: "glassReflections",
    label: "GLASS REFLECTIONS",
    m: { glassRefl: 0, lensSmudge: 0 },
    protected: true,
    strict: false,
    tip: "Reflections and smudges on the glass in front of the picture."
  },
  {
    id: "letterbox",
    label: "LETTERBOXING",
    m: { letterbox: 0 },
    protected: false,
    strict: false,
    tip: "Black bars top and bottom."
  },
  {
    id: "pillarbox",
    label: "PILLARBOXING",
    m: { pillarbox: 0 },
    protected: false,
    strict: false,
    tip: "Black bars left and right."
  },
  {
    id: "vignette",
    label: "VIGNETTE",
    m: { vignette: 0 },
    protected: true,
    strict: false,
    tip: "Darkening towards the edges."
  },
  {
    id: "gateWeave",
    label: "GATE WEAVE",
    m: { gateWeave: 0 },
    protected: true,
    strict: true,
    motion: true,
    tip: "Film gate weave: the whole frame drifting in the projector."
  },
  {
    id: "lensDistortion",
    label: "LENS DISTORTION",
    m: { lensDist: 0 },
    protected: false,
    strict: false,
    tip: "Barrel or pincushion distortion of the lens, which pulls the corners in."
  },
  {
    id: "edgeMasking",
    label: "EDGE MASKING",
    ch: { edgeDmg: 0 },
    protected: true,
    strict: false,
    tip: "Tape edge damage that darkens the top and bottom of the frame."
  },
  {
    id: "displayFurniture",
    label: "OVERSCAN / DISPLAY FURNITURE",
    m: { safeArea: 0, osdShow: 0 },
    protected: true,
    strict: false,
    tip: "Safe-area guides and the deck on-screen display drawn over the picture."
  },
  {
    id: "outerDisplacement",
    label: "OUTER FRAME DISPLACEMENT",
    protected: true,
    strict: true,
    motion: true,
    tip: "Shake: the whole frame jumping about."
  },
  {
    id: "rollingShutter",
    label: "ROLLING SHUTTER SKEW",
    m: { rollShutter: 0 },
    protected: false,
    strict: false,
    tip: "Rows of the whole frame sliding sideways."
  }
];
var GUARD_BY_ID = {};
for (const f of GUARD_FEATURES) GUARD_BY_ID[f.id] = f;
function guardDefault(mode) {
  mode = GUARD_MODES.indexOf(mode) >= 0 ? mode : "free";
  return { mode, allow: {}, edge: mode === "free" ? "black" : "overscan" };
}
function guardNormalize(s) {
  if (!s || typeof s !== "object") return guardDefault("free");
  const out = guardDefault(GUARD_MODES.indexOf(s.mode) >= 0 ? s.mode : "free");
  if (GUARD_EDGES.indexOf(s.edge) >= 0) out.edge = s.edge;
  else if (GUARD_EDGES.indexOf(s.edgeFill) >= 0) out.edge = s.edgeFill;
  const al = s.allow || {};
  for (const k in al) if (GUARD_BY_ID[k] && typeof al[k] === "boolean") out.allow[k] = al[k];
  return out;
}
function guardAllowed(s, f) {
  if (!s || s.mode === "free") return true;
  const v = s.allow && s.allow[f];
  if (typeof v === "boolean") return v;
  const d = GUARD_BY_ID[f];
  if (!d) return true;
  return s.mode === "strict" ? d.strict : d.protected;
}
function guardEdgeMode(s) {
  return !s || s.mode === "free" ? 0 : GUARD_EDGE_MODE[s.edge] || 0;
}
function coverNeed(c) {
  const a = c.rot * Math.PI;
  const k = 0.5 * (Math.abs(Math.cos(a)) + Math.abs(Math.sin(a)));
  const m = Math.pow(8, c.zoom);
  const sh = 0.09 * Math.max(0, c.shake);
  const fx = c.aspect < 1 ? 1 / c.aspect : 1;
  const fy = c.aspect > 1 ? c.aspect : 1;
  return { ex: (k / m + Math.abs(c.x) * 1.5 + sh) * fx, ey: (k / m + Math.abs(c.y) * 1.5 + sh) * fy };
}
function covers(c) {
  const n = coverNeed(c);
  return n.ex <= 0.5 + 1e-4 && n.ey <= 0.5 + 1e-4;
}
function overscan(c) {
  const out = Object.assign({}, c);
  const a = c.rot * Math.PI;
  const k = 0.5 * (Math.abs(Math.cos(a)) + Math.abs(Math.sin(a)));
  const sh = 0.09 * Math.max(0, c.shake);
  const fx = c.aspect < 1 ? 1 / c.aspect : 1;
  const fy = c.aspect > 1 ? c.aspect : 1;
  const room = (f) => 0.5 / f;
  const lim = (o, f) => {
    const mx = Math.max(0, (room(f) * 0.7 - sh) / 1.5);
    return Math.max(-mx, Math.min(mx, o));
  };
  out.x = lim(c.x, fx);
  out.y = lim(c.y, fy);
  const need = Math.max(
    k / Math.max(1e-3, room(fx) - Math.abs(out.x) * 1.5 - sh),
    k / Math.max(1e-3, room(fy) - Math.abs(out.y) * 1.5 - sh)
  );
  out.zoom = Math.min(1, Math.max(c.zoom, Math.log(need) / Math.log(8)));
  return out;
}
function clampCover(c) {
  const fx = c.aspect < 1 ? 1 / c.aspect : 1;
  const fy = c.aspect > 1 ? c.aspect : 1;
  const zFill = Math.log(Math.max(fx, fy)) / Math.log(8);
  const base = Object.assign({}, c, { zoom: Math.max(c.zoom, zFill, 0) });
  if (covers(base)) return base;
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (covers(Object.assign({}, base, { rot: c.rot * mid, x: c.x * mid, y: c.y * mid, shake: c.shake * mid }))) lo = mid;
    else hi = mid;
  }
  return Object.assign({}, base, { rot: c.rot * lo, x: c.x * lo, y: c.y * lo, shake: c.shake * lo });
}
function guardChannel(p, s, aspect, lim) {
  if (!s || s.mode === "free") return;
  lim = lim || ((id, v) => v);
  for (const f of GUARD_FEATURES) {
    if (!f.ch || guardAllowed(s, f.id)) continue;
    for (const k in f.ch) p[k] = f.ch[k];
  }
  if (!guardAllowed(s, "outerDisplacement")) p.shake = 0;
  if (!guardAllowed(s, "frameZoomOut") && (p.srcZoom || 0) < 0) p.srcZoom = 0;
  const c = { rot: p.srcRot || 0, zoom: p.srcZoom || 0, x: p.srcX || 0, y: p.srcY || 0, shake: p.shake || 0, aspect: aspect || 1 };
  if (covers(c)) return;
  let out = null;
  if (s.edge === "overscan") out = overscan(c);
  else if (s.edge === "clamp") out = clampCover(c);
  if (!out) return;
  p.srcRot = lim("srcRot", out.rot);
  p.srcZoom = lim("srcZoom", out.zoom);
  p.srcX = lim("srcX", out.x);
  p.srcY = lim("srcY", out.y);
  p.shake = lim("shake", out.shake);
}
function guardMaster(m, s) {
  if (!s || s.mode === "free") return;
  for (const f of GUARD_FEATURES) {
    if (!f.m || guardAllowed(s, f.id)) continue;
    for (const k in f.m) m[k] = f.m[k];
  }
  if (!guardAllowed(s, "lensDistortion") && (m.lensDist || 0) !== 0) m.lensDist = 0;
}
function guardString(s) {
  if (!s) return "";
  const al = Object.keys(s.allow || {}).sort().map((k) => k + (s.allow[k] ? "+" : "-")).join(",");
  return s.mode + "/" + s.edge + (al ? "/" + al : "");
}
function guardParse(str) {
  if (!str || typeof str !== "string") return null;
  const [mode, edge, al] = str.split("/");
  const s = guardNormalize({ mode, edge });
  if (al) {
    for (const t of al.split(",")) {
      const k = t.slice(0, -1), on = t.slice(-1) === "+";
      if (GUARD_BY_ID[k]) s.allow[k] = on;
    }
  }
  return s;
}

// src/interchange/take.js
var CHANNELS = ["A", "B", "C", "D"];
var BENDS = ["sync", "roll", "rainbow", "drop", "melt", "kill"];
var SWITCHES = {
  mix: "mixMode",
  mix2: "mixMode2",
  mixM: "mixModeM",
  wrap: "fbWrap",
  nl: "fbNL",
  blend: "fbBlend",
  mir: "fbMirror",
  ff: "flowField",
  fe: "flowEdge",
  model: "outModel",
  field: "fieldSrc",
  mixB: "mixBlend",
  mixB2: "mixBlend2",
  mixBM: "mixBlendM",
  mixK: "mixKey",
  mixK2: "mixKey2",
  mixKM: "mixKeyM",
  inv: "wipeInv",
  inv2: "wipeInv2",
  invM: "wipeInvM",
  meltMd: "meltMode",
  meltMd2: "meltMode2",
  meltMdM: "meltModeM",
  edge: "edgeMode",
  fbinv: "fbInvert",
  flip: "fbFlip",
  il: "ilMode",
  osd: "osdMode",
  kc: "keyChroma",
  topo: "mixTopo",
  act: "activeChan",
  b1a: "busSrc.b1.0",
  b1b: "busSrc.b1.1",
  b2a: "busSrc.b2.0",
  b2b: "busSrc.b2.1",
  pal: "gradePalette",
  fg: "frameGuard"
};
function parseKey(k) {
  const c0 = k.charAt(0);
  if (c0 === "#") {
    const n = k.slice(1), i2 = n.indexOf(":");
    if (i2 >= 0) return { kind: "switch", name: n.slice(0, i2), ch: n.slice(i2 + 1) };
    return { kind: "switch", name: n };
  }
  if (c0 === "@") return { kind: "macro", id: k.slice(1) };
  const i = k.indexOf(":");
  if (i < 0) return { kind: "unknown" };
  const ch = k.slice(0, i), id = k.slice(i + 1);
  return ch === "M" ? { kind: "master", id } : { kind: "channel", ch, id };
}
function takeVersion(patch) {
  if (!patch || !Array.isArray(patch.perfTake)) return 0;
  return patch.perfV === 2 ? 2 : 1;
}
function takeNormalize(take) {
  if (!Array.isArray(take)) return [];
  const out = [];
  for (const f of take) {
    if (!f || typeof f !== "object" || !isFinite(+f.t)) continue;
    const k = { t: Math.max(0, +f.t), v: f.v && typeof f.v === "object" ? f.v : {} };
    if (f.src && typeof f.src === "object") k.src = f.src;
    if (Array.isArray(f.reset) && f.reset.length) k.reset = f.reset.filter((c) => CHANNELS.indexOf(c) >= 0);
    out.push(k);
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}
function takeLength(take, len) {
  let t = num(len, 0);
  for (const f of take || []) if (f.t > t) t = f.t;
  return t;
}
function cloneState(s) {
  return {
    v: Object.assign({}, s.v),
    src: Object.assign({}, s.src),
    srcAt: Object.assign({}, s.srcAt),
    resetAt: Object.assign({}, s.resetAt)
  };
}
function applyFrame(s, f) {
  for (const k in f.v) s.v[k] = f.v[k];
  if (f.src) for (const ch in f.src) {
    s.src[ch] = f.src[ch];
    s.srcAt[ch] = f.t;
  }
  if (f.reset) for (const ch of f.reset) s.resetAt[ch] = f.t;
}
function takeIndex(take, every) {
  take = take || [];
  every = every || 64;
  const marks = [];
  let state = { v: {}, src: {}, srcAt: {}, resetAt: {} };
  for (let i = 0; i < take.length; i++) {
    if (i % every === 0) marks.push({ i, t: take[i].t, state: cloneState(state) });
    applyFrame(state, take[i]);
  }
  return { take, marks, every };
}
function takeSample(index, t) {
  const take = index.take, marks = index.marks;
  let lo = 0, hi = marks.length - 1, m = -1;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    if (marks[mid].t <= t) {
      m = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  while (m > 0 && marks[m - 1].t === marks[m].t && marks[m].t > t) m--;
  const s = m >= 0 ? cloneState(marks[m].state) : { v: {}, src: {}, srcAt: {}, resetAt: {} };
  for (let i = m >= 0 ? marks[m].i : 0; i < take.length && take[i].t <= t + 1e-9; i++) applyFrame(s, take[i]);
  return s;
}
function takeCursor(take, time) {
  let lo = 0, hi = take.length;
  while (lo < hi) {
    const m = lo + hi >> 1;
    if (take[m].t <= time + 1e-9) lo = m + 1;
    else hi = m;
  }
  return lo;
}
function takeKeys(take) {
  const n = {};
  for (const f of take || []) for (const k in f.v) n[k] = (n[k] || 0) + 1;
  return n;
}
function takeDiff(prev, now) {
  const d = {};
  let n = 0;
  for (const k in now) {
    const a = prev[k], b = now[k];
    if (a !== b && !(typeof a === "number" && typeof b === "number" && Math.abs(a - b) < 1e-12)) {
      d[k] = b;
      n++;
    }
  }
  return n ? d : null;
}
function takeLane(take, key) {
  const out = [];
  for (const f of take || []) if (key in f.v) out.push([f.t, f.v[key]]);
  return out;
}
function takeSetLane(take, key, lane) {
  const map = /* @__PURE__ */ new Map();
  const out = [];
  for (const f of take) {
    const g = { t: f.t, v: Object.assign({}, f.v) };
    if (f.src) g.src = f.src;
    if (f.reset) g.reset = f.reset;
    delete g.v[key];
    out.push(g);
    map.set(f.t, g);
  }
  for (const [t, v] of lane) {
    let g = map.get(t);
    if (!g) {
      g = { t, v: {} };
      out.push(g);
      map.set(t, g);
    }
    g.v[key] = v;
  }
  out.sort((a, b) => a.t - b.t);
  return out.filter((f, i) => i === 0 || Object.keys(f.v).length || f.src || f.reset);
}
function takeClearKey(take, key, value) {
  if (!take.length) return take;
  const v = value !== void 0 ? value : take[0].v[key] !== void 0 ? take[0].v[key] : void 0;
  return takeSetLane(take, key, v === void 0 ? [] : [[take[0].t, v]]);
}
function takeRestoreKey(take, orig, key) {
  return takeSetLane(take, key, takeLane(orig, key));
}
function takeOverdub(take, key, points, t0, t1) {
  const lane = takeLane(take, key);
  const before = lane.filter((p) => p[0] < t0);
  const after = lane.filter((p) => p[0] > t1);
  let resume = null;
  for (const p of lane) if (p[0] <= t1) resume = p[1];
  const mid = points.filter((p) => p[0] >= t0 && p[0] <= t1);
  const next = before.concat(mid);
  if (resume !== null && (!after.length || after[0][0] > t1 + 1e-6)) next.push([t1 + 1e-4, resume]);
  return takeSetLane(take, key, next.concat(after));
}
function takeSlice(take, a, b) {
  const idx = takeIndex(take);
  const s = takeSample(idx, a);
  const f0 = { t: 0, v: Object.assign({}, s.v) };
  if (Object.keys(s.src).length) f0.src = Object.assign({}, s.src);
  const out = [f0];
  for (const f of take) {
    if (f.t > a && f.t <= b) {
      const g = { t: Math.round((f.t - a) * 1e4) / 1e4, v: Object.assign({}, f.v) };
      if (f.src) g.src = f.src;
      if (f.reset) g.reset = f.reset;
      out.push(g);
    }
  }
  return out;
}
var SOURCE_KINDS = ["pattern", "synth", "text", "glsl", "feed", "file", "none"];
function sourceNormalize(s) {
  if (!s || typeof s !== "object" || SOURCE_KINDS.indexOf(s.kind) < 0) return null;
  const o = { kind: s.kind };
  if (s.kind === "pattern") o.pattern = String(s.pattern || "bars");
  if (s.kind === "synth") {
    const g = s.gen || {};
    o.gen = { shape: g.shape | 0, wave: g.wave | 0, col: g.col === void 0 ? 1 : g.col | 0 };
  }
  if (s.kind === "text") o.text = Object.assign({}, s.text || {});
  if (s.kind === "glsl") {
    o.code = String(s.code || "");
    o.f0 = s.f0 || "none";
    o.f2 = s.f2 || "none";
  }
  if (s.kind === "feed") o.feed = String(s.feed || "PGM");
  if (s.kind === "file") {
    o.media = String(s.media || "");
    o.in = num(s.in, 0);
    o.speed = num(s.speed, 1);
    if (s.still) o.still = true;
    if (s.animated) o.animated = true;
    if (s.loop === false) o.loop = false;
  }
  if (isFinite(+s.clock)) o.clock = +s.clock;
  return o;
}
function sourceKey(s) {
  return JSON.stringify(sourceNormalize(s));
}

// src/interchange/media_hash.js
var HASH_FULL_LIMIT = 64 * 1024 * 1024;
var HASH_SLICE = 2 * 1024 * 1024;
function hexOf(buf) {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}
async function contentHash(blob) {
  const subtle = typeof crypto !== "undefined" && crypto.subtle ? crypto.subtle : null;
  if (!subtle) throw new Error("content hashing needs crypto.subtle");
  if (blob.size <= HASH_FULL_LIMIT) return { hash: hexOf(await subtle.digest("SHA-256", await blob.arrayBuffer())), mode: "full" };
  const enc = new TextEncoder().encode("cutr-sampled:" + blob.size + ":");
  const parts = [enc];
  for (const at of [0, Math.floor(blob.size / 2 - HASH_SLICE / 2), blob.size - HASH_SLICE]) {
    parts.push(new Uint8Array(await blob.slice(at, at + HASH_SLICE).arrayBuffer()));
  }
  let n = 0;
  for (const p of parts) n += p.length;
  const all = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  return { hash: "s" + hexOf(await subtle.digest("SHA-256", all)), mode: "sampled" };
}
function mediaKindOf(name, mime) {
  if (/^image\//.test(mime || "") || /\.(jpe?g|png|gif|webp|bmp|avif|apng|svg)$/i.test(name || "")) return "image";
  if (/^audio\//.test(mime || "") || /\.(wav|mp3|ogg|flac|m4a|aac|aiff?)$/i.test(name || "")) return "audio";
  if (/^video\//.test(mime || "") || /\.(mp4|mov|webm|m4v|mkv)$/i.test(name || "")) return "video";
  return "other";
}
function mediaRefNormalize(m) {
  if (!m || typeof m !== "object") return null;
  const o = { id: String(m.id || m.hash || ""), name: String(m.name || "media"), hash: String(m.hash || "") };
  if (!o.id) return null;
  o.mime = String(m.mime || "");
  o.bytes = num(m.bytes, 0);
  o.kind = ["video", "image", "audio", "other"].indexOf(m.kind) >= 0 ? m.kind : mediaKindOf(o.name, o.mime);
  if (m.animated) o.animated = true;
  return o;
}
function isPatch(o) {
  return !!o && typeof o === "object" && (o.app === "bendr" || !!o.chan || !!o.bases);
}
function patchMedia(p) {
  const refs = (Array.isArray(p && p.media) ? p.media : []).map(mediaRefNormalize).filter(Boolean);
  const used = /* @__PURE__ */ new Set();
  for (const s of p && p.perfSources || []) if (s && s.kind === "file" && s.media) used.add(s.media);
  if (p && p.srcFile) for (const ch in p.srcFile) {
    const s = p.srcFile[ch];
    if (s && s.media) used.add(s.media);
  }
  if (p && p.perfAudio && p.perfAudio.media) used.add(p.perfAudio.media);
  return { refs, used: Array.from(used) };
}
function describePatch(p) {
  const take = takeNormalize(p && p.perfTake);
  const keys = takeKeys(take);
  const m = patchMedia(p);
  return {
    app: p && p.app,
    v: p && p.v,
    perfV: takeVersion(p),
    frames: take.length,
    seconds: takeLength(take, p && p.perfLen),
    keys: Object.keys(keys).length,
    sources: (p && p.perfSources || []).length,
    marks: (p && p.perfMarks || []).length,
    media: m.refs.length,
    audio: !!(p && p.perfAudio),
    grade: !!(p && p.master && Object.keys(p.master).some((k) => k.indexOf("grade") === 0)) || !!(p && p.gradePalette && p.gradePalette.length),
    guard: !!(p && p.frameGuard && p.frameGuard.mode && p.frameGuard.mode !== "free"),
    ext: p && p.ext ? Object.keys(p.ext) : []
  };
}

// src/interchange/timing.js
var AUTOMATE_META_KEYS = /* @__PURE__ */ new Set([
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
  "fps"
]);
var MUSICAL_AUTOMATE_TRIGGER_KEYS = [
  "beat_grid",
  "sections",
  "modulators",
  "vocal_timings",
  "__flush_sections",
  "__flush_anchors",
  "events",
  "modulator_routes"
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
function roundHalfToEven(x) {
  const v = Number(x);
  if (!Number.isFinite(v)) {
    throw new Error(`roundHalfToEven requires a finite number, got ${x}`);
  }
  const fl = Math.floor(v);
  const diff = v - fl;
  let r;
  if (diff > 0.5) r = fl + 1;
  else if (diff < 0.5) r = fl;
  else r = Math.abs(fl % 2) === 0 ? fl : fl + 1;
  return r === 0 ? 0 : r;
}
function beatGridFromDict(data) {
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
  const indexByBarBeat = /* @__PURE__ */ new Map();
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
  const totalFramesRaw = data.total_frames !== void 0 && data.total_frames !== null ? reqInt(data.total_frames, "BeatGrid.total_frames") : roundHalfToEven(frames[n - 1]) + 1;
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
      if (idx === void 0) {
        throw new Error(`Beat (${bi}, ${bti}) not found in BeatGrid`);
      }
      return frames[idx];
    }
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
  if (found !== void 0) return found;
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
function resolveMusicalFrame(bg, bar1b, beat1b, beatFrac = 0, { clamp = false } = {}) {
  const bf = beatFrac === void 0 || beatFrac === null ? 0 : reqNum(beatFrac, "beatFrac");
  const n = bg.frames.length;
  const u = lookupBeatIndex(bg, bar1b, beat1b) + bf;
  const defaultPeriod = bg.fps * (60 / bg.bpm);
  let fFloat;
  if (n === 1) {
    fFloat = bg.frames[0] + u * defaultPeriod;
  } else if (u < 0) {
    const period0 = bg.frames[1] - bg.frames[0];
    fFloat = bg.frames[0] + u * period0;
  } else if (u >= n - 1) {
    const periodEnd = bg.frames[n - 1] - bg.frames[n - 2];
    fFloat = bg.frames[n - 1] + (u - (n - 1)) * periodEnd;
  } else {
    const k = Math.floor(u);
    const frac = u - k;
    fFloat = (1 - frac) * bg.frames[k] + frac * bg.frames[k + 1];
  }
  if (clamp) {
    fFloat = Math.max(0, Math.min(bg.totalFrames - 1, fFloat));
  }
  let fInt = roundHalfToEven(fFloat);
  if (clamp) {
    fInt = Math.max(0, Math.min(bg.totalFrames - 1, fInt));
  }
  return { frameFloat: fFloat, frameInt: fInt };
}
function frameToMusicalPos(bg, f) {
  const n = bg.frames.length;
  const ff = reqNum(f, "frame");
  const defaultPeriod = bg.fps * (60 / bg.bpm);
  if (n === 1) {
    return {
      bar1b: bg.bars1b[0],
      beat1b: bg.beats1b[0],
      beatFrac: (ff - bg.frames[0]) / defaultPeriod
    };
  }
  if (ff < bg.frames[0]) {
    const period0 = bg.frames[1] - bg.frames[0];
    return {
      bar1b: bg.bars1b[0],
      beat1b: bg.beats1b[0],
      beatFrac: (ff - bg.frames[0]) / period0
    };
  }
  if (ff >= bg.frames[n - 1]) {
    const periodEnd = bg.frames[n - 1] - bg.frames[n - 2];
    return {
      bar1b: bg.bars1b[n - 1],
      beat1b: bg.beats1b[n - 1],
      beatFrac: (ff - bg.frames[n - 1]) / periodEnd
    };
  }
  let lo = 0, hi = n;
  while (lo < hi) {
    const mid = lo + hi >> 1;
    if (bg.frames[mid] <= ff) lo = mid + 1;
    else hi = mid;
  }
  const k = Math.max(0, Math.min(n - 2, lo - 1));
  const span = bg.frames[k + 1] - bg.frames[k];
  return {
    bar1b: bg.bars1b[k],
    beat1b: bg.beats1b[k],
    beatFrac: (ff - bg.frames[k]) / span
  };
}
function indexSections(sections) {
  const out = /* @__PURE__ */ new Map();
  if (!sections) return out;
  if (Array.isArray(sections)) {
    for (const s of sections) {
      if (s && typeof s === "object" && s.id !== void 0) out.set(String(s.id), s);
    }
    return out;
  }
  if (typeof sections === "object") {
    if (Array.isArray(sections.sections)) {
      for (const s of sections.sections) {
        if (s && typeof s === "object" && s.id !== void 0) out.set(String(s.id), s);
      }
      return out;
    }
    for (const [k, v] of Object.entries(sections)) {
      if (v && typeof v === "object") out.set(String(k), v);
    }
  }
  return out;
}
function resolveSectionFrame(bg, sections, sectionId, deltaBars = 0, beat1b = 1, beatFrac = 0, { clamp = false } = {}) {
  const secMap = indexSections(sections);
  const sec = secMap.get(String(sectionId));
  if (!sec) {
    throw new Error(`Unknown section_id: ${JSON.stringify(sectionId)}`);
  }
  const db = deltaBars === void 0 || deltaBars === null ? 0 : reqInt(deltaBars, "deltaBars");
  const targetBar = reqInt(sec.start_bar, "section.start_bar") + db;
  return resolveMusicalFrame(bg, targetBar, beat1b, beatFrac, { clamp });
}
function beatsToFrames(bg, bar1b, beat1b, nBeats, startBeatFrac = 0) {
  const nb = reqNum(nBeats, "nBeats");
  if (nb < 0) {
    throw new Error(`n_beats must be non-negative, got ${nBeats}`);
  }
  const bf = reqNum(startBeatFrac, "startBeatFrac");
  const f0 = resolveMusicalFrame(bg, bar1b, beat1b, bf, { clamp: false }).frameFloat;
  const f1 = resolveMusicalFrame(bg, bar1b, beat1b, bf + nb, { clamp: false }).frameFloat;
  return Math.max(0, f1 - f0);
}
function resolveVocalCue(vocalTimings, bg, phraseId, { word = null, edge = "start", offsetBeats = 0, clamp = false } = {}) {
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
  if (word === null || word === void 0) {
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
    const ff = clamp ? Math.max(0, Math.min(bg.totalFrames - 1, fBase)) : fBase;
    const fi = roundHalfToEven(ff);
    return clamp ? Math.max(0, Math.min(bg.totalFrames - 1, fi)) : fi;
  }
  const pos = frameToMusicalPos(bg, fBase);
  return resolveMusicalFrame(bg, pos.bar1b, pos.beat1b, pos.beatFrac + offB, { clamp }).frameInt;
}
function smoothstep01(u) {
  return u * u * (3 - 2 * u);
}
function ahdEnvelope(t, onsetS, attackS, holdS, decayS) {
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
      if (dt >= tHoldStart && dt <= tHoldEnd) return 1;
    } else if ((a > 0 || d > 0) && dt === tHoldStart) {
      return 1;
    }
    if (a > 0 && dt > 0 && dt < tHoldStart) return smoothstep01(dt / a);
    if (d > 0 && dt > tHoldEnd && dt < tEnd) return 1 - smoothstep01((dt - tHoldEnd) / d);
    return 0;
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
function nearest(times, t) {
  const n = times ? times.length : 0;
  if (!n) throw new Error("nearest: times must be non-empty");
  const tf = reqNum(t, "t");
  let bestIdx = 0;
  let bestDist = Math.abs(reqNum(times[0], "times[0]") - tf);
  for (let i = 1; i < n; i++) {
    const d = Math.abs(reqNum(times[i], `times[${i}]`) - tf);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return Number(times[bestIdx]);
}
function prevBefore(times, t, inclusive = false) {
  const tf = reqNum(t, "t");
  let best = null;
  for (let i = 0; i < times.length; i++) {
    const v = reqNum(times[i], `times[${i}]`);
    if (inclusive ? v <= tf : v < tf) {
      if (best === null || v > best) best = v;
    }
  }
  return best;
}
function nextAfter(times, t, inclusive = false) {
  const tf = reqNum(t, "t");
  let best = null;
  for (let i = 0; i < times.length; i++) {
    const v = reqNum(times[i], `times[${i}]`);
    if (inclusive ? v >= tf : v > tf) {
      if (best === null || v < best) best = v;
    }
  }
  return best;
}
function frameToS(frame, fps = 24) {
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
function sToFrame(tS, fps = 24) {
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
function isMusicalAutomate(obj) {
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
  if (anchor.time_s !== void 0) {
    const ts = reqNum(anchor.time_s, "anchor.time_s");
    const bgFrame = bg ? ts * bg.fps : null;
    const musicalPos = bg ? frameToMusicalPos(bg, bgFrame) : null;
    return { timeS: ts + timeOffsetS, frameFloat: bg ? bgFrame : ts * frameAnchorFps, musicalPos };
  }
  if (anchor.frame !== void 0) {
    const fr = reqNum(anchor.frame, "anchor.frame");
    const fFps = anchor.fps !== void 0 ? reqNum(anchor.fps, "anchor.fps") : bg ? bg.fps : frameAnchorFps;
    const relSec = fr / fFps;
    const bgFrame = bg ? relSec * bg.fps : fr;
    const musicalPos = bg ? frameToMusicalPos(bg, bgFrame) : null;
    return { timeS: relSec + timeOffsetS, frameFloat: bgFrame, musicalPos };
  }
  if (anchor.section !== void 0) {
    if (!bg) throw new Error(`Section anchor ${JSON.stringify(anchor.section)} requires beat_grid`);
    if (!sections) throw new Error(`Section anchor ${JSON.stringify(anchor.section)} requires sections`);
    const secMap = indexSections(sections);
    const sec = secMap.get(String(anchor.section));
    if (!sec) throw new Error(`Unknown section_id: ${JSON.stringify(anchor.section)}`);
    const deltaBars = anchor.delta_bars !== void 0 ? reqInt(anchor.delta_bars, "anchor.delta_bars") : 0;
    const bar1b = reqInt(sec.start_bar, "section.start_bar") + deltaBars;
    const beat1b = anchor.beat !== void 0 ? reqInt(anchor.beat, "anchor.beat") : 1;
    const beatFrac = anchor.beat_frac !== void 0 ? reqNum(anchor.beat_frac, "anchor.beat_frac") : 0;
    const { frameFloat } = resolveMusicalFrame(bg, bar1b, beat1b, beatFrac, { clamp: false });
    return {
      timeS: frameFloat / bg.fps + timeOffsetS,
      frameFloat,
      musicalPos: { bar1b, beat1b, beatFrac }
    };
  }
  if (anchor.bar !== void 0) {
    if (!bg) throw new Error("Bar anchor requires beat_grid");
    const bar1b = reqInt(anchor.bar, "anchor.bar");
    const beat1b = anchor.beat !== void 0 ? reqInt(anchor.beat, "anchor.beat") : 1;
    const beatFrac = anchor.beat_frac !== void 0 ? reqNum(anchor.beat_frac, "anchor.beat_frac") : 0;
    const { frameFloat } = resolveMusicalFrame(bg, bar1b, beat1b, beatFrac, { clamp: false });
    return {
      timeS: frameFloat / bg.fps + timeOffsetS,
      frameFloat,
      musicalPos: { bar1b, beat1b, beatFrac }
    };
  }
  if (anchor.vocal_phrase !== void 0) {
    if (!bg) throw new Error("Vocal phrase anchor requires beat_grid");
    if (!vocalTimings) throw new Error("Vocal phrase anchor requires vocal_timings");
    const offsetBeats = anchor.offset_beats !== void 0 ? reqNum(anchor.offset_beats, "anchor.offset_beats") : 0;
    const fi = resolveVocalCue(vocalTimings, bg, anchor.vocal_phrase, {
      word: anchor.word ?? null,
      edge: anchor.edge || "start",
      offsetBeats,
      clamp: false
    });
    return {
      timeS: fi / bg.fps + timeOffsetS,
      frameFloat: fi,
      musicalPos: frameToMusicalPos(bg, fi)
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
  const nonEmpty = layers.filter((l) => l.pts && l.pts.length > 0).map((l) => ({ ...l, pts: dedupPts(l.pts.map(([t, v]) => [Number(t), Number(v)])) }));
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
      else val += v - (L.base || 0);
    }
    return [+t.toFixed(6), val];
  });
}
function compileSingleEvent(ev, ctx, isDiscrete) {
  const { bg, modulators, bgFps, modFps, sampleFps, timeOffsetS } = ctx;
  if (!ev || typeof ev !== "object") throw new Error("Event entry must be an object");
  if (!ev.key || typeof ev.key !== "string") throw new Error(`Event missing string "key": ${JSON.stringify(ev)}`);
  const curve = String(ev.curve || (ev.modulator ? "modulator" : isDiscrete ? "step" : "ahd")).toLowerCase();
  const startPt = ev.anchor ? resolveAnchorPoint(ev.anchor, ctx) : { timeS: timeOffsetS, frameFloat: 0, musicalPos: bg ? frameToMusicalPos(bg, 0) : null };
  const resolveDurationS = () => {
    if (ev.end_anchor) {
      const endPt = resolveAnchorPoint(ev.end_anchor, ctx);
      return Math.max(0, endPt.timeS - startPt.timeS);
    }
    if (ev.dur_s !== void 0) {
      const ds = reqNum(ev.dur_s, "event.dur_s");
      if (ds < 0) throw new Error(`Invalid event.dur_s: ${ev.dur_s}`);
      return ds;
    }
    if (ev.dur_beats !== void 0) {
      const db = reqNum(ev.dur_beats, "event.dur_beats");
      if (db < 0) throw new Error(`Invalid event.dur_beats: ${ev.dur_beats}`);
      if (!bg) throw new Error(`Event for "${ev.key}" uses dur_beats without beat_grid`);
      if (startPt.musicalPos) {
        return beatsToFrames(bg, startPt.musicalPos.bar1b, startPt.musicalPos.beat1b, db, startPt.musicalPos.beatFrac) / bg.fps;
      }
      return db * (60 / bg.bpm);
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
    const scale = ev.scale !== void 0 ? reqNum(ev.scale, "event.scale") : 1;
    const base = ev.base !== void 0 ? reqNum(ev.base, "event.base") : 0;
    const minV = ev.min !== void 0 ? reqNum(ev.min, "event.min") : -Infinity;
    const maxV = ev.max !== void 0 ? reqNum(ev.max, "event.max") : Infinity;
    const relStartS = startPt.timeS - timeOffsetS;
    const startF = Math.max(0, Math.floor(relStartS * modFps + 1e-9));
    const endF = durS !== null ? Math.min(modArr.length - 1, Math.ceil((relStartS + durS) * modFps - 1e-9)) : modArr.length - 1;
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
    const val = ev.value !== void 0 ? ev.value : ev.peak !== void 0 ? ev.peak : isDiscrete ? ev.val : 1;
    const durS = resolveDurationS();
    const t0 = startPt.timeS;
    if (isDiscrete) {
      if (durS !== null && durS > 0 && ev.base !== void 0) {
        return { pts: [[t0, val], [t0 + durS, ev.base]], base: ev.base, combine: "override" };
      }
      return { pts: [[t0, val]], base: val, combine: "override" };
    }
    const base = ev.base !== void 0 ? reqNum(ev.base, "event.base") : 0;
    const valNum = reqNum(val, "event.value");
    if (durS === null || durS <= 0) {
      return { pts: t0 > 1e-4 ? [[0, base], [Math.max(0, t0 - 1e-4), base], [t0, valNum]] : [[t0, valNum]], base, combine: ev.combine || "add" };
    }
    const endS = t0 + durS;
    const pts = t0 > 1e-4 ? [[0, base], [Math.max(0, t0 - 1e-4), base], [t0, valNum], [Math.max(t0, endS - 1e-4), valNum], [endS, base]] : [[t0, valNum], [Math.max(t0, endS - 1e-4), valNum], [endS, base]];
    return { pts, base, combine: ev.combine || "add" };
  }
  if (isDiscrete) {
    throw new Error(`Discrete key "${ev.key}" only supports "step"/"hold" curves, got "${curve}"`);
  }
  if (curve === "ramp" || curve === "linear") {
    const durS = resolveDurationS();
    if (durS === null) throw new Error(`Ramp event for "${ev.key}" requires dur_beats, dur_s, or end_anchor`);
    const fromVal = ev.from !== void 0 ? reqNum(ev.from, "event.from") : ev.base !== void 0 ? reqNum(ev.base, "event.base") : 0;
    const toVal = ev.to !== void 0 ? reqNum(ev.to, "event.to") : ev.peak !== void 0 ? reqNum(ev.peak, "event.peak") : 1;
    return {
      pts: [[startPt.timeS, fromVal], [startPt.timeS + durS, toVal]],
      base: fromVal,
      combine: ev.combine || "add"
    };
  }
  if (curve === "ahd") {
    const durS = resolveDurationS();
    let curBeatOffset = 0;
    const resolveSpan = (keyS, keyBeats, keyFrac) => {
      if (ev[keyS] !== void 0) {
        const s = reqNum(ev[keyS], `event.${keyS}`);
        if (s < 0) throw new Error(`Invalid negative event.${keyS}: ${s}`);
        return { sec: s, hasExplicit: true };
      }
      if (ev[keyBeats] !== void 0) {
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
          sec = nb * (60 / bg.bpm);
        }
        curBeatOffset += nb;
        return { sec, hasExplicit: true };
      }
      if (ev[keyFrac] !== void 0) {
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
      if (attS === null) attS = 0;
      if (decS === null) decS = 0;
      if (!rHold.hasExplicit && ev.dur_beats !== void 0 && ev.decay_beats !== void 0 && startPt.musicalPos) {
        const dbTot = reqNum(ev.dur_beats, "event.dur_beats");
        const decB = reqNum(ev.decay_beats, "event.decay_beats");
        const holdStartFrac = startPt.musicalPos.beatFrac + Math.max(0, dbTot - decB);
        decS = beatsToFrames(bg, startPt.musicalPos.bar1b, startPt.musicalPos.beat1b, decB, holdStartFrac) / bg.fps;
      }
      if (holdS === null) {
        holdS = durS !== null ? Math.max(0, durS - attS - decS) : 0;
      }
    }
    const totalEnvS = attS + holdS + decS;
    if (totalEnvS <= 0) throw new Error(`AHD event for "${ev.key}" resolved to zero duration`);
    const base = ev.base !== void 0 ? reqNum(ev.base, "event.base") : 0;
    const peak = ev.peak !== void 0 ? reqNum(ev.peak, "event.peak") : 1;
    const onS = startPt.timeS;
    const endS = onS + totalEnvS;
    const sampleT = /* @__PURE__ */ new Set([onS, onS + attS, onS + attS + holdS, endS]);
    const steps = Math.max(4, Math.min(240, Math.ceil(totalEnvS * Math.max(sampleFps, bgFps, 24))));
    for (let i = 0; i <= steps; i++) {
      sampleT.add(onS + totalEnvS * i / steps);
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
function compileMusicalAutomate(rawAuto, opts = {}) {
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
  const discreteKeys = opts.discreteKeys instanceof Set ? opts.discreteKeys : /* @__PURE__ */ new Set();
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
        modulatorRouteCount: 0
      }
    };
  }
  const ctx = { bg, sections, modulators, vocalTimings, bgFps, modFps, sampleFps, frameAnchorFps, timeOffsetS };
  const byKey = /* @__PURE__ */ new Map();
  for (const [k, v] of Object.entries(rawAuto)) {
    if (AUTOMATE_META_KEYS.has(k)) continue;
    byKey.set(k, [{ pts: v, base: Array.isArray(v) && v.length ? Number(v[0][1]) || 0 : 0, combine: "override" }]);
  }
  const flushTimes = [];
  if (rawAuto.__flush !== void 0) {
    const arr = Array.isArray(rawAuto.__flush) ? rawAuto.__flush : [];
    for (const item of arr) {
      if (typeof item === "number") flushTimes.push(item);
      else if (Array.isArray(item) && item.length === 2 && Number(item[1]) > 0) flushTimes.push(Number(item[0]));
    }
  }
  const secFlushes = Array.isArray(rawAuto.__flush_sections) ? rawAuto.__flush_sections : [];
  for (const secSpec of secFlushes) {
    if (!bg || !sections) throw new Error("__flush_sections requires both beat_grid and sections");
    const anchor = typeof secSpec === "string" ? { section: secSpec, delta_bars: 0, beat: 1, beat_frac: 0 } : { section: secSpec.section, delta_bars: secSpec.delta_bars || 0, beat: secSpec.beat || 1, beat_frac: secSpec.beat_frac || 0 };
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
  if (flushTimes.length > 0 || rawAuto.__flush !== void 0) {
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
      bpm: bg ? bg.bpm : modulators ? modulators.bpm || null : null,
      fps: sampleFps,
      beatGridFps: bg ? bg.fps : null,
      modulatorFps: modulators ? modFps : null,
      totalFrames: bg ? bg.totalFrames : modulators ? modulators.total_frames || null : null,
      sectionFlushes: secFlushes.length,
      anchorFlushes: ancFlushes.length,
      eventCount: events.length,
      modulatorRouteCount: routes.length
    }
  };
}

// src/interchange/index.js
var FORMAT = {
  patch: 5,
  perf: 2,
  api: 1,
  module: 1
};
var BENDR_INTERCHANGE = {
  FORMAT,
  CHANNELS,
  clone,
  GRADE_NEUTRAL,
  GRADE_CORRECT,
  GRADE_DAMAGE,
  PAL_METHODS,
  DITHER_KINDS,
  SWAP_ORDERS,
  ISO_CHANNELS,
  DEFAULT_RESTRICT,
  hexToRgb,
  rgbToHex,
  oklabToRgb,
  spotRgb,
  sortedPalette,
  paletteString,
  paletteFrom,
  gradeUniforms,
  gradeIsNeutral,
  GUARD_MODES,
  GUARD_EDGES,
  GUARD_EDGE_MODE,
  GUARD_FEATURES,
  GUARD_BY_ID,
  guardDefault,
  guardNormalize,
  guardAllowed,
  guardEdgeMode,
  covers,
  overscan,
  clampCover,
  guardChannel,
  guardMaster,
  guardString,
  guardParse,
  BENDS,
  SWITCHES,
  parseKey,
  takeVersion,
  takeNormalize,
  takeLength,
  takeIndex,
  takeSample,
  takeCursor,
  takeKeys,
  takeDiff,
  takeLane,
  takeSetLane,
  takeClearKey,
  takeRestoreKey,
  takeOverdub,
  takeSlice,
  SOURCE_KINDS,
  sourceNormalize,
  sourceKey,
  HASH_FULL_LIMIT,
  HASH_SLICE,
  contentHash,
  mediaKindOf,
  mediaRefNormalize,
  isPatch,
  patchMedia,
  describePatch,
  AUTOMATE_META_KEYS,
  MUSICAL_AUTOMATE_TRIGGER_KEYS,
  roundHalfToEven,
  beatGridFromDict,
  resolveMusicalFrame,
  frameToMusicalPos,
  indexSections,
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
  compileMusicalAutomate
};
var index_default = BENDR_INTERCHANGE;
export {
  BENDR_INTERCHANGE,
  FORMAT,
  index_default as default
};
