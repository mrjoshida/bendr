/* Physical rotary-disc & global-shutter linear light integration and multi-layer frustum motion-bound guard.
   Pure JS with zero DOM/WebGL side effects; matches mediaphys/shutter.py & v14_14_act4_shutter_pan.py. */

import { CHANNELS } from "../core/params.js";

export const DEFAULT_PX_PER_SAMPLE = 0.35;
export const DEFAULT_SHUTTER_N_MIN = 4;
export const DEFAULT_SHUTTER_N_MAX = 64;
export const DEFAULT_SHUTTER_MAX_DEG = 180.0;

/**
 * Midpoints of `n` equal sub-frame intervals across shutter open window
 * `T = (angleDeg / 360.0) / fps` centered symmetrically on `tCenterS`.
 */
export function sampleTimes(tCenterS, fps, angleDeg, n) {
  const ni = Math.trunc(Number(n));
  if (!Number.isInteger(ni) || ni < 1 || Number(n) !== ni) {
    throw new Error(`sampleTimes: n must be an integer >= 1, got ${n}`);
  }
  const tc = Number(tCenterS);
  const fpsF = Number(fps);
  const angF = Number(angleDeg);
  if (!Number.isFinite(tc)) throw new Error(`sampleTimes: tCenterS must be finite, got ${tCenterS}`);
  if (!Number.isFinite(fpsF) || fpsF <= 0) throw new Error(`sampleTimes: fps must be > 0, got ${fps}`);
  if (!Number.isFinite(angF) || angF < 0) throw new Error(`sampleTimes: angleDeg must be >= 0, got ${angleDeg}`);

  const tOpen = (angF / 360.0) / fpsF;
  const t0 = tc - 0.5 * tOpen;
  const dt = tOpen / ni;
  const out = new Float64Array(ni);
  for (let i = 0; i < ni; i++) {
    out[i] = t0 + (i + 0.5) * dt;
  }
  return out;
}

/**
 * Choose sub-frame sample count so inter-sample motion stays under `pxPerSample`.
 * `n = clamp(ceil(maxMotionPx / pxPerSample), nMin, nMax)`.
 */
export function adaptiveN(
  maxMotionPx,
  pxPerSample = DEFAULT_PX_PER_SAMPLE,
  nMin = DEFAULT_SHUTTER_N_MIN,
  nMax = DEFAULT_SHUTTER_N_MAX
) {
  const lo = Math.trunc(Number(nMin));
  const hi = Math.trunc(Number(nMax));
  if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 1 || hi < lo || Number(nMin) !== lo || Number(nMax) !== hi) {
    throw new Error(`adaptiveN: invalid bounds nMin=${nMin}, nMax=${nMax}`);
  }
  const pps = Number(pxPerSample);
  if (!Number.isFinite(pps) || pps <= 0) {
    throw new Error(`adaptiveN: pxPerSample must be > 0, got ${pxPerSample}`);
  }
  const mot = Number(maxMotionPx);
  if (!Number.isFinite(mot)) throw new Error(`adaptiveN: maxMotionPx must be finite, got ${maxMotionPx}`);
  if (mot <= 0) return lo;
  const nRaw = Math.ceil(mot / pps);
  return Math.max(lo, Math.min(hi, nRaw));
}

/**
 * Evaluate the motion-bound guard against `pxPerSample`, `[nMin, nMax]`, and optional fail-closed check.
 */
export function evaluateMotionGuard({
  maxMotionPx = 0,
  pxPerSample = DEFAULT_PX_PER_SAMPLE,
  nMin = DEFAULT_SHUTTER_N_MIN,
  nMax = DEFAULT_SHUTTER_N_MAX,
  failClosed = false,
} = {}) {
  const mot = Number(maxMotionPx);
  if (!Number.isFinite(mot) || mot < 0) {
    throw new Error(`evaluateMotionGuard: maxMotionPx must be finite >= 0, got ${maxMotionPx}`);
  }
  const pps = Number(pxPerSample);
  const n = adaptiveN(mot, pps, nMin, nMax);
  const rawN = mot <= 0 ? Math.trunc(Number(nMin)) : Math.ceil(mot / pps);
  const exceeded = mot > (Math.trunc(Number(nMax)) * pps) + 1e-9;
  const effectivePxPerSample = n > 0 ? mot / n : 0;
  if (failClosed && exceeded) {
    throw new Error(
      `Shutter motion-bound exceeded: maxMotionPx=${mot.toFixed(2)}px requires n=${rawN} samples at <=${pps} px/sample (exceeds nMax=${nMax}, effective=${effectivePxPerSample.toFixed(2)} px/sample). Ramp shutter angle (0->180 deg) or hand off to an external multi-sample cache.`
    );
  }
  return { n, rawN, maxMotionPx: mot, effectivePxPerSample, exceeded };
}

