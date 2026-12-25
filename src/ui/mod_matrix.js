/* Modulation routing matrix UI, right-click parameter mod menu, and global parameter picker/jump. */
import BI from "../interchange/index.js";
import { CHANNELS, SECTIONS, P, PLIST } from "../core/params.js";
import { PHELP } from "../core/help.js";
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { modState, ROUTE_CURVES, STRIP_PARAMS } from "../audio/mod_engine.js";
import {
  perfRec, perfKeysFor, perfTakeMoves, perfRelease, perfClearKey, perfRestoreKey,
} from "../capture/perf_take.js";
import { uiRefs, secEls, attachTip, toast, flashEl } from "./helpers.js";

export const routeAmtRefs = {};
let modMenuEl = null;
let pickEl = null;
let pickRows = [];
let pickIdx = 0;

export function secLabel(id) {
  const sd = SECTIONS.find((x) => x.id === id);
  return sd ? sd.name : String(id).toUpperCase();
}

export function destLabel(id) {
  const p = P[id];
  return p ? p.name + "  \u00b7 " + p.sec : "\u2014";
}

export function closeModMenu() {
  if (modMenuEl) { modMenuEl.remove(); modMenuEl = null; }
}

export function closeParamPicker() {
  if (!pickEl) return;
  pickEl.remove();
  pickEl = null;
  pickRows = [];
}

export function routesFor(pid) {
  return modState.routes.filter(
    (r) => r.dst === pid && (P[pid].master || !r.ch || r.ch === state.activeChan || r.ch === "AB")
  );
}

export function addRoute(srcId, dstId) {
  modState.routes.push({
    src: srcId,
    dst: dstId,
    amt: 0.3,
    ch: (P[dstId] && P[dstId].master) ? "A" : state.activeChan,
    inv: false,
    curve: 0,
  });
  renderRoutes();
  return modState.routes.length - 1;
}

export function focusModSource(id) {
  hooks.setDock("mod");
  const modCards = hooks.getModCards ? hooks.getModCards() : null;
  const c = modCards && modCards[id];
  if (c && c.card) {
    c.card.scrollIntoView({ block: "nearest", behavior: "smooth" });
    flashEl(c.card);
  }
}

export function focusParam(pid) {
  const r = uiRefs[pid], p = P[pid];
  if (!r || !p) return;
  if (STRIP_PARAMS.has(pid)) {
    document.body.classList.remove("nomix");
  } else {
    const sd = SECTIONS.find((x) => x.id === p.sec);
    const tab = sd ? { mix: "mix", layerdock: "layers", outdock: "out", perform: "perform" }[sd.zone] : null;
    if (tab) hooks.setDock(tab);
  }
  if (window.__clearFilter) window.__clearFilter();
  const lr = r.row && r.row.closest ? r.row.closest(".layrow") : null;
  if (lr) lr.classList.add("revealed");
  const sec = secEls[p.sec];
  if (sec) sec.classList.remove("collapsed");
  r.row.scrollIntoView({ block: "center", behavior: "smooth" });
  flashEl(r.row);
}

