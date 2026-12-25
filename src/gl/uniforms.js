/* Cached uniform parameter binding and fullscreen triangle draw helper. */
import { PLIST } from "../core/params.js";
import { state } from "../core/state.js";
import { getGL, U } from "./context.js";

export function paramTable(pr) {
  if (pr.ptab) return pr.ptab;
  const t = [];
  for (const p of PLIST) {
    const loc = U(pr, "u_" + p.id);
    if (loc) t.push({ loc, id: p.id, master: p.master });
  }
  pr.ptab = t;
  return t;
}

export function setParamUniforms(pr, ch) {
  const gl = getGL();
  const cc = state.chanCur[ch || "A"];
  const t = pr.ptab || paramTable(pr);
  for (let i = 0; i < t.length; i++) {
    const e = t[i];
    gl.uniform1f(e.loc, e.master ? state.mCur[e.id] : cc[e.id]);
  }
}

export function drawQuad() {
  getGL().drawArrays(getGL().TRIANGLES, 0, 3);
}
