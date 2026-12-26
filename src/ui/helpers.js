/* Shared UI state registries, tooltips, toasts, menus, number formatting, and typeable readouts. */
import { CHANNELS } from "../core/params.js";
import { state, getBase, setBase } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { modState } from "../audio/mod_engine.js";
import { pushHistory, armGesture } from "../presets/undo.js";

export const uiRefs = {};
export const secEls = {};
export const zoneEls = {};
export const toggleRefs = {};
export const tapeBtnRefs = [];
export const stripInvBtns = {};
export const stripMelt = [];

let tipEl = null;
let tipTimer = null;

export function closeMenus(except) {
  if (typeof document === "undefined") return;
  for (const m of document.querySelectorAll(".menu")) {
    if (m !== except) m.classList.remove("open");
  }
}

export function hideTip() {
  if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
  if (tipEl) tipEl.style.display = "none";
}

export function showTip(el, titleOrObj, body, foot) {
  if (!tipEl) tipEl = document.getElementById("tip");
  if (!tipEl) return;
  const parts = (titleOrObj && typeof titleOrObj === "object")
    ? titleOrObj
    : { title: titleOrObj, body, foot };
  const nodes = [];
  if (parts.title) {
    const b = document.createElement("b");
    b.textContent = String(parts.title);
    nodes.push(b);
  }
  if (parts.body) nodes.push(document.createTextNode(String(parts.body)));
  if (parts.foot) {
    const i = document.createElement("i");
    i.textContent = String(parts.foot);
    nodes.push(i);
  }
  tipEl.replaceChildren(...nodes);
  tipEl.style.display = "block";
  const r = el.getBoundingClientRect();
  const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  let x = r.left, y = r.bottom + 7;
  if (x + w > innerWidth - 8) x = Math.max(8, innerWidth - w - 8);
  if (y + h > innerHeight - 8) y = Math.max(8, r.top - h - 7);
  tipEl.style.left = x + "px";
  tipEl.style.top = y + "px";
}

export function attachTip(el, title, body, foot) {
  el.addEventListener("mouseenter", () => {
    if (tipTimer) clearTimeout(tipTimer);
    tipTimer = setTimeout(() => {
      showTip(el, title || "", body || "", foot || "");
    }, 620);
  });
  el.addEventListener("mouseleave", hideTip);
  el.addEventListener("mousedown", hideTip);
}

export function wireDataTips(root) {
  for (const el of (root || document).querySelectorAll("[data-tip]")) {
    if (el.__tipped) continue;
    el.__tipped = true;
    attachTip(el, el.dataset.tipTitle || "", el.dataset.tip);
  }
}

export function wireMenus() {
  for (const m of document.querySelectorAll(".menu")) {
    const btn = m.querySelector(".menubtn");
    if (!btn || btn.__wired) continue;
    btn.__wired = true;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const open = m.classList.contains("open");
      closeMenus();
      if (!open) m.classList.add("open");
      hideTip();
    });
    const panel = m.querySelector(".menupanel");
    panel.addEventListener("click", (e) => e.stopPropagation());
    const sticky = m.classList.contains("sticky") || m.id === "mnuRnd";
    panel.addEventListener("change", () => { if (!sticky) { closeMenus(); hideTip(); } });
    if (!sticky) {
      for (const b of panel.querySelectorAll("button")) {
        b.addEventListener("click", () => { closeMenus(); hideTip(); });
      }
    }
  }
  window.addEventListener("click", () => closeMenus());
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenus(); });
}

export function toast(msg, err) {
  if (typeof document === "undefined") return;
  const host = document.getElementById("toast");
  if (!host) return;
  const d = document.createElement("div");
  d.className = "toastmsg" + (err ? " err" : "");
  d.textContent = msg;
  host.appendChild(d);
  setTimeout(() => d.remove(), 4200);
}

export function fmt(_p, v) {
  const a = Math.abs(v);
  if (a >= 10) return v.toFixed(1);
  if (a > 0 && a < 0.01) {
    return v.toFixed(a < 0.0001 ? 6 : 5).replace(/0+$/, "").replace(/\.$/, "");
  }
  return v.toFixed(2);
}

export function setReadout(el, text) {
  if (!el) return;
  if (el.tagName === "INPUT") {
    if (document.activeElement === el) return;
    el.value = text;
  } else {
    el.textContent = text;
  }
}

export function makeNumField(el, o) {
  el.type = "text";
  el.inputMode = "decimal";
  el.autocomplete = "off";
  el.spellcheck = false;
  if (o.label) el.setAttribute("aria-label", o.label);
  if (o.title) el.title = o.title;
  let held = "", shown = "";
  const show = () => { el.value = shown = o.fmt(o.get()); if (o.after) o.after(); };
  const commit = () => {
    if (el.value === shown) return;
    const v = o.parse ? o.parse(el.value) : parseFloat(String(el.value).replace(/[^0-9.+\-eE]/g, ""));
    if (isFinite(v)) o.set(Math.min(o.max, Math.max(o.min, v)));
    show();
    held = el.value;
  };
  el.addEventListener("focus", () => { held = el.value; el.select(); });
  el.addEventListener("pointerdown", () => { armGesture(); });
  el.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") { commit(); el.blur(); }
    else if (e.key === "Escape") { el.value = held; el.blur(); }
  });
  el.addEventListener("blur", commit);
  show();
  return show;
}

