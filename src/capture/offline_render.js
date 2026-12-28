/* Offline WebCodecs MP4 renderer (deterministic stepping, multi-channel seek lock, take preroll, automation). */
import { CHANNELS, P } from "../core/params.js";
import { createPrng, getRuntimeSeed, setRuntimeSeed } from "../core/prng.js";
import { CLI_DISCRETE_SPECS, parseDiscreteValue, parseFlushEvents } from "../core/discrete.js";
import { isMusicalAutomate, compileMusicalAutomate } from "../interchange/timing.js";
import { state, bumpParams, getDiscreteSwitch, setDiscreteSwitch } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { getCanvas } from "../gl/context.js";
import { targets, clearRT, flushBuffers } from "../gl/targets.js";
import { getSyncSeed, setSyncSeed, resetSyncState } from "../gl/sync_model.js";
import { renderFrame, renderShutterFrame, resetFrameClock, resetAnalysisState, srcReady } from "../gl/renderer.js";
import {
  DEFAULT_PX_PER_SAMPLE, DEFAULT_SHUTTER_N_MIN, DEFAULT_SHUTTER_N_MAX,
  sampleTimes, evaluateMotionGuard, rowWeights, computePanShutterAngle, measureMultiLayerMotionPx,
} from "../gl/shutter_model.js";
import { audioState } from "../audio/engine.js";
import { SRC, flushChannelState } from "../sources/manager.js";
import { stamp, dl } from "../presets/serializer.js";
import { bitrateFor, captureFps } from "./recorder.js";
import { moshReset } from "./codec_mosh.js";
import { perfRec, perfReleaseAll, perfSeek, perfVideoTime, refreshPerfUI, engineReset } from "./perf_take.js";

function flushCutBoundary() {
  flushBuffers();
  moshReset();
  resetAnalysisState();
  resetSyncState();
  for (const ch of CHANNELS) flushChannelState(ch);
}

let renderCancel = false;
let lastRenderUrl = null;
let renderResult = null;
let lastOfflineStats = { frames: 0, seekOverruns: 0, channels: {} };

export function getLastOfflineStats() {
  return lastOfflineStats;
}

export function validateAutomateMap(autoMapIn) {
  if (!autoMapIn) return;
  if (typeof autoMapIn !== "object" || Array.isArray(autoMapIn)) {
    throw new Error("automate must be an object {key: [[t, val], ...]}");
  }
  const mapToCheck = isMusicalAutomate(autoMapIn)
    ? compileMusicalAutomate(autoMapIn, { discreteKeys: new Set(Object.keys(CLI_DISCRETE_SPECS)) }).compiled
    : autoMapIn;
  for (const k in mapToCheck) {
    const pts = mapToCheck[k];
    if (k === "__flush") {
      parseFlushEvents(pts);
      continue;
    }
    if (!Array.isArray(pts) || !pts.length) {
      throw new Error('Automation key "' + k + '" must be a non-empty array of [t, val] pairs');
    }
    const isDisc = Object.prototype.hasOwnProperty.call(CLI_DISCRETE_SPECS, k);
    if (!isDisc) {
      const ci = k.indexOf(":");
      const okCont = (ci >= 0)
        ? (CHANNELS.indexOf(k.slice(0, ci).toUpperCase()) >= 0
          && state.chanBase[k.slice(0, ci).toUpperCase()]
          && (k.slice(ci + 1) in state.chanBase[k.slice(0, ci).toUpperCase()]))
        : ((k in state.mBase) || (state.chanBase.A && k in state.chanBase.A));
      if (!okCont) throw new Error("Unknown automation key: " + k);
    }
    for (let p = 0; p < pts.length; p++) {
      const pt = pts[p];
      if (!Array.isArray(pt) || pt.length !== 2 || typeof pt[0] !== "number" || !Number.isFinite(pt[0])) {
        throw new Error(
          (isDisc ? 'Discrete key "' + k + '" only accepts [t, value] step pairs; ' : 'Invalid automation point for "' + k + '": ')
          + "got " + JSON.stringify(pt)
        );
      }
      if (isDisc) parseDiscreteValue(k, pt[1], false);
      else if (typeof pt[1] !== "number" || !Number.isFinite(pt[1])) {
        throw new Error('Non-numeric value in automation for "' + k + '": ' + JSON.stringify(pt[1]));
      }
    }
  }
}

export async function decodeRenderAudio(seconds, clockCh, audioChOpt, startAt) {
  startAt = Math.max(0, startAt || 0);
  if (!("AudioEncoder" in window)) return { buf: null, why: "this browser has no audio encoder" };
  const tryDecode = async (url, label, loopAudio) => {
    let ac = null;
    try {
      ac = new (window.AudioContext || window.webkitAudioContext)();
      const src = await ac.decodeAudioData(await (await fetch(url)).arrayBuffer());
      const sr = src.sampleRate, ch = Math.min(2, src.numberOfChannels);
      const n = Math.max(1, Math.round(seconds * sr));
      const out = ac.createBuffer(ch, n, sr);
      const off = Math.round(startAt * sr);
      for (let c = 0; c < ch; c++) {
        const from = src.getChannelData(Math.min(c, src.numberOfChannels - 1));
        const to = out.getChannelData(c);
        if (!from.length) continue;
        for (let i = 0; i < n; i++) {
          const j = i + off;
          to[i] = loopAudio ? from[j % from.length] : (j < from.length ? from[j] : 0);
        }
      }
      try { await ac.close(); } catch (_) {}
      ac = null;
      try {
        const ok = await AudioEncoder.isConfigSupported({
          codec: "mp4a.40.2",
          sampleRate: out.sampleRate,
          numberOfChannels: out.numberOfChannels,
          bitrate: 192000,
        });
        if (!ok || !ok.supported) return { buf: null, why: "this browser cannot encode AAC" };
      } catch (_) {
        return { buf: null, why: "this browser cannot encode AAC" };
      }
      return { buf: out, label };
    } catch (e) {
      return { buf: null, why: "could not decode the audio (" + String(e.message || e).slice(0, 50) + ")" };
    } finally {
      if (ac) { try { ac.close(); } catch (_) {} }
    }
  };
  if (state.audioMode === "file" && audioState.audioFileEl && audioState.audioFileEl.src) {
    return tryDecode(audioState.audioFileEl.src, audioState.audioFileName || "audio file", true);
  }
  if (state.audioMode === "mic" && !audioChOpt) {
    return { buf: null, why: "a live input cannot be rendered offline \u2014 use REC" };
  }
  const hasVid = (c) => c && SRC[c] && SRC[c].mode === "file" && !SRC[c].still && (SRC[c].objUrl || SRC[c].video.src);
  if (audioChOpt) {
    if (!hasVid(audioChOpt)) return { buf: null, why: "audio channel " + audioChOpt + " has no video file" };
    const S = SRC[audioChOpt];
    return tryDecode(S.objUrl || S.video.src, "channel " + audioChOpt, !!(S.video && S.video.loop));
  }
  if (hasVid("A")) {
    const S = SRC.A;
    const res = await tryDecode(S.objUrl || S.video.src, "the soundtrack of the clip on A", !!(S.video && S.video.loop));
    if (res.buf || !clockCh || clockCh === "A") return res;
  }
  if (hasVid(clockCh)) {
    const S = SRC[clockCh];
    return tryDecode(S.objUrl || S.video.src, "the soundtrack of the clip on " + clockCh, !!(S.video && S.video.loop));
  }
  return { buf: null, why: "nothing to take audio from" };
}

