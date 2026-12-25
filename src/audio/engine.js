/* WebAudio context, FFT band analysis, multi-channel input taps, mic and audio file sources. */
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";

export const AUD_BANDS = [
  ["KICK", 30, 120],
  ["SNARE", 150, 400],
  ["TOM", 80, 300],
  ["HAT", 6000, 14000],
  ["BASS", 30, 150],
  ["LOW MID", 200, 800],
  ["MID", 300, 2200],
  ["HIGH MID", 2000, 5000],
  ["PRESENCE", 4000, 11000],
  ["AIR", 10000, 16000],
  ["FULL RANGE", 20, 16000],
];
export const AUD_MAX = 16;

export const audioCfg = {
  bass: { lo: 30, hi: 150, gain: 1 },
  mid: { lo: 300, hi: 2200, gain: 1 },
  high: { lo: 4000, hi: 11000, gain: 1 },
  response: 0.5,
};

export const audioBands = {
  bass: 0, mid: 0, high: 0,
  peak: { bass: 0.01, mid: 0.01, high: 0.01 },
};

export const audioState = {
  audioCtx: null,
  analyser: null,
  srcNode: null,
  micNode: null,
  micStream: null,
  outGainNode: null,
  recDest: null,
  audioTaps: [],
  audTapSeq: 0,
  audNodes: {},
  audioDeviceId: "",
  audioChannel: -1,
  micSplitter: null,
  tapSplitter: null,
  tapSrcNode: null,
  audInChannels: 2,
  audioFileEl: null,
  audioFileNode: null,
  audioFileGain: null,
  audioFileName: "",
  refreshAudioFileUI: () => {},
  refreshAudioDeviceUI: () => {},
  buildAudTapList: () => {},
  getStemBus: () => null,
  wireStems: () => {},
  getStems: () => [],
  isStemPlaying: () => false,
  stemsPlay: () => {},
  stemsStop: () => {},
  updateStems: () => {},
  refreshStemUI: () => {},
};

const fftBuf = new Uint8Array(1024);

export function ensureAudioCtx() {
  if (!audioState.audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    audioState.audioCtx = new AC();
    audioState.analyser = audioState.audioCtx.createAnalyser();
    audioState.analyser.fftSize = 2048;
    audioState.analyser.smoothingTimeConstant = 0.55;
    audioState.recDest = audioState.audioCtx.createMediaStreamDestination();
  }
  if (audioState.audioCtx.state === "suspended") audioState.audioCtx.resume();
}

export function mkAudTap(o) {
  const n = (audioState.audioTaps.length % AUD_BANDS.length);
  const b = AUD_BANDS[n];
  return Object.assign({
    id: "aud" + (++audioState.audTapSeq) + "t",
    name: "IN " + (((o && o.chan) || 0) + 1) + " " + b[0],
    chan: 0, lo: b[1], hi: b[2], gain: 1, resp: 0.5,
    val: 0, peak: 0.05, raw: 0, avg: 0.02, hit: 0, prevHit: false, gate: false,
  }, o || {});
}

export function audTapById(id) {
  return audioState.audioTaps.find((t) => t.id === id);
}

export function currentAudioNode() {
  if (state.audioMode === "mic") return audioState.micNode;
  if (state.audioMode === "file") return audioState.audioFileNode;
  if (state.audioMode === "source") return audioState.srcNode;
  if (state.audioMode === "stems") return audioState.getStemBus();
  return null;
}

function tapAnalyser(t) {
  let e = audioState.audNodes[t.id];
  if (!e) {
    const an = audioState.audioCtx.createAnalyser();
    an.fftSize = 2048;
    an.smoothingTimeConstant = 0.55;
    e = audioState.audNodes[t.id] = { an, buf: new Uint8Array(an.frequencyBinCount) };
  }
  return e;
}

export function wireTaps() {
  if (!audioState.audioCtx) return;
  const node = currentAudioNode();
  if (audioState.tapSplitter) {
    if (audioState.tapSrcNode) { try { audioState.tapSrcNode.disconnect(audioState.tapSplitter); } catch (_) {} }
    try { audioState.tapSplitter.disconnect(); } catch (_) {}
    audioState.tapSplitter = null;
  }
  audioState.tapSrcNode = node;
  if (!node || !audioState.audioTaps.length) return;
  const nCh = Math.max(2, Math.min(AUD_MAX, audioState.audInChannels || node.channelCount || 2));
  audioState.tapSplitter = audioState.audioCtx.createChannelSplitter(nCh);
  try { node.connect(audioState.tapSplitter); } catch (_) { return; }
  for (const t of audioState.audioTaps) {
    const e = tapAnalyser(t);
    const c = Math.max(0, Math.min(nCh - 1, t.chan | 0));
    try { audioState.tapSplitter.connect(e.an, c, 0); } catch (_) {}
  }
}

