import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const CLI = path.join(ROOT, "cli/bendr-render.js");
const require = createRequire(import.meta.url);

function hasPlaywright() {
  for (const c of [process.env.PLAYWRIGHT_PATH, "playwright", path.resolve(ROOT, "node_modules/playwright")].filter(Boolean)) {
    try { require.resolve(c); return true; } catch (_) {}
  }
  return false;
}

function hasFfmpeg() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch (_) {
    return false;
  }
}

const skipBrowser = hasPlaywright() ? false : "Playwright not available";
const skipFull = (!hasPlaywright() || !hasFfmpeg()) ? "Playwright or ffmpeg/ffprobe not available" : false;

function runCliSync(args, extra = {}) {
  return execFileSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    env: process.env,
    encoding: "utf8",
    timeout: 120000,
    ...extra,
  });
}

test("CLI --describe and --dry-run --json work instantly without booting Chromium", () => {
  const descRaw = runCliSync(["--describe", "param=grain"]);
  const desc = JSON.parse(descRaw);
  assert.equal(desc.ok, true);
  assert.ok(desc.params.some((p) => p.id === "grainModel"));
  assert.ok(desc.params.some((p) => p.id === "grainChroma"));

  const tmpXml = path.join(os.tmpdir(), `bendr-dryrun-${Date.now()}.fcpxml`);
  fs.writeFileSync(tmpXml, `<?xml version="1.0"?><fcpxml version="1.11"><library><event><project name="T"><sequence duration="120/24s"><spine><asset-clip offset="0s" duration="48/24s"/><asset-clip offset="48/24s" duration="48/24s"/><asset-clip offset="96/24s" duration="24/24s"/></spine></sequence></project></event></library></fcpxml>`);
  try {
    const dryRaw = runCliSync([
      "--preset", "CLEAN FEED",
      "--param", "grain=0.35",
      "--fcpxml-cuts", tmpXml,
      "--width", "320", "--height", "180", "--fps", "24", "--duration", "5",
      "--dry-run", "--json",
    ]);
    const dry = JSON.parse(dryRaw);
    assert.equal(dry.ok, true);
    assert.equal(dry.mode, "dry-run");
    assert.equal(dry.resolved.frames, 120);
    assert.equal(dry.resolved.flushes, 2);
    assert.deepEqual(dry.resolved.flushTimes, [2, 4]);
  } finally {
    try { fs.unlinkSync(tmpXml); } catch (_) {}
  }
});

