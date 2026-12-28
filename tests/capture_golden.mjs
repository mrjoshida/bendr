#!/usr/bin/env node
/**
 * Deterministic golden-frame capture & scene runner for BENDR refactor parity.
 * Run directly (`node tests/capture_golden.mjs`) to generate tests/golden/*.png.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { resolveChromiumLaunchOpts } from "../cli/lib/worker.js";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..");
export const GOLDEN_DIR = path.join(HERE, "golden");
export const INDEX_URL = "file://" + path.join(REPO_ROOT, "index.html");

export function chromiumArgs() {
  if (process.platform === "darwin") {
    return [
      "--autoplay-policy=no-user-gesture-required",
      "--use-gl=angle",
      "--use-angle=metal",
      "--enable-webgl",
      "--ignore-gpu-blocklist",
    ];
  }
  return [
    "--autoplay-policy=no-user-gesture-required",
    "--use-gl=swiftshader",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
    "--disable-gpu-watchdog",
  ];
}

export function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_PATH,
    "playwright",
    path.join(REPO_ROOT, "node_modules/playwright"),
    "/Users/joshcaldwell/dev/lof/node_modules/playwright",
  ].filter(Boolean);
  for (const c of candidates) {
    try { return require(c); } catch (_) {}
  }
  return null;
}

const SEEDED_INIT = () => {
  window.requestAnimationFrame = () => 0;
  try { localStorage.setItem("bendr.seen", "1"); } catch (_) {}
  let sd = 1337 >>> 0;
  Math.random = () => {
    sd = (sd + 0x6D2B79F5) >>> 0;
    let t = sd;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const GOLDEN_SCENES = [
  {
    name: "01_grain_clean",
    frames: 4,
    setup: () => {
      const B = window.__bendr;
      B.setSource("A", "pattern", { pattern: "bars" });
      B.setParam("grainModel", 1, "A");
      B.setParam("grain", 0.45, "A");
      B.setParam("grainSize", 1.4, "A");
      B.setParam("grainChroma", 0.35, "A");
      B.setParam("grainStage", 0, "A");
    },
  },
  {
    name: "02_multichan_mix",
    frames: 4,
    setup: () => {
      const B = window.__bendr;
      B.setSource("A", "pattern", { pattern: "bars" });
      B.setSource("B", "synth", { genMode: { shape: 2, wave: 1, col: 1 } });
      B.setSource("C", "text", { text: { body: "BENDR" } });
      B.setSource("D", "pattern", { pattern: "ramp" });
      B.setParam("mixTopo", 1);
      B.setParam("layOp1", 1);
      B.setParam("layOp2", 0.6);
      B.setParam("layOp3", 0.5);
      B.setParam("layOp4", 0.4);
      B.setParam("layBlend2", 1);
      B.setParam("layBlend3", 4);
      B.setParam("layBlend4", 5);
    },
  },
  {
    name: "03_feedback",
    frames: 8,
    setup: () => {
      const B = window.__bendr;
      B.setSource("A", "pattern", { pattern: "bars" });
      B.setParam("fbAmount", 0.72, "A");
      B.setParam("fbZoom", 0.04, "A");
      B.setParam("fbRotate", 0.08, "A");
      B.setParam("fbHue", 0.12, "A");
    },
  },
  {
    name: "04_scan",
    frames: 4,
    setup: () => {
      const B = window.__bendr;
      B.setSource("A", "pattern", { pattern: "ramp" });
      B.setParam("scanAmt", 0.8, "A");
      B.setParam("scanLines", 200, "A");
      B.setParam("scanGain", 1.2, "A");
      B.setParam("scanHue", 0.4, "A");
    },
  },
  {
    name: "05_flow",
    frames: 6,
    setup: () => {
      const B = window.__bendr;
      B.setSource("A", "pattern", { pattern: "bars" });
      B.setParam("mosh", 0.75, "A");
      B.setParam("swirl", 0.5, "A");
      B.setParam("melt", 0.35, "A");
    },
  },
  {
    name: "06_grade_guard",
    frames: 4,
    setup: () => {
      const B = window.__bendr;
      window.BENDR_API.loadPatch({
        app: "bendr",
        v: 5,
        chan: { A: { srcRot: 0.25 } },
        master: { gradeMix: 0.85, gradeExposure: 0.4, gradeSat: 1.4, gradePal: 0.5 },
        gradePalette: ["#102030", "#d04020", "#f0c040", "#f4f2e8"],
        frameGuard: { mode: "protected", edge: "mirror" },
      }, { undoable: false });
      B.setSource("A", "pattern", { pattern: "bars" });
    },
  },
];

export async function renderScenePng(browser, scene) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(SEEDED_INIT);
  await page.goto(INDEX_URL);
  await page.waitForFunction(() => !!(window.__bendr && window.BENDR_API));
  const dataUrl = await page.evaluate(({ setupStr, frames }) => {
    const B = window.__bendr;
    B.setSize(320, 240);
    B.flush();
    const fn = new Function(`return (${setupStr})`)();
    fn();
    for (let i = 0; i < frames; i++) {
      B.renderAt(1000 + i / 30, 1 / 30);
    }
    const c = document.getElementById("glcanvas");
    const g = c && c.getContext("webgl2");
    if (!g || g.isContextLost()) throw new Error("WebGL context lost during render");
    return B.grabPNG();
  }, { setupStr: scene.setup.toString(), frames: scene.frames });
  await page.close();
  if (errors.length) throw new Error(`Scene ${scene.name} errors: ${errors.join("; ")}`);
  const b64 = dataUrl.replace(/^data:image\/png;base64,/, "");
  return Buffer.from(b64, "base64");
}

export function renderAutomateCliPng(outPngPath) {
  const tmpCurves = path.join(os.tmpdir(), `bendr-golden-curves-${process.pid}.json`);
  const tmpPatch = path.join(os.tmpdir(), `bendr-golden-patch-${process.pid}.json`);
  const curves = {
    "A:hue": [[0, 0.0], [1, 0.4]],
    "A:contrast": [[0, 1.0], [1, 1.3]],
    "mixMode": [[0, 0], [0.5, 3]],
  };
  const patch = {
    app: "bendr",
    v: 5,
    chan: { A: { genRate: 0, glow: 0.05 } },
    master: { scanlines: 0.1, aperture: 0.05, curvature: 0.15, vignette: 0.2, grainModel: 1, grain: 0.25 },
    stageEnabled: { sig: false, col: true, glitch: false, lab: false, flow: false, scan: false, dct: false, tdisp: false },
    routes: [],
  };
  fs.writeFileSync(tmpCurves, JSON.stringify(curves));
  fs.writeFileSync(tmpPatch, JSON.stringify(patch));
  try {
    const env = { ...process.env };
    if (!env.PLAYWRIGHT_PATH && fs.existsSync("/Users/joshcaldwell/dev/lof/node_modules/playwright")) {
      env.PLAYWRIGHT_PATH = "/Users/joshcaldwell/dev/lof/node_modules/playwright";
    }
    execFileSync(process.execPath, [
      path.join(REPO_ROOT, "scripts/bendr-render.js"),
      "--patch", tmpPatch,
      "--source", "synth",
      "--width", "320",
      "--height", "240",
      "--fps", "24",
      "--duration", "1",
      "--warmup", "4",
      "--seed", "1337",
      "--param", "A:saturation=1.25",
      "--automate", tmpCurves,
      "--png", outPngPath,
    ], { cwd: REPO_ROOT, env, stdio: "pipe" });
    return fs.readFileSync(outPngPath);
  } finally {
    try { fs.unlinkSync(tmpCurves); } catch (_) {}
    try { fs.unlinkSync(tmpPatch); } catch (_) {}
  }
}

export async function comparePngBuffers(browser, bufA, bufB) {
  const page = await browser.newPage();
  const res = await page.evaluate(async ([b64A, b64B]) => {
    const load = (b64) => new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = img.width; c.height = img.height;
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, c.width, c.height);
        resolve({ w: c.width, h: c.height, data: d.data });
      };
      img.onerror = reject;
      img.src = "data:image/png;base64," + b64;
    });
    const a = await load(b64A), b = await load(b64B);
    if (a.w !== b.w || a.h !== b.h) {
      return { wA: a.w, hA: a.h, wB: b.w, hB: b.h, maxAbsDiff: 255, diffPixels: a.w * a.h };
    }
    let maxAbsDiff = 0, diffPixels = 0;
    for (let i = 0; i < a.data.length; i += 4) {
      let pixDiff = 0;
      for (let c = 0; c < 4; c++) {
        const d = Math.abs(a.data[i + c] - b.data[i + c]);
        if (d > pixDiff) pixDiff = d;
      }
      if (pixDiff > 0) diffPixels++;
      if (pixDiff > maxAbsDiff) maxAbsDiff = pixDiff;
    }
    return { wA: a.w, hA: a.h, wB: b.w, hB: b.h, maxAbsDiff, diffPixels };
  }, [bufA.toString("base64"), bufB.toString("base64")]);
  await page.close();
  return res;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pw = loadPlaywright();
  if (!pw) {
    console.error("Playwright not found. Set PLAYWRIGHT_PATH.");
    process.exit(1);
  }
  fs.mkdirSync(GOLDEN_DIR, { recursive: true });
  const browser = await pw.chromium.launch(resolveChromiumLaunchOpts(pw.chromium, chromiumArgs()));
  const manifest = { capturedAt: new Date().toISOString(), scenes: {} };
  try {
    for (const scene of GOLDEN_SCENES) {
      const buf = await renderScenePng(browser, scene);
      const outPath = path.join(GOLDEN_DIR, `${scene.name}.png`);
      fs.writeFileSync(outPath, buf);
      const sha = createHash("sha256").update(buf).digest("hex");
      manifest.scenes[scene.name] = { file: `${scene.name}.png`, bytes: buf.length, sha256: sha };
      console.log(`captured ${scene.name}.png (${buf.length} B, sha ${sha.slice(0, 12)})`);
    }
    const cliOut = path.join(GOLDEN_DIR, "07_automate.png");
    const cliBuf = renderAutomateCliPng(cliOut);
    const cliSha = createHash("sha256").update(cliBuf).digest("hex");
    manifest.scenes["07_automate"] = { file: "07_automate.png", bytes: cliBuf.length, sha256: cliSha };
    console.log(`captured 07_automate.png (${cliBuf.length} B, sha ${cliSha.slice(0, 12)})`);
    fs.writeFileSync(path.join(GOLDEN_DIR, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  } finally {
    await browser.close();
  }
}
