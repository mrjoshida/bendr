#!/usr/bin/env node
/**
 * Headless CLI renderer for browser-based BENDR via Playwright + WebCodecs.
 * Usage:
 *   node cli/bendr-render.js \
 *     --preset "CLEAN FEED" --duration 4 --fps 24 --width 1280 --height 720 \
 *     --param bloom=0.12 --automate curves.json --png out.png --out out.mp4
 *
 * Set PLAYWRIGHT_PATH=/path/to/playwright if playwright is not installed locally.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { VALID_CHANNELS, CLI_DISCRETE_SPECS, parseDiscreteValue, parseFlushEvents } from "../src/core/discrete.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

export function usage() {
  return [
    "Usage: node cli/bendr-render.js [options]",
    "  --preset <name>       Preset name (substring match)",
    "  --patch <file.json>   Full BENDR patch JSON",
    "  --video <file>        Input video file (alias for --channel A=<file>)",
    "  --channel <CH>=<file> Input video file for channel A, B, C, or D (repeatable; loop OFF by default)",
    "  --loop <CH>           Loop channel CH video when shorter than duration (repeatable)",
    "  --audio <file>        Input audio file (overrides video channel audio)",
    "  --audio-channel <CH>  Use audio from channel A, B, C, or D (default: A if it has audio)",
    "  --source <mode>       Source mode (synth, text, file, etc.)",
    "  --text <string>       Text body for text source",
    "  --font <name>         Font name for text source",
    "  --text-size <num>     Normalized text size",
    "  --ink <hex>           Text foreground color",
    "  --bg <hex>            Text background color",
    "  --param <[CH:]k=val>  Override parameter or discrete mixer key (repeatable)",
    "  --automate <file.json> Time-varying curves {key: [[t, val], ...]} + optional \"__flush\": [t1, ...]",
    "  --width <px>          Output width (default: 1280)",
    "  --height <px>         Output height (default: 960)",
    "  --fps <num>           Frame rate (default: 30)",
    "  --duration <sec>      Render duration in seconds (default: 4)",
    "  --warmup <frames>     Warmup frames before capture (default: 24)",
    "  --seed <int>          Deterministic PRNG seed for sync/offline renders",
    "  --float16             Render internal targets and readback in RGBA16F half-float precision",
    "  --strict              Fail with non-zero exit if any frame seek misses its frame",
    "  --timeout <sec>       Render timeout in seconds (default: scaled from frame count, min 240s)",
    "  --png <out.png>       Save single still frame PNG",
    "  --out <out.mp4>       Render offline MP4 (WebCodecs)",
    "  --out-frames <dir>    Export lossless PNG sequence (16-bit RGBA PNG with --float16, 8-bit otherwise)",
    "  --out-prores <mov>    Pipe RGBA16F frames to ffmpeg Apple ProRes (10-bit 422 HQ or 4444)",
    "  --prores-profile <p>  ProRes profile: hq (default, 422 HQ) or 4444 (4444 with alpha)",
    "  --help                Show this message",
    "",
    "Note: Every channel starts at t=0 (per-channel time offsets are not supported;",
    "export multi-track edits as full-length synchronized files from 00:00:00:00).",
    "Frame-exact multi-channel work requires all-intra (-g 1) H.264 sources.",
    "Discrete mixer keys (step hold at t):",
    "  mixTopo (0..1), mixMode/2/M (0..20), wipeInv/2/M (0|1), mixBlend/2/M (0..23),",
    "  mixKey/2/M (0..4), meltMode/2/M (0..5), busSrc1A/1B/2A/2B (A..D),",
    "  laySrc1..4 (A..D), layBlend1..4 (0..23), layKeyMode1..4 (0..3).",
  ].join("\n");
}

function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_PATH,
    "playwright",
    path.resolve(__dirname, "../node_modules/playwright"),
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      return require(c);
    } catch (_) {}
  }
  throw new Error(
    "Could not find playwright. Install it (`npm i -D playwright`) or set PLAYWRIGHT_PATH=/path/to/playwright."
  );
}

export function validateAutomate(autoObj) {
  if (!autoObj || typeof autoObj !== "object" || Array.isArray(autoObj)) {
    throw new Error("Automation file must be a JSON object {key: [[t, val], ...]}");
  }
  for (const [k, pts] of Object.entries(autoObj)) {
    if (k === "__flush") {
      parseFlushEvents(pts);
      continue;
    }
    if (!Array.isArray(pts) || pts.length === 0) {
      throw new Error(`Automation key "${k}" must be a non-empty array of [t, val] pairs`);
    }
    const isDisc = Object.prototype.hasOwnProperty.call(CLI_DISCRETE_SPECS, k);
    for (const pt of pts) {
      if (!Array.isArray(pt) || pt.length !== 2 || typeof pt[0] !== "number" || !Number.isFinite(pt[0])) {
        throw new Error(
          isDisc
            ? `Discrete key "${k}" requires [t, value] step pairs (no interpolation); got ${JSON.stringify(pt)}`
            : `Invalid automation point for "${k}": ${JSON.stringify(pt)}`
        );
      }
      if (isDisc) parseDiscreteValue(k, pt[1], false);
      else if (typeof pt[1] !== "number" || !Number.isFinite(pt[1])) {
        throw new Error(`Non-numeric value in automation for "${k}": ${JSON.stringify(pt[1])}`);
      }
    }
  }
}

export function parseParamSpec(kv) {
  const eq = kv.indexOf("=");
  if (eq < 0) throw new Error(`Invalid --param (expected [CH:]key=val): ${kv}`);
  const lhs = kv.slice(0, eq);
  const rawVal = kv.slice(eq + 1);
  let ch = "A", key = lhs, hasPrefix = false;
  const colon = lhs.indexOf(":");
  if (colon >= 0) {
    hasPrefix = true;
    const rawCh = lhs.slice(0, colon);
    ch = rawCh.toUpperCase();
    if (!VALID_CHANNELS.has(ch)) {
      throw new Error(`Unknown channel "${rawCh}" in --param (expected A, B, C, or D): ${kv}`);
    }
    key = lhs.slice(colon + 1);
  }
  if (!key) throw new Error(`Missing parameter name in --param: ${kv}`);
  if (Object.prototype.hasOwnProperty.call(CLI_DISCRETE_SPECS, key)) {
    if (hasPrefix) {
      throw new Error(`Discrete mixer key "${key}" is global and cannot take channel prefix "${ch}:"`);
    }
    return { ch: "A", key, val: parseDiscreteValue(key, rawVal, true), raw: lhs };
  }
  const val = parseFloat(rawVal);
  if (!Number.isFinite(val)) throw new Error(`Non-numeric value for --param ${lhs}: ${rawVal}`);
  return { ch, key, val, hasPrefix, raw: lhs };
}

function parseStrictInt(flag, raw) {
  if (typeof raw !== "string" || !/^-?\d+$/.test(raw.trim())) {
    throw new Error(`Invalid integer value for ${flag}: ${raw}`);
  }
  return parseInt(raw.trim(), 10);
}

export function parseArgs(argv) {
  const args = {
    channels: {}, loops: new Set(), params: [],
    width: 1280, height: 960, fps: 30, duration: 4, warmup: 24,
    strict: false, float16: false, proresProfile: "hq", timeout: 0,
  };
  const valueFlags = new Set([
    "--preset", "--patch", "--video", "--channel", "--loop", "--audio", "--audio-channel", "--source", "--text", "--font",
    "--text-size", "--ink", "--bg", "--param", "--automate", "--width", "--height",
    "--fps", "--duration", "--warmup", "--seed", "--timeout", "--out", "--png",
    "--out-frames", "--out-prores", "--prores-profile",
  ]);
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--help" || k === "-h") {
      console.log(usage());
      process.exit(0);
    }
    if (k === "--strict") {
      args.strict = true;
      continue;
    }
    if (k === "--float16") {
      args.float16 = true;
      continue;
    }
    if (!valueFlags.has(k)) {
      throw new Error(`Unknown flag: ${k}\n\n${usage()}`);
    }
    if (i + 1 >= argv.length) {
      throw new Error(`Missing value for ${k}`);
    }
    const v = argv[++i];
    if (k === "--preset") args.preset = v;
    else if (k === "--patch") args.patch = v;
    else if (k === "--video") args.channels.A = v;
    else if (k === "--channel") {
      const eq = v.indexOf("=");
      if (eq <= 0 || eq === v.length - 1) {
        throw new Error(`Invalid --channel "${v}" (expected <A|B|C|D>=<file>)`);
      }
      const rawCh = v.slice(0, eq);
      const ch = rawCh.toUpperCase();
      if (!VALID_CHANNELS.has(ch)) {
        throw new Error(`Unknown channel "${rawCh}" in --channel (expected A, B, C, or D)`);
      }
      args.channels[ch] = v.slice(eq + 1);
    } else if (k === "--loop") {
      const ch = v.toUpperCase();
      if (!VALID_CHANNELS.has(ch)) {
        throw new Error(`Unknown channel "${v}" in --loop (expected A, B, C, or D)`);
      }
      args.loops.add(ch);
    } else if (k === "--audio") args.audio = v;
    else if (k === "--audio-channel") {
      const ch = v.toUpperCase();
      if (!VALID_CHANNELS.has(ch)) {
        throw new Error(`Unknown channel "${v}" in --audio-channel (expected A, B, C, or D)`);
      }
      args.audioChannel = ch;
    } else if (k === "--source") args.source = v;
    else if (k === "--text") args.text = v;
    else if (k === "--font") args.font = v;
    else if (k === "--text-size") args.textSize = parseFloat(v);
    else if (k === "--ink") args.ink = v;
    else if (k === "--bg") args.bg = v;
    else if (k === "--param") args.params.push(parseParamSpec(v));
    else if (k === "--automate") args.automate = v;
    else if (k === "--width") args.width = parseStrictInt(k, v);
    else if (k === "--height") args.height = parseStrictInt(k, v);
    else if (k === "--fps") args.fps = parseStrictInt(k, v);
    else if (k === "--duration") args.duration = parseFloat(v);
    else if (k === "--warmup") args.warmup = parseStrictInt(k, v);
    else if (k === "--seed") args.seed = parseStrictInt(k, v);
    else if (k === "--timeout") args.timeout = parseFloat(v);
    else if (k === "--out") args.out = v;
    else if (k === "--png") args.png = v;
    else if (k === "--out-frames") args.outFrames = v;
    else if (k === "--out-prores") args.outProres = v;
    else if (k === "--prores-profile") {
      const p = v.toLowerCase();
      if (p !== "hq" && p !== "4444") throw new Error(`Invalid --prores-profile "${v}" (expected hq or 4444)`);
      args.proresProfile = p;
    }
  }
  if (args.outProres) args.float16 = true;
  if (!args.png && !args.out && !args.outFrames && !args.outProres) {
    throw new Error("Specify at least one output: --png, --out, --out-frames, and/or --out-prores");
  }
  for (const numKey of ["width", "height", "fps", "duration", "warmup", "timeout"]) {
    if (!Number.isFinite(args[numKey]) || (numKey !== "warmup" && numKey !== "timeout" && args[numKey] <= 0) || args[numKey] < 0) {
      throw new Error(`Invalid numeric value for --${numKey}: ${args[numKey]}`);
    }
  }
  if (args.seed !== undefined && (!Number.isInteger(args.seed) || !Number.isFinite(args.seed))) {
    throw new Error(`Invalid integer value for --seed: ${args.seed}`);
  }
  if (args.audioChannel && !args.channels[args.audioChannel]) {
    throw new Error(`--audio-channel ${args.audioChannel} has no video file loaded`);
  }
  for (const [ch, file] of Object.entries(args.channels)) {
    if (!fs.existsSync(path.resolve(file))) {
      throw new Error(`File not found for channel ${ch}: ${file}`);
    }
  }
  for (const fileKey of ["audio", "patch", "automate"]) {
    if (args[fileKey] && !fs.existsSync(path.resolve(args[fileKey]))) {
      throw new Error(`File not found for --${fileKey}: ${args[fileKey]}`);
    }
  }
  return args;
}

export async function runCli(argv = process.argv) {
  const args = parseArgs(argv);
  const { chromium } = loadPlaywright();
  const indexHtml = path.resolve(__dirname, "../index.html");
  if (!fs.existsSync(indexHtml)) {
    throw new Error(`Built bundle not found: ${indexHtml}. Run \`npm run build\` first.`);
  }

  const patchObj = args.patch ? JSON.parse(fs.readFileSync(path.resolve(args.patch), "utf8")) : null;
  const autoObj = args.automate ? JSON.parse(fs.readFileSync(path.resolve(args.automate), "utf8")) : null;
  if (autoObj) validateAutomate(autoObj);

  const glArgs = process.platform === "darwin"
    ? ["--use-gl=angle", "--use-angle=metal", "--enable-webgl", "--ignore-gpu-blocklist"]
    : ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--disable-gpu-watchdog"];

  const browser = await chromium.launch({
    headless: true,
    args: ["--autoplay-policy=no-user-gesture-required", ...glArgs],
  });

  try {
    const ctx = await browser.newContext({
      viewport: { width: Math.max(1280, args.width), height: Math.max(900, args.height) },
      acceptDownloads: true,
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));

    await page.addInitScript(() => {
      try { localStorage.setItem("bendr.seen", "1"); } catch (_) {}
    });

    await page.goto("file://" + indexHtml, { waitUntil: "load" });
    await page.waitForFunction(() => Boolean(window.__bendr), { timeout: 15000 });

    await page.evaluate((cfg) => {
      const B = window.__bendr;
      if (cfg.preset) {
        const matched = B.loadPreset(cfg.preset);
        if (!matched) {
          throw new Error(`Preset not found: "${cfg.preset}". Available: ${B.presets().slice(0, 12).map((p) => p.name).join(", ")}...`);
        }
      }
      if (cfg.patchObj) B.loadPatch(cfg.patchObj);
    }, { preset: args.preset, patchObj });

    for (const ch of ["A", "B", "C", "D"]) {
      const vidPath = args.channels[ch];
      if (!vidPath) continue;
      await page.evaluate((c) => {
        const inp = document.getElementById("fileIn");
        if (inp) inp.dataset.chan = c;
        window.__bendr.setChannel(c);
      }, ch);
      await page.setInputFiles("#fileIn", path.resolve(vidPath));
      try {
        await page.waitForFunction((c) => window.__bendr.videoReady(c) || Boolean(window.__bendr.videoError(c)), ch, { timeout: 30000 });
      } catch (_) {
        throw new Error(`Timed out loading video on channel ${ch} (${vidPath})`);
      }
      const vErr = await page.evaluate((c) => window.__bendr.videoError(c), ch);
      if (vErr) {
        throw new Error(`Failed to decode video on channel ${ch} (${vidPath}): ${vErr}`);
      }
      await page.evaluate(({ c, lp }) => {
        window.__bendr.setLoop(c, lp);
      }, { c: ch, lp: args.loops.has(ch) });
    }

    if (args.audio) {
      const audioInput = await page.$('input[type="file"][accept*="audio"]');
      if (audioInput) {
        await audioInput.setInputFiles(path.resolve(args.audio));
        await page.waitForTimeout(600);
      }
    }

    await page.evaluate(() => window.__bendr.pauseAtZero());
    const estFrames = Math.ceil(args.duration * args.fps);
    const timeoutMs = (args.timeout > 0 ? args.timeout : Math.max(240, estFrames * 0.5 + 60)) * 1000;
    let dlErr = null;
    const dlPromise = args.out ? page.waitForEvent("download", { timeout: timeoutMs }).catch((e) => { dlErr = e; return null; }) : null;
    const info = await page.evaluate((cfg) => {
      const B = window.__bendr;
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
      for (const p of cfg.params) {
        if (!B.setParam(p.key, p.val, p.ch, p.hasPrefix)) throw new Error(`Unknown BENDR parameter: ${p.raw}`);
      }
      if (cfg.automate) B.validateAutomate(cfg.automate);
      if (cfg.seed !== undefined) B.setSeed(cfg.seed);
      const float16Active = cfg.float16 ? B.setFloat16(true) : false;
      B.setSize(cfg.width, cfg.height);
      if (cfg.seed !== undefined) B.resetEngine();
      else B.flush();
      for (let i = 0; i < cfg.warmup; i++) {
        B.renderAt(100 + i / cfg.fps, 1 / cfg.fps);
      }
      const png = cfg.wantPng ? B.grabPNG() : null;
      if (cfg.wantOut) {
        window.__offlineRenderDone = B.offlineRender({
          duration: cfg.duration,
          fps: cfg.fps,
          width: cfg.width,
          height: cfg.height,
          automate: cfg.automate,
          audioChannel: cfg.audioChannel || null,
          seed: cfg.seed,
          strict: cfg.strict,
          throwErrors: true,
          skipPicker: true,
        });
      }
      return { png, float16Active };
    }, {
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
      duration: args.duration,
      automate: autoObj,
      audioChannel: args.audioChannel || null,
      seed: args.seed,
      float16: args.float16,
      strict: args.strict,
      warmup: args.warmup,
      wantPng: Boolean(args.png),
      wantOut: Boolean(args.out),
    });

    if (args.float16 && !info.float16Active) {
      console.warn("WARNING: WebGL EXT_color_buffer_float unavailable; falling back to promoted 8-bit readback");
    }

    if (args.png && info.png) {
      const outPng = path.resolve(args.png);
      fs.mkdirSync(path.dirname(outPng), { recursive: true });
      const b64 = info.png.replace(/^data:image\/png;base64,/, "");
      fs.writeFileSync(outPng, Buffer.from(b64, "base64"));
      console.log("PNG saved:", outPng);
    }

    if (args.out && dlPromise) {
      const outMp4 = path.resolve(args.out);
      fs.mkdirSync(path.dirname(outMp4), { recursive: true });
      const renderPromise = page.evaluate(() => window.__offlineRenderDone);
      const first = await Promise.race([
        dlPromise.then((dl) => ({ kind: "dl", dl })),
        renderPromise.then(() => ({ kind: "done" }), (err) => ({ kind: "err", err })),
      ]);
      if (first.kind === "err") throw first.err;
      if (first.kind === "dl" && !first.dl) throw dlErr || new Error("Render timed out waiting for download");
      const dl = first.kind === "dl" ? first.dl : await dlPromise;
      await renderPromise;
      if (!dl) throw dlErr || new Error("Render finished without producing a download");
      await dl.saveAs(outMp4);
      console.log("MP4 saved:", outMp4);

      const stats = await page.evaluate(() => window.__bendr.lastRenderStats());
      const chans = Object.entries(stats.channels || {});
      if (chans.length) {
        console.log("Frame lock: " + chans.map(([c, s]) => `${c}=${s.mismatches}/${s.frames} mismatches (start=${s.startPts.toFixed(3)}s)`).join(", "));
        for (const [c, s] of chans) {
          if (s.mismatches > 0) {
            console.warn(`WARNING: frame lock mismatch on channel ${c} (${s.mismatches}/${s.frames}, first bad frame ${s.firstBadFrame}: expected ${s.firstExpected}s, got ${s.firstGot}s)`);
          }
        }
      }
    }

    if (args.outFrames || args.outProres) {
      const want16 = Boolean(args.float16);
      const pixFmt = want16 ? "rgba64le" : "rgba";
      if (args.out) {
        await page.evaluate((hasSeed) => {
          if (hasSeed) window.__bendr.resetEngine();
          else window.__bendr.flush();
        }, args.seed !== undefined);
      }
      const sess = await page.evaluate((cfg) => window.__bendr.beginRawRender(cfg), {
        duration: args.duration,
        fps: args.fps,
        width: args.width,
        height: args.height,
        automate: autoObj,
        seed: args.seed,
        resetEngine: Boolean(args.seed !== undefined || args.out),
        strict: args.strict,
      });

      const writers = [];
      const spawnWriter = (label, ffArgs) => {
        const proc = spawn("ffmpeg", ffArgs, { stdio: ["pipe", "ignore", "pipe"] });
        let stderr = "";
        const writer = { label, proc, exited: false, exitErr: null, done: null };
        proc.stderr.on("data", (d) => {
          stderr += d.toString();
          if (stderr.length > 16384) stderr = stderr.slice(-8192);
        });
        proc.stdin.on("error", (err) => {
          if (!writer.exitErr) writer.exitErr = new Error(`ffmpeg (${label}) stdin error: ${err.message}`);
        });
        writer.done = new Promise((resolve, reject) => {
          const finishErr = (err) => {
            writer.exited = true;
            if (!writer.exitErr) writer.exitErr = err;
            reject(writer.exitErr);
          };
          proc.on("error", (err) => finishErr(new Error(`ffmpeg (${label}) failed to start: ${err.message}`)));
          proc.on("close", (code, sig) => {
            writer.exited = true;
            if (code === 0) resolve();
            else finishErr(new Error(`ffmpeg (${label}) exited with ${sig ? "signal " + sig : "code " + code}:\n${stderr.slice(-1200)}`));
          });
        });
        // Prevent unhandled rejection if ffmpeg exits before the frame loop awaits done
        writer.done.catch(() => {});
        writers.push(writer);
      };

      const writeChunk = async (w, buf) => {
        if (w.exited || w.exitErr) throw w.exitErr || new Error(`ffmpeg (${w.label}) exited prematurely`);
        const ok = w.proc.stdin.write(buf);
        if (ok) return;
        await new Promise((resolve, reject) => {
          const onDrain = () => { cleanup(); resolve(); };
          const onClose = () => { cleanup(); reject(w.exitErr || new Error(`ffmpeg (${w.label}) stdin closed early`)); };
          const onErr = (err) => { cleanup(); reject(w.exitErr || err); };
          const cleanup = () => {
            w.proc.stdin.off("drain", onDrain);
            w.proc.stdin.off("close", onClose);
            w.proc.stdin.off("error", onErr);
          };
          w.proc.stdin.once("drain", onDrain);
          w.proc.stdin.once("close", onClose);
          w.proc.stdin.once("error", onErr);
          w.done.then(
            () => { cleanup(); reject(w.exitErr || new Error(`ffmpeg (${w.label}) exited before consuming all frames`)); },
            (err) => { cleanup(); reject(err); }
          );
        });
      };

      const outDir = args.outFrames ? path.resolve(args.outFrames) : null;
      const outMov = args.outProres ? path.resolve(args.outProres) : null;

      if (outDir) {
        fs.mkdirSync(outDir, { recursive: true });
        const outPattern = path.join(outDir, "frame_%06d.png");
        spawnWriter("frames", [
          "-y", "-hide_banner", "-loglevel", "error",
          "-f", "rawvideo", "-pix_fmt", pixFmt,
          "-s", `${sess.width}x${sess.height}`,
          "-r", String(sess.fps),
          "-i", "pipe:0",
          "-pix_fmt", want16 ? "rgba64be" : "rgba",
          outPattern,
        ]);
      }

      if (outMov) {
        fs.mkdirSync(path.dirname(outMov), { recursive: true });
        const audioSrc = args.audio
          ? path.resolve(args.audio)
          : (args.audioChannel && args.channels[args.audioChannel]
            ? path.resolve(args.channels[args.audioChannel])
            : (args.channels.A ? path.resolve(args.channels.A) : null));
        const audioLoops = Boolean(args.audio) || (args.audioChannel ? args.loops.has(args.audioChannel) : args.loops.has("A"));
        const profileNum = args.proresProfile === "4444" ? "4" : "3";
        const outPix = args.proresProfile === "4444" ? "yuva444p10le" : "yuv422p10le";
        const exactDur = (sess.total / sess.fps).toFixed(6);
        const ffArgs = [
          "-y", "-hide_banner", "-loglevel", "error",
          "-f", "rawvideo", "-pix_fmt", pixFmt,
          "-s", `${sess.width}x${sess.height}`,
          "-r", String(sess.fps),
          "-i", "pipe:0",
        ];
        if (audioSrc) {
          if (audioLoops) ffArgs.push("-stream_loop", "-1");
          ffArgs.push("-i", audioSrc, "-map", "0:v:0", "-map", "1:a:0?", "-c:a", "pcm_s16le", "-t", exactDur);
        }
        ffArgs.push(
          "-vf", "scale=out_color_matrix=bt709,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709",
          "-c:v", "prores_ks",
          "-profile:v", profileNum,
          "-vendor", "apl0",
          "-pix_fmt", outPix,
          "-colorspace", "bt709",
          "-color_primaries", "bt709",
          "-color_trc", "bt709",
          "-movflags", "+write_colr",
          outMov,
        );
        spawnWriter("prores", ffArgs);
      }

      const rawDeadline = Date.now() + timeoutMs;
      let rawStats = null;
      let rawErr = null;
      try {
        for (let i = 0; i < sess.total; i++) {
          if (Date.now() > rawDeadline) {
            throw new Error(`Raw render timed out after ${(timeoutMs / 1000).toFixed(1)}s at frame ${i}/${sess.total}`);
          }
          const frame = await page.evaluate(({ idx, w16 }) => window.__bendr.stepRawFrame(idx, w16), { idx: i, w16: want16 });
          const buf = Buffer.from(frame.b64, "base64");
          for (const w of writers) {
            await writeChunk(w, buf);
          }
        }
        for (const w of writers) w.proc.stdin.end();
        await Promise.all(writers.map((w) => w.done));
      } catch (err) {
        rawErr = err;
        for (const w of writers) { try { w.proc.kill("SIGKILL"); } catch (_) {} }
        await Promise.allSettled(writers.map((w) => w.done));
      } finally {
        try {
          rawStats = await page.evaluate(() => window.__bendr.endRawRender());
        } catch (endErr) {
          if (!rawErr) rawErr = endErr;
        }
      }

      if (rawErr) throw rawErr;

      if (rawStats) {
        const chans = Object.entries(rawStats.channels || {});
        if (chans.length) {
          console.log("Frame lock: " + chans.map(([c, s]) => `${c}=${s.mismatches}/${s.frames} mismatches (start=${s.startPts.toFixed(3)}s)`).join(", "));
          for (const [c, s] of chans) {
            if (s.mismatches > 0) {
              console.warn(`WARNING: frame lock mismatch on channel ${c} (${s.mismatches}/${s.frames}, first bad frame ${s.firstBadFrame}: expected ${s.firstExpected}s, got ${s.firstGot}s)`);
            }
          }
        }
        if (rawStats.strictError) {
          if (outMov) { try { fs.unlinkSync(outMov); } catch (_) {} }
          if (outDir) { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch (_) {} }
          throw new Error(rawStats.strictError);
        }
      }

      if (outDir) console.log(`Frames saved (${want16 ? "16-bit" : "8-bit"} PNG x${sess.total}):`, outDir);
      if (outMov) console.log(`ProRes saved (${args.proresProfile}, RGBA16F=${info.float16Active}):`, outMov);
    }

    if (errors.length) {
      throw new Error("Uncaught page errors:\n" + errors.join("\n"));
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli().catch((e) => {
    console.error(e && e.message ? e.message : e);
    process.exit(1);
  });
}
