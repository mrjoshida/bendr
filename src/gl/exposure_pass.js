/* GPU light-leak pass (leakModel=1) backed by mediaphys/exposure.py seeded fields. */
import { getCur } from "../core/state.js";
import { getGL, getPrograms, hasFloatRT, U } from "./context.js";
import { makeRT, freeRT, registerTargetCleaner } from "./targets.js";
import { drawQuad } from "./uniforms.js";
import { getSyncSeed } from "./sync_model.js";
import { backsideFogRgb, frontsideFogRgb, edgeLeakField, perforationLeakField, transportStreak } from "./exposure_model.js";

let leakFieldTex = null;
let leakFieldKey = "";
let leakRT = null;
let leakOverrides = null;

export function setLeakOverrides(ov) {
  leakOverrides = ov ? { ...ov } : null;
  leakFieldKey = "";
}

export function freeExposureTargets() {
  const gl = getGL();
  if (leakFieldTex && gl) gl.deleteTexture(leakFieldTex);
  leakFieldTex = null;
  leakFieldKey = "";
  freeRT(leakRT);
  leakRT = null;
}
registerTargetCleaner(freeExposureTargets);

/**
 * Apply physical light leak in linear space onto `inTex` (w x h) and return `{ rt, tex }`.
 */
export function runLeakPass(inTex, w, h, now, { isLinear = false, outDelinearize = false } = {}) {
  const strength = getCur("lightLeak", "A") || 0;
  if (!(strength > 0.003) && !leakOverrides) return null;
  const effStrength = leakOverrides && leakOverrides.strength !== undefined ? Number(leakOverrides.strength) : strength;
  if (!(effStrength > 1e-6)) return null;

  const gl = getGL();
  const progs = getPrograms();
  const useFloat = hasFloatRT();
  if (!leakRT || leakRT.w !== w || leakRT.h !== h || leakRT.float16 !== useFloat) {
    freeRT(leakRT);
    leakRT = makeRT(w, h, useFloat);
  }
  if (!leakRT) return null;

  const side = leakOverrides && leakOverrides.side !== undefined ? leakOverrides.side : Math.round(getCur("leakSide", "A") || 0);
  const perfs = leakOverrides && leakOverrides.perfs !== undefined ? Number(leakOverrides.perfs) : (getCur("leakPerfs", "A") || 0);
  const basePhase = getCur("leakPhase", "A") || 0;
  const rollPhase = (leakOverrides && leakOverrides.rollPhase !== undefined)
    ? Number(leakOverrides.rollPhase)
    : (basePhase + (now - 100) * 0.15);
  const seed = (leakOverrides && leakOverrides.seed !== undefined)
    ? Number(leakOverrides.seed)
    : ((getSyncSeed() ?? 1) >>> 0);
  const penetration = (leakOverrides && leakOverrides.penetrationFrac !== undefined)
    ? Number(leakOverrides.penetrationFrac)
    : Math.min(0.50, 0.12 + 0.25 * effStrength);
  const travelFrac = (leakOverrides && leakOverrides.travelFrac !== undefined) ? Number(leakOverrides.travelFrac) : 0.0;
  const frontside = (leakOverrides && leakOverrides.frontside !== undefined)
    ? Boolean(leakOverrides.frontside)
    : ((getCur("leakHue", "A") || 0.05) >= 0.5);

  const maxDim = 256;
  const fScale = Math.max(w, h) > maxDim ? (maxDim / Math.max(w, h)) : 1.0;
  const fw = Math.max(1, Math.round(w * fScale));
  const fh = Math.max(1, Math.round(h * fScale));
  const downscaled = fw < w || fh < h;
  const f32Lin = downscaled ? Boolean(gl.getExtension("OES_texture_float_linear")) : false;
  const filter = downscaled ? gl.LINEAR : gl.NEAREST;
  const texMode = downscaled ? (f32Lin ? "r32f-lin" : "r8-lin") : "r32f-near";

  const key = `${fw}x${fh}|${texMode}|${side}|${perfs.toFixed(3)}|${rollPhase.toFixed(5)}|${penetration.toFixed(4)}|${travelFrac.toFixed(4)}|${seed}`;
  if (!leakFieldTex) {
    leakFieldTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, leakFieldTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    leakFieldKey = "";
  }
  if (key !== leakFieldKey) {
    let field = perfs > 0.5
      ? perforationLeakField(fh, fw, side, 4, 0.06, 0.09, penetration, rollPhase, seed)
      : edgeLeakField(fh, fw, side, penetration, rollPhase, seed);
    if (travelFrac > 0) field = transportStreak(field, fh, fw, travelFrac);
    gl.bindTexture(gl.TEXTURE_2D, leakFieldTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    if (!downscaled || f32Lin) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, fw, fh, 0, gl.RED, gl.FLOAT, field);
    } else {
      const u8 = new Uint8Array(field.length);
      for (let i = 0; i < field.length; i++) u8[i] = Math.max(0, Math.min(255, Math.round(field[i] * 255)));
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, fw, fh, 0, gl.RED, gl.UNSIGNED_BYTE, u8);
    }
    leakFieldKey = key;
  }

  const fog = (leakOverrides && leakOverrides.fogRgb)
    ? leakOverrides.fogRgb
    : (frontside ? frontsideFogRgb() : backsideFogRgb());

  const hadBlend = gl.isEnabled(gl.BLEND);
  if (hadBlend) gl.disable(gl.BLEND);
  const pr = progs.LEAK;
  gl.bindFramebuffer(gl.FRAMEBUFFER, leakRT.fbo);
  gl.viewport(0, 0, w, h);
  gl.useProgram(pr.prog);
  gl.uniform2f(U(pr, "u_res"), w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, inTex);
  gl.uniform1i(U(pr, "u_tex"), 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, leakFieldTex);
  gl.uniform1i(U(pr, "u_leakTex"), 1);
  gl.uniform3f(U(pr, "u_fogRgb"), fog[0], fog[1], fog[2]);
  gl.uniform1f(U(pr, "u_strength"), effStrength);
  gl.uniform1f(U(pr, "u_linearize"), isLinear ? 0 : 1);
  gl.uniform1f(U(pr, "u_delinearize"), outDelinearize ? 1 : 0);
  drawQuad();
  if (hadBlend) gl.enable(gl.BLEND);
  return leakRT;
}
