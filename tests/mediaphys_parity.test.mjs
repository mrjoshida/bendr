/* Physical model parity tests (mediaphys/{tape,exposure,lens,glare,tube,crt}.py & film_stock_gl.py).
   Requires Chromium via PLAYWRIGHT_PATH or playwright package and built index.html (npm run build). */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { resolveChromiumLaunchOpts } from "../cli/lib/worker.js";

const require = createRequire(import.meta.url);
let chromium = null;
for (const cand of [process.env.PLAYWRIGHT_PATH, "playwright"].filter(Boolean)) {
  try { ({ chromium } = require(cand)); break; } catch (_) {}
}
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const INDEX = "file://" + path.resolve(ROOT, "index.html");
const FILM_STOCK_PY = "/Users/joshcaldwell/dev/vantest/workspace/film_kit/film_stock_gl.py";
const skip = chromium ? false : "playwright is not installed";

async function open(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(() => { window.requestAnimationFrame = () => 0; });
  await page.goto(INDEX);
  await page.waitForFunction(() => window.BENDR_API && window.__bendr && window.__bendr.mediaphys);
  return { page, errors };
}

function packGbrapf32(w, h, fn) {
  const plane = w * h;
  const f32 = new Float32Array(plane * 4);
  for (let y = 0; y < h; y++) {
    const glRow = h - 1 - y; // raw_input.js uses UNPACK_FLIP_Y_WEBGL=false (bottom-up rows)
    for (let x = 0; x < w; x++) {
      const i = glRow * w + x;
      const [r, g, b, a = 1.0] = fn(x, y);
      f32[i] = g;
      f32[plane + i] = b;
      f32[2 * plane + i] = r;
      f32[3 * plane + i] = a;
    }
  }
  return Array.from(new Uint8Array(f32.buffer));
}

async function renderGpuFrames(page, { w, h, frames, workingSpace = "srgb8", linearOdt = true, seed = 42, disableLegacyStages = true, setup = null }) {
  return page.evaluate(({ w, h, frames, workingSpace, linearOdt, seed, disableLegacyStages, setupSrc }) => {
    const B = window.__bendr;
    B.resetFull();
    B.setWorkingSpace(workingSpace);
    B.setFloat16(true);
    B.setLinearOdt(linearOdt);
    B.setSize(w, h);
    B.setSeed(seed);
    const setP = (k, v, ch) => {
      if (!B.setParam(k, v, ch)) throw new Error(`setParam failed for ${ch ? ch + ":" : ""}${k}=${v}`);
    };
    if (disableLegacyStages) {
      B._test.state.stageEnabled.sig = false;
      B._test.state.stageEnabled.col = false;
    }
    // Reset default CRT curvature/scanlines/vignette and analog signal noise so only requested physical passes act
    setP("outModel", 0);
    for (const mk of ["curvature", "cornerRound", "vignette", "scanlines", "aperture", "bloom", "halation", "defocus"]) {
      setP(mk, 0);
    }
    for (const ck of [
      "chromaBleed", "rainbow", "dotCrawl", "ringing", "signalNoise", "chromaNoise",
      "hWobble", "jitter", "humBar", "headSwitch", "tapeWow", "genLoss", "glow",
    ]) {
      setP(ck, 0, "A");
    }
    if (setupSrc) {
      const fn = new Function("B", "M", "setP", setupSrc);
      fn(B, B.mediaphys, setP);
    }
    B.resetEngine();

    const outputs = [];
    for (let idx = 0; idx < frames.length; idx++) {
      const fr = frames[idx];
      const bytes = new Uint8Array(fr.bytes);
      B.uploadRawFrame("A", bytes.buffer, w, h, { format: "gbrapf32le", linear: workingSpace === "linear16f" });
      if (fr.beforeRender) {
        new Function("B", "M", "idx", fr.beforeRender)(B, B.mediaphys, idx);
      }
      B.renderAt(fr.t ?? (100.0 + idx / 30), fr.dt ?? (1 / 30));
      const res = B.readFrameF32();
      const raw = atob(res.b64);
      const u8 = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) u8[i] = raw.charCodeAt(i);
      const f32 = new Float32Array(u8.buffer);
      outputs.push({ width: res.width, height: res.height, data: Array.from(f32) });
    }
    return outputs;
  }, { w, h, frames, workingSpace, linearOdt, seed, disableLegacyStages, setupSrc: setup });
}

let browser;
test.before(async () => {
  if (chromium) {
    const glArgs = process.platform === "darwin"
      ? ["--use-gl=angle", "--use-angle=metal", "--enable-webgl", "--ignore-gpu-blocklist"]
      : ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];
    browser = await chromium.launch(resolveChromiumLaunchOpts(chromium, glArgs));
  }
});
test.after(async () => { if (browser) await browser.close(); });

