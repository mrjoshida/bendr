/* Pure FRAME GUARD boundary & edge-fill math shared by BENDR and bendr-interchange.mjs. */

export const GUARD_MODES = ["free", "protected", "strict"];
export const GUARD_EDGES = ["overscan", "mirror", "wrap", "clamp", "black"];
export const GUARD_EDGE_MODE = { black: 0, overscan: 0, clamp: 0, mirror: 2, wrap: 1 };

export const GUARD_FEATURES = [
  { id: "perspective", label: "PERSPECTIVE", ch: { scanPersp: 0 }, protected: false, strict: false,
    tip: "The scan processor drawing its raster in perspective: the picture becomes a plane floating on black." },
  { id: "rasterPerspective", label: "RASTER PERSPECTIVE", ch: { scanTiltX: 0, scanTiltY: 0 }, protected: false, strict: false,
    tip: "Tilting the scan processor raster towards or away from the viewer." },
  { id: "scanTilt", label: "SCAN PROCESSOR TILT", ch: { scanSkew: 0, scanCurve: 0, scanWobAmt: 0, scanLissa: 0, scanCollapse: 0 }, protected: false, strict: false,
    tip: "Skew, S-curve, wobble, Lissajous and collapse of the scan processor raster, which pull its edges in. The line displacement itself stays." },
  { id: "frameRotation", label: "FRAME ROTATION", ch: { srcRot: 0 }, protected: true, strict: true, motion: true,
    tip: "Rotating the whole source frame. Rotation of the content inside the frame (kaleidoscope, feedback) is internal and always allowed." },
  { id: "frameSkew", label: "OUTER IMAGE SKEW", ch: { fbShearX: 0, fbShearY: 0 }, protected: true, strict: false,
    tip: "Feedback shear applied to the whole frame when it pulls the picture off its edges." },
  { id: "framePosition", label: "FRAME POSITION", ch: { srcX: 0, srcY: 0 }, protected: true, strict: true, motion: true,
    tip: "Moving the source frame, including footage framing offsets." },
  { id: "frameZoomOut", label: "FRAME ZOOM-OUT", protected: false, strict: false,
    tip: "Shrinking the source frame below full size, which shows blanking round it." },
  { id: "crtCurvature", label: "CRT CURVATURE", m: { curvature: 0, hvSag: 0 }, protected: false, strict: false,
    tip: "Barrel curvature of the tube and high-voltage sag." },
  { id: "roundedCorners", label: "ROUNDED CORNERS", m: { cornerRound: 0 }, protected: false, strict: false,
    tip: "The rounded mask of the picture tube." },
  { id: "bezel", label: "BEZEL", m: { bezel: 0 }, protected: true, strict: false,
    tip: "The monitor bezel drawn round the picture." },
  { id: "glassReflections", label: "GLASS REFLECTIONS", m: { glassRefl: 0, lensSmudge: 0 }, protected: true, strict: false,
    tip: "Reflections and smudges on the glass in front of the picture." },
  { id: "letterbox", label: "LETTERBOXING", m: { letterbox: 0 }, protected: false, strict: false,
    tip: "Black bars top and bottom." },
  { id: "pillarbox", label: "PILLARBOXING", m: { pillarbox: 0 }, protected: false, strict: false,
    tip: "Black bars left and right." },
  { id: "vignette", label: "VIGNETTE", m: { vignette: 0 }, protected: true, strict: false,
    tip: "Darkening towards the edges." },
  { id: "gateWeave", label: "GATE WEAVE", m: { gateWeave: 0 }, protected: true, strict: true, motion: true,
    tip: "Film gate weave: the whole frame drifting in the projector." },
  { id: "lensDistortion", label: "LENS DISTORTION", m: { lensDist: 0 }, protected: false, strict: false,
    tip: "Barrel or pincushion distortion of the lens, which pulls the corners in." },
  { id: "edgeMasking", label: "EDGE MASKING", ch: { edgeDmg: 0 }, protected: true, strict: false,
    tip: "Tape edge damage that darkens the top and bottom of the frame." },
  { id: "displayFurniture", label: "OVERSCAN / DISPLAY FURNITURE", m: { safeArea: 0, osdShow: 0 }, protected: true, strict: false,
    tip: "Safe-area guides and the deck on-screen display drawn over the picture." },
  { id: "outerDisplacement", label: "OUTER FRAME DISPLACEMENT", protected: true, strict: true, motion: true,
    tip: "Shake: the whole frame jumping about." },
  { id: "rollingShutter", label: "ROLLING SHUTTER SKEW", m: { rollShutter: 0 }, protected: false, strict: false,
    tip: "Rows of the whole frame sliding sideways." },
];

