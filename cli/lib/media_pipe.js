/* Media probing, lockstep ffmpeg raw input frame pipes (video, ProRes, EXR/PNG sequences, stills), and unified ffmpeg output encoders. */
import fs from "node:fs";
import path from "node:path";
import { spawn, execFile, execFileSync } from "node:child_process";

const STILL_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff", ".exr", ".bmp", ".dpx"]);
const SEQ_RE = /%0?\d*d/;

let _toolsCache = null;

export function hasFfmpegTools() {
  if (_toolsCache) return _toolsCache;
  let ffmpeg = false;
  let ffprobe = false;
  try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); ffmpeg = true; } catch (_) {}
  try { execFileSync("ffprobe", ["-version"], { stdio: "ignore" }); ffprobe = true; } catch (_) {}
  _toolsCache = { ffmpeg, ffprobe };
  return _toolsCache;
}

function parseRate(rateStr) {
  if (!rateStr || rateStr === "0/0") return null;
  const s = String(rateStr);
  const slash = s.indexOf("/");
  if (slash >= 0) {
    const n = Number(s.slice(0, slash));
    const d = Number(s.slice(slash + 1));
    if (Number.isFinite(n) && Number.isFinite(d) && d > 0) return n / d;
    return null;
  }
  const v = Number(s);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * Inspect a directory for an image sequence (e.g., frame_000001.png or shot_0001.exr).
 * Skips non-numbered files (like cover.png) and sorts numerically by frame number.
 */
function detectDirSequence(dirPath) {
  const files = fs.readdirSync(dirPath)
    .filter((f) => !f.startsWith(".") && STILL_EXTS.has(path.extname(f).toLowerCase()));
  if (!files.length) return null;

  const groups = new Map();
  for (const f of files) {
    const m = /^(.*?)(\d+)(\.[^.]+)$/.exec(f);
    if (!m) continue;
    const key = `${m[1]}\0${m[3].toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, { prefix: m[1], ext: m[3], items: [] });
    groups.get(key).items.push({ f, num: parseInt(m[2], 10), digits: m[2].length });
  }
  if (!groups.size) return null;

  // Pick the largest numbered group
  let best = null;
  for (const g of groups.values()) {
    if (!best || g.items.length > best.items.length) best = g;
  }
  best.items.sort((a, b) => a.num - b.num);
  const first = best.items[0];
  const padded = best.items.some((x) => x.f.slice(best.prefix.length).startsWith("0"));
  const fmt = padded ? `%0${first.digits}d` : `%d`;
  return {
    pattern: path.join(dirPath, `${best.prefix}${fmt}${best.ext}`),
    startNumber: first.num,
    count: best.items.length,
    ext: best.ext.toLowerCase(),
    firstFile: path.join(dirPath, first.f),
  };
}

/**
 * Inspect a printf image sequence pattern like /path/frame_%06d.png to find its matching files.
 */
function resolveSequencePattern(patternPath) {
  const dir = path.dirname(patternPath);
  const base = path.basename(patternPath);
  if (!fs.existsSync(dir)) {
    throw new Error(`Directory not found for image sequence: ${patternPath}`);
  }
  const reStr = "^"
    + base
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/%0?(\d*)d/, (_, n) => (n ? `(\\d{${n},})` : "(\\d+)"))
    + "$";
  const re = new RegExp(reStr);
  const matches = fs.readdirSync(dir)
    .map((f) => ({ f, m: re.exec(f) }))
    .filter((x) => x.m)
    .sort((a, b) => parseInt(a.m[1], 10) - parseInt(b.m[1], 10));
  if (!matches.length) {
    throw new Error(`No files matched image sequence pattern: ${patternPath}`);
  }
  return {
    pattern: patternPath,
    startNumber: parseInt(matches[0].m[1], 10),
    count: matches.length,
    ext: path.extname(matches[0].f).toLowerCase(),
    firstFile: path.join(dir, matches[0].f),
  };
}

/**
 * Probe a media file, still image, image sequence pattern, or image sequence directory via ffprobe.
 * Optionally caches by path + mtime in `cache` Map.
 */
export function probeMedia(inputPath, cache = null) {
  const absPath = path.resolve(inputPath);

  if (SEQ_RE.test(path.basename(absPath))) {
    const seq = resolveSequencePattern(absPath);
    const firstProbe = probeSingleFile(seq.firstFile, cache);
    return {
      ...firstProbe,
      kind: "sequence",
      path: seq.pattern,
      fps: null,
      duration: null,
      startNumber: seq.startNumber,
      frameCount: seq.count,
      hasAudio: false,
      isExr: seq.ext === ".exr",
    };
  }

  if (!fs.existsSync(absPath)) {
    throw new Error(`Input media not found: ${inputPath}`);
  }

  const stat = fs.statSync(absPath);
  if (stat.isDirectory()) {
    const seq = detectDirSequence(absPath);
    if (!seq) throw new Error(`No image sequence files found in directory: ${inputPath}`);
    const firstProbe = probeSingleFile(seq.firstFile, cache);
    return {
      ...firstProbe,
      kind: "sequence",
      path: seq.pattern,
      fps: null,
      duration: null,
      startNumber: seq.startNumber,
      frameCount: seq.count,
      hasAudio: false,
      isExr: seq.ext === ".exr",
    };
  }

  return probeSingleFile(absPath, cache, stat.mtimeMs);
}

function probeSingleFile(absPath, cache, mtimeMs = null) {
  const mt = mtimeMs !== null ? mtimeMs : fs.statSync(absPath).mtimeMs;
  const cacheKey = `${absPath}@${mt}`;
  if (cache && cache.has(cacheKey)) return cache.get(cacheKey);

  const ext = path.extname(absPath).toLowerCase();
  const isStillExt = STILL_EXTS.has(ext);
  let rawJson;
  try {
    rawJson = execFileSync(
      "ffprobe",
      [
        "-v", "error",
        "-show_entries", "format=duration:stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,avg_frame_rate,nb_frames,color_transfer,color_space",
        "-of", "json",
        absPath,
      ],
      { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }
    );
  } catch (e) {
    throw new Error(`ffprobe failed on "${absPath}": ${e.stderr || e.message}`);
  }

  const data = JSON.parse(rawJson);
  const streams = data.streams || [];
  const v = streams.find((s) => s.codec_type === "video");
  if (!v || !v.width || !v.height) {
    throw new Error(`No video/image stream found in "${absPath}"`);
  }
  const hasAudio = streams.some((s) => s.codec_type === "audio");
  const fps = parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate) || null;
  const dur = Number(data.format && data.format.duration);
  const nbFrames = Number(v.nb_frames);
  const isStill = isStillExt && (!Number.isFinite(nbFrames) || nbFrames <= 1);

  const info = {
    kind: isStill ? "still" : "video",
    path: absPath,
    width: Number(v.width),
    height: Number(v.height),
    duration: isStill ? null : (Number.isFinite(dur) && dur > 0 ? dur : null),
    fps: isStill ? null : (fps ? +fps.toFixed(4) : null),
    codec: v.codec_name || null,
    pixFmt: v.pix_fmt || null,
    colorTransfer: v.color_transfer || null,
    colorSpace: v.color_space || null,
    hasAudio,
    isExr: ext === ".exr",
  };
  if (cache) cache.set(cacheKey, info);
  return info;
}

/**
 * Compute target upload dimensions capped to WebGL MAX_TEXTURE_SIZE while preserving aspect ratio.
 */
function capDims(w, h, maxTex) {
  if (!maxTex || (w <= maxTex && h <= maxTex)) return { w, h, scaled: false };
  const scale = maxTex / Math.max(w, h);
  return {
    w: Math.max(2, Math.round((w * scale) / 2) * 2),
    h: Math.max(2, Math.round((h * scale) / 2) * 2),
    scaled: true,
  };
}

function ffmpegFps(fps) {
  const f = Number(fps) || 30;
  if (Math.abs(f - 23.976) < 0.01) return "24000/1001";
  if (Math.abs(f - 29.97) < 0.01) return "30000/1001";
  if (Math.abs(f - 59.94) < 0.01) return "60000/1001";
  if (Math.abs(f - Math.round(f)) < 1e-6) return String(Math.round(f));
  return String(f);
}

function buildInputVf(targetW, targetH, scaled, fps, includeFps) {
  const parts = [];
  if (includeFps && fps > 0) parts.push(`fps=${ffmpegFps(fps)}`);
  if (scaled) parts.push(`scale=${targetW}:${targetH}:flags=lanczos+accurate_rnd+full_chroma_int`);
  parts.push("vflip");
  return parts.join(",");
}

function buildStillArgs(probe, targetW, targetH, scaled, want16, timeSec = 0, jobFps = 30, loop = false) {
  const pixFmt = want16 ? "rgba64le" : "rgba";
  const ffArgs = ["-hide_banner", "-loglevel", "error"];
  if (probe.isExr) ffArgs.push("-apply_trc", "iec61966_2_1");
  if (probe.kind === "video" && timeSec > 0) ffArgs.push("-ss", String(timeSec));
  if (probe.kind === "sequence") {
    const baseNum = probe.startNumber || 0;
    const count = Math.max(1, probe.frameCount || 1);
    let relIdx = Math.max(0, Math.round(timeSec * jobFps));
    relIdx = loop ? (relIdx % count) : Math.min(relIdx, count - 1);
    ffArgs.push("-start_number", String(baseNum + relIdx));
  }
  ffArgs.push("-i", probe.path);
  ffArgs.push("-vf", buildInputVf(targetW, targetH, scaled, 0, false));
  if (want16) ffArgs.push("-sws_flags", "accurate_rnd+full_chroma_int");
  ffArgs.push("-frames:v", "1", "-f", "rawvideo", "-pix_fmt", pixFmt, "pipe:1");
  return { ffArgs, expected: targetW * targetH * (want16 ? 8 : 4) };
}

function decodeSingleFrameSync(probe, targetW, targetH, scaled, want16, timeSec = 0, jobFps = 30, loop = false) {
  const { ffArgs, expected } = buildStillArgs(probe, targetW, targetH, scaled, want16, timeSec, jobFps, loop);
  const buf = execFileSync("ffmpeg", ffArgs, { maxBuffer: Math.max(expected + 65536, 64 * 1024 * 1024) });
  if (buf.length < expected) {
    throw new Error(`ffmpeg decoded short still frame for "${probe.path}": expected ${expected} bytes, got ${buf.length}`);
  }
  return buf.subarray(0, expected);
}

function decodeSingleFrameAsync(probe, targetW, targetH, scaled, want16, timeSec = 0, jobFps = 30, loop = false) {
  const { ffArgs, expected } = buildStillArgs(probe, targetW, targetH, scaled, want16, timeSec, jobFps, loop);
  return new Promise((resolve, reject) => {
    execFile("ffmpeg", ffArgs, { encoding: "buffer", maxBuffer: Math.max(expected + 65536, 64 * 1024 * 1024) }, (err, stdout, stderr) => {
      if (err) {
        const msg = stderr ? stderr.toString("utf8").trim() : err.message;
        reject(new Error(`ffmpeg still decode failed for "${probe.path}": ${msg || err.message}`));
        return;
      }
      if (!stdout || stdout.length < expected) {
        reject(new Error(`ffmpeg decoded short still frame for "${probe.path}": expected ${expected} bytes, got ${stdout ? stdout.length : 0}`));
        return;
      }
      resolve(stdout.subarray(0, expected));
    });
  });
}

/**
 * Exact-byte frame reader over a Readable stream (ffmpeg stdout) with natural backpressure.
 * Waits for process close before declaring clean EOF so decoder crashes never silently look like EOF.
 */
class FrameStreamReader {
  constructor(proc, frameBytes, label) {
    this.proc = proc;
    this.frameBytes = frameBytes;
    this.label = label;
    this.chunks = [];
    this.buffered = 0;
    this.streamEnded = false;
    this.procClosed = false;
    this.err = null;
    this.stderr = "";
    this.waiter = null;
    this.killed = false;

    proc.stderr.on("data", (d) => {
      this.stderr += d.toString();
      if (this.stderr.length > 8192) this.stderr = this.stderr.slice(-4096);
    });
    proc.stdout.on("data", (chunk) => {
      this.chunks.push(chunk);
      this.buffered += chunk.length;
      if (this.buffered >= this.frameBytes * 2) {
        proc.stdout.pause();
      }
      this._notify();
    });
    proc.stdout.on("end", () => {
      this.streamEnded = true;
      this._notify();
    });
    proc.on("error", (e) => {
      if (!this.err) this.err = new Error(`ffmpeg decoder (${label}) failed to start: ${e.message}`);
      this.streamEnded = true;
      this.procClosed = true;
      this._notify();
    });
    proc.on("close", (code, sig) => {
      if ((code !== 0 || sig) && !this.killed && !this.err) {
        this.err = new Error(`ffmpeg decoder (${label}) exited with ${sig ? "signal " + sig : "code " + code}:\n${this.stderr.slice(-800)}`);
      }
      this.procClosed = true;
      this._notify();
    });
  }

  _isDone() {
    return (this.streamEnded && this.procClosed) || Boolean(this.err) || this.killed;
  }

  _notify() {
    if (!this.waiter) return;
    if (this.buffered >= this.frameBytes || this._isDone()) {
      const w = this.waiter;
      this.waiter = null;
      w();
    }
  }

  _takeFrame() {
    const out = Buffer.allocUnsafe(this.frameBytes);
    let offset = 0;
    while (offset < this.frameBytes && this.chunks.length > 0) {
      const head = this.chunks[0];
      const need = this.frameBytes - offset;
      if (head.length <= need) {
        head.copy(out, offset);
        offset += head.length;
        this.chunks.shift();
      } else {
        head.copy(out, offset, 0, need);
        this.chunks[0] = head.subarray(need);
        offset += need;
      }
    }
    this.buffered -= this.frameBytes;
    if (this.buffered < this.frameBytes * 2 && !this.streamEnded) {
      this.proc.stdout.resume();
    }
    return out;
  }

  async nextFrame() {
    while (this.buffered < this.frameBytes && !this._isDone()) {
      if (!this.streamEnded) this.proc.stdout.resume();
      await new Promise((resolve) => { this.waiter = resolve; });
    }
    if (this.buffered >= this.frameBytes) {
      return this._takeFrame();
    }
    if (this.err) throw this.err;
    if (!this.killed && this.buffered > 0) {
      throw new Error(`ffmpeg decoder (${this.label}) emitted truncated frame: ${this.buffered} of ${this.frameBytes} bytes`);
    }
    return null; // Verified clean EOF (exit code 0, zero trailing partial bytes)
  }

  close() {
    this.killed = true;
    try { this.proc.kill("SIGKILL"); } catch (_) {}
    this.chunks.length = 0;
    this.buffered = 0;
    this.streamEnded = true;
    this.procClosed = true;
    this._notify();
  }
}

/**
 * Create a per-channel lockstep input pipe backed by ffmpeg.
 * Supports video, image sequences, and single stills in 8-bit rgba or 16-bit rgba64le.
 */
export function createInputChannelPipe(ch, probe, opts = {}) {
  const want16 = Boolean(opts.want16);
  const fps = opts.fps || 30;
  const loop = Boolean(opts.loop);
  const maxTex = opts.maxTex || 8192;
  const targetMax = (opts.targetW > 0 && opts.targetH > 0) ? Math.max(opts.targetW, opts.targetH) : maxTex;
  const { w, h, scaled } = capDims(probe.width, probe.height, Math.min(maxTex, targetMax));
  const frameBytes = w * h * (want16 ? 8 : 4);

  let reader = null;
  let stillBuf = null;
  let frame0Buf = null;
  let framesServed = 0;
  let heldCount = 0;
  let expectedIdx = 0;

  const startStream = () => {
    if (probe.kind === "still") {
      stillBuf = decodeSingleFrameSync(probe, w, h, scaled, want16, 0, fps, loop);
      return;
    }
    const pixFmt = want16 ? "rgba64le" : "rgba";
    const ffArgs = ["-hide_banner", "-loglevel", "error"];
    if (probe.isExr) ffArgs.push("-apply_trc", "iec61966_2_1");
    if (loop) ffArgs.push("-stream_loop", "-1");
    if (probe.kind === "sequence") {
      // Image sequences map 1:1 at the job's target fps (never resampled from ffprobe's dummy 25fps).
      ffArgs.push("-framerate", ffmpegFps(fps));
      if (probe.startNumber !== undefined) ffArgs.push("-start_number", String(probe.startNumber));
    }
    ffArgs.push("-i", probe.path);
    const includeFps = probe.kind !== "sequence";
    ffArgs.push("-vf", buildInputVf(w, h, scaled, fps, includeFps));
    if (want16) ffArgs.push("-sws_flags", "accurate_rnd+full_chroma_int");
    ffArgs.push("-f", "rawvideo", "-pix_fmt", pixFmt, "pipe:1");

    const proc = spawn("ffmpeg", ffArgs, { stdio: ["ignore", "pipe", "pipe"] });
    reader = new FrameStreamReader(proc, frameBytes, `in:${ch}`);
  };

  return {
    ch,
    probe,
    width: w,
    height: h,
    want16,
    frameBytes,
    loop,
    pipeKind: `${probe.kind}-${want16 ? "16bit" : "8bit"}`,

    /** Decode a single frame asynchronously at `timeSec` (for --png, --png-at, or --contact-sheet). */
    async decodeAt(timeSec = 0) {
      if (probe.kind === "still") {
        if (!stillBuf) stillBuf = await decodeSingleFrameAsync(probe, w, h, scaled, want16, 0, fps, loop);
        return stillBuf;
      }
      let t = Math.max(0, timeSec);
      if (probe.kind === "video" && probe.duration && probe.duration > 0) {
        t = loop ? (t % probe.duration) : Math.min(t, Math.max(0, probe.duration - 1 / fps));
      }
      return await decodeSingleFrameAsync(probe, w, h, scaled, want16, t, fps, loop);
    },

    /** Start streaming from frame 0 and return frame 0's Buffer (so warmup & frame 0 share it). */
    async startAndGetFrame0() {
      startStream();
      expectedIdx = 0;
      if (probe.kind === "still") {
        framesServed = 1;
        return stillBuf;
      }
      frame0Buf = await reader.nextFrame();
      if (!frame0Buf) throw new Error(`Input decoder for channel ${ch} produced zero frames (${probe.path})`);
      framesServed = 1;
      return frame0Buf;
    },

    /** Return Buffer for sequential frame `idx`, or null (HTTP 204) when frame is held (still or non-loop EOF). */
    async getFrame(idx) {
      if (probe.kind === "still") {
        if (idx === 0) {
          if (!stillBuf) {
            stillBuf = await decodeSingleFrameAsync(probe, w, h, scaled, want16, 0, fps, loop);
          }
          if (framesServed === 0) framesServed = 1;
          expectedIdx = 1;
          return stillBuf;
        }
        heldCount++;
        expectedIdx = idx + 1;
        return null;
      }
      if (!reader) await this.startAndGetFrame0();
      if (idx !== expectedIdx) {
        throw new Error(`Non-sequential frame request on channel ${ch}: expected ${expectedIdx}, got ${idx}`);
      }
      expectedIdx = idx + 1;
      if (idx === 0 && frame0Buf) {
        const b = frame0Buf;
        frame0Buf = null;
        return b;
      }
      const next = await reader.nextFrame();
      if (!next) {
        heldCount++;
        return null; // Hold last frame on GPU (204 No Content)
      }
      framesServed++;
      return next;
    },

    stats() {
      return {
        path: probe.path,
        kind: probe.kind,
        width: w,
        height: h,
        sourceWidth: probe.width,
        sourceHeight: probe.height,
        pipe: `${probe.kind}-${want16 ? "16bit" : "8bit"}`,
        framesDecoded: framesServed,
        framesHeld: heldCount,
      };
    },

    close() {
      if (reader) { reader.close(); reader = null; }
      frame0Buf = null;
      expectedIdx = 0;
    },
  };
}

/**
 * Spawn one or more ffmpeg output encoders (MP4 H.264+AAC, ProRes 422HQ/4444+PCM, 8/16-bit PNG sequence)
 * that all consume identical raw frames from the binary pipe in a single GPU render pass.
 */
export function createOutputWriters(job, sess, probeMap = {}) {
  const want16 = Boolean(sess.want16);
  const pixFmt = want16 ? "rgba64le" : "rgba";
  const flipFilter = sess.flipOutput ? "vflip" : null;
  const writers = [];

  const resolveAudio = () => {
    if (job.audio) return { path: path.resolve(job.audio), loop: true };
    const ch = job.audioChannel || "A";
    const p = probeMap[ch];
    if (p && p.hasAudio && p.path) {
      const loops = job.loops instanceof Set ? job.loops.has(ch) : Array.isArray(job.loops) && job.loops.includes(ch);
      return { path: p.path, loop: Boolean(loops) };
    }
    return null;
  };

  const spawnWriter = (label, ffArgs, outPath) => {
    const proc = spawn("ffmpeg", ffArgs, { stdio: ["pipe", "ignore", "pipe"] });
    let stderr = "";
    const writer = { label, outPath, proc, exited: false, exitErr: null, done: null };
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
        if (code === 0 && !sig) resolve();
        else finishErr(new Error(`ffmpeg (${label}) exited with ${sig ? "signal " + sig : "code " + code}:\n${stderr.slice(-1200)}`));
      });
    });
    writer.done.catch(() => {});
    writers.push(writer);
  };

  const audio = resolveAudio();
  const exactDur = (sess.total / sess.fps).toFixed(6);

  if (job.outFrames) {
    const outDir = path.resolve(job.outFrames);
    fs.mkdirSync(outDir, { recursive: true });
    const ffArgs = [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "rawvideo", "-pix_fmt", pixFmt,
      "-s", `${sess.width}x${sess.height}`,
      "-r", ffmpegFps(sess.fps),
      "-i", "pipe:0",
    ];
    if (flipFilter) ffArgs.push("-vf", flipFilter);
    ffArgs.push("-pix_fmt", want16 ? "rgba64be" : "rgba", path.join(outDir, "frame_%06d.png"));
    spawnWriter("frames", ffArgs, outDir);
  }

  if (job.out) {
    const outMp4 = path.resolve(job.out);
    fs.mkdirSync(path.dirname(outMp4), { recursive: true });
    const ffArgs = [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "rawvideo", "-pix_fmt", pixFmt,
      "-s", `${sess.width}x${sess.height}`,
      "-r", ffmpegFps(sess.fps),
      "-i", "pipe:0",
    ];
    if (audio) {
      if (audio.loop) ffArgs.push("-stream_loop", "-1");
      ffArgs.push("-i", audio.path, "-map", "0:v:0", "-map", "1:a:0?", "-c:a", "aac", "-b:a", "192k", "-t", exactDur);
    }
    const vfParts = [];
    if (flipFilter) vfParts.push(flipFilter);
    vfParts.push("scale=out_color_matrix=bt709", "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709");
    ffArgs.push(
      "-vf", vfParts.join(","),
      "-c:v", "libx264",
      "-preset", "fast",
      "-crf", "16",
      "-x264-params", "no-mbtree=1:rc-lookahead=0",
      "-pix_fmt", "yuv420p",
      "-colorspace", "bt709",
      "-color_primaries", "bt709",
      "-color_trc", "bt709",
      "-movflags", "+faststart+write_colr",
      outMp4,
    );
    spawnWriter("mp4", ffArgs, outMp4);
  }

  if (job.outProres) {
    const outMov = path.resolve(job.outProres);
    fs.mkdirSync(path.dirname(outMov), { recursive: true });
    const profile = job.proresProfile || "hq";
    const profileNum = profile === "4444" ? "4" : "3";
    const outPix = profile === "4444" ? "yuva444p10le" : "yuv422p10le";
    const ffArgs = [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "rawvideo", "-pix_fmt", pixFmt,
      "-s", `${sess.width}x${sess.height}`,
      "-r", ffmpegFps(sess.fps),
      "-i", "pipe:0",
    ];
    if (audio) {
      if (audio.loop) ffArgs.push("-stream_loop", "-1");
      ffArgs.push("-i", audio.path, "-map", "0:v:0", "-map", "1:a:0?", "-c:a", "pcm_s16le", "-t", exactDur);
    }
    const vfParts = [];
    if (flipFilter) vfParts.push(flipFilter);
    vfParts.push("scale=out_color_matrix=bt709", "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709");
    ffArgs.push(
      "-vf", vfParts.join(","),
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
    spawnWriter("prores", ffArgs, outMov);
  }

  const writeChunk = async (w, buf) => {
    if (w.exited || w.exitErr) throw w.exitErr || new Error(`ffmpeg (${w.label}) exited prematurely`);
    const ok = w.proc.stdin.write(buf);
    if (ok) return;
    await new Promise((resolve, reject) => {
      const cleanup = () => {
        w.proc.stdin.off("drain", onDrain);
        w.proc.stdin.off("close", onClose);
        w.proc.stdin.off("error", onErr);
        w.proc.off("close", onProcClose);
      };
      const onDrain = () => { cleanup(); resolve(); };
      const onClose = () => { cleanup(); reject(w.exitErr || new Error(`ffmpeg (${w.label}) stdin closed early`)); };
      const onErr = (err) => { cleanup(); reject(w.exitErr || err); };
      const onProcClose = () => { cleanup(); reject(w.exitErr || new Error(`ffmpeg (${w.label}) exited before consuming all frames`)); };
      w.proc.stdin.once("drain", onDrain);
      w.proc.stdin.once("close", onClose);
      w.proc.stdin.once("error", onErr);
      w.proc.once("close", onProcClose);
    });
  };

  return {
    writers,
    async writeFrame(buf) {
      for (const w of writers) await writeChunk(w, buf);
    },
    async finish() {
      for (const w of writers) {
        try { w.proc.stdin.end(); } catch (_) {}
      }
      await Promise.all(writers.map((w) => w.done));
    },
    async abort() {
      for (const w of writers) {
        try { w.proc.kill("SIGKILL"); } catch (_) {}
      }
      await Promise.allSettled(writers.map((w) => w.done));
    },
  };
}
