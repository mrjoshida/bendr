/* Phase 3 (P2) Shutter integration & motion-bound guard parity suite (mediaphys/shutter.py,
   test_shutter.py, test_crt.py trail continuity, and v14_14_act4_shutter_pan.py). */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveChromiumLaunchOpts } from "../cli/lib/worker.js";
import {
  DEFAULT_PX_PER_SAMPLE,
  DEFAULT_SHUTTER_N_MIN,
  DEFAULT_SHUTTER_N_MAX,
  sampleTimes,
  adaptiveN,
  evaluateMotionGuard,
  rowWeights,
  computePanShutterAngle,
  accumulateCpu,
  measureMultiLayerMotionPx,
} from "../src/gl/shutter_model.js";
import { createInitialState } from "../src/core/state.js";

const require = createRequire(import.meta.url);
let chromium = null;
for (const cand of [process.env.PLAYWRIGHT_PATH, "playwright"].filter(Boolean)) {
  try { ({ chromium } = require(cand)); break; } catch (_) {}
}
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const INDEX = "file://" + path.resolve(ROOT, "index.html");
const CLI = path.join(ROOT, "cli/bendr-render.js");
const skip = chromium ? false : "playwright is not installed";

function seededRng(seed) {
  let x = (seed >>> 0) || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

async function openBrowserPage(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(() => { window.requestAnimationFrame = () => 0; });
  await page.goto(INDEX);
  await page.waitForFunction(() => window.BENDR_API && window.__bendr && window.__bendr.shutter);
  return { page, errors };
}

test("Pure-JS shutter_model.js: identity, uniform mean, sampleTimes, adaptiveN, and pan ramp", () => {
  const rng = seededRng(42);
  const w = 48, h = 32;
  const img = new Float32Array(w * h * 3);
  for (let i = 0; i < img.length; i++) img[i] = rng() * 4.0;

  // n=1 exact identity
  const outId = accumulateCpu([img], null, w, h, 3);
  assert.ok(outId instanceof Float32Array);
  for (let i = 0; i < img.length; i++) assert.equal(outId[i], img[i]);

  const w1 = rowWeights(1, h, 180.0, 0.0);
  const outW1 = accumulateCpu([img], w1, w, h, 3);
  for (let i = 0; i < img.length; i++) assert.equal(outW1[i], img[i]);

  // Uniform arithmetic mean across 7 frames
  const frames = Array.from({ length: 7 }, () => {
    const f = new Float32Array(w * h * 3);
    for (let i = 0; i < f.length; i++) f[i] = rng() * 3.0;
    return f;
  });
  const gotNone = accumulateCpu(frames, null, w, h, 3);
  const wUnif = rowWeights(7, h, 180.0, 0.0);
  const gotW = accumulateCpu(frames, wUnif, w, h, 3);
  for (let i = 0; i < wUnif.data.length; i++) assert.ok(Math.abs(wUnif.data[i] - 1 / 7) < 1e-6);
  for (let i = 0; i < gotNone.length; i++) {
    let mean = 0;
    for (let k = 0; k < 7; k++) mean += frames[k][i];
    mean /= 7;
    assert.ok(Math.abs(gotNone[i] - mean) < 1e-6);
    assert.ok(Math.abs(gotW[i] - mean) < 1e-6);
  }

  // sampleTimes & adaptiveN defaults (pxPerSample=0.35, nMin=4, nMax=64)
  assert.equal(DEFAULT_PX_PER_SAMPLE, 0.35);
  assert.equal(DEFAULT_SHUTTER_N_MIN, 4);
  assert.equal(DEFAULT_SHUTTER_N_MAX, 64);

  const ts = sampleTimes(10.0, 24.0, 180.0, 8);
  const tOpen = (180.0 / 360.0) / 24.0;
  assert.equal(ts.length, 8);
  const meanT = ts.reduce((a, b) => a + b, 0) / ts.length;
  assert.ok(Math.abs(meanT - 10.0) < 1e-12);
  assert.ok(Math.abs((ts[7] - ts[0]) - tOpen * (7 / 8)) < 1e-12);

  assert.equal(adaptiveN(0.0, 1.5, 4, 32), 4);
  assert.equal(adaptiveN(18.0, 1.5, 4, 32), 12);
  assert.equal(adaptiveN(200.0, 1.5, 4, 32), 32);
  assert.equal(adaptiveN(10.0, 0.35, 4, 64), 29);

  // Motion-bound guard fail-closed check
  assert.throws(
    () => evaluateMotionGuard({ maxMotionPx: 30.0, pxPerSample: 0.35, nMin: 4, nMax: 64, failClosed: true }),
    /motion-bound exceeded/i
  );
  const guardOk = evaluateMotionGuard({ maxMotionPx: 12.0, pxPerSample: 0.35, nMin: 4, nMax: 64, failClosed: true });
  assert.equal(guardOk.exceeded, false);
  assert.equal(guardOk.n, 35);

  // Smoothstep pan-shutter ramp 0 -> 180
  assert.equal(computePanShutterAngle(5620, 5628, 5652), 0.0);
  assert.equal(computePanShutterAngle(5628, 5628, 5652), 0.0);
  assert.ok(Math.abs(computePanShutterAngle(5640, 5628, 5652) - 90.0) < 1e-9);
  assert.equal(computePanShutterAngle(5652, 5628, 5652), 180.0);
  assert.equal(computePanShutterAngle(5700, 5628, 5652), 180.0);
});

test("Pure-JS shutter_model.js: moving bar trapezoid, rotating radial spoke, and rolling shutter centroid", () => {
  // 1. Moving bar analytic trapezoid (maxErr <= 0.02)
  {
    const fps = 24.0, angleDeg = 180.0, tCenter = 1.0;
    const tOpen = (angleDeg / 360.0) / fps;
    const motionPx = 16.0, vPxS = motionPx / tOpen;
    const wBar = 24.0, x0Center = 64.0, w = 128, h = 4;
    const analytic = new Float32Array(w);
    const aXc = x0Center - 0.5 * motionPx, bXc = x0Center + 0.5 * motionPx;
    for (let xi = 0; xi < w; xi++) {
      const x = xi + 0.5;
      const ov = Math.max(0.0, Math.min(x + 0.5 * wBar, bXc) - Math.max(x - 0.5 * wBar, aXc));
      analytic[xi] = ov / motionPx;
    }

    const n = 24;
    const times = sampleTimes(tCenter, fps, angleDeg, n);
    const frames = Array.from(times, (t) => {
      const xc = x0Center + vPxS * (t - tCenter);
      const buf = new Float32Array(w * h * 3);
      for (let xi = 0; xi < w; xi++) {
        const x = xi + 0.5;
        const cov = Math.max(0.0, Math.min(1.0, Math.min(x + 0.5, xc + 0.5 * wBar) - Math.max(x - 0.5, xc - 0.5 * wBar)));
        for (let y = 0; y < h; y++) {
          const idx = (y * w + xi) * 3;
          buf[idx] = cov; buf[idx + 1] = cov; buf[idx + 2] = cov;
        }
      }
      return buf;
    });
    const got = accumulateCpu(frames, null, w, h, 3);
    let maxErr = 0;
    for (let xi = 0; xi < w; xi++) maxErr = Math.max(maxErr, Math.abs(got[xi * 3] - analytic[xi]));
    assert.ok(maxErr <= 0.02, `Trapezoid max error ${maxErr} > 0.02`);
  }

  // 2. Rotating radial spoke analytic intensity within +-10%
  {
    const fps = 24.0, angleDeg = 180.0, tCenter = 0.0;
    const tOpen = (angleDeg / 360.0) / fps;
    const omega = 20.0, spokeW = 2.0;
    const w = 256, h = 256, cx = 128.0, cy = 128.0;
    const n = 96;
    const times = sampleTimes(tCenter, fps, angleDeg, n);
    const frames = Array.from(times, (t) => {
      const th = omega * (t - tCenter);
      const ct = Math.cos(th), st = Math.sin(th);
      const buf = new Float32Array(w * h);
      for (let y = 0; y < h; y++) {
        const dy = y + 0.5 - cy;
        for (let x = 0; x < w; x++) {
          const dx = x + 0.5 - cx;
          const along = dx * ct + dy * st;
          const perp = Math.abs(-dx * st + dy * ct);
          if (along > 4.0 && perp <= 0.5 * spokeW) buf[y * w + x] = 1.0;
        }
      }
      return buf;
    });
    const got = accumulateCpu(frames, null, w, h, 1);
    for (const rTest of [70.0, 90.0, 110.0]) {
      const expected = spokeW / (rTest * omega * tOpen);
      let sum = 0, cnt = 0;
      for (let y = 0; y < h; y++) {
        const dy = y + 0.5 - cy;
        if (Math.abs(dy) > 1.5) continue;
        for (let x = 0; x < w; x++) {
          const dx = x + 0.5 - cx;
          if (dx <= 0.0) continue;
          const rr = Math.hypot(dx, dy);
          if (Math.abs(rr - rTest) <= 1.0) { sum += got[y * w + x]; cnt++; }
        }
      }
      const measured = sum / cnt;
      const relErr = Math.abs(measured - expected) / expected;
      assert.ok(relErr <= 0.10, `Spoke r=${rTest}: measured=${measured}, expected=${expected}, relErr=${relErr}`);
    }
  }

  // 3. Rolling-shutter row centroid offset <= 0.002 * frame_period
  {
    const fps = 24.0, angleDeg = 180.0, sweepDeg = 180.0, h = 120, n = 64, tC = 2.5;
    const wMat = rowWeights(n, h, angleDeg, sweepDeg);
    const tSamples = sampleTimes(tC, fps, angleDeg + sweepDeg, n);
    const centroids = new Float64Array(h);
    for (let y = 0; y < h; y++) {
      let cSum = 0;
      for (let k = 0; k < n; k++) cSum += wMat.data[k * h + y] * tSamples[k];
      centroids[y] = cSum;
    }
    let maxErrS = 0;
    for (let y = 0; y < h; y++) {
      const offset = centroids[y] - centroids[0];
      const expected = (y / h) * (sweepDeg / 360.0 / fps);
      maxErrS = Math.max(maxErrS, Math.abs(offset - expected));
    }
    assert.ok(maxErrS <= 0.002 * (1 / fps), `Rolling-shutter centroid err ${maxErrS}`);
  }
});

test("Multi-layer frustum velocity guard tracks ALL visible layers & ignores off-frustum/hidden ones", () => {
  const mkSnap = () => createInitialState();
  const s0 = mkSnap();
  const s1 = mkSnap();
  s0.switches.mixTopo = 1;
  s1.switches.mixTopo = 1;
  s0.mBase.layOp2 = 1.0;
  s1.mBase.layOp2 = 1.0;
  // Hero layer A is stationary (0 px), secondary visible layer B pans 14 px horizontally (w=1280, dx_norm = 14 / (1.5 * 1280))
  s0.chanBase.B.srcX = 0.0;
  s1.chanBase.B.srcX = 14.0 / (1.5 * 1280.0);

  const mVisible = measureMultiLayerMotionPx({ width: 1280, height: 720, dt: 1 / 48, snapT0: s0, snapT1: s1 });
  assert.equal(mVisible.dominantLayer, "chan:B");
  assert.ok(Math.abs(mVisible.maxMotionPx - 14.0) < 0.2, `Expected ~14px from B, got ${mVisible.maxMotionPx}`);
  assert.equal(adaptiveN(mVisible.maxMotionPx, 0.35, 4, 64), 40);

  // If layer B is invisible (opacity = 0), hero A's static motion dominates (~0 px)
  s0.mBase.layOp2 = 0.0;
  s1.mBase.layOp2 = 0.0;
  const mHidden = measureMultiLayerMotionPx({ width: 1280, height: 720, dt: 1 / 48, snapT0: s0, snapT1: s1 });
  assert.ok(mHidden.maxMotionPx < 0.01);

  // Frustum-visible external layer drives adaptiveN while inside frustum, drops out once exited
  const mFrustumIn = measureMultiLayerMotionPx({
    width: 1280, height: 720, dt: 1 / 48, snapT0: s0, snapT1: s1,
    extraLayers: [{ id: "VistaHouse", pointsT0: [[100, 200, 50]], pointsT1: [[126, 200, 50]] }],
  });
  assert.equal(mFrustumIn.dominantLayer, "VistaHouse");
  assert.ok(Math.abs(mFrustumIn.maxMotionPx - 26.0) < 1e-6);

  const mFrustumOut = measureMultiLayerMotionPx({
    width: 1280, height: 720, dt: 1 / 48, snapT0: s0, snapT1: s1,
    extraLayers: [{ id: "VistaHouse", pointsT0: [[-200, 200, 50]], pointsT1: [[-174, 200, 50]] }],
  });
  assert.ok(mFrustumOut.maxMotionPx < 0.01);

  // Behind-camera crossing (z <= 0.1 at t0 -> z > 0.1 at t1) must not create bogus projection distance
  const mBehindCam = measureMultiLayerMotionPx({
    width: 1280, height: 720, dt: 1 / 48, snapT0: s0, snapT1: s1,
    extraLayers: [{ id: "Behind", pointsT0: [[100, 200, -1]], pointsT1: [[900, 200, 10]] }],
  });
  assert.ok(mBehindCam.maxMotionPx < 0.01);

  // multiN tile replication scales pan motion proportionally
  const sM0 = mkSnap(), sM1 = mkSnap();
  sM0.chanBase.A.multiN = 3;
  sM1.chanBase.A.multiN = 3;
  sM0.chanBase.A.srcX = 0;
  sM1.chanBase.A.srcX = 4.0 / (1.5 * 1280.0);
  const mTile = measureMultiLayerMotionPx({ width: 1280, height: 720, dt: 1 / 48, snapT0: sM0, snapT1: sM1 });
  assert.ok(Math.abs(mTile.maxMotionPx - 12.0) < 0.2, `Expected 3x4=12px scaled by multiN=3, got ${mTile.maxMotionPx}`);
});

test("GPU WebGL2 SHUTTER_ACC parity & TubeLag trail continuity (<0.2 single vs >0.7 shutter)", { skip }, async () => {
  const browser = await chromium.launch(resolveChromiumLaunchOpts(chromium, ["--use-angle=metal", "--enable-webgl"]));
  try {
    const { page, errors } = await openBrowserPage(browser);

    // 1. GPU n=1 identity, moving bar trapezoid <= 0.02, and rotating spoke +-10%
    const gpuStats = await page.evaluate(() => {
      const S = window.__bendr.shutter;
      const b64ToF32 = (b64) => {
        const bin = atob(b64);
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        return new Float32Array(u8.buffer);
      };

      // A: n=1 identity
      const idFrame = new Float32Array(32 * 24 * 4);
      for (let i = 0; i < idFrame.length; i++) idFrame[i] = ((i * 37) % 101) / 40.0;
      const resId = b64ToF32(S.accumulateFramesGpu([idFrame], 32, 24, { isLinear: true }).b64);
      let idMaxErr = 0;
      for (let i = 0; i < idFrame.length; i++) {
        if ((i & 3) === 3) continue;
        idMaxErr = Math.max(idMaxErr, Math.abs(resId[i] - idFrame[i]));
      }

      // B: Moving bar trapezoid on GPU (maxErr <= 0.02)
      const fps = 24.0, angleDeg = 180.0, tCenter = 1.0, tOpen = (angleDeg / 360.0) / fps;
      const motionPx = 16.0, vPxS = motionPx / tOpen, wBar = 24.0, x0Center = 64.0;
      const bw = 128, bh = 8, nBar = 24;
      const barTimes = S.sampleTimes(tCenter, fps, angleDeg, nBar);
      const barFrames = barTimes.map((t) => {
        const xc = x0Center + vPxS * (t - tCenter);
        const f = new Float32Array(bw * bh * 4);
        for (let xi = 0; xi < bw; xi++) {
          const x = xi + 0.5;
          const cov = Math.max(0.0, Math.min(1.0, Math.min(x + 0.5, xc + 0.5 * wBar) - Math.max(x - 0.5, xc - 0.5 * wBar)));
          for (let y = 0; y < bh; y++) {
            const p = (y * bw + xi) * 4;
            f[p] = cov; f[p + 1] = cov; f[p + 2] = cov; f[p + 3] = 1.0;
          }
        }
        return f;
      });
      const gotBar = b64ToF32(S.accumulateFramesGpu(barFrames, bw, bh, { isLinear: true }).b64);
      let barMaxErr = 0;
      const aXc = x0Center - 0.5 * motionPx, bXc = x0Center + 0.5 * motionPx;
      for (let xi = 0; xi < bw; xi++) {
        const x = xi + 0.5;
        const analytic = Math.max(0.0, Math.min(x + 0.5 * wBar, bXc) - Math.max(x - 0.5 * wBar, aXc)) / motionPx;
        barMaxErr = Math.max(barMaxErr, Math.abs(gotBar[xi * 4] - analytic));
      }

      // C: Rotating radial spoke on GPU (relErr <= 0.10 at r=70,90,110)
      const omega = 20.0, spokeW = 2.0, sw = 256, sh = 256, cx = 128.0, cy = 128.0, nSpoke = 64;
      const spokeTimes = S.sampleTimes(0.0, fps, angleDeg, nSpoke);
      const spokeFrames = spokeTimes.map((t) => {
        const th = omega * t, ct = Math.cos(th), st = Math.sin(th);
        const f = new Float32Array(sw * sh * 4);
        for (let y = 0; y < sh; y++) {
          const dy = y + 0.5 - cy;
          for (let x = 0; x < sw; x++) {
            const dx = x + 0.5 - cx;
            const along = dx * ct + dy * st;
            const perp = Math.abs(-dx * st + dy * ct);
            const v = (along > 4.0 && perp <= 0.5 * spokeW) ? 1.0 : 0.0;
            const p = (y * sw + x) * 4;
            f[p] = v; f[p + 1] = v; f[p + 2] = v; f[p + 3] = 1.0;
          }
        }
        return f;
      });
      const gotSpoke = b64ToF32(S.accumulateFramesGpu(spokeFrames, sw, sh, { isLinear: true }).b64);
      const spokeErrs = {};
      for (const rTest of [70.0, 90.0, 110.0]) {
        const expected = spokeW / (rTest * omega * tOpen);
        let sum = 0, cnt = 0;
        for (let y = 0; y < sh; y++) {
          const dy = y + 0.5 - cy;
          if (Math.abs(dy) > 1.5) continue;
          for (let x = 0; x < sw; x++) {
            const dx = x + 0.5 - cx;
            if (dx <= 0.0) continue;
            const rr = Math.hypot(dx, dy);
            if (Math.abs(rr - rTest) <= 1.0) { sum += gotSpoke[(y * sw + x) * 4]; cnt++; }
          }
        }
        spokeErrs[rTest] = Math.abs((sum / cnt) - expected) / expected;
      }

      // D: Rolling shutter GPU orientation + centroid parity (sweep=180, angle=180, h=120, n=64)
      const rh = 120, rw = 4, rn = 64, rSweep = 180.0, tC = 2.5;
      const rwMat = S.rowWeights(rn, rh, angleDeg, rSweep);
      const rTimes = S.sampleTimes(tC, fps, angleDeg + rSweep, rn);
      // Put timestamp directly into R channel of uniform image per slice -> accumulated R equals temporal centroid!
      const rollFrames = rTimes.map((t) => {
        const f = new Float32Array(rw * rh * 4);
        for (let i = 0; i < rw * rh; i++) {
          f[i * 4] = t; f[i * 4 + 1] = t; f[i * 4 + 2] = t; f[i * 4 + 3] = 1.0;
        }
        return f;
      });
      const gotRoll = b64ToF32(S.accumulateFramesGpu(rollFrames, rw, rh, { weights: rwMat, isLinear: true }).b64);
      const c0 = gotRoll[0];
      let rollMaxErrS = 0;
      for (let y = 0; y < rh; y++) {
        const gotOff = gotRoll[(y * rw) * 4] - c0;
        const expOff = (y / rh) * (rSweep / 360.0 / fps);
        rollMaxErrS = Math.max(rollMaxErrS, Math.abs(gotOff - expOff));
      }

      return { idMaxErr, barMaxErr, spokeErrs, rollMaxErrS, framePeriod: 1 / fps };
    });

    assert.ok(gpuStats.idMaxErr < 1e-5, `GPU n=1 identity err ${gpuStats.idMaxErr}`);
    assert.ok(gpuStats.barMaxErr <= 0.02, `GPU moving bar trapezoid err ${gpuStats.barMaxErr}`);
    for (const [r, relErr] of Object.entries(gpuStats.spokeErrs)) {
      assert.ok(relErr <= 0.10, `GPU spoke r=${r} relErr=${relErr}`);
    }
    assert.ok(
      gpuStats.rollMaxErrS <= 0.002 * gpuStats.framePeriod,
      `GPU rolling shutter centroid err ${gpuStats.rollMaxErrS} > ${0.002 * gpuStats.framePeriod}`
    );

    // 2. GPU TubeLag moving-point trail continuity (single-sample < 0.2 vs 16-sample shutter > 0.7)
    const trail = await page.evaluate(() => {
      const B = window.__bendr;
      const S = B.shutter;
      const b64ToF32 = (b64) => {
        const bin = atob(b64);
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        return new Float32Array(u8.buffer);
      };
      const w = 128, h = 32, y0 = 16, speed = 12.0, fps = 24.0;
      const setupTube = () => {
        B.resetFull();
        B.setWorkingSpace("linear16f");
        B.setFloat16(true);
        B.setLinearOdt(false);
        B.setSize(w, h);
        B.setSeed(42);
        B.setParam("outModel", 0);
        for (const k of ["curvature", "cornerRound", "vignette", "scanlines", "aperture", "bloom", "halation", "defocus", "crtDynConv"]) {
          B.setParam(k, 0);
        }
        B.setParam("tubeLagModel", 1);
        B.mediaphys.setCrtOverrides({
          rho_rgb: [0.50, 0.32, 0.22],
          static_px: [[0, 0], [0, 0], [0, 0]],
          dynamic_px: [[0, 0], [0, 0], [0, 0]],
          halo: 0.0,
          halo_sigma_px: 0.0,
        });
        B.mediaphys.resetTubeLag();
      };
      const mkPoint = (xPos) => {
        const f = new Float32Array(w * h * 4);
        const x0 = Math.floor(xPos), frac = xPos - x0;
        const setPx = (x, v) => {
          if (x < 0 || x >= w) return;
          const p = (y0 * w + x) * 4;
          f[p] = v; f[p + 1] = v; f[p + 2] = v; f[p + 3] = 1.0;
        };
        setPx(x0, 0.8 * (1.0 - frac));
        setPx(x0 + 1, 0.8 * frac);
        for (let i = 0; i < w * h; i++) f[i * 4 + 3] = 1.0;
        return f;
      };

      setupTube();
      let singleF32 = null;
      for (let k = 0; k < 5; k++) {
        const res = S.accumulateFramesGpu([mkPoint(20.0 + k * speed)], w, h, {
          feedPostShutter: true, outLinear: true, now: 100 + k / fps, dt: 1 / fps,
        });
        singleF32 = b64ToF32(res.b64);
      }
      let sMin = Infinity, sMax = 0;
      for (let x = 20; x < 69; x++) {
        const v = singleF32[(y0 * w + x) * 4];
        if (v < sMin) sMin = v;
        if (v > sMax) sMax = v;
      }

      setupTube();
      let shutF32 = null;
      for (let k = 0; k < 5; k++) {
        const tC = (k + 0.5) / fps;
        const ts = S.sampleTimes(tC, fps, 360.0, 16);
        const subs = ts.map((t) => mkPoint(20.0 + (t * fps) * speed));
        const res = S.accumulateFramesGpu(subs, w, h, {
          feedPostShutter: true, outLinear: true, now: 100 + k / fps, dt: 1 / fps,
        });
        shutF32 = b64ToF32(res.b64);
      }
      let qMin = Infinity, qMax = 0;
      for (let x = 69; x < 79; x++) {
        const v = shutF32[(y0 * w + x) * 4];
        if (v < qMin) qMin = v;
        if (v > qMax) qMax = v;
      }

      return { ratioSingle: sMin / Math.max(1e-12, sMax), ratioShutter: qMin / Math.max(1e-12, qMax) };
    });

    assert.ok(trail.ratioSingle < 0.2, `Expected dotted single trail min/max < 0.2, got ${trail.ratioSingle}`);
    assert.ok(trail.ratioShutter > 0.7, `Expected smooth shutter trail min/max > 0.7, got ${trail.ratioShutter}`);

    // 3. Live BENDR renderShutterAt with animated srcX bar matches linear motion blur + clean console
    const liveRes = await page.evaluate(() => {
      const B = window.__bendr;
      const S = B.shutter;
      const b64ToF32 = (b64) => {
        const bin = atob(b64);
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        return new Float32Array(u8.buffer);
      };
      const w = 128, h = 16;
      const srcBuf = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const on = (x >= 52 && x < 76) ? 255 : 0;
          const p = (y * w + x) * 4;
          srcBuf[p] = on; srcBuf[p + 1] = on; srcBuf[p + 2] = on; srcBuf[p + 3] = 255;
        }
      }
      B.resetFull();
      B.setWorkingSpace("linear16f");
      B.setLinearOdt(false);
      B.setSize(w, h);
      B.setSeed(42);
      B.setParam("outModel", 0);
      for (const k of ["curvature", "cornerRound", "vignette", "scanlines", "aperture", "bloom", "halation", "defocus"]) B.setParam(k, 0);
      B._test.state.stageEnabled.sig = false;
      B._test.state.stageEnabled.col = false;
      B.setChannelImage("A", new ImageData(new Uint8ClampedArray(srcBuf.buffer), w, h));

      const times = S.sampleTimes(1.0, 24.0, 180.0, 24);
      const tOpen = 0.5 / 24.0;
      const motionNorm = 16.0 / (1.5 * w);
      B.renderShutterAt(1.0, 1 / 24, {
        n: 24,
        times,
        onSubframe: (_k, tk) => {
          B.setParam("srcX", ((tk - 1.0) / tOpen) * motionNorm, "A");
        },
        onRestoreCenter: () => { B.setParam("srcX", 0, "A"); },
      });
      const f32 = b64ToF32(B.readFrameF32().b64);
      const midRow = 8 * w;
      return {
        leftEdge: f32[(midRow + 44) * 4],
        centerPlateau: f32[(midRow + 64) * 4],
        rightRamp: f32[(midRow + 76) * 4],
        farRight: f32[(midRow + 100) * 4],
      };
    });
    assert.ok(liveRes.centerPlateau > 0.95, `Expected plateau ~1.0, got ${liveRes.centerPlateau}`);
    assert.ok(liveRes.rightRamp > 0.25 && liveRes.rightRamp < 0.75, `Expected soft ramp ~0.5, got ${liveRes.rightRamp}`);
    assert.ok(liveRes.leftEdge < 0.05 && liveRes.farRight < 0.05);

    // 4. Stateful FB + MIX melt invariance under N=16 subframes vs N=1, blanking alpha preservation, & GL state hygiene
    const statefulCheck = await page.evaluate(() => {
      const B = window.__bendr;
      const S = B.shutter;
      const b64ToF32 = (b64) => {
        const bin = atob(b64);
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        return new Float32Array(u8.buffer);
      };
      const w = 64, h = 64;
      const runFbMelt = (n) => {
        B.resetFull();
        B.setWorkingSpace("linear16f");
        B.setLinearOdt(false);
        B.setSize(w, h);
        B.setSeed(77);
        B.setParam("outModel", 0);
        for (const k of ["curvature", "cornerRound", "vignette", "scanlines", "aperture", "bloom", "halation", "defocus"]) B.setParam(k, 0);
        B.setSource("A", "pattern", { pattern: "bars" });
        B.setParam("fbAmount", 0.55, "A");
        B.setParam("fbZoom", 0.08, "A");
        // Seed frame 0 identically
        B.renderAt(100, 1 / 24);
        if (n <= 1) {
          B.renderAt(100 + 1 / 24, 1 / 24);
        } else {
          const times = S.sampleTimes(100 + 1 / 24, 24, 180, n);
          B.renderShutterAt(100 + 1 / 24, 1 / 24, { n, times });
        }
        const f32 = b64ToF32(B.readFrameF32().b64);
        let sum = 0;
        for (let i = 0; i < f32.length; i += 4) sum += f32[i] + f32[i + 1] + f32[i + 2];
        return sum / (w * h * 3);
      };
      const mean1 = runFbMelt(1);
      const mean16 = runFbMelt(16);

      // Blanking alpha (pan right by 0.25 with edgeMode=0 -> left blanking a=0, right active a=1)
      const ones = new Float32Array(w * h * 4);
      const a0 = new Float32Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const p = (y * w + x) * 4;
          ones[p] = 1; ones[p + 1] = 1; ones[p + 2] = 1; ones[p + 3] = 1;
          const on = x >= 32 ? 1.0 : 0.0;
          a0[p] = on; a0[p + 1] = on; a0[p + 2] = on; a0[p + 3] = on;
        }
      }
      const gl = B._test.getGL();
      const accAlpha = S.accumulateFramesGpu([a0, a0], w, h, { isLinear: true });
      const activeTexAfter = gl.getParameter(gl.ACTIVE_TEXTURE);
      const fboAfter = gl.getParameter(gl.FRAMEBUFFER_BINDING);
      const alphaF32 = b64ToF32(accAlpha.b64);

      return {
        mean1,
        mean16,
        alphaLeft: alphaF32[(32 * w + 8) * 4 + 3],
        alphaRight: alphaF32[(32 * w + 48) * 4 + 3],
        fboClean: fboAfter === null,
        activeTexAfter,
      };
    });
    assert.ok(
      Math.abs(statefulCheck.mean16 - statefulCheck.mean1) < 0.08,
      `FB history compounded across subframes: mean1=${statefulCheck.mean1}, mean16=${statefulCheck.mean16}`
    );
    assert.ok(statefulCheck.alphaLeft < 1e-4, `Expected blanking alpha=0, got ${statefulCheck.alphaLeft}`);
    assert.ok(statefulCheck.alphaRight > 0.999, `Expected active alpha=1, got ${statefulCheck.alphaRight}`);
    assert.equal(statefulCheck.fboClean, true, "accumulateFramesGpu must restore null FBO binding");

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("CLI end-to-end --shutter-angle, --shutter-ramp, multi-layer motion guard & --shutter-strict fail-closed", { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bendr-shutter-cli-"));
  const autoPath = path.join(dir, "auto.json");
  const outFrames = path.join(dir, "frames");
  const outStrict = path.join(dir, "frames_strict");
  try {
    // Multi-layer setup: Channel A static, Channel B (50% mix) pans 16px across open shutter
    // Over 6 frames @ 24fps (duration 0.25s), shutter ramp from frame 1 to frame 4 ->
    // frames 0..1 at 0 deg (n=1), frames 2..3 smoothstep ramp, frames 4..5 at 180 deg with high adaptive n
    fs.writeFileSync(autoPath, JSON.stringify({
      mixTopo: [[0, 1]],
      layOp2: [[0, 0.5]],
      "B:srcX": [[0, 0], [0.25, 0.15]], // ~115 px/s @ W=320 -> ~2.4px per 180deg shutter -> ceil(2.4/0.35)=7 samples
    }));
    const rawJson = execFileSync(process.execPath, [
      CLI,
      "--preset", "CLEAN FEED",
      "--linear-hdr",
      "--seed", "42",
      "--width", "320", "--height", "180", "--fps", "24", "--duration", "0.25",
      "--automate", autoPath,
      "--shutter-angle", "180",
      "--px-per-sample", "0.35",
      "--shutter-n-min", "4", "--shutter-n-max", "64",
      "--shutter-ramp", "1,4",
      "--out-frames", outFrames,
      "--json",
    ], { cwd: ROOT, env: process.env, encoding: "utf8", timeout: 120000 });

    const res = JSON.parse(rawJson);
    assert.equal(res.ok, true);
    assert.equal(res.frames, 6);
    assert.ok(res.shutter, "CLI --json result must report shutter stats");
    assert.equal(res.shutter.log[0].angleDeg, 0);
    assert.equal(res.shutter.log[0].n, 1);
    assert.equal(res.shutter.log[1].angleDeg, 0);
    assert.equal(res.shutter.log[1].n, 1);
    assert.ok(res.shutter.log[2].angleDeg > 0 && res.shutter.log[2].angleDeg < 180);
    assert.equal(res.shutter.log[4].angleDeg, 180);
    assert.equal(res.shutter.log[4].dominantLayer, "chan:B");
    assert.ok(res.shutter.log[4].n >= 6, `Expected adaptive n >= 6 driven by layer B, got ${res.shutter.log[4].n}`);

    // Fail-closed check: extreme pan with --shutter-strict and --shutter-n-max 4 must fail
    const extremeAuto = path.join(dir, "auto_extreme.json");
    fs.writeFileSync(extremeAuto, JSON.stringify({ "A:srcX": [[0, 0], [0.25, 0.8]] }));
    let strictErrOut = "";
    try {
      execFileSync(process.execPath, [
        CLI,
        "--preset", "CLEAN FEED",
        "--linear-hdr",
        "--seed", "42",
        "--width", "320", "--height", "180", "--fps", "24", "--duration", "0.25",
        "--automate", extremeAuto,
        "--shutter-angle", "180",
        "--px-per-sample", "0.35",
        "--shutter-n-min", "4", "--shutter-n-max", "4",
        "--shutter-strict",
        "--out-frames", outStrict,
        "--json",
      ], { cwd: ROOT, env: process.env, encoding: "utf8", stdio: "pipe", timeout: 120000 });
      assert.fail("Expected --shutter-strict to throw when motion exceeds nMax * pxPerSample");
    } catch (err) {
      strictErrOut = `${err.stdout || ""}\n${err.stderr || ""}\n${err.message || ""}`;
    }
    assert.match(strictErrOut, /motion-bound exceeded/i);

    // Fail-closed check with fixed --shutter-subframes 4 (must NOT bypass --shutter-strict)
    let strictSubErr = "";
    try {
      execFileSync(process.execPath, [
        CLI,
        "--preset", "CLEAN FEED",
        "--linear-hdr",
        "--seed", "42",
        "--width", "320", "--height", "180", "--fps", "24", "--duration", "0.25",
        "--automate", extremeAuto,
        "--shutter-angle", "180",
        "--shutter-subframes", "4",
        "--px-per-sample", "0.35",
        "--shutter-strict",
        "--out-frames", outStrict,
        "--json",
      ], { cwd: ROOT, env: process.env, encoding: "utf8", stdio: "pipe", timeout: 120000 });
      assert.fail("Expected --shutter-strict --shutter-subframes 4 to fail closed on excessive motion");
    } catch (err) {
      strictSubErr = `${err.stdout || ""}\n${err.stderr || ""}\n${err.message || ""}`;
    }
    assert.match(strictSubErr, /motion-bound exceeded/i);

    // Rolling shutter (--shutter-sweep) + extraLayers batch job check
    const batchPath = path.join(dir, "batch_shutter.json");
    const outBatchDir = path.join(dir, "batch_frames");
    fs.writeFileSync(batchPath, JSON.stringify({
      defaults: { preset: "CLEAN FEED", linearHdr: true, width: 160, height: 90, fps: 24, duration: 0.125, seed: 42 },
      jobs: [{
        id: "roll_extra",
        shutterAngle: 180,
        shutterSweep: 90,
        pxPerSample: 0.35,
        extraLayers: [{ id: "HeroExt", pointsT0: [[20, 20, 10]], pointsT1: [[34, 20, 10]] }],
        outFrames: outBatchDir,
      }],
    }));
    const batchOut = JSON.parse(execFileSync(process.execPath, [
      CLI, "--batch", batchPath, "--json",
    ], { cwd: ROOT, env: process.env, encoding: "utf8", timeout: 120000 }));
    assert.equal(batchOut.ok, true);
    assert.equal(batchOut.jobs[0].shutter.log[0].sweepDeg, 90);
    assert.equal(batchOut.jobs[0].shutter.log[0].dominantLayer, "HeroExt");
    assert.equal(batchOut.jobs[0].shutter.log[0].n, 40);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
