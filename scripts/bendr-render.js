#!/usr/bin/env node
/**
 * Headless CLI renderer for browser-based BENDR via Playwright + WebCodecs.
 * Usage:
 *   PATH="/opt/homebrew/opt/node@22/bin:$PATH" node scripts/bendr-render.js \
 *     --preset "SCAN" --duration 4 --fps 30 --width 1280 --height 960 \
 *     --png out.png --out out.mp4
 */
const fs = require("fs");
const path = require("path");

function loadPlaywright() {
  const candidates = [
    "playwright",
    path.resolve(__dirname, "../node_modules/playwright"),
    "/Volumes/Media/dev/lof/node_modules/playwright",
  ];
  for (const c of candidates) {
    try {
      return require(c);
    } catch (_) {}
  }
  throw new Error("Could not find playwright. Install it or check /Volumes/Media/dev/lof/node_modules/playwright");
}

function parseArgs(argv) {
  const args = { params: [], width: 1280, height: 960, fps: 30, duration: 4, warmup: 24 };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === "--preset") { args.preset = v; i++; }
    else if (k === "--patch") { args.patch = v; i++; }
    else if (k === "--video") { args.video = v; i++; }
    else if (k === "--audio") { args.audio = v; i++; }
    else if (k === "--source") { args.source = v; i++; }
    else if (k === "--text") { args.text = v; i++; }
    else if (k === "--font") { args.font = v; i++; }
    else if (k === "--text-size") { args.textSize = parseFloat(v); i++; }
    else if (k === "--ink") { args.ink = v; i++; }
    else if (k === "--bg") { args.bg = v; i++; }
    else if (k === "--param") { args.params.push(v); i++; }
    else if (k === "--automate") { args.automate = v; i++; }
    else if (k === "--width") { args.width = parseInt(v, 10); i++; }
    else if (k === "--height") { args.height = parseInt(v, 10); i++; }
    else if (k === "--fps") { args.fps = parseInt(v, 10); i++; }
    else if (k === "--duration") { args.duration = parseFloat(v); i++; }
    else if (k === "--warmup") { args.warmup = parseInt(v, 10); i++; }
    else if (k === "--out") { args.out = v; i++; }
    else if (k === "--png") { args.png = v; i++; }
  }
  return args;
}

(async () => {
  const args = parseArgs(process.argv);
  const { chromium } = loadPlaywright();
  const indexHtml = path.resolve(__dirname, "../index.html");

  const browser = await chromium.launch({
    headless: true,
    args: [
      "--autoplay-policy=no-user-gesture-required",
      "--use-gl=angle",
      "--use-angle=metal",
      "--enable-webgl",
      "--ignore-gpu-blocklist",
    ],
  });

  const ctx = await browser.newContext({
    viewport: { width: Math.max(1280, args.width), height: Math.max(900, args.height) },
    acceptDownloads: true,
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  // Dismiss first-run modal automatically
  await page.addInitScript(() => {
    try { localStorage.setItem("bendr.seen", "1"); } catch (_) {}
  });

  await page.goto("file://" + indexHtml, { waitUntil: "load" });
  await page.waitForFunction(() => Boolean(window.__bendr), { timeout: 15000 });

  if (args.video) {
    await page.setInputFiles("#fileIn", path.resolve(args.video));
    await page.waitForTimeout(800);
  }
  if (args.audio) {
    const audioInput = await page.$('input[type="file"][accept*="audio"]');
    if (audioInput) {
      await audioInput.setInputFiles(path.resolve(args.audio));
      await page.waitForTimeout(600);
    }
  }

  let patchObj = null;
  if (args.patch) {
    patchObj = JSON.parse(fs.readFileSync(path.resolve(args.patch), "utf8"));
  }
  let autoObj = null;
  if (args.automate) {
    autoObj = JSON.parse(fs.readFileSync(path.resolve(args.automate), "utf8"));
  }

  const info = await page.evaluate((cfg) => {
    const B = window.__bendr;
    if (cfg.preset) B.loadPreset(cfg.preset);
    if (cfg.patchObj) B.loadPatch(cfg.patchObj);
    if (cfg.source || cfg.text) {
      const mode = cfg.source || (cfg.text ? "text" : "synth");
      const opts = {};
      if (cfg.text !== undefined) {
        opts.text = {
          body: cfg.text.replace(/\\n/g, "\n"),
          font: cfg.font || "mono",
          size: cfg.textSize || 0.14,
          ink: cfg.ink || "#d8ffe8",
          bg: cfg.bg || "#000000",
          track: 0.06,
        };
      }
      B.setSource("A", mode, opts);
    }
    for (const kv of cfg.params) {
      const idx = kv.indexOf("=");
      if (idx < 0) continue;
      const key = kv.slice(0, idx);
      const val = parseFloat(kv.slice(idx + 1));
      if (!Number.isNaN(val)) B.setParam(key, val, "A");
    }
    B.setSize(cfg.width, cfg.height);
    // Warm up feedback/phosphor buffers deterministically
    for (let i = 0; i < cfg.warmup; i++) {
      B.renderAt(100 + i / cfg.fps, 1 / cfg.fps);
    }
    return {
      png: cfg.wantPng ? B.grabPNG() : null,
    };
  }, {
    preset: args.preset,
    patchObj,
    source: args.source,
    text: args.text,
    font: args.font,
    textSize: args.textSize,
    ink: args.ink,
    bg: args.bg,
    params: args.params,
    width: args.width,
    height: args.height,
    fps: args.fps,
    warmup: args.warmup,
    wantPng: Boolean(args.png),
  });

  if (args.png && info.png) {
    const outPng = path.resolve(args.png);
    fs.mkdirSync(path.dirname(outPng), { recursive: true });
    const b64 = info.png.replace(/^data:image\/png;base64,/, "");
    fs.writeFileSync(outPng, Buffer.from(b64, "base64"));
    console.log("PNG saved:", outPng);
  }

  if (args.out) {
    const outMp4 = path.resolve(args.out);
    fs.mkdirSync(path.dirname(outMp4), { recursive: true });
    const dlPromise = page.waitForEvent("download", { timeout: 180000 });
    await page.evaluate((o) => {
      window.__bendr.offlineRender({
        duration: o.duration,
        fps: o.fps,
        width: o.width,
        height: o.height,
        automate: o.automate,
        skipPicker: true,
      });
    }, { duration: args.duration, fps: args.fps, width: args.width, height: args.height, automate: autoObj });
    const dl = await dlPromise;
    await dl.saveAs(outMp4);
    console.log("MP4 saved:", outMp4);
  }

  if (errors.length) {
    console.error("Page errors:", errors.join("\n"));
  }
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
