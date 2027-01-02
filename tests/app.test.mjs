/* BENDR itself, in a real browser: the built index.html, driven through its
   own functions, BENDR_API, and window.__bendr._test. Needs Playwright with
   Chromium; skipped without it. Run with node --test after npm run build. */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { resolveChromiumLaunchOpts } from "../cli/lib/worker.js";
import { probeMedia, countVideoFramesViaFfmpeg } from "../cli/lib/media_pipe.js";

const require = createRequire(import.meta.url);
let chromium = null;
for (const cand of [process.env.PLAYWRIGHT_PATH, "playwright"].filter(Boolean)) {
  try { ({ chromium } = require(cand)); break; } catch (_) {}
}
const HERE = path.dirname(fileURLToPath(import.meta.url));
const INDEX = "file://" + path.resolve(HERE, "..", "index.html");
const skip = chromium ? false : "playwright is not installed";

async function open(browser, opts) {
  const page = await browser.newPage({ viewport: { width: 1500, height: 940 }, acceptDownloads: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  /* frames are drawn by the test, one at a time, never by the browser's clock */
  if (!opts || opts.manual !== false) await page.addInitScript(() => { window.requestAnimationFrame = () => 0; });
  await page.goto(INDEX);
  await page.waitForFunction(() => window.BENDR_API && window.__bendr && document.getElementById("selGuardMode"));
  return { page, errors };
}

const frames = (page, n) => page.evaluate((count) => {
  const T = window.__bendr._test;
  for (let i = 0; i < count; i++) {
    window.__ft = (window.__ft || 1000) + 1 / 30;
    T.renderFrame(window.__ft, 1 / 30);
  }
}, n);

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

test("boots cleanly and describes itself", { skip }, async () => {
  const { page, errors } = await open(browser);
  await frames(page, 3);
  const d = await page.evaluate(() => BENDR_API.describe());
  assert.equal(d.api, 1);
  for (const id of ["gradeMix", "gradeExposure", "gradePal", "gradeRestrict", "gradeDither"]) {
    assert.ok(d.params.some((p) => p.id === id && p.master), id);
  }
  assert.ok(d.sections.some((s) => s.id === "grade" && s.master));
  assert.ok(d.sections.some((s) => s.id === "guard" && s.master));
  assert.deepEqual(errors, []);
  await page.close();
});

test("SAVE writes everything the patch holds, and it all comes back", { skip }, async () => {
  const { page, errors } = await open(browser);
  await page.evaluate(() => {
    const T = window.__bendr._test;
    const sw = T.state.switches;
    T.state.midiMap["cc:1:7"] = { id: "hue", ch: "A" };
    T.applyExtras({
      audioTaps: [{ id: "tap7", name: "KICK", chan: 1, lo: 40, hi: 120, gain: 1.5, resp: 0.3 }],
      stems: [{ id: "stem3", name: "DRUMS", level: 0.7 }, { id: "stem4", name: "BASS", level: 0.4 }],
      stemLoop: true,
      stemResp: 0.65,
    });
    sw.scanRevH = true; sw.scanRevV = true; sw.syncLatch = true; sw.fbNoServo = true;
    sw.ilMode = 2; sw.ilOrder = true; sw.moshRecycle = true;
    sw.meltMode = 1; sw.meltMode2 = 2; sw.meltModeM = 0; sw.showKeyMatte = true;
    T.state.snapSlots[2] = T.snapCapture();
    T.state.snapGlide = 2.5;
    T.state.mBase.gradeSat = 0.4;
    T.setGradePalette(["#102030", "#ffeedd"]);
    T.setFrameGuard({ mode: "protected", edge: "mirror", allow: { vignette: false }, chan: { C: { mode: "strict" } } });
    T.state.chanBase.B.hue = 0.37;
    T.setProcRes(360, T.state.procAR);
  });
  const want = await page.evaluate(() => window.__bendr._test.serializePatch());
  const dl = page.waitForEvent("download");
  await page.evaluate(() => document.getElementById("btnSave").click());
  const file = await (await dl).path();
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const k of [
    "midiMap", "audioTaps", "stems", "stemLoop", "stemResp", "procAR", "procRes", "scanRevH", "scanRevV", "syncLatch",
    "fbNoServo", "ilMode", "ilOrder", "moshRecycle", "meltMode", "meltMode2", "meltModeM", "showKeyMatte",
    "snapSlots", "snapGlide", "gradePalette", "frameGuard", "mods", "routes", "chan", "master",
  ]) {
    assert.ok(k in saved, "SAVE kept " + k);
    assert.deepEqual(saved[k], want[k], k);
  }
  /* into a fresh BENDR, through LOAD */
  const b = await open(browser);
  const tmp = path.join(os.tmpdir(), "bendr-roundtrip-" + Date.now() + ".json");
  fs.writeFileSync(tmp, JSON.stringify(saved));
  await b.page.setInputFiles("#fileIn", tmp);
  await b.page.waitForFunction(() => window.__bendr._test.stemsState.stems.length === 2);
  const back = await b.page.evaluate(() => window.__bendr._test.serializePatch());
  for (const k of [
    "midiMap", "audioTaps", "stems", "stemLoop", "stemResp", "procRes", "scanRevH", "syncLatch", "fbNoServo",
    "ilMode", "ilOrder", "moshRecycle", "meltMode", "showKeyMatte", "snapSlots", "snapGlide", "gradePalette", "frameGuard",
  ]) {
    assert.deepEqual(back[k], saved[k], k);
  }
  assert.equal(back.chan.B.hue, 0.37);
  assert.equal(back.master.gradeSat, 0.4);
  fs.unlinkSync(tmp);
  assert.deepEqual(errors, []);
  assert.deepEqual(b.errors, []);
  await page.close();
  await b.page.close();
});

test("a copy of the live state never carries the take by the back door", { skip }, async () => {
  const { page, errors } = await open(browser);
  const r = await page.evaluate(() => {
    const T = window.__bendr._test;
    T.perfStart();
    for (let i = 0; i < 10; i++) { T.state.chanBase.A.hue = i / 10; T.updatePerf(1 / 24); }
    T.perfStop();
    const copy = { app: "bendr", v: 5, ...T.captureState() };
    const json = JSON.parse(JSON.stringify(T.captureState()));
    const withTake = { app: "bendr", v: 5, ...T.captureState(), perfTake: [{ t: 0, v: { "A:hue": 0.5 } }], perfLen: 2 };
    T.perfClear();
    T.restoreState(withTake);
    return { spread: "_take" in copy, json: "_take" in json, loaded: T.perfRec.data.length, len: T.perfRec.len };
  });
  assert.deepEqual(r, { spread: false, json: false, loaded: 1, len: 2 });
  assert.deepEqual(errors, []);
  await page.close();
});

test("a patch from before GRADE and FRAME GUARD looks exactly as it did", { skip }, async () => {
  const { page, errors } = await open(browser);
  /* the shape SAVE wrote in v38: no grade, no guard, a version 1 take */
  const legacy = {
    app: "bendr", v: 5, chan: { A: { hue: 0.2, srcRot: 0.25 } }, master: { vignette: 0.4 }, routes: [], audioCfg: {},
    mixMode: 2, edgeMode: 1,
    perfTake: [{ t: 0, v: { "A:hue": 0.2, "#mix": 2 } }, { t: 0.5, v: { "A:hue": 0.7, "#melt": 1 } }],
    perfLen: 1,
  };
  await page.evaluate((p) => BENDR_API.loadPatch(p), legacy);
  await frames(page, 2);
  const s = await page.evaluate(() => {
    const T = window.__bendr._test;
    return {
      grade: T.state.gradeLast,
      guard: T.state.frameGuard.mode,
      rot: T.state.chanCur.A.srcRot,
      vig: T.state.mCur.vignette,
      edge: T.guardEdgeFor("A"),
      v: T.perfRec.v,
    };
  });
  assert.equal(s.grade, null, "no grade pass");
  assert.equal(s.guard, "free");
  assert.equal(s.rot, 0.25); assert.equal(s.vig, 0.4); assert.equal(s.edge, 1);
  assert.equal(s.v, 1);
  await page.evaluate(() => {
    const T = window.__bendr._test;
    T.perfPlay(0);
    for (let i = 0; i < 20; i++) T.updatePerf(1 / 30);
  });
  const p = await page.evaluate(() => {
    const T = window.__bendr._test;
    return { hue: T.state.chanBase.A.hue, melt: T.modState.bendHeld.melt };
  });
  assert.equal(p.hue, 0.7); assert.equal(p.melt, true);
  assert.deepEqual(errors, []);
  await page.close();
});

test("GRADE: neutral is free, it changes the picture, bypass and RESET undo it, RANDOMIZE ALL leaves it", { skip }, async () => {
  const { page, errors } = await open(browser);
  const px = () => page.evaluate(() => {
    const T = window.__bendr._test;
    const gl = T.getGL(), canvas = T.getCanvas();
    T.renderFrame((window.__ft = (window.__ft || 1000) + 1 / 30), 1 / 30);
    const b = new Uint8Array(4);
    gl.readPixels(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b);
    return [b[0], b[1], b[2]];
  });
  await page.evaluate(() => { window.__bendr._test.applySourceSpec("A", { kind: "pattern", pattern: "ramp" }); });
  await frames(page, 2);
  assert.equal(await page.evaluate(() => window.__bendr._test.state.gradeLast), null);
  await page.evaluate(() => { BENDR_API.setParam("gradeIsoCh", 0); BENDR_API.setParam("gradeIso", 1); });
  const iso = await px();
  assert.equal(iso[1], 0); assert.equal(iso[2], 0);
  await page.evaluate(() => {
    const T = window.__bendr._test;
    T.state.secBypass.grade = true; T.state.secBypassOn = true; T.bumpParams();
  });
  await px();
  assert.equal(await page.evaluate(() => window.__bendr._test.state.gradeLast), null, "bypassed");
  await page.evaluate(() => {
    const T = window.__bendr._test;
    T.state.secBypass.grade = false; T.state.secBypassOn = false; T.bumpParams();
  });
  const before = await page.evaluate(() => {
    const T = window.__bendr._test;
    return Object.fromEntries(Object.keys(T.BI.GRADE_NEUTRAL).map((k) => [k, T.state.mBase[k]]));
  });
  for (let i = 0; i < 20; i++) await page.evaluate(() => window.__bendr._test.randomizeAll());
  assert.ok(await page.evaluate(() => {
    const T = window.__bendr._test;
    return !T.modState.routes.some((r) => T.P[r.dst] && T.P[r.dst].sec === "grade");
  }), "no reroll patches a modulator to GRADE");
  const after = await page.evaluate(() => {
    const T = window.__bendr._test;
    return Object.fromEntries(Object.keys(T.BI.GRADE_NEUTRAL).map((k) => [k, T.state.mBase[k]]));
  });
  assert.deepEqual(after, before);
  await page.evaluate(() => window.__bendr._test.randomizeSection("grade"));
  const rolled = await page.evaluate(() => {
    const T = window.__bendr._test;
    return Object.keys(T.BI.GRADE_NEUTRAL).filter((k) => T.state.mBase[k] !== T.BI.GRADE_NEUTRAL[k]).length;
  });
  assert.ok(rolled > 3);
  await page.evaluate(() => window.__bendr._test.resetSection("grade"));
  await px();
  assert.equal(await page.evaluate(() => window.__bendr._test.state.gradeLast), null, "reset");
  assert.deepEqual(errors, []);
  await page.close();
});

test("GRADE parameters modulate, learn and record like any other", { skip }, async () => {
  const { page, errors } = await open(browser);
  await page.evaluate(() => {
    const T = window.__bendr._test;
    const m = T.mkLfo({ rate: 2, shape: "sine" });
    T.modState.mods.push(m);
    T.rebuildMODSRC();
    T.modState.routes.push({ src: m.id, dst: "gradeHue", amt: 0.8, ch: "A" });
  });
  await frames(page, 6);
  const cur = await page.evaluate(() => {
    const T = window.__bendr._test;
    return [T.state.mBase.gradeHue, T.state.mCur.gradeHue];
  });
  assert.equal(cur[0], 0); assert.notEqual(cur[1], 0);
  await page.evaluate(() => {
    const T = window.__bendr._test;
    T.perfStart();
    for (let i = 0; i < 24; i++) { T.state.mBase.gradeContrast = 1 + i / 24; T.updatePerf(1 / 24); }
    T.perfStop();
  });
  assert.ok(await page.evaluate(() => {
    const T = window.__bendr._test;
    return T.BI.takeLane(T.perfRec.data, "M:gradeContrast").length > 10;
  }));
  assert.deepEqual(errors, []);
  await page.close();
});

test("FRAME GUARD holds what the mode says, per channel, after modulation", { skip }, async () => {
  const { page, errors } = await open(browser);
  await page.evaluate(() => {
    const T = window.__bendr._test;
    T.state.chanBase.A.scanPersp = 0.6;
    T.state.chanBase.B.scanPersp = 0.6;
    T.state.mBase.vignette = 0.5;
    const m = T.mkLfo({ rate: 1, shape: "sine" });
    T.modState.mods.push(m);
    T.rebuildMODSRC();
    T.modState.routes.push({ src: m.id, dst: "srcRot", amt: 0.5, ch: "A" });
    T.setFrameGuard({ mode: "protected", chan: { B: { mode: "free" } } });
    T.bumpParams();
  });
  await frames(page, 3);
  const s = await page.evaluate(() => {
    const T = window.__bendr._test;
    return { a: T.state.chanCur.A.scanPersp, b: T.state.chanCur.B.scanPersp, vig: T.state.mCur.vignette, base: T.state.chanBase.A.scanPersp };
  });
  assert.equal(s.a, 0); assert.equal(s.b, 0.6); assert.equal(s.vig, 0.5); assert.equal(s.base, 0.6, "the base value is untouched");
  const cov = await page.evaluate(() => {
    const T = window.__bendr._test;
    return T.BI.covers({
      rot: T.state.chanCur.A.srcRot, zoom: T.state.chanCur.A.srcZoom,
      x: T.state.chanCur.A.srcX, y: T.state.chanCur.A.srcY, shake: T.state.chanCur.A.shake, aspect: 1,
    });
  });
  assert.ok(cov, "a modulated rotation is covered");
  await page.evaluate(() => { window.__bendr._test.setFrameGuard({ mode: "strict" }); });
  await frames(page, 1);
  assert.equal(await page.evaluate(() => window.__bendr._test.state.mCur.vignette), 0);
  await page.evaluate(() => {
    const T = window.__bendr._test;
    T.state.secBypass.guard = true; T.state.secBypassOn = true; T.bumpParams();
  });
  await frames(page, 1);
  assert.equal(await page.evaluate(() => window.__bendr._test.state.mCur.vignette), 0.5, "bypassed guard holds nothing");
  assert.deepEqual(errors, []);
  await page.close();
});

test("takes: sources, macros, overdub, release, clear, restore, loop, undo, save", { skip }, async () => {
  const { page, errors } = await open(browser);
  await page.evaluate(() => {
    const T = window.__bendr._test;
    const m = T.mkMacro();
    T.modState.mods.push(m);
    T.rebuildMODSRC();
    window.__mac = m.id;
    T.perfStart();
    for (let i = 0; i < 60; i++) {
      T.state.chanBase.A.hue = i / 60;
      T.modById(window.__mac).val = i / 60;
      if (i === 30) {
        T.applySourceSpec("A", { kind: "synth", gen: { shape: 1, wave: 2, col: 1 } });
        T.state.switches.mixMode = 3;
        T.setGradePalette(["#000000", "#ffffff"]);
      }
      T.updatePerf(1 / 30);
    }
    T.perfStop();
  });
  const rec = await page.evaluate(() => {
    const T = window.__bendr._test;
    return {
      len: T.perfRec.len,
      srcs: T.perfRec.sources.length,
      mac: T.perfRec.data.some((f) => ("@" + window.__mac) in f.v),
      pal: T.perfRec.data.some((f) => f.t > 0 && "#pal" in f.v),
    };
  });
  assert.ok(Math.abs(rec.len - 2) < 1e-6); assert.equal(rec.srcs, 2); assert.ok(rec.mac); assert.ok(rec.pal);
  await page.evaluate(() => {
    const T = window.__bendr._test;
    T.applySourceSpec("A", { kind: "pattern", pattern: "bars" });
    T.perfSeek(1.5);
  });
  assert.deepEqual(await page.evaluate(() => {
    const T = window.__bendr._test;
    return [T.SRC.A.mode, T.state.switches.mixMode, T.state.gradePalette.length];
  }), ["synth", 3, 2]);
  await page.evaluate(() => window.__bendr._test.perfSeek(0.2));
  assert.deepEqual(await page.evaluate(() => {
    const T = window.__bendr._test;
    return [T.SRC.A.mode, T.state.gradePalette.length];
  }), ["pattern", 0]);
  /* take over one control, overdub it, release */
  await page.evaluate(() => {
    const T = window.__bendr._test;
    T.perfPlay(0);
    T.perfRec.dub = true;
    for (let i = 0; i < 12; i++) T.updatePerf(1 / 30);
    T.state.chanBase.A.hue = 0.95;
    for (let i = 0; i < 12; i++) T.updatePerf(1 / 30);
  });
  assert.deepEqual(await page.evaluate(() => [...window.__bendr._test.perfRec.held]), ["A:hue"]);
  assert.equal(await page.evaluate(() => window.__bendr._test.state.chanBase.A.hue), 0.95, "the take leaves a held control alone");
  await page.evaluate(() => window.__bendr._test.perfRelease("A:hue"));
  const lane = await page.evaluate(() => {
    const T = window.__bendr._test;
    return T.BI.takeLane(T.perfRec.data, "A:hue");
  });
  assert.ok(lane.some((p) => p[1] === 0.95), "overdub written");
  assert.equal(
    await page.evaluate(() => { const T = window.__bendr._test; return T.BI.takeSample(T.BI.takeIndex(T.perfRec.data), 1.9).v["A:hue"]; }),
    await page.evaluate(() => { const T = window.__bendr._test; return T.BI.takeSample(T.BI.takeIndex(T.perfRec.orig), 1.9).v["A:hue"]; }),
    "the rest of the take is as it was"
  );
  await page.evaluate(() => window.__bendr._test.perfRestoreKey("A:hue"));
  assert.ok(await page.evaluate(() => {
    const T = window.__bendr._test;
    return JSON.stringify(T.BI.takeLane(T.perfRec.data, "A:hue")) === JSON.stringify(T.BI.takeLane(T.perfRec.orig, "A:hue"));
  }));
  await page.evaluate(() => window.__bendr._test.perfClearKey("A:hue"));
  assert.equal(await page.evaluate(() => {
    const T = window.__bendr._test;
    return T.BI.takeLane(T.perfRec.data, "A:hue").length;
  }), 1);
  await page.evaluate(() => window.__bendr._test.undo());
  assert.ok(await page.evaluate(() => {
    const T = window.__bendr._test;
    return T.BI.takeLane(T.perfRec.data, "A:hue").length > 10;
  }), "undo brings the movement back");
  /* loop a passage */
  await page.evaluate(() => {
    const T = window.__bendr._test;
    T.perfStop(); T.perfRec.loop = true; T.perfRec.range = [0.5, 1.0]; T.perfPlay();
    for (let i = 0; i < 40; i++) T.updatePerf(1 / 30);
  });
  const t = await page.evaluate(() => window.__bendr._test.perfRec.t);
  assert.ok(t >= 0.5 && t <= 1.0, "stays in the passage: " + t);
  /* and it all survives a save */
  await page.evaluate(() => window.__bendr._test.perfStop());
  const p = await page.evaluate(() => window.__bendr._test.serializePatch());
  assert.equal(p.perfV, 2); assert.equal(p.perfSources.length, 2);
  assert.deepEqual(p.perfLoop, { a: 0.5, b: 1, on: true }); assert.ok(p.perfOrig);
  await page.evaluate((patch) => { window.__bendr._test.perfClear(); BENDR_API.loadPatch(patch); }, p);
  assert.deepEqual(await page.evaluate(() => {
    const T = window.__bendr._test;
    return [T.perfRec.data.length > 10, T.perfRec.sources.length, T.perfRec.range];
  }), [true, 2, [0.5, 1]]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("media bin: content identity, no duplicates, relink by content", { skip }, async () => {
  const { page, errors } = await open(browser);
  const png = fs.readFileSync(path.resolve(HERE, "fixtures", "still.png"));
  const hash = createHash("sha256").update(png).digest("hex");
  const b64 = png.toString("base64");
  const r = await page.evaluate(async ([b64In, hashIn]) => {
    const T = window.__bendr._test;
    const bytes = Uint8Array.from(atob(b64In), (c) => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: "image/png" });
    BENDR_API.loadPatch({
      app: "bendr", v: 5, chan: {}, master: {},
      srcFile: { B: { kind: "file", media: hashIn, still: true } },
      media: [{ id: hashIn, name: "still.png", hash: hashIn, bytes: bytes.length, mime: "image/png" }],
    });
    const missing = BENDR_API.media.missing().map((x) => x.id);
    const waitingBefore = T.SRC.B.mode;
    const ref = BENDR_API.media.add(blob, { id: hashIn, hash: hashIn, name: "renamed.png", mime: "image/png" });
    const again = BENDR_API.media.add(new Blob([bytes]), { id: hashIn, hash: hashIn, name: "other.png" });
    await new Promise((res) => setTimeout(res, 300));
    return {
      missing, waitingBefore, ref, again,
      mode: T.SRC.B.mode, still: T.SRC.B.still,
      n: BENDR_API.media.list().length,
      hasIt: BENDR_API.media.has([hashIn, "nope"]),
    };
  }, [b64, hash]);
  assert.deepEqual(r.missing, [hash]);
  assert.equal(r.ref.id, hash); assert.equal(r.again.id, hash);
  assert.equal(r.mode, "file"); assert.equal(r.still, true);
  assert.equal(r.n, 1);
  assert.deepEqual(r.hasIt, [hash]);
  const h2 = await page.evaluate(async (b64In) => {
    const T = window.__bendr._test;
    const f = new File([Uint8Array.from(atob(b64In), (c) => c.charCodeAt(0))], "x.png", { type: "image/png" });
    T.handleFile(f, "C", { quiet: true });
    await T.mediaSettle();
    return [T.SRC.C.mediaId, new Set(T.mediaBin.values()).size];
  }, b64);
  assert.deepEqual(h2, [hash, 1]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a take renders offline, with its source changes, the same twice", { skip }, async () => {
  const { page, errors } = await open(browser);
  const ok = await page.evaluate(async () => {
    for (const c of ["vp09.00.10.08", "avc1.42003e"]) {
      try { if ((await VideoEncoder.isConfigSupported({ codec: c, width: 320, height: 180, bitrate: 1e6, framerate: 30 })).supported) return true; } catch (_) {}
    }
    return false;
  });
  if (!ok) { await page.close(); return; }
  await page.evaluate(() => {
    const T = window.__bendr._test;
    T.setProcRes(180, T.state.procAR);
    BENDR_API.loadPatch({
      app: "bendr", v: 5, chan: { A: { hue: 0 } }, master: { gradeSat: 0.5 }, perfV: 2,
      perfSources: [{ kind: "pattern", pattern: "bars" }, { kind: "synth", gen: { shape: 2, wave: 1, col: 1 } }],
      perfTake: [{ t: 0, v: { "A:hue": 0 }, src: { A: 0 } }, { t: 0.5, v: { "A:hue": 0.5 }, src: { A: 1 }, reset: ["A"] }],
      perfLen: 1,
    });
  });
  const runs = [];
  for (let i = 0; i < 2; i++) {
    runs.push(await page.evaluate(async () => {
      const T = window.__bendr._test;
      const gl = T.getGL(), canvas = T.getCanvas();
      const sums = [], px = new Uint8Array(4 * 64);
      const b = await BENDR_API.render({
        take: true, returnBlob: true, seed: 7,
        onFrame: () => {
          let s = 0;
          for (let y = 0; y < 4; y++) {
            gl.readPixels(0, Math.floor(canvas.height * (y + 0.5) / 4), 64, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
            for (const v of px) s = (s * 31 + v) >>> 0;
          }
          sums.push(s);
        },
      });
      return { size: b ? b.size : 0, sums };
    }));
  }
  assert.ok(runs[0].size > 1000, "a file came back");
  assert.equal(runs[0].sums.length, 30);
  assert.deepEqual(runs[1].sums, runs[0].sums, "the same take and seed draw the same frames");
  assert.notEqual(runs[0].sums[5], runs[0].sums[25], "the source change is in the render");
  assert.deepEqual(errors, []);
  await page.close();
});

test("while linked, RETURN is in view in the header as well as under PATCH", { skip }, async () => {
  const { page, errors } = await open(browser);
  const seen = () => page.evaluate(() => ["btnLinkHdr", "btnLinkReturn"].map((id) => {
    const r = document.getElementById(id).getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }));
  assert.deepEqual(await seen(), [false, false]);
  await page.evaluate(() => {
    const T = window.__bendr._test;
    T.link.state = "on"; T.link.app = "cutr"; T.refreshLinkUI();
  });
  assert.deepEqual(await seen(), [true, false]);
  assert.equal(await page.locator("#btnLinkHdr").textContent(), "\u21a9 CUTR");
  await page.evaluate(() => {
    const T = window.__bendr._test;
    T.link.state = "off"; T.refreshLinkUI();
  });
  assert.deepEqual(await seen(), [false, false]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("OUTPUT_MODE short-circuits before WebGL or UI allocation", { skip }, async () => {
  const html = fs.readFileSync(path.resolve(HERE, "..", "index.html"));
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise((res) => srv.listen(0, "127.0.0.1", res));
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}/index.html`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  try {
    await ctx.addInitScript(() => {
      try { localStorage.setItem("bendr.seen", "1"); } catch (_) {}
      window.__webglRequested = false;
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        if (type === "webgl2") window.__webglRequested = true;
        return orig.call(this, type, ...rest);
      };
    });
    const mainPage = await ctx.newPage();
    mainPage.on("pageerror", (e) => errors.push("main: " + e.message));
    await mainPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await mainPage.waitForFunction(() => Boolean(window.__bendr && window.__getOutputStream && window.__tick));
    await mainPage.evaluate(() => {
      window.__tickCount = 0;
      const origTick = window.__tick;
      window.__tick = () => { window.__tickCount++; return origTick(); };
    });

    const popPromise = ctx.waitForEvent("page");
    await mainPage.evaluate(() => document.getElementById("btnPop").click());
    const pop = await popPromise;
    pop.on("pageerror", (e) => errors.push("pop: " + e.message));
    await pop.waitForFunction(() => document.title === "BENDR — OUTPUT" && Boolean(document.querySelector("video")));
    await pop.waitForTimeout(120);

    const info = await pop.evaluate(() => ({
      title: document.title,
      hasVideo: !!document.querySelector("video"),
      hasPanel: !!document.getElementById("panel"),
      hasBendr: !!window.__bendr,
      webglRequested: window.__webglRequested,
    }));
    const ticks = await mainPage.evaluate(() => window.__tickCount);

    assert.equal(info.title, "BENDR — OUTPUT");
    assert.equal(info.hasVideo, true);
    assert.equal(info.hasPanel, false);
    assert.equal(info.hasBendr, false);
    assert.equal(info.webglRequested, false, "OUTPUT_MODE must never allocate WebGL2");
    assert.ok(ticks >= 1, "OUTPUT_MODE must drive opener.__tick()");
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
    srv.close();
  }
});

test("missing WebGL2 degrades gracefully with zero uncaught errors", { skip }, async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      if (type === "webgl2") return null;
      return orig.call(this, type, ...rest);
    };
  });
  await page.goto(INDEX);
  await page.waitForTimeout(100);
  const text = await page.evaluate(() => document.body.innerText);
  assert.match(text, /WebGL2 not available/i);
  assert.deepEqual(errors, []);
  await page.close();
});

test("fork features: film grain model, mixAlphaLaw, MIDI Auto-Map, and window.__bendr prefix validation", { skip }, async () => {
  const { page, errors } = await open(browser);
  const res = await page.evaluate(() => {
    const B = window.__bendr;
    const T = B._test;
    // Film grain model + mixAlphaLaw params
    B.setParam("grainModel", 1, "A", false);
    B.setParam("grainSize", 0.7, "A", false);
    B.setParam("grainChroma", 0.5, "A", false);
    B.setParam("grainStage", 1, "A", false);
    B.setParam("mixAlphaLaw", 1, "A", false);
    T.renderFrame(1001, 1 / 30);

    // Prefix rejection on master & discrete keys
    let masterPrefixErr = false;
    let discPrefixErr = false;
    try { B.setParam("abMix", 0.5, "A", true); } catch (_) { masterPrefixErr = true; }
    try { B.setParam("mixMode", 2, "A", true); } catch (_) { discPrefixErr = true; }

    // Live MIDI Auto-Map in browser
    T.setAutoMapModeForTest(true);
    window.onMidi({ data: [0xB0, 12, 10], timeStamp: 100 });
    window.onMidi({ data: [0xB0, 12, 50], timeStamp: 120 });
    window.onMidi({ data: [0xB0, 12, 100], timeStamp: 140 });
    const mapped = T.state.midiMap["0:12"];
    return {
      grainModel: T.state.mBase.grainModel,
      mixAlphaLaw: T.state.mBase.mixAlphaLaw,
      masterPrefixErr,
      discPrefixErr,
      mapped: Boolean(mapped),
    };
  });
  assert.equal(res.grainModel, 1);
  assert.equal(res.mixAlphaLaw, 1);
  assert.equal(res.masterPrefixErr, true);
  assert.equal(res.discPrefixErr, true);
  assert.equal(res.mapped, true);
  assert.deepEqual(errors, []);
  await page.close();
});

test("bendr-desktop synchronous classic-<script> injection contract", { skip }, async () => {
  const htmlPath = path.resolve(HERE, "..", "index.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  assert.equal(/<script[^>]+type\s*=\s*["']module["']/i.test(html), false, "index.html must emit classic IIFE <script>, never type=module");
  const bodyClose = html.lastIndexOf("</body>");
  assert.ok(bodyClose > 0, "index.html must contain closing </body> tag");

  const probeScript = `<script id="bendr-desktop-bridge">
    (function() {
      const cs = getComputedStyle(document.documentElement);
      const cssVars = ["--panel2","--line","--dim","--txt","--font","--red"]
        .map(v => [v, cs.getPropertyValue(v).trim()]);
      let midiSyncOn = false, midiSyncOff = false;
      if (typeof window.onMidi === "function" && window.__bendr && window.__bendr._test) {
        window.onMidi({ data: [0x90, 36, 127], timeStamp: 10 });
        midiSyncOn = window.__bendr._test.modState.bendHeld.sync === true;
        window.onMidi({ data: [0x80, 36, 0], timeStamp: 20 });
        midiSyncOff = window.__bendr._test.modState.bendHeld.sync === false;
      }
      window.__desktopProbe = {
        onMidi: typeof window.onMidi,
        getOutputStream: typeof window.__getOutputStream,
        tick: typeof window.__tick,
        bendr: typeof window.__bendr,
        api: typeof window.BENDR_API,
        interchange: typeof window.BENDR_INTERCHANGE,
        btnPop: Boolean(document.getElementById("btnPop")),
        cssVars: Object.fromEntries(cssVars),
        midiSyncOn,
        midiSyncOff,
      };
    })();
  </script>`;

  const injected = html.slice(0, bodyClose) + probeScript + "\n" + html.slice(bodyClose);
  const tmpHtml = path.join(os.tmpdir(), `bendr-desktop-contract-${Date.now()}.html`);
  fs.writeFileSync(tmpHtml, injected, "utf8");
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.addInitScript(() => {
      try { localStorage.setItem("bendr.seen", "1"); } catch (_) {}
      window.requestAnimationFrame = () => 0;
    });
    await page.goto("file://" + tmpHtml, { waitUntil: "load" });
    const probe = await page.evaluate(() => window.__desktopProbe);
    assert.ok(probe, "injected bridge script must execute synchronously before </body>");
    assert.equal(probe.onMidi, "function");
    assert.equal(probe.getOutputStream, "function");
    assert.equal(probe.tick, "function");
    assert.equal(probe.bendr, "object");
    assert.equal(probe.api, "object");
    assert.equal(probe.interchange, "object");
    assert.equal(probe.btnPop, true);
    for (const v of ["--panel2", "--line", "--dim", "--txt", "--font", "--red"]) {
      assert.ok(probe.cssVars[v].length > 0, `CSS var ${v} must be defined`);
    }
    assert.equal(probe.midiSyncOn, true);
    assert.equal(probe.midiSyncOff, true);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    try { fs.unlinkSync(tmpHtml); } catch (_) {}
  }
});

test("all critical cross-module hooks are wired after boot and numeric text specs map to channel params", { skip }, async () => {
  const { page, errors } = await open(browser);
  const res = await page.evaluate(() => {
    const B = window.__bendr;
    const T = B._test;
    const requiredHooks = [
      "toast", "attachTip", "refreshUI", "refreshToggles", "refreshBusUI", "refreshLayerUI",
      "refreshGradeUI", "refreshGuardUI", "refreshBypassBtns", "refreshStageLeds",
      "refreshPerfUI", "refreshLinkUI", "refreshDockTabs", "refreshLfoUI", "refreshAudioUI",
      "refreshAudioFileUI", "refreshAudioDeviceUI", "refreshSnapUI", "refreshMarksUI",
      "refreshStemUI", "paintStemMeters", "refreshSourceSections", "revealSection",
      "applyMute", "closeMenus", "saveMapFile", "loadMapFile", "buildModPage",
      "buildAudTapList", "buildStemList", "wireTaps", "stemsClear", "setActiveChan",
      "setProcRes", "sizeCanvas", "setDock", "perfStop", "clearPerfSrcAt", "setTransport",
      "loadStateFile", "addRoute", "markBend", "focusParam", "fmt", "setReadout",
      "openHelp", "findParam", "focusFilter", "clearFilter", "animateParam", "snapHit",
      "renderChain", "renderRoutes",
      "renderMidiMap", "renderMediaPanel", "markMappedLabels", "rebuildMODSRC",
      "syncChanInputUI", "syncTextEditor", "syncGlslEditor", "sizePatCanvases",
      "setThumbSize", "markSizeDirty", "updateTempoUI", "updateAudio", "updateMod",
      "pushModHistory", "applyParams", "driveTransport", "updateGlide", "cancelGlide",
      "updatePerf", "perfSeek", "perfReleaseAll", "engineReset", "serviceGrabs",
      "moshPush", "moshDraw", "drawPattern", "drawTextSource", "copySource",
      "swapSources", "applySourceSpec", "apiEmit", "pushHistory", "armGesture",
      "captureState", "serializePatch", "restoreState", "applyExtras", "loadPreset",
      "resetGlobals", "randomizeAll", "randomizeSection", "resetSection",
      "snapCapture", "undo", "redo", "onMidi", "handleFile",
    ];
    const unwired = requiredHooks.filter((k) => typeof T.hooks[k] !== "function" || T.hooks[k] === T.NOOP);

    const leakedGlobals = [
      "__snapHit", "__animateParam", "__clearFilter", "__focusFilter",
      "__findParam", "__openHelp", "__adoptTitles", "__refreshDockTabs",
      "__toggleDock", "__armGesture", "__abHintT",
    ].filter((k) => k in window);

    const txtSec = document.getElementById("prm_txtSize").closest(".sec");
    const txtOffOnPattern = txtSec.classList.contains("srcoff");

    B.setSource("A", "text", { text: { body: "HI", size: 0.45, track: 0.12 } });
    const txtOffOnText = txtSec.classList.contains("srcoff");
    const afterHeadless = {
      body: T.SRC.A.text.body,
      txtSize: T.state.chanBase.A.txtSize,
      txtTrack: T.state.chanBase.A.txtTrack,
    };

    BENDR_API.setSource("A", { kind: "text", text: { body: "YO", size: 0.33, outline: 2.5 } });
    const afterApi = {
      body: T.SRC.A.text.body,
      txtSize: T.state.chanBase.A.txtSize,
      txtOutline: T.state.chanBase.A.txtOutline,
    };

    // Verify swapSources carries still/media-bin/GLSL fields and dirties swapped stills
    const fakeImg = new Image();
    T.SRC.A.mode = "file"; T.SRC.A.still = true; T.SRC.A.stillAnim = false;
    T.SRC.A.stillDirty = false; T.SRC.A.img = fakeImg; T.SRC.A.mediaId = "m-still"; T.SRC.A.objUrl = "blob:still";
    const fakeProg = { prog: "p1", loc: {} };
    T.SRC.B.mode = "glsl"; T.SRC.B.glsl = "// b"; T.SRC.B.glslProg = fakeProg; T.SRC.B.glslErr = "e1"; T.SRC.B.glslFrame = 9;
    T.hooks.swapSources("A", "B");
    const afterSwap = {
      aMode: T.SRC.A.mode, aProg: T.SRC.A.glslProg === fakeProg, aErr: T.SRC.A.glslErr, aFrame: T.SRC.A.glslFrame, aStill: T.SRC.A.still,
      bMode: T.SRC.B.mode, bStill: T.SRC.B.still, bDirty: T.SRC.B.stillDirty, bImg: T.SRC.B.img === fakeImg, bMedia: T.SRC.B.mediaId, bUrl: T.SRC.B.objUrl,
    };

    const helpHasRawEscape = (document.getElementById("help")?.textContent || "").includes("\\u2014");
    return { unwired, leakedGlobals, txtOffOnPattern, txtOffOnText, afterHeadless, afterApi, afterSwap, helpHasRawEscape };
  });
  assert.deepEqual(res.unwired, [], `unwired hooks after boot: ${res.unwired.join(", ")}`);
  assert.deepEqual(res.leakedGlobals, [], `unexpected internal window globals: ${res.leakedGlobals.join(", ")}`);
  assert.equal(res.txtOffOnPattern, true, "TEXT section hidden when source is pattern");
  assert.equal(res.txtOffOnText, false, "TEXT section revealed when source is text");
  assert.deepEqual(res.afterHeadless, { body: "HI", txtSize: 0.45, txtTrack: 0.12 });
  assert.deepEqual(res.afterApi, { body: "YO", txtSize: 0.33, txtOutline: 2.5 });
  assert.deepEqual(res.afterSwap, {
    aMode: "glsl", aProg: true, aErr: "e1", aFrame: 9, aStill: false,
    bMode: "file", bStill: true, bDirty: true, bImg: true, bMedia: "m-still", bUrl: "blob:still",
  });
  assert.equal(res.helpHasRawEscape, false, "help modal must not contain raw \\u2014 escape");
  assert.deepEqual(errors, []);
  await page.close();
});

test("CLI scripts/bendr-render.js end-to-end smoke test (--text-size, --automate, --png, --out)", { skip }, async () => {
  const rootDir = path.resolve(HERE, "..");
  const stamp = Date.now();
  const autoFile = path.join(os.tmpdir(), `bendr-cli-auto-${stamp}.json`);
  const pngOut = path.join(os.tmpdir(), `bendr-cli-out-${stamp}.png`);
  const mp4Out = path.join(os.tmpdir(), `bendr-cli-out-${stamp}.mp4`);
  fs.writeFileSync(autoFile, JSON.stringify({
    "A:hue": [[0, 0], [0.4, 0.5]],
    mixMode: [[0, 0], [0.2, 4]],
  }));
  try {
    execFileSync(
      process.execPath,
      [
        path.join(rootDir, "scripts/bendr-render.js"),
        "--source", "text",
        "--text", "CLI SMOKE",
        "--text-size", "0.32",
        "--param", "A:saturation=1.25",
        "--param", "mixBlend=2",
        "--automate", autoFile,
        "--width", "320",
        "--height", "180",
        "--fps", "10",
        "--duration", "0.4",
        "--warmup", "2",
        "--seed", "42",
        "--png", pngOut,
        "--out", mp4Out,
      ],
      { cwd: rootDir, env: process.env, stdio: "pipe", timeout: 120000 }
    );
    assert.ok(fs.existsSync(pngOut) && fs.statSync(pngOut).size > 500, "CLI must emit valid PNG");
    assert.ok(fs.existsSync(mp4Out) && fs.statSync(mp4Out).size > 1000, "CLI must emit valid automated MP4");
  } finally {
    for (const f of [autoFile, pngOut, mp4Out]) {
      try { fs.unlinkSync(f); } catch (_) {}
    }
  }
});

test("seeded sync PRNG makes sig-stage tear/jitter bit-identical across runs", { skip }, async () => {
  const { page, errors } = await open(browser);
  const res = await page.evaluate(() => {
    const B = window.__bendr;
    const T = B._test;
    const gl = T.getGL(), canvas = T.getCanvas();
    B.setSize(320, 180);
    B.setSource("A", "pattern", { pattern: "bars" });
    B.setParam("tear", 0.75, "A");
    B.setParam("jitter", 0.85, "A");
    B.setParam("tracking", 0.6, "A");
    B.setParam("headSwitch", 0.5, "A");
    B.setParam("tapeWow", 0.4, "A");

    const runWithSeed = (seed) => {
      B.setSeed(seed);
      B.resetEngine();
      for (let i = 0; i < 12; i++) B.renderAt(10 + i / 30, 1 / 30);
      const px = new Uint8Array(canvas.width * canvas.height * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return Array.from(px);
    };
    const a1 = runWithSeed(42);
    const a2 = runWithSeed(42);
    const b1 = runWithSeed(99);
    B.setSeed(null);
    let diffSame = 0, diffOther = 0;
    for (let i = 0; i < a1.length; i++) {
      if (a1[i] !== a2[i]) diffSame++;
      if (a1[i] !== b1[i]) diffOther++;
    }
    return { diffSame, diffOther, len: a1.length, tear: T.state.chanCur.A.tear, ctxLost: T.state.ctxLost };
  });
  assert.ok(res.len > 1000);
  assert.equal(res.ctxLost, false);
  assert.equal(res.diffSame, 0, "same seed must produce bit-identical sig-stage frames");
  assert.ok(res.diffOther > 100, `different seeds must produce distinct sig-stage trajectories (got diffOther=${res.diffOther}, tear=${res.tear})`);
  assert.deepEqual(errors, []);
  await page.close();
});

test("declarative __flush in offlineRender clears feedback trails on cut boundary", { skip }, async () => {
  const { page, errors } = await open(browser);
  const res = await page.evaluate(async () => {
    const B = window.__bendr;
    const T = B._test;
    const gl = T.getGL(), canvas = T.getCanvas();
    B.setSize(160, 90);
    B.setSource("A", "synth");
    B.setParam("fbAmount", 0.95, "A");
    B.setParam("fbZoom", 0.1, "A");
    B.setParam("phosphor", 0.9);

    const sampleMean = async (withFlush) => {
      B.setSeed(7);
      B.resetEngine();
      let cutMean = -1;
      const auto = {
        "A:genBright": [[0, 1], [0.29, 1], [0.3, 0], [0.6, 0]],
        ...(withFlush ? { __flush: [0.3] } : {}),
      };
      await B.offlineRender({
        duration: 0.5,
        fps: 10,
        width: 160,
        height: 90,
        seed: 7,
        automate: auto,
        returnBlob: true,
        throwErrors: true,
        onFrame: (i) => {
          if (i === 3) {
            const px = new Uint8Array(canvas.width * canvas.height * 4);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
            let sum = 0;
            for (let p = 0; p < px.length; p += 4) sum += px[p] + px[p + 1] + px[p + 2];
            cutMean = sum / (canvas.width * canvas.height * 3);
          }
        },
      });
      return { cutMean, stats: B.lastRenderStats() };
    };

    const noFlush = await sampleMean(false);
    const withFlush = await sampleMean(true);
    B.setSeed(null);
    return { noFlush, withFlush };
  });
  assert.equal(res.noFlush.stats.flushes, 0);
  assert.equal(res.withFlush.stats.flushes, 1);
  assert.ok(res.noFlush.cutMean > 5, `expected feedback ghosting without __flush (got ${res.noFlush.cutMean})`);
  assert.ok(res.withFlush.cutMean < res.noFlush.cutMean * 0.15, `expected __flush to clear feedback trail at cut (got ${res.withFlush.cutMean} vs ${res.noFlush.cutMean})`);
  assert.deepEqual(errors, []);
  await page.close();
});

test("RGBA16F mode preserves >8-bit precision through CRT + GRADE and CLI exports 16-bit PNG + 10-bit ProRes", { skip }, async () => {
  const { page, errors } = await open(browser);
  const res = await page.evaluate(() => {
    const B = window.__bendr;
    const T = B._test;
    const gl = T.getGL();
    // Exercise float16 toggle AFTER 8-bit field & tdisp allocations to verify reallocation
    B.setSize(320, 180);
    B.setSource("A", "synth");
    B.setParam("ilAmt", 0.5);
    B.setParam("tdAmt", 0.5, "A");
    B.renderAt(9, 1 / 30);

    const enabled = B.setFloat16(true);
    B.setParam("gradeMix", 1);
    B.setParam("gradeExposure", 0.25);
    B.setSeed(11);
    B.resetEngine();
    while (gl.getError() !== gl.NO_ERROR) {}
    B.renderAt(10, 1 / 30);
    const glErr = gl.getError();
    const frame = B.readFrame16();
    const bin = atob(frame.b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const u16 = new Uint16Array(bytes.buffer);
    const unique16 = new Set();
    let nonMultipleOf257 = 0;
    for (let i = 0; i < u16.length; i += 4) {
      unique16.add(u16[i]);
      if (u16[i] % 257 !== 0) nonMultipleOf257++;
    }
    // Verify multiView clears finalOut16
    T.state.multiView = true;
    B.renderAt(10.1, 1 / 30);
    const multiRead = B.readFrame16();
    T.state.multiView = false;

    B.setFloat16(false);
    B.setSeed(null);
    return {
      enabled,
      glErr,
      noErr: gl.NO_ERROR,
      float16: frame.float16,
      multiFloat16: multiRead.float16,
      byteLen: bytes.length,
      expectedBytes: 320 * 180 * 8,
      uniqueR: unique16.size,
      nonMultipleOf257,
    };
  });
  assert.equal(res.enabled, true, "EXT_color_buffer_float should enable RGBA16F mode");
  assert.equal(res.glErr, res.noErr, `expected zero WebGL errors in RGBA16F mode with ilAmt+tdAmt+grade (got ${res.glErr})`);
  assert.equal(res.float16, true, "readFrame16 must report float16=true");
  assert.equal(res.multiFloat16, false, "multiView must clear finalOut16 so readFrame16 reads live multiView");
  assert.equal(res.byteLen, res.expectedBytes);
  assert.ok(res.nonMultipleOf257 > 1000, `expected genuine >8-bit values (non-multiples of 257), got ${res.nonMultipleOf257}`);
  assert.deepEqual(errors, []);
  await page.close();

  // CLI end-to-end check for --float16 --out-frames (16-bit PNG) + --out-prores (10-bit ProRes BT.709) + --seed determinism
  let hasFfmpeg = false;
  try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); hasFfmpeg = true; } catch (_) {}
  if (!hasFfmpeg) return;

  const rootDir = path.resolve(HERE, "..");
  const stamp = Date.now();
  const framesDir = path.join(os.tmpdir(), `bendr-frames16-${stamp}`);
  const framesDir2 = path.join(os.tmpdir(), `bendr-frames16-b-${stamp}`);
  const movOut = path.join(os.tmpdir(), `bendr-prores-${stamp}.mov`);
  try {
    const cliArgs = (dir, extra = []) => [
      path.join(rootDir, "scripts/bendr-render.js"),
      "--preset", "PSYCHEDELIC SUN",
      "--param", "A:shake=0.35",
      "--param", "gradeMix=1",
      "--param", "gradeExposure=0.2",
      "--seed", "42",
      "--float16",
      "--width", "160",
      "--height", "90",
      "--fps", "10",
      "--duration", "0.3",
      "--warmup", "2",
      "--out-frames", dir,
      ...extra,
    ];
    execFileSync(process.execPath, cliArgs(framesDir, ["--out-prores", movOut]), { cwd: rootDir, env: process.env, stdio: "pipe", timeout: 120000 });
    execFileSync(process.execPath, cliArgs(framesDir2), { cwd: rootDir, env: process.env, stdio: "pipe", timeout: 120000 });
    const png1 = path.join(framesDir, "frame_000001.png");
    const png3 = path.join(framesDir, "frame_000003.png");
    const png3b = path.join(framesDir2, "frame_000003.png");
    assert.ok(fs.existsSync(png1) && fs.existsSync(png3) && fs.existsSync(png3b), "CLI must emit 3 PNG frames");
    const hdr = fs.readFileSync(png1);
    assert.equal(hdr[24], 16, `expected 16-bit PNG output (IHDR bit depth=${hdr[24]})`);
    assert.deepEqual(fs.readFileSync(png3), fs.readFileSync(png3b), "CLI --seed 42 with LFO preset + shake must be bit-identical across runs");
    assert.ok(fs.existsSync(movOut) && fs.statSync(movOut).size > 2000, "CLI must emit ProRes MOV");
    const info = probeMedia(movOut);
    assert.equal(info.codec, "prores");
    assert.equal(info.pixFmt, "yuv422p10le");
    assert.equal(info.colorSpace, "bt709");
    assert.equal(info.colorPrimaries, "bt709");
    assert.equal(info.colorTransfer, "bt709");
    assert.equal(countVideoFramesViaFfmpeg(movOut), 3);
  } finally {
    try { fs.rmSync(framesDir, { recursive: true, force: true }); } catch (_) {}
    try { fs.rmSync(framesDir2, { recursive: true, force: true }); } catch (_) {}
    try { fs.unlinkSync(movOut); } catch (_) {}
  }
});

test("uploadRawFrame 16-bit GPU UNPACK16 has zero GL errors and drives content-analysis modulation (bright/motion/cut)", { skip }, async () => {
  const { page, errors } = await open(browser);
  const res = await page.evaluate(() => {
    const B = window.__bendr;
    const T = B._test;
    const gl = T.getGL();
    B.resetFull();
    B.setFloat16(true);
    B.setSize(64, 36);
    // Add a mod route referencing bright/motion/cut so updateContentAnalysis activates
    T.modState.routes.push({ src: "bright", dst: "saturation", amt: 0.2, ch: "A" });
    T.modState.routes.push({ src: "cut", dst: "hue", amt: 0.1, ch: "A" });

    while (gl.getError() !== gl.NO_ERROR) {}
    const dark16 = new Uint16Array(64 * 36 * 4);
    for (let i = 0; i < dark16.length; i += 4) { dark16[i] = 2000; dark16[i + 1] = 2000; dark16[i + 2] = 2000; dark16[i + 3] = 65535; }
    const bright16 = new Uint16Array(64 * 36 * 4);
    for (let i = 0; i < bright16.length; i += 4) { bright16[i] = 58000; bright16[i + 1] = 58000; bright16[i + 2] = 58000; bright16[i + 3] = 65535; }

    const u1 = B.uploadRawFrame("A", dark16, 64, 36, true);
    B.renderAt(10, 1 / 30);
    const b1 = T.modState.modVal.bright;

    const u2 = B.uploadRawFrame("A", bright16, 64, 36, true);
    B.renderAt(10 + 1 / 30, 1 / 30);
    const b2 = T.modState.modVal.bright;
    const cut2 = T.modState.modVal.cut;
    const glErr = gl.getError();

    B.resetFull();
    return { u1, u2, b1, b2, cut2, glErr, noErr: gl.NO_ERROR, modeAfterReset: T.SRC.A.mode };
  });
  assert.equal(res.glErr, res.noErr, `expected zero GL errors during 16-bit raw UNPACK16 + analysis (got ${res.glErr})`);
  assert.equal(res.u1.float16, true);
  assert.equal(res.u2.float16, true);
  assert.ok(res.b1 < 0.1, `dark raw frame should analyze low brightness (got ${res.b1})`);
  assert.ok(res.b2 > 0.8, `bright raw frame should analyze high brightness (got ${res.b2})`);
  assert.ok(res.cut2 > 0.5, `dark->bright step should trigger cut detector on raw input (got ${res.cut2})`);
  assert.equal(res.modeAfterReset, "pattern", "resetFull must restore default pattern source");
  assert.deepEqual(errors, []);
  await page.close();
});

test("review regressions: phosphor f0 non-black, cornerRound=0 full brightness, setSize AR, renderAt offline, loadPatch clears take, DOM XSS escape", { skip }, async () => {
  const { page, errors } = await open(browser);
  const res = await page.evaluate(() => {
    const B = window.__bendr;
    const T = B._test;
    const gl = T.getGL();
    const px = new Uint8Array(4);

    // 1. First frame after resetFull with phosphor > 0.003 must not render solid black into canvas
    B.resetFull();
    B.loadPreset("CLEAN FEED");
    B.setSize(64, 64);
    const solid = new Uint8Array(64 * 64 * 4);
    for (let i = 0; i < solid.length; i += 4) { solid[i] = 180; solid[i + 1] = 180; solid[i + 2] = 180; solid[i + 3] = 255; }
    B.uploadRawFrame("A", solid.buffer, 64, 64, false);
    B.setParam("vignette", 0);
    B.setParam("phosphor", 0.3);
    B.renderAt(0, 1 / 24);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(32, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const phosF0 = px[0];

    // 2. cornerRound=0 must not dim output by 50%
    B.setParam("cornerRound", 0);
    B.renderAt(1 / 24, 1 / 24);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(32, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const cr0 = px[0];
    B.setParam("cornerRound", 0.002);
    B.renderAt(2 / 24, 1 / 24);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(32, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const cr002 = px[0];

    // 3. setSize updates procAR and RING_N; renderAt preserves outer state.offline
    B.setSize(320, 240);
    const ar43 = +(T.state.procAR).toFixed(4);
    T.state.offline = true;
    B.renderAt(0.1, 1 / 24);
    const offlineKept = T.state.offline;
    T.state.offline = false;

    // 4. loadPatch without take stops/clears running perfRec
    T.perfStart();
    T.updatePerf(1 / 24);
    T.perfStop();
    T.perfPlay();
    B.loadPatch({ app: "bendr", v: 5, chan: { A: {} }, master: {} });
    const perfMode = T.perfRec.mode;
    const perfLen = T.perfRec.data.length;

    // 5. Discrete bool switch via setParam + XSS-safe source label
    B.setParam("fbInvert", true);
    const fbInv = T.state.switches.fbInvert;
    T.SRC.A.name = "<img src=x>";
    T.SRC.A.mode = "file";
    T.hooks.syncChanInputUI();
    const injectedImg = document.querySelector("#mnuSource .menubtn img") !== null;

    return { phosF0, cr0, cr002, ar43, offlineKept, perfMode, perfLen, fbInv, injectedImg };
  });
  assert.ok(res.phosF0 > 120, `phosphor frame 0 must not be black (got ${res.phosF0})`);
  assert.ok(Math.abs(res.cr0 - res.cr002) <= 4, `cornerRound=0 (${res.cr0}) should match 0.002 (${res.cr002})`);
  assert.equal(res.ar43, +(320 / 240).toFixed(4));
  assert.equal(res.offlineKept, true, "renderAt must restore previous state.offline");
  assert.equal(res.perfMode, "off", "loadPatch without take must stop perfRec");
  assert.equal(res.perfLen, 0, "loadPatch without take must clear perfRec data");
  assert.equal(res.fbInv, true, "setParam must update boolean DISCRETE_SWITCHES");
  assert.equal(res.injectedImg, false, "source label must not inject HTML");
  assert.deepEqual(errors, []);
  await page.close();
});

test("7548714 upgrades: mixKeySrc, upright VS_SCAN, neutral FS_SIG, BLEED auto-gate, 16x16 flow, headless multi-channel API", { skip }, async () => {
  const { page, errors } = await open(browser);
  const res = await page.evaluate(async () => {
    const B = window.__bendr;
    const gl = document.getElementById("glcanvas").getContext("webgl2");
    const W = 64, H = 64;
    B.resetFull();
    B.setSize(W, H);
    const readPx = () => {
      const b = new Uint8Array(W * H * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, b);
      return b;
    };
    const pxAt = (b, x, yTop) => {
      const y = H - 1 - yTop;
      const i = (y * W + x) * 4;
      return [b[i], b[i + 1], b[i + 2]];
    };
    const mkSplit = (top, bot) => {
      const d = new Uint8Array(W * H * 4);
      for (let y = 0; y < H; y++) {
        const c = y < H / 2 ? top : bot;
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
        }
      }
      return { data: d, width: W, height: H };
    };
    // Zero everything to neutral defaults via setGlobals/setParams
    const T = B._test;
    const zeroCh = {}, zeroM = {};
    for (const k in T.state.chanBase.A) zeroCh[k] = T.P[k].def;
    for (const k in T.state.mBase) zeroM[k] = T.P[k].def;
    for (const k of ["chromaBleed", "chromaNoise", "signalNoise", "hWobble", "jitter", "dotCrawl", "rainbow", "ringing", "genLoss", "tapeWow", "headSwitch", "glow"]) zeroCh[k] = 0;
    for (const k of ["scanlines", "aperture", "curvature", "cornerRound", "vignette", "bloom", "halation", "defocus", "grain", "outWarmth", "phosphor", "osdShow", "bezel", "abMix", "edgeAmt"]) zeroM[k] = 0;
    B.setGlobals({ routes: [], outModel: 0, osdMode: 0, mixMode: 0, mixBlend: 0, mixKey: 0, meltMode: 0, flowField: 0, scanRevH: false, scanRevV: false });
    B.setParams(zeroCh, "A"); B.setParams(zeroCh, "B"); B.setParams(zeroM);
    B.flushBuffers();

    // 1. Neutral FS_SIG pass-through
    await B.setChannelImage("A", mkSplit([220, 40, 20], [20, 60, 210]));
    B.renderAt(1000, 1 / 24);
    const sigOn = pxAt(readPx(), 32, 10)[0];
    B.setStageEnabled("sig", false);
    B.renderAt(1000, 1 / 24);
    const sigOff = pxAt(readPx(), 32, 10)[0];
    B.setStageEnabled("sig", true);

    // 2. VS_SCAN upright orientation + scanRevV flip
    B.setParams({ scanAmt: 0.05, scanLines: 64, scanWidth: 0.3, scanGain: 1.0 }, "A");
    B.renderAt(1001, 1 / 24);
    const sc = readPx();
    const scanTopR = pxAt(sc, 32, 12)[0], scanBotR = pxAt(sc, 32, 52)[0];
    B.setGlobal("scanRevV", true);
    B.renderAt(1001, 1 / 24);
    const scF = readPx();
    const scanFlipTopR = pxAt(scF, 32, 12)[0], scanFlipBotR = pxAt(scF, 32, 52)[0];
    B.setGlobal("scanRevV", false);
    B.setParams({ scanAmt: 0 }, "A");

    // 3. mixKeySrc=0 (key from B, luma ~0.68 > 0.5 -> B everywhere) vs mixKeySrc=1 (key from A split)
    await B.setChannelImage("A", mkSplit([240, 240, 240], [10, 10, 10]));
    await B.setChannelImage("B", mkSplit([60, 250, 60], [60, 250, 60]));
    B.setGlobals({ mixKey: 2, mixKeySrc: 0 });
    B.setParams({ abMix: 1, mixKeyThresh: 0.4, mixKeySoft: 0.05 });
    B.renderAt(1002, 1 / 24);
    const k0 = readPx();
    const k0TopG = pxAt(k0, 32, 12)[1], k0BotG = pxAt(k0, 32, 52)[1];
    B.setGlobal("mixKeySrc", 1);
    B.renderAt(1002, 1 / 24);
    const k1 = readPx();
    const k1TopG = pxAt(k1, 32, 12)[1], k1BotG = pxAt(k1, 32, 52)[1];

    // 4. stageEnabled.melt=false & BLEED auto-gate at abMix=0
    B.setGlobals({ mixKey: 0, meltMode: 5 });
    B.setParams({ abMix: 0, edgeAmt: 1.5, edgeHold: 0.9 });
    B.renderAt(1003, 1 / 24);
    const bleed0 = pxAt(readPx(), 32, 12)[0];
    const meltSetOk = B.setStageEnabled("melt", false) && T.state.stageEnabled.melt === false;
    B.setStageEnabled("melt", true);

    // 5. flowPrime + 16x16 datamosh API
    B.setParams({ abMix: 0, edgeAmt: 0 });
    await B.flowPrime(mkSplit([200, 20, 20], [20, 20, 200]), "A");
    const hasAll = ["setParams", "setGlobal", "setGlobals", "setStageEnabled", "flushBuffers", "setChannelImage", "flowPrime"]
      .every((m) => typeof B[m] === "function");

    return { sigOn, sigOff, scanTopR, scanBotR, scanFlipTopR, scanFlipBotR, k0TopG, k0BotG, k1TopG, k1BotG, bleed0, meltSetOk, hasAll };
  });
  assert.equal(res.hasAll, true);
  assert.ok(Math.abs(res.sigOn - res.sigOff) <= 1, `neutral FS_SIG drifted: ${res.sigOn} vs ${res.sigOff}`);
  assert.ok(res.scanTopR > res.scanBotR + 50, `VS_SCAN should be upright: top=${res.scanTopR} bot=${res.scanBotR}`);
  assert.ok(res.scanFlipBotR > res.scanFlipTopR + 50, `VS_SCAN scanRevV should flip: top=${res.scanFlipTopR} bot=${res.scanFlipBotR}`);
  assert.ok(Math.abs(res.k0TopG - res.k0BotG) < 20, `mixKeySrc=0 should key uniformly from B: ${res.k0TopG} vs ${res.k0BotG}`);
  assert.ok(res.k1TopG > res.k1BotG + 100, `mixKeySrc=1 should key from A split: top=${res.k1TopG} bot=${res.k1BotG}`);
  assert.ok(res.bleed0 > 220, `BLEED at abMix=0 must auto-gate clean (got ${res.bleed0})`);
  assert.equal(res.meltSetOk, true);
  assert.deepEqual(errors, []);
  await page.close();
});

test("Phase 1: HTTP boot emits zero /favicon.ico 404 or console errors, and linear16f preserves unbounded HDR (>1.0) within 1e-4", { skip }, async () => {
  const indexHtml = fs.readFileSync(path.resolve(HERE, "..", "index.html"));
  assert.ok(indexHtml.includes('<link rel="icon" href="data:,">'), "built index.html must inline favicon data URI");

  const requests404 = [];
  const srv = http.createServer((req, res) => {
    const u = (req.url || "/").split("?")[0];
    if (u === "/" || u === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(indexHtml);
      return;
    }
    requests404.push(u);
    res.writeHead(404);
    res.end("Not found");
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;

  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

  try {
    await page.addInitScript(() => { window.requestAnimationFrame = () => 0; });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
    await page.waitForFunction(() => Boolean(window.__bendr && window.BENDR_API));

    const res = await page.evaluate(() => {
      const B = window.__bendr;
      const T = B._test;
      const gl = T.getGL();

      // IEEE-754 float32 -> float16 encoder for exact dyadic HDR values
      const f32ToF16 = (val) => {
        const buf = new ArrayBuffer(4);
        const f = new Float32Array(buf);
        const u = new Uint32Array(buf);
        f[0] = val;
        const x = u[0];
        const s = (x >>> 16) & 0x8000;
        const e = ((x >>> 23) & 0xff) - 127 + 15;
        const m = (x >>> 13) & 0x3ff;
        if (e <= 0) return s;
        if (e >= 31) return s | 0x7c00;
        return s | (e << 10) | m;
      };

      const W = 16, H = 16, N = W * H;
      B.resetFull();
      const defaultWs = B.getWorkingSpace();
      const patchDefault = B.savePatch();

      B.setSize(W, H);
      B.setWorkingSpace("linear16f");
      B.setLinearOdt(false);
      B.setStageEnabled("sig", false);
      B.setParams({ scanlines: 0, aperture: 0, curvature: 0, cornerRound: 0, vignette: 0, chromaBleed: 0, ringing: 0, glow: 0 });
      B.setParam("glow", 0, "B");
      B.setGlobals({ outModel: 0, osdMode: 0, mixMode: 0, mixBlend: 0, mixKey: 0, meltMode: 0 });

      // 1. Direct RGBA16F half-float upload with HDR values [2.5, 4.0, 8.0, 1.0]
      const f16Data = new Uint16Array(N * 4);
      const hr = f32ToF16(2.5), hg = f32ToF16(4.0), hb = f32ToF16(8.0), ha = f32ToF16(1.0);
      for (let i = 0; i < f16Data.length; i += 4) {
        f16Data[i] = hr; f16Data[i + 1] = hg; f16Data[i + 2] = hb; f16Data[i + 3] = ha;
      }
      const up16f = B.uploadRawFrame("A", f16Data, W, H, { format: "rgba16f", linear: true });
      B.renderAt(100, 1 / 24);
      const outA = B.readFrameF32();
      const bA = Uint8Array.from(atob(outA.b64), (c) => c.charCodeAt(0));
      const fA = new Float32Array(bA.buffer);
      const mid = (8 * W + 8) * 4;
      const singleSample = [fA[mid], fA[mid + 1], fA[mid + 2], fA[mid + 3]];

      // 2. Planar gbrapf32le upload on B ([6.0, 0.0, 2.0, 1.0]) + linear lap_dissolve (abMix = 0.5)
      const f16A = new Uint16Array(N * 4);
      const aR = f32ToF16(0.0), aG = f32ToF16(4.0), aB = f32ToF16(0.0);
      for (let i = 0; i < f16A.length; i += 4) {
        f16A[i] = aR; f16A[i + 1] = aG; f16A[i + 2] = aB; f16A[i + 3] = ha;
      }
      B.uploadRawFrame("A", f16A, W, H, { format: "rgba16f", linear: true });

      const f32B = new Float32Array(N * 4); // G, B, R, A planes
      f32B.fill(0.0, 0, N);          // G = 0.0
      f32B.fill(2.0, N, 2 * N);      // B = 2.0
      f32B.fill(6.0, 2 * N, 3 * N);  // R = 6.0
      f32B.fill(1.0, 3 * N, 4 * N);  // A = 1.0
      const up32p = B.uploadRawFrame("B", f32B, W, H, { format: "gbrapf32le" });

      B.setParam("abMix", 0.5);
      B.renderAt(101, 1 / 24);
      const outMix = B.readFrameF32();
      const bM = Uint8Array.from(atob(outMix.b64), (c) => c.charCodeAt(0));
      const fM = new Float32Array(bM.buffer);
      const mixSample = [fM[mid], fM[mid + 1], fM[mid + 2], fM[mid + 3]];

      // 3. Patch v5 additive serialization
      const patchHdr = B.savePatch();
      B.setWorkingSpace("srgb8");
      const glErr = gl.getError();

      return {
        defaultWs,
        patchDefaultHasWs: "workingSpace" in patchDefault,
        patchHdrWs: patchHdr.workingSpace,
        up16f,
        up32p,
        singleSample,
        mixSample,
        glErr,
        noErr: gl.NO_ERROR,
      };
    });

    assert.deepEqual(requests404, [], `unexpected 404 requests on boot: ${requests404.join(", ")}`);
    assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join("; ")}`);
    assert.equal(res.defaultWs, "srgb8");
    assert.equal(res.patchDefaultHasWs, false, "default srgb8 patch must omit workingSpace for v39.0 parity");
    assert.equal(res.patchHdrWs, "linear16f");
    assert.equal(res.glErr, res.noErr);
    assert.equal(res.up16f.format, "rgba16f");
    assert.equal(res.up32p.format, "gbrapf32le");
    assert.ok(Math.abs(res.singleSample[0] - 2.5) <= 1e-4, `R HDR > 1.0 drift: ${res.singleSample[0]}`);
    assert.ok(Math.abs(res.singleSample[1] - 4.0) <= 1e-4, `G HDR > 1.0 drift: ${res.singleSample[1]}`);
    assert.ok(Math.abs(res.singleSample[2] - 8.0) <= 1e-4, `B HDR > 1.0 drift: ${res.singleSample[2]}`);
    assert.ok(Math.abs(res.mixSample[0] - 3.0) <= 1e-4, `lap_dissolve R drift: ${res.mixSample[0]}`);
    assert.ok(Math.abs(res.mixSample[1] - 2.0) <= 1e-4, `lap_dissolve G drift: ${res.mixSample[1]}`);
    assert.ok(Math.abs(res.mixSample[2] - 1.0) <= 1e-4, `lap_dissolve B drift: ${res.mixSample[2]}`);
  } finally {
    await page.close();
    await new Promise((r) => srv.close(r));
  }
});

test("clock wipe border backport: zero negative-wrap magenta flash and constant radial ray width", { skip }, async () => {
  const { page, errors } = await open(browser);
  try {
    const res = await page.evaluate(() => {
      const B = window.__bendr;
      const gl = B._test.getGL();
      const W = 640, H = 360;
      B.resetFull();
      B.setSize(W, H);
      B.setStageEnabled("sig", false);
      B.setParams({ scanlines: 0, aperture: 0, curvature: 0, cornerRound: 0, vignette: 0, chromaBleed: 0, ringing: 0, glow: 0, bloom: 0, halation: 0 });
      B.setParam("glow", 0, "B");
      B.setGlobals({ outModel: 0, osdMode: 0, mixMode: 10, mixBlend: 0, mixKey: 0, meltMode: 0 });
      B.setParams({ mixAlphaLaw: 1, wipeBord: 0.55, wipeBordCol: 4 / 7, wipeRep: 1, wipeX: 0, wipeY: 0 });

      const solidA = new Uint8Array(W * H * 4);
      const solidB = new Uint8Array(W * H * 4);
      for (let i = 0; i < W * H * 4; i += 4) {
        solidA[i] = 30; solidA[i + 1] = 30; solidA[i + 2] = 30; solidA[i + 3] = 255;
        solidB[i] = 40; solidB[i + 1] = 150; solidB[i + 2] = 40; solidB[i + 3] = 255;
      }
      B.uploadRawFrame("A", solidA, W, H, { format: "rgba8" });
      B.uploadRawFrame("B", solidB, W, H, { format: "rgba8" });

      const isMagenta = (buf, idx) => buf[idx] > 180 && buf[idx + 1] < 60 && buf[idx + 2] > 180;
      const capture = (frameNo, abMix, wipeSoft) => {
        B.setParams({ abMix, wipeSoft });
        B.renderAt(frameNo, 1 / 24);
        const buf = new Uint8Array(W * H * 4);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        let magentaCount = 0;
        for (let i = 0; i < buf.length; i += 4) {
          if (isMagenta(buf, i)) magentaCount++;
        }
        return { buf, magentaCount };
      };

      const startTight = capture(1, 0.005, 0.04);
      const startSoft = capture(2, 0.01, 0.5);
      const mid = capture(3, 0.5, 0.04);

      const colHeight = (x) => {
        let h = 0;
        for (let y = 0; y < H; y++) {
          if (isMagenta(mid.buf, (y * W + x) * 4)) h++;
        }
        return h;
      };
      return {
        startTightMagenta: startTight.magentaCount,
        startSoftMagenta: startSoft.magentaCount,
        midMagenta: mid.magentaCount,
        innerH: colHeight(Math.round(W * 0.65)),
        outerH: colHeight(Math.round(W * 0.90)),
      };
    });

    assert.deepEqual(errors, []);
    assert.equal(res.startTightMagenta, 0, "abMix=0.005, wipeSoft=0.04 must have 0 magenta px");
    assert.equal(res.startSoftMagenta, 0, "abMix=0.01, wipeSoft=0.5 must have 0 magenta px");
    assert.ok(res.midMagenta > 0, "abMix=0.5 must render a magenta ray");
    assert.ok(res.innerH >= 1 && res.outerH >= 1, `expected >=1px ray height (inner=${res.innerH}, outer=${res.outerH})`);
    assert.ok(Math.abs(res.outerH - res.innerH) <= 2, `clock wipe ray flared instead of staying constant width (inner=${res.innerH}, outer=${res.outerH})`);
  } finally {
    await page.close();
  }
});
