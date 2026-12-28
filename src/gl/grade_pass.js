/* GRADE finishing pass & FRAME GUARD post-modulation enforcement. */
import BI from "../interchange/index.js";
import { CHANNELS, P } from "../core/params.js";
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { getCanvas, getGL, getPrograms, U } from "./context.js";
import { targets, makeRT, freeRT } from "./targets.js";
import { drawQuad } from "./uniforms.js";

export const GRADE_PAL_MAX = 32;
export const GRADE_PALETTES = [
  ["8-COLOUR HOME MICRO", ["#000000", "#0000d7", "#d70000", "#d700d7", "#00d700", "#00d7d7", "#d7d700", "#d7d7d7"]],
  ["4-TONE GREEN LCD", ["#0f380f", "#306230", "#8bac0f", "#9bbc0f"]],
  ["CYAN MAGENTA DUO", ["#000000", "#55ffff", "#ff55ff", "#ffffff"]],
  ["AMBER TERMINAL", ["#120800", "#5a2a00", "#c46a00", "#ffb000"]],
  ["SEPIA PRINT", ["#1b120b", "#4a3424", "#8a6a4a", "#d8c3a0", "#f4ead8"]],
  ["SODIUM NIGHT", ["#05040a", "#2a1a3a", "#8a3a1a", "#e07a1a", "#ffd27a"]],
  ["RISO PINK BLUE", ["#1a1a3a", "#0078bf", "#ff48b0", "#f4f0e6"]],
  ["THERMAL", ["#000010", "#3a0a6a", "#b0105a", "#f05a10", "#ffd030", "#ffffe0"]],
];

let gradeTex = null, gradeW = 0, gradeH = 0;
const gradePalBuf = new Float32Array(96);

export function guardFor(ch) {
  return state.frameGuardCh[ch] || state.frameGuard;
}

export function guardActive() {
  if (state.frameGuard.mode !== "free") return true;
  for (const ch of CHANNELS) {
    if (state.frameGuardCh[ch] && state.frameGuardCh[ch].mode !== "free") return true;
  }
  return false;
}

export function guardEdgeFor(ch) {
  if (state.secBypass.guard) return state.switches.edgeMode;
  const s = guardFor(ch);
  return s.mode === "free" ? state.switches.edgeMode : BI.guardEdgeMode(s);
}

const GUARD_CH_IDS = (() => {
  const ids = new Set(["srcRot", "srcZoom", "srcX", "srcY", "shake"]);
  for (const f of BI.GUARD_FEATURES) if (f.ch) for (const k in f.ch) ids.add(k);
  return [...ids].filter((id) => P[id] && !P[id].master);
})();

const GUARD_M_IDS = (() => {
  const ids = new Set(["lensDist"]);
  for (const f of BI.GUARD_FEATURES) if (f.m) for (const k in f.m) ids.add(k);
  return [...ids].filter((id) => P[id] && P[id].master);
})();

function guardLim(id, v) {
  const p = P[id];
  return p ? Math.min(p.max, Math.max(p.min, v)) : v;
}

export function guardApplyParams(curTouched) {
  if (!guardActive()) return;
  const rAsp = state.procW / state.procH;
  const SRC = hooks.getSources();
  for (const ch of CHANNELS) {
    const s = guardFor(ch);
    if (s.mode === "free") continue;
    const cc = state.chanCur[ch], before = {};
    for (const id of GUARD_CH_IDS) before[id] = cc[id];
    const S = SRC && SRC[ch];
    const asp = (S && S.aspect > 0) ? S.aspect / rAsp : 1;
    BI.guardChannel(cc, s, asp, guardLim);
    if (curTouched) {
      for (const id of GUARD_CH_IDS) if (cc[id] !== before[id]) curTouched.add(ch + ":" + id);
    }
  }
  if (state.frameGuard.mode !== "free") {
    const before = {};
    for (const id of GUARD_M_IDS) before[id] = state.mCur[id];
    BI.guardMaster(state.mCur, state.frameGuard);
    if (curTouched) {
      for (const id of GUARD_M_IDS) if (state.mCur[id] !== before[id]) curTouched.add("M:" + id);
    }
  }
}

export function gradeNow() {
  return BI.gradeUniforms((id) => state.mCur[id], state.gradePalette, state.gradeHuePhase);
}