test("Binary pipe ingests 10-bit ProRes + Long-GOP H.264, preserves >8-bit precision, and outputs MP4 + ProRes + 16-bit PNG in one pass", { skip: skipFull }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bendr-pipe-16-"));
  const inProres = path.join(dir, "in_10bit.mov");
  const inLongGop = path.join(dir, "in_longgop.mp4");
  const inSeqDir = path.join(dir, "seq_in");
  const inStill = path.join(dir, "still.png");
  const outMp4 = path.join(dir, "out.mp4");
  const outMov = path.join(dir, "out.mov");
  const outFrames = path.join(dir, "frames16");
  const outPng = path.join(dir, "still_at.png");
  const outSeqPng = path.join(dir, "from_seq.png");
  fs.mkdirSync(inSeqDir, { recursive: true });

  try {
    // 1. 10-bit ProRes 422 HQ smooth ramp + sine audio (0.5s @ 10fps)
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "gradients=s=160x90:r=10:d=0.5:c0=0x102030:c1=0xd0e0f0:nb_colors=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5",
      "-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le",
      "-c:a", "pcm_s16le",
      inProres,
    ], { stdio: "pipe" });

    // 2. Long-GOP H.264 (-g 60, NOT -g 1) shorter than render duration (0.2s) to test EOF frame hold
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc2=s=160x90:r=10:d=0.2",
      "-c:v", "libx264", "-g", "60", "-pix_fmt", "yuv420p",
      inLongGop,
    ], { stdio: "pipe" });

    // 3. 3-frame PNG sequence + single still
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc2=s=160x90:r=10:d=0.3",
      path.join(inSeqDir, "shot_%04d.png"),
    ], { stdio: "pipe" });
    fs.copyFileSync(path.join(inSeqDir, "shot_0001.png"), inStill);

    // Single-pass render: 10-bit ProRes on A + Long-GOP H.264 on B -> MP4 + ProRes + 16-bit PNGs + --png-at
    const rawJson = runCliSync([
      "--preset", "CLEAN FEED",
      "--video", inProres,
      "--channel", `B=${inLongGop}`,
      "--param", "abMix=0.15",
      "--param", "scanlines=0",
      "--param", "curvature=0",
      "--param", "vignette=0",
      "--param", "chromaBleed=0",
      "--param", "ringing=0",
      "--param", "glow=0",
      "--float16",
      "--width", "160", "--height", "90", "--fps", "10", "--duration", "0.5", "--warmup", "2",
      "--png", outPng, "--png-at", "0.2",
      "--out", outMp4,
      "--out-prores", outMov,
      "--out-frames", outFrames,
      "--json",
    ]);
    const res = JSON.parse(rawJson);
    assert.equal(res.ok, true);
    assert.equal(res.float16, true);
    assert.equal(res.frames, 5);
    assert.equal(res.inputs.A.pipe, "video-16bit");
    assert.equal(res.inputs.B.pipe, "video-16bit");
    assert.ok(res.inputs.B.framesHeld >= 2, `short non-looping channel B must hold frames (got ${res.inputs.B.framesHeld})`);

    // Verify still PNG
    assert.ok(fs.existsSync(outPng) && fs.statSync(outPng).size > 500);

    // Verify 16-bit PNG output has true >8-bit gradient depth (non-multiples of 257)
    const f1 = path.join(outFrames, "frame_000001.png");
    const f5 = path.join(outFrames, "frame_000005.png");
    assert.ok(fs.existsSync(f1) && fs.existsSync(f5));
    assert.equal(fs.readFileSync(f1)[24], 16, "frame_000001.png must have 16-bit IHDR depth");
    const raw16 = execFileSync("ffmpeg", ["-v", "error", "-i", f1, "-f", "rawvideo", "-pix_fmt", "rgba64le", "pipe:1"]);
    const u16 = new Uint16Array(raw16.buffer, raw16.byteOffset, raw16.byteLength >> 1);
    let non257 = 0;
    for (let i = 0; i < u16.length; i += 4) if (u16[i] % 257 !== 0) non257++;
    assert.ok(non257 > 500, `expected >8-bit gradient precision through 16-bit input+output pipe (got ${non257} non-257 pixels)`);

    // Verify MP4 (H.264 yuv420p BT.709 + AAC audio)
    const mp4Probe = JSON.parse(execFileSync("ffprobe", [
      "-v", "error", "-show_entries", "stream=codec_type,codec_name,pix_fmt,nb_frames,color_space,color_primaries,color_transfer",
      "-of", "json", outMp4,
    ], { encoding: "utf8" }));
    const mp4V = mp4Probe.streams.find((s) => s.codec_type === "video");
    const mp4A = mp4Probe.streams.find((s) => s.codec_type === "audio");
    assert.equal(mp4V.codec_name, "h264");
    assert.equal(mp4V.pix_fmt, "yuv420p");
    assert.equal(mp4V.color_space, "bt709");
    assert.equal(Number(mp4V.nb_frames), 5);
    assert.ok(mp4A && mp4A.codec_name === "aac", "MP4 must carry muxed AAC audio from Channel A");

    // Verify ProRes (10-bit 422 HQ BT.709 + PCM audio)
    const movProbe = JSON.parse(execFileSync("ffprobe", [
      "-v", "error", "-show_entries", "stream=codec_type,codec_name,pix_fmt,nb_frames,color_space,color_primaries,color_transfer",
      "-of", "json", outMov,
    ], { encoding: "utf8" }));
    const movV = movProbe.streams.find((s) => s.codec_type === "video");
    const movA = movProbe.streams.find((s) => s.codec_type === "audio");
    assert.equal(movV.codec_name, "prores");
    assert.equal(movV.pix_fmt, "yuv422p10le");
    assert.equal(movV.color_space, "bt709");
    assert.equal(Number(movV.nb_frames), 5);
    assert.ok(movA && movA.codec_name === "pcm_s16le", "ProRes MOV must carry muxed PCM audio from Channel A");

    // Verify image sequence 1:1 lockstep at non-25fps (--duration auto) + still + --png-at clamping past end + --warmup 0
    const seqOutFrames = path.join(dir, "seq_out_frames");
    const seqJson = JSON.parse(runCliSync([
      "--preset", "CLEAN FEED",
      "--video", path.join(inSeqDir, "shot_%04d.png"),
      "--channel", `B=${inStill}`,
      "--param", "abMix=0.5",
      "--width", "160", "--height", "90", "--fps", "10", "--duration", "auto", "--warmup", "0",
      "--png", outSeqPng, "--png-at", "99",
      "--out-frames", seqOutFrames,
      "--json",
    ]));
    assert.equal(seqJson.ok, true);
    assert.equal(seqJson.inputs.A.kind, "sequence");
    assert.equal(seqJson.inputs.B.kind, "still");
    assert.equal(seqJson.frames, 3, "3-frame sequence with --duration auto @ 10fps must emit 3 frames 1:1 (not resampled from 25fps)");
    assert.equal(seqJson.inputs.A.framesDecoded, 3);
    assert.ok(fs.existsSync(outSeqPng) && fs.statSync(outSeqPng).size > 500, "--warmup 0 --png must render a non-blank PNG");

    // Verify top/bottom orientation parity (top half red, bottom half blue stays right-side-up in both --png and --out-frames)
    const orientIn = path.join(dir, "orient_rb.png");
    const orientPng = path.join(dir, "orient_out.png");
    const orientFrames = path.join(dir, "orient_frames");
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=red:s=64x32:d=0.1",
      "-f", "lavfi", "-i", "color=c=blue:s=64x32:d=0.1",
      "-filter_complex", "[0:v][1:v]vstack=inputs=2",
      "-frames:v", "1", orientIn,
    ], { stdio: "pipe" });
    runCliSync([
      "--preset", "CLEAN FEED",
      "--video", orientIn,
      "--param", "scanlines=0", "--param", "curvature=0", "--param", "vignette=0",
      "--param", "chromaBleed=0", "--param", "ringing=0", "--param", "glow=0",
      "--float16", "--width", "64", "--height", "64", "--fps", "10", "--duration", "0.1", "--warmup", "1",
      "--png", orientPng, "--out-frames", orientFrames,
    ]);
    for (const checkPath of [orientPng, path.join(orientFrames, "frame_000001.png")]) {
      const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", checkPath, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      // Sample center of top quarter (y=12, x=32) -> red; center of bottom quarter (y=52, x=32) -> blue
      const topOff = (12 * 64 + 32) * 3;
      const botOff = (52 * 64 + 32) * 3;
      assert.ok(rgb[topOff] > 180 && rgb[topOff + 2] < 60, `top half must stay red in ${path.basename(checkPath)} (got rgb=${rgb[topOff]},${rgb[topOff + 1]},${rgb[topOff + 2]})`);
      assert.ok(rgb[botOff + 2] > 180 && rgb[botOff] < 60, `bottom half must stay blue in ${path.basename(checkPath)} (got rgb=${rgb[botOff]},${rgb[botOff + 1]},${rgb[botOff + 2]})`);
    }
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

