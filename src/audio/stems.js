/* Synchronized multi-stem WebAudio playback and per-stem envelope modulation. */
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { audioState, ensureAudioCtx, wireTaps } from "./engine.js";

export const STEM_MAX = 8;

export const stemsState = {
  stems: [],
  stemSeq: 0,
  stemBus: null,
  stemLoop: true,
  stemPlaying: false,
  stemStartAt: 0,
  stemStartOff: 0,
  stemDur: 0,
  stemResp: 0.5,
  refreshStemUI: () => {},
  buildStemList: () => {},
  paintStemMeters: () => {},
  buildModPage: () => {},
};

export function stemById(id) {
  return stemsState.stems.find((s) => s.id === id);
}

export function stemBytes() {
  let n = 0;
  for (const s of stemsState.stems) if (s.buf) n += s.buf.length * s.buf.numberOfChannels * 4;
  return n;
}

export function ensureStemBus() {
  ensureAudioCtx();
  if (!stemsState.stemBus) {
    stemsState.stemBus = audioState.audioCtx.createGain();
    stemsState.stemBus.connect(audioState.audioCtx.destination);
    if (audioState.recDest) stemsState.stemBus.connect(audioState.recDest);
  }
  return stemsState.stemBus;
}

export function mkStemNodes(s) {
  ensureStemBus();
  s.lv = audioState.audioCtx.createGain();
  s.lv.gain.value = s.level;
  s.lv.connect(stemsState.stemBus);
  s.an = audioState.audioCtx.createAnalyser();
  s.an.fftSize = 1024;
  s.an.smoothingTimeConstant = 0.3;
  s.data = new Uint8Array(s.an.fftSize);
}

export function wireStems() {
  ensureStemBus();
  try { stemsState.stemBus.disconnect(audioState.analyser); } catch (_) {}
  try { stemsState.stemBus.connect(audioState.analyser); } catch (_) {}
  wireTaps();
}

export function stemsStopSources() {
  for (const s of stemsState.stems) {
    if (s.src) {
      try { s.src.onended = null; s.src.stop(); } catch (_) {}
      try { s.src.disconnect(); } catch (_) {}
      s.src = null;
    }
  }
}

export function stemsPos() {
  if (!stemsState.stemDur) return 0;
  if (!stemsState.stemPlaying) return stemsState.stemStartOff;
  const t = stemsState.stemStartOff + Math.max(0, audioState.audioCtx.currentTime - stemsState.stemStartAt);
  return stemsState.stemLoop ? (t % stemsState.stemDur) : Math.min(t, stemsState.stemDur);
}

export function stemsPlay(from) {
  const live = stemsState.stems.filter((s) => s.buf);
  if (!live.length) return;
  ensureAudioCtx();
  if (audioState.audioCtx.state === "suspended") audioState.audioCtx.resume();
  stemsStopSources();
  const off = Math.max(0, Math.min(Math.max(0, stemsState.stemDur - 0.01), from === undefined ? stemsPos() : from));
  const when = audioState.audioCtx.currentTime + 0.12;
  for (const s of live) {
    const src = audioState.audioCtx.createBufferSource();
    src.buffer = s.buf;
    src.loop = stemsState.stemLoop;
    src.connect(s.lv);
    src.connect(s.an);
    const o = Math.min(off, Math.max(0, s.buf.duration - 0.01));
    try { src.start(when, o); } catch (_) { continue; }
    s.src = src;
  }
  stemsState.stemStartAt = when;
  stemsState.stemStartOff = off;
  stemsState.stemPlaying = true;
  stemsState.refreshStemUI();
}

export function stemsStop() {
  const p = stemsPos();
  stemsStopSources();
  stemsState.stemStartOff = p;
  stemsState.stemPlaying = false;
  const mod = hooks.getMod();
  for (const s of stemsState.stems) {
    s.val = 0;
    if (mod) mod.modVal[s.id] = 0;
  }
  stemsState.refreshStemUI();
}

export function stemsRewind() {
  stemsState.stemStartOff = 0;
  if (stemsState.stemPlaying) stemsPlay(0);
  else stemsState.refreshStemUI();
}

export function stemDrop(id) {
  const i = stemsState.stems.findIndex((s) => s.id === id);
  if (i < 0) return;
  const s = stemsState.stems[i];
  if (s.src) { try { s.src.stop(); } catch (_) {} try { s.src.disconnect(); } catch (_) {} }
  try { s.lv && s.lv.disconnect(); } catch (_) {}
  try { s.an && s.an.disconnect(); } catch (_) {}
  s.buf = null;
  stemsState.stems.splice(i, 1);
  const mod = hooks.getMod();
  if (mod) {
    delete mod.modVal[s.id];
    mod.routes = mod.routes.filter((r) => r.src !== s.id);
  }
  stemsState.stemDur = stemsState.stems.reduce((a, x) => Math.max(a, x.buf ? x.buf.duration : 0), 0);
  hooks.rebuildMODSRC();
  hooks.renderRoutes();
  stemsState.buildStemList();
  stemsState.refreshStemUI();
}