test("tape (sigModel=1) matches mediaphys/tape.py wear, -3dB cutoffs, neutral grey, chroma lag, and ripple timing", { skip }, async () => {
  const { page, errors } = await open(browser);
  try {
    // 1. Pure JS wear & TBE envelope checks
    const jsCheck = await page.evaluate(() => {
      const M = window.__bendr.mediaphys;
      const p0 = M.tapeParamsFromWear(0);
      const p05 = M.tapeParamsFromWear(0.5);
      const p10 = M.tapeParamsFromWear(1.0);
      const envPeak = M.rippleEnvelope(0.12 * Math.log(1 + 0.55 / 0.12), 0.12, 0.55);
      const tau = new Float64Array([0.0, 0.05, 0.10, 0.25]);
      const tbeA = Array.from(M.timeBaseErrorUs(tau, { ripple_us: 0.4, sway_us: 0.1 }, 77, [[0.02, 1.0]]));
      const tbeB = Array.from(M.timeBaseErrorUs(tau, { ripple_us: 0.4, sway_us: 0.1 }, 77, [[0.02, 1.0]]));
      return { p0, p05, p10, envPeak, tbeA, tbeB };
    });
    assert.equal(jsCheck.p0.generations, 0);
    assert.equal(jsCheck.p0.noise_gain, 0);
    assert.equal(jsCheck.p0.comb, 0);
    assert.ok(jsCheck.p10.luma_bw_mhz < jsCheck.p05.luma_bw_mhz);
    assert.ok(jsCheck.p10.chroma_bw_mhz < jsCheck.p05.chroma_bw_mhz);
    assert.ok(Math.abs(jsCheck.envPeak - 1.0) < 1e-6);
    assert.deepEqual(jsCheck.tbeA, jsCheck.tbeB);
    assert.ok(jsCheck.tbeA.some((v) => Math.abs(v) > 1e-4));

    // 2. wear=0 identity on GPU
    const W = 640, H = 64;
    const rampFn = (x, y) => [
      0.1 + 0.8 * (x / (W - 1)),
      0.2 + 0.6 * (y / (H - 1)),
      0.75 - 0.5 * (x / (W - 1)),
      1.0,
    ];
    const rampBytes = packGbrapf32(W, H, rampFn);
    const idOut = await renderGpuFrames(page, {
      w: W, h: H,
      disableLegacyStages: false,
      frames: [{ bytes: rampBytes }],
      setup: `B._test.state.stageEnabled.col = false; setP("sigModel", 1, "A"); setP("tapeWear", 0, "A");`,
    });
    let maxDiff = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const k = (y * W + x) * 4;
        const [rIn, gIn, bIn] = rampFn(x, y);
        maxDiff = Math.max(
          maxDiff,
          Math.abs(idOut[0].data[k] - rIn),
          Math.abs(idOut[0].data[k + 1] - gIn),
          Math.abs(idOut[0].data[k + 2] - bIn),
        );
      }
    }
    assert.ok(maxDiff < 1e-3, `tapeWear=0 identity maxDiff=${maxDiff}`);

    // 3. Neutral grey preserves zero I/Q under full filtering + noise=0
    const greyBytes = packGbrapf32(W, H, () => [0.5, 0.5, 0.5, 1.0]);
    const greyOut = await renderGpuFrames(page, {
      w: W, h: H,
      disableLegacyStages: false,
      frames: [{ bytes: greyBytes }],
      setup: `
        B._test.state.stageEnabled.col = false;
        setP("sigModel", 1, "A");
        setP("tapeWear", 0.6, "A");
        M.setTapeOverrides({ noise_gain: 0, tbe_wow_us: 0, tbe_jitter_us: 0, skew_us: 0, head_switch_us: 0, tracking: 0, dropouts_per_frame: 0 });
      `,
    });
    const plane = W * H;
    let maxChroma = 0;
    for (let i = 0; i < plane; i++) {
      const r = greyOut[0].data[i * 4];
      const g = greyOut[0].data[i * 4 + 1];
      const b = greyOut[0].data[i * 4 + 2];
      const I = 0.5959 * r - 0.2746 * g - 0.3213 * b;
      const Q = 0.2115 * r - 0.5227 * g + 0.3112 * b;
      maxChroma = Math.max(maxChroma, Math.abs(I), Math.abs(Q));
    }
    assert.ok(maxChroma < 1e-4, `neutral grey max |I|,|Q|=${maxChroma}`);

    // 4. Luma -3dB @ 157.8 cyc/width (+-8%) and Chroma I -3dB @ 26.3 cyc/width (+-10%) on GPU
    const findCutoffCyc = async ({ isLuma, freqs }) => {
      const setupOv = `
        setP("sigModel", 1, "A");
        setP("tapeWear", 0.35, "A");
        M.setTapeOverrides({
          luma_bw_mhz: 3.0, chroma_bw_mhz: 0.5, luma_order: 4, chroma_order: 2,
          generations: 1, peaking: 0, comb: 0, chroma_lag_us: 0,
          noise_gain: 0, tbe_wow_us: 0, tbe_jitter_us: 0, skew_us: 0,
          head_switch_us: 0, tracking: 0, dropouts_per_frame: 0,
        });
      `;
      const framesSpec = freqs.map((cyc) => ({
        bytes: packGbrapf32(W, H, (x) => {
          const s = Math.sin((2 * Math.PI * cyc * (x + 0.5)) / W);
          if (isLuma) {
            const v = 0.5 + 0.35 * s;
            return [v, v, v, 1.0];
          }
          // Pure I carrier: RGB = Y + 0.956*I, Y - 0.272*I, Y - 1.106*I (kept strictly in [0.05, 0.95])
          const iSig = 0.25 * s;
          return [0.5 + 0.956 * iSig, 0.5 - 0.272 * iSig, 0.5 - 1.106 * iSig, 1.0];
        }),
      }));
      const outs = await renderGpuFrames(page, {
        w: W, h: H, disableLegacyStages: false, frames: framesSpec,
        setup: `B._test.state.stageEnabled.col = false;\n${setupOv}`,
      });
      const gains = outs.map((o) => {
        const y0 = 24, y1 = 40, x0 = Math.floor(W * 0.2), x1 = Math.floor(W * 0.85);
        let mn = Infinity, mx = -Infinity;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const k = (y * W + x) * 4;
            const r = o.data[k], g = o.data[k + 1], b = o.data[k + 2];
            const val = isLuma
              ? (0.299 * r + 0.587 * g + 0.114 * b)
              : (0.5959 * r - 0.2746 * g - 0.3213 * b);
            if (val < mn) mn = val;
            if (val > mx) mx = val;
          }
        }
        return (mx - mn) / (isLuma ? 0.70 : 0.50);
      });
      // Linearly interpolate -3dB point (1 / sqrt(2) = 0.7071)
      const target = Math.SQRT1_2;
      for (let idx = 1; idx < gains.length; idx++) {
        if ((gains[idx - 1] >= target && gains[idx] <= target) || idx === gains.length - 1) {
          const t = (target - gains[idx - 1]) / (gains[idx] - gains[idx - 1] || -1e-6);
          return freqs[idx - 1] + t * (freqs[idx] - freqs[idx - 1]);
        }
      }
      return NaN;
    };

    const lumaFc = await findCutoffCyc({ isLuma: true, freqs: [130, 145, 157.8, 170, 185] });
    assert.ok(Math.abs(lumaFc - 157.8) / 157.8 <= 0.08, `Luma -3dB ${lumaFc.toFixed(2)} not within +-8% of 157.8`);

    const chromaFc = await findCutoffCyc({ isLuma: false, freqs: [18, 23, 26.3, 30, 36] });
    assert.ok(Math.abs(chromaFc - 26.3) / 26.3 <= 0.10, `Chroma -3dB ${chromaFc.toFixed(2)} not within +-10% of 26.3`);

    // 5. Chroma lag: 0.45 us -> 0.45 * W / 52.6 +- 1 px relative to luma step
    const lagUs = 0.45;
    const stepBytes = packGbrapf32(W, H, (x) => {
      const a = x >= W / 2 ? 1.0 : 0.0;
      const Y = 0.25 + 0.5 * a;
      const I = 0.22 * a;
      return [Y + 0.956 * I, Y - 0.272 * I, Y - 1.106 * I, 1.0];
    });
    const lagOut = await renderGpuFrames(page, {
      w: W, h: H,
      disableLegacyStages: false,
      frames: [{ bytes: stepBytes }],
      setup: `
        B._test.state.stageEnabled.col = false;
        setP("sigModel", 1, "A");
        setP("tapeWear", 0.35, "A");
        M.setTapeOverrides({
          luma_bw_mhz: 1e7, chroma_bw_mhz: 1e7, chroma_lag_us: ${lagUs},
          generations: 1, peaking: 0, comb: 0,
          noise_gain: 0, tbe_wow_us: 0, tbe_jitter_us: 0, skew_us: 0,
          head_switch_us: 0, tracking: 0, dropouts_per_frame: 0,
        });
      `,
    });
    const findEdgeX = (isLuma) => {
      const y = Math.floor(H / 2);
      const vals = [];
      for (let x = 0; x < W; x++) {
        const k = (y * W + x) * 4;
        const r = lagOut[0].data[k], g = lagOut[0].data[k + 1], b = lagOut[0].data[k + 2];
        vals.push(isLuma ? (0.299 * r + 0.587 * g + 0.114 * b) : (0.5959 * r - 0.2746 * g - 0.3213 * b));
      }
      const mid = 0.5 * (vals[10] + vals[W - 10]);
      for (let x = 1; x < W; x++) {
        if (vals[x] >= mid && vals[x - 1] < mid) {
          return (x - 1) + (mid - vals[x - 1]) / (vals[x] - vals[x - 1] || 1);
        }
      }
      return NaN;
    };
    const measuredLag = findEdgeX(false) - findEdgeX(true);
    const expectedLag = (lagUs * W) / 52.6;
    assert.ok(Math.abs(measuredLag - expectedLag) <= 1.0, `Chroma lag=${measuredLag.toFixed(3)} vs expected=${expectedLag.toFixed(3)}`);

    // 6. rippleBurst with sigModel=1 & tapeWear=0 executes (non-identity shift vs rippleBurst=0) + multi-gen / Infinity SNR safety
    const r0 = await renderGpuFrames(page, {
      w: 256, h: 64, disableLegacyStages: false,
      frames: [{ bytes: packGbrapf32(256, 64, (x) => (x > 128 ? [0.8, 0.8, 0.8, 1] : [0.2, 0.2, 0.2, 1])) }],
      setup: `B._test.state.stageEnabled.col = false; setP("sigModel", 1, "A"); setP("tapeWear", 0, "A"); setP("rippleBurst", 0, "A");`,
    });
    const r1 = await renderGpuFrames(page, {
      w: 256, h: 64, disableLegacyStages: false,
      frames: [{ bytes: packGbrapf32(256, 64, (x) => (x > 128 ? [0.8, 0.8, 0.8, 1] : [0.2, 0.2, 0.2, 1])) }],
      setup: `
        B._test.state.stageEnabled.col = false;
        setP("sigModel", 1, "A"); setP("tapeWear", 0, "A"); setP("rippleBurst", 0.8, "A");
        M.setSyncOverrides({ rippleEvents: [[0.0, 1.0]], t_s: 0.004 });
      `,
    });
    let maxRipDiff = 0;
    for (let i = 0; i < r0[0].data.length; i++) maxRipDiff = Math.max(maxRipDiff, Math.abs(r0[0].data[i] - r1[0].data[i]));
    assert.ok(maxRipDiff > 0.05, `rippleBurst with sigModel=1 must shift scanlines (maxRipDiff=${maxRipDiff})`);

    const [multiGenOut] = await renderGpuFrames(page, {
      w: 256, h: 64, disableLegacyStages: false,
      frames: [{ bytes: packGbrapf32(256, 64, (x) => (x > 128 ? [0.8, 0.4, 0.2, 1] : [0.1, 0.2, 0.3, 1])) }],
      setup: `
        B._test.state.stageEnabled.col = false;
        setP("sigModel", 1, "A"); setP("tapeWear", 0.9, "A");
        M.setTapeOverrides({ luma_snr_db: Infinity, tracking: 0.5 });
      `,
    });
    for (let i = 0; i < multiGenOut.data.length; i++) {
      assert.ok(Number.isFinite(multiGenOut.data[i]), `multi-gen tape produced non-finite value at ${i}`);
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test("glare (psf_mix) conserves energy, preserves centroid, and matches analytic core weight", { skip }, async () => {
  const { page, errors } = await open(browser);
  try {
    const jsCheck = await page.evaluate(() => {
      const M = window.__bendr.mediaphys;
      let badWeight = false;
      try { M.validatePsfMix([[0.5, 0], [0.4, 3]]); } catch (_) { badWeight = true; }
      return { badWeight, id: M.validatePsfMix([[1, 0]]) };
    });
    assert.equal(jsCheck.badWeight, true);
    assert.deepEqual(jsCheck.id, [[1, 0]]);

    const W = 128, H = 128;
    const cx = 64, cy = 64;
    const ptBytes = packGbrapf32(W, H, (x, y) => (x === cx && y === cy ? [10.0, 6.0, 4.0, 1.0] : [0, 0, 0, 1.0]));
    const comps = [[0.85, 0.0], [0.10, 4.0], [0.05, 10.0]];
    const [out] = await renderGpuFrames(page, {
      w: W, h: H,
      workingSpace: "linear16f",
      linearOdt: false,
      frames: [{ bytes: ptBytes }],
      setup: `setP("lensPsfModel", 1); M.setGlareComponents(${JSON.stringify(comps)});`,
    });

    let sumR = 0, sumG = 0, sumB = 0, mx = 0, my = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const k = (y * W + x) * 4;
        const r = out.data[k], g = out.data[k + 1], b = out.data[k + 2];
        sumR += r; sumG += g; sumB += b;
        mx += x * r; my += y * r;
      }
    }
    assert.ok(Math.abs(sumR - 10.0) / 10.0 < 5e-4, `energy R=${sumR}`);
    assert.ok(Math.abs(sumG - 6.0) / 6.0 < 5e-4, `energy G=${sumG}`);
    assert.ok(Math.abs(sumB - 4.0) / 4.0 < 5e-4, `energy B=${sumB}`);
    const errX = Math.abs(mx / sumR - cx);
    const errY = Math.abs(my / sumR - cy);
    assert.ok(errX < 0.01 && errY < 0.01, `centroid drift (${errX}, ${errY})`);

    const centerVal = out.data[(cy * W + cx) * 4] / 10.0;
    const expectedCore = 0.85 + 0.10 / (2 * Math.PI * 16) + 0.05 / (2 * Math.PI * 100);
    assert.ok(Math.abs(centerVal - expectedCore) < 1e-3, `center weight ${centerVal} vs ${expectedCore}`);

    // > 3 components + large sigma (> 20) pyramid path
    const comps4 = [[0.70, 0.0], [0.10, 2.0], [0.10, 6.0], [0.10, 24.0]];
    const PW = 160, PH = 160;
    const ptBig = packGbrapf32(PW, PH, (x, y) => (x === 80 && y === 80 ? [10.0, 6.0, 4.0, 1.0] : [0, 0, 0, 1.0]));
    const [out4] = await renderGpuFrames(page, {
      w: PW, h: PH, workingSpace: "linear16f", linearOdt: false,
      frames: [{ bytes: ptBig }],
      setup: `setP("lensPsfModel", 1); M.setGlareComponents(${JSON.stringify(comps4)});`,
    });
    let sum4 = 0, mx4 = 0, my4 = 0;
    for (let y = 0; y < PH; y++) {
      for (let x = 0; x < PW; x++) {
        const r = out4.data[(y * PW + x) * 4];
        sum4 += r; mx4 += x * r; my4 += y * r;
      }
    }
    assert.ok(Math.abs(sum4 - 10.0) / 10.0 < 5e-3, `4-comp glare energy=${sum4}`);
    assert.ok(Math.abs(mx4 / sum4 - 80) < 0.05 && Math.abs(my4 / sum4 - 80) < 0.05, `4-comp centroid drift`);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test("lens (disc_psf + cocDiameterPx) matches CoC formula, identity, constant field, energy, and disc area/flatness", { skip }, async () => {
  const { page, errors } = await open(browser);
  try {
    const coc = await page.evaluate(() => {
      const M = window.__bendr.mediaphys;
      return {
        c1280: M.cocDiameterPx(58, 2, 0.5, Infinity, 36, 1280),
        psf0: Array.from(M.buildDiscPsf(0).data),
      };
    });
    assert.ok(Math.abs(coc.c1280 - 135.3) <= 0.3, `cocDiameterPx=${coc.c1280}`);
    assert.deepEqual(coc.psf0, [1]);

    const W = 96, H = 96;
    const constVal = [0.25, 0.5, 0.75];
    const constBytes = packGbrapf32(W, H, () => [...constVal, 1.0]);
    const [constOut] = await renderGpuFrames(page, {
      w: W, h: H, workingSpace: "linear16f", linearOdt: false,
      frames: [{ bytes: constBytes }],
      setup: `setP("lensPsfModel", 1); setP("cocPx", 15);`,
    });
    let maxConstErr = 0;
    for (let i = 0; i < W * H; i++) {
      maxConstErr = Math.max(
        maxConstErr,
        Math.abs(constOut.data[i * 4] - constVal[0]),
        Math.abs(constOut.data[i * 4 + 1] - constVal[1]),
        Math.abs(constOut.data[i * 4 + 2] - constVal[2]),
      );
    }
    assert.ok(maxConstErr <= 1e-3, `constant field err=${maxConstErr}`);

    // Impulse test: d = 15 px
    const diam = 15;
    const ptBytes = packGbrapf32(W, H, (x, y) => (x === 48 && y === 48 ? [100, 100, 100, 1] : [0, 0, 0, 1]));
    const [ptOut] = await renderGpuFrames(page, {
      w: W, h: H, workingSpace: "linear16f", linearOdt: false,
      frames: [{ bytes: ptBytes }],
      setup: `setP("lensPsfModel", 1); setP("cocPx", ${diam});`,
    });
    let total = 0;
    const centerVal = ptOut.data[(48 * W + 48) * 4];
    let area = 0;
    let minInterior = Infinity, maxInterior = -Infinity;
    const rIn = 0.5 * diam - 1.5;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const v = ptOut.data[(y * W + x) * 4];
        total += v;
        if (v > 0.5 * centerVal) area++;
        const dist = Math.hypot(x - 48, y - 48);
        if (dist <= rIn) {
          minInterior = Math.min(minInterior, v);
          maxInterior = Math.max(maxInterior, v);
        }
      }
    }
    const targetArea = Math.PI * (0.5 * diam) ** 2;
    assert.ok(Math.abs(total - 100) / 100 < 1e-3, `disc energy=${total}`);
    assert.ok(Math.abs(area - targetArea) / targetArea <= 0.03, `disc area=${area} vs ${targetArea}`);
    assert.ok((maxInterior - minInterior) / centerVal <= 0.05, `interior flatness ${(maxInterior - minInterior) / centerVal}`);

    // cocPx > 46 (scale=2) + glareVeil combined regression (must stay full-res, non-black, and energy-conserving)
    const CW = 128, CH = 128;
    const bigSpot = packGbrapf32(CW, CH, (x, y) => (Math.hypot(x - 64, y - 64) <= 2 ? [10, 6, 4, 1] : [0.1, 0.1, 0.1, 1]));
    const [comboOut] = await renderGpuFrames(page, {
      w: CW, h: CH, workingSpace: "linear16f", linearOdt: false,
      frames: [{ bytes: bigSpot }],
      setup: `setP("lensPsfModel", 1); setP("cocPx", 60); setP("glareVeil", 0.5);`,
    });
    let bgCorner = comboOut.data[0];
    let bgBottomRight = comboOut.data[((CH - 1) * CW + (CW - 1)) * 4];
    assert.ok(bgCorner > 0.05 && bgBottomRight > 0.05, `cocPx=60+glareVeil corners must not blacken (${bgCorner}, ${bgBottomRight})`);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test("tubeLag and crtDynConv match exact rho^k decay, energy conservation, and r^2 corner shift", { skip }, async () => {
  const { page, errors } = await open(browser);
  try {
    const jsCheck = await page.evaluate(() => {
      const M = window.__bendr.mediaphys;
      return {
        p10: M.prerollFrames([0.50, 0.32, 0.22], 1e-3),
        p12: M.prerollFrames([0.55, 0.35, 0.30], 1e-3),
      };
    });
    assert.equal(jsCheck.p10, 10);
    assert.equal(jsCheck.p12, 12);

    // 1. TubeLag impulse decay + energy conservation in linear light
    const W = 32, H = 32;
    const rho = [0.50, 0.32, 0.22];
    const ones = packGbrapf32(W, H, () => [1, 1, 1, 1]);
    const zeros = packGbrapf32(W, H, () => [0, 0, 0, 1]);
    const N = 20;
    const seq = [ones, ...Array.from({ length: N - 1 }, () => zeros)].map((bytes) => ({ bytes }));
    const outs = await renderGpuFrames(page, {
      w: W, h: H, workingSpace: "linear16f", linearOdt: false,
      frames: seq,
      setup: `
        setP("tubeLagModel", 1);
        M.setCrtOverrides({ rho_rgb: [0.50, 0.32, 0.22], static_px: [[0,0],[0,0],[0,0]], dynamic_px: [[0,0],[0,0],[0,0]], halo: 0 });
      `,
    });
    const idx = (16 * W + 16) * 4;
    const sums = [0, 0, 0];
    for (let k = 0; k < N; k++) {
      for (let c = 0; c < 3; c++) {
        const got = outs[k].data[idx + c];
        const expected = (1 - rho[c]) * Math.pow(rho[c], k);
        assert.ok(Math.abs(got - expected) < 5e-4, `k=${k} ch=${c}: got=${got} expected=${expected}`);
        sums[c] += got;
      }
    }
    for (let c = 0; c < 3; c++) {
      const analyticPartial = 1 - Math.pow(rho[c], N);
      assert.ok(Math.abs(sums[c] - analyticPartial) < 2e-3, `energy ch=${c}: sum=${sums[c]} vs ${analyticPartial}`);
    }

    // 2. CRT corner r^2 misconvergence displacement within +-0.05 px
    const CW = 256, CH = 144;
    const dotX = 224, dotY = 18; // near top-right corner -> large r^2
    const dotBytes = packGbrapf32(CW, CH, (x, y) => {
      const d2 = (x - dotX) ** 2 + (y - dotY) ** 2;
      const v = 0.9 * Math.exp(-0.5 * d2 / 2.25); // sigma = 1.5 px smooth Gaussian dot
      return [v, v, v, 1.0];
    });
    const staticPx = [[2.0, 0.0], [0.0, 0.0], [-2.0, 0.0]];
    const dynamicPx = [[4.0, 1.0], [0.0, 0.0], [-4.0, -1.0]];
    const [convOut] = await renderGpuFrames(page, {
      w: CW, h: CH, workingSpace: "srgb8", linearOdt: true,
      frames: [{ bytes: dotBytes }],
      setup: `
        setP("tubeLagModel", 0);
        setP("crtDynConv", 1);
        M.setCrtOverrides({ rho_rgb: [0,0,0], static_px: ${JSON.stringify(staticPx)}, dynamic_px: ${JSON.stringify(dynamicPx)}, halo: 0 });
      `,
    });

    const centroid = (ch) => {
      let sx = 0, sy = 0, sw = 0;
      for (let y = 0; y < 45; y++) {
        for (let x = CW - 60; x < CW; x++) {
          const w = convOut.data[(y * CW + x) * 4 + ch];
          sx += x * w; sy += y * w; sw += w;
        }
      }
      return [sx / sw, sy / sw];
    };
    const [gx, gy] = centroid(1);
    const [rx, ry] = centroid(0);
    const [bx, by] = centroid(2);

    const xc = 0.5 * (CW - 1), yc = 0.5 * (CH - 1);
    const r2At = (x, y) => {
      const nx = (x - xc) / xc, ny = (y - yc) / yc;
      return nx * nx + ny * ny;
    };
    const r2R = r2At(rx, ry);
    const r2B = r2At(bx, by);
    const expRx = staticPx[0][0] + dynamicPx[0][0] * r2R;
    const expRy = staticPx[0][1] + dynamicPx[0][1] * r2R;
    const expBx = staticPx[2][0] + dynamicPx[2][0] * r2B;
    const expBy = staticPx[2][1] + dynamicPx[2][1] * r2B;

    assert.ok(Math.abs((rx - gx) - expRx) <= 0.05, `R dx=${rx - gx} vs ${expRx}`);
    assert.ok(Math.abs((ry - gy) - expRy) <= 0.05, `R dy=${ry - gy} vs ${expRy}`);
    assert.ok(Math.abs((bx - gx) - expBx) <= 0.05, `B dx=${bx - gx} vs ${expBx}`);
    assert.ok(Math.abs((by - gy) - expBy) <= 0.05, `B dy=${by - gy} vs ${expBy}`);

    // 3. Full RgbCrt faceplate halation + tubeLagModel toggle 1 -> 0 -> 1 reset safety
    const HW = 96, HH = 96;
    const boxBytes = packGbrapf32(HW, HH, (x, y) => (x >= 40 && x <= 55 && y >= 40 && y <= 55 ? [1, 1, 1, 1] : [0, 0, 0, 1]));
    const [haloOut] = await renderGpuFrames(page, {
      w: HW, h: HH, workingSpace: "srgb8", linearOdt: true,
      frames: [{ bytes: boxBytes }],
      setup: `
        setP("tubeLagModel", 1);
        setP("crtDynConv", 1);
        M.setCrtOverrides({ rho_rgb: [0,0,0], static_px: [[0,0],[0,0],[0,0]], dynamic_px: [[0,0],[0,0],[0,0]], halo: 0.25, halo_sigma_px: 5.0 });
      `,
    });
    const outsideHaloVal = haloOut.data[(48 * HW + 33) * 4]; // 7px outside box
    assert.ok(outsideHaloVal > 1e-4, `CRT faceplate halation must bleed outside bright box (got ${outsideHaloVal})`);

    const togSeq = [
      { bytes: packGbrapf32(32, 32, () => [1, 1, 1, 1]) },
      { bytes: packGbrapf32(32, 32, () => [1, 1, 1, 1]), beforeRender: `B.setParam("tubeLagModel", 0); B.setParam("phosphor", 0.9);` },
      { bytes: packGbrapf32(32, 32, () => [1, 1, 1, 1]), beforeRender: `B.setParam("tubeLagModel", 1); B.setParam("phosphor", 0);` },
    ];
    const togOuts = await renderGpuFrames(page, {
      w: 32, h: 32, workingSpace: "linear16f", linearOdt: false,
      frames: togSeq,
      setup: `
        setP("tubeLagModel", 1);
        M.setCrtOverrides({ rho_rgb: [0.50, 0.32, 0.22], static_px: [[0,0],[0,0],[0,0]], dynamic_px: [[0,0],[0,0],[0,0]], halo: 0 });
      `,
    });
    assert.ok(Math.abs(togOuts[2].data[(16 * 32 + 16) * 4] - 0.50) < 1e-3, `toggle 1->0->1 must reset lag cleanly (got ${togOuts[2].data[(16 * 32 + 16) * 4]})`);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test("exposure leaks (leakModel=1) match edge/perf periodicity, transport streak conservation, and GPU linear addition", { skip }, async () => {
  const { page, errors } = await open(browser);
  try {
    const jsCheck = await page.evaluate(() => {
      const M = window.__bendr.mediaphys;
      const W = 96, H = 64;
      const f0 = M.edgeLeakField(H, W, 0, 0.25, 0.37, 13);
      const f1 = M.edgeLeakField(H, W, 0, 0.25, 1.37, 13);
      const p0 = M.perforationLeakField(H, W, 0, 4, 0.06, 0.09, 0.25, 0.22, 99);
      let maxPeriodDiff = 0, edgeMax = 0, perfMax = 0;
      for (let i = 0; i < f0.length; i++) {
        maxPeriodDiff = Math.max(maxPeriodDiff, Math.abs(f0[i] - f1[i]));
        if (f0[i] > edgeMax) edgeMax = f0[i];
        if (p0[i] > perfMax) perfMax = p0[i];
      }
      const strk = M.transportStreak(f0, H, W, 0.15);
      let sumIn = 0, sumOut = 0;
      for (let i = 0; i < f0.length; i++) { sumIn += f0[i]; sumOut += strk[i]; }
      const sch = Array.from({ length: 10 }, (_, k) => M.rolloutSchedule(k, 10, 0.8, 3.0));
      return { maxPeriodDiff, edgeMax, perfMax, sumIn, sumOut, sch, fog: M.backsideFogRgb(), frontFog: M.frontsideFogRgb() };
    });
    assert.ok(jsCheck.maxPeriodDiff < 1e-6);
    assert.ok(Math.abs(jsCheck.edgeMax - 1.0) < 1e-4);
    assert.ok(Math.abs(jsCheck.perfMax - 1.0) < 1e-4);
    assert.ok(Math.abs(jsCheck.sumOut - jsCheck.sumIn) <= 1e-5 * jsCheck.sumIn);
    assert.equal(jsCheck.sch.length, 10);
    for (let i = 1; i < jsCheck.sch.length; i++) {
      assert.ok(jsCheck.sch[i].level > jsCheck.sch[i - 1].level, `non-monotone rollout level at ${i}`);
      assert.ok(jsCheck.sch[i].penetrationFrac > jsCheck.sch[i - 1].penetrationFrac, `non-monotone penetration at ${i}`);
    }
    assert.ok(Math.abs(jsCheck.sch[9].level - 0.8) < 1e-6);
    assert.ok(Math.abs(jsCheck.sch[9].penetrationFrac - 0.50) < 1e-6);

    const W = 96, H = 64;
    const blkBytes = packGbrapf32(W, H, () => [0, 0, 0, 1]);
    const [leakOut] = await renderGpuFrames(page, {
      w: W, h: H, workingSpace: "linear16f", linearOdt: false,
      frames: [{ bytes: blkBytes }],
      setup: `
        setP("leakModel", 1);
        setP("lightLeak", 0.5);
        M.setLeakOverrides({ side: 0, perfs: 0, rollPhase: 0.25, penetrationFrac: 0.25, travelFrac: 0, seed: 42, frontside: false });
      `,
    });
    let maxR = 0, maxG = 0, maxB = 0;
    for (let i = 0; i < W * H; i++) {
      maxR = Math.max(maxR, leakOut.data[i * 4]);
      maxG = Math.max(maxG, leakOut.data[i * 4 + 1]);
      maxB = Math.max(maxB, leakOut.data[i * 4 + 2]);
    }
    assert.ok(Math.abs(maxR - 0.5 * jsCheck.fog[0]) < 1e-3, `R peak ${maxR} vs ${0.5 * jsCheck.fog[0]}`);
    assert.ok(Math.abs(maxG - 0.5 * jsCheck.fog[1]) < 1e-3, `G peak ${maxG} vs ${0.5 * jsCheck.fog[1]}`);
    assert.ok(Math.abs(maxB - 0.5 * jsCheck.fog[2]) < 1e-3, `B peak ${maxB} vs ${0.5 * jsCheck.fog[2]}`);

    // GPU perforation + left-edge + transportStreak + downscaled field (320x180 > 256 cap) + frontside tint
    const LW = 320, LH = 180;
    const [perfOut] = await renderGpuFrames(page, {
      w: LW, h: LH, workingSpace: "linear16f", linearOdt: false,
      frames: [{ bytes: packGbrapf32(LW, LH, () => [0, 0, 0, 1]) }],
      setup: `
        setP("leakModel", 1);
        setP("lightLeak", 0.6);
        M.setLeakOverrides({ side: 1, perfs: 1, rollPhase: 0.25, penetrationFrac: 0.25, travelFrac: 0.1, seed: 42, frontside: true });
      `,
    });
    let leftMaxR = 0, rightMaxR = 0, leftMaxB = 0;
    for (let y = 0; y < LH; y++) {
      leftMaxR = Math.max(leftMaxR, perfOut.data[(y * LW + 1) * 4]);
      leftMaxB = Math.max(leftMaxB, perfOut.data[(y * LW + 1) * 4 + 2]);
      rightMaxR = Math.max(rightMaxR, perfOut.data[(y * LW + (LW - 2)) * 4]);
    }
    assert.ok(leftMaxR > 0.2 && leftMaxR > rightMaxR * 5, `left edge perf leak expected (L=${leftMaxR}, R=${rightMaxR})`);
    assert.ok(Math.abs(leftMaxB / leftMaxR - jsCheck.frontFog[2] / jsCheck.frontFog[0]) < 0.02, `frontside tint mismatch`);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test("filmStock matches Python film_stock_gl.py <= 1e-3 across all 4 stock presets and deterministic grain", { skip }, async () => {
  const { page, errors } = await open(browser);
  try {
    const W = 320, H = 180;
    const q16 = (x) => Math.floor(x * 1024) / 1024; // exact in HALF_FLOAT across [0, 1]
    // Generate smooth colorful frame + smooth specular highlight spot (sigma=20 px)
    const imgF32 = new Float32Array(W * H * 3);
    const inBytes = packGbrapf32(W, H, (x, y) => {
      const u = (x + 0.5) / W;
      const v = (y + 0.5) / H;
      const spot = Math.exp(-(((x - 160) ** 2 + (y - 90) ** 2) / (2 * 20.0 * 20.0)));
      const r = q16(Math.min(1.0, 0.12 + 0.45 * u + 0.43 * spot));
      const g = q16(Math.min(1.0, 0.08 + 0.42 * v + 0.48 * spot));
      const b = q16(Math.min(1.0, 0.15 + 0.35 * (1 - u) + 0.46 * spot));
      const idx = (y * W + x) * 3;
      imgF32[idx] = r; imgF32[idx + 1] = g; imgF32[idx + 2] = b;
      return [r, g, b, 1.0];
    });

    const presets = [
      [1, "vision3_250d"],
      [2, "vision3_500t"],
      [3, "pilot_16mm_pro"],
      [4, "kodak_2383_warm"],
    ];

    // Cross-validate against Python film_stock_gl.py ModernGL-centered bilinear sampling AND unmodified _process_numpy
    const pyScript = `
import importlib.util, json, sys, math
import numpy as np
spec = importlib.util.spec_from_file_location("film_stock_gl", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
def gl_sample_2d(arr, out_h, out_w):
    sh, sw = arr.shape[:2]
    ys = np.clip((np.arange(out_h, dtype=np.float32) + 0.5) * (sh / out_h) - 0.5, 0.0, sh - 1.0)
    xs = np.clip((np.arange(out_w, dtype=np.float32) + 0.5) * (sw / out_w) - 0.5, 0.0, sw - 1.0)
    y0 = np.floor(ys).astype(np.int32); x0 = np.floor(xs).astype(np.int32)
    y1 = np.minimum(y0 + 1, sh - 1); x1 = np.minimum(x0 + 1, sw - 1)
    wy = (ys - y0)[:, None]; wx = (xs - x0)[None, :]
    return (arr[y0[:,None], x0[None,:]]*(1-wx) + arr[y0[:,None], x1[None,:]]*wx)*(1-wy) + (arr[y1[:,None], x0[None,:]]*(1-wx) + arr[y1[:,None], x1[None,:]]*wx)*wy
W, H = int(sys.argv[2]), int(sys.argv[3])
raw = np.frombuffer(sys.stdin.buffer.read(), dtype=np.float32).reshape((H, W, 3))
results = {}
cpu_u8 = None
for name in json.loads(sys.argv[4]):
    p = mod._resolve_params(name, {"grain_amp": 0.0})
    if name == "vision3_250d":
        cpu_u8 = (mod._process_numpy(raw, p, is_linear=False, frame_idx=0).astype(np.float32) / 255.0).ravel().tolist()
    scale_w = W / 1280.0
    c = np.clip(raw, 0.0, 1.0).astype(np.float32)
    src_max = np.max(c, axis=2)
    lin = np.where(c <= 0.04045, c / 12.92, np.power(np.maximum((c + 0.055) / 1.055, 0.0), 2.4))
    scale = 1.0 + p["hdr_boost"] * mod._smoothstep(0.48, 1.0, src_max) / np.maximum(0.14, 1.0 - 0.86 * np.minimum(src_max, 0.96))
    lin_orig = lin * scale[:, :, None]
    blurred_mtf = mod._gauss_2d_np(lin_orig, max(0.35, 0.75 * scale_w), zero_pad=False)
    lin_mtf = np.maximum(lin_orig - (lin_orig - blurred_mtf) * p["mtf"], 0.0)
    mx = np.max(lin_mtf, axis=2)
    t_hal = p["hal_thresh"]
    exc = np.maximum(lin_mtf - t_hal, 0.0) * mod._smoothstep(t_hal * 0.7, t_hal * 1.4, mx)[:, :, None]
    excite = 0.55 * exc[:, :, 0] + 0.35 * exc[:, :, 1] + 0.10 * exc[:, :, 2] + 0.25 * np.max(exc, axis=2)
    hal_core = mod._gauss_2d_np(excite, max(1.0, 3.0 * scale_w), zero_pad=True)
    hal_mid_ds = mod._gauss_2d_np(gl_sample_2d(hal_core, H // 2, W // 2), max(1.5, 5.81 * scale_w), zero_pad=True)
    hal_wide_ds = mod._gauss_2d_np(gl_sample_2d(hal_mid_ds, H // 4, W // 4), max(2.0, 8.485 * scale_w), zero_pad=True)
    hal_mid = gl_sample_2d(hal_mid_ds, H, W)
    hal_wide = gl_sample_2d(hal_wide_ds, H, W)
    hal = 0.48 * hal_core[:, :, None] * np.array([1.00, 0.36, 0.04], np.float32) + 0.36 * hal_mid[:, :, None] * np.array([1.00, 0.13, 0.015], np.float32) + 0.16 * hal_wide[:, :, None] * np.array([1.00, 0.04, 0.005], np.float32)
    col = lin_mtf + p["hal_strength"] * hal
    mat = np.array([[1.04, 0.01, -0.05], [-0.02, 1.04, -0.02], [-0.04, 0.02, 0.96]], np.float32)
    print_col = np.maximum(col @ mat.T, 0.0)
    col = col * (1.0 - p["warmth"]) + print_col * p["warmth"]
    mx_h = np.max(col, axis=2)
    luma_lin = col[:, :, 0] * 0.2126 + col[:, :, 1] * 0.7152 + col[:, :, 2] * 0.0722
    sat_roll = mod._smoothstep(1.05, 3.60, mx_h)[:, :, None] * 0.38
    incand = luma_lin[:, :, None] * np.array([1.02, 1.00, 0.96], np.float32)
    col = col * (1.0 - sat_roll) + incand * sat_roll
    col = np.maximum(col, 0.0)
    sh = 0.52 + 0.48 * np.tanh((col - 0.52) / 0.85)
    col = np.where(col >= 0.52, sh, col)
    c_srgb = np.where(col <= 0.0031308, col * 12.92, 1.055 * np.power(np.maximum(col, 0.0), 1.0 / 2.4) - 0.055)
    c_srgb = np.clip(c_srgb, 0.0, 1.0)
    c_srgb = np.clip(c_srgb + p["toe"] * np.array([1.0, 0.86, 0.72], np.float32), 0.0, 1.0)
    ys = (np.arange(H, dtype=np.float32) + 0.5) / H - 0.5
    xs = (np.arange(W, dtype=np.float32) + 0.5) / W - 0.5
    r2 = (xs[None, :] ** 2) + ((ys[:, None] * 0.5625) ** 2)
    cos4 = 1.0 / ((1.0 + 1.15 * r2) ** 2)
    vig_mix = min(0.55, max(0.0, p["vignette"] * 2.1))
    c_srgb *= ((1.0 - vig_mix) + vig_mix * cos4)[:, :, None]
    results[name] = np.clip(c_srgb, 0.0, 1.0).ravel().tolist()
sys.stdout.write(json.dumps({"results": results, "cpu250d": cpu_u8}))
`;
    const pyOut = JSON.parse(
      execFileSync("python3", ["-c", pyScript, FILM_STOCK_PY, String(W), String(H), JSON.stringify(presets.map((p) => p[1]))], {
        input: Buffer.from(imgF32.buffer),
        maxBuffer: 64 * 1024 * 1024,
      }).toString("utf8"),
    );

    for (const [idxNum, name] of presets) {
      const [gpu] = await renderGpuFrames(page, {
        w: W, h: H, workingSpace: "srgb8", linearOdt: true,
        frames: [{ bytes: inBytes }],
        setup: `setP("filmStock", ${idxNum}); M.setFilmOverrides({ grain_amp: 0 });`,
      });
      const pyArr = pyOut.results[name];
      let maxAbs = 0;
      for (let i = 0; i < W * H; i++) {
        for (let c = 0; c < 3; c++) {
          const d = Math.abs(gpu.data[i * 4 + c] - pyArr[i * 3 + c]);
          if (d > maxAbs) maxAbs = d;
        }
      }
      assert.ok(maxAbs <= 1e-3, `${name} max_abs_diff=${maxAbs} (> 1e-3)`);
      if (name === "vision3_250d") {
        let sumSq = 0;
        for (let i = 0; i < W * H; i++) {
          for (let c = 0; c < 3; c++) {
            const d = gpu.data[i * 4 + c] - pyOut.cpu250d[i * 3 + c];
            sumSq += d * d;
          }
        }
        const rms = Math.sqrt(sumSq / (W * H * 3));
        assert.ok(rms <= 2e-3, `vision3_250d CPU fallback RMS=${rms} (> 2e-3)`);
      }
    }

    // Check deterministic grain + black_guard=0 -> exact black
    const gFrames = await renderGpuFrames(page, {
      w: 96, h: 64, workingSpace: "srgb8", linearOdt: true,
      frames: [
        { bytes: packGbrapf32(96, 64, () => [0.4, 0.4, 0.4, 1]), beforeRender: `M.setFilmFrameIndex(5);` },
        { bytes: packGbrapf32(96, 64, () => [0.4, 0.4, 0.4, 1]), beforeRender: `M.setFilmFrameIndex(5);` },
        { bytes: packGbrapf32(96, 64, () => [0.4, 0.4, 0.4, 1]), beforeRender: `M.setFilmFrameIndex(6);` },
      ],
      setup: `setP("filmStock", 1);`,
    });
    assert.deepEqual(gFrames[0].data, gFrames[1].data);
    let diffFrame = 0;
    for (let i = 0; i < gFrames[0].data.length; i++) {
      diffFrame = Math.max(diffFrame, Math.abs(gFrames[0].data[i] - gFrames[2].data[i]));
    }
    assert.ok(diffFrame > 1e-4, "grain must vary across frame index");

    // black_guard=0 -> exact black output
    const [bgOut] = await renderGpuFrames(page, {
      w: 64, h: 64, workingSpace: "srgb8", linearOdt: true,
      frames: [{ bytes: packGbrapf32(64, 64, () => [0.6, 0.5, 0.4, 1]) }],
      setup: `setP("filmStock", 1); M.setFilmOverrides({ black_guard: 0 });`,
    });
    let maxBg = 0;
    for (let i = 0; i < 64 * 64; i++) {
      maxBg = Math.max(maxBg, bgOut.data[i * 4], bgOut.data[i * 4 + 1], bgOut.data[i * 4 + 2]);
    }
    assert.ok(maxBg < 1e-6, `black_guard=0 must yield exact black (got ${maxBg})`);

    // linear16f (isLinear=true, outLinear=true) preserves scene-linear positive output
    const [linOut] = await renderGpuFrames(page, {
      w: 64, h: 64, workingSpace: "linear16f", linearOdt: false,
      frames: [{ bytes: packGbrapf32(64, 64, () => [2.0, 1.5, 1.0, 1]) }],
      setup: `setP("filmStock", 1); M.setFilmOverrides({ grain_amp: 0 });`,
    });
    const lr = linOut.data[(32 * 64 + 32) * 4];
    assert.ok(Number.isFinite(lr) && lr > 0.75 && lr < 1.1, `linear16f outLinear shoulder check (got ${lr})`);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});
