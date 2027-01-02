/* Warm Chromium + ANGLE/Metal render worker powering single-shot CLI, --batch, and --serve. */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { VALID_CHANNELS, DISCRETE_SWITCHES, CLI_DISCRETE_SPECS, parseDiscreteValue } from "../../src/core/discrete.js";
import { PipeServer } from "./pipe_server.js";
import { createInputChannelPipe, createOutputWriters } from "./media_pipe.js";
import { validateJobSpec } from "./describe.js";
import {
  buildRenderProvenance,
  writeRenderProvenance,
  defaultProvenancePath,
  canonicalObjectSha256,
  sequencePatternToRegex,
} from "./provenance.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const require = createRequire(import.meta.url);

export function resolveChromiumLaunchOpts(chromium, extraArgs = []) {
  const args = ["--autoplay-policy=no-user-gesture-required", ...extraArgs];
  const opts = { headless: true, args };
  const envExe = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (envExe && fs.existsSync(envExe)) {
    opts.executablePath = envExe;
    return opts;
  }
  let pwExe = "";
  try { pwExe = typeof chromium.executablePath === "function" ? chromium.executablePath() : ""; } catch (_) {}
  if ((!pwExe || !fs.existsSync(pwExe)) && process.platform === "darwin") {
    const chromeApp = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    if (fs.existsSync(chromeApp)) opts.executablePath = chromeApp;
  }
  return opts;
}

export function loadPlaywright() {
  const rawEnv = process.env.PLAYWRIGHT_PATH;
  const resolvedEnv = rawEnv && (rawEnv.startsWith(".") || rawEnv.includes("/") || rawEnv.includes("\\"))
    ? path.resolve(process.cwd(), rawEnv)
    : rawEnv;
  const candidates = [
    resolvedEnv,
    rawEnv,
    "playwright",
    path.resolve(ROOT, "node_modules/playwright"),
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
  if (key === "frameGuard") {
    const s = String(rawVal).trim().toLowerCase();
    if (s === "free") return { ch: "A", key, val: 0, hasPrefix, raw: lhs };
    if (s === "protected") return { ch: "A", key, val: 1, hasPrefix, raw: lhs };
    if (s === "strict") return { ch: "A", key, val: 2, hasPrefix, raw: lhs };
  }
  if (DISCRETE_SWITCHES[key] && DISCRETE_SWITCHES[key].kind === "bool") {
    const s = String(rawVal).trim().toLowerCase();
    if (s === "true" || s === "on") return { ch, key, val: 1, hasPrefix, raw: lhs };
    if (s === "false" || s === "off") return { ch, key, val: 0, hasPrefix, raw: lhs };
  }
  const val = parseFloat(rawVal);
  if (!Number.isFinite(val)) throw new Error(`Non-numeric value for --param ${lhs}: ${rawVal}`);
  return { ch, key, val, hasPrefix, raw: lhs };
}

export function parseSweepSpec(raw) {
  if (!raw) return null;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    if (!raw.param || !Array.isArray(raw.values) || !raw.values.length) {
      throw new Error("Sweep object requires { param: string, values: [...] }");
    }
    return {
      param: String(raw.param),
      values: raw.values.map((v) => String(v)),
    };
  }
  const s = String(raw);
  const eq = s.indexOf("=");
  if (eq <= 0 || eq === s.length - 1) {
    throw new Error(`Invalid --sweep "${s}" (expected [CH:]key=v1,v2,...)`);
  }
  const param = s.slice(0, eq).trim();
  const values = s.slice(eq + 1).split(",").map((x) => x.trim()).filter(Boolean);
  if (!values.length) throw new Error(`Empty value list in --sweep "${s}"`);
  return { param, values };
}

function normalizeParamsList(rawParams) {
  if (!rawParams) return [];
  if (Array.isArray(rawParams)) {
    return rawParams.map((item) => {
      if (typeof item === "string") return parseParamSpec(item);
      if (item && typeof item === "object" && "key" in item && "val" in item) {
        return {
          ch: (item.ch || "A").toUpperCase(),
          key: item.key,
          val: item.val,
          hasPrefix: Boolean(item.hasPrefix),
          raw: item.raw || (item.hasPrefix ? `${item.ch}:${item.key}` : item.key),
        };
      }
      throw new Error(`Invalid param entry: ${JSON.stringify(item)}`);
    });
  }
  if (typeof rawParams === "object") {
    return Object.entries(rawParams).map(([k, v]) => parseParamSpec(`${k}=${v}`));
  }
  throw new Error("params must be an array or object map");
}

function normalizeLoops(rawLoops) {
  const out = new Set();
  if (!rawLoops) return out;
  if (typeof rawLoops === "string") {
    for (const part of rawLoops.split(",").map((s) => s.trim()).filter(Boolean)) {
      const u = part.toUpperCase();
      if (!VALID_CHANNELS.has(u)) throw new Error(`Unknown channel "${part}" in loops`);
      out.add(u);
    }
    return out;
  }
  if (rawLoops instanceof Set || Array.isArray(rawLoops)) {
    for (const c of rawLoops) {
      const u = String(c).toUpperCase();
      if (!VALID_CHANNELS.has(u)) throw new Error(`Unknown channel "${c}" in loops`);
      out.add(u);
    }
  } else if (typeof rawLoops === "object") {
    for (const [c, on] of Object.entries(rawLoops)) {
      if (!on) continue;
      const u = String(c).toUpperCase();
      if (!VALID_CHANNELS.has(u)) throw new Error(`Unknown channel "${c}" in loops`);
      out.add(u);
    }
  }
  return out;
}

function normalizeChannelsMap(rawMap) {
  const out = {};
  if (!rawMap || typeof rawMap !== "object") return out;
  for (const [k, v] of Object.entries(rawMap)) {
    if (!v) continue;
    const u = k.toUpperCase();
    if (!VALID_CHANNELS.has(u)) throw new Error(`Unknown channel "${k}"`);
    out[u] = v;
  }
  return out;
}

/**
 * Normalize a JSON or CLI job spec merged with optional batch defaults.
 */