export function openParamPicker(curId, onPick, title) {
  closeParamPicker();
  const ov = document.createElement("div"); ov.className = "ppick";
  const box = document.createElement("div"); box.className = "ppbox";
  const head = document.createElement("div"); head.className = "pphead";
  const ht = document.createElement("span"); ht.textContent = title || "PATCH TO";
  head.appendChild(ht);
  if (curId && P[curId]) {
    const c = document.createElement("span"); c.className = "ppcur";
    c.textContent = "now: " + P[curId].name;
    head.appendChild(c);
  }
  const inp = document.createElement("input");
  inp.className = "ppsearch"; inp.type = "text"; inp.spellcheck = false;
  inp.placeholder = "Type a parameter, or a section name";
  const list = document.createElement("div"); list.className = "pplist";
  const note = document.createElement("div"); note.className = "ppnote";
  box.appendChild(head); box.appendChild(inp); box.appendChild(list); box.appendChild(note);
  ov.appendChild(box);
  document.body.appendChild(ov);
  pickEl = ov;

  function setIdx(i) {
    if (!pickRows.length) { note.textContent = ""; return; }
    pickIdx = Math.max(0, Math.min(pickRows.length - 1, i));
    for (let k = 0; k < pickRows.length; k++) pickRows[k].classList.toggle("sel", k === pickIdx);
    const row = pickRows[pickIdx];
    row.scrollIntoView({ block: "nearest" });
    const h = PHELP[row.dataset.pid];
    note.textContent = h || "";
  }
  function build(q) {
    q = (q || "").trim().toLowerCase();
    list.innerHTML = "";
    pickRows = [];
    const routed = new Set(modState.routes.map((r) => r.dst));
    let lastSec = null;
    for (const p of PLIST) {
      if (q && (p.name + " " + p.id + " " + secLabel(p.sec)).toLowerCase().indexOf(q) < 0) continue;
      if (p.sec !== lastSec) {
        lastSec = p.sec;
        const h = document.createElement("div"); h.className = "ppsec"; h.textContent = secLabel(p.sec);
        list.appendChild(h);
      }
      const r = document.createElement("div");
      r.className = "pprow" + (p.id === curId ? " on" : "");
      r.dataset.pid = p.id;
      const n = document.createElement("span"); n.className = "ppname"; n.textContent = p.name;
      r.appendChild(n);
      if (p.master) { const t = document.createElement("i"); t.className = "ppmaster"; t.textContent = "MASTER"; r.appendChild(t); }
      if (routed.has(p.id)) { const t = document.createElement("i"); t.className = "pptag"; t.textContent = "PATCHED"; r.appendChild(t); }
      const idx = pickRows.length;
      r.onclick = () => { onPick(p.id); closeParamPicker(); };
      r.onmouseenter = () => setIdx(idx);
      list.appendChild(r);
      pickRows.push(r);
    }
    if (!pickRows.length) {
      const e = document.createElement("div"); e.className = "ppempty";
      e.textContent = "Nothing matches that";
      list.appendChild(e);
      note.textContent = "";
      return;
    }
    const at = pickRows.findIndex((r) => r.dataset.pid === curId);
    setIdx(at >= 0 ? at : 0);
  }
  build("");
  inp.addEventListener("input", () => build(inp.value));
  inp.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "ArrowDown") { e.preventDefault(); setIdx(pickIdx + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setIdx(pickIdx - 1); }
    else if (e.key === "PageDown") { e.preventDefault(); setIdx(pickIdx + 10); }
    else if (e.key === "PageUp") { e.preventDefault(); setIdx(pickIdx - 10); }
    else if (e.key === "Enter") {
      e.preventDefault();
      if (pickRows[pickIdx]) { onPick(pickRows[pickIdx].dataset.pid); closeParamPicker(); }
    } else if (e.key === "Escape") { e.preventDefault(); closeParamPicker(); }
  });
  ov.addEventListener("mousedown", (e) => { if (e.target === ov) closeParamPicker(); });
  setTimeout(() => inp.focus(), 0);
}

export function openParamJump() {
  openParamPicker(null, (pid) => {
    focusParam(pid);
    const p = P[pid];
    if (p) toast(p.name + "  \u00b7  " + secLabel(p.sec));
  }, "FIND A PARAMETER");
}