/**
 * Rotary-disc shutter weight matrix `W[n, h]` with unit column sums (`y=0` is top row).
 * Stored flat as `Float32Array(n * h)` indexed `[k * h + y]`.
 */
export function rowWeights(n, h, angleDeg, sweepDeg = 0.0) {
  const ni = Math.trunc(Number(n));
  const hi = Math.trunc(Number(h));
  if (!Number.isInteger(ni) || ni < 1 || Number(n) !== ni) {
    throw new Error(`rowWeights: n must be integer >= 1, got ${n}`);
  }
  if (!Number.isInteger(hi) || hi < 1 || Number(h) !== hi) {
    throw new Error(`rowWeights: h must be integer >= 1, got ${h}`);
  }
  const ang = Number(angleDeg);
  const swp = Number(sweepDeg);
  if (!Number.isFinite(ang) || ang < 0 || !Number.isFinite(swp) || swp < 0) {
    throw new Error(`rowWeights: angleDeg (${angleDeg}) and sweepDeg (${sweepDeg}) must be >= 0`);
  }

  const data = new Float32Array(ni * hi);
  const span = ang + swp;
  if (swp === 0 || span <= 0) {
    data.fill(1.0 / ni);
    return { n: ni, h: hi, data };
  }

  const dtheta = span / ni;
  if (ang === 0) {
    for (let y = 0; y < hi; y++) {
      const openY = -0.5 * span + (y / hi) * swp;
      const idx = Math.max(0, Math.min(ni - 1, Math.floor((openY + 0.5 * span) / dtheta)));
      data[idx * hi + y] = 1.0;
    }
    return { n: ni, h: hi, data };
  }

  const col = new Float64Array(ni);
  for (let y = 0; y < hi; y++) {
    const openY = -0.5 * span + (y / hi) * swp;
    const closeY = openY + ang;
    let sum = 0.0;
    for (let k = 0; k < ni; k++) {
      const aSlice = -0.5 * span + k * dtheta;
      const bSlice = aSlice + dtheta;
      const w = Math.max(0.0, Math.min(bSlice, closeY) - Math.max(aSlice, openY));
      col[k] = w;
      sum += w;
    }
    if (sum > 0.0) {
      for (let k = 0; k < ni; k++) data[k * hi + y] = col[k] / sum;
    } else {
      for (let k = 0; k < ni; k++) data[k * hi + y] = 1.0 / ni;
    }
  }
  return { n: ni, h: hi, data };
}

export function smoothstep01(u) {
  const uc = Math.max(0.0, Math.min(1.0, Number(u) || 0.0));
  return uc * uc * (3.0 - 2.0 * uc);
}

/**
 * Smoothstep shutter-angle ramp (`0 -> maxDeg` across `(rampStartF, rampEndF]`).
 */
export function computePanShutterAngle(frameIdx, rampStartF, rampEndF, maxDeg = DEFAULT_SHUTTER_MAX_DEG) {
  const fm = Number(frameIdx);
  const s = Number(rampStartF);
  const e = Number(rampEndF);
  const mx = Number(maxDeg);
  if (!Number.isFinite(fm)) throw new Error(`computePanShutterAngle: frameIdx must be finite, got ${frameIdx}`);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) {
    throw new Error(`computePanShutterAngle: rampEndF (${rampEndF}) must be > rampStartF (${rampStartF})`);
  }
  if (!Number.isFinite(mx) || mx < 0) {
    throw new Error(`computePanShutterAngle: maxDeg must be >= 0, got ${maxDeg}`);
  }
  if (fm <= s) return 0.0;
  if (fm >= e) return mx;
  return mx * smoothstep01((fm - s) / (e - s));
}

