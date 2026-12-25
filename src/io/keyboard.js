/* Keyboard shortcuts, bend pads, bypass/multiview controls, randomize preferences, and file drag & drop. */
import { CHANNELS } from "../core/params.js";
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { flushBuffers } from "../gl/targets.js";
import { modState } from "../audio/mod_engine.js";
import { mediaEnsure, mediaMissing, mediaRelink } from "../sources/media_bin.js";
import { handleFile } from "../sources/manager.js";
import { loadPreset, loadStateFile } from "../presets/serializer.js";
import { undo, redo } from "../presets/undo.js";
import { rndOpts, randomizeAll, mutate } from "../presets/randomize.js";
import { toggleRec } from "../capture/recorder.js";

export function setBypass(on) {
  state.bypass = on ? 1 : 0;
  const b = document.getElementById("btnBypass");
  if (b) b.classList.toggle("on", !!on);
  document.body.classList.toggle("bypassing", !!on);
}

export function setMultiView(on) {
  state.multiView = on;
  document.body.classList.toggle("multi", on);
  const b = document.getElementById("btnMulti");
  if (b) b.classList.toggle("on", on);
}

export function markBend(id, on) {
  if (typeof document === "undefined") return;
  const el = document.querySelector(".bend[data-bend='" + id + "']");
  if (el) el.classList.toggle("held", on);
}

function typingNow(e) {
  const t = e.target;
  return t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable);
}

function isFileDrag(e) {
  if (hooks.isDraggingStage()) return false;
  const t = e.dataTransfer && e.dataTransfer.types;
  return !t || Array.prototype.indexOf.call(t, "Files") !== -1;
}

function refreshRndOpts() {
  const set = (id, on) => { const b = document.getElementById(id); if (b) b.classList.toggle("on", !!on); };
  set("rndScopeActive", rndOpts.scope === "active");
  set("rndScopeAll", rndOpts.scope === "all");
  set("rndScopeLink", rndOpts.scope === "link");
  set("rndKeepSrc", rndOpts.keepSrc);
  set("rndKeepMod", rndOpts.keepMod);
  set("rndKeepMix", rndOpts.keepMix);
  try { localStorage.setItem("bendr.rndopts", JSON.stringify(rndOpts)); } catch (_) {}
}

hooks.markBend = markBend;

