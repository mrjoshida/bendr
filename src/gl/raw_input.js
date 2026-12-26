/* Per-channel binary raw frame ingestion for headless ffmpeg piping (8-bit RGBA8 and GPU-unpacked 16-bit RGBA16F). */
import { CHANNELS } from "../core/params.js";
import { hooks } from "../core/hooks.js";
import { getGL, getPrograms, hasFloatRT, U } from "./context.js";
import { targets, makeRT, freeRT } from "./targets.js";
import { drawQuad } from "./uniforms.js";

const rawSlots = {};
for (const ch of CHANNELS) {
  rawSlots[ch] = { w: 0, h: 0, is16: false, active: false, u16Tex: null, f16RT: null, down8: null };
}

function toBytesView(data) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new Error("uploadRawFrame expects an ArrayBuffer or TypedArray");
}

export function uploadRawFrame(ch, data, w, h, want16 = false) {
  const gl = getGL();
  const progs = getPrograms();
  if (!gl || !progs || !targets.srcTex[ch]) throw new Error("WebGL2 context not initialized");
  const slot = rawSlots[ch];
  if (!slot) throw new Error("Unknown channel: " + ch);
  if (!(w > 0 && h > 0)) throw new Error("Invalid raw frame dimensions: " + w + "x" + h);

  const bytes = toBytesView(data);
  const bpp = want16 ? 8 : 4;
  const expected = w * h * bpp;
  if (bytes.byteLength !== expected) {
    throw new Error(`Raw frame byte length mismatch on ${ch}: expected ${expected} (${w}x${h}x${bpp}), got ${bytes.byteLength}`);
  }

  gl.activeTexture(gl.TEXTURE0);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  const use16 = Boolean(want16 && hasFloatRT() && progs.UNPACK16);

  if (use16) {
    const u16 = (bytes.byteOffset % 2 === 0)
      ? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1)
      : new Uint16Array(bytes.slice().buffer);
    const needAlloc = !slot.u16Tex || !slot.f16RT || slot.w !== w || slot.h !== h || !slot.is16;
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
    drawQuad();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (hadBlend) gl.enable(gl.BLEND);
    if (hadScissor) gl.enable(gl.SCISSOR_TEST);

    slot.w = w;
    slot.h = h;
    slot.is16 = true;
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
    const needAlloc = !slot.active || slot.is16 || slot.w !== w || slot.h !== h;
    gl.bindTexture(gl.TEXTURE_2D, targets.srcTex[ch]);
    if (needAlloc) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, u8);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, u8);
    }
    if (slot.f16RT) { freeRT(slot.f16RT); slot.f16RT = null; }
    if (slot.u16Tex) { gl.deleteTexture(slot.u16Tex); slot.u16Tex = null; }
    slot.w = w;
    slot.h = h;
    slot.is16 = false;
    slot.active = true;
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
    S.aspect = w / h;
    S.has = 1;
  }
  return { width: w, height: h, float16: slot.is16 };
}

export function getRawTex(ch) {
  const slot = rawSlots[ch];
  if (slot && slot.active && slot.is16 && slot.f16RT) return slot.f16RT.tex;
  return targets.srcTex[ch];
}

export function clearRawInput(ch) {
  const gl = getGL();
  const slot = rawSlots[ch];
  if (!slot) return;
  if (slot.f16RT) { freeRT(slot.f16RT); slot.f16RT = null; }
  if (slot.u16Tex && gl) { gl.deleteTexture(slot.u16Tex); }
  slot.u16Tex = null;
  slot.down8 = null;
  slot.w = 0;
  slot.h = 0;
  slot.is16 = false;
  slot.active = false;
  const SRC = hooks.getSources();
  const S = SRC && SRC[ch];
  if (S) {
    S.rawW = 0;
    S.rawH = 0;
    S.raw16 = false;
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
