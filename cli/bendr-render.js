#!/usr/bin/env node
/**
 * Headless CLI renderer, warm batch runner, and localhost HTTP daemon for BENDR.
 *
 * Examples:
 *   node cli/bendr-render.js --describe param=grain
 *   node cli/bendr-render.js --preset "CLEAN FEED" --video plate.mov --float16 --out-prores out.mov --json
 *   node cli/bendr-render.js --preset "CLEAN FEED" --contact-sheet grid.png --sweep grain=0,0.2,0.5,0.9
 *   node cli/bendr-render.js --batch jobs.json --json
 *   node cli/bendr-render.js --serve --port 8765
 *
 * Set PLAYWRIGHT_PATH=/path/to/playwright if playwright is not installed locally.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VALID_CHANNELS, CLI_DISCRETE_SPECS, parseDiscreteValue, parseFlushEvents } from "../src/core/discrete.js";
import { isMusicalAutomate } from "../src/interchange/timing.js";
import { describeEngine, validateJobSpec, validateAutomateObject, resolveAutomateSpec } from "./lib/describe.js";
import { BendrWorker, parseParamSpec, parseSweepSpec, normalizeJobSpec } from "./lib/worker.js";
import { startServeDaemon, validateServeSecurity } from "./lib/server.js";
import { runFcpExport } from "./lib/fcp_export.js";

const __filename = fileURLToPath(import.meta.url);

export { parseParamSpec };

export function usage() {
  return [
    "Usage: node cli/bendr-render.js [options]",
    "",
    "Discovery & Validation (instant, no browser):",
    "  --describe [filter]     Print JSON schema, presets, and capabilities (filters: all, presets, params,",
    "                          sections, discrete, capabilities, fcp, section=<id>, param=<q>, preset=<q>)",
    "  --dry-run               Validate args, patch, params, automation, FCPXML cuts, and media without rendering",
    "  --json                  Emit structured JSON summary to stdout (logs/warnings move to stderr)",
    "  --export-fcp-moef <f>   Export compound Final Cut Pro Motion Effect Template (.moef) with zero browser",
    "  --export-fcpxml-rig <f> Export FCPXML v1.11 project rig with FxPlug overrides & keyframes (zero browser)",
    "  --fcp-name <title>      Custom title/description for exported FCP Motion Template or FCPXML rig",
    "",
    "Inputs & Styling:",
    "  --preset <name>         Preset name (exact or substring match)",
    "  --patch <file.json>     Full BENDR patch JSON",
    "  --video <file>          Input video, ProRes, image sequence, or still (alias for --channel A=<file>)",
    "  --channel <CH>=<file>   Input media for channel A, B, C, or D (repeatable; loop OFF by default)",
    "  --loop <CH>             Loop channel CH media when shorter than duration (repeatable)",
    "  --audio <file>          Input audio file (overrides video channel audio)",
    "  --audio-channel <CH>    Use audio from channel A, B, C, or D (default: A if it has audio)",
    "  --source <mode>         Source mode (synth, text, pattern, file, etc.)",
    "  --text <string>         Text body for text source",
    "  --font <name>           Font name for text source",
    "  --text-size <num>       Normalized text size",
    "  --ink <hex>             Text foreground color",
    "  --bg <hex>              Text background color",
    "  --param <[CH:]k=val>    Override parameter or discrete mixer key (repeatable)",
    "  --automate <file.json>  Time-varying curves {key: [[t, val], ...]} + optional \"__flush\": [t1, ...]",
    "  --fcpxml-cuts <file>    Extract FCPXML v1.9-v1.11 cut timestamps and merge into \"__flush\"",
    "  --fcpxml-project <name> Select specific <project> in multi-project FCPXML",
    "",
    "Render Settings:",
    "  --width <px>            Output width (default: 1280)",
    "  --height <px>           Output height (default: 960)",
    "  --fps <num>             Frame rate (default: 30)",
    "  --duration <sec|auto>   Render duration in seconds, or \"auto\" to match Channel A (default: 4)",
    "  --warmup <frames>       Warmup frames before still/PNG capture (default: 24)",
    "  --seed <int>            Required deterministic PRNG seed for headless renders",
    "  --float16               Render internal targets and pipe inputs/outputs in 16-bit / RGBA16F precision",
    "  --linear-hdr            Run pipeline in unbounded scene-linear RGBA16F workingSpace (implies --float16)",
    "  --hdr-boost <num>       Highlight expansion factor for SDR inputs under --linear-hdr (default: 0)",
    "  --shutter-angle <deg>   Rotary shutter open angle in degrees (default: 0 = off; e.g. 180)",
    "  --shutter-sweep <deg>   Rolling-shutter gate sweep angle in degrees (default: 0 = global shutter)",
    "  --shutter-subframes <N> Fixed sub-frame sample count (0 = adaptive via --px-per-sample)",
    "  --px-per-sample <num>   Adaptive shutter motion step bound in px (default: 0.35)",
    "  --shutter-n-min <N>     Minimum adaptive shutter sub-frames (default: 4)",
    "  --shutter-n-max <N>     Maximum adaptive shutter sub-frames (default: 64)",
    "  --shutter-ramp <a,b>    Smoothstep pan-shutter ramp 0->angle from frame a to frame b",
    "  --shutter-strict        Fail closed if any visible layer exceeds --shutter-n-max * --px-per-sample",
    "  --flow-prime <CH=p[,r]> Prime flow stage previous/reference frames before frame 0",
    "  --strict                Fail with non-zero exit if any frame lock error occurs",
    "  --timeout <sec>         Render timeout in seconds (default: scaled from frame count, min 240s)",
    "  --legacy-webcodecs      Use legacy HTML5 <video> + in-browser WebCodecs download for --out",
    "",
    "Outputs & Lookdev:",
    "  --png <out.png>         Save single still frame PNG",
    "  --png-at <sec>          Timestamp in seconds to sample piped video inputs for --png",
    "  --out <out.mp4>         Render H.264 MP4 (BT.709, yuv420p, AAC audio)",
    "  --out-frames <dir>      Export lossless PNG sequence (16-bit RGBA PNG with --float16, 8-bit otherwise)",
    "  --out-exr <dir>         Export unbounded 32-bit float OpenEXR sequence (implies --linear-hdr)",
    "  --out-prores <mov>      Export Apple ProRes MOV via RGBA16F pipe (10-bit 422 HQ or 4444)",
    "  --prores-profile <p>    ProRes profile: hq (default, 422 HQ) or 4444 (4444 with alpha)",
    "  --provenance <file>     Explicit output path for deterministic provenance.json sidecar",
    "  --no-provenance         Disable automatic provenance.json sidecar emission",
    "  --contact-sheet <png>   Render labeled multi-tile lookdev contact sheet PNG",
    "  --sheet-frames <N>      Number of timeline tiles for --contact-sheet (default: 6)",
    "  --sheet-times <list>    Explicit comma-separated timestamps for --contact-sheet (e.g. 0,1.5,3)",
    "  --sheet-cols <N>        Grid column count for --contact-sheet",
    "  --sheet-tile-width <px> Tile width in pixels for --contact-sheet (default: 480)",
    "  --sweep <k=v1,v2,...>   Parameter sweep contact sheet (e.g. --sweep grain=0,0.2,0.5,0.9)",
    "  --sweep-presets <list>  Preset comparison contact sheet (comma-separated preset names)",
    "",
    "Warm Batch & Daemon Modes:",
    "  --batch <jobs.json>     Run multiple jobs on one warm Chromium instance ({ defaults, jobs })",
    "  --continue-on-error     In --batch mode, continue remaining jobs after a job failure",
    "  --serve                 Start persistent localhost HTTP JSON render API daemon",
    "  --port <N>              Port for --serve (default: 8765; use 0 for ephemeral)",
    "  --host <addr>           Bind address for --serve (default: 127.0.0.1)",
    "  --auth-token <secret>   Bearer/X-Bendr-Token secret for --serve (auto-generated on loopback if omitted)",
    "  --allow-remote          Allow non-loopback --host binding (requires --auth-token)",
    "  --work-dir <dir>        Restrict --serve input/output file paths to <dir> (required for remote writes)",
    "  --idle-timeout <sec>    Auto-shutdown --serve daemon after N idle seconds",
    "  --help                  Show this message",
  ].join("\n");
}

export function validateAutomate(autoObj, baseDir = process.cwd()) {
  if (!autoObj || typeof autoObj !== "object" || Array.isArray(autoObj)) {
    throw new Error("Automation file must be a JSON object {key: [[t, val], ...]}");
  }
  const obj = isMusicalAutomate(autoObj)
    ? resolveAutomateSpec(autoObj, { baseDir }).autoObj
    : autoObj;
  for (const [k, pts] of Object.entries(obj)) {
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
    _explicitWidth: false, _explicitHeight: false, _explicitDuration: false,
    strict: false, float16: false, linearHdr: false, hdrBoost: 0, proresProfile: "hq", timeout: 0,
    shutterAngle: 0, shutterSweep: 0, shutterSubframes: 0, pxPerSample: 0.35,
    shutterNMin: 4, shutterNMax: 64, shutterRamp: null, shutterStrict: false,
    provenance: null, noProvenance: false,
    flowPrime: {},
    json: false, dryRun: false, describe: null,
    batch: null, continueOnError: false,
    serve: false, port: 8765, host: "127.0.0.1", authToken: "", allowRemote: false, workDir: "", idleTimeout: 0,
    legacyWebcodecs: false,
    sheetFrames: 6, sheetTileWidth: 480,
  };

  const boolFlags = new Set([
    "--strict", "--float16", "--linear-hdr", "--shutter-strict", "--no-provenance", "--json", "--dry-run", "--continue-on-error",
    "--serve", "--allow-remote", "--legacy-webcodecs",
  ]);
  const valueFlags = new Set([
    "--preset", "--patch", "--video", "--channel", "--loop", "--audio", "--audio-channel",
    "--source", "--text", "--font", "--text-size", "--ink", "--bg", "--param", "--automate",
    "--fcpxml-cuts", "--fcpxml-project",
    "--width", "--height", "--fps", "--duration", "--warmup", "--seed", "--timeout",
    "--hdr-boost", "--shutter-angle", "--shutter-sweep", "--shutter-subframes",
    "--px-per-sample", "--shutter-n-min", "--shutter-n-max", "--shutter-ramp", "--flow-prime",
    "--out", "--png", "--png-at", "--out-frames", "--out-exr", "--out-prores", "--prores-profile",
    "--provenance",
    "--export-fcp-moef", "--export-fcpxml-rig", "--fcp-name",
    "--contact-sheet", "--sheet-frames", "--sheet-times", "--sheet-cols", "--sheet-tile-width",
    "--sweep", "--sweep-presets",
    "--batch", "--port", "--host", "--auth-token", "--work-dir", "--idle-timeout",
  ]);

  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--help" || k === "-h") {
      args.help = true;
      return args;
    }
    if (k === "--describe") {
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        args.describe = next;
        i++;
      } else {
        args.describe = "all";
      }
      continue;
    }
    if (boolFlags.has(k)) {
      if (k === "--strict") args.strict = true;
      else if (k === "--float16") args.float16 = true;
      else if (k === "--linear-hdr") { args.linearHdr = true; args.float16 = true; }
      else if (k === "--shutter-strict") args.shutterStrict = true;
      else if (k === "--no-provenance") args.noProvenance = true;
      else if (k === "--json") args.json = true;
      else if (k === "--dry-run") args.dryRun = true;
      else if (k === "--continue-on-error") args.continueOnError = true;
      else if (k === "--serve") args.serve = true;
      else if (k === "--allow-remote") args.allowRemote = true;
      else if (k === "--legacy-webcodecs") args.legacyWebcodecs = true;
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
    else if (k === "--fcpxml-cuts") args.fcpxmlCuts = v;
    else if (k === "--fcpxml-project") args.fcpxmlProject = v;
    else if (k === "--width") { args.width = parseStrictInt(k, v); args._explicitWidth = true; }
    else if (k === "--height") { args.height = parseStrictInt(k, v); args._explicitHeight = true; }
    else if (k === "--fps") args.fps = parseFloat(v);
    else if (k === "--duration") { args.duration = v.toLowerCase() === "auto" ? "auto" : parseFloat(v); args._explicitDuration = true; }
    else if (k === "--warmup") args.warmup = parseStrictInt(k, v);
    else if (k === "--seed") args.seed = parseStrictInt(k, v);
    else if (k === "--timeout") args.timeout = parseFloat(v);
    else if (k === "--hdr-boost") args.hdrBoost = parseFloat(v);
    else if (k === "--shutter-angle") args.shutterAngle = parseFloat(v);
    else if (k === "--shutter-sweep") args.shutterSweep = parseFloat(v);
    else if (k === "--shutter-subframes") args.shutterSubframes = parseStrictInt(k, v);
    else if (k === "--px-per-sample") args.pxPerSample = parseFloat(v);
    else if (k === "--shutter-n-min") args.shutterNMin = parseStrictInt(k, v);
    else if (k === "--shutter-n-max") args.shutterNMax = parseStrictInt(k, v);
    else if (k === "--shutter-ramp") {
      const parts = v.split(",").map((x) => x.trim());
      if (parts.length !== 2 || !/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) {
        throw new Error(`Invalid --shutter-ramp "${v}" (expected <startF,endF> non-negative integers)`);
      }
      const a = parseInt(parts[0], 10), b = parseInt(parts[1], 10);
      if (b <= a) throw new Error(`Invalid --shutter-ramp "${v}" (endF must be > startF)`);
      args.shutterRamp = [a, b];
    }
    else if (k === "--flow-prime") {
      const eq = v.indexOf("=");
      if (eq <= 0 || eq === v.length - 1) throw new Error(`Invalid --flow-prime "${v}" (expected <A|B|C|D>=<prev>[,<ref>])`);
      const ch = v.slice(0, eq).toUpperCase();
      if (!VALID_CHANNELS.has(ch)) throw new Error(`Unknown channel "${v.slice(0, eq)}" in --flow-prime`);
      const rhs = v.slice(eq + 1);
      const comma = rhs.indexOf(",");
      args.flowPrime[ch] = comma >= 0 ? { prev: rhs.slice(0, comma), ref: rhs.slice(comma + 1) } : { prev: rhs };
    }
    else if (k === "--out") args.out = v;
    else if (k === "--png") args.png = v;
    else if (k === "--png-at") args.pngAt = parseFloat(v);
    else if (k === "--out-frames") args.outFrames = v;
    else if (k === "--out-exr") args.outExr = v;
    else if (k === "--out-prores") args.outProres = v;
    else if (k === "--prores-profile") {
      const p = v.toLowerCase();
      if (p !== "hq" && p !== "4444") throw new Error(`Invalid --prores-profile "${v}" (expected hq or 4444)`);
      args.proresProfile = p;
    } else if (k === "--provenance") {
      if (!v || !v.trim()) throw new Error("Empty path for --provenance");
      args.provenance = v;
    }
    else if (k === "--export-fcp-moef") args.exportFcpMoef = v;
    else if (k === "--export-fcpxml-rig") args.exportFcpxmlRig = v;
    else if (k === "--fcp-name") args.fcpName = v;
    else if (k === "--contact-sheet") args.contactSheet = v;
    else if (k === "--sheet-frames") args.sheetFrames = parseStrictInt(k, v);
    else if (k === "--sheet-times") args.sheetTimes = v;
    else if (k === "--sheet-cols") args.sheetCols = parseStrictInt(k, v);
    else if (k === "--sheet-tile-width") args.sheetTileWidth = parseStrictInt(k, v);
    else if (k === "--sweep") args.sweep = parseSweepSpec(v);
    else if (k === "--sweep-presets") args.sweepPresets = v;
    else if (k === "--batch") args.batch = v;
    else if (k === "--port") args.port = parseStrictInt(k, v);
    else if (k === "--host") args.host = v;
    else if (k === "--auth-token") args.authToken = v;
    else if (k === "--work-dir") args.workDir = v;
    else if (k === "--idle-timeout") args.idleTimeout = parseFloat(v);
  }

  if (args.outProres) args.float16 = true;
  if (args.outExr) { args.linearHdr = true; args.float16 = true; }
  args.workingSpace = args.linearHdr ? "linear16f" : "srgb8";

  // Non-render modes skip output presence requirement
  if (args.describe !== null) return args;
  // 3. Persistent localhost HTTP daemon (--serve)
  if (args.serve) {
    if (!Number.isInteger(args.port) || args.port < 0 || args.port > 65535) {
      throw new Error(`Invalid --port: ${args.port} (expected 0..65535)`);
    }
    if (!Number.isFinite(args.idleTimeout) || args.idleTimeout < 0) {
      throw new Error(`Invalid --idle-timeout: ${args.idleTimeout}`);
    }
    validateServeSecurity({ host: args.host, allowRemote: args.allowRemote, authToken: args.authToken });
    return args;
  }
  if (args.batch) {
    if (!fs.existsSync(path.resolve(args.batch))) {
      throw new Error(`File not found for --batch: ${args.batch}`);
    }
    return args;
  }

  const hasFcpExport = Boolean(args.exportFcpMoef || args.exportFcpxmlRig);
  const hasRenderOutput = Boolean(args.png || args.out || args.outFrames || args.outExr || args.outProres || args.contactSheet);
  if (!args.dryRun && !hasRenderOutput && !hasFcpExport) {
    throw new Error("Specify at least one output: --png, --out, --out-frames, --out-exr, --out-prores, --contact-sheet, --export-fcp-moef, and/or --export-fcpxml-rig (or use --describe, --dry-run, --batch, --serve)");
  }

  for (const numKey of ["width", "height", "fps", "warmup", "timeout", "sheetFrames", "sheetTileWidth"]) {
    if (!Number.isFinite(args[numKey]) || (numKey !== "warmup" && numKey !== "timeout" && args[numKey] <= 0) || args[numKey] < 0) {
      throw new Error(`Invalid numeric value for --${numKey}: ${args[numKey]}`);
    }
  }
  if (!Number.isFinite(args.shutterAngle) || args.shutterAngle < 0) {
    throw new Error(`Invalid --shutter-angle: ${args.shutterAngle}`);
  }
  if (!Number.isFinite(args.shutterSweep) || args.shutterSweep < 0) {
    throw new Error(`Invalid --shutter-sweep: ${args.shutterSweep}`);
  }
  if (!Number.isInteger(args.shutterSubframes) || args.shutterSubframes < 0) {
    throw new Error(`Invalid --shutter-subframes: ${args.shutterSubframes}`);
  }
  if (!Number.isFinite(args.pxPerSample) || args.pxPerSample <= 0) {
    throw new Error(`Invalid --px-per-sample: ${args.pxPerSample}`);
  }
  if (!Number.isInteger(args.shutterNMin) || args.shutterNMin < 1) {
    throw new Error(`Invalid --shutter-n-min: ${args.shutterNMin}`);
  }
  if (!Number.isInteger(args.shutterNMax) || args.shutterNMax < args.shutterNMin) {
    throw new Error(`Invalid --shutter-n-max: ${args.shutterNMax} (must be >= shutterNMin=${args.shutterNMin})`);
  }
  if (args.sheetCols !== undefined && (!Number.isInteger(args.sheetCols) || args.sheetCols < 1)) {
    throw new Error(`Invalid numeric value for --sheet-cols: ${args.sheetCols}`);
  }
  if (args.duration !== "auto" && (!Number.isFinite(args.duration) || args.duration <= 0)) {
    throw new Error(`Invalid numeric value for --duration: ${args.duration}`);
  }
  if (args.seed !== undefined && (!Number.isInteger(args.seed) || !Number.isFinite(args.seed))) {
    throw new Error(`Invalid integer value for --seed: ${args.seed}`);
  }
  if (args.pngAt !== undefined && (!Number.isFinite(args.pngAt) || args.pngAt < 0)) {
    throw new Error(`Invalid value for --png-at: ${args.pngAt}`);
  }
  if (args.audioChannel && !args.channels[args.audioChannel]) {
    throw new Error(`--audio-channel ${args.audioChannel} has no video file loaded`);
  }
  for (const fileKey of ["audio", "patch", "automate", "fcpxmlCuts"]) {
    if (args[fileKey] && !fs.existsSync(path.resolve(args[fileKey]))) {
      const flag = fileKey === "fcpxmlCuts" ? "--fcpxml-cuts" : `--${fileKey}`;
      throw new Error(`File not found for ${flag}: ${args[fileKey]}`);
    }
  }
  return args;
}

function printHumanResult(res, log) {
  for (const w of res.warnings || []) console.warn("WARNING:", w);
  if (res.outputs.png) log("PNG saved:", res.outputs.png);
  if (res.outputs.contactSheet && res.outputs.contactSheet.path) {
    const cs = res.outputs.contactSheet;
    log(`Contact sheet saved (${cs.tiles} tiles, ${cs.width}x${cs.height}):`, cs.path);
  }
  if (res.outputs.mp4) log(`MP4 saved (${res.frames}f, ${res.fpsEffective || "?"} fps):`, res.outputs.mp4);
  if (res.outputs.framesDir) log(`Frames saved (${res.float16 ? "16-bit" : "8-bit"} PNG x${res.frames}):`, res.outputs.framesDir);
  if (res.outputs.exrDir) log(`EXR saved (32-bit float linear x${res.frames}):`, res.outputs.exrDir);
  if (res.outputs.prores) log(`ProRes saved (RGBA16F=${res.float16}, ${res.frames}f):`, res.outputs.prores);
  if (res.outputs.provenance) log("Provenance saved:", res.outputs.provenance);
}

export async function runCli(argv = process.argv) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usage());
    return;
  }

  // 1. Instant --describe (zero browser)
  if (args.describe !== null) {
    const payload = describeEngine(args.describe);
    console.log(JSON.stringify(payload, null, 2));
    return payload;
  }

  // 2. Instant --dry-run (zero browser)
  if (args.dryRun && !args.batch) {
    const job = normalizeJobSpec(args);
    const hasRenderOutputs = Boolean(args.png || args.out || args.outFrames || args.outProres || args.contactSheet || args.outExr);
    const isFcpOnly = Boolean((args.exportFcpMoef || args.exportFcpxmlRig) && !hasRenderOutputs);
    const val = validateJobSpec(job, {
      probe: true,
      allowNoOutputs: true,
      allowFcpVirtual: Boolean(args.exportFcpMoef || args.exportFcpxmlRig),
      allowNoSeed: isFcpOnly,
    });
    const out = { ok: true, mode: "dry-run", warnings: val.warnings, resolved: val.resolved };
    if (args.json) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      console.log(`Dry run OK: ${val.resolved.width}x${val.resolved.height} @ ${val.resolved.fps}fps, ${val.resolved.frames} frames (${val.resolved.float16 ? "RGBA16F" : "RGBA8"}, ~${val.resolved.estimatedRawMB} MB raw)`);
      if (val.resolved.preset) console.log(`  Preset: ${val.resolved.preset}`);
      if (val.resolved.flushes) console.log(`  Flushes: ${val.resolved.flushes} (${val.resolved.flushTimes.join(", ")})`);
      for (const w of val.warnings) console.warn("WARNING:", w);
    }
    return out;
  }

  // 2b. Zero-browser FCP export (--export-fcp-moef / --export-fcpxml-rig)
  const hasRenderOutputs = Boolean(args.png || args.out || args.outFrames || args.outProres || args.contactSheet || args.outExr);
  if ((args.exportFcpMoef || args.exportFcpxmlRig) && !args.batch && !hasRenderOutputs) {
    const fcpRes = runFcpExport(args);
    if (args.json) {
      console.log(JSON.stringify(fcpRes, null, 2));
    } else {
      if (fcpRes.outputs.moef) console.log("FCP Motion Template (.moef) saved:", fcpRes.outputs.moef);
      if (fcpRes.outputs.fcpxml) console.log("FCPXML v1.11 rig saved:", fcpRes.outputs.fcpxml);
      const cov = fcpRes.coverage;
      const chainParts = [...(cov.activePlugins || []), ...(cov.transitionPlugins || [])];
      const chain = chainParts.map((p) => `${p.name} (${p.overrideCount})`).join(" -> ") || "Passthrough";
      console.log(`  Signal chain: ${chain}`);
      console.log(`  Coverage: ${cov.mappedParamCount} mapped, ${cov.unmappedActiveParamCount} unmapped (${Math.round(cov.coverageRatio * 100)}%)`);
      if (cov.needsHeadlessBake) {
        console.log("  Note: Some active features require headless BENDR baking for exact parity.");
      }
      for (const w of fcpRes.warnings) console.warn("WARNING:", w);
    }
    return fcpRes;
  }
  // 3. Persistent localhost HTTP daemon (--serve)
  if (args.serve) {
    const { readyInfo, closedPromise } = await startServeDaemon({
      host: args.host,
      port: args.port,
      authToken: args.authToken,
      allowRemote: args.allowRemote,
      workDir: args.workDir,
      idleTimeout: args.idleTimeout,
    });
    console.log(JSON.stringify(readyInfo));
    await closedPromise;
    return readyInfo;
  }

  const log = args.json ? (...a) => console.error(...a) : (...a) => console.log(...a);
  const withSignalCleanup = async (worker, fn) => {
    let exiting = false;
    const onSig = (sig, code) => {
      if (exiting) return;
      exiting = true;
      console.error(`Received ${sig}; shutting down BENDR worker...`);
      worker.close().catch(() => {}).finally(() => process.exit(code));
    };
    const onInt = () => onSig("SIGINT", 130);
    const onTerm = () => onSig("SIGTERM", 143);
    process.on("SIGINT", onInt);
    process.on("SIGTERM", onTerm);
    try {
      return await fn();
    } finally {
      process.off("SIGINT", onInt);
      process.off("SIGTERM", onTerm);
      await worker.close();
    }
  };

  // 4. Warm multi-job --batch runner
  if (args.batch) {
    const batchPath = path.resolve(args.batch);
    const batchDir = path.dirname(batchPath);
    const raw = JSON.parse(fs.readFileSync(batchPath, "utf8"));
    const defaults = Array.isArray(raw) ? {} : (raw.defaults || {});
    const jobsList = Array.isArray(raw) ? raw : (raw.jobs || []);
    if (!Array.isArray(jobsList) || !jobsList.length) {
      throw new Error(`Batch manifest "${args.batch}" must contain a non-empty "jobs" array`);
    }

    if (args.dryRun) {
      const probeCache = new Map();
      const validatedJobs = jobsList.map((j, i) => {
        const spec = normalizeJobSpec(j, defaults);
        const v = validateJobSpec(spec, { baseDir: batchDir, probe: true, probeCache });
        return { index: i, id: spec.id || `job_${i + 1}`, ok: true, warnings: v.warnings, resolved: v.resolved };
      });
      const summary = { ok: true, mode: "batch-dry-run", count: validatedJobs.length, jobs: validatedJobs };
      if (args.json) console.log(JSON.stringify(summary, null, 2));
      else log(`Batch dry run OK: ${validatedJobs.length} jobs validated.`);
      return summary;
    }

    const t0 = Date.now();
    const worker = new BendrWorker();
    const results = [];
    let failed = 0;
    await withSignalCleanup(worker, async () => {
      await worker.start();
      for (let i = 0; i < jobsList.length; i++) {
        const spec = normalizeJobSpec(jobsList[i], defaults);
        if (!spec.id) spec.id = `job_${i + 1}`;
        try {
          const res = await worker.runJob(spec, { baseDir: batchDir });
          results.push(res);
          if (!args.json) {
            log(`[${i + 1}/${jobsList.length}] ${spec.id} OK (${res.elapsedMs}ms)`);
            printHumanResult(res, log);
          }
        } catch (err) {
          failed++;
          const msg = err && err.message ? err.message : String(err);
          results.push({ ok: false, id: spec.id, error: msg });
          if (!args.continueOnError) throw err;
          console.error(`[${i + 1}/${jobsList.length}] ${spec.id} FAILED: ${msg}`);
        }
      }
    });
    const summary = {
      ok: failed === 0,
      mode: "batch",
      count: jobsList.length,
      succeeded: jobsList.length - failed,
      failed,
      elapsedMs: Date.now() - t0,
      jobs: results,
    };
    if (args.json) console.log(JSON.stringify(summary, null, 2));
    else log(`Batch complete: ${summary.succeeded}/${summary.count} succeeded in ${summary.elapsedMs}ms`);
    if (failed > 0) process.exitCode = 1;
    return summary;
  }

  // 5. Single-shot render via BendrWorker
  const worker = new BendrWorker();
  return await withSignalCleanup(worker, async () => {
    await worker.start();
    const fcpVirtualKeys = new Set(["gradePalettePreset", "gradePalPreset"]);
    const renderJob = (args.exportFcpMoef || args.exportFcpxmlRig)
      ? { ...args, params: (args.params || []).filter((p) => !fcpVirtualKeys.has(p.key)) }
      : args;
    const res = await worker.runJob(renderJob);
    if (args.exportFcpMoef || args.exportFcpxmlRig) {
      const fcpRes = runFcpExport(args);
      res.outputs.moef = fcpRes.outputs.moef;
      res.outputs.fcpxml = fcpRes.outputs.fcpxml;
      res.fcpCoverage = fcpRes.coverage;
      if (fcpRes.warnings.length) res.warnings = [...(res.warnings || []), ...fcpRes.warnings];
    }
    if (args.json) console.log(JSON.stringify(res, null, 2));
    else {
      printHumanResult(res, log);
      if (res.outputs.moef) log("FCP Motion Template (.moef) saved:", res.outputs.moef);
      if (res.outputs.fcpxml) log("FCPXML v1.11 rig saved:", res.outputs.fcpxml);
    }
    return res;
  });
}

let isDirectEntry = false;
if (process.argv[1]) {
  try { isDirectEntry = fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename); }
  catch (_) { isDirectEntry = path.resolve(process.argv[1]) === __filename; }
}
if (isDirectEntry) {
  const wantJson = process.argv.includes("--json");
  runCli().catch((e) => {
    const msg = e && e.message ? e.message : String(e);
    if (wantJson) {
      console.log(JSON.stringify({ ok: false, error: msg }));
    } else {
      console.error(msg);
    }
    process.exit(1);
  });
}