/**
 * Scene-linear float64 weighted mean accumulator producing Float32Array (reference parity for GPU pass).
 */
export function accumulateCpu(frames, weights, width, height, channels = 3) {
  const list = Array.isArray(frames) ? frames : Array.from(frames);
  if (!list.length) throw new Error("accumulateCpu received zero frames");
  const w = Math.trunc(Number(width));
  const h = Math.trunc(Number(height));
  const ch = Math.trunc(Number(channels));
  const n = list.length;
  const pixCount = w * h;
  const totalLen = pixCount * ch;

  let weightKind = "uniform"; // "uniform" | "1d" | "2d"
  let w1d = null;
  let w2d = null;
  if (weights !== null && weights !== undefined) {
    if (typeof weights === "object" && "data" in weights && "n" in weights && "h" in weights) {
      if (weights.n !== n || weights.h !== h) {
        throw new Error(`accumulateCpu: 2D weight shape (${weights.n}, ${weights.h}) != (${n}, ${h})`);
      }
      weightKind = "2d";
      w2d = weights.data;
    } else if (typeof weights.length === "number") {
      if (weights.length !== n) {
        throw new Error(`accumulateCpu: 1D weights length ${weights.length} != frame count ${n}`);
      }
      weightKind = "1d";
      w1d = weights;
    } else {
      throw new Error("accumulateCpu: weights must be null, 1D array, or rowWeights() matrix");
    }
  }

  for (let k = 0; k < n; k++) {
    if (!list[k] || list[k].length !== totalLen) {
      throw new Error(`accumulateCpu: frame ${k} length ${list[k] ? list[k].length : 0} != ${totalLen}`);
    }
  }

  if (n === 1) {
    let allPos = true;
    if (weightKind === "1d") allPos = w1d[0] > 0;
    else if (weightKind === "2d") {
      for (let y = 0; y < h; y++) {
        if (!(w2d[y] > 0)) { allPos = false; break; }
      }
    }
    if (allPos) return new Float32Array(list[0]);
  }

  const acc = new Float64Array(totalLen);
  const wSum = weightKind === "2d" ? new Float64Array(h) : null;
  let scalarWSum = 0.0;

  for (let k = 0; k < n; k++) {
    const f = list[k];
    if (weightKind === "uniform") {
      scalarWSum += 1.0;
      for (let i = 0; i < totalLen; i++) acc[i] += f[i];
    } else if (weightKind === "1d") {
      const wk = Number(w1d[k]);
      scalarWSum += wk;
      for (let i = 0; i < totalLen; i++) acc[i] += f[i] * wk;
    } else {
      const baseW = k * h;
      for (let y = 0; y < h; y++) {
        const wy = Number(w2d[baseW + y]);
        wSum[y] += wy;
        const rowOff = y * w * ch;
        const rowEnd = rowOff + w * ch;
        for (let i = rowOff; i < rowEnd; i++) acc[i] += f[i] * wy;
      }
    }
  }

  const out = new Float32Array(totalLen);
  if (weightKind === "2d") {
    for (let y = 0; y < h; y++) {
      const inv = 1.0 / Math.max(wSum[y], 1e-12);
      const rowOff = y * w * ch;
      const rowEnd = rowOff + w * ch;
      for (let i = rowOff; i < rowEnd; i++) out[i] = acc[i] * inv;
    }
  } else {
    const inv = 1.0 / Math.max(scalarWSum, 1e-12);
    for (let i = 0; i < totalLen; i++) out[i] = acc[i] * inv;
  }
  return out;
}

/** Forward transform matching src/gl/shaders/fb.frag.glsl:frameXf(). */
export function forwardFrameXf(uvX, uvY, rot = 0, zoom = 0, px = 0, py = 0) {
  const qx = uvX - 0.5;
  const qy = uvY - 0.5;
  const a = rot * 3.14159;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const rx = c * qx + s * qy;
  const ry = -s * qx + c * qy;
  const scale = Math.pow(8.0, zoom);
  return [rx / scale + 0.5 - px * 1.5, ry / scale + 0.5 - py * 1.5];
}

