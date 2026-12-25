/* Full-resolution PNG still capture, draw-buffer grab queue, and fullscreen toggle. */
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { getCanvas } from "../gl/context.js";
import { renderFrame } from "../gl/renderer.js";
import { stamp, dl } from "../presets/serializer.js";
import { captureFps } from "./recorder.js";

let grabQueue = [];

export function serviceGrabs() {
  if (!grabQueue.length) return;
  const q = grabQueue;
  grabQueue = [];
  const canvas = getCanvas();
  for (const fn of q) {
    try { fn(canvas); } catch (e) { console.error(e); }
  }
}

export function grabCanvas(fn) {
  grabQueue.push(fn);
}

export function snapStill() {
  if (state.recorder) {
    grabCanvas((c) => c.toBlob((b) => {
      if (!b) return;
      dl(URL.createObjectURL(b), "bendr-" + stamp() + ".png");
      hooks.toast("Still saved  " + c.width + "x" + c.height);
    }, "image/png"));
    return;
  }
  const canvas = getCanvas();
  const W = state.procW, H = state.procH;
  const oldW = canvas.width, oldH = canvas.height;
  const wasLocked = state.recLocked;
  let shot = null;
  try {
    state.recLocked = true;
    canvas.width = W;
    canvas.height = H;
    renderFrame(performance.now() / 1000, 1 / Math.max(1, captureFps()));
    shot = document.createElement("canvas");
    shot.width = W;
    shot.height = H;
    shot.getContext("2d").drawImage(canvas, 0, 0);
  } catch (e) {
    shot = null;
    hooks.toast("Still failed: " + (e && e.message), true);
  } finally {
    canvas.width = oldW;
    canvas.height = oldH;
    state.recLocked = wasLocked;
    hooks.markSizeDirty();
  }
  if (!shot) return;
  shot.toBlob((b) => {
    if (!b) { hooks.toast("Still failed", true); return; }
    dl(URL.createObjectURL(b), "bendr-" + stamp() + ".png");
    hooks.toast("Still saved  " + W + "x" + H);
  }, "image/png");
}

export function initStills() {
  hooks.serviceGrabs = serviceGrabs;
  if (typeof window !== "undefined") {
    window.__grab = (type) => new Promise((res) => grabCanvas((c) => res(c.toDataURL(type || "image/png"))));
  }
  const btnSnap = document.getElementById("btnSnap");
  if (btnSnap) btnSnap.onclick = snapStill;
  const btnFull = document.getElementById("btnFull");
  if (btnFull) {
    btnFull.onclick = () => {
      const w = document.getElementById("canvasWrap");
      if (document.fullscreenElement) document.exitFullscreen();
      else if (w) w.requestFullscreen();
    };
  }
}