export function stemsClear() {
  stemsStopSources();
  for (const s of stemsState.stems.slice()) stemDrop(s.id);
  stemsState.stemPlaying = false;
  stemsState.stemStartOff = 0;
  stemsState.stemDur = 0;
}

export async function addStemFiles(list) {
  const ok = /\.(wav|mp3|m4a|aac|flac|ogg|oga|opus|aif|aiff|weba|webm)$/i;
  const files = [...list].filter((f) => (f.type && f.type.indexOf("audio") === 0) || ok.test(f.name));
  if (!files.length) { hooks.toast("Nothing there this browser can decode as audio", true); return; }
  ensureAudioCtx();
  const room = STEM_MAX - stemsState.stems.filter((x) => x.buf).length;
  if (room <= 0) { hooks.toast(STEM_MAX + " stems is the limit \u2014 drop one first", true); return; }
  const take = files.slice(0, room);
  if (files.length > room) hooks.toast("Room for " + room + " more, so " + (files.length - room) + " were left out", true);
  const wasPlaying = stemsState.stemPlaying;
  let added = 0;
  for (const f of take) {
    try {
      const buf = await audioState.audioCtx.decodeAudioData(await f.arrayBuffer());
      const slot = stemsState.stems.find((x) => x.missing && !x.buf);
      const s = slot || {
        id: "stem" + (++stemsState.stemSeq), level: 1,
        val: 0, raw: 0, peak: 0.05, avg: 0.02, hit: 0,
        src: null, lv: null, an: null, data: null,
      };
      s.buf = buf;
      s.missing = false;
      if (!slot) { s.name = f.name.replace(/\.[^.]+$/, "").slice(0, 24); stemsState.stems.push(s); }
      mkStemNodes(s);
      added++;
    } catch (_) {
      hooks.toast("Could not decode " + f.name, true);
    }
  }
  if (!added) return;
  stemsState.stemDur = stemsState.stems.reduce((a, x) => Math.max(a, x.buf ? x.buf.duration : 0), 0);
  const lens = stemsState.stems.filter((x) => x.buf).map((x) => x.buf.duration);
  const spread = Math.max(...lens) - Math.min(...lens);
  hooks.rebuildMODSRC();
  stemsState.buildStemList();
  stemsState.refreshStemUI();
  stemsState.buildModPage();
  hooks.renderRoutes();
  state.audioMode = "stems";
  const a = document.getElementById("selAudio");
  if (a) a.value = "stems";
  const b = document.getElementById("selAudioSrc");
  if (b) b.value = "stems";
  wireStems();
  stemsPlay(wasPlaying ? stemsPos() : 0);
  hooks.toast(
    added + (added === 1 ? " stem loaded" : " stems loaded") +
    (spread > 0.25 ? " \u2014 they are not all the same length, so they will part at the loop" : "")
  );
}

export function updateStems(dt) {
  const sp = 4 + stemsState.stemResp * 36;
  const mod = hooks.getMod();
  for (const s of stemsState.stems) {
    if (!s.an || !stemsState.stemPlaying || !s.buf) {
      s.val += (0 - s.val) * Math.min(1, dt * 10);
      s.hit = 0;
      if (mod) mod.modVal[s.id] = s.val;
      continue;
    }
    s.an.getByteTimeDomainData(s.data);
    let sum = 0;
    for (let i = 0; i < s.data.length; i++) {
      const v = (s.data[i] - 128) / 128;
      sum += v * v;
    }
    const raw = Math.sqrt(sum / s.data.length);
    s.raw = raw;
    s.peak = Math.max(s.peak * (1 - dt * 0.08), raw, 0.05);
    s.val += (Math.min(1.5, raw / s.peak) - s.val) * Math.min(1, dt * sp);
    s.hit = raw > Math.max(0.05, s.avg * 1.7) ? 1 : 0;
    s.avg = s.avg * 0.92 + raw * 0.08;
    if (mod) mod.modVal[s.id] = s.val;
  }
  if (stemsState.stems.length) stemsState.paintStemMeters();
}

export function initStems() {
  audioState.getStemBus = () => stemsState.stemBus;
  audioState.wireStems = wireStems;
  audioState.getStems = () => stemsState.stems;
  audioState.isStemPlaying = () => stemsState.stemPlaying;
  audioState.stemsPlay = stemsPlay;
  audioState.stemsStop = stemsStop;
  audioState.updateStems = updateStems;
  audioState.refreshStemUI = () => stemsState.refreshStemUI();
}
