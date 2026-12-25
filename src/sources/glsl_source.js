/* Per-channel live GLSL fragment shader source compiler & dock editor. */
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { getGL } from "../gl/context.js";

export const GLSL_DEFAULT =
  "// the channel is a fragment shader now.\n" +
  "// paste an image pass here and press COMPILE.\n" +
  "void mainImage(out vec4 O, in vec2 fragCoord){\n" +
  "  vec2 uv = fragCoord/iResolution.xy;\n" +
  "  vec3 c = 0.5 + 0.5*cos(iTime + uv.xyx*4.0 + vec3(0,2,4));\n" +
  "  c *= 0.6 + 0.4*sin(iTime*0.7 + length(uv-0.5)*24.0);\n" +
  "  O = vec4(c, 1.0);\n" +
  "}\n";

const GLSL_HEAD =
  "#version 300 es\n" +
  "precision highp float;\n" +
  "precision highp int;\n" +
  "out vec4 bendr_O;\n" +
  "uniform vec3 iResolution;\n" +
  "uniform float iTime, iTimeDelta, iFrameRate, iSampleRate;\n" +
  "uniform int iFrame;\n" +
  "uniform vec4 iMouse, iDate;\n" +
  "uniform sampler2D iChannel0, iChannel1, iChannel2, iChannel3;\n" +
  "uniform vec3 iChannelResolution[4];\n" +
  "uniform float iChannelTime[4];\n" +
  "#define texture2D texture\n" +
  "#define textureCube texture\n" +
  "#define iGlobalTime iTime\n" +
  "#line 1\n";

const GLSL_TAIL =
  "\nvoid main(){\n" +
  "  vec4 c = vec4(0.0,0.0,0.0,1.0);\n" +
  "  mainImage(c, gl_FragCoord.xy);\n" +
  "  bendr_O = vec4(c.rgb, 1.0);\n" +
  "}\n";

export const GLSL_FEEDS = [
  ["none", "NONE (BLACK)"], ["A", "CH A"], ["B", "CH B"], ["C", "CH C"], ["D", "CH D"],
  ["BUS1", "BUS 1"], ["BUS2", "BUS 2"], ["PGM", "PROGRAMME"], ["self", "THIS CHANNEL, LAST FRAME"],
];

let _vsSrc = "#version 300 es\nconst vec2 P[3]=vec2[3](vec2(-1,-1),vec2(3,-1),vec2(-1,3));\nvoid main(){gl_Position=vec4(P[gl_VertexID],0,1);}\n";

export function setGlslVertexShader(vsSrc) {
  if (vsSrc) _vsSrc = vsSrc;
}

export function glslWrap(body) {
  body = String(body || "").replace(/^\s*#version[^\n]*\n/, "");
  return GLSL_HEAD + body + GLSL_TAIL;
}

export function glslCompile(ch, body) {
  ch = ch || state.activeChan;
  const gl = getGL();
  const SRC = hooks.getSources();
  const src = glslWrap(body);
  const vs = gl.createShader(gl.VERTEX_SHADER);
  gl.shaderSource(vs, _vsSrc);
  gl.compileShader(vs);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(fs, src);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(fs) || "compile failed";
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return { ok: false, log };
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || "link failed";
    gl.deleteProgram(prog);
    return { ok: false, log };
  }
  const S = SRC[ch];
  if (S.glslProg && S.glslProg.prog) { try { gl.deleteProgram(S.glslProg.prog); } catch (_) {} }
  S.glslProg = { prog, loc: {} };
  S.glsl = body;
  S.glslErr = "";
  S.glslFrame = 0;
  return { ok: true, log: "" };
}

export function glslProgOf(ch) {
  const SRC = hooks.getSources();
  const S = SRC[ch];
  if (S.glslProg) return S.glslProg;
  if (S.glslErr) return null;
  const r = glslCompile(ch, S.glsl || GLSL_DEFAULT);
  if (!r.ok) { S.glslErr = r.log; return null; }
  return S.glslProg;
}

export function buildGlslDock() {
  const SRC = hooks.getSources();
  for (const id of ["glslCh0", "glslCh2"]) {
    const sel = document.getElementById(id);
    if (!sel) continue;
    sel.innerHTML = "";
    for (const [v, n] of GLSL_FEEDS) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = n;
      sel.appendChild(o);
    }
    sel.onchange = () => { SRC[state.activeChan][id === "glslCh0" ? "glslF0" : "glslF2"] = sel.value; };
  }
  const body = document.getElementById("glslBody");
  const log = document.getElementById("glslLog");
  const btn = document.getElementById("glslCompile");
  const rev = document.getElementById("glslRevert");
  if (btn) {
    btn.onclick = () => {
      const r = glslCompile(state.activeChan, body.value);
      if (r.ok) {
        log.className = "ok";
        log.textContent = "compiled ok \u00b7 running on channel " + state.activeChan;
        const dirty = document.getElementById("glslDirty");
        if (dirty) dirty.style.display = "none";
        SRC[state.activeChan].glslErr = "";
        hooks.toast("Shader compiled onto channel " + state.activeChan);
      } else {
        log.className = "";
        log.textContent = r.log.trim();
        SRC[state.activeChan].glslErr = r.log;
      }
    };
  }
  if (rev) rev.onclick = () => { body.value = SRC[state.activeChan].glsl || GLSL_DEFAULT; log.textContent = ""; log.className = ""; };
  if (body) {
    body.addEventListener("paste", () => {
      setTimeout(() => { if (SRC[state.activeChan].mode === "glsl" && btn) btn.click(); }, 30);
    });
    body.addEventListener("blur", () => {
      if (SRC[state.activeChan].mode !== "glsl") return;
      if (body.value !== (SRC[state.activeChan].glsl || "") && btn) btn.click();
    });
    body.addEventListener("input", () => {
      const d = document.getElementById("glslDirty");
      if (d) d.style.display = (body.value !== (SRC[state.activeChan].glsl || "")) ? "inline" : "none";
    });
    body.addEventListener("keydown", (e) => {
      if (e.key === "Tab") {
        e.preventDefault();
        const a = body.selectionStart, b = body.selectionEnd;
        body.value = body.value.slice(0, a) + "  " + body.value.slice(b);
        body.selectionStart = body.selectionEnd = a + 2;
      }
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (btn) btn.click(); }
      e.stopPropagation();
    });
  }
}

export function syncGlslEditor() {
  const SRC = hooks.getSources();
  if (!SRC) return;
  const S = SRC[state.activeChan];
  const d = document.getElementById("glsldock");
  if (!d) return;
  const off = S.mode !== "glsl";
  d.classList.toggle("notext", off);
  const ns = document.getElementById("glslNeedsSrc");
  if (ns) ns.style.display = off ? "block" : "none";
  const body = document.getElementById("glslBody");
  if (body && document.activeElement !== body) body.value = S.glsl || GLSL_DEFAULT;
  const c0 = document.getElementById("glslCh0"), c2 = document.getElementById("glslCh2");
  if (c0) c0.value = S.glslF0 || "none";
  if (c2) c2.value = S.glslF2 || "none";
  const note = document.getElementById("glslNote");
  if (note) note.textContent = "CHANNEL " + state.activeChan;
  const log = document.getElementById("glslLog");
  if (log && S.glslErr) { log.className = ""; log.textContent = S.glslErr.trim(); }
}
