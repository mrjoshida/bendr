/* Per-channel deck transport: play, pause, loop, varispeed, seek, mute, shuttle/jog. */
import { CHANNELS } from "../core/params.js";
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { audioState } from "../audio/engine.js";

export const TP_RATE = { play: 1, still: 0, ff: 4, rew: -4, jogf: 0.25, jogr: -0.25 };
export const transport = { A: "play", B: "play", C: "play", D: "play" };

export const transportState = {
  seeking: false,
  masterMuted: false,
  variMode: false,
  seekEl: null,
  tcodeEl: null,
  spdEl: null,
  btnPlay: null,
};

export function videoRate(v) {
  return Math.min(16, Math.max(0.0625, Math.abs(v) || 1));
}

export function fmtT(s) {
  if (!isFinite(s)) return "--:--";
  s = Math.floor(s);
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

export function srcCaps(S) {
  const m = S ? S.mode : "";
  if (m === "raw") return { timeline: false, clock: false, audio: false, live: false, raw: true };
  if (m === "file" && S.still) return { timeline: false, clock: false, audio: false, live: false, still: true };
  if (m === "file") return { timeline: true, clock: true, audio: true, live: false };
  if (m === "pattern" || m === "text" || m === "synth" || m === "feed" || m === "glsl") {
    return { timeline: false, clock: true, audio: false, live: false };
  }
  return { timeline: false, clock: false, audio: false, live: true };
}

export function capsOf(ch) {
  const SRC = hooks.getSources();
  return srcCaps(SRC && SRC[ch || state.activeChan]);
}

export function setSpeed(v, ch) {
  const SRC = hooks.getSources();
  const S = SRC[ch || state.activeChan];
  S.speed = v;
  try {
    S.video.playbackRate = videoRate(v);
    S.video.defaultPlaybackRate = videoRate(v);
  } catch (_) {}
  if ((!ch || ch === state.activeChan) && transportState.spdEl) {
    transportState.spdEl.value = v;
    transportState.spdEl.classList.toggle("hot", Math.abs(v - 1) > 0.001);
  }
}

export function setTransport(mode, ch) {
  ch = ch || state.activeChan;
  const SRC = hooks.getSources();
  const S = SRC[ch];
  const caps = srcCaps(S);
  if (caps.still) {
    hooks.toast("This channel is holding a still \u2014 there is nothing to shuttle through", true);
    return;
  }
  if (caps.live && mode !== "play" && mode !== "still") {
    hooks.toast("Shuttle and jog need a timeline \u2014 this channel is a live input", true);
    return;
  }
  transport[ch] = mode;
  if (caps.raw) {
    S.tpRate = TP_RATE[mode];
    hooks.refreshToggles();
    return;
  }
  if (caps.clock && !caps.timeline) {
    S.tpRate = TP_RATE[mode];
    hooks.refreshToggles();
    return;
  }
  const v = S.video;
  try {
    if (mode === "play") { v.playbackRate = videoRate(S.speed); if (v.paused) { const p = v.play(); if (p && typeof p.catch === "function") p.catch(() => {}); } }
    else if (mode === "still") { v.pause(); }
    else if (mode === "ff") { v.playbackRate = videoRate(Math.abs(S.speed) * 4 || 4); if (v.paused) { const p = v.play(); if (p && typeof p.catch === "function") p.catch(() => {}); } }
    else { v.pause(); }
  } catch (_) {}
  hooks.refreshToggles();
}

export function transportOf(ch) {
  return transport[ch || state.activeChan] || "play";
}

export function driveTransport(dt) {
  const SRC = hooks.getSources();
  if (!SRC) return;
  for (const ch of CHANNELS) {
    const m = transport[ch];
    if (m === "play" || m === "still" || m === "ff") continue;
    const S = SRC[ch];
    if (S.mode !== "file") continue;
    const v = S.video;
    if (!v.duration || !isFinite(v.duration)) continue;
    const r = TP_RATE[m] * (Math.abs(S.speed) || 1);
    let nt = v.currentTime + r * dt;
    if (nt < 0) nt += v.duration;
    if (nt > v.duration) nt -= v.duration;
    try { v.currentTime = nt; } catch (_) {}
  }
}

export function applyMute() {
  const SRC = hooks.getSources();
  const video = SRC && SRC.A && SRC.A.video;
  if (!video) return;
  if (audioState.outGainNode) {
    audioState.outGainNode.gain.value = transportState.masterMuted ? 0 : 1;
    if (!video.error) video.muted = false;
  } else {
    video.muted = transportState.masterMuted;
  }
  const b = document.getElementById("btnMute");
  if (b) b.classList.toggle("on", transportState.masterMuted);
}

export function initTransport() {
  const SRC = hooks.getSources();
  const cur = () => SRC[state.activeChan];
  const btnPlay = document.getElementById("btnPlay");
  const seek = document.getElementById("seek");
  const tcode = document.getElementById("tcode");
  const spdEl = document.getElementById("spd");
  transportState.btnPlay = btnPlay;
  transportState.seekEl = seek;
  transportState.tcodeEl = tcode;
  transportState.spdEl = spdEl;

  if (btnPlay) {
    btnPlay.onclick = () => {
      if (!capsOf().timeline) return;
      const v = cur().video;
      if (v.paused) { const p = v.play(); if (p && typeof p.catch === "function") p.catch(() => {}); }
      else v.pause();
    };
  }
  SRC.A.video.addEventListener("play", () => { if (btnPlay) btnPlay.textContent = "\u275a\u275a"; });
  SRC.A.video.addEventListener("pause", () => { if (btnPlay) btnPlay.textContent = "\u25b6"; });

  const btnLoop = document.getElementById("btnLoop");
  if (btnLoop) {
    btnLoop.onclick = (e) => {
      const v = cur().video;
      v.loop = !v.loop;
      e.target.classList.toggle("on", v.loop);
    };
  }
  if (spdEl) {
    spdEl.addEventListener("input", (e) => { if (!capsOf().clock) return; setSpeed(parseFloat(e.target.value)); });
    spdEl.addEventListener("dblclick", () => { setSpeed(1); });
  }
  for (const ch of CHANNELS) {
    const S = SRC[ch];
    S.video.addEventListener("loadeddata", () => { try { S.video.playbackRate = videoRate(S.speed); } catch (_) {} });
    S.video.addEventListener("ratechange", () => {
      if (Math.abs(S.video.playbackRate - videoRate(S.speed)) > 0.01 && !S.video.srcObject) {
        try { S.video.playbackRate = videoRate(S.speed); } catch (_) {}
      }
    });
  }
  const btnMute = document.getElementById("btnMute");
  if (btnMute) btnMute.onclick = () => { transportState.masterMuted = !transportState.masterMuted; applyMute(); };
  const btnVari = document.getElementById("btnVari");
  if (btnVari) {
    btnVari.onclick = (e) => {
      transportState.variMode = !transportState.variMode;
      e.target.classList.toggle("on", transportState.variMode);
      for (const ch of CHANNELS) if ("preservesPitch" in SRC[ch].video) SRC[ch].video.preservesPitch = !transportState.variMode;
      hooks.toast(transportState.variMode ? "Varispeed: pitch follows speed (tape mode)" : "Time-stretch: pitch held constant");
    };
  }
  if (seek) {
    seek.addEventListener("input", () => {
      if (!capsOf().timeline) return;
      transportState.seeking = true;
      const v = cur().video;
      if (v.duration && isFinite(v.duration)) { try { v.currentTime = seek.value * v.duration; } catch (_) {} }
    });
    seek.addEventListener("change", () => { transportState.seeking = false; });
  }

  hooks.driveTransport = driveTransport;
  hooks.setTransport = setTransport;
  hooks.applyMute = applyMute;
  hooks.getTransport = () => transport;
  hooks.getSeekUi = () => ({ seek, tcode, seeking: transportState.seeking, fmtT });
}