export function normalizeJobSpec(rawJob, defaults = {}) {
  const merged = { ...defaults, ...rawJob };
  const defCh = normalizeChannelsMap(defaults.channels);
  if (defaults.video && !defCh.A) defCh.A = defaults.video;
  const jobCh = normalizeChannelsMap(rawJob.channels);
  if (rawJob.video) jobCh.A = rawJob.video;
  const normCh = { ...defCh, ...jobCh };

  const defParams = normalizeParamsList(defaults.params);
  const jobParams = normalizeParamsList(rawJob.params);

  const defLoops = normalizeLoops(defaults.loops);
  const jobLoops = normalizeLoops(rawJob.loops);
  const loops = new Set([...defLoops, ...jobLoops]);

  const proresProfile = String(merged.proresProfile || "hq").toLowerCase();
  if (proresProfile !== "hq" && proresProfile !== "4444") {
    throw new Error(`Invalid proresProfile "${merged.proresProfile}" (expected hq or 4444)`);
  }

  let sheetTimes = null;
  if (Array.isArray(merged.sheetTimes)) {
    sheetTimes = merged.sheetTimes.map(Number);
  } else if (typeof merged.sheetTimes === "string" && merged.sheetTimes.trim()) {
    sheetTimes = merged.sheetTimes.split(",").map((s) => Number(s.trim()));
  }
  if (sheetTimes && sheetTimes.some((t) => !Number.isFinite(t) || t < 0)) {
    throw new Error(`Invalid --sheet-times: ${JSON.stringify(merged.sheetTimes)}`);
  }

  let sweepPresets = null;
  if (Array.isArray(merged.sweepPresets)) {
    sweepPresets = merged.sweepPresets.map((s) => String(s).trim()).filter(Boolean);
  } else if (typeof merged.sweepPresets === "string" && merged.sweepPresets.trim()) {
    sweepPresets = merged.sweepPresets.split(",").map((s) => s.trim()).filter(Boolean);
  }

  const workingSpace = merged.workingSpace || (merged.linearHdr || merged.outExr ? "linear16f" : "srgb8");
  const linearHdr = workingSpace === "linear16f" || Boolean(merged.linearHdr) || Boolean(merged.outExr);
  const float16 = Boolean(merged.float16 || merged.outProres || linearHdr);

  const shObj = (merged.shutter && typeof merged.shutter === "object" && !Array.isArray(merged.shutter))
    ? merged.shutter
    : {};
  const optStrictNum = (v, def, name) => {
    if (v === undefined) return def;
    if (v === null || v === "" || typeof v === "boolean") throw new Error(`Invalid numeric value for ${name}: ${JSON.stringify(v)}`);
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`Invalid numeric value for ${name}: ${JSON.stringify(v)}`);
    return n;
  };
  const optStrictBool = (v, def) => {
    if (v === undefined) return def;
    if (typeof v === "boolean") return v;
    if (typeof v === "string") {
      const s = v.trim().toLowerCase();
      if (s === "true" || s === "1" || s === "on") return true;
      if (s === "false" || s === "0" || s === "off" || s === "") return false;
    }
    return Boolean(v);
  };

  let shutterRamp = null;
  const rawRamp = merged.shutterRamp !== undefined ? merged.shutterRamp : shObj.ramp;
  if (rawRamp !== undefined && rawRamp !== null) {
    if (Array.isArray(rawRamp)) {
      if (rawRamp.some((x) => x === null || x === "" || typeof x === "boolean")) {
        throw new Error(`Invalid --shutter-ramp: ${JSON.stringify(rawRamp)}`);
      }
      shutterRamp = rawRamp.map(Number);
    } else if (typeof rawRamp === "string") {
      if (!rawRamp.trim()) throw new Error('Invalid --shutter-ramp: ""');
      const parts = rawRamp.split(",").map((s) => s.trim());
      if (parts.some((x) => x === "")) throw new Error(`Invalid --shutter-ramp: ${JSON.stringify(rawRamp)}`);
      shutterRamp = parts.map(Number);
    } else {
      throw new Error(`Invalid --shutter-ramp: ${JSON.stringify(rawRamp)}`);
    }
  }
  const extraLayers = merged.extraLayers !== undefined ? merged.extraLayers : shObj.extraLayers;

  return {
    id: merged.id || null,
    preset: merged.preset,
    patch: merged.patch,
    channels: normCh,
    loops,
    audio: merged.audio,
    audioChannel: merged.audioChannel ? String(merged.audioChannel).toUpperCase() : undefined,
    source: merged.source,
    text: merged.text,
    font: merged.font,
    textSize: merged.textSize !== undefined ? Number(merged.textSize) : undefined,
    ink: merged.ink,
    bg: merged.bg,
    params: [...defParams, ...jobParams],
    neutralBase: Boolean(merged.neutralBase),
    stageEnabled: merged.stageEnabled && typeof merged.stageEnabled === "object" ? { ...merged.stageEnabled } : null,
    flowPrime: merged.flowPrime && typeof merged.flowPrime === "object" ? JSON.parse(JSON.stringify(merged.flowPrime)) : null,
    automate: merged.automate,
    fcpxmlCuts: merged.fcpxmlCuts,
    fcpxmlProject: merged.fcpxmlProject,
    width: merged.width !== undefined ? Number(merged.width) : 1280,
    height: merged.height !== undefined ? Number(merged.height) : 960,
    fps: merged.fps !== undefined ? Number(merged.fps) : 30,
    duration: (typeof merged.duration === "string" && merged.duration.toLowerCase() === "auto")
      ? "auto"
      : (merged.duration !== undefined ? Number(merged.duration) : 4),
    warmup: merged.warmup !== undefined ? Number(merged.warmup) : 24,
    seed: merged.seed !== undefined && merged.seed !== null ? Number(merged.seed) : undefined,
    float16,
    linearHdr,
    workingSpace,
    hdrBoost: merged.hdrBoost !== undefined ? Number(merged.hdrBoost) : 0,
    shutterAngle: optStrictNum(merged.shutterAngle !== undefined ? merged.shutterAngle : shObj.angleDeg, 0, "shutterAngle"),
    shutterSweep: optStrictNum(merged.shutterSweep !== undefined ? merged.shutterSweep : shObj.sweepDeg, 0, "shutterSweep"),
    shutterSubframes: optStrictNum(merged.shutterSubframes !== undefined ? merged.shutterSubframes : shObj.subframes, 0, "shutterSubframes"),
    pxPerSample: optStrictNum(merged.pxPerSample !== undefined ? merged.pxPerSample : shObj.pxPerSample, 0.35, "pxPerSample"),
    shutterNMin: optStrictNum(merged.shutterNMin !== undefined ? merged.shutterNMin : shObj.nMin, 4, "shutterNMin"),
    shutterNMax: optStrictNum(merged.shutterNMax !== undefined ? merged.shutterNMax : shObj.nMax, 64, "shutterNMax"),
    shutterRamp,
    shutterStrict: optStrictBool(merged.shutterStrict !== undefined ? merged.shutterStrict : shObj.strict, false),
    extraLayers: extraLayers !== undefined ? extraLayers : null,
    strict: Boolean(merged.strict),
    timeout: merged.timeout !== undefined ? Number(merged.timeout) : 0,
    png: merged.png,
    pngAt: merged.pngAt !== undefined && merged.pngAt !== null ? Number(merged.pngAt) : undefined,
    out: merged.out,
    outFrames: merged.outFrames,
    outExr: merged.outExr,
    outFramesStart: merged.outFramesStart !== undefined ? Number(merged.outFramesStart) : 1,
    outFramesPattern: (() => {
      if (merged.outFramesPattern === undefined || merged.outFramesPattern === null) return null;
      const p = String(merged.outFramesPattern);
      if (!/^[A-Za-z0-9._-]+%0?\d*d[A-Za-z0-9._-]*$/.test(p) || p.includes("..")) {
        throw new Error(`Invalid outFramesPattern "${p}" (must be bare printf filename pattern)`);
      }
      return p;
    })(),
    outProres: merged.outProres,
    proresProfile,
    contactSheet: merged.contactSheet,
    sheetFrames: merged.sheetFrames !== undefined ? Number(merged.sheetFrames) : 6,
    sheetTimes,
    sheetCols: merged.sheetCols !== undefined ? Number(merged.sheetCols) : undefined,
    sheetTileWidth: merged.sheetTileWidth !== undefined ? Number(merged.sheetTileWidth) : 480,
    sweep: parseSweepSpec(merged.sweep),
    sweepPresets,
    provenance: (() => {
      if (merged.provenance === undefined || merged.provenance === null || merged.provenance === false) return null;
      if (typeof merged.provenance !== "string") {
        throw new Error("Invalid provenance value (expected file path string or false)");
      }
      if (!merged.provenance.trim()) {
        throw new Error("Invalid provenance value (empty path)");
      }
      return merged.provenance;
    })(),
    noProvenance: merged.provenance === false ? true : optStrictBool(merged.noProvenance, false),
    legacyWebcodecs: Boolean(merged.legacyWebcodecs),
    returnContactSheetPng: Boolean(merged.returnContactSheetPng),
    transitionDuration: (merged.transitionDuration !== undefined && merged.transitionDuration !== null && Number.isFinite(Number(merged.transitionDuration)) && Number(merged.transitionDuration) > 0)
      ? Number(merged.transitionDuration)
      : undefined,
  };
}