export const GUARD_BY_ID = {};
for (const f of GUARD_FEATURES) GUARD_BY_ID[f.id] = f;

export function guardDefault(mode) {
  mode = GUARD_MODES.indexOf(mode) >= 0 ? mode : "free";
  return { mode, allow: {}, edge: mode === "free" ? "black" : "overscan" };
}

export function guardNormalize(s) {
  if (!s || typeof s !== "object") return guardDefault("free");
  const out = guardDefault(GUARD_MODES.indexOf(s.mode) >= 0 ? s.mode : "free");
  if (GUARD_EDGES.indexOf(s.edge) >= 0) out.edge = s.edge;
  else if (GUARD_EDGES.indexOf(s.edgeFill) >= 0) out.edge = s.edgeFill;
  const al = s.allow || {};
  for (const k in al) if (GUARD_BY_ID[k] && typeof al[k] === "boolean") out.allow[k] = al[k];
  return out;
}

export function guardAllowed(s, f) {
  if (!s || s.mode === "free") return true;
  const v = s.allow && s.allow[f];
  if (typeof v === "boolean") return v;
  const d = GUARD_BY_ID[f];
  if (!d) return true;
  return s.mode === "strict" ? d.strict : d.protected;
}

export function guardEdgeMode(s) {
  return (!s || s.mode === "free") ? 0 : GUARD_EDGE_MODE[s.edge] || 0;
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

export function covers(c) {
  const n = coverNeed(c);
  return n.ex <= 0.5 + 1e-4 && n.ey <= 0.5 + 1e-4;
}

export function overscan(c) {
  const out = Object.assign({}, c);
  const a = c.rot * Math.PI;
  const k = 0.5 * (Math.abs(Math.cos(a)) + Math.abs(Math.sin(a)));
  const sh = 0.09 * Math.max(0, c.shake);
  const fx = c.aspect < 1 ? 1 / c.aspect : 1;
  const fy = c.aspect > 1 ? c.aspect : 1;
  const room = (f) => 0.5 / f;
  const lim = (o, f) => { const mx = Math.max(0, (room(f) * 0.7 - sh) / 1.5); return Math.max(-mx, Math.min(mx, o)); };
  out.x = lim(c.x, fx);
  out.y = lim(c.y, fy);
  const need = Math.max(
    k / Math.max(1e-3, room(fx) - Math.abs(out.x) * 1.5 - sh),
    k / Math.max(1e-3, room(fy) - Math.abs(out.y) * 1.5 - sh)
  );
  out.zoom = Math.min(1, Math.max(c.zoom, Math.log(need) / Math.log(8)));
  return out;
}

export function clampCover(c) {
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

export function guardChannel(p, s, aspect, lim) {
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

export function guardMaster(m, s) {
  if (!s || s.mode === "free") return;
  for (const f of GUARD_FEATURES) {
    if (!f.m || guardAllowed(s, f.id)) continue;
    for (const k in f.m) m[k] = f.m[k];
  }
  if (!guardAllowed(s, "lensDistortion") && (m.lensDist || 0) !== 0) m.lensDist = 0;
}

export function guardString(s) {
  if (!s) return "";
  const al = Object.keys(s.allow || {}).sort().map((k) => k + (s.allow[k] ? "+" : "-")).join(",");
  return s.mode + "/" + s.edge + (al ? "/" + al : "");
}

export function guardParse(str) {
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
