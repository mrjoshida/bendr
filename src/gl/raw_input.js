/* Per-channel binary raw frame ingestion for headless ffmpeg piping (RGBA8, GPU-unpacked RGBA16UI, direct HALF_FLOAT RGBA16F, and planar gbrapf32le -> RGBA16F). */
import { CHANNELS } from "../core/params.js";
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { getGL, getPrograms, hasFloatRT, U } from "./context.js";
import { targets, makeRT, freeRT } from "./targets.js";
import { drawQuad } from "./uniforms.js";

const rawSlots = {};
for (const ch of CHANNELS) {
  rawSlots[ch] = {
    w: 0, h: 0, is16: false, isLinear: false, format: "rgba8", active: false,
    u16Tex: null, f16Tex: null, f32Planes: null, f16RT: null, down8: null,
  };
}

function toBytesView(data) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new Error("uploadRawFrame expects an ArrayBuffer or TypedArray");
}

function deleteSlotAuxTextures(gl, slot, keepFormat) {
  if (!gl) return;
  if (keepFormat !== "rgba16ui") {
    if (slot.u16Tex) { gl.deleteTexture(slot.u16Tex); slot.u16Tex = null; }
  }
  if (keepFormat !== "rgba16f") {
    if (slot.f16Tex) { gl.deleteTexture(slot.f16Tex); slot.f16Tex = null; }
  }
  if (keepFormat !== "gbrapf32le") {
    if (slot.f32Planes) {
      for (const t of slot.f32Planes) if (t) gl.deleteTexture(t);
      slot.f32Planes = null;
    }
  }
  if (keepFormat !== "rgba16ui" && keepFormat !== "gbrapf32le") {
    if (slot.f16RT) { freeRT(slot.f16RT); slot.f16RT = null; }
  }
}