export function lfoHz(hz) {
  if (hz >= 1) return hz.toFixed(2);
  if (hz >= 0.01) return hz.toFixed(3);
  return hz.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
}

export function lfoPeriod(hz) {
  if (!(hz > 0)) return "";
  const sec = 1 / hz;
  if (sec < 4) return "";
  if (sec < 90) return sec.toFixed(1) + "s / cycle";
  if (sec < 5400) return (sec / 60).toFixed(1) + "min / cycle";
  return (sec / 3600).toFixed(2) + "h / cycle";
}

export function lfoNote(m) {
  const hz = m.rate;
  if (!(hz > 0)) return "Hz";
  if (m.sync > 0) {
    const lim = (state.engineRate > 0 ? state.engineRate : 60) / 2;
    const base = hz >= 1 ? hz.toFixed(2) + "Hz  \u00b7  " + Math.round(state.bpm) + " BPM"
      : (lfoPeriod(hz) || hz.toFixed(3) + "Hz");
    return base + (hz > lim ? "  \u00b7  faster than the frame rate can draw: aliases" : "");
  }
  return lfoPeriod(hz) || "Hz";
}

export function makeReadoutField(p, el, slider) {
  el.type = "text";
  el.inputMode = "decimal";
  el.autocomplete = "off";
  el.spellcheck = false;
  el.setAttribute("aria-label", p.name + " value");
  el.title = "Type a value \u2014 " + fmt(p, p.min) + " to " + fmt(p, p.max);
  let held = el.value;
  const put = (v) => {
    v = Math.min(p.max, Math.max(p.min, v));
    slider.value = v;
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    setBase(p.id, v);
    el.value = fmt(p, v);
  };
  const commit = () => {
    const v = parseFloat(String(el.value).replace(/[^0-9.+\-eE]/g, ""));
    if (!isFinite(v)) { el.value = held; return; }
    put(v);
    held = el.value;
  };
  el.addEventListener("focus", () => { held = el.value; el.select(); });
  el.addEventListener("pointerdown", () => { armGesture(); });
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { commit(); el.blur(); return; }
    if (e.key === "Escape") { el.value = held; el.blur(); return; }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const step = (p.max - p.min) / (e.shiftKey ? 400 : 40);
      const shown = fmt(p, getBase(p.id));
      const typed = parseFloat(el.value);
      const cur = (String(el.value).trim() !== shown && isFinite(typed)) ? typed : getBase(p.id);
      put(cur + (e.key === "ArrowUp" ? step : -step));
    }
  });
  el.addEventListener("blur", commit);
  el.addEventListener("dblclick", (e) => e.stopPropagation());
  return el;
}

export function resetParam(p, toMin) {
  const v = toMin ? p.min : p.def;
  pushHistory();
  setBase(p.id, v);
  if (p.master) modState.morphOverride.add("M:" + p.id);
  else if (state.linkChans) { for (const ch of CHANNELS) modState.morphOverride.add(ch + ":" + p.id); }
  else modState.morphOverride.add(state.activeChan + ":" + p.id);
  const r = uiRefs[p.id];
  if (r) { r.slider.value = v; setReadout(r.val, fmt(p, v)); }
}

export function flashEl(el) {
  if (!el) return;
  el.classList.remove("flash");
  void el.offsetWidth;
  el.classList.add("flash");
  setTimeout(() => el.classList.remove("flash"), 1600);
}

export function initUiHelpers() {
  tipEl = document.getElementById("tip");
  hooks.toast = toast;
  hooks.attachTip = attachTip;
  hooks.fmt = fmt;
  hooks.setReadout = setReadout;
  hooks.getUiRefs = () => uiRefs;
  hooks.closeMenus = closeMenus;

  window.addEventListener("scroll", hideTip, true);
  window.addEventListener("error", (e) => { toast("Error: " + e.message, true); });

  const WHEEL_DWELL = 200;
  let wheelSel = null, wheelSince = 0, wheelAcc = 0;
  document.addEventListener("mouseover", (e) => {
    const s = e.target && e.target.closest ? e.target.closest("select") : null;
    if (s === wheelSel) return;
    wheelSel = s;
    wheelSince = performance.now();
    wheelAcc = 0;
  }, true);
  document.addEventListener("wheel", (e) => {
    const s = e.target && e.target.closest ? e.target.closest("select") : null;
    if (!s || s.disabled || s !== wheelSel) return;
    if (performance.now() - wheelSince < WHEEL_DWELL) return;
    const n = s.options.length;
    if (n < 2) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
    wheelAcc += e.deltaY * unit;
    if (Math.abs(wheelAcc) < 40) return;
    const dir = wheelAcc > 0 ? 1 : -1;
    wheelAcc = 0;
    const i = Math.max(0, Math.min(n - 1, s.selectedIndex + dir));
    if (i === s.selectedIndex) return;
    s.selectedIndex = i;
    s.dispatchEvent(new Event("change", { bubbles: true }));
  }, { passive: false });
}
