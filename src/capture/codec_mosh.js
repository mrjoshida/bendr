/* Realtime WebCodecs codec-mosh stage (keyframe dropping, delta hold/shuffle, bitrate starve). */
import { state } from "../core/state.js";
import { runtimeRandom } from "../core/prng.js";
import { hooks } from "../core/hooks.js";
import { getCanvas, getGL, getPrograms, U } from "../gl/context.js";
import { drawQuad } from "../gl/uniforms.js";

let moshEnc = null;
let moshDec = null;
let moshTex = null;
let moshW = 0;
let moshH = 0;
let moshCodec = "";
let moshSeen = false;
let moshNeedKey = false;
const moshRing = [];
let moshLast = null;
let moshStamp = 0;
let moshCount = 0;
let moshFails = 0;
let moshGood = 0;
let moshBuilding = false;
let moshHasFrame = false;
let moshOff = false;
let moshNote = "";

export const MOSH_SUPPORTED = (
  typeof VideoEncoder === "function" && typeof VideoDecoder === "function"
  && typeof VideoFrame === "function" && typeof EncodedVideoChunk === "function"
);

export function getMoshNote() { return moshNote; }

export function getMoshStatusText() {
  if (!MOSH_SUPPORTED) return "no WebCodecs in this browser";
  if (moshOff) return moshNote || "off";
  if (!moshEnc) return "idle";
  return moshCodec + "  " + moshW + "x" + moshH
    + "  q" + (moshDec ? moshDec.decodeQueueSize : 0)
    + (moshFails ? "  re-acquired " + moshFails : "");
}

function moshRnd() { return runtimeRandom(); }

export function moshReset() {
  moshSeen = false;
  moshNeedKey = true;
  moshRing.length = 0;
  moshLast = null;
  moshStamp = 0;
  moshGood = 0;
}

export function moshStop() {
  try { if (moshEnc && moshEnc.state !== "closed") moshEnc.close(); } catch (_) {}
  try { if (moshDec && moshDec.state !== "closed") moshDec.close(); } catch (_) {}
  moshEnc = null;
  moshDec = null;
  moshW = 0;
  moshH = 0;
  moshHasFrame = false;
  moshReset();
}

function moshDied() {
  moshFails++;
  if (moshGood > 30) moshFails = 1;
  if (moshFails > 6) {
    moshOff = true;
    moshNote = "decoder unavailable";
    moshStop();
    return;
  }
  try { if (moshDec && moshDec.state !== "closed") moshDec.close(); } catch (_) {}
  moshDec = null;
  moshReset();
}

async function moshBuild(w, h) {
  if (moshBuilding || moshOff || !MOSH_SUPPORTED) return;
  moshBuilding = true;
  moshStop();
  w = Math.max(64, w & ~1);
  h = Math.max(64, h & ~1);
  const CANDIDATES = [
    { codec: "avc1.42001f", extra: { avc: { format: "annexb" } }, dec: {} },
    { codec: "vp8", extra: {}, dec: {} },
    { codec: "vp09.00.10.08", extra: {}, dec: {} },
  ];
  try {
    for (const c of CANDIDATES) {
      const ecfg = Object.assign({
        codec: c.codec, width: w, height: h, framerate: 30,
        bitrate: 2_000_000, latencyMode: "realtime",
      }, c.extra);
      let ok = false;
      try { ok = (await VideoEncoder.isConfigSupported(ecfg)).supported; } catch (_) { ok = false; }
      if (!ok) continue;
      const dcfg = Object.assign({
        codec: c.codec, codedWidth: w, codedHeight: h, optimizeForLatency: true,
      }, c.dec);
      try { if (!(await VideoDecoder.isConfigSupported(dcfg)).supported) continue; } catch (_) { continue; }
      const enc = new VideoEncoder({ output: (chunk) => moshChunk(chunk), error: () => { moshStop(); } });
      const dec = new VideoDecoder({
        output: (frame) => { moshGood++; moshUpload(frame); },
        error: () => { moshDied(); },
      });
      enc.configure(ecfg);
      dec.configure(dcfg);
      moshEnc = enc;
      moshDec = dec;
      moshW = w;
      moshH = h;
      moshCodec = c.codec;
      moshReset();
      moshNote = c.codec;
      break;
    }
    if (!moshEnc) { moshOff = true; moshNote = "no codec"; }
  } catch (_) {
    moshOff = true;
    moshNote = "unavailable";
  }
  moshBuilding = false;
}

function moshCopy(c) {
  const b = new Uint8Array(c.byteLength);
  c.copyTo(b);
  return { type: c.type, data: b };
}

function moshEmit(rec) {
  if (!moshDec || moshDec.state !== "configured") return;
  if (moshDec.decodeQueueSize > 6) return;
  moshStamp += 33333;
  try {
    moshDec.decode(new EncodedVideoChunk({
      type: rec.type, timestamp: moshStamp, duration: 33333, data: rec.data,
    }));
  } catch (_) {
    moshDied();
  }
}