/** Exact inverse of forwardFrameXf(): maps source UV to normalized screen UV. */
export function invFrameXf(fuvX, fuvY, rot = 0, zoom = 0, px = 0, py = 0) {
  const scale = Math.pow(8.0, zoom);
  const dx = (fuvX - 0.5 + px * 1.5) * scale;
  const dy = (fuvY - 0.5 + py * 1.5) * scale;
  const a = rot * 3.14159;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [0.5 + c * dx - s * dy, 0.5 + s * dx + c * dy];
}

function visibleChannelsForSnapshot(snap, sourceFeeds = null) {
  const visible = new Set();
  if (!snap) return visible;
  const sw = snap.switches || {};
  const m = snap.mBase || {};
  const layers = sw.mixTopo === 1;
  if (snap.multiView) {
    for (const ch of CHANNELS) visible.add(ch);
    return visible;
  }
  if (layers) {
    const laySrc = Array.isArray(sw.laySrc) ? sw.laySrc : ["A", "B", "C", "D"];
    for (let i = 0; i < 4; i++) {
      const ch = laySrc[i];
      if (!ch || !CHANNELS.includes(ch)) continue;
      if (i === 0 || (m["layOp" + (i + 1)] || 0) > 0.0005) visible.add(ch);
    }
  } else {
    const bus = sw.busSrc || { b1: ["A", "B"], b2: ["C", "D"] };
    const b1 = bus.b1 || ["A", "B"];
    const b2 = bus.b2 || ["C", "D"];
    if (b1[0]) visible.add(b1[0]);
    if (b1[1] && (m.abMix || 0) > 0.0005) visible.add(b1[1]);
    if ((m.busMix || 0) > 0.0005) {
      if (b2[0]) visible.add(b2[0]);
      if (b2[1] && (m.cdMix || 0) > 0.0005) visible.add(b2[1]);
    }
  }
  if (sourceFeeds) {
    for (let pass = 0; pass < 3; pass++) {
      for (const ch of CHANNELS) {
        if (!visible.has(ch)) continue;
        const f = sourceFeeds[ch];
        if (f && f !== "BUS1" && f !== "BUS2" && f !== "PGM" && CHANNELS.includes(f)) visible.add(f);
      }
    }
  }
  return visible;
}

function inFrustum2D(x, y, width, height, margin) {
  return x >= -margin && x <= width + margin && y >= -margin && y <= height + margin;
}

/**
 * Multi-layer frustum-wide motion measurement (pixels over the shutter open window).
 * Measures ALL visible channels/layers in `snapT0`/`snapT1` plus any caller-supplied `extraLayers`.
 */