export function uploadRawFrame(ch, data, w, h, want16OrOpts = false) {
  const gl = getGL();
  const progs = getPrograms();
  if (!gl || !progs || !targets.srcTex[ch]) throw new Error("WebGL2 context not initialized");
  const slot = rawSlots[ch];
  if (!slot) throw new Error("Unknown channel: " + ch);
  if (!(w > 0 && h > 0)) throw new Error("Invalid raw frame dimensions: " + w + "x" + h);

  const opts = (typeof want16OrOpts === "object" && want16OrOpts !== null)
    ? want16OrOpts
    : { want16: Boolean(want16OrOpts) };
  const format = opts.format || (opts.want16 ? "rgba16ui" : "rgba8");

  const bytes = toBytesView(data);
  const bpp = (format === "gbrapf32le") ? 16 : ((format === "rgba16ui" || format === "rgba16f") ? 8 : 4);
  const expected = w * h * bpp;
  if (bytes.byteLength !== expected) {
    throw new Error(`Raw frame byte length mismatch on ${ch} (${format}): expected ${expected} (${w}x${h}x${bpp}), got ${bytes.byteLength}`);
  }

  gl.activeTexture(gl.TEXTURE0);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

  if (format === "gbrapf32le") {
    if (!hasFloatRT() || !progs.UNPACK_F32P) {
      throw new Error("WebGL EXT_color_buffer_float required for gbrapf32le HDR input");
    }
    const f32 = (bytes.byteOffset % 4 === 0)
      ? new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2)
      : new Float32Array(bytes.slice().buffer);
    const planeLen = w * h;
    const needAlloc = !slot.f32Planes || !slot.f16RT || slot.w !== w || slot.h !== h || slot.format !== "gbrapf32le";
    deleteSlotAuxTextures(gl, slot, "gbrapf32le");
    if (!slot.f32Planes) {
      slot.f32Planes = [];
      for (let p = 0; p < 4; p++) {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        slot.f32Planes.push(t);
      }
    }
    if (needAlloc) {
      const nextF16 = makeRT(w, h, true);
      if (!nextF16) throw new Error(`Failed to allocate RGBA16F input target ${w}x${h} on channel ${ch}`);
      freeRT(slot.f16RT);
      slot.f16RT = nextF16;
    }
    for (let p = 0; p < 4; p++) {
      const planeView = f32.subarray(p * planeLen, (p + 1) * planeLen);
      gl.bindTexture(gl.TEXTURE_2D, slot.f32Planes[p]);
      if (needAlloc) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, w, h, 0, gl.RED, gl.FLOAT, planeView);
      else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.FLOAT, planeView);
    }

    const hadBlend = gl.isEnabled(gl.BLEND);
    const hadScissor = gl.isEnabled(gl.SCISSOR_TEST);
    if (hadBlend) gl.disable(gl.BLEND);
    if (hadScissor) gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, slot.f16RT.fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(progs.UNPACK_F32P.prog);
    const uNames = ["u_planeG", "u_planeB", "u_planeR", "u_planeA"];
    for (let p = 0; p < 4; p++) {
      gl.activeTexture(gl.TEXTURE0 + p);
      gl.bindTexture(gl.TEXTURE_2D, slot.f32Planes[p]);
      gl.uniform1i(U(progs.UNPACK_F32P, uNames[p]), p);
    }
    drawQuad();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (hadBlend) gl.enable(gl.BLEND);
    if (hadScissor) gl.enable(gl.SCISSOR_TEST);

    slot.w = w;
    slot.h = h;
    slot.is16 = true;
    slot.isLinear = true;
    slot.format = "gbrapf32le";
    slot.active = true;
  } else if (format === "rgba16f") {
    if (!hasFloatRT()) {
      throw new Error("WebGL EXT_color_buffer_float required for rgba16f HDR input");
    }
    const u16 = (bytes.byteOffset % 2 === 0)
      ? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1)
      : new Uint16Array(bytes.slice().buffer);
    const needAlloc = !slot.f16Tex || slot.w !== w || slot.h !== h || slot.format !== "rgba16f";
    deleteSlotAuxTextures(gl, slot, "rgba16f");
    if (!slot.f16Tex) {
      slot.f16Tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, slot.f16Tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, slot.f16Tex);
    }
    if (needAlloc) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, u16);
    else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.HALF_FLOAT, u16);

    slot.w = w;
    slot.h = h;
    slot.is16 = true;
    slot.isLinear = opts.linear !== undefined ? Boolean(opts.linear) : true;
    slot.format = "rgba16f";
    slot.active = true;
  } else {
    const want16 = format === "rgba16ui";
    const use16 = Boolean(want16 && hasFloatRT() && progs.UNPACK16);
    if (use16) {
      const u16 = (bytes.byteOffset % 2 === 0)
        ? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1)
        : new Uint16Array(bytes.slice().buffer);
      const needAlloc = !slot.u16Tex || !slot.f16RT || slot.w !== w || slot.h !== h || slot.format !== "rgba16ui";
      deleteSlotAuxTextures(gl, slot, "rgba16ui");
      if (!slot.u16Tex) {
        slot.u16Tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, slot.u16Tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      } else {
        gl.bindTexture(gl.TEXTURE_2D, slot.u16Tex);
      }
      if (needAlloc) {
        const nextF16 = makeRT(w, h, true);
        if (!nextF16) throw new Error(`Failed to allocate RGBA16F input target ${w}x${h} on channel ${ch}`);
        gl.bindTexture(gl.TEXTURE_2D, slot.u16Tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16UI, w, h, 0, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, u16);
        freeRT(slot.f16RT);
        slot.f16RT = nextF16;
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, u16);
      }

      const linearize = (state.workingSpace === "linear16f" && !opts.linear);
      const hadBlend = gl.isEnabled(gl.BLEND);
      const hadScissor = gl.isEnabled(gl.SCISSOR_TEST);
      if (hadBlend) gl.disable(gl.BLEND);
      if (hadScissor) gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, slot.f16RT.fbo);
      gl.viewport(0, 0, w, h);
      gl.useProgram(progs.UNPACK16.prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, slot.u16Tex);
      gl.uniform1i(U(progs.UNPACK16, "u_raw16"), 0);
      gl.uniform1f(U(progs.UNPACK16, "u_linearize"), linearize ? 1 : 0);
      gl.uniform1f(U(progs.UNPACK16, "u_hdrBoost"), linearize ? (state.hdrBoost || 0) : 0);
      drawQuad();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (hadBlend) gl.enable(gl.BLEND);
      if (hadScissor) gl.enable(gl.SCISSOR_TEST);

      slot.w = w;
      slot.h = h;
      slot.is16 = true;
      slot.isLinear = Boolean(linearize || opts.linear);
      slot.format = "rgba16ui";
      slot.active = true;
    } else {
      let u8 = bytes;
      if (want16) {
        const n = w * h * 4;
        if (!slot.down8 || slot.down8.length !== n) slot.down8 = new Uint8Array(n);
        const u16 = (bytes.byteOffset % 2 === 0)
          ? new Uint16Array(bytes.buffer, bytes.byteOffset, n)
          : new Uint16Array(bytes.slice().buffer);
        for (let i = 0; i < n; i++) slot.down8[i] = ((u16[i] * 255 + 32768) / 65535) | 0;
        u8 = slot.down8;
      }
      const needAlloc = !slot.active || slot.is16 || slot.w !== w || slot.h !== h || slot.format !== "rgba8";
      deleteSlotAuxTextures(gl, slot, "rgba8");
      gl.bindTexture(gl.TEXTURE_2D, targets.srcTex[ch]);
      if (needAlloc) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, u8);
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, u8);
      }
      slot.w = w;
      slot.h = h;
      slot.is16 = false;
      slot.isLinear = false;
      slot.format = "rgba8";
      slot.active = true;
    }
  }

  const SRC = hooks.getSources();
  const S = SRC && SRC[ch];
  if (S) {
    S.mode = "raw";
    S.name = "raw";
    S.still = false;
    S.stillAnim = false;
    S.rawW = w;
    S.rawH = h;
    S.raw16 = slot.is16;
    S.rawLinear = slot.isLinear;
    S.aspect = w / h;
    S.has = 1;
  }
  return { width: w, height: h, float16: slot.is16, linear: slot.isLinear, format: slot.format };
}