export function renderClipClock() {
  let best = null;
  for (const ch of CHANNELS) {
    const S = SRC[ch];
    if (!S || S.mode !== "file" || S.still) continue;
    const d = S.video.duration;
    if (!d || !isFinite(d)) continue;
    if (!best || d > best.dur) best = { ch, video: S.video, dur: d };
  }
  return best;
}

export function renderClock(opts) {
  opts = opts || {};
  const hasTake = perfRec.data.length > 0 && perfRec.len > 0;
  const clip = renderClipClock();
  if (hasTake && (opts.take || perfRec.mode === "play" || !clip) && opts.take !== false) {
    const r = opts.range || (perfRec.range && perfRec.loop ? perfRec.range : null);
    const a = r ? r[0] : 0, b = r ? r[1] : perfRec.len;
    return { take: true, start: a, dur: Math.max(1 / 30, b - a), video: null, ch: null };
  }
  return clip;
}

export async function offlineRender(opts) {
  opts = opts || {};
  const fail = (msg) => {
    hooks.toast(msg, true);
    if (opts.throwErrors) throw new Error(msg);
  };
  validateAutomateMap(opts.automate);
  if (opts.audioChannel) {
    const ac = String(opts.audioChannel).toUpperCase();
    if (CHANNELS.indexOf(ac) < 0) return fail("Unknown audio channel: " + opts.audioChannel);
    const AS = SRC[ac];
    if (!AS || AS.mode !== "file" || AS.still) return fail("Audio channel " + ac + " has no loaded video file");
  }
  let clock = renderClock(opts);
  if (clock && opts.duration > 0) clock = { ...clock, dur: +opts.duration };
  if (!clock) {
    const afe = audioState.audioFileEl;
    const d = opts.duration > 0 ? +opts.duration : (state.audioMode === "file" && afe && isFinite(afe.duration) && afe.duration > 0 ? afe.duration : 0);
    if (d > 0) clock = { ch: null, video: null, dur: d };
    else return fail("Offline render needs a clip with a timeline on one of the channels \u2014 use REC to capture a live or generated patch");
  }
  if (!("VideoEncoder" in window)) return fail("This browser has no WebCodecs \u2014 use Chrome");
  if (lastRenderUrl) { try { URL.revokeObjectURL(lastRenderUrl); } catch (_) {} lastRenderUrl = null; }

  const canvas = getCanvas();
  const fps = opts.fps > 0 ? +opts.fps : captureFps();
  const W = opts.width > 0 ? +opts.width : state.procW;
  const H = opts.height > 0 ? +opts.height : state.procH;
  state.offline = true;
  renderCancel = false;

  const candidates = [["avc1.640028", "avc"], ["avc1.42003e", "avc"], ["vp09.00.10.08", "vp9"]];
  let codec = null, mcodec = null;
  for (const [c, m] of candidates) {
    try {
      const s = await VideoEncoder.isConfigSupported({ codec: c, width: W, height: H, bitrate: bitrateFor(W, H, fps), framerate: fps });
      if (s.supported) { codec = c; mcodec = m; break; }
    } catch (_) {}
  }
  if (!codec) { state.offline = false; return fail("No supported video encoder found"); }

  const ov = document.getElementById("renderOv");
  const ovTxt = document.getElementById("renderTxt");
  const ovBar = document.getElementById("renderBar");
  if (ov) ov.style.display = "flex";

  const video = clock.video;
  const wasPlaying = {};
  for (const ch of CHANNELS) {
    const S = SRC[ch];
    wasPlaying[ch] = (S.mode === "file" && !S.still && S.video && !S.video.paused);
    try { S.video.pause(); } catch (_) {}
  }

  const SEEK_LIMIT_MS = 8000;
  const seekRaw = (v, to, wantMt) => new Promise((res) => {
    let mt = null;
    let rDone = !wantMt || typeof v.requestVideoFrameCallback !== "function";
    let sDone = false, vid = 0, rTimer = 0, sTimer = 0, late = false;
    const fin = () => { if (rDone && sDone) res({ late, mediaTime: mt }); };
    if (!rDone) {
      vid = v.requestVideoFrameCallback((_, md) => {
        if (!rDone) {
          rDone = true;
          clearTimeout(rTimer);
          mt = (md && isFinite(md.mediaTime)) ? md.mediaTime : null;
          fin();
        }
      });
      rTimer = setTimeout(() => {
        if (!rDone) {
          rDone = true;
          try { v.cancelVideoFrameCallback(vid); } catch (_) {}
          fin();
        }
      }, 200);
    }
    if (renderCancel || Math.abs(v.currentTime - to) < 1e-4) {
      sDone = true;
      rDone = true;
      clearTimeout(rTimer);
      if (vid) try { v.cancelVideoFrameCallback(vid); } catch (_) {}
      fin();
      return;
    }
    const h = (isLate) => {
      if (sDone) return;
      sDone = true;
      late = !!isLate;
      clearTimeout(sTimer);
      clearInterval(poll);
      v.removeEventListener("seeked", onSeek);
      fin();
    };
    const onSeek = () => h(false);
    v.addEventListener("seeked", onSeek);
    sTimer = setTimeout(() => h(true), SEEK_LIMIT_MS);
    const poll = setInterval(() => { if (renderCancel) h(false); }, 50);
    try { v.currentTime = to; } catch (_) { h(false); }
  });

  const startPts = {}, effDur = {}, maxSeek = {}, lastMt = {}, lockStats = {};
  for (const ch of CHANNELS) {
    const S = SRC[ch], v = S.video;
    if (S.mode !== "file" || S.still || !(v === video || (srcReady(ch) && v.duration && isFinite(v.duration)))) continue;
    const r0 = await seekRaw(v, 0.0001, true);
    const mt0 = (r0.mediaTime !== null) ? r0.mediaTime : v.currentTime;
    const sp = (isFinite(mt0) && mt0 > 0.005) ? mt0 : 0;
    startPts[ch] = sp;
    let dur = (sp > 0 && v.duration > sp + 0.01) ? (v.duration - sp) : v.duration;
    const ms = Math.max(0, v.duration - sp);
    if (sp > 0 && isFinite(v.duration) && v.duration > sp + 0.01) {
      const rEnd = await seekRaw(v, v.duration, true);
      if (rEnd.mediaTime !== null && Math.abs(rEnd.mediaTime - v.duration) < 0.002) dur += 1 / fps;
    }
    effDur[ch] = dur;
    maxSeek[ch] = ms;
    lastMt[ch] = mt0;
    lockStats[ch] = { frames: 0, mismatches: 0, firstBadFrame: -1, firstExpected: 0, firstGot: 0, startPts: +sp.toFixed(6), seekOverruns: 0 };
  }
  if (!(opts.duration > 0) && clock.ch && effDur[clock.ch]) clock = { ...clock, dur: effDur[clock.ch] };

  if (ovTxt) ovTxt.textContent = "PREPARING AUDIO\u2026";
  await new Promise((r) => setTimeout(r, 0));
  const AU = await decodeRenderAudio(
    clock.dur,
    clock.ch,
    opts.audioChannel ? String(opts.audioChannel).toUpperCase() : null,
    clock.take && perfRec.audio ? (perfRec.audio.offset || 0) + clock.start : 0
  );
  const aBuf = AU.buf;
  const takeWas = clock.take ? { loop: perfRec.loop, mode: perfRec.mode } : null;
  const nativeRandom = Math.random;
  const prevSyncSeed = getSyncSeed();
  const prevRuntimeSeed = getRuntimeSeed();
  const explicitSeed = opts.seed !== undefined && opts.seed !== null;
  const hasSeed = explicitSeed || prevSyncSeed !== null || Boolean(clock.take);
  const renderSeed = explicitSeed ? opts.seed : (prevSyncSeed !== null ? prevSyncSeed : 1);
  setSyncSeed(renderSeed);
  if (clock.take) {
    perfReleaseAll(true);
    perfRec.loop = false;
    perfRec.mode = "play";
  }
  if (hasSeed) {
    setRuntimeSeed(renderSeed);
    Math.random = createPrng(renderSeed);
  }

  const oldW = canvas.width, oldH = canvas.height;
  canvas.width = W;
  canvas.height = H;

  let fileHandle = null, fileStream = null;
  let enc = null, aenc = null, muxer = null;
  const parts = [];
  const savedAuto = [];
  const savedDiscrete = [];
  const savedFrameNo = state.frameNo;
  const suggested = "bendr-" + stamp() + ".mp4";

  try {
    if (!opts.skipPicker && !opts.returnBlob && window.showSaveFilePicker) {
      try {
        fileHandle = await window.showSaveFilePicker({
          suggestedName: suggested,
          types: [{ description: "MP4 video", accept: { "video/mp4": [".mp4"] } }],
        });
        fileStream = await fileHandle.createWritable();
      } catch (e) {
        if (e && e.name === "AbortError") return;
      }
    }
    const Mp4Muxer = window.Mp4Muxer;
    const target = fileStream
      ? new Mp4Muxer.FileSystemWritableFileStreamTarget(fileStream, { chunked: true })
      : new Mp4Muxer.StreamTarget({
          onData: (data, position) => { parts.push({ position, data: data.slice() }); },
          chunked: true,
        });
    muxer = new Mp4Muxer.Muxer({
      target,
      video: { codec: mcodec, width: W, height: H },
      ...(aBuf ? { audio: { codec: "aac", sampleRate: aBuf.sampleRate, numberOfChannels: aBuf.numberOfChannels } } : {}),
      fastStart: fileStream ? false : "in-memory",
    });
    let encErr = null;
    enc = new VideoEncoder({
      output: (chunk, meta) => { if (muxer) muxer.addVideoChunk(chunk, meta); },
      error: (e) => { console.error(e); encErr = e; hooks.toast("Encoder error: " + e.message, true); renderCancel = true; },
    });
    enc.configure({ codec, width: W, height: H, bitrate: bitrateFor(W, H, fps), framerate: fps });

    let aAt = 0, aFail = "";
    const A_BLOCK = 4096;
    if (aBuf) {
      try {
        aenc = new AudioEncoder({
          output: (chunk, meta) => { if (muxer) muxer.addAudioChunk(chunk, meta); },
          error: (e) => { console.error(e); aFail = e.message; },
        });
        aenc.configure({
          codec: "mp4a.40.2",
          sampleRate: aBuf.sampleRate,
          numberOfChannels: aBuf.numberOfChannels,
          bitrate: 192000,
        });
      } catch (e) {
        aenc = null;
        aFail = String(e.message || e);
      }
    }
    const planar = aBuf ? new Float32Array(A_BLOCK * aBuf.numberOfChannels) : null;
    function pumpAudio(uptoSec) {
      if (!aenc || aenc.state !== "configured") return;
      const sr = aBuf.sampleRate, chs = aBuf.numberOfChannels;
      const limit = Math.min(aBuf.length, Math.ceil(uptoSec * sr));
      while (aAt < limit) {
        const n = Math.min(A_BLOCK, aBuf.length - aAt);
        for (let c = 0; c < chs; c++) planar.set(aBuf.getChannelData(c).subarray(aAt, aAt + n), c * n);
        const ad = new AudioData({
          format: "f32-planar",
          sampleRate: sr,
          numberOfFrames: n,
          numberOfChannels: chs,
          timestamp: Math.round(aAt / sr * 1e6),
          data: planar.subarray(0, n * chs),
        });
        aenc.encode(ad);
        ad.close();
        aAt += n;
      }
    }
    function audioNote() {
      if (aenc && !aFail) return "with " + (AU.label || "audio");
      if (aFail) return "video only \u2014 the audio encoder failed (" + aFail.slice(0, 40) + ")";
      return "video only \u2014 " + (AU.why || "no audio");
    }

    const total = Math.max(1, Math.floor(clock.dur * fps));
    let seekOverruns = 0;
    const seekNote = () => (seekOverruns
      ? "  \u00b7  " + seekOverruns + " frame" + (seekOverruns === 1 ? "" : "s") + " captured before the seek finished"
      : "");

    const t0 = 1000;
    const rawAutoMap = opts && opts.automate;
    const autoMap = (rawAutoMap && isMusicalAutomate(rawAutoMap))
      ? compileMusicalAutomate(rawAutoMap, {
        fps,
        duration: clock.dur,
        discreteKeys: new Set(Object.keys(CLI_DISCRETE_SPECS)),
      }).compiled
      : rawAutoMap;
    const sortedAuto = {};
    const autoTargets = {};
    const sortedDiscrete = {};
    const discreteInit = {};
    const flushTimes = (autoMap && autoMap.__flush !== undefined) ? parseFlushEvents(autoMap.__flush) : [];
    let flushIdx = 0;
    let flushCount = 0;

    const resolveAutoTarget = (k) => {
      const ci = k.indexOf(":");
      if (ci >= 0) {
        const ch = k.slice(0, ci).toUpperCase(), id = k.slice(ci + 1);
        if (CHANNELS.indexOf(ch) >= 0 && state.chanBase[ch] && id in state.chanBase[ch]) return [state.chanBase[ch], id];
        return null;
      }
      if (k in state.mBase) return [state.mBase, k];
      if (state.chanBase.A && k in state.chanBase.A) return [state.chanBase.A, k];
      return null;
    };

    if (autoMap) {
      for (const k in autoMap) {
        if (k === "__flush") continue;
        const pts = autoMap[k];
        if (!Array.isArray(pts) || !pts.length) continue;
        if (Object.prototype.hasOwnProperty.call(CLI_DISCRETE_SPECS, k)) {
          sortedDiscrete[k] = pts.slice().sort((a, b) => a[0] - b[0]).map((pt) => [pt[0], parseDiscreteValue(k, pt[1], false)]);
          discreteInit[k] = getDiscreteSwitch(k);
          savedDiscrete.push({ key: k, val: discreteInit[k] });
          continue;
        }
        const tgt = resolveAutoTarget(k);
        if (!tgt) continue;
        sortedAuto[k] = pts.slice().sort((a, b) => a[0] - b[0]);
        autoTargets[k] = tgt;
        savedAuto.push([tgt[0], tgt[1], tgt[0][tgt[1]]]);
      }
    }

    const applyAuto = (t) => {
      for (const k in sortedAuto) {
        const pts = sortedAuto[k];
        let v = pts[pts.length - 1][1];
        if (t <= pts[0][0]) v = pts[0][1];
        else {
          for (let j = 1; j < pts.length; j++) {
            if (t <= pts[j][0]) {
              const a = (t - pts[j - 1][0]) / Math.max(1e-6, pts[j][0] - pts[j - 1][0]);
              v = pts[j - 1][1] + (pts[j][1] - pts[j - 1][1]) * a;
              break;
            }
          }
        }
        const tgt = autoTargets[k];
        const pdef = P[tgt[1]];
        tgt[0][tgt[1]] = pdef ? Math.max(pdef.min, Math.min(pdef.max, v)) : v;
      }
      for (const k in sortedDiscrete) {
        const pts = sortedDiscrete[k];
        let v = discreteInit[k];
        for (let j = 0; j < pts.length; j++) {
          if (t + 1e-6 >= pts[j][0]) v = pts[j][1];
          else break;
        }
        setDiscreteSwitch(k, v, false);
      }
      bumpParams();
    };

    state.frameNo = 0;
    const nudge = 0.25 / fps, tol = 0.65 / fps;
    const seekChannels = async (t, tTake, frameIdx) => {
      for (const ch of CHANNELS) {
        const S = SRC[ch], v = S.video;
        if (S.mode !== "file" || S.still) continue;
        if (v !== video && !(srcReady(ch) && v.duration && isFinite(v.duration))) continue;
        const d = effDur[ch] || v.duration, sp = startPts[ch] || 0;
        const want = clock.take ? perfVideoTime(ch, tTake) : null;
        let targetT = want !== null ? want : t, clampedHold = false;
        if (v.loop && d && isFinite(d)) {
          targetT = ((targetT % d) + d) % d;
          if (targetT > d - 1e-5) targetT = 0;
        } else if (d && isFinite(d) && targetT >= d - 1e-5) {
          clampedHold = true;
        }
        const ms = maxSeek[ch];
        const maxLocal = (ms && isFinite(ms)) ? ms : ((d && isFinite(d)) ? Math.max(0, d - 0.001) : (targetT + nudge));
        const localTo = Math.min(Math.max(0, targetT) + (clock.take ? 0 : nudge), maxLocal);
        const r = await seekRaw(v, sp + localTo, !clock.take);
        if (r.late) seekOverruns++;
        if (r.mediaTime !== null) lastMt[ch] = r.mediaTime;
        const st = lockStats[ch];
        if (st && frameIdx !== null && !clock.take) {
          st.frames++;
          if (r.late) st.seekOverruns++;
          const rawMt = (lastMt[ch] !== null) ? lastMt[ch] : v.currentTime;
          const presented = rawMt - sp;
          const expected = clampedHold ? Math.max(0, d - 1 / fps) : targetT;
          const bad = r.late || (clampedHold ? (presented < expected - tol) : (Math.abs(presented - expected) > tol));
          if (bad) {
            st.mismatches++;
            if (st.firstBadFrame < 0) {
              st.firstBadFrame = frameIdx;
              st.firstExpected = +expected.toFixed(4);
              st.firstGot = +presented.toFixed(4);
            }
          }
        }
      }
    };

    if (clock.take) {
      const pre = Math.max(0, Math.min(clock.start, opts.preroll || 0));
      engineReset();
      setSyncSeed(renderSeed);
      Math.random = createPrng(renderSeed);
      perfSeek(clock.start - pre);
      const nPre = Math.round(pre * fps);
      for (let i = 0; i < nPre && !renderCancel; i++) {
        const tt = clock.start - pre + i / fps;
        await seekChannels(tt, tt, null);
        renderFrame(t0 - pre + i / fps, 1 / fps);
      }
      if (!nPre) perfSeek(clock.start);
    } else if (opts.resetEngine || explicitSeed) {
      engineReset();
      setSyncSeed(renderSeed);
      if (hasSeed) {
        setRuntimeSeed(renderSeed);
        Math.random = createPrng(renderSeed);
      }
    }

    for (let i = 0; i < total && !renderCancel; i++) {
      const t = i / fps;
      applyAuto(t);
      let didFlush = false;
      while (flushIdx < flushTimes.length && t + 1e-6 >= flushTimes[flushIdx]) {
        didFlush = true;
        flushIdx++;
      }
      if (didFlush) {
        flushCutBoundary();
        flushCount++;
      }
      await seekChannels(t, clock.take ? clock.start + t : t, i);
      renderFrame(t0 + t, 1 / fps);
      if (opts.onFrame) { try { opts.onFrame(i, t, total); } catch (e) { console.error(e); } }
      const vf = new VideoFrame(canvas, { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
      enc.encode(vf, { keyFrame: i % (fps * 2) === 0 });
      vf.close();
      pumpAudio(t + 1);
      while (
        (enc.encodeQueueSize > 6 || (aenc && aenc.state === "configured" && aenc.encodeQueueSize > 30))
        && !renderCancel
      ) {
        await new Promise((r) => setTimeout(r, 5));
      }
      if (i % 3 === 0) {
        if (ovTxt) ovTxt.textContent = "RENDERING " + Math.round(i / total * 100) + "%  (" + i + "/" + total + " frames, " + codec.split(".")[0].toUpperCase() + ")";
        if (ovBar) ovBar.style.width = (i / total * 100) + "%";
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    lastOfflineStats = { frames: total, seekOverruns, flushes: flushCount, channels: lockStats };
    if (opts.strict && !renderCancel) {
      for (const ch of CHANNELS) {
        const st = lockStats[ch];
        if (st && st.mismatches > 0) {
          throw new Error(
            "Strict frame lock failed on channel " + ch + " at frame " + st.firstBadFrame
            + " (expected " + st.firstExpected + "s, got " + st.firstGot + "s, mismatches=" + st.mismatches + "/" + st.frames + ")"
          );
        }
      }
    }

    if (encErr) throw encErr;
    if (!renderCancel) {
      if (ovTxt) ovTxt.textContent = "FINALIZING\u2026";
      pumpAudio(clock.dur + 1);
      await enc.flush();
      if (aenc && aenc.state === "configured") await aenc.flush();
      muxer.finalize();
      if (fileStream) {
        await fileStream.close();
        hooks.toast("Rendered " + total + " frames \u2192 " + fileHandle.name + " " + audioNote() + seekNote());
      } else {
        parts.sort((a, b) => a.position - b.position);
        const blob = new Blob(parts.map((x) => x.data), { type: "video/mp4" });
        if (opts.returnBlob) {
          renderResult = blob;
        } else {
          lastRenderUrl = URL.createObjectURL(blob);
          dl(lastRenderUrl, suggested);
        }
        hooks.toast("Rendered " + total + " frames \u2192 MP4, " + (blob.size / 1048576).toFixed(1) + " MB " + audioNote() + seekNote());
      }
    } else {
      if (fileStream) { try { await fileStream.abort(); } catch (_) {} }
      hooks.toast("Render cancelled", true);
    }
  } catch (e) {
    console.error(e);
    if (fileStream) { try { await fileStream.abort(); } catch (_) {} }
    hooks.toast("Render failed: " + String((e && e.message) || e), true);
    if (opts.throwErrors) throw e;
  } finally {
    try { if (enc && enc.state !== "closed") enc.close(); } catch (_) {}
    try { if (aenc && aenc.state !== "closed") aenc.close(); } catch (_) {}
    parts.length = 0;
    for (const [obj, k, v] of savedAuto) obj[k] = v;
    for (const d of savedDiscrete) setDiscreteSwitch(d.key, d.val, false);
    if (savedDiscrete.length) {
      hooks.refreshToggles();
      hooks.refreshBusUI();
      hooks.refreshLayerUI();
    }
    if (savedAuto.length) bumpParams();
    state.frameNo = savedFrameNo;
    canvas.width = oldW;
    canvas.height = oldH;
    if (ov) ov.style.display = "none";
    state.offline = false;
    resetFrameClock();
    Math.random = nativeRandom;
    setSyncSeed(prevSyncSeed);
    setRuntimeSeed(prevRuntimeSeed);
    if (takeWas) {
      perfRec.loop = takeWas.loop;
      perfRec.mode = "off";
      refreshPerfUI();
    }
    for (const ch of CHANNELS) {
      const S = SRC[ch];
      if (wasPlaying[ch] && S.mode === "file" && !S.still) {
        try { S.video.play().catch(() => {}); } catch (_) {}
      }
    }
  }
  const out = renderResult;
  renderResult = null;
  return out;
}

export function initOfflineRender() {
  const btnCancel = document.getElementById("btnRenderCancel");
  if (btnCancel) btnCancel.onclick = () => { renderCancel = true; };
  const btnRender = document.getElementById("btnRender");
  if (btnRender) {
    btnRender.onclick = () => {
      offlineRender().catch((e) => {
        console.error(e);
        hooks.toast("Render failed: " + e.message, true);
        state.offline = false;
        const ov = document.getElementById("renderOv");
        if (ov) ov.style.display = "none";
      });
    };
  }
}

/* Frame-stepped raw render session for CLI 16-bit PNG / ProRes piping (shares seek-lock, take, automate, __flush, and PRNG). */
let rawSession = null;

export async function beginRawSession(opts = {}) {
  if (rawSession) endRawSession();
  validateAutomateMap(opts.automate);
  let clock = renderClock(opts);
  if (clock && opts.duration > 0) clock = { ...clock, dur: +opts.duration };
  if (!clock) {
    const afe = audioState.audioFileEl;
    const d = opts.duration > 0
      ? +opts.duration
      : (state.audioMode === "file" && afe && isFinite(afe.duration) && afe.duration > 0 ? afe.duration : 0);
    if (d > 0) clock = { ch: null, video: null, dur: d };
    else throw new Error("Raw render requires a positive duration or a loaded clip");
  }

  const canvas = getCanvas();
  const fps = opts.fps > 0 ? +opts.fps : captureFps();
  const W = opts.width > 0 ? +opts.width : state.procW;
  const H = opts.height > 0 ? +opts.height : state.procH;
  const oldW = canvas.width, oldH = canvas.height;
  const savedFrameNo = state.frameNo;
  const nativeRandom = Math.random;
  const prevSyncSeed = getSyncSeed();
  const prevRuntimeSeed = getRuntimeSeed();
  const takeWas = clock.take ? { loop: perfRec.loop, mode: perfRec.mode } : null;
  const wasPlaying = {};
  const savedAuto = [], savedDiscrete = [];

  const rollback = () => {
    for (const [obj, k, v] of savedAuto) obj[k] = v;
    for (const d of savedDiscrete) setDiscreteSwitch(d.key, d.val, false);
    if (savedDiscrete.length) {
      hooks.refreshToggles();
      hooks.refreshBusUI();
      hooks.refreshLayerUI();
    }
    if (savedAuto.length) bumpParams();
    state.frameNo = savedFrameNo;
    if (canvas) { canvas.width = oldW; canvas.height = oldH; }
    state.offline = false;
    resetFrameClock();
    Math.random = nativeRandom;
    setSyncSeed(prevSyncSeed);
    setRuntimeSeed(prevRuntimeSeed);
    if (takeWas) {
      perfRec.loop = takeWas.loop;
      perfRec.mode = "off";
      refreshPerfUI();
    }
    for (const ch of CHANNELS) {
      const S = SRC[ch];
      if (wasPlaying[ch] && S.mode === "file" && !S.still) {
        try { S.video.play().catch(() => {}); } catch (_) {}
      }
    }
  };

  try {
    state.offline = true;
    canvas.width = W;
    canvas.height = H;

    for (const ch of CHANNELS) {
      const S = SRC[ch];
      wasPlaying[ch] = (S.mode === "file" && !S.still && S.video && !S.video.paused);
      try { S.video.pause(); } catch (_) {}
    }

    const seekRaw = (v, to, wantMt) => new Promise((res) => {
      let mt = null;
      let rDone = !wantMt || typeof v.requestVideoFrameCallback !== "function";
      let sDone = false, vid = 0, rTimer = 0, sTimer = 0, late = false;
      const fin = () => { if (rDone && sDone) res({ late, mediaTime: mt }); };
      if (!rDone) {
        vid = v.requestVideoFrameCallback((_, md) => {
          if (!rDone) {
            rDone = true; clearTimeout(rTimer);
            mt = (md && isFinite(md.mediaTime)) ? md.mediaTime : null;
            fin();
          }
        });
        rTimer = setTimeout(() => {
          if (!rDone) {
            rDone = true;
            try { v.cancelVideoFrameCallback(vid); } catch (_) {}
            fin();
          }
        }, 200);
      }
      if (Math.abs(v.currentTime - to) < 1e-4) {
        sDone = true; rDone = true; clearTimeout(rTimer);
        if (vid) try { v.cancelVideoFrameCallback(vid); } catch (_) {}
        fin(); return;
      }
      const h = (isLate) => {
        if (sDone) return;
        sDone = true; late = !!isLate; clearTimeout(sTimer);
        v.removeEventListener("seeked", onSeek); fin();
      };
      const onSeek = () => h(false);
      v.addEventListener("seeked", onSeek);
      sTimer = setTimeout(() => h(true), 8000);
      try { v.currentTime = to; } catch (_) { h(false); }
    });

    const startPts = {}, effDur = {}, maxSeek = {}, lastMt = {}, lockStats = {};
    for (const ch of CHANNELS) {
      const S = SRC[ch], v = S.video;
      if (S.mode !== "file" || S.still || !(v === clock.video || (srcReady(ch) && v.duration && isFinite(v.duration)))) continue;
      const r0 = await seekRaw(v, 0.0001, true);
      const mt0 = (r0.mediaTime !== null) ? r0.mediaTime : v.currentTime;
      const sp = (isFinite(mt0) && mt0 > 0.005) ? mt0 : 0;
      startPts[ch] = sp;
      let dur = (sp > 0 && v.duration > sp + 0.01) ? (v.duration - sp) : v.duration;
      const ms = Math.max(0, v.duration - sp);
      if (sp > 0 && isFinite(v.duration) && v.duration > sp + 0.01) {
        const rEnd = await seekRaw(v, v.duration, true);
        if (rEnd.mediaTime !== null && Math.abs(rEnd.mediaTime - v.duration) < 0.002) dur += 1 / fps;
      }
      effDur[ch] = dur; maxSeek[ch] = ms; lastMt[ch] = mt0;
      lockStats[ch] = { frames: 0, mismatches: 0, firstBadFrame: -1, firstExpected: 0, firstGot: 0, startPts: +sp.toFixed(6), seekOverruns: 0 };
    }
    if (!(opts.duration > 0) && clock.ch && effDur[clock.ch]) clock = { ...clock, dur: effDur[clock.ch] };
    const total = Math.max(1, Math.floor(clock.dur * fps));

    const explicitSeed = opts.seed !== undefined && opts.seed !== null;
    const hasSeed = explicitSeed || prevSyncSeed !== null || Boolean(clock.take);
    const renderSeed = explicitSeed ? opts.seed : (prevSyncSeed !== null ? prevSyncSeed : 1);
    setSyncSeed(renderSeed);
    if (clock.take) {
      perfReleaseAll(true);
      perfRec.loop = false;
      perfRec.mode = "play";
    }
    if (hasSeed) {
      setRuntimeSeed(renderSeed);
      Math.random = createPrng(renderSeed);
    }

    let autoMap = opts.automate;
    if (autoMap && isMusicalAutomate(autoMap)) {
      autoMap = compileMusicalAutomate(autoMap, {
        fps,
        duration: clock.dur,
        discreteKeys: new Set(Object.keys(CLI_DISCRETE_SPECS)),
      }).compiled;
    }
    const sortedAuto = {}, autoTargets = {}, autoTargetDesc = {}, sortedDiscrete = {}, discreteInit = {};
    const flushTimes = (autoMap && autoMap.__flush !== undefined) ? parseFlushEvents(autoMap.__flush) : [];
    if (autoMap) {
      for (const k in autoMap) {
        if (k === "__flush") continue;
        const pts = autoMap[k];
        if (!Array.isArray(pts) || !pts.length) continue;
        if (Object.prototype.hasOwnProperty.call(CLI_DISCRETE_SPECS, k)) {
          sortedDiscrete[k] = pts.slice().sort((a, b) => a[0] - b[0]).map((pt) => [pt[0], parseDiscreteValue(k, pt[1], false)]);
          discreteInit[k] = getDiscreteSwitch(k);
          savedDiscrete.push({ key: k, val: discreteInit[k] });
          continue;
        }
        const ci = k.indexOf(":");
        let tgt = null;
        let desc = null;
        if (ci >= 0) {
          const ch = k.slice(0, ci).toUpperCase(), id = k.slice(ci + 1);
          if (CHANNELS.indexOf(ch) >= 0 && state.chanBase[ch] && id in state.chanBase[ch]) {
            tgt = [state.chanBase[ch], id];
            desc = { ch, id };
          }
        } else if (k in state.mBase) {
          tgt = [state.mBase, k];
          desc = { ch: "M", id: k };
        } else if (state.chanBase.A && k in state.chanBase.A) {
          tgt = [state.chanBase.A, k];
          desc = { ch: "A", id: k };
        }
        if (!tgt) continue;
        sortedAuto[k] = pts.slice().sort((a, b) => a[0] - b[0]);
        autoTargets[k] = tgt;
        autoTargetDesc[k] = desc;
        savedAuto.push([tgt[0], tgt[1], tgt[0][tgt[1]]]);
      }
    }

    const rawSh = opts.shutter || null;
    if (rawSh && rawSh.pxPerSample !== undefined && (!Number.isFinite(Number(rawSh.pxPerSample)) || Number(rawSh.pxPerSample) <= 0)) {
      throw new Error(`Invalid shutter.pxPerSample: ${rawSh.pxPerSample}`);
    }
    if (rawSh && rawSh.angleDeg !== undefined && (!Number.isFinite(Number(rawSh.angleDeg)) || Number(rawSh.angleDeg) < 0)) {
      throw new Error(`Invalid shutter.angleDeg: ${rawSh.angleDeg}`);
    }
    if (rawSh && rawSh.sweepDeg !== undefined && (!Number.isFinite(Number(rawSh.sweepDeg)) || Number(rawSh.sweepDeg) < 0)) {
      throw new Error(`Invalid shutter.sweepDeg: ${rawSh.sweepDeg}`);
    }
    if (rawSh && rawSh.subframes !== undefined && (!Number.isInteger(Number(rawSh.subframes)) || Number(rawSh.subframes) < 0)) {
      throw new Error(`Invalid shutter.subframes: ${rawSh.subframes}`);
    }
    const shAngle = rawSh && rawSh.angleDeg !== undefined ? Number(rawSh.angleDeg) : 0;
    const shSweep = rawSh && rawSh.sweepDeg !== undefined ? Number(rawSh.sweepDeg) : 0;
    const shSub = rawSh && rawSh.subframes !== undefined ? Number(rawSh.subframes) : 0;
    const shPps = rawSh && rawSh.pxPerSample !== undefined ? Number(rawSh.pxPerSample) : DEFAULT_PX_PER_SAMPLE;
    const shNMin = rawSh && rawSh.nMin !== undefined ? Math.trunc(Number(rawSh.nMin)) : DEFAULT_SHUTTER_N_MIN;
    const shNMax = rawSh && rawSh.nMax !== undefined ? Math.trunc(Number(rawSh.nMax)) : DEFAULT_SHUTTER_N_MAX;
    if (!Number.isInteger(shNMin) || shNMin < 1 || !Number.isInteger(shNMax) || shNMax < shNMin) {
      throw new Error(`Invalid shutter nMin/nMax: ${shNMin}, ${shNMax}`);
    }
    const shRamp = rawSh && Array.isArray(rawSh.ramp) && rawSh.ramp.length === 2
      ? [Math.trunc(Number(rawSh.ramp[0])), Math.trunc(Number(rawSh.ramp[1]))]
      : null;
    const shEnabled = Boolean(rawSh && (shAngle > 0 || shSweep > 0));
    const shutter = {
      enabled: shEnabled,
      angleDeg: shAngle,
      sweepDeg: shSweep,
      subframes: shSub,
      pxPerSample: shPps,
      nMin: shNMin,
      nMax: shNMax,
      ramp: shRamp,
      strict: Boolean(rawSh && rawSh.strict),
      extraLayers: (rawSh && Array.isArray(rawSh.extraLayers)) ? rawSh.extraLayers : [],
    };
    const shutterStats = {
      enabled: shEnabled,
      frames: 0,
      minN: Infinity,
      maxN: 0,
      sumN: 0,
      maxMotionPx: 0,
      exceededFrames: 0,
      log: [],
    };

    const s = {
      clock, fps, W, H, total, t0: 1000, strict: !!opts.strict,
      oldW, oldH, wasPlaying, nativeRandom, prevSyncSeed, savedFrameNo, takeWas, rollback,
      sortedAuto, autoTargets, autoTargetDesc, sortedDiscrete, discreteInit, savedAuto, savedDiscrete,
      flushTimes, flushIdx: 0, flushCount: 0, seekOverruns: 0,
      startPts, effDur, maxSeek, lastMt, lockStats, seekRaw,
      shutter, shutterStats,
    };

    const seekChannels = async (t, tTake, frameIdx) => {
      const nudge = 0.25 / s.fps, tol = 0.65 / s.fps;
      for (const ch of CHANNELS) {
        const S = SRC[ch], v = S.video;
        if (S.mode !== "file" || S.still) continue;
        if (v !== s.clock.video && !(srcReady(ch) && v.duration && isFinite(v.duration))) continue;
        const d = s.effDur[ch] || v.duration, sp = s.startPts[ch] || 0;
        const want = s.clock.take ? perfVideoTime(ch, tTake) : null;
        let targetT = want !== null ? want : t, clampedHold = false;
        if (v.loop && d && isFinite(d)) {
          targetT = ((targetT % d) + d) % d;
          if (targetT > d - 1e-5) targetT = 0;
        } else if (d && isFinite(d) && targetT >= d - 1e-5) {
          clampedHold = true;
        }
        const ms = s.maxSeek[ch];
        const maxLocal = (ms && isFinite(ms)) ? ms : ((d && isFinite(d)) ? Math.max(0, d - 0.001) : (targetT + nudge));
        const localTo = Math.min(Math.max(0, targetT) + (s.clock.take ? 0 : nudge), maxLocal);
        const r = await s.seekRaw(v, sp + localTo, !s.clock.take);
        if (r.late) s.seekOverruns++;
        if (r.mediaTime !== null) s.lastMt[ch] = r.mediaTime;
        const st = s.lockStats[ch];
        if (st && frameIdx !== null && !s.clock.take) {
          st.frames++;
          if (r.late) st.seekOverruns++;
          const rawMt = (s.lastMt[ch] !== null) ? s.lastMt[ch] : v.currentTime;
          const presented = rawMt - sp;
          const expected = clampedHold ? Math.max(0, d - 1 / s.fps) : targetT;
          const bad = r.late || (clampedHold ? (presented < expected - tol) : (Math.abs(presented - expected) > tol));
          if (bad) {
            st.mismatches++;
            if (st.firstBadFrame < 0) {
              st.firstBadFrame = frameIdx;
              st.firstExpected = +expected.toFixed(4);
              st.firstGot = +presented.toFixed(4);
            }
          }
        }
      }
    };
    s.seekChannels = seekChannels;

    state.frameNo = 0;
    if (clock.take) {
      const pre = Math.max(0, Math.min(clock.start, opts.preroll || 0));
      engineReset();
      setSyncSeed(renderSeed);
      Math.random = createPrng(renderSeed);
      perfSeek(clock.start - pre);
      const nPre = Math.round(pre * fps);
      for (let i = 0; i < nPre; i++) {
        const tt = clock.start - pre + i / fps;
        await seekChannels(tt, tt, null);
        renderFrame(s.t0 - pre + i / fps, 1 / fps);
      }
      if (!nPre) perfSeek(clock.start);
    } else if (opts.resetEngine || explicitSeed) {
      engineReset();
      setSyncSeed(renderSeed);
      if (hasSeed) {
        setRuntimeSeed(renderSeed);
        Math.random = createPrng(renderSeed);
      }
    }

    rawSession = s;
    return { total, width: W, height: H, fps };
  } catch (e) {
    rollback();
    throw e;
  }
}

function evalCurveAt(pts, tSec) {
  if (tSec <= pts[0][0]) return pts[0][1];
  for (let j = 1; j < pts.length; j++) {
    if (tSec <= pts[j][0]) {
      const a = (tSec - pts[j - 1][0]) / Math.max(1e-6, pts[j][0] - pts[j - 1][0]);
      return pts[j - 1][1] + (pts[j][1] - pts[j - 1][1]) * a;
    }
  }
  return pts[pts.length - 1][1];
}

function evalAutoSnapshotAt(s, tSec) {
  const chanBase = {};
  for (const ch of CHANNELS) chanBase[ch] = { ...state.chanBase[ch] };
  const snap = {
    multiView: Boolean(state.multiView),
    mBase: { ...state.mBase },
    chanBase,
    switches: {
      ...state.switches,
      busSrc: { b1: [...state.switches.busSrc.b1], b2: [...state.switches.busSrc.b2] },
      laySrc: [...state.switches.laySrc],
    },
  };
  for (const k in s.sortedAuto) {
    const v = evalCurveAt(s.sortedAuto[k], tSec);
    const desc = s.autoTargetDesc[k];
    const pdef = P[desc.id];
    const clamped = pdef ? Math.max(pdef.min, Math.min(pdef.max, v)) : v;
    if (desc.ch === "M") snap.mBase[desc.id] = clamped;
    else snap.chanBase[desc.ch][desc.id] = clamped;
  }
  for (const k in s.sortedDiscrete) {
    const pts = s.sortedDiscrete[k];
    let v = s.discreteInit[k];
    for (let j = 0; j < pts.length; j++) {
      if (tSec + 1e-6 >= pts[j][0]) v = pts[j][1];
      else break;
    }
    if (k === "busSrc1A") snap.switches.busSrc.b1[0] = v;
    else if (k === "busSrc1B") snap.switches.busSrc.b1[1] = v;
    else if (k === "busSrc2A") snap.switches.busSrc.b2[0] = v;
    else if (k === "busSrc2B") snap.switches.busSrc.b2[1] = v;
    else if (k === "laySrc1") snap.switches.laySrc[0] = v;
    else if (k === "laySrc2") snap.switches.laySrc[1] = v;
    else if (k === "laySrc3") snap.switches.laySrc[2] = v;
    else if (k === "laySrc4") snap.switches.laySrc[3] = v;
    else snap.switches[k] = v;
  }
  return snap;
}

function applyAutoAt(s, tSec) {
  for (const k in s.sortedAuto) {
    const v = evalCurveAt(s.sortedAuto[k], tSec);
    const tgt = s.autoTargets[k];
    const pdef = P[tgt[1]];
    tgt[0][tgt[1]] = pdef ? Math.max(pdef.min, Math.min(pdef.max, v)) : v;
  }
  for (const k in s.sortedDiscrete) {
    const pts = s.sortedDiscrete[k];
    let v = s.discreteInit[k];
    for (let j = 0; j < pts.length; j++) {
      if (tSec + 1e-6 >= pts[j][0]) v = pts[j][1];
      else break;
    }
    setDiscreteSwitch(k, v, false);
  }
  bumpParams();
}

export async function stepRawSession(i, preRenderFn = null) {
  const s = rawSession;
  if (!s) throw new Error("No active raw render session");
  const t = i / s.fps;
  applyAutoAt(s, t);

  let didFlush = false;
  while (s.flushIdx < s.flushTimes.length && t + 1e-6 >= s.flushTimes[s.flushIdx]) {
    didFlush = true;
    s.flushIdx++;
  }
  if (didFlush) {
    flushCutBoundary();
    s.flushCount++;
  }
  if (typeof preRenderFn === "function") await preRenderFn(i, didFlush);

  await s.seekChannels(t, s.clock.take ? s.clock.start + t : t, i);

  const sh = s.shutter;
  if (!sh || !sh.enabled) {
    renderFrame(s.t0 + t, 1 / s.fps);
    return { frame: i, t };
  }

  const effAngle = sh.ramp
    ? computePanShutterAngle(i, sh.ramp[0], sh.ramp[1], sh.angleDeg)
    : sh.angleDeg;
  const spanDeg = effAngle + sh.sweepDeg;
  let n = 1;
  let maxMotionPx = 0;
  let dominantLayer = null;
  let exceeded = false;

  if (spanDeg > 0) {
    const tOpen = (spanDeg / 360.0) / s.fps;
    const sourceFeeds = {};
    for (const ch of CHANNELS) {
      if (SRC[ch] && SRC[ch].mode === "feed") sourceFeeds[ch] = SRC[ch].feed || "PGM";
    }
    const motion = measureMultiLayerMotionPx({
      width: s.W,
      height: s.H,
      dt: tOpen,
      snapT0: evalAutoSnapshotAt(s, didFlush ? t : (t - 0.5 * tOpen)),
      snapT1: evalAutoSnapshotAt(s, t + 0.5 * tOpen),
      extraLayers: sh.extraLayers,
      sourceFeeds,
    });
    maxMotionPx = motion.maxMotionPx;
    dominantLayer = motion.dominantLayer;
    const effNMax = sh.subframes > 0 ? sh.subframes : sh.nMax;
    const effNMin = sh.subframes > 0 ? Math.min(sh.nMin, sh.subframes) : sh.nMin;
    const guard = evaluateMotionGuard({
      maxMotionPx,
      pxPerSample: sh.pxPerSample,
      nMin: effNMin,
      nMax: effNMax,
      failClosed: sh.strict,
    });
    exceeded = guard.exceeded;
    n = sh.subframes > 0 ? sh.subframes : guard.n;
  }

  if (spanDeg <= 0 || n <= 1) {
    renderFrame(s.t0 + t, 1 / s.fps);
  } else {
    const times = sampleTimes(t, s.fps, spanDeg, n);
    const weights = sh.sweepDeg > 0 ? rowWeights(n, s.H, effAngle, sh.sweepDeg) : null;
    renderShutterFrame(t, 1 / s.fps, {
      n,
      times,
      shaderTimeOffset: s.t0,
      weights,
      onSubframe: (_k, tk) => applyAutoAt(s, didFlush ? Math.max(t, tk) : tk),
      onRestoreCenter: (tc) => applyAutoAt(s, tc),
    });
  }

  const st = s.shutterStats;
  st.frames++;
  if (n < st.minN) st.minN = n;
  if (n > st.maxN) st.maxN = n;
  st.sumN += n;
  if (maxMotionPx > st.maxMotionPx) st.maxMotionPx = maxMotionPx;
  if (exceeded) st.exceededFrames++;
  st.log.push({
    frame: i,
    angleDeg: +effAngle.toFixed(4),
    sweepDeg: sh.sweepDeg,
    n,
    maxMotionPx: +maxMotionPx.toFixed(3),
    dominantLayer,
    exceeded,
  });
  return { frame: i, t, n, angleDeg: effAngle, maxMotionPx };
}

export function endRawSession() {
  const s = rawSession;
  if (!s) return { ...lastOfflineStats, strictError: null };
  rawSession = null;
  const shSummary = s.shutterStats && s.shutterStats.enabled ? {
    frames: s.shutterStats.frames,
    minN: s.shutterStats.frames ? s.shutterStats.minN : 0,
    maxN: s.shutterStats.maxN,
    meanN: s.shutterStats.frames ? +(s.shutterStats.sumN / s.shutterStats.frames).toFixed(3) : 0,
    maxMotionPx: +s.shutterStats.maxMotionPx.toFixed(3),
    exceededFrames: s.shutterStats.exceededFrames,
    log: s.shutterStats.log,
  } : null;
  lastOfflineStats = {
    frames: s.total,
    seekOverruns: s.seekOverruns,
    flushes: s.flushCount,
    channels: s.lockStats,
    shutter: shSummary,
  };
  let strictError = null;
  if (s.strict) {
    for (const ch of CHANNELS) {
      const st = s.lockStats[ch];
      if (st && st.mismatches > 0) {
        strictError =
          "Strict frame lock failed on channel " + ch + " at frame " + st.firstBadFrame
          + " (expected " + st.firstExpected + "s, got " + st.firstGot + "s, mismatches=" + st.mismatches + "/" + st.frames + ")";
        break;
      }
    }
  }
  s.rollback();
  return { ...lastOfflineStats, strictError };
}