function moshChunk(chunk) {
  if (!moshDec) return;
  const rec = moshCopy(chunk);
  const rate = state.mCur.codecRate;
  if (rec.type === "key") {
    if (!moshSeen || moshNeedKey) {
      moshSeen = true;
      moshNeedKey = false;
      moshEmit(rec);
      return;
    }
    if (moshRnd() < state.mCur.moshKey) return;
    moshEmit(rec);
    return;
  }
  moshRing.push(rec);
  if (moshRing.length > 90) moshRing.shift();
  moshLast = rec;
  if (!moshSeen) return;
  if (moshRnd() < state.mCur.moshSkip * rate) return;
  moshEmit(rec);
  if (moshRnd() < state.mCur.moshHold * rate) {
    const n = 1 + Math.floor(moshRnd() * state.mCur.moshHold * 5);
    for (let i = 0; i < n; i++) moshEmit(rec);
  }
  if (moshRnd() < state.mCur.moshShuffle * rate && moshRing.length > 10) {
    moshEmit(moshRing[Math.floor(moshRnd() * (moshRing.length - 6))]);
  }
}

function moshUpload(frame) {
  const gl = getGL();
  try {
    if (!moshTex) {
      moshTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, moshTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.bindTexture(gl.TEXTURE_2D, moshTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    } finally {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    }
    moshHasFrame = true;
  } catch (_) {}
  try { frame.close(); } catch (_) {}
}

export function moshPush() {
  if (moshOff || !MOSH_SUPPORTED) return;
  if (state.offline) {
    if (moshEnc) moshStop();
    return;
  }
  if (state.mCur.moshAmt < 0.003) {
    if (moshEnc) moshStop();
    return;
  }
  const canvas = getCanvas();
  const tw = Math.min(640, canvas.width);
  const th = Math.round(tw * canvas.height / Math.max(1, canvas.width));
  if (!moshEnc || Math.abs(moshW - (tw & ~1)) > 1 || Math.abs(moshH - (th & ~1)) > 1) {
    moshBuild(tw, th);
    return;
  }
  if (!moshDec) {
    try {
      moshDec = new VideoDecoder({
        output: (frame) => { moshGood++; moshUpload(frame); },
        error: () => { moshDied(); },
      });
      moshDec.configure({ codec: moshCodec, codedWidth: moshW, codedHeight: moshH, optimizeForLatency: true });
      moshNeedKey = true;
      moshSeen = false;
    } catch (_) {
      moshDied();
      return;
    }
  }
  if (moshEnc.state !== "configured") return;
  if (moshEnc.encodeQueueSize > 2) return;
  const q = state.mCur.moshQ;
  const want = Math.round(4_000_000 * Math.pow(0.02, q));
  if (Math.abs(want - (moshEnc.__br || 0)) > want * 0.25) {
    try {
      moshEnc.configure({
        codec: moshCodec, width: moshW, height: moshH, framerate: 30,
        bitrate: want, latencyMode: "realtime",
        avc: moshCodec.indexOf("avc") === 0 ? { format: "annexb" } : undefined,
      });
      moshEnc.__br = want;
      moshNeedKey = true;
      moshSeen = false;
    } catch (_) {}
  }
  let vf = null;
  try { vf = new VideoFrame(canvas, { timestamp: (moshCount++) * 33333, duration: 33333 }); } catch (_) { return; }
  const period = Math.max(2, Math.round((1 - state.mCur.moshResync) * 300) + 2);
  const wantKey = !moshSeen || moshNeedKey || (state.mCur.moshResync > 0.003 && (moshCount % period) === 0);
  try { moshEnc.encode(vf, { keyFrame: wantKey }); } catch (_) { moshStop(); }
  try { vf.close(); } catch (_) {}
}

export function moshDraw(dstRT = null) {
  if (!moshHasFrame || !moshTex || state.mCur.moshAmt < 0.003) return;
  const gl = getGL();
  const canvas = getCanvas();
  const progCOPY = getPrograms().COPY;
  const a = Math.min(1, state.mCur.moshAmt);
  const w = dstRT ? dstRT.w : canvas.width;
  const h = dstRT ? dstRT.h : canvas.height;
  gl.bindFramebuffer(gl.FRAMEBUFFER, dstRT ? dstRT.fbo : null);
  gl.viewport(0, 0, w, h);
  gl.enable(gl.BLEND);
  gl.blendColor(0, 0, 0, a);
  gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
  gl.useProgram(progCOPY.prog);
  gl.uniform2f(U(progCOPY, "u_res"), w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, moshTex);
  gl.uniform1i(U(progCOPY, "u_tex"), 0);
  drawQuad();
  gl.disable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
}

export function initCodecMosh() {
  hooks.moshPush = moshPush;
  hooks.moshDraw = moshDraw;
}