function takeMenuItems(m, p) {
  if (!perfRec.data.length) return;
  const keys = perfKeysFor(p);
  const held = keys.filter((k) => perfRec.held.has(k));
  const moves = keys.filter((k) => perfTakeMoves(k));
  const orig = perfRec.orig ? keys.filter((k) => BI.takeLane(perfRec.orig, k).length > 1 || moves.indexOf(k) >= 0) : [];
  if (!held.length && !moves.length && !orig.length) return;
  const sep = document.createElement("div"); sep.className = "mmsep"; sep.textContent = "TAKE";
  m.appendChild(sep);
  const item = (label, tip, fn) => {
    const b = document.createElement("div"); b.className = "mmrow";
    b.textContent = label;
    attachTip(b, label, tip);
    b.onclick = (e) => { e.stopPropagation(); fn(); closeModMenu(); };
    m.appendChild(b);
  };
  if (held.length) {
    item(
      "RELEASE TO TAKE",
      "Hands this control back to the take" + (perfRec.dub ? ", writing in what you did with it while you held it." : "."),
      () => { for (const k of held) perfRelease(k); }
    );
  }
  if (moves.length) {
    item(
      "CLEAR ITS MOVEMENT",
      "The take stops moving this control: it holds where it is now for the whole take. Everything else in the take is untouched, and RESTORE puts the movement back.",
      () => { for (const k of moves) perfClearKey(k); toast("Cleared " + p.name + " from the take"); }
    );
  }
  if (orig.length) {
    item(
      "RESTORE ORIGINAL MOVEMENT",
      "Puts back this control's movement as the take was first recorded or imported, undoing any overdub or clear on it.",
      () => { for (const k of orig) perfRestoreKey(k); toast("Restored " + p.name + "'s original movement"); }
    );
  }
}

export function openModMenu(ev, p) {
  closeModMenu();
  const m = document.createElement("div");
  m.className = "modmenu";
  modMenuEl = m;
  const head = document.createElement("div");
  head.className = "mmhead";
  head.textContent = p.name + (p.master ? "  \u00b7 MASTER" : "  \u00b7 CH " + state.activeChan);
  m.appendChild(head);

  const existing = routesFor(p.id);
  if (existing.length) {
    for (const r of existing) {
      const row = document.createElement("div");
      row.className = "mmrow existing";
      const nm = modState.MODSRC.find((x) => x.id === r.src);
      row.innerHTML = "<span>\u25cf " + (nm ? nm.name : r.src) + "</span>";
      const amt = document.createElement("input");
      amt.type = "range"; amt.min = -1; amt.max = 1; amt.step = 0.01; amt.value = r.amt;
      amt.addEventListener("input", () => {
        r.amt = parseFloat(amt.value);
        const live = routeAmtRefs[modState.routes.indexOf(r)];
        if (live) { live.slider.value = r.amt; live.val.textContent = r.amt.toFixed(2); }
      });
      amt.addEventListener("change", () => renderRoutes());
      amt.addEventListener("click", (e) => e.stopPropagation());
      const del = document.createElement("button");
      del.textContent = "\u2715";
      del.onclick = (e) => {
        e.stopPropagation();
        modState.routes.splice(modState.routes.indexOf(r), 1);
        renderRoutes();
        closeModMenu();
      };
      row.appendChild(amt); row.appendChild(del);
      m.appendChild(row);
    }
    const sep = document.createElement("div"); sep.className = "mmsep"; sep.textContent = "ADD ANOTHER";
    m.appendChild(sep);
  }

  {
    const b = document.createElement("div");
    b.className = "mmrow anim";
    b.textContent = "\u2726  ANIMATE \u2014 new LFO just for this";
    b.onclick = (e) => { e.stopPropagation(); if (window.__animateParam) window.__animateParam(p.id); closeModMenu(); };
    m.appendChild(b);
  }

  const MMGROUP = [
    ["MODULATORS", (x) => x.type === "lfo" || x.type === "env" || x.type === "macro"],
    ["AUDIO TAPS", (x) => x.type === "audtap"],
    ["AUDIO BANDS", (x) => ["bass", "mid", "high"].indexOf(x.id) >= 0],
    ["PICTURE", (x) => ["motion", "bright", "cut"].indexOf(x.id) >= 0],
    ["SIGNALS", (x) => ["chaos", "drift", "spike"].indexOf(x.id) >= 0],
  ];
  const ordered = [];
  for (const [label, test] of MMGROUP) {
    const hits = modState.MODSRC.filter(test);
    if (hits.length) ordered.push([label, hits]);
  }
  const placed = new Set(ordered.flatMap((g) => g[1].map((x) => x.id)));
  const rest = modState.MODSRC.filter((x) => !placed.has(x.id));
  if (rest.length) ordered.push(["OTHER", rest]);

  const flat = [];
  for (const [label, group] of ordered) {
    flat.push({ head: label });
    for (const src of group) flat.push({ src });
  }
  for (const item of flat) {
    if (item.head) {
      const gh = document.createElement("div");
      gh.className = "mmgroup"; gh.textContent = item.head;
      m.appendChild(gh);
      continue;
    }
    const src = item.src;
    const used = modState.routes.filter((r) => r.src === src.id);
    const b = document.createElement("div");
    b.className = "mmrow " + (used.length ? "used" : "free");
    const nm = document.createElement("span");
    nm.className = "mmname"; nm.textContent = src.name;
    b.appendChild(nm);
    const tag = document.createElement("span");
    if (used.length) {
      tag.className = "mmuse";
      tag.textContent = used.length === 1 ? "1 DEST" : used.length + " DESTS";
      const names = used.map((r) => {
        const q = P[r.dst];
        return (q ? q.name : r.dst) + (r.ch && P[r.dst] && !P[r.dst].master ? " (" + r.ch + ")" : "");
      });
      attachTip(b, src.name, "Already driving " + names.join(", ") + ".",
        "Clicking adds another destination; a modulator can drive as many as you like.");
    } else {
      tag.className = "mmfree";
      tag.textContent = "FREE";
      attachTip(b, src.name, "Not patched to anything yet.");
    }
    b.appendChild(tag);
    b.onclick = (e) => {
      e.stopPropagation();
      modState.routes.push({ src: src.id, dst: p.id, amt: 0.3, ch: (p.master ? "A" : state.activeChan) });
      renderRoutes();
      closeModMenu();
      toast(src.name + " \u2192 " + p.name);
    };
    m.appendChild(b);
  }
  takeMenuItems(m, p);
  document.body.appendChild(m);
  const w = m.offsetWidth || 236;
  const h = Math.min(m.scrollHeight, Math.round(window.innerHeight * 0.72));
  m.style.left = Math.max(6, Math.min(ev.clientX, window.innerWidth - w - 8)) + "px";
  m.style.top = Math.max(6, Math.min(ev.clientY, window.innerHeight - h - 8)) + "px";
}

