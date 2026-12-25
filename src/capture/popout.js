/* Pop-out output monitor window, canvas capture stream, and #output receiver short-circuit. */
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { getCanvas } from "../gl/context.js";
import { doTick } from "../gl/renderer.js";

let popWin = null;
let outStream = null;

export function getOutputStream() {
  if (!outStream) {
    const canvas = getCanvas();
    outStream = canvas.captureStream(0);
    state.outTrack = outStream.getVideoTracks()[0];
  }
  return outStream;
}

export function initOutputMode() {
  document.title = "BENDR — OUTPUT";
  document.body.innerHTML = "";
  document.body.style.cssText = "margin:0;background:#000;overflow:hidden;cursor:none;";
  const pv = document.createElement("video");
  pv.muted = true;
  pv.autoplay = true;
  pv.playsInline = true;
  pv.style.cssText = "width:100vw;height:100vh;object-fit:contain;display:block;";
  document.body.appendChild(pv);
  const hookStream = () => {
    try {
      pv.srcObject = window.opener.__getOutputStream();
      pv.play().catch(() => {});
    } catch (_) {
      setTimeout(hookStream, 300);
    }
  };
  hookStream();
  pv.ondblclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else pv.requestFullscreen().catch(() => {});
  };
  (function driveLoop() {
    requestAnimationFrame(driveLoop);
    try {
      if (window.opener && !window.opener.closed && window.opener.__tick) {
        window.opener.__tick();
      }
    } catch (_) {}
  })();
}

export function openPopout() {
  const btnPop = document.getElementById("btnPop");
  if (popWin && !popWin.closed) {
    popWin.close();
    popWin = null;
    if (btnPop) btnPop.classList.remove("on");
    return;
  }
  if (location.protocol.indexOf("http") === 0) {
    popWin = window.open(location.href.split("#")[0] + "#output", "bendr_output", "width=1280,height=720");
    if (!popWin) { hooks.toast("Popup blocked — allow popups for this page", true); return; }
  } else {
    popWin = window.open("", "bendr_output", "width=1280,height=720");
    if (!popWin) { hooks.toast("Popup blocked — allow popups for this page", true); return; }
    const pd = popWin.document;
    pd.title = "BENDR — OUTPUT";
    pd.body.style.cssText = "margin:0;background:#000;overflow:hidden;cursor:none;";
    const pv = pd.createElement("video");
    pv.muted = true;
    pv.autoplay = true;
    pv.playsInline = true;
    pv.style.cssText = "width:100vw;height:100vh;object-fit:contain;display:block;";
    pv.srcObject = getOutputStream();
    pd.body.appendChild(pv);
    pv.play().catch(() => {});
    pv.ondblclick = () => {
      if (pd.fullscreenElement) pd.exitFullscreen();
      else pv.requestFullscreen().catch(() => {});
    };
    const w = popWin;
    (function drive() {
      if (!w || w.closed) return;
      try { w.requestAnimationFrame(drive); } catch (_) { return; }
      doTick();
    })();
  }
  const closePoll = setInterval(() => {
    if (!popWin || popWin.closed) {
      clearInterval(closePoll);
      popWin = null;
      if (btnPop) btnPop.classList.remove("on");
    }
  }, 800);
  if (btnPop) btnPop.classList.add("on");
  hooks.toast("Output window open — double-click it for fullscreen, or point OBS at it");
}

export function initPopout() {
  const btnPop = document.getElementById("btnPop");
  if (btnPop) btnPop.onclick = openPopout;
}
