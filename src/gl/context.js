/* WebGL2 context, deferred shader/program compilation, and context-loss lifecycle.
   Zero DOM/WebGL side effects at module import time. */
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";

let _canvas = null;
let _gl = null;
let _floatRT = false;
let _maxTex = 4096;
let _programs = {};
const _pendingShaders = [];
const _pendingProgs = [];

export function getCanvas() { return _canvas; }
export function getGL() { return _gl; }
export function hasFloatRT() { return _floatRT; }
export function getMaxTex() { return _maxTex; }
export function getPrograms() { return _programs; }

export function U(pr, name) {
  if (!(name in pr.loc)) pr.loc[name] = _gl.getUniformLocation(pr.prog, name);
  return pr.loc[name];
}

function queueShader(gl, type, src, filename) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  _pendingShaders.push({ s, src, filename });
  return s;
}

export function checkPrograms(gl = _gl) {
  for (const { s, filename } of _pendingShaders) {
    if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) continue;
    const log = gl.getShaderInfoLog(s) || "unknown shader error";
    const msg = `SHADER ERROR (${filename}):\n${log}`;
    console.error(msg);
    hooks.toast(`Shader error in ${filename} — see console`, true);
    _pendingShaders.length = 0;
    _pendingProgs.length = 0;
    throw new Error(msg);
  }
  _pendingShaders.length = 0;
  for (const { pr, label } of _pendingProgs) {
    if (gl.getProgramParameter(pr, gl.LINK_STATUS)) continue;
    const log = gl.getProgramInfoLog(pr) || "unknown link error";
    const msg = `LINK ERROR (${label}):\n${log}`;
    console.error(msg);
    hooks.toast(`Shader link error (${label}) — see console`, true);
    _pendingProgs.length = 0;
    throw new Error(msg);
  }
  _pendingProgs.length = 0;
}

export function makeProgram(vsSrc, fsSrc, label = "program", vsFile = "quad.vert.glsl", fsFile = "<frag>") {
  const gl = _gl;
  const p = gl.createProgram();
  gl.attachShader(p, queueShader(gl, gl.VERTEX_SHADER, vsSrc, vsFile));
  gl.attachShader(p, queueShader(gl, gl.FRAGMENT_SHADER, fsSrc, fsFile));
  gl.linkProgram(p);
  _pendingProgs.push({ pr: p, label });
  return { prog: p, loc: {} };
}

export function initGLContext(canvasEl, shaders) {
  _canvas = canvasEl;
  const gl = canvasEl.getContext("webgl2", {
    preserveDrawingBuffer: false,
    antialias: false,
    alpha: false,
    powerPreference: "high-performance",
  });
  if (!gl) {
    document.body.innerHTML = "<p style='padding:40px;font-family:monospace'>WebGL2 not available in this browser.</p>";
    return null;
  }
  _gl = gl;
  _floatRT = Boolean(gl.getExtension("EXT_color_buffer_float"));
  gl.getExtension("EXT_float_blend");
  _maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;

  const files = shaders.SHADER_FILES || {};
  const mp = (key) => makeProgram(shaders.VS, shaders[key], key, files.VS || "quad.vert.glsl", files[key] || key);
  _programs = {
    FB: mp("FS_FB"),
    SIG: mp("FS_SIG"),
    COL: mp("FS_COL"),
    CRT: mp("FS_CRT"),
    GLITCH: mp("FS_GLITCH"),
    FLOW: mp("FS_FLOW"),
    COPY: mp("FS_COPY"),
    MIX: mp("FS_MIX"),
    LAYER: mp("FS_LAYER"),
    TILE: mp("FS_TILE"),
    MULTI: mp("FS_MULTI"),
    GEN: mp("FS_GEN"),
    LAB: mp("FS_LAB"),
    SCAN: makeProgram(shaders.VS_SCAN, shaders.FS_SCAN, "SCAN", files.VS_SCAN || "scan.vert.glsl", files.FS_SCAN || "scan.frag.glsl"),
    PHOS: mp("FS_PHOS"),
    FIELD: mp("FS_FIELD"),
    DCT: mp("FS_DCT"),
    TDISP: mp("FS_TDISP"),
    GRADE: mp("FS_GRADE"),
    UNPACK16: mp("FS_UNPACK16"),
    UNPACK_F32P: mp("FS_UNPACK_F32P"),
    GAUSS1D: mp("FS_GAUSS1D"),
    FILM_LIN_HDR: mp("FS_FILM_LIN_HDR"),
    FILM_MTF: mp("FS_FILM_MTF"),
    FILM_EXCITE: mp("FS_FILM_EXCITE"),
    FILM_GRAIN_GEN: mp("FS_FILM_GRAIN_GEN"),
    FILM_GRAIN_BLUR: mp("FS_FILM_GRAIN_BLUR"),
    FILM_FINAL: mp("FS_FILM_FINAL"),
    TAPE: mp("FS_TAPE"),
    DISC_PSF: mp("FS_DISC_PSF"),
    PSF_MIX: mp("FS_PSF_MIX"),
    LEAK: mp("FS_LEAK"),
    SHUTTER_ACC: mp("FS_SHUTTER_ACC"),
  };
  try {
    checkPrograms(gl);
  } catch (_) {
    _gl = null;
    return null;
  }

  canvasEl.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    state.ctxLost = true;
    hooks.toast("Graphics context lost \u2014 your patch is safe. Reload the page to carry on.", true);
  }, false);
  canvasEl.addEventListener("webglcontextrestored", () => {
    // Keep ctxLost latched: existing programs, FBOs, and textures are invalid until full reload/recycle.
    state.ctxLost = true;
    hooks.toast("Graphics context restored \u2014 reload the page to reinitialize graphics resources", true);
  }, false);

  return { gl, programs: _programs };
}