export function hookVideoAudio(applyMuteFn) {
  ensureAudioCtx();
  const SRC = hooks.getSources();
  const video = SRC && SRC.A && SRC.A.video;
  if (!audioState.srcNode && video) {
    try {
      audioState.srcNode = audioState.audioCtx.createMediaElementSource(video);
      audioState.outGainNode = audioState.audioCtx.createGain();
      audioState.srcNode.connect(audioState.outGainNode);
      audioState.outGainNode.connect(audioState.audioCtx.destination);
      audioState.srcNode.connect(audioState.recDest);
      if (typeof applyMuteFn === "function") applyMuteFn();
    } catch (e) { console.warn(e); }
  }
  if (audioState.srcNode) { try { audioState.srcNode.connect(audioState.analyser); } catch (_) {} }
  wireTaps();
}

export async function listAudioDevices() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs.filter((d) => d.kind === "audioinput");
  } catch (_) {
    return [];
  }
}

export function wireMic() {
  if (!audioState.micNode) return;
  try { audioState.micNode.disconnect(); } catch (_) {}
  if (audioState.micSplitter) { try { audioState.micSplitter.disconnect(); } catch (_) {} audioState.micSplitter = null; }
  const nCh = audioState.audInChannels || audioState.micNode.channelCount || 2;
  if (audioState.audioChannel >= 0 && audioState.audioChannel < nCh) {
    audioState.micSplitter = audioState.audioCtx.createChannelSplitter(Math.max(2, nCh));
    audioState.micNode.connect(audioState.micSplitter);
    audioState.micSplitter.connect(audioState.analyser, audioState.audioChannel, 0);
  } else {
    audioState.micNode.connect(audioState.analyser);
  }
  if (audioState.recDest) { try { audioState.micNode.connect(audioState.recDest); } catch (_) {} }
  wireTaps();
}

export async function openMic() {
  if (audioState.micStream) {
    audioState.micStream.getTracks().forEach((t) => t.stop());
    audioState.micStream = null;
    audioState.micNode = null;
  }
  const base = {
    echoCancellation: false,
    autoGainControl: false,
    noiseSuppression: false,
    channelCount: { ideal: AUD_MAX },
  };
  const constraints = {
    audio: audioState.audioDeviceId ? Object.assign({ deviceId: { exact: audioState.audioDeviceId } }, base) : base,
  };
  audioState.micStream = await navigator.mediaDevices.getUserMedia(constraints);
  const tr = audioState.micStream.getAudioTracks()[0];
  let n = 0;
  try { n = (tr.getSettings && tr.getSettings().channelCount) || 0; } catch (_) {}
  audioState.micNode = audioState.audioCtx.createMediaStreamSource(audioState.micStream);
  audioState.audInChannels = Math.max(1, n || audioState.micNode.channelCount || 2);
  audioState.micNode.channelCountMode = "max";
  wireMic();
  audioState.refreshAudioDeviceUI();
  audioState.buildAudTapList();
}

export function ensureAudioFileEl() {
  if (!audioState.audioFileEl) {
    audioState.audioFileEl = document.createElement("audio");
    audioState.audioFileEl.loop = true;
    audioState.audioFileEl.preload = "auto";
    for (const ev of ["ended", "play", "pause", "timeupdate"]) {
      audioState.audioFileEl.addEventListener(ev, () => audioState.refreshAudioFileUI());
    }
  }
  return audioState.audioFileEl;
}

export function wireAudioFile() {
  ensureAudioCtx();
  const el = ensureAudioFileEl();
  if (!audioState.audioFileNode) {
    try {
      audioState.audioFileNode = audioState.audioCtx.createMediaElementSource(el);
      audioState.audioFileGain = audioState.audioCtx.createGain();
      audioState.audioFileNode.connect(audioState.audioFileGain);
      audioState.audioFileGain.connect(audioState.audioCtx.destination);
      if (audioState.recDest) audioState.audioFileNode.connect(audioState.recDest);
    } catch (e) { console.warn(e); return; }
  }
  try { audioState.audioFileNode.connect(audioState.analyser); } catch (_) {}
  wireTaps();
}