export function getRawTex(ch) {
  const slot = rawSlots[ch];
  if (slot && slot.active) {
    if (slot.format === "rgba16f" && slot.f16Tex) return slot.f16Tex;
    if (slot.is16 && slot.f16RT) return slot.f16RT.tex;
  }
  return targets.srcTex[ch];
}

export function isRawLinear(ch) {
  const slot = rawSlots[ch];
  return Boolean(slot && slot.active && slot.isLinear);
}

/**
 * Upload raw frame bytes into an isolated temporary render target without mutating any channel slot.
 * Caller owns the returned `{ rt, tex, dispose() }`.
 */
export function uploadRawToRT(data, w, h, want16OrOpts = false) {
  const gl = getGL();
  const progs = getPrograms();
  if (!gl || !progs) throw new Error("WebGL2 context not initialized");
  if (!(w > 0 && h > 0)) throw new Error("Invalid raw frame dimensions: " + w + "x" + h);

  const opts = (typeof want16OrOpts === "object" && want16OrOpts !== null)
    ? want16OrOpts
    : { want16: Boolean(want16OrOpts) };
  const format = opts.format || (opts.want16 ? "rgba16ui" : "rgba8");
  const bytes = toBytesView(data);
  const bpp = (format === "gbrapf32le") ? 16 : ((format === "rgba16ui" || format === "rgba16f") ? 8 : 4);
  const expected = w * h * bpp;
  if (bytes.byteLength !== expected) {
    throw new Error(`Raw frame byte length mismatch (${format}): expected ${expected}, got ${bytes.byteLength}`);
  }

  gl.activeTexture(gl.TEXTURE0);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

  if (format === "gbrapf32le") {
    if (!hasFloatRT() || !progs.UNPACK_F32P) throw new Error("EXT_color_buffer_float required for gbrapf32le");
    const f32 = (bytes.byteOffset % 4 === 0)
      ? new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2)
      : new Float32Array(bytes.slice().buffer);
    const planeLen = w * h;
    const rt = makeRT(w, h, true);
    if (!rt) throw new Error(`Failed to allocate RGBA16F temp target ${w}x${h}`);
    const planes = [];
    for (let p = 0; p < 4; p++) {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, w, h, 0, gl.RED, gl.FLOAT, f32.subarray(p * planeLen, (p + 1) * planeLen));
      planes.push(t);
    }
    const hadBlend = gl.isEnabled(gl.BLEND);
    const hadScissor = gl.isEnabled(gl.SCISSOR_TEST);
    if (hadBlend) gl.disable(gl.BLEND);
    if (hadScissor) gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(progs.UNPACK_F32P.prog);
    const uNames = ["u_planeG", "u_planeB", "u_planeR", "u_planeA"];
    for (let p = 0; p < 4; p++) {
      gl.activeTexture(gl.TEXTURE0 + p);
      gl.bindTexture(gl.TEXTURE_2D, planes[p]);
      gl.uniform1i(U(progs.UNPACK_F32P, uNames[p]), p);
    }
    drawQuad();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (hadBlend) gl.enable(gl.BLEND);
    if (hadScissor) gl.enable(gl.SCISSOR_TEST);
    for (const t of planes) gl.deleteTexture(t);
    return { tex: rt.tex, dispose: () => freeRT(rt) };
  }

  if (format === "rgba16f") {
    if (!hasFloatRT()) throw new Error("EXT_color_buffer_float required for rgba16f");
    const u16 = (bytes.byteOffset % 2 === 0)
      ? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1)
      : new Uint16Array(bytes.slice().buffer);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, u16);
    return { tex, dispose: () => gl.deleteTexture(tex) };
  }

  if (format === "rgba16ui" && hasFloatRT() && progs.UNPACK16) {
    const u16 = (bytes.byteOffset % 2 === 0)
      ? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1)
      : new Uint16Array(bytes.slice().buffer);
    const u16Tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, u16Tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16UI, w, h, 0, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, u16);
    const rt = makeRT(w, h, true);
    if (!rt) { gl.deleteTexture(u16Tex); throw new Error(`Failed to allocate RGBA16F temp target ${w}x${h}`); }
    const linearize = (state.workingSpace === "linear16f" && !opts.linear);
    const hadBlend = gl.isEnabled(gl.BLEND);
    const hadScissor = gl.isEnabled(gl.SCISSOR_TEST);
    if (hadBlend) gl.disable(gl.BLEND);
    if (hadScissor) gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(progs.UNPACK16.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, u16Tex);
    gl.uniform1i(U(progs.UNPACK16, "u_raw16"), 0);
    gl.uniform1f(U(progs.UNPACK16, "u_linearize"), linearize ? 1 : 0);
    gl.uniform1f(U(progs.UNPACK16, "u_hdrBoost"), linearize ? (state.hdrBoost || 0) : 0);
    drawQuad();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (hadBlend) gl.enable(gl.BLEND);
    if (hadScissor) gl.enable(gl.SCISSOR_TEST);
    gl.deleteTexture(u16Tex);
    return { tex: rt.tex, dispose: () => freeRT(rt) };
  }

  let u8 = bytes;
  if (format === "rgba16ui") {
    const n = w * h * 4;
    u8 = new Uint8Array(n);
    const u16 = (bytes.byteOffset % 2 === 0)
      ? new Uint16Array(bytes.buffer, bytes.byteOffset, n)
      : new Uint16Array(bytes.slice().buffer);
    for (let i = 0; i < n; i++) u8[i] = ((u16[i] * 255 + 32768) / 65535) | 0;
  }
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, u8);
  return { tex, dispose: () => gl.deleteTexture(tex) };
}

export function clearRawInput(ch) {
  const gl = getGL();
  const slot = rawSlots[ch];
  if (!slot) return;
  deleteSlotAuxTextures(gl, slot, "none");
  slot.down8 = null;
  slot.w = 0;
  slot.h = 0;
  slot.is16 = false;
  slot.isLinear = false;
  slot.format = "rgba8";
  slot.active = false;
  const SRC = hooks.getSources();
  const S = SRC && SRC[ch];
  if (S) {
    S.rawW = 0;
    S.rawH = 0;
    S.raw16 = false;
    S.rawLinear = false;
  }
}

export function swapRawInputs(a, b) {
  const tmp = rawSlots[a];
  rawSlots[a] = rawSlots[b];
  rawSlots[b] = tmp;
  const tt = targets.srcTex[a];
  targets.srcTex[a] = targets.srcTex[b];
  targets.srcTex[b] = tt;
}

export function clearAllRawInputs() {
  for (const ch of CHANNELS) clearRawInput(ch);
}
