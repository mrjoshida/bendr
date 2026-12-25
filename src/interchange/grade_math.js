/* Pure grade colour math shared by BENDR and bendr-interchange.mjs. */

export const clamp01 = (v) => Math.max(0, Math.min(1, v));
export const num = (v, d) => (typeof v === "number" && isFinite(v)) ? v : d;
export function clone(o) {
  return o === undefined ? undefined : JSON.parse(JSON.stringify(o));
}

export const GRADE_NEUTRAL = {
  gradeMix: 1, gradeExposure: 0, gradeBlack: 0, gradeWhite: 1, gradeContrast: 1, gradeBright: 0,
  gradeGamma: 1, gradeSat: 1, gradeVib: 0, gradeHue: 0, gradeR: 1, gradeG: 1, gradeB: 1,
  gradeWarmth: 0, gradeTint: 0, gradeCycle: 0,
  gradeSwap: 0, gradeSwapOrder: 1, gradeIso: 0, gradeIsoCh: 0, gradeFalse: 0, gradeThresh: 0,
  gradeSpot: 0, gradeGradMap: 0, gradeRestrict: 0, gradeDither: 0, gradeDitherKind: 1,
  gradePal: 0, gradePalMethod: 1, gradePalSmooth: 1,
};

export const GRADE_CORRECT = [
  "gradeExposure", "gradeBlack", "gradeWhite", "gradeContrast", "gradeBright",
  "gradeGamma", "gradeSat", "gradeVib", "gradeHue", "gradeR", "gradeG", "gradeB", "gradeWarmth", "gradeTint",
];
export const GRADE_DAMAGE = [
  "gradeSwap", "gradeIso", "gradeFalse", "gradeThresh", "gradeGradMap",
  "gradeRestrict", "gradeDither", "gradePal",
];
export const PAL_METHODS = ["NONE", "GUIDE", "MAP", "RESTRICT", "DITHER", "TINT"];
export const DITHER_KINDS = ["BAYER 2", "BAYER 4", "BAYER 8", "NOISE"];
export const SWAP_ORDERS = ["RGB", "RBG", "GRB", "GBR", "BRG", "BGR"];
export const ISO_CHANNELS = ["RED", "GREEN", "BLUE"];
export const DEFAULT_RESTRICT = ["#000000", "#ffffff", "#ff0055", "#00e0ff", "#ffe600", "#2b00ff", "#00c853", "#ff7a00"];

export function hexToRgb(h) {
  const s = String(h || "").replace("#", "");
  const n = parseInt(s.length === 3 ? s.split("").map((c) => c + c).join("") : s.slice(0, 6), 16);
  if (!isFinite(n)) return [0, 0, 0];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex(c) {
  return "#" + c.map((v) => Math.round(clamp01(v) * 255).toString(16).padStart(2, "0")).join("");
}

export function oklabToRgb(lab) {
  const L = lab[0], a = lab[1], b = lab[2];
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
  return lin.map((v) => {
    const c = Math.max(0, Math.min(1, v));
    return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  });
}

export function spotRgb(h) {
  const a = h * 2 * Math.PI;
  return oklabToRgb([0.72, 0.2 * Math.cos(a), 0.2 * Math.sin(a)]);
}

function lumaOf(c) {
  return c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
}

export function sortedPalette(cols) {
  return (cols || []).slice(0, 32).map(hexToRgb).sort((a, b) => lumaOf(a) - lumaOf(b));
}

export function paletteString(cols) {
  return (cols || []).map((c) => String(c).toLowerCase()).join(",");
}

export function paletteFrom(s) {
  if (Array.isArray(s)) {
    return s
      .filter((x) => /^#?[0-9a-f]{3,6}$/i.test(String(x)))
      .map((x) => (x[0] === "#" ? x : "#" + x).toLowerCase())
      .slice(0, 32);
  }
  if (typeof s !== "string" || !s) return [];
  return paletteFrom(s.split(/[\s,;]+/));
}

export function gradeIsNeutral(f) {
  const e = 1e-5;
  return Math.abs(f.exposure) < e && Math.abs(f.gain[0] - 1) < e && Math.abs(f.gain[1] - 1) < e && Math.abs(f.gain[2] - 1) < e &&
    Math.abs(f.black) < e && Math.abs(f.white - 1) < e && Math.abs(f.contrast - 1) < e && Math.abs(f.bright) < e &&
    Math.abs(f.gamma - 1) < e && Math.abs(f.sat - 1) < e && Math.abs(f.vib) < e && Math.abs(f.hue - Math.round(f.hue)) < e &&
    f.swapAmt < e && f.isoAmt < e && f.falseCol < e && f.thresh < e && f.gradMap < e &&
    (f.palMethod === 0 || f.palAmt < e) && f.ditherAmt < e;
}

export function gradeUniforms(g, pal, hueTurns) {
  const v = (id) => num(g(id), GRADE_NEUTRAL[id]);
  const a = clamp01(v("gradeMix"));
  if (a <= 0) return null;
  const c = (id) => { const n = GRADE_NEUTRAL[id]; return n + (v(id) - n) * a; };
  const d = (id) => Math.max(0, v(id)) * a;
  const warm = c("gradeWarmth"), tint = c("gradeTint");
  const gain = [
    c("gradeR") * (1 + 0.22 * warm) * (1 + 0.1 * tint),
    c("gradeG") * (1 - 0.2 * tint),
    c("gradeB") * (1 - 0.22 * warm) * (1 + 0.1 * tint),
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
    palN: sorted.length,
  };
  u.swapAmt = u.swap ? d("gradeSwap") : 0;
  return gradeIsNeutral(u) ? null : u;
}