export class BendrWorker {
  constructor(opts = {}) {
    this.indexHtml = opts.indexHtml || path.resolve(ROOT, "index.html");
    this.pipeServer = new PipeServer(this.indexHtml);
    this.browser = null;
    this.context = null;
    this.page = null;
    this.pageErrors = [];
    this.consoleErrors = [];
    this.capabilities = null;
    this.probeCache = new Map();
    this.startedAt = 0;
    this.jobsCompleted = 0;
    this._queue = Promise.resolve();
    this._busy = false;
    this._queueDepth = 0;
    this._closing = false;
    this._activeInPipes = null;
    this._activeWriters = null;
  }

  get busy() { return this._busy; }
  get queueLength() { return this._queueDepth; }

  async start() {
    if (!fs.existsSync(this.indexHtml)) {
      throw new Error(`Built bundle not found: ${this.indexHtml}. Run \`npm run build\` first.`);
    }
    await this.pipeServer.start();
    await this._launchBrowser();
    this.startedAt = Date.now();
    return this.capabilities;
  }

  async _launchBrowser() {
    const { chromium } = loadPlaywright();
    const glArgs = process.platform === "darwin"
      ? ["--use-gl=angle", "--use-angle=metal", "--enable-webgl", "--ignore-gpu-blocklist"]
      : ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--disable-gpu-watchdog"];

    this.browser = await chromium.launch(resolveChromiumLaunchOpts(chromium, glArgs));
    this.context = await this.browser.newContext({
      viewport: { width: 1280, height: 960 },
      acceptDownloads: true,
    });
    this.page = await this.context.newPage();
    this.pageErrors = [];
    this.consoleErrors = [];
    this.page.on("pageerror", (e) => this.pageErrors.push(String(e)));
    this.page.on("console", (m) => {
      if (m.type() === "error") this.consoleErrors.push(m.text());
    });

    await this.page.addInitScript(() => {
      try { localStorage.setItem("bendr.seen", "1"); } catch (_) {}
    });
    await this.page.goto(`${this.pipeServer.baseUrl}/`, { waitUntil: "load" });
    await this.page.waitForFunction(() => Boolean(window.__bendr), { timeout: 20000 });
    this.capabilities = await this.page.evaluate(() => {
      window.__bendr.setHeadlessPaused(true);
      return window.__bendr.capabilities();
    });
  }

  async _ensureHealthy() {
    let healthy = false;
    if (this.browser && this.browser.isConnected() && this.page && !this.page.isClosed()) {
      try {
        const cap = await this.page.evaluate(() => window.__bendr && window.__bendr.capabilities());
        healthy = Boolean(cap && !cap.ctxLost);
      } catch (_) {
        healthy = false;
      }
    }
    if (!healthy) {
      await this._closeBrowserOnly();
      await this._launchBrowser();
    }
  }

