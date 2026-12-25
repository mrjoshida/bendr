/* Live MediaRecorder video capture with optional File System Access streaming. */
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { getCanvas } from "../gl/context.js";
import { audioState } from "../audio/engine.js";
import { stamp, dl } from "../presets/serializer.js";

const REC_MEM_CAP = 1200e6;

let recChunks = [];
let recStart = 0;
let recTimer = null;
let recWriter = null;
let recBytes = 0;
let recHandle = null;
let recStream = null;
let recSize = null;

export function bitrateFor(w, h, fps) {
  return Math.max(8_000_000, Math.min(160_000_000, Math.round(w * h * fps * 0.25)));
}

export function captureFps() {
  if (typeof document === "undefined") return 30;
  const e = document.getElementById("selCapFps");
  const v = e ? parseInt(e.value, 10) : 30;
  return (v >= 1 && v <= 120) ? v : 30;
}

export async function toggleRec() {
  if (state.recorder) {
    state.recorder.stop();
    return;
  }
  const canvas = getCanvas();
  const btnRec = document.getElementById("btnRec");
  const recTime = document.getElementById("recTime");

  if (recStream) {
    try { recStream.getVideoTracks().forEach((t) => t.stop()); } catch (_) {}
  }
  recSize = { w: canvas.width, h: canvas.height };
  canvas.width = state.procW;
  canvas.height = state.procH;
  state.recLocked = true;
  const capFps = captureFps();
  const stream = recStream = canvas.captureStream(capFps);

  let recAudio = false;
  if (audioState.audioCtx && audioState.recDest && state.audioMode !== "off") {
    const tracks = audioState.recDest.stream.getAudioTracks();
    for (const tr of tracks) stream.addTrack(tr);
    recAudio = tracks.length > 0;
  }

  let mime = "";
  for (const m of [
    "video/mp4;codecs=avc1.640028,mp4a.40.2", "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4;codecs=avc1.640028", "video/mp4",
    "video/webm;codecs=vp9,opus", "video/webm;codecs=vp9", "video/webm;codecs=vp8,opus", "video/webm",
  ]) {
    if (MediaRecorder.isTypeSupported(m)) { mime = m; break; }
  }
  const isMp4 = mime.indexOf("mp4") >= 0;
  recChunks = [];
  recBytes = 0;
  recWriter = null;
  recHandle = null;

  if (window.showSaveFilePicker) {
    try {
      recHandle = await window.showSaveFilePicker({
        suggestedName: "bendr-" + stamp() + (isMp4 ? ".mp4" : ".webm"),
        types: [{
          description: isMp4 ? "MP4 video" : "WebM video",
          accept: isMp4 ? { "video/mp4": [".mp4"] } : { "video/webm": [".webm"] },
        }],
      });
      recWriter = await recHandle.createWritable();
    } catch (e) {
      recHandle = null;
      recWriter = null;
      if (e && e.name === "AbortError") {
        hooks.toast(
          "Recording to memory instead \u2014 the take is capped at " + Math.round(REC_MEM_CAP / 1e6) + " MB",
          false
        );
      }
    }
  }

  const recorder = new MediaRecorder(stream, {
    mimeType: mime,
    videoBitsPerSecond: bitrateFor(state.procW, state.procH, capFps),
  });
  state.recorder = recorder;

  recorder.ondataavailable = (e) => {
    if (!e.data.size) return;
    recBytes += e.data.size;
    if (recWriter) {
      recWriter.write(e.data).catch((err) => { console.warn(err); });
      return;
    }
    recChunks.push(e.data);
    if (recBytes > REC_MEM_CAP && state.recorder) {
      hooks.toast(
        "Recording stopped at " + (recBytes / 1048576).toFixed(0) + " MB \u2014 without a file to write to it "
        + "has to be held in memory, and past this the tab is at risk. Record again to carry on, or use "
        + "RENDER, which writes to disk.",
        true
      );
      try { state.recorder.stop(); } catch (_) {}
    }
  };

  recorder.onstop = async () => {
    const size = recBytes;
    if (recWriter) {
      try { await recWriter.close(); } catch (e) { console.warn(e); }
      recWriter = null;
    } else {
      const blob = new Blob(recChunks, { type: isMp4 ? "video/mp4" : "video/webm" });
      dl(URL.createObjectURL(blob), "bendr-" + stamp() + (isMp4 ? ".mp4" : ".webm"));
    }
    recChunks = [];
    state.recorder = null;
    if (btnRec) { btnRec.classList.remove("rec-on"); btnRec.textContent = "\u25cf REC"; }
    if (recStream) {
      try { recStream.getVideoTracks().forEach((t) => t.stop()); } catch (_) {}
      recStream = null;
    }
    state.recLocked = false;
    if (recSize) {
      canvas.width = recSize.w;
      canvas.height = recSize.h;
      recSize = null;
      hooks.markSizeDirty();
    }
    if (recTime) recTime.style.display = "none";
    clearInterval(recTimer);
    hooks.toast(
      "Recording saved, " + state.procW + "\u00d7" + state.procH + " @" + capFps + "fps, "
      + (recAudio ? "with audio" : "no audio — AUDIO REACT is OFF")
      + " (" + (size / 1048576).toFixed(1) + " MB " + (isMp4 ? "MP4" : "WebM — this browser can't record MP4; use RENDER for MP4")
      + (recHandle ? ", written to " + recHandle.name : "") + ")"
    );
    recHandle = null;
  };

  recorder.start(250);
  recStart = performance.now();
  if (btnRec) { btnRec.classList.add("rec-on"); btnRec.textContent = "\u25a0 STOP"; }
  if (recTime) recTime.style.display = "inline";
  recTimer = setInterval(() => {
    const s = Math.floor((performance.now() - recStart) / 1000);
    const mb = recBytes / 1048576;
    if (recTime) {
      recTime.textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0")
        + (mb > 1 ? "  " + mb.toFixed(0) + "MB" : "");
      recTime.classList.toggle("warn", !recWriter && recBytes > REC_MEM_CAP * 0.6);
    }
  }, 250);
}

export function initRecorder() {
  const btnRec = document.getElementById("btnRec");
  if (btnRec) btnRec.onclick = toggleRec;
}