export function initKeyboardAndDrops() {
  const bBypass = document.getElementById("btnBypass");
  if (bBypass) {
    const dn = (e) => { e.preventDefault(); setBypass(true); };
    const up = () => setBypass(false);
    bBypass.addEventListener("mousedown", dn);
    bBypass.addEventListener("touchstart", dn, { passive: false });
    bBypass.addEventListener("mouseup", up);
    bBypass.addEventListener("mouseleave", up);
    bBypass.addEventListener("touchend", up);
    window.addEventListener("blur", up);
  }

  const btnRnd = document.getElementById("btnRnd");
  if (btnRnd) btnRnd.onclick = randomizeAll;
  const btnMut = document.getElementById("btnMut");
  if (btnMut) btnMut.onclick = mutate;

  try {
    const saved = JSON.parse(localStorage.getItem("bendr.rndopts") || "null");
    if (saved && typeof saved === "object") {
      if (["active", "all", "link"].indexOf(saved.scope) >= 0) rndOpts.scope = saved.scope;
      rndOpts.keepSrc = !!saved.keepSrc;
      rndOpts.keepMod = !!saved.keepMod;
      rndOpts.keepMix = !!saved.keepMix;
    }
  } catch (_) {}

  for (const [id, fn] of [
    ["rndScopeActive", () => { rndOpts.scope = "active"; }],
    ["rndScopeAll", () => { rndOpts.scope = "all"; }],
    ["rndScopeLink", () => { rndOpts.scope = "link"; }],
    ["rndKeepSrc", () => { rndOpts.keepSrc = !rndOpts.keepSrc; }],
    ["rndKeepMod", () => { rndOpts.keepMod = !rndOpts.keepMod; }],
    ["rndKeepMix", () => { rndOpts.keepMix = !rndOpts.keepMix; }],
  ]) {
    const b = document.getElementById(id);
    if (b) b.onclick = () => { fn(); refreshRndOpts(); };
  }
  refreshRndOpts();

  for (const b of document.querySelectorAll(".bend[data-bend]")) {
    const id = b.dataset.bend;
    const dn = (e) => { e.preventDefault(); modState.bendHeld[id] = true; b.classList.add("held"); };
    const up = () => { modState.bendHeld[id] = false; b.classList.remove("held"); };
    b.addEventListener("mousedown", dn);
    b.addEventListener("touchstart", dn, { passive: false });
    b.addEventListener("mouseup", up);
    b.addEventListener("mouseleave", up);
    b.addEventListener("touchend", up);
  }

  const btnMulti = document.getElementById("btnMulti");
  if (btnMulti) btnMulti.onclick = () => setMultiView(!state.multiView);

  document.addEventListener("change", (e) => {
    if (e.target && e.target.tagName === "SELECT") e.target.blur();
  }, true);

  window.addEventListener("keydown", (e) => {
    if (typingNow(e)) return;
    const k = e.key.toLowerCase();
    const help = document.getElementById("help");
    if (e.shiftKey && /^Digit[1-8]$/.test(e.code || "")) {
      if (window.__snapHit) window.__snapHit(+e.code.slice(5) - 1);
      return;
    }
    if (e.shiftKey && e.code === "KeyR") { toggleRec(); return; }
    if (!e.shiftKey && k >= "1" && k <= "9") { loadPreset(+k - 1); return; }
    if (k === "0") { flushBuffers(); return; }
    if (k === "v") { setMultiView(!state.multiView); return; }
    if (k === " ") { e.preventDefault(); randomizeAll(); return; }
    if (k === "m") { mutate(); return; }
    if (k === "z") { if (e.shiftKey) redo(); else undo(); return; }
    if (k === "f") { const bf = document.getElementById("btnFull"); if (bf) bf.click(); return; }
    if (k === "s") { const bs = document.getElementById("btnSnap"); if (bs) bs.click(); return; }
    if (k === "h") {
      if (help && help.classList.contains("show")) help.classList.remove("show");
      else hooks.openHelp();
      return;
    }
    if (e.key === "Escape" && help && help.classList.contains("show")) { help.classList.remove("show"); return; }
    if (k === "/") {
      e.preventDefault();
      if (window.__findParam) window.__findParam();
      else if (window.__focusFilter) window.__focusFilter();
      else hooks.findParam();
      return;
    }
    if (k === "d") { hooks.setDock(state.dockTab === "mod" ? "matrix" : "mod"); return; }
    if (k === "p") { const bp = document.getElementById("btnPlay"); if (bp) bp.click(); return; }
    if (k === "b") { if (!e.repeat) setBypass(true); return; }
    if (k === "q") { modState.bendHeld.sync = true; markBend("sync", true); }
    if (k === "w") { modState.bendHeld.roll = true; markBend("roll", true); }
    if (k === "e") { modState.bendHeld.rainbow = true; markBend("rainbow", true); }
    if (k === "r" && !e.metaKey && !e.ctrlKey) { if (e.repeat) return; modState.bendHeld.drop = true; markBend("drop", true); }
    if (k === "t") { modState.bendHeld.melt = true; markBend("melt", true); }
    if (k === "y") { modState.bendHeld.kill = true; markBend("kill", true); }
  });

  window.addEventListener("keyup", (e) => {
    if (typingNow(e)) return;
    const k = e.key.toLowerCase();
    if (k === "b") setBypass(false);
    if (k === "q") { modState.bendHeld.sync = false; markBend("sync", false); }
    if (k === "w") { modState.bendHeld.roll = false; markBend("roll", false); }
    if (k === "e") { modState.bendHeld.rainbow = false; markBend("rainbow", false); }
    if (k === "r") { modState.bendHeld.drop = false; markBend("drop", false); }
    if (k === "t") { modState.bendHeld.melt = false; markBend("melt", false); }
    if (k === "y") { modState.bendHeld.kill = false; markBend("kill", false); }
  });

  const dropHint = document.getElementById("dropHint");
  window.addEventListener("dragover", (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    if (dropHint) dropHint.classList.add("show");
  });
  window.addEventListener("dragleave", (e) => {
    if (e.relatedTarget === null && dropHint) dropHint.classList.remove("show");
  });
  window.addEventListener("drop", async (e) => {
    if (dropHint) dropHint.classList.remove("show");
    if (!isFileDrag(e)) return;
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    if (!files.length) return;
    if (files.length === 1 && !mediaMissing().length) {
      handleFile(files[0], state.activeChan);
      return;
    }
    const patches = files.filter((f) => /\.json$/i.test(f.name));
    let rest = files.filter((f) => !/\.json$/i.test(f.name));
    if (patches.length) await loadStateFile(patches[0]);
    if (mediaMissing().length && rest.length) {
      const got = await mediaRelink(rest);
      rest = rest.filter((f) => !got.some((g) => g.file === f));
      if (got.length) {
        hooks.toast(
          "Relinked " + got.length + " file" + (got.length === 1 ? "" : "s")
          + (mediaMissing().length ? "  \u00b7  still missing " + mediaMissing().length : ""),
          !!mediaMissing().length
        );
      }
    }
    if (patches.length && !rest.length) return;
    let i = CHANNELS.indexOf(state.activeChan);
    for (const f of rest.slice(0, CHANNELS.length)) {
      handleFile(f, CHANNELS[i % CHANNELS.length], { quiet: rest.length > 1 });
      i++;
    }
    if (rest.length > 1) {
      const chList = CHANNELS.slice(0).concat(CHANNELS).slice(
        CHANNELS.indexOf(state.activeChan),
        CHANNELS.indexOf(state.activeChan) + Math.min(rest.length, 4)
      ).join(" ");
      hooks.toast(
        Math.min(rest.length, 4) + " files onto " + chList
        + (rest.length > 4 ? "  \u00b7  the other " + (rest.length - 4) + " are in the media bin" : "")
      );
    }
    for (const f of rest.slice(CHANNELS.length)) mediaEnsure(f);
  });
}