  async _closeBrowserOnly() {
    const b = this.browser;
    this.browser = null;
    this.context = null;
    this.page = null;
    if (!b) return;
    let timer = null;
    try {
      await Promise.race([
        b.close().catch(() => {}),
        new Promise((resolve) => {
          timer = setTimeout(() => {
            try {
              const proc = typeof b.process === "function" ? b.process() : null;
              if (proc) proc.kill("SIGKILL");
            } catch (_) {}
            resolve();
          }, 3000);
          timer.unref();
        }),
      ]);
    } catch (_) {} finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Queue a job for serialized execution on the warm GPU page.
   */
  runJob(rawJob, opts = {}) {
    if (this._closing) return Promise.reject(new Error("Worker is shutting down"));
    this._queueDepth++;
    const p = this._queue.then(async () => {
      this._busy = true;
      try {
        return await this._executeJob(rawJob, opts);
      } finally {
        this._busy = false;
        this._queueDepth = Math.max(0, this._queueDepth - 1);
      }
    });
    this._queue = p.catch(() => {});
    return p;
  }

  async _executeJob(rawJob, opts = {}) {
    const tStart = Date.now();
    const baseDir = opts.baseDir || process.cwd();
    const job = normalizeJobSpec(rawJob);

    // Validate and resolve duration (including "auto") via shared validateJobSpec.
    // Skip ffprobe in --legacy-webcodecs mode when duration is explicit so zero-ffprobe hosts still work.
    const probeCache = this.probeCache;
    const needProbe = !(job.legacyWebcodecs && typeof job.duration === "number" && Number.isFinite(job.duration) && job.duration > 0);
    const valOpts = {
      baseDir,
      probe: needProbe,
      probeCache,
      allowNoOutputs: Boolean(job.returnContactSheetPng),
      assertAllowedPath: opts.assertAllowedPath || null,
    };
    const validated = validateJobSpec(job, valOpts);
    const preJob = { ...job, duration: validated.resolved.duration };
    const warnings = [...validated.warnings];

    if (preJob.legacyWebcodecs && (preJob.outFrames || preJob.outProres || preJob.contactSheet || preJob.outExr)) {
      throw new Error("--legacy-webcodecs only supports --out (MP4) and --png; remove --out-frames, --out-prores, --out-exr, and --contact-sheet");
    }

    await this._ensureHealthy();
    this.pageErrors = [];
    this.consoleErrors = [];

    const vp = this.page.viewportSize();
    const needW = Math.max(1280, preJob.width);
    const needH = Math.max(960, preJob.height);
    if (!vp || vp.width < needW || vp.height < needH) {
      await this.page.setViewportSize({ width: needW, height: needH });
    }

    if (preJob.legacyWebcodecs && preJob.out) {
      return await this._executeLegacyWebCodecs(preJob, validated, warnings, baseDir, tStart);
    }

    const jobId = crypto.randomBytes(8).toString("hex");
    const resolveOut = (p) => (p ? (path.isAbsolute(p) ? p : path.resolve(baseDir, p)) : null);
    const outPng = resolveOut(preJob.png);
    const outMp4 = resolveOut(preJob.out);
    const outProres = resolveOut(preJob.outProres);
    const outFrames = resolveOut(preJob.outFrames);
    const outExr = resolveOut(preJob.outExr);
    const outSheet = resolveOut(preJob.contactSheet);

    // Step 1: Full factory reset + load preset / patch / params / source / size / float16 / workingSpace
    const initInfo = await this.page.evaluate((cfg) => {
      const B = window.__bendr;
      B.resetFull();
      if (cfg.seed !== undefined) B.setSeed(cfg.seed);
      if (cfg.neutralBase) {
        B.setGlobals({
          routes: [], outModel: 0, osdMode: 0, mixMode: 0, mixBlend: 0, mixKey: 0,
          meltMode: 0, meltMode2: 0, meltModeM: 0, mixKeySrc: 0,
          flowField: 0, flowEdge: 2, scanRevH: false, scanRevV: false,
        });
        const neutralChan = {
          chromaBleed: 0, chromaDelay: 0, lumaBleed: 0, vBleed: 0,
          rainbow: 0, dotCrawl: 0, ringing: 0, signalNoise: 0, chromaNoise: 0,
          hWobble: 0, tear: 0, vRoll: 0, jitter: 0, humBar: 0,
          tapeSpeed: 0, tracking: 0, trackPhase: 0, trackHunt: 0, dropout: 0,
          chromaLoss: 0, crease: 0, headClog: 0, azimuth: 0, headSwitch: 0,
          tapeWow: 0, flutter: 0, tapeStretch: 0, edgeDmg: 0, printThru: 0, hiss: 0,
          stillNoise: 0, shuttleNz: 0, genLoss: 0, glow: 0, fbAmount: 0,
        };
        for (const ch of ["A", "B", "C", "D"]) B.setParams(neutralChan, ch);
        B.setParams({
          scanlines: 0, aperture: 0, curvature: 0, cornerRound: 0, vignette: 0,
          bloom: 0, halation: 0, defocus: 0, grain: 0, meltZoom: 0,
        });
      }
      if (cfg.preset) {
        const matched = B.loadPreset(cfg.preset);
        if (!matched) throw new Error(`Preset not found: "${cfg.preset}"`);
      }
      if (cfg.patchObj) B.loadPatch(cfg.patchObj);
      if (cfg.source || cfg.text !== undefined) {
        const mode = cfg.source || (cfg.text !== undefined ? "text" : "synth");
        const o = {};
        if (cfg.text !== undefined) {
          o.text = {
            body: String(cfg.text).replace(/\\n/g, "\n"),
            font: cfg.font || "mono",
            size: cfg.textSize || 0.14,
            ink: cfg.ink || "#d8ffe8",
            bg: cfg.bg || "#000000",
            track: 0.06,
          };
        }
        B.setSource("A", mode, o);
      }
      for (const p of cfg.params) {
        if (!B.setParam(p.key, p.val, p.ch, p.hasPrefix)) {
          throw new Error(`Unknown BENDR parameter: ${p.raw || p.key}`);
        }
      }
      if (cfg.stageEnabled) {
        for (const [st, en] of Object.entries(cfg.stageEnabled)) {
          B.setStageEnabled(st, en);
        }
      }
      if (cfg.automate) B.validateAutomate(cfg.automate);
      if (cfg.seed !== undefined) B.setSeed(cfg.seed);
      let workingSpace = "srgb8";
      let float16Active = false;
      if (cfg.workingSpace === "linear16f") {
        workingSpace = B.setWorkingSpace("linear16f", { alloc: false });
        float16Active = B.isFloat16();
      } else {
        B.setWorkingSpace("srgb8", { float16: cfg.float16, alloc: false });
        float16Active = cfg.float16 ? B.setFloat16(true, { alloc: false }) : B.setFloat16(false, { alloc: false });
      }
      B.setHdrBoost(cfg.hdrBoost || 0);
      B.setLinearOdt(true);
      B.setSize(cfg.width, cfg.height);
      return { float16Active, workingSpace, maxTex: B.capabilities().maxTex };
    }, {
      preset: preJob.preset,
      patchObj: validated.patchObj,
      neutralBase: preJob.neutralBase,
      stageEnabled: preJob.stageEnabled,
      source: preJob.source,
      text: preJob.text,
      font: preJob.font,
      textSize: preJob.textSize,
      ink: preJob.ink,
      bg: preJob.bg,
      params: preJob.params,
      automate: validated.autoObj,
      seed: preJob.seed,
      float16: preJob.float16,
      workingSpace: preJob.workingSpace,
      hdrBoost: preJob.hdrBoost,
      outExr: Boolean(outExr),
      width: preJob.width,
      height: preJob.height,
    });

    if (preJob.float16 && !initInfo.float16Active) {
      warnings.push("WebGL EXT_color_buffer_float unavailable; falling back to promoted 8-bit readback");
    }

    // Step 2: Prepare ffmpeg binary input pipes for all media channels (+ optional flowPrime)
    const inPipes = {};
    this._activeInPipes = inPipes;
    const stillCache = new Map();
    const wantIn16 = Boolean(preJob.float16 && initInfo.float16Active);
    const useLinearHdr = Boolean(initInfo.workingSpace === "linear16f");
    for (const [ch, probe] of Object.entries(validated.probedChannels)) {
      inPipes[ch] = createInputChannelPipe(ch, probe, {
        want16: wantIn16,
        linearHdr: useLinearHdr,
        fps: preJob.fps,
        loop: preJob.loops.has(ch),
        maxTex: initInfo.maxTex,
        targetW: preJob.width,
        targetH: preJob.height,
      });
    }

    const primeBuffers = new Map();
    const flowPrimes = [];
    for (const [ch, pair] of Object.entries(validated.probedPrimes || {})) {
      const pPrev = createInputChannelPipe(ch, pair.prev, {
        want16: wantIn16,
        linearHdr: useLinearHdr,
        fps: preJob.fps,
        maxTex: initInfo.maxTex,
        targetW: preJob.width,
        targetH: preJob.height,
      });
      const prevBuf = await pPrev.decodeAt(0);
      pPrev.close();
      primeBuffers.set(`${ch}:prev`, prevBuf);
      let pRefMeta = null;
      if (pair.ref) {
        const pRef = createInputChannelPipe(ch, pair.ref, {
          want16: wantIn16,
          linearHdr: useLinearHdr,
          fps: preJob.fps,
          maxTex: initInfo.maxTex,
          targetW: preJob.width,
          targetH: preJob.height,
        });
        const refBuf = await pRef.decodeAt(0);
        pRef.close();
        primeBuffers.set(`${ch}:ref`, refBuf);
        pRefMeta = {
          refUrl: `${this.pipeServer.baseUrl}/pipe/prime/${jobId}/${ch}/ref`,
          refW: pRef.width,
          refH: pRef.height,
          refFormat: pRef.uploadFormat,
          refLinear: pRef.isLinear,
        };
      }
      flowPrimes.push({
        ch,
        prevUrl: `${this.pipeServer.baseUrl}/pipe/prime/${jobId}/${ch}/prev`,
        prevW: pPrev.width,
        prevH: pPrev.height,
        prevFormat: pPrev.uploadFormat,
        prevLinear: pPrev.isLinear,
        ...(pRefMeta || {}),
      });
    }

    const estFrames = Math.max(1, Math.floor(preJob.duration * preJob.fps));
    const timeoutMs = (preJob.timeout > 0 ? preJob.timeout : Math.max(240, estFrames * 0.5 + 60)) * 1000;
    const deadline = Date.now() + timeoutMs;

    let activeWriters = null;
    let framesWritten = 0;
    let pipeWriteErr = null;
    const outFormat = outExr ? "rgba32f" : (preJob.float16 ? "rgba16ui" : "rgba8");
    const expectedOutBytes = preJob.width * preJob.height * (outFormat === "rgba32f" ? 16 : (outFormat === "rgba16ui" ? 8 : 4));

    this.pipeServer.registerJob(jobId, {
      expectedOutBytes,
      onInputFrame: async (ch, frameIdx) => {
        const pipe = inPipes[ch];
        if (!pipe) throw new Error(`No input pipe for channel ${ch}`);
        return await pipe.getFrame(frameIdx);
      },
      onStillFrame: async (ch, key) => {
        const pipe = inPipes[ch];
        if (!pipe) throw new Error(`No input pipe for channel ${ch}`);
        const cacheKey = `${ch}:${key}`;
        if (stillCache.has(cacheKey)) return stillCache.get(cacheKey);
        const t = Number(key);
        const buf = await pipe.decodeAt(Number.isFinite(t) ? t : 0);
        stillCache.set(cacheKey, buf);
        return buf;
      },
      onPrimeFrame: async (ch, slot) => primeBuffers.get(`${ch}:${slot}`) || null,
      onOutputFrame: async (frameIdx, buf) => {
        if (Date.now() > deadline) {
          throw Object.assign(new Error(`Render timed out after ${(timeoutMs / 1000).toFixed(1)}s at frame ${frameIdx}/${estFrames}`), { statusCode: 504 });
        }
        if (buf.length !== expectedOutBytes) {
          throw Object.assign(new Error(`Output frame ${frameIdx} byte length mismatch: expected ${expectedOutBytes}, got ${buf.length}`), { statusCode: 400 });
        }
        if (!activeWriters) throw new Error("No active output writers");
        try {
          await activeWriters.writeFrame(buf);
          framesWritten++;
          if (opts.onProgress) opts.onProgress({ frame: frameIdx + 1, total: estFrames });
        } catch (err) {
          pipeWriteErr = err;
          throw err;
        }
      },
    });

    const inChannelKeys = Object.keys(inPipes);
    let initialFrame0Uploaded = false;
    let didPreRender = false;
    let wroteOutPng = false;
    let wroteOutSheet = false;
    let contactSheetMeta = null;
    let contactSheetPngBuf = null;
    let timelineResult = null;
    const outputTargets = {
      png: outPng,
      mp4: outMp4,
      prores: outProres,
      framesDir: outFrames,
      exrDir: outExr,
      contactSheet: outSheet,
    };
    const provTarget = !preJob.noProvenance
      ? (preJob.provenance ? resolveOut(preJob.provenance) : defaultProvenancePath(outputTargets))
      : null;
    if (provTarget) {
      try { fs.unlinkSync(provTarget); } catch (_) {}
    }
    if (outFrames) {
      try { fs.unlinkSync(path.join(outFrames, "provenance.json")); } catch (_) {}
    }
    if (outExr) {
      try { fs.unlinkSync(path.join(outExr, "provenance.json")); } catch (_) {}
    }

    try {
      const wantTimeline = Boolean(outMp4 || outProres || outFrames || outExr);

      // Step 3: Still PNG (--png)
      if (outPng) {
        const useAt = preJob.pngAt !== undefined && preJob.pngAt > 0;
        for (const ch of inChannelKeys) {
          const pipe = inPipes[ch];
          let url;
          if (!useAt && wantTimeline) {
            await pipe.startAndGetFrame0();
            url = `${this.pipeServer.baseUrl}/pipe/in/${jobId}/${ch}/0`;
            initialFrame0Uploaded = true;
          } else {
            const key = useAt ? String(preJob.pngAt) : "0";
            url = `${this.pipeServer.baseUrl}/pipe/still/${jobId}/${ch}/${key}`;
          }
          await this.page.evaluate(async (c) => {
            await window.__bendr.fetchRawFrame(c.ch, c.url, c.token, c.w, c.h, { format: c.format, linear: c.linear });
          }, { ch, url, token: this.pipeServer.token, w: pipe.width, h: pipe.height, format: pipe.uploadFormat, linear: pipe.isLinear });
        }

        const pngDataUrl = await this.page.evaluate(async (cfg) => {
          const B = window.__bendr;
          const hdrs = cfg.token ? { "X-Bendr-Token": cfg.token } : {};
          if (cfg.seed !== undefined) B.resetEngine();
          else B.flush();
          for (const fp of (cfg.flowPrimes || [])) {
            const r1 = await fetch(fp.prevUrl, { headers: hdrs });
            if (!r1.ok) throw new Error(`flowPrime prev fetch failed (${fp.ch}): ${r1.status}`);
            const ab1 = await r1.arrayBuffer();
            let ab2 = null;
            if (fp.refUrl) {
              const r2 = await fetch(fp.refUrl, { headers: hdrs });
              if (!r2.ok) throw new Error(`flowPrime ref fetch failed (${fp.ch}): ${r2.status}`);
              ab2 = await r2.arrayBuffer();
            }
            B.flowPrimeRaw(fp.ch, ab1, fp.prevW, fp.prevH, { format: fp.prevFormat, linear: fp.prevLinear }, ab2, fp.refW || 0, fp.refH || 0, ab2 ? { format: fp.refFormat, linear: fp.refLinear } : null);
          }
          const steps = Math.max(1, cfg.warmup);
          for (let i = 0; i < steps; i++) {
            B.renderAt(100 + (cfg.pngAt || 0) + i / cfg.fps, 1 / cfg.fps);
          }
          return B.grabPNG();
        }, { seed: preJob.seed, warmup: preJob.warmup, fps: preJob.fps, pngAt: preJob.pngAt, flowPrimes, token: this.pipeServer.token });

        fs.mkdirSync(path.dirname(outPng), { recursive: true });
        fs.writeFileSync(outPng, Buffer.from(pngDataUrl.replace(/^data:image\/png;base64,/, ""), "base64"));
        wroteOutPng = true;
        didPreRender = true;
      }

      // Step 4: Lookdev contact sheet (--contact-sheet)
      if (outSheet || preJob.returnContactSheetPng) {
        const sheetTiles = this._buildContactSheetTiles(preJob, jobId, inPipes);
        const sheetRes = await this.page.evaluate((cfg) => window.__bendr.renderContactSheet(cfg), {
          tiles: sheetTiles,
          cols: preJob.sheetCols,
          tileW: preJob.sheetTileWidth,
          fps: preJob.fps,
          warmup: Math.min(preJob.warmup, 12),
          seed: preJob.seed,
          pipeBase: this.pipeServer.baseUrl,
          token: this.pipeServer.token,
        });
        contactSheetPngBuf = Buffer.from(sheetRes.png.replace(/^data:image\/png;base64,/, ""), "base64");
        if (outSheet) {
          fs.mkdirSync(path.dirname(outSheet), { recursive: true });
          fs.writeFileSync(outSheet, contactSheetPngBuf);
          wroteOutSheet = true;
        }
        contactSheetMeta = {
          path: outSheet,
          width: sheetRes.width,
          height: sheetRes.height,
          cols: sheetRes.cols,
          rows: sheetRes.rows,
          tiles: sheetRes.tiles,
        };
        didPreRender = true;
        // Contact sheet may have loaded frames at other timestamps; restart frame0 for timeline if needed
        initialFrame0Uploaded = false;
      }

      // Step 5: Unified single-pass binary-piped timeline render (--out / --out-prores / --out-frames / --out-exr)
      if (wantTimeline) {
        if (outExr) {
          await this.page.evaluate(() => window.__bendr.setLinearOdt(false));
          if (outMp4 || outProres || outFrames) {
            warnings.push("Combining --out-exr with MP4/ProRes/PNG outputs applies a clean linear-to-sRGB ODT to display outputs and bypasses post-ODT CRT/grade styling; render display outputs without --out-exr for full post-ODT styling.");
          }
        }
        const inChannelSpecs = [];
        for (const ch of inChannelKeys) {
          const pipe = inPipes[ch];
          if (!initialFrame0Uploaded) {
            pipe.close();
            await pipe.startAndGetFrame0();
          }
          inChannelSpecs.push({
            ch,
            w: pipe.width,
            h: pipe.height,
            want16: pipe.want16,
            format: pipe.uploadFormat,
            linear: pipe.isLinear,
            initialUploaded: initialFrame0Uploaded,
          });
        }

        const outFramesExisted = Boolean(outFrames && fs.existsSync(outFrames));
        const outExrExisted = Boolean(outExr && fs.existsSync(outExr));
        activeWriters = createOutputWriters(
          {
            ...preJob,
            audio: resolveOut(preJob.audio),
            out: outMp4,
            outProres,
            outFrames,
            outExr,
          },
          {
            width: preJob.width,
            height: preJob.height,
            fps: preJob.fps,
            total: estFrames,
            want16: Boolean(preJob.float16),
            outFormat,
            flipOutput: true,
          },
          validated.probedChannels
        );

        let timer = null;
        this._activeWriters = activeWriters;
        let timedOut = false;
        const runPromise = this.page.evaluate((cfg) => window.__bendr.runPipedRender(cfg), {
          pipeBase: this.pipeServer.baseUrl,
          token: this.pipeServer.token,
          jobId,
          duration: preJob.duration,
          fps: preJob.fps,
          width: preJob.width,
          height: preJob.height,
          automate: validated.autoObj,
          seed: preJob.seed,
          resetEngine: true,
          strict: preJob.strict,
          shutter: (preJob.shutterAngle > 0 || preJob.shutterSweep > 0) ? {
            angleDeg: preJob.shutterAngle,
            sweepDeg: preJob.shutterSweep,
            subframes: preJob.shutterSubframes,
            pxPerSample: preJob.pxPerSample,
            nMin: preJob.shutterNMin,
            nMax: preJob.shutterNMax,
            ramp: preJob.shutterRamp,
            strict: preJob.shutterStrict,
            extraLayers: preJob.extraLayers || [],
          } : null,
          outWant16: Boolean(preJob.float16),
          outFormat,
          flowPrimes,
          inChannels: inChannelSpecs,
        });
        // Prevent unhandled rejection if timeout fires while browser evaluate is still unwinding
        runPromise.catch(() => {});

        try {
          const timeoutPromise = new Promise((_, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              reject(Object.assign(new Error(`Render timed out after ${(timeoutMs / 1000).toFixed(1)}s`), { statusCode: 504 }));
            }, Math.max(1000, deadline - Date.now()));
          });
          timelineResult = await Promise.race([runPromise, timeoutPromise]);
          clearTimeout(timer);
          if (pipeWriteErr) throw pipeWriteErr;
          await activeWriters.finish();
        } catch (err) {
          if (timer) clearTimeout(timer);
          await activeWriters.abort();
          if (timedOut) {
            // Recycle browser so a hung/unwinding evaluate cannot corrupt subsequent warm jobs
            await this._closeBrowserOnly();
          }
          if (outMp4) { try { fs.unlinkSync(outMp4); } catch (_) {} }
          if (outProres) { try { fs.unlinkSync(outProres); } catch (_) {} }
          if (wroteOutPng && outPng) { try { fs.unlinkSync(outPng); } catch (_) {} }
          if (wroteOutSheet && outSheet) { try { fs.unlinkSync(outSheet); } catch (_) {} }
          if (provTarget) { try { fs.unlinkSync(provTarget); } catch (_) {} }
          if (outFrames) {
            try { fs.unlinkSync(path.join(outFrames, "provenance.json")); } catch (_) {}
            if (!outFramesExisted) {
              try { fs.rmSync(outFrames, { recursive: true, force: true }); } catch (_) {}
            } else {
              // Never delete a pre-existing user directory; only remove partial output frame files
              const frameRx = preJob.outFramesPattern ? sequencePatternToRegex(preJob.outFramesPattern) : /^frame_\d{6}\.png$/;
              try {
                for (const f of fs.readdirSync(outFrames)) {
                  if (frameRx.test(f)) {
                    try { fs.unlinkSync(path.join(outFrames, f)); } catch (_) {}
                  }
                }
              } catch (_) {}
            }
          }
          if (outExr) {
            try { fs.unlinkSync(path.join(outExr, "provenance.json")); } catch (_) {}
            if (!outExrExisted) {
              try { fs.rmSync(outExr, { recursive: true, force: true }); } catch (_) {}
            } else {
              const exrRx = preJob.outFramesPattern ? sequencePatternToRegex(preJob.outFramesPattern) : /^frame_\d{6}\.exr$/;
              try {
                for (const f of fs.readdirSync(outExr)) {
                  if (exrRx.test(f)) {
                    try { fs.unlinkSync(path.join(outExr, f)); } catch (_) {}
                  }
                }
              } catch (_) {}
            }
          }
          throw err;
        }
      }

      if (this.pageErrors.length) {
        throw new Error("Uncaught page errors:\n" + this.pageErrors.join("\n"));
      }
      if (this.consoleErrors.length) {
        throw new Error("Browser console.error:\n" + this.consoleErrors.join("\n"));
      }
    } finally {
      if (this._activeWriters === activeWriters) this._activeWriters = null;
      if (this._activeInPipes === inPipes) this._activeInPipes = null;
      for (const pipe of Object.values(inPipes)) pipe.close();
      stillCache.clear();
      primeBuffers.clear();
      this.pipeServer.unregisterJob(jobId);
    }