export function gradeAdvance(dt) {
  const cyc = state.mCur.gradeCycle || 0;
  if (cyc === 0) return;
  state.gradeHuePhase += dt * cyc * Math.max(0, Math.min(1, state.mCur.gradeMix)) * (state.bpm / 60) / 32;
  state.gradeHuePhase -= Math.floor(state.gradeHuePhase);
}

export function gradePass(dt, srcRT16 = null) {
  gradeAdvance(dt);
  const f = gradeNow();
  state.gradeLast = f;
  if (!f || state.ctxLost) return srcRT16;
  const gl = getGL();
  const canvas = getCanvas();
  const w = srcRT16 ? srcRT16.w : canvas.width;
  const h = srcRT16 ? srcRT16.h : canvas.height;
  let outRT = null;
  if (srcRT16) {
    if (targets.gradeOut16 && (targets.gradeOut16.w !== w || targets.gradeOut16.h !== h)) {
      freeRT(targets.gradeOut16);
      targets.gradeOut16 = null;
    }
    if (!targets.gradeOut16) targets.gradeOut16 = makeRT(w, h, true);
    outRT = targets.gradeOut16;
    if (!outRT) return srcRT16;
    gl.bindFramebuffer(gl.FRAMEBUFFER, outRT.fbo);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcRT16.tex);
  } else {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
    if (!gradeTex || gradeW !== w || gradeH !== h) {
      if (gradeTex) gl.deleteTexture(gradeTex);
      gradeTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, gradeTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, w, h, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gradeW = w;
      gradeH = h;
    } else {
      gl.bindTexture(gl.TEXTURE_2D, gradeTex);
    }
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);
  }
  const blend = gl.isEnabled(gl.BLEND);
  if (blend) gl.disable(gl.BLEND);
  gl.viewport(0, 0, w, h);
  const pr = getPrograms().GRADE;
  gl.useProgram(pr.prog);
  gl.uniform2f(U(pr, "u_res"), w, h);
  gl.uniform1i(U(pr, "u_src"), 0);
  gl.uniform1f(U(pr, "u_exposure"), f.exposure);
  gl.uniform3f(U(pr, "u_gain"), f.gain[0], f.gain[1], f.gain[2]);
  gl.uniform1f(U(pr, "u_black"), f.black);
  gl.uniform1f(U(pr, "u_white"), f.white);
  gl.uniform1f(U(pr, "u_contrast"), f.contrast);
  gl.uniform1f(U(pr, "u_bright"), f.bright);
  gl.uniform1f(U(pr, "u_gamma"), f.gamma);
  gl.uniform1f(U(pr, "u_sat"), f.sat);
  gl.uniform1f(U(pr, "u_vib"), f.vib);
  gl.uniform1f(U(pr, "u_hue"), f.hue);
  gl.uniform1f(U(pr, "u_swap"), f.swap);
  gl.uniform1f(U(pr, "u_swapAmt"), f.swapAmt);
  gl.uniform1f(U(pr, "u_iso"), f.iso);
  gl.uniform1f(U(pr, "u_isoAmt"), f.isoAmt);
  gl.uniform1f(U(pr, "u_falseCol"), f.falseCol);
  gl.uniform1f(U(pr, "u_thresh"), f.thresh);
  gl.uniform3f(U(pr, "u_spot"), f.spot[0], f.spot[1], f.spot[2]);
  gl.uniform1f(U(pr, "u_gradMap"), f.gradMap);
  gl.uniform1f(U(pr, "u_palMethod"), f.palMethod);
  gl.uniform1f(U(pr, "u_palAmt"), f.palAmt);
  gl.uniform1f(U(pr, "u_palSmooth"), f.palSmooth);
  gl.uniform1f(U(pr, "u_ditherKind"), f.ditherKind);
  gl.uniform1f(U(pr, "u_ditherAmt"), f.ditherAmt);
  gl.uniform1f(U(pr, "u_palN"), f.palN);
  gl.uniform1f(U(pr, "u_linearHdr"), state.workingSpace === "linear16f" ? 1 : 0);
  gl.uniform1f(U(pr, "u_linearOdt"), state.linearOdt ? 1 : 0);
  gradePalBuf.fill(0);
  for (let i = 0; i < Math.min(96, f.pal.length); i++) gradePalBuf[i] = f.pal[i];
  gl.uniform3fv(U(pr, "u_pal[0]"), gradePalBuf);
  drawQuad();
  if (blend) gl.enable(gl.BLEND);
  return outRT;
}