export async function loadAudioFile(f) {
  if (!f) return;
  ensureAudioCtx();
  const el = ensureAudioFileEl();
  if (el.dataset.url) URL.revokeObjectURL(el.dataset.url);
  const u = URL.createObjectURL(f);
  el.dataset.url = u;
  el.src = u;
  audioState.audioFileName = f.name;
  wireAudioFile();
  state.audioMode = "file";
  const sel = document.getElementById("selAudio");
  if (sel) sel.value = "file";
  try { await el.play(); } catch (_) {}
  audioState.refreshAudioFileUI();
  hooks.toast("Audio-reactive: " + f.name);
}

export async function setAudioMode(m, applyMuteFn) {
  state.audioMode = m;
  const mod = hooks.getMod();
  if (m === "off") {
    if (audioState.micStream) {
      audioState.micStream.getTracks().forEach((t) => t.stop());
      audioState.micStream = null;
      audioState.micNode = null;
    }
    if (audioState.audioFileEl) audioState.audioFileEl.pause();
    if (audioState.isStemPlaying()) audioState.stemsStop();
    audioBands.bass = audioBands.mid = audioBands.high = 0;
    for (const t of audioState.audioTaps) {
      t.val = 0;
      if (mod) mod.modVal[t.id] = 0;
    }
    wireTaps();
    return;
  }
  ensureAudioCtx();
  if (m === "source") { hookVideoAudio(applyMuteFn); hooks.toast("Audio-reactive: video soundtrack"); }
  if (m === "file") {
    wireAudioFile();
    if (!audioState.audioFileEl || !audioState.audioFileEl.src) {
      const fi = document.getElementById("audioFileIn");
      if (fi) fi.click();
    } else {
      try { await audioState.audioFileEl.play(); } catch (_) {}
    }
    audioState.refreshAudioFileUI();
  }
  if (m === "stems") {
    audioState.wireStems();
    if (!audioState.getStems().length) {
      const fi = document.getElementById("stemFileIn");
      if (fi) fi.click();
    } else if (!audioState.isStemPlaying()) {
      audioState.stemsPlay();
    }
    audioState.refreshStemUI();
  }
  if (m === "mic") {
    try {
      await openMic();
      hooks.toast("Audio-reactive: live input");
    } catch (_) {
      hooks.toast("Audio input access denied", true);
      state.audioMode = "off";
      const sel = document.getElementById("selAudio");
      if (sel) sel.value = "off";
    }
  }
}

function bandAvgOf(buf, n, nyq, lo, hi) {
  let a = Math.floor(lo / nyq * n), b = Math.ceil(hi / nyq * n);
  if (b <= a) b = a + 1;
  a = Math.max(0, Math.min(n - 1, a));
  b = Math.max(1, Math.min(n, b));
  let s = 0;
  for (let i = a; i < b; i++) s += buf[i];
  return s / (b - a) / 255;
}

export function updateAudio(dt) {
  if (audioState.getStems().length) audioState.updateStems(dt);
  if (state.audioMode === "off" || !audioState.analyser) return;
  const nyq = audioState.audioCtx.sampleRate / 2;
  audioState.analyser.getByteFrequencyData(fftBuf);
  const n = audioState.analyser.frequencyBinCount;
  const speed = 4 + audioCfg.response * 36;
  for (const k of ["bass", "mid", "high"]) {
    const c = audioCfg[k];
    const raw = bandAvgOf(fftBuf, n, nyq, c.lo, c.hi);
    audioBands.peak[k] = Math.max(audioBands.peak[k] * (1 - dt * 0.08), raw, 0.05);
    const v = Math.min(1.5, (raw / audioBands.peak[k]) * c.gain);
    audioBands[k] += (v - audioBands[k]) * Math.min(1, dt * speed);
  }
  const mod = hooks.getMod();
  for (const t of audioState.audioTaps) {
    const e = audioState.audNodes[t.id];
    if (!e) { t.val = 0; continue; }
    e.an.getByteFrequencyData(e.buf);
    const bn = e.an.frequencyBinCount;
    const raw = bandAvgOf(e.buf, bn, nyq, t.lo, t.hi);
    t.raw = raw;
    t.peak = Math.max(t.peak * (1 - dt * 0.08), raw, 0.05);
    const v = Math.min(1.5, (raw / t.peak) * t.gain);
    const sp = 4 + t.resp * 36;
    t.val += (v - t.val) * Math.min(1, dt * sp);
    t.hit = raw > Math.max(0.08, t.avg * 1.6) ? 1 : 0;
    t.avg = t.avg * 0.92 + raw * 0.08;
    if (mod) mod.modVal[t.id] = t.val;
  }
}

export function initAudio() {
  hooks.updateAudio = updateAudio;
  hooks.getAudio = () => ({ audioState, audioCfg, audioBands });
}