    const elapsedMs = Date.now() - tStart;
    const totalFrames = timelineResult ? timelineResult.total : (outPng ? 1 : 0);
    this.jobsCompleted++;

    const inputStats = {};
    for (const [ch, pipe] of Object.entries(inPipes)) {
      inputStats[ch] = pipe.stats();
    }

    const hasDiskOutputs = Object.values(outputTargets).some(Boolean);
    let provInfo = null;
    if (hasDiskOutputs && provTarget && !preJob.noProvenance) {
      const inputFiles = {};
      for (const [ch, pr] of Object.entries(validated.probedChannels || {})) {
        if (pr && pr.path) inputFiles[`channel_${ch}`] = pr.path;
      }
      if (typeof preJob.patch === "string") inputFiles.patch = resolveOut(preJob.patch);
      if (validated.automateFile) inputFiles.automate = validated.automateFile;
      if (preJob.fcpxmlCuts) inputFiles.fcpxmlCuts = resolveOut(preJob.fcpxmlCuts);
      if (preJob.audio) inputFiles.audio = resolveOut(preJob.audio);
      for (const [ch, spec] of Object.entries(preJob.flowPrime || {})) {
        if (typeof spec === "string") {
          inputFiles[`flowPrime_${ch}_prev`] = resolveOut(spec);
        } else if (spec && typeof spec === "object") {
          if (spec.prev) inputFiles[`flowPrime_${ch}_prev`] = resolveOut(spec.prev);
          if (spec.ref) inputFiles[`flowPrime_${ch}_ref`] = resolveOut(spec.ref);
        }
      }
      for (const [tk, tp] of Object.entries(validated.timingAssets || {})) {
        inputFiles[`timing_${tk}`] = tp;
      }
      const provPayload = buildRenderProvenance({
        repoRoot: ROOT,
        version: validated.resolved.version,
        workingSpace: initInfo.workingSpace,
        float16: Boolean(preJob.float16 && initInfo.float16Active),
        seed: preJob.seed ?? null,
        width: preJob.width,
        height: preJob.height,
        fps: preJob.fps,
        duration: preJob.duration,
        frames: totalFrames,
        preset: validated.resolved.preset,
        hdrBoost: preJob.hdrBoost || 0,
        shutter: validated.resolved.shutter,
        timing: validated.timingMeta || null,
        config: {
          params: preJob.params,
          stageEnabled: preJob.stageEnabled,
          neutralBase: preJob.neutralBase,
          loops: Array.from(preJob.loops).sort(),
          source: preJob.source || null,
          text: preJob.text || null,
          proresProfile: preJob.outProres ? preJob.proresProfile : null,
          outFramesPattern: preJob.outFramesPattern || null,
          patchSha256: validated.patchObj ? canonicalObjectSha256(validated.patchObj) : null,
          automateSha256: validated.autoObj ? canonicalObjectSha256(validated.autoObj) : null,
        },
        inputFiles,
        outputTargets,
      });
      provInfo = writeRenderProvenance(provTarget, provPayload);
    }