export function gradeGuardState() {
  const ch = {};
  for (const c of CHANNELS) if (state.frameGuardCh[c]) ch[c] = BI.clone(state.frameGuardCh[c]);
  return {
    gradePalette: state.gradePalette.slice(),
    frameGuard: Object.assign(BI.clone(state.frameGuard), Object.keys(ch).length ? { chan: ch } : {}),
  };
}

export function setGradePalette(list) {
  state.gradePalette = BI.paletteFrom(list || [])
    .map((h) => (h.length === 4 ? "#" + h[1] + h[1] + h[2] + h[2] + h[3] + h[3] : h))
    .slice(0, GRADE_PAL_MAX);
  hooks.refreshGradeUI();
}

export function setFrameGuard(s) {
  const n = BI.guardNormalize(s);
  state.frameGuard = n;
  for (const c of CHANNELS) delete state.frameGuardCh[c];
  if (s && s.chan) {
    for (const c of CHANNELS) if (s.chan[c]) state.frameGuardCh[c] = BI.guardNormalize(s.chan[c]);
  }
  hooks.refreshGuardUI();
}

export function setFrameGuardChannel(ch, s) {
  if (!s) delete state.frameGuardCh[ch];
  else state.frameGuardCh[ch] = BI.guardNormalize(s);
  hooks.refreshGuardUI();
}

export function resetGradeGuard() {
  state.gradePalette = [];
  state.gradeHuePhase = 0;
  state.frameGuard = BI.guardDefault("free");
  for (const c of CHANNELS) delete state.frameGuardCh[c];
  hooks.refreshGradeUI();
  hooks.refreshGuardUI();
}

export function applyGradeGuardState(st) {
  if (!st) return;
  if (st.gradePalette !== undefined) setGradePalette(st.gradePalette);
  if (st.frameGuard !== undefined) setFrameGuard(st.frameGuard);
}

export function rollGrade(morphOverride) {
  const r = Math.random, pick = (a) => a[Math.floor(r() * a.length)];
  const v = {};
  for (const id in BI.GRADE_NEUTRAL) v[id] = BI.GRADE_NEUTRAL[id];
  v.gradeExposure = (r() * 2 - 1) * 0.5;
  v.gradeBlack = (r() * 2 - 1) * 0.06;
  v.gradeWhite = 1 + (r() * 2 - 1) * 0.12;
  v.gradeContrast = 0.85 + r() * 0.6;
  v.gradeGamma = 0.8 + r() * 0.45;
  v.gradeSat = r() < 0.15 ? r() * 0.3 : 0.6 + r() * 1.1;
  v.gradeVib = (r() * 2 - 1) * 0.5;
  v.gradeWarmth = (r() * 2 - 1) * 0.45;
  v.gradeTint = (r() * 2 - 1) * 0.25;
  if (r() < 0.35) v.gradeHue = (r() * 2 - 1) * 0.5;
  const creative = Math.floor(r() * 3);
  const procs = ["swap", "iso", "false", "thresh", "grad", "pal", "dither"];
  for (let i = 0; i < creative; i++) {
    const p = pick(procs);
    if (p === "swap") { v.gradeSwapOrder = 1 + Math.floor(r() * 5); v.gradeSwap = 0.4 + r() * 0.6; }
    if (p === "iso") { v.gradeIsoCh = Math.floor(r() * 3); v.gradeIso = 0.3 + r() * 0.7; }
    if (p === "false") v.gradeFalse = 0.3 + r() * 0.7;
    if (p === "thresh") { v.gradeThresh = 0.5 + r() * 0.5; v.gradeSpot = r(); }
    if (p === "grad") { v.gradeGradMap = 0.4 + r() * 0.6; v.gradeSpot = r(); }
    if (p === "pal") {
      v.gradePal = 0.4 + r() * 0.6;
      v.gradePalMethod = 1 + Math.floor(r() * 5);
      v.gradePalSmooth = r() < 0.5 ? 0 : 1;
      if (!state.gradePalette.length) setGradePalette(pick(GRADE_PALETTES)[1]);
    }
    if (p === "dither") { v.gradeDither = 0.3 + r() * 0.7; v.gradeDitherKind = Math.floor(r() * 4); }
  }
  for (const id in v) {
    if (P[id]) {
      v[id] = Math.min(P[id].max, Math.max(P[id].min, v[id]));
      state.mBase[id] = v[id];
      if (morphOverride) morphOverride.add("M:" + id);
    }
  }
}