export function measureMultiLayerMotionPx({
  width,
  height,
  dt = 0,
  snapT0,
  snapT1,
  extraLayers = [],
  sourceFeeds = null,
  frustumMarginPx = 20,
} = {}) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  const dtAbs = Math.abs(Number(dt) || 0);
  const margin = Math.max(0, Number(frustumMarginPx) || 0);
  const perLayer = {};
  let maxMotionPx = 0.0;
  let dominantLayer = null;

  const vis0 = visibleChannelsForSnapshot(snapT0, sourceFeeds);
  const vis1 = visibleChannelsForSnapshot(snapT1, sourceFeeds);
  const allVis = new Set([...vis0, ...vis1]);

  const samplePts = [
    [0.05, 0.05], [0.5, 0.05], [0.95, 0.05],
    [0.05, 0.5],  [0.5, 0.5],  [0.95, 0.5],
    [0.05, 0.95], [0.5, 0.95], [0.95, 0.95],
  ];

  for (const ch of CHANNELS) {
    if (!allVis.has(ch)) continue;
    const p0 = (snapT0 && snapT0.chanBase && snapT0.chanBase[ch]) || {};
    const p1 = (snapT1 && snapT1.chanBase && snapT1.chanBase[ch]) || p0;
    const tileMul = Math.max(1, Math.floor(Math.max(p0.multiN || 1, p1.multiN || 1)) > 1.5 ? Math.floor(Math.max(p0.multiN || 1, p1.multiN || 1)) : 1);

    let chMax = 0.0;
    const checkSourceUv = (fx, fy) => {
      const u0 = invFrameXf(fx, fy, p0.srcRot || 0, p0.srcZoom || 0, p0.srcX || 0, p0.srcY || 0);
      const u1 = invFrameXf(fx, fy, p1.srcRot || 0, p1.srcZoom || 0, p1.srcX || 0, p1.srcY || 0);
      const x0 = u0[0] * w, y0 = u0[1] * h;
      const x1 = u1[0] * w, y1 = u1[1] * h;
      if (inFrustum2D(x0, y0, w, h, margin) || inFrustum2D(x1, y1, w, h, margin)) {
        const d = Math.hypot(x1 - x0, y1 - y0) * tileMul;
        if (d > chMax) chMax = d;
      }
    };

    for (const [fx, fy] of samplePts) {
      checkSourceUv(fx, fy);
    }
    for (const [sx, sy] of samplePts) {
      const [fx, fy] = forwardFrameXf(sx, sy, p0.srcRot || 0, p0.srcZoom || 0, p0.srcX || 0, p0.srcY || 0);
      if (fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1) {
        checkSourceUv(fx, fy);
      }
    }

    const vr = Math.max(Math.abs(p0.vRoll || 0), Math.abs(p1.vRoll || 0));
    if (vr > 0.001 && dtAbs > 0) {
      const vrPx = Math.pow(vr, 2.2) * 3.0 * h * dtAbs;
      if (vrPx > chMax) chMax = vrPx;
    }

    const k0 = p0.kaleido || 0, k1 = p1.kaleido || 0;
    if (Math.max(k0, k1) > 0.003) {
      const dxk = ((p1.kaleidoX || 0) - (p0.kaleidoX || 0)) * 0.5 * w;
      const dyk = ((p1.kaleidoY || 0) - (p0.kaleidoY || 0)) * 0.5 * h;
      const drot = Math.abs((p1.kaleidoRot || 0) - (p0.kaleidoRot || 0)) * Math.PI * (0.5 * Math.hypot(w, h));
      const km = (Math.hypot(dxk, dyk) + drot) * Math.max(k0, k1);
      if (km > chMax) chMax = km;
    }

    if (Math.max(p0.fbAmount || 0, p1.fbAmount || 0) > 0.003) {
      const fbx = ((p1.fbShiftX || 0) - (p0.fbShiftX || 0)) * 0.3 * w;
      const fby = ((p1.fbShiftY || 0) - (p0.fbShiftY || 0)) * 0.3 * h;
      const fbr = Math.abs((p1.fbRotate || 0) - (p0.fbRotate || 0)) * (0.5 * Math.hypot(w, h));
      const fbm = Math.hypot(fbx, fby) + fbr;
      if (fbm > chMax) chMax = fbm;
    }

    perLayer[`chan:${ch}`] = chMax;
    if (chMax > maxMotionPx) {
      maxMotionPx = chMax;
      dominantLayer = `chan:${ch}`;
    }
  }

  if (Array.isArray(extraLayers)) {
    for (let idx = 0; idx < extraLayers.length; idx++) {
      const layer = extraLayers[idx];
      if (!layer || layer.visible === false) continue;
      const id = layer.id || `layer_${idx}`;
      const lm = layer.frustumMarginPx !== undefined ? Math.max(0, Number(layer.frustumMarginPx)) : margin;
      let layerMax = 0.0;
      const pts0 = layer.pointsT0;
      const pts1 = layer.pointsT1;
      if (Array.isArray(pts0) && Array.isArray(pts1)) {
        const count = Math.min(pts0.length, pts1.length);
        let anyVis = false;
        for (let i = 0; i < count; i++) {
          const a = pts0[i], b = pts1[i];
          if (!a || !b) continue;
          if ((a.length >= 3 && !(a[2] > 0.1)) || (b.length >= 3 && !(b[2] > 0.1))) continue;
          const v0 = inFrustum2D(a[0], a[1], w, h, lm);
          const v1 = inFrustum2D(b[0], b[1], w, h, lm);
          if (v0 || v1) {
            anyVis = true;
            const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
            if (d > layerMax) layerMax = d;
          }
        }
        if (!anyVis) layerMax = 0.0;
      } else if (Number.isFinite(layer.velocityPxPerSec)) {
        layerMax = Math.abs(layer.velocityPxPerSec) * dtAbs;
      }
      perLayer[id] = layerMax;
      if (layerMax > maxMotionPx) {
        maxMotionPx = layerMax;
        dominantLayer = id;
      }
    }
  }

  return { maxMotionPx, dominantLayer, perLayer };
}