    const result = {
      ok: true,
      id: preJob.id,
      version: validated.resolved.version,
      preset: validated.resolved.preset,
      width: preJob.width,
      height: preJob.height,
      fps: preJob.fps,
      duration: preJob.duration,
      frames: totalFrames,
      float16: Boolean(preJob.float16 && initInfo.float16Active),
      workingSpace: initInfo.workingSpace,
      seed: preJob.seed ?? null,
      flushes: timelineResult && timelineResult.stats ? (timelineResult.stats.flushes || 0) : validated.resolved.flushes,
      shutter: timelineResult && timelineResult.stats ? (timelineResult.stats.shutter || null) : null,
      timing: validated.timingMeta || null,
      provenanceSha256: provInfo ? provInfo.sha256 : null,
      elapsedMs,
      fpsEffective: totalFrames > 0 && elapsedMs > 0 ? +((totalFrames * 1000) / elapsedMs).toFixed(2) : null,
      inputs: inputStats,
      outputs: {
        png: outPng,
        mp4: outMp4,
        prores: outProres,
        framesDir: outFrames,
        exrDir: outExr,
        contactSheet: contactSheetMeta,
        provenance: provInfo ? provInfo.path : null,
      },
      warnings,
    };
    if (preJob.returnContactSheetPng && contactSheetPngBuf) {
      result._contactSheetPngBuf = contactSheetPngBuf;
    }
    return result;
  }

  _buildContactSheetTiles(job, jobId, inPipes) {
    const chList = Object.keys(inPipes);
    const stillInputsAt = (t) => chList.map((ch) => ({
      ch,
      url: `/pipe/still/${jobId}/${ch}/${t.toFixed(4)}`,
      w: inPipes[ch].width,
      h: inPipes[ch].height,
      want16: inPipes[ch].want16,
      format: inPipes[ch].uploadFormat,
      linear: inPipes[ch].isLinear,
    }));

    if (job.sweep) {
      const baseT = job.pngAt || 0;
      return job.sweep.values.map((rawVal) => {
        const parsed = parseParamSpec(`${job.sweep.param}=${rawVal}`);
        return {
          label: `${job.sweep.param}=${rawVal}`,
          restoreBase: true,
          params: [parsed],
          time: baseT,
          pipeInputs: chList.length ? stillInputsAt(baseT) : [],
        };
      });
    }

    if (job.sweepPresets && job.sweepPresets.length) {
      const baseT = job.pngAt || 0;
      return job.sweepPresets.map((name) => ({
        label: name,
        restoreBase: true,
        preset: name,
        time: baseT,
        pipeInputs: chList.length ? stillInputsAt(baseT) : [],
      }));
    }

    // Default: timeline sample strip
    let times = job.sheetTimes;
    if (!times || !times.length) {
      const count = Math.max(1, Math.min(36, Math.round(job.sheetFrames || 6)));
      times = [];
      for (let i = 0; i < count; i++) {
        const frac = count === 1 ? 0 : i / (count - 1);
        const maxT = Math.max(0, job.duration - 1 / job.fps);
        times.push(+(frac * maxT).toFixed(4));
      }
    }
    return times.map((t) => ({
      label: `t=${t.toFixed(2)}s`,
      restoreBase: false,
      time: t,
      warmup: Math.max(1, Math.min(4, job.warmup)),
      pipeInputs: chList.length ? stillInputsAt(t) : [],
    }));
  }

  /**
   * Opt-in legacy HTML5 <video> + in-browser WebCodecs download path (--legacy-webcodecs).
   */
  async _executeLegacyWebCodecs(job, validated, warnings, baseDir, tStart) {
    const resolveOut = (p) => (p ? (path.isAbsolute(p) ? p : path.resolve(baseDir, p)) : null);
    await this.page.evaluate((cfg) => {
      const B = window.__bendr;
      B.resetFull();
      if (cfg.preset) B.loadPreset(cfg.preset);
      if (cfg.patchObj) B.loadPatch(cfg.patchObj);
    }, { preset: job.preset, patchObj: validated.patchObj });

    for (const ch of ["A", "B", "C", "D"]) {
      const vidPath = job.channels[ch];
      if (!vidPath) continue;
      const absVid = path.isAbsolute(vidPath) ? vidPath : path.resolve(baseDir, vidPath);
      await this.page.evaluate((c) => {
        const inp = document.getElementById("fileIn");
        if (inp) inp.dataset.chan = c;
        window.__bendr.setChannel(c);
      }, ch);
      await this.page.setInputFiles("#fileIn", absVid);
      await this.page.waitForFunction((c) => window.__bendr.videoReady(c) || Boolean(window.__bendr.videoError(c)), ch, { timeout: 30000 });
      const vErr = await this.page.evaluate((c) => window.__bendr.videoError(c), ch);
      if (vErr) throw new Error(`Failed to decode video on channel ${ch}: ${vErr}`);
      await this.page.evaluate(({ c, lp }) => window.__bendr.setLoop(c, lp), { c: ch, lp: job.loops.has(ch) });
    }

    if (job.audio) {
      const absAud = path.isAbsolute(job.audio) ? job.audio : path.resolve(baseDir, job.audio);
      const audioInput = await this.page.$('input[type="file"][accept*="audio"]');
      if (audioInput) {
        await audioInput.setInputFiles(absAud);
        await this.page.waitForTimeout(400);
      }
    }

    await this.page.evaluate(() => window.__bendr.pauseAtZero());
    const estFrames = Math.ceil(job.duration * job.fps);
    const timeoutMs = (job.timeout > 0 ? job.timeout : Math.max(240, estFrames * 0.5 + 60)) * 1000;
    let dlErr = null;
    const dlPromise = this.page.waitForEvent("download", { timeout: timeoutMs }).catch((e) => { dlErr = e; return null; });
    const info = await this.page.evaluate((cfg) => {
      const B = window.__bendr;
      if (cfg.source || cfg.text !== undefined) {
        const mode = cfg.source || (cfg.text !== undefined ? "text" : "synth");
        const opts = {};
        if (cfg.text !== undefined) {
          opts.text = {
            body: String(cfg.text).replace(/\\n/g, "\n"),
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
        if (!B.setParam(p.key, p.val, p.ch, p.hasPrefix)) throw new Error(`Unknown BENDR parameter: ${p.raw || p.key}`);
      }
      if (cfg.seed !== undefined) B.setSeed(cfg.seed);
      B.setSize(cfg.width, cfg.height);
      if (cfg.seed !== undefined) B.resetEngine();
      else B.flush();
      for (let i = 0; i < cfg.warmup; i++) B.renderAt(100 + i / cfg.fps, 1 / cfg.fps);
      const png = cfg.wantPng ? B.grabPNG() : null;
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
      return { png };
    }, {
      source: job.source,
      text: job.text,
      font: job.font,
      textSize: job.textSize,
      ink: job.ink,
      bg: job.bg,
      params: job.params,
      width: job.width,
      height: job.height,
      fps: job.fps,
      duration: job.duration,
      automate: validated.autoObj,
      audioChannel: job.audioChannel || null,
      seed: job.seed,
      strict: job.strict,
      warmup: job.warmup,
      wantPng: Boolean(job.png),
    });

    const outPng = resolveOut(job.png);
    const outMp4 = resolveOut(job.out);
    if (outPng && info.png) {
      fs.mkdirSync(path.dirname(outPng), { recursive: true });
      fs.writeFileSync(outPng, Buffer.from(info.png.replace(/^data:image\/png;base64,/, ""), "base64"));
    }

    fs.mkdirSync(path.dirname(outMp4), { recursive: true });
    const renderPromise = this.page.evaluate(() => window.__offlineRenderDone);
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
    if (this.pageErrors.length) {
      throw new Error("Uncaught page errors:\n" + this.pageErrors.join("\n"));
    }
    const stats = await this.page.evaluate(() => window.__bendr.lastRenderStats());
    this.jobsCompleted++;

    const elapsedMs = Date.now() - tStart;
    const totalFrames = stats.frames || estFrames;
    const outputTargets = { png: outPng, mp4: outMp4 };
    const provTarget = !job.noProvenance
      ? (job.provenance ? resolveOut(job.provenance) : defaultProvenancePath(outputTargets))
      : null;
    let provInfo = null;
    if (provTarget && !job.noProvenance) {
      const inputFiles = {};
      for (const ch of ["A", "B", "C", "D"]) {
        if (job.channels[ch]) inputFiles[`channel_${ch}`] = resolveOut(job.channels[ch]);
      }
      if (typeof job.patch === "string") inputFiles.patch = resolveOut(job.patch);
      if (validated.automateFile) inputFiles.automate = validated.automateFile;
      if (job.audio) inputFiles.audio = resolveOut(job.audio);
      for (const [tk, tp] of Object.entries(validated.timingAssets || {})) {
        inputFiles[`timing_${tk}`] = tp;
      }
      const provPayload = buildRenderProvenance({
        repoRoot: ROOT,
        version: validated.resolved.version,
        workingSpace: "srgb8",
        float16: false,
        seed: job.seed ?? null,
        width: job.width,
        height: job.height,
        fps: job.fps,
        duration: job.duration,
        frames: totalFrames,
        preset: validated.resolved.preset,
        hdrBoost: 0,
        shutter: null,
        timing: validated.timingMeta || null,
        config: {
          params: job.params,
          stageEnabled: job.stageEnabled,
          neutralBase: job.neutralBase,
          loops: Array.from(job.loops).sort(),
          source: job.source || null,
          text: job.text || null,
          legacyWebcodecs: true,
          patchSha256: validated.patchObj ? canonicalObjectSha256(validated.patchObj) : null,
          automateSha256: validated.autoObj ? canonicalObjectSha256(validated.autoObj) : null,
        },
        inputFiles,
        outputTargets,
      });
      provInfo = writeRenderProvenance(provTarget, provPayload);
    }

    return {
      ok: true,
      id: job.id,
      version: validated.resolved.version,
      preset: validated.resolved.preset,
      width: job.width,
      height: job.height,
      fps: job.fps,
      duration: job.duration,
      frames: totalFrames,
      float16: false,
      seed: job.seed ?? null,
      flushes: stats.flushes || 0,
      timing: validated.timingMeta || null,
      provenanceSha256: provInfo ? provInfo.sha256 : null,
      elapsedMs,
      fpsEffective: totalFrames && elapsedMs > 0 ? +((totalFrames * 1000) / elapsedMs).toFixed(2) : null,
      inputs: validated.probedChannels,
      outputs: { png: outPng, mp4: outMp4, prores: null, framesDir: null, contactSheet: null, provenance: provInfo ? provInfo.path : null },
      frameLock: stats.channels || {},
      warnings,
    };
  }

  async close() {
    this._closing = true;
    const pipes = this._activeInPipes;
    const writers = this._activeWriters;
    this._activeInPipes = null;
    this._activeWriters = null;
    if (pipes) {
      for (const pipe of Object.values(pipes)) {
        try { pipe.close(); } catch (_) {}
      }
    }
    if (writers) {
      try { await writers.abort(); } catch (_) {}
    }
    await this._closeBrowserOnly();
    await this.pipeServer.close();
  }
}