export function renderRoutes() {
  if (typeof document === "undefined") return;
  const routesDiv = document.getElementById("routes");
  if (!routesDiv) return;
  for (const k in routeAmtRefs) delete routeAmtRefs[k];
  routesDiv.innerHTML = "";
  modState.routes.forEach((r, i) => {
    const row = document.createElement("div"); row.className = "mrow";
    const src = document.createElement("select"); src.className = "src";
    for (const m of modState.MODSRC) {
      const o = document.createElement("option"); o.value = m.id; o.textContent = m.name; src.appendChild(o);
    }
    src.value = r.src;
    src.onchange = () => { r.src = src.value; };

    const go = document.createElement("button"); go.className = "rgo"; go.textContent = "\u25ce";
    attachTip(go, "SHOW THIS SOURCE", "Jumps to the MOD page and flashes this modulator's card, so you can see what it is doing and what else it is driving.");
    go.onclick = () => focusModSource(r.src);

    const dst = document.createElement("button"); dst.className = "dst";
    const dstLabel = () => { dst.textContent = destLabel(r.dst); };
    dstLabel();
    attachTip(dst, "DESTINATION", "Which parameter this route drives. Click to search the whole list by name or section.");
    dst.onclick = () => openParamPicker(r.dst, (id) => {
      r.dst = id; dstLabel(); syncChanSel();
    }, "ROUTE DESTINATION");

    const chSel = document.createElement("select"); chSel.className = "rch";
    for (const c of CHANNELS.concat(["AB"])) {
      const o = document.createElement("option"); o.value = c; o.textContent = (c === "AB" ? "ALL" : c); chSel.appendChild(o);
    }
    chSel.value = r.ch || "A";
    chSel.title = "Which channel this route modulates";
    chSel.onchange = () => { r.ch = chSel.value; };
    const syncChanSel = () => { chSel.style.visibility = (P[r.dst] && P[r.dst].master) ? "hidden" : "visible"; };
    syncChanSel();

    const amt = document.createElement("input");
    amt.type = "range"; amt.min = -1; amt.max = 1; amt.step = 0.01; amt.value = r.amt;
    const av = document.createElement("span"); av.className = "mamt"; av.textContent = (+r.amt).toFixed(2);
    amt.addEventListener("input", () => { r.amt = parseFloat(amt.value); av.textContent = r.amt.toFixed(2); });
    routeAmtRefs[modState.routes.indexOf(r)] = { slider: amt, val: av };

    const inv = document.createElement("button"); inv.className = "rinv"; inv.textContent = "INV";
    inv.classList.toggle("on", !!r.inv);
    attachTip(inv, "INVERT", "Flips this route only. The same source can push one parameter up while pulling another down.");
    inv.onclick = () => { r.inv = !r.inv; inv.classList.toggle("on", !!r.inv); };

    const cv = document.createElement("select"); cv.className = "rcurve";
    const ac = document.createElement("button"); ac.className = "racbtn"; ac.textContent = "AC";
    ac.classList.toggle("on", !!r.ac);
    attachTip(
      ac, "AC COUPLE",
      "Removes the slow-moving part of this source and passes only what is changing. An envelope becomes a pair of spikes, a slow LFO becomes almost nothing, and anything fast passes intact. It turns any source into its own derivative, which roughly doubles what the matrix can say.",
      "Shift-click to slow the corner frequency, so more of the movement survives."
    );
    ac.onclick = (e) => {
      if (e.shiftKey) {
        r.acHz = ((r.acHz || 0.5) <= 0.15) ? 1 : Math.max(0.05, (r.acHz || 0.5) - 0.25);
        toast("AC corner " + (0.4 + r.acHz * 12).toFixed(1) + " Hz");
        return;
      }
      r.ac = !r.ac;
      r.acS = undefined;
      ac.classList.toggle("on", !!r.ac);
    };
    ROUTE_CURVES.forEach((n, ci) => { const o = document.createElement("option"); o.value = ci; o.textContent = n; cv.appendChild(o); });
    cv.value = r.curve || 0;
    attachTip(cv, "RESPONSE CURVE", "How the source's travel maps onto this destination. LIN is straight through, EXP holds back until the source is near its extremes, LOG does the opposite, S eases both ends, STEP quantises into four levels.");
    cv.onchange = () => { r.curve = parseInt(cv.value, 10); };

    const rm = document.createElement("button"); rm.className = "rm"; rm.textContent = "\u2715";
    rm.onclick = () => { modState.routes.splice(i, 1); renderRoutes(); };

    row.appendChild(go); row.appendChild(src); row.appendChild(chSel); row.appendChild(dst);
    row.appendChild(inv); row.appendChild(cv); row.appendChild(ac); row.appendChild(amt);
    row.appendChild(av); row.appendChild(rm);
    routesDiv.appendChild(row);
  });
}

export function initModMatrix() {
  hooks.renderRoutes = renderRoutes;
  hooks.addRoute = addRoute;
  hooks.focusParam = focusParam;
  hooks.findParam = openParamJump;
  window.__findParam = openParamJump;

  document.addEventListener("click", closeModMenu);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModMenu(); });

  const btnAdd = document.getElementById("btnAddRoute");
  if (btnAdd) btnAdd.onclick = () => { addRoute("lfo1", "hWobble"); };
}