test("Warm --batch isolates state cleanly (bit-identical to cold single-shot), --contact-sheet and --fcpxml-cuts work end-to-end", { skip: skipFull }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bendr-batch-"));
  const manifestPath = path.join(dir, "jobs.json");
  const coldPng = path.join(dir, "cold_job2.png");
  const batchJob1Png = path.join(dir, "batch_job1.png");
  const batchJob2Png = path.join(dir, "batch_job2.png");
  const sheetPng = path.join(dir, "sweep_grid.png");
  const fcpxmlPath = path.join(dir, "edit.fcpxml");
  const cutMp4 = path.join(dir, "cut_flushed.mp4");

  fs.writeFileSync(fcpxmlPath, `<?xml version="1.0"?><fcpxml version="1.11"><library><event><project name="CutTest"><sequence duration="6/10s"><spine><asset-clip offset="0s" duration="2/10s"/><asset-clip offset="2/10s" duration="2/10s"/><asset-clip offset="4/10s" duration="2/10s"/></spine></sequence></project></event></library></fcpxml>`);

  fs.writeFileSync(manifestPath, JSON.stringify({
    defaults: { width: 160, height: 90, fps: 10, warmup: 4 },
    jobs: [
      {
        id: "dirty_job1",
        preset: "TOTAL COLLAPSE",
        params: { "A:fbAmount": 0.95, mixMode: 7, grain: 0.85, grainModel: 1 },
        seed: 999,
        png: batchJob1Png,
      },
      {
        id: "clean_job2",
        preset: "PSYCHEDELIC SUN",
        params: ["A:shake=0.3", "gradeMix=1", "gradeExposure=0.15"],
        seed: 42,
        png: batchJob2Png,
      },
      {
        id: "sweep_sheet",
        preset: "CLEAN FEED",
        source: "synth",
        seed: 7,
        sweep: "grain=0,0.4,0.9",
        sheetTileWidth: 160,
        contactSheet: sheetPng,
      },
      {
        id: "fcpxml_flush_render",
        preset: "CLEAN FEED",
        source: "synth",
        duration: 0.6,
        fcpxmlCuts: fcpxmlPath,
        out: cutMp4,
      },
    ],
  }, null, 2));

  try {
    // 1. Cold single-shot render of Job 2
    runCliSync([
      "--preset", "PSYCHEDELIC SUN",
      "--param", "A:shake=0.3",
      "--param", "gradeMix=1",
      "--param", "gradeExposure=0.15",
      "--seed", "42",
      "--width", "160", "--height", "90", "--fps", "10", "--warmup", "4",
      "--png", coldPng,
    ]);

    // 2. Warm 4-job --batch render
    const batchRaw = runCliSync(["--batch", manifestPath, "--json"]);
    const batch = JSON.parse(batchRaw);
    assert.equal(batch.ok, true);
    assert.equal(batch.succeeded, 4);
    assert.equal(batch.failed, 0);

    // Job 2 in warm batch must be bit-identical to cold single-shot render despite Job 1 mutating everything
    assert.deepEqual(
      fs.readFileSync(batchJob2Png),
      fs.readFileSync(coldPng),
      "Warm --batch Job 2 PNG must be bit-identical to cold single-shot render"
    );

    // Contact sheet PNG dimensions check (3 tiles x 160 + 4 x 4px gaps = 496px wide)
    const sheetMeta = batch.jobs[2].outputs.contactSheet;
    assert.equal(sheetMeta.tiles, 3);
    assert.equal(sheetMeta.cols, 3);
    assert.equal(sheetMeta.width, 496);
    assert.ok(fs.existsSync(sheetPng) && fs.statSync(sheetPng).size > 1000);

    // FCPXML cuts flushed twice
    assert.equal(batch.jobs[3].flushes, 2);
    assert.ok(fs.existsSync(cutMp4) && fs.statSync(cutMp4).size > 1000);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

test("Localhost --serve HTTP API daemon handles /health, auth, /describe, /dry-run, sync+async /render, /contact-sheet, and /shutdown", { skip: skipFull }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bendr-serve-"));
  const outPng = path.join(dir, "serve.png");
  const outMp4 = path.join(dir, "serve_async.mp4");
  const token = "test-secret-token-xyz";

  const child = spawn(process.execPath, [CLI, "--serve", "--port", "0", "--auth-token", token], {
    cwd: ROOT,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderr = "";
  child.stderr.on("data", (d) => { stderr += d.toString(); });

  const ready = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error(`--serve timed out waiting for ready line. stderr:\n${stderr}`)), 30000);
    child.stdout.on("data", (d) => {
      buf += d.toString();
      const nl = buf.indexOf("\n");
      if (nl >= 0) {
        clearTimeout(timer);
        try { resolve(JSON.parse(buf.slice(0, nl))); }
        catch (e) { reject(e); }
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`--serve exited early with code ${code}. stderr:\n${stderr}`));
    });
  });

  const authHdrs = { Authorization: `Bearer ${token}` };
  try {
    assert.equal(ready.ready, true);
    assert.ok(ready.port > 0);
    const base = ready.url;

    // 1. /health (unauthenticated)
    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.version, "v39.0");

    // 2. Auth enforcement on /describe (including multi-byte UTF-8 token -> 401, never 500)
    const unauth = await fetch(`${base}/describe?filter=param=grain`);
    assert.equal(unauth.status, 401);
    const utf8Bad = await fetch(`${base}/describe?filter=param=grain`, {
      headers: { "x-bendr-token": "é".repeat(token.length) },
    });
    assert.equal(utf8Bad.status, 401);
    const desc = await (await fetch(`${base}/describe?filter=param=grain`, { headers: authHdrs })).json();
    assert.equal(desc.ok, true);
    assert.ok(desc.params.some((p) => p.id === "grainModel"));

    // 3. /dry-run
    const dry = await (await fetch(`${base}/dry-run`, {
      method: "POST",
      headers: { ...authHdrs, "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "CLEAN FEED", width: 160, height: 90, png: outPng }),
    })).json();
    assert.equal(dry.ok, true);
    assert.equal(dry.mode, "dry-run");

    // 4. Sync /render (PNG)
    const syncRes = await (await fetch(`${base}/render`, {
      method: "POST",
      headers: { ...authHdrs, "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "CLEAN FEED", source: "synth", width: 160, height: 90, warmup: 2, png: outPng }),
    })).json();
    assert.equal(syncRes.ok, true);
    assert.ok(fs.existsSync(outPng) && fs.statSync(outPng).size > 500);

    // 5. Async /render (MP4) + /jobs/:id poll
    const asyncResp = await fetch(`${base}/render`, {
      method: "POST",
      headers: { ...authHdrs, "Content-Type": "application/json" },
      body: JSON.stringify({ async: true, preset: "CLEAN FEED", source: "synth", width: 160, height: 90, fps: 10, duration: 0.3, warmup: 1, out: outMp4 }),
    });
    assert.equal(asyncResp.status, 202);
    const { jobId } = await asyncResp.json();
    assert.ok(jobId);

    let jobState = null;
    for (let i = 0; i < 60; i++) {
      jobState = await (await fetch(`${base}/jobs/${jobId}`, { headers: authHdrs })).json();
      if (jobState.status === "done" || jobState.status === "error") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(jobState.status, "done", `async job failed: ${jobState.error}`);
    assert.ok(fs.existsSync(outMp4) && fs.statSync(outMp4).size > 1000);

    // 6. /contact-sheet direct PNG response
    const sheetResp = await fetch(`${base}/contact-sheet`, {
      method: "POST",
      headers: { ...authHdrs, "Content-Type": "application/json", Accept: "image/png" },
      body: JSON.stringify({ preset: "CLEAN FEED", source: "synth", width: 160, height: 90, warmup: 2, sheetTileWidth: 160, sweepPresets: ["CLEAN FEED", "NEON HAZE"] }),
    });
    assert.equal(sheetResp.status, 200);
    assert.equal(sheetResp.headers.get("content-type"), "image/png");
    const sheetBuf = Buffer.from(await sheetResp.arrayBuffer());
    assert.equal(sheetBuf[0], 0x89);
    assert.equal(sheetBuf[1], 0x50);
    assert.equal(sheetBuf[2], 0x4E);
    assert.equal(sheetBuf[3], 0x47);

    // 7. Clean /shutdown -> exit 0
    const exitPromise = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
    const shut = await (await fetch(`${base}/shutdown`, { method: "POST", headers: authHdrs })).json();
    assert.equal(shut.ok, true);
    const exitCode = await Promise.race([
      exitPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error("--serve did not exit after /shutdown")), 10000)),
    ]);
    assert.equal(exitCode, 0, "daemon must exit cleanly with code 0");
  } finally {
    try { child.kill("SIGKILL"); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

test("--serve auto-generates auth token, blocks CSRF/Host rebinding, and enforces --work-dir sandbox", { skip: skipFull }, async () => {
  const net = await import("node:net");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bendr-serve-sec-"));
  const child = spawn(process.execPath, [CLI, "--serve", "--port", "0", "--work-dir", dir], {
    cwd: ROOT,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => { stderr += d.toString(); });
  try {
    const ready = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error(`--serve timeout:\n${stderr}`)), 30000);
      child.stdout.on("data", (d) => {
        buf += d.toString();
        const nl = buf.indexOf("\n");
        if (nl >= 0) { clearTimeout(timer); resolve(JSON.parse(buf.slice(0, nl))); }
      });
      child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`exited ${code}:\n${stderr}`)); });
    });
    assert.equal(ready.authGenerated, true);
    assert.ok(typeof ready.authToken === "string" && ready.authToken.length >= 32);
    const hdr = { Authorization: `Bearer ${ready.authToken}` };

    assert.equal((await fetch(`${ready.url}/describe`)).status, 401);
    assert.equal((await fetch(`${ready.url}/render`, {
      method: "POST",
      headers: { ...hdr, "Content-Type": "text/plain" },
      body: JSON.stringify({ preset: "CLEAN FEED", png: "x.png" }),
    })).status, 415);
    assert.equal((await fetch(`${ready.url}/render`, {
      method: "POST",
      headers: { ...hdr, "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ preset: "CLEAN FEED", png: "x.png" }),
    })).status, 403);
    assert.equal((await fetch(`${ready.url}/render`, {
      method: "POST",
      headers: { ...hdr, "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "CLEAN FEED", png: "/tmp/bendr-escape-test.png" }),
    })).status, 403);

    const hostResp = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: ready.port }, () => {
        sock.write(`GET /describe HTTP/1.1\r\nHost: evil.example:${ready.port}\r\nAuthorization: Bearer ${ready.authToken}\r\nConnection: close\r\n\r\n`);
      });
      let out = "";
      sock.on("data", (d) => { out += d.toString("ascii"); });
      sock.on("end", () => resolve(out.split("\r\n")[0]));
      sock.on("error", reject);
    });
    assert.ok(hostResp.includes("403"), `expected 403 on bad Host, got ${hostResp}`);

    const exitP = new Promise((r) => child.once("exit", r));
    assert.equal((await fetch(`${ready.url}/shutdown`, { method: "POST", headers: hdr })).status, 200);
    assert.equal(await exitP, 0);
  } finally {
    try { child.kill("SIGKILL"); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

test("srcCaps and setTransport keep raw channels non-shuttleable and never invoke video.play()", async () => {
  const { srcCaps, setTransport, transportOf } = await import("../src/sources/transport.js");
  const { hooks } = await import("../src/core/hooks.js");
  assert.deepEqual(srcCaps({ mode: "raw" }), {
    timeline: false,
    clock: false,
    audio: false,
    live: true,
    raw: true,
  });

  let playCalls = 0;
  let pauseCalls = 0;
  let toastCalls = 0;
  const origGetSources = hooks.getSources;
  const origToast = hooks.toast;
  const origRefresh = hooks.refreshToggles;
  try {
    const fakeVideo = {
      paused: true,
      playbackRate: 1,
      play() { playCalls++; return Promise.reject(new Error("should not call play on raw")); },
      pause() { pauseCalls++; },
    };
    hooks.getSources = () => ({ A: { mode: "raw", speed: 1, video: fakeVideo } });
    hooks.toast = () => { toastCalls++; };
    hooks.refreshToggles = () => {};

    setTransport("play", "A");
    assert.equal(playCalls, 0, "setTransport('play') must not call video.play() on raw channels");
    assert.equal(pauseCalls, 0);
    assert.equal(transportOf("A"), "play");

    setTransport("still", "A");
    assert.equal(playCalls, 0);
    assert.equal(pauseCalls, 0);
    assert.equal(transportOf("A"), "still");

    setTransport("ff", "A");
    assert.equal(playCalls, 0);
    assert.equal(toastCalls, 1, "shuttle/jog modes must remain blocked on raw live inputs");
    assert.equal(transportOf("A"), "still");
  } finally {
    hooks.getSources = origGetSources;
    hooks.toast = origToast;
    hooks.refreshToggles = origRefresh;
  }
});

test("Warm --batch runs sequential piped-video jobs cleanly with deterministic frame parity", { skip: skipFull }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bendr-warm-raw-"));
  const inMp4 = path.join(dir, "in.mp4");
  const out1 = path.join(dir, "out1.mp4");
  const out2 = path.join(dir, "out2.mp4");
  const manifestPath = path.join(dir, "jobs.json");
  try {
    execFileSync("ffmpeg", [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=#203040:s=160x90:r=10:d=0.5",
      "-c:v", "libx264", "-g", "1", "-pix_fmt", "yuv420p", inMp4,
    ], { stdio: "pipe" });

    fs.writeFileSync(manifestPath, JSON.stringify({
      defaults: { preset: "CLEAN FEED", width: 160, height: 90, fps: 10, duration: 0.5, warmup: 2, seed: 42 },
      jobs: [
        { id: "raw_1", video: inMp4, out: out1 },
        { id: "raw_2", video: inMp4, out: out2 },
      ],
    }, null, 2));

    const res = JSON.parse(runCliSync(["--batch", manifestPath, "--json"]));
    assert.equal(res.ok, true);
    assert.equal(res.succeeded, 2);
    assert.equal(res.failed, 0);
    assert.ok(fs.existsSync(out1) && fs.statSync(out1).size > 0);
    assert.ok(fs.existsSync(out2) && fs.statSync(out2).size > 0);

    const probeCount = (p) => Number(execFileSync("ffprobe", [
      "-v", "error", "-count_frames", "-select_streams", "v:0",
      "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", p,
    ], { encoding: "utf8" }).trim());
    assert.equal(probeCount(out1), 5);
    assert.equal(probeCount(out2), 5);

    const rawPixels = (p) => execFileSync("ffmpeg", [
      "-v", "error", "-i", p, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
    ], { maxBuffer: 16 * 1024 * 1024 });
    assert.deepEqual(rawPixels(out1), rawPixels(out2), "Sequential warm piped-video renders must be bit-identical");
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});
