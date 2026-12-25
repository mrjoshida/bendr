/* Reorderable signal chain rail, stage enable/bypass pills, and section bypass eyes. */
import { CHAIN_STAGES } from "../core/discrete.js";
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { secEls, toast } from "./helpers.js";

export const STAGE_INFO = {
  sig:    { name: "TAPE / SYNC",  sec: ["signal", "sync", "vhs"] },
  col:    { name: "COLOUR / ENH", sec: ["enhancer", "contour", "color"] },
  glitch: { name: "GLITCH LAB",   sec: ["glitch"] },
  lab:    { name: "SIGNAL LAB",   sec: ["lab"] },
  flow:   { name: "FLOW / MOSH",  sec: ["flow"] },
  scan:   { name: "SCAN",         sec: ["scan"] },
  dct:    { name: "BLOCK",        sec: ["dct"] },
  tdisp:  { name: "TIME",         sec: ["tdisp"] },
};

export const EYE_OPEN =
  '<svg viewBox="0 0 24 16" width="15" height="11" aria-hidden="true">'
  + '<path d="M1 8s4-6.2 11-6.2S23 8 23 8s-4 6.2-11 6.2S1 8 1 8z" fill="none" stroke="currentColor" stroke-width="1.7"/>'
  + '<circle cx="12" cy="8" r="2.7" fill="currentColor"/></svg>';

export const EYE_SHUT =
  '<svg viewBox="0 0 24 16" width="15" height="11" aria-hidden="true">'
  + '<path d="M1 8s4-6.2 11-6.2S23 8 23 8s-4 6.2-11 6.2S1 8 1 8z" fill="none" stroke="currentColor" stroke-width="1.7" opacity="0.65"/>'
  + '<circle cx="12" cy="8" r="2.7" fill="currentColor" opacity="0.5"/>'
  + '<path d="M3 15 21 1" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>';

let dragStage = null;

export function isDraggingStage() {
  return !!dragStage;
}

export function stageOfSection(id) {
  for (const k in STAGE_INFO) {
    if (STAGE_INFO[k].sec.indexOf(id) >= 0) return k;
  }
  return null;
}

export function refreshBypassBtns() {
  if (typeof document === "undefined") return;
  for (const b of document.querySelectorAll(".secbypass")) {
    const off = !!state.secBypass[b.dataset.sec];
    b.classList.toggle("off", off);
    b.innerHTML = off ? EYE_SHUT : EYE_OPEN;
    b.setAttribute("aria-label", off ? "stage bypassed" : "stage on");
    const sec = b.closest(".sec");
    if (sec) sec.classList.toggle("bypassed", off);
  }
}

export function moveStage(id, dir) {
  const i = state.chainOrder.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= state.chainOrder.length) return;
  const arr = state.chainOrder.slice();
  arr.splice(j, 0, arr.splice(i, 1)[0]);
  state.chainOrder = arr;
  renderChain();
}

export function renderChain() {
  if (typeof document === "undefined") return;
  const host = document.getElementById("chainStages");
  if (!host) return;
  host.innerHTML = "";
  state.chainOrder.forEach((id, i) => {
    if (i > 0) {
      const a = document.createElement("span");
      a.className = "arrow";
      a.textContent = "\u25b8";
      host.appendChild(a);
    }
    const el = document.createElement("div");
    el.className = "stagepill" + (state.stageEnabled[id] ? "" : " off");
    el.draggable = true;
    el.dataset.stage = id;
    el.innerHTML = "<span class='grip'>\u2059</span><span class='dot'></span>" + STAGE_INFO[id].name;
    el.title = state.isTouch ? "Tap to bypass \u00b7 use the arrows to reorder" : "Drag to reorder \u00b7 click to bypass this stage";
    el.onclick = () => {
      state.stageEnabled[id] = !state.stageEnabled[id];
      renderChain();
      refreshBypassBtns();
      toast(STAGE_INFO[id].name + (state.stageEnabled[id] ? " back in the chain" : " bypassed"));
    };
    if (state.isTouch) {
      const mk = (txt, dir, disabled) => {
        const b = document.createElement("span");
        b.textContent = txt;
        b.style.cssText = "padding:0 6px; color:" + (disabled ? "#33333d" : "var(--cyan)") + "; font-size:12px;";
        if (!disabled) b.onclick = (e) => { e.stopPropagation(); moveStage(id, dir); };
        return b;
      };
      el.insertBefore(mk("\u25c2", -1, i === 0), el.firstChild);
      el.appendChild(mk("\u25b8", 1, i === state.chainOrder.length - 1));
    }
    el.addEventListener("dragstart", (e) => {
      dragStage = id;
      el.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      try { e.dataTransfer.setData("text/plain", id); } catch (_) {}
    });
    el.addEventListener("dragend", () => {
      dragStage = null;
      el.classList.remove("dragging");
      document.querySelectorAll(".stagepill").forEach((p) => p.classList.remove("dragover"));
    });
    el.addEventListener("dragover", (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; el.classList.add("dragover"); });
    el.addEventListener("dragleave", () => el.classList.remove("dragover"));
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.classList.remove("dragover");
      const from = dragStage || e.dataTransfer.getData("text/plain");
      if (!from || from === id) return;
      const arr = state.chainOrder.filter((x) => x !== from);
      arr.splice(arr.indexOf(id), 0, from);
      state.chainOrder = arr;
      renderChain();
    });
    host.appendChild(el);
  });
}

export function refreshStageLeds() {
  for (const st in STAGE_INFO) {
    for (const sid of STAGE_INFO[st].sec) {
      const el = secEls[sid];
      if (el) el.classList.toggle("active", !!state.stageEnabled[st]);
    }
  }
}

export function initChainRail() {
  hooks.renderChain = renderChain;
  hooks.refreshBypassBtns = refreshBypassBtns;
  hooks.refreshStageLeds = refreshStageLeds;
  hooks.isDraggingStage = isDraggingStage;

  const btnReset = document.getElementById("btnChainReset");
  if (btnReset) {
    btnReset.onclick = () => {
      state.chainOrder = CHAIN_STAGES.slice();
      state.stageEnabled = { sig: true, col: true, glitch: true, lab: true, flow: true, scan: true, dct: true, tdisp: true };
      renderChain();
    };
  }
}
