/* Dock tabs, dragbar/fold, PERFORM dock, TEXT editor dock, mobile tabs, engine menu controls, and first-run notice. */
import { BENDR_VERSION } from "../core/version.js";
import { CHANNELS, P } from "../core/params.js";
import { state, getBase, setBase, SNAP_N } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { ASPECTS, setProcRes, flushBuffers } from "../gl/targets.js";
import { sizeCanvas, markSizeDirty, setPerfMode } from "../gl/renderer.js";
import { setAudioMode } from "../audio/engine.js";
import { modState } from "../audio/mod_engine.js";
import { TXT_PARAM, TXT_CTRL } from "../sources/text.js";
import { SRC, curSource, stopCam, syncChanInputUI } from "../sources/manager.js";
import { initPatch } from "../presets/serializer.js";
import { getSnapStoreArm, setSnapStoreArm, refreshSnapUI } from "../capture/snapshots.js";
import {
  PERF_HZ, perfRec, perfStart, perfStop, perfPlay, perfSeek, perfClear, perfChanged,
  perfReleaseAll, perfSetIn, perfSetOut, perfClearRange, refreshPerfUI, refreshMarksUI,
} from "../capture/perf_take.js";
import { buildMediaUI } from "../io/api.js";
import { uiRefs, attachTip, toast, fmt, setReadout, wireMenus, wireDataTips } from "./helpers.js";
import { setTopology, refreshLayerUI } from "./mix_strip.js";
import { drawModPage } from "./mod_page.js";
import { refreshUI, refreshToggles } from "./panel.js";
import { renderRoutes } from "./mod_matrix.js";

export function refreshDockTabs() {
  const cur = curSource();
  if (!cur) return;
  for (const [tab, mode, pane, note] of [["text", "text", "textdock", "textNeedsSrc"], ["glsl", "glsl", "glsldock", "glslNeedsSrc"]]) {
    const b = document.querySelector('#dockTabs button[data-dock="' + tab + '"]');
    if (!b) continue;
    const ok = cur.mode === mode;
    b.classList.toggle("dim", !ok);
    const td = document.getElementById(pane);
    if (td) td.classList.toggle("notext", !ok);
    const n = document.getElementById(note);
    if (n) n.style.display = ok ? "none" : "block";
  }
}

export function syncTextEditor() {
  const cur = curSource();
  if (!cur) return;
  const T = cur.text;
  const ce = document.getElementById("textEdChan");
  if (ce) ce.textContent = "\u2014 CHANNEL " + state.activeChan;
  for (const [id, key] of TXT_CTRL) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.value = TXT_PARAM[key] ? getBase(TXT_PARAM[key], state.activeChan) : T[key];
  }
}

export function setDock(t) {
  const cur = curSource();
  if (cur && t === "text" && cur.mode !== "text") {
    toast("Channel " + state.activeChan + " is not a text source \u2014 pick TEXT under SOURCE first", true);
    t = state.dockTab === "text" ? "matrix" : state.dockTab;
  }
  if (cur && t === "glsl" && cur.mode !== "glsl") {
    toast("Channel " + state.activeChan + " is not a shader source \u2014 pick SHADER under SOURCE first", true);
    t = state.dockTab === "glsl" ? "matrix" : state.dockTab;
  }
  state.dockTab = t;
  document.querySelectorAll(".layrow.revealed").forEach((e) => e.classList.remove("revealed"));
  const map = {
    mix: "mixdock", layers: "layerdock", matrix: "matrix", mod: "modgrid",
    text: "textdock", glsl: "glsldock", out: "outdock", scope: "scopedock",
    audio: "audiodock", perform: "performdock",
  };
  for (const k in map) {
    const el = document.getElementById(map[k]);
    if (el) el.classList.toggle("on", k === t);
  }
  document.querySelectorAll("#dockTabs button[data-dock]").forEach((b) => b.classList.toggle("on", b.dataset.dock === t));
  const hint = document.getElementById("dockHint");
  if (hint) {
    hint.textContent = t === "mod" ? "right-click any parameter to patch it"
      : t === "text" ? "typing here never triggers shortcuts"
      : t === "perform" ? "shift and a number recalls a snapshot \u00b7 Q W E R T Y hold the pads"
      : t === "mix" ? "the faders themselves are on the strip under the picture"
      : t === "layers" ? "the crosspoint decides which channel feeds which layer \u00b7 bottom layer first"
      : t === "audio" ? "band ranges decide what each modulator is listening for"
      : t === "out" ? "the display and the glass in front of it, shared by every channel"
      : t === "scope" ? "what the signal actually looks like, and what is inside the machine"
      : "patch sources into any parameter";
  }
  if (t === "text") syncTextEditor();
  refreshDockTabs();
}

export function initTextEditor() {
  for (const [id, key, kind] of TXT_CTRL) {
    const el = document.getElementById(id);
    if (!el) continue;
    const handler = () => {
      const cur = curSource();
      if (!cur) return;
      const T = cur.text;
      if (TXT_PARAM[key]) {
        setBase(TXT_PARAM[key], parseFloat(el.value), state.activeChan);
        const r = uiRefs[TXT_PARAM[key]];
        if (r) {
          r.slider.value = getBase(TXT_PARAM[key], state.activeChan);
          setReadout(r.val, fmt(P[TXT_PARAM[key]], getBase(TXT_PARAM[key], state.activeChan)));
        }
      } else {
        T[key] = (kind === "f") ? parseFloat(el.value) : el.value;
      }
      if (cur.mode !== "text") {
        stopCam(state.activeChan);
        cur.mode = "text";
        cur.name = "text";
        syncChanInputUI();
      }
    };
    el.addEventListener("input", handler);
    el.addEventListener("change", handler);
  }
}

export function buildPerformDock() {
  const host = document.getElementById("pfmain");
  if (!host) return;
  host.innerHTML = "";

  const colA = document.createElement("div"); colA.className = "pfcol";
  const hA = document.createElement("h4"); hA.textContent = "SNAPSHOTS"; colA.appendChild(hA);
  const grid = document.createElement("div"); grid.className = "snapgrid";
  for (let i = 0; i < SNAP_N; i++) {
    const b = document.createElement("button");
    b.id = "snap" + i; b.className = "snapbtn"; b.textContent = (i + 1);
    attachTip(
      b, "SNAPSHOT " + (i + 1),
      "Click to recall this slot, gliding every control from where it is now to where the slot says. Arm STORE first to save into it instead.",
      "Keyboard: shift+" + (i + 1) + ". A filled slot is outlined."
    );
    b.onclick = () => { if (window.__snapHit) window.__snapHit(i); };
    grid.appendChild(b);
  }
  colA.appendChild(grid);
  const rowA = document.createElement("div"); rowA.className = "trow";
  const sb = document.createElement("button"); sb.id = "snapStoreBtn"; sb.textContent = "STORE";
  attachTip(sb, "STORE", "Arm this, then click a slot to write the whole rig into it. It disarms itself afterwards.");
  sb.onclick = () => { setSnapStoreArm(!getSnapStoreArm()); refreshSnapUI(); };
  const cl = document.createElement("button"); cl.textContent = "CLEAR ALL";
  attachTip(cl, "CLEAR ALL", "Empties all eight slots.");
  cl.onclick = () => { for (let i = 0; i < SNAP_N; i++) state.snapSlots[i] = null; refreshSnapUI(); toast("Snapshots cleared"); };
  rowA.appendChild(sb); rowA.appendChild(cl);
  colA.appendChild(rowA);

  const colG = document.createElement("div"); colG.className = "pfcol";
  const hG = document.createElement("h4"); hG.textContent = "GLIDE"; colG.appendChild(hG);
  const gv = document.createElement("div");
  gv.style.cssText = "color:var(--cyan); font-size:15px; letter-spacing:1px; padding:2px 0 4px;";
  gv.textContent = state.snapGlide.toFixed(2) + "s";
  const gs = document.createElement("input");
  gs.type = "range"; gs.min = 0; gs.max = 12; gs.step = 0.05; gs.value = state.snapGlide;
  gs.style.width = "170px";
  attachTip(gs, "GLIDE", "How long a snapshot recall takes to travel. At zero it is a hard cut, like a preset; wound up it becomes a slow transformation of the whole rig, and is the most musical control in here.");
  gs.addEventListener("input", () => { state.snapGlide = parseFloat(gs.value); gv.textContent = state.snapGlide.toFixed(2) + "s"; });
  colG.appendChild(gv); colG.appendChild(gs);

  const colB = document.createElement("div"); colB.className = "pfcol";
  const hB = document.createElement("h4"); hB.textContent = "PERFORMANCE RECORDER"; colB.appendChild(hB);
  const rowB = document.createElement("div"); rowB.className = "trow"; rowB.style.minWidth = "300px";
  const rb = document.createElement("button"); rb.id = "perfRecBtn"; rb.textContent = "\u25cf REC";
  attachTip(rb, "RECORD PERFORMANCE", "Writes down every control you move, twenty-four times a second, storing only what changed. Not video — gestures.", "Because it is gestures, you can play the take back against completely different footage.");
  rb.onclick = () => { if (perfRec.mode === "rec") perfStop(); else perfStart(); };
  const pb = document.createElement("button"); pb.id = "perfPlayBtn"; pb.textContent = "\u25b6 PLAY";
  attachTip(pb, "PLAY TAKE", "Replays the recorded take, moving the controls as you moved them. Touching anything while it plays fights the playback, which is a perfectly good way to perform over your own take.");
  pb.onclick = () => { if (perfRec.mode === "play") perfStop(); else perfPlay(); };
  const lb = document.createElement("button"); lb.id = "perfLoopBtn"; lb.textContent = "LOOP";
  attachTip(lb, "LOOP TAKE", "Runs the take round and round instead of stopping at the end.");
  lb.onclick = () => { perfRec.loop = !perfRec.loop; refreshPerfUI(); };
  const cb = document.createElement("button"); cb.textContent = "CLR";
  attachTip(cb, "CLEAR TAKE", "Throws the recorded take away.");
  cb.onclick = () => { perfClear(); toast("Take cleared"); };
  rowB.appendChild(rb); rowB.appendChild(pb); rowB.appendChild(lb); rowB.appendChild(cb);
  colB.appendChild(rowB);

  const rowE = document.createElement("div"); rowE.className = "trow"; rowE.style.minWidth = "300px";
  const db = document.createElement("button"); db.id = "perfDubBtn"; db.textContent = "OVERDUB";
  attachTip(db, "OVERDUB",
    "While a take plays, any control you touch is taken over: playback stops moving it and leaves everything else running. With OVERDUB on, what you do with it is written into the take when you let go of it with RELEASE, over the stretch you held it, and the take carries on from there exactly as it was.",
    "With OVERDUB off, taking over is a rehearsal: RELEASE hands the control back and the take is unchanged.");
  db.onclick = () => { perfRec.dub = !perfRec.dub; refreshPerfUI(); };
  const hb = document.createElement("button"); hb.id = "perfRelBtn"; hb.textContent = "RELEASE";
  attachTip(hb, "RELEASE", "Hands every control you have taken over back to the take. Right-click a single control to release just that one.");
  hb.onclick = () => perfReleaseAll(false);
  const ib = document.createElement("button"); ib.textContent = "IN";
  attachTip(ib, "LOOP IN", "Marks the start of a passage at the playhead. With LOOP on, playback goes round just the passage between IN and OUT.");
  ib.onclick = perfSetIn;
  const ob = document.createElement("button"); ob.textContent = "OUT";
  attachTip(ob, "LOOP OUT", "Marks the end of the passage at the playhead.");
  ob.onclick = perfSetOut;
  const xb = document.createElement("button"); xb.textContent = "\u2715";
  attachTip(xb, "WHOLE TAKE", "Forgets the passage: LOOP goes round the whole take again.");
  xb.onclick = perfClearRange;
  rowE.appendChild(db); rowE.appendChild(hb); rowE.appendChild(ib); rowE.appendChild(ob); rowE.appendChild(xb);
  colB.appendChild(rowE);

  const sc = document.createElement("input"); sc.type = "range"; sc.id = "perfScrub";
  sc.min = 0; sc.max = 1; sc.step = 1 / PERF_HZ; sc.value = 0; sc.style.width = "300px";
  attachTip(sc, "TAKE POSITION", "Where the take is. Drag to move through it: every control, and the source on every channel, jumps to where the take had them.", "A feedback loop's memory starts again at a jump, because what it held came from frames that were not drawn.");
  sc.addEventListener("input", () => { if (perfRec.data.length) perfSeek(parseFloat(sc.value)); });
  colB.appendChild(sc);

  const mk = document.createElement("select"); mk.id = "perfMarks"; mk.style.maxWidth = "300px";
  attachTip(mk, "MARKS", "Named places in the take (a take from another app marks its shots here). Pick one to jump to it.", "LOOP MARK sets the passage to the marked stretch the playhead is in.");
  mk.onchange = () => {
    const i = parseInt(mk.value, 10);
    if (!isNaN(i) && perfRec.marks[i]) perfSeek(perfRec.marks[i].t);
    mk.value = "";
  };
  const lm = document.createElement("button"); lm.textContent = "LOOP MARK";
  attachTip(lm, "LOOP MARK", "Sets the loop passage to the marked stretch the playhead is in, and turns LOOP on.");
  lm.onclick = () => {
    const ms = perfRec.marks; if (!ms.length) return;
    let i = 0;
    for (let j = 0; j < ms.length; j++) if (ms[j].t <= perfRec.t + 1e-6) i = j;
    perfRec.range = [ms[i].t, ms[i + 1] ? ms[i + 1].t : perfRec.len];
    perfRec.loop = true;
    perfChanged();
    refreshPerfUI();
  };
  const rowM = document.createElement("div"); rowM.className = "trow";
  rowM.appendChild(mk); rowM.appendChild(lm);
  colB.appendChild(rowM);

  const stt = document.createElement("div");
  stt.id = "perfState";
  stt.style.cssText = "color:var(--cyan); font-size:11px; letter-spacing:2px; padding:5px 0 0;";
  stt.textContent = "NO TAKE";
  colB.appendChild(stt);

  const note = document.createElement("div");
  note.className = "pfnote";
  note.textContent = "Snapshots hold the whole rig — all four channels, every bus, every mode — and GLIDE decides how long it takes to get there. The recorder captures the moves rather than the picture, so a take built slowly over an hour can be replayed in real time, against other footage, and recorded out.";

  host.appendChild(colA); host.appendChild(colG); host.appendChild(colB); host.appendChild(note);
  refreshSnapUI();
  refreshPerfUI();
  buildMediaUI();
  refreshMarksUI();
}

export function firstRunNotice() {
  let seen = false;
  try { seen = localStorage.getItem("bendr.seen") === "1"; } catch (_) {}
  if (seen) return;
  const wrap = document.createElement("div");
  wrap.id = "firstrun";
  wrap.innerHTML =
    "<div class='frbox'>"
    + "<h3>BEFORE YOU START</h3>"
    + "<p><b>This tool can produce rapid full-frame flashing.</b> STROBE, INV FLICKER and the feedback "
    + "presets can all be driven to rates that are unsafe for people with photosensitive epilepsy, and "
    + "there is no rate ceiling because a ceiling would make some of it useless. If you are projecting "
    + "to a room, treat that as your responsibility: check the material before you show it, and warn "
    + "people at the door.</p>"
    + "<p>Four things worth knowing:</p>"
    + "<p>Drop a video anywhere on the picture to load it. Press <b>/</b> to search the panel. Hold "
    + "<b>Q W E R T Y</b> for the bend pads. Press <b>H</b> for the manual, which explains not just what "
    + "each control does but why it behaves the way it does.</p>"
    + "<p>Your patch saves itself as you work, so a reload picks up where you left off.</p>"
    + "<button id='frOk'>UNDERSTOOD</button>"
    + "</div>";
  document.body.appendChild(wrap);
  document.getElementById("frOk").onclick = () => {
    wrap.remove();
    try { localStorage.setItem("bendr.seen", "1"); } catch (_) {}
  };
}

export function openingPatch() {
  initPatch();
  modState.routes = [];
  for (const ch of CHANNELS) {
    if (SRC[ch]) { SRC[ch].mode = "pattern"; SRC[ch].pattern = "testcard"; SRC[ch].name = "pattern"; }
  }
  setBase("scanlines", 0.22);
  setBase("curvature", 0.18);
  setBase("vignette", 0.28);
  refreshUI();
  renderRoutes();
  refreshToggles();
  syncChanInputUI();
  const selPreset = document.getElementById("selPreset");
  if (selPreset) selPreset.value = "";
}

export function initDocksAndShell() {
  hooks.setDock = setDock;
  hooks.refreshDockTabs = refreshDockTabs;
  hooks.syncTextEditor = syncTextEditor;
  window.__refreshDockTabs = refreshDockTabs;

  state.isTouch = !!(window.matchMedia && window.matchMedia("(hover:none) and (pointer:coarse)").matches);

  function setMTab(t) {
    document.body.classList.remove("mtab-controls", "mtab-bends", "mtab-matrix", "mtab-video");
    document.body.classList.add("mtab-" + t);
    document.querySelectorAll("#mtabs button").forEach((b) => b.classList.toggle("on", b.dataset.mtab === t));
    try { localStorage.setItem("bendr.mtab", t); } catch (_) {}
    setTimeout(sizeCanvas, 60);
  }
  document.querySelectorAll("#mtabs button").forEach((b) => {
    b.onclick = () => {
      setMTab(b.dataset.mtab);
      if (b.dataset.mtab === "bends") setDock("perform");
      if (b.dataset.mtab === "matrix" && state.dockTab === "perform") setDock("matrix");
    };
  });
  let startTab = "controls";
  try { startTab = localStorage.getItem("bendr.mtab") || "controls"; } catch (_) {}
  setMTab(startTab);
  window.addEventListener("orientationchange", () => setTimeout(sizeCanvas, 250));

  if (state.isTouch) {
    setProcRes(360);
    const rs = document.getElementById("selRes");
    if (rs) rs.value = "360";
  }

  for (const id of ["ver", "helpVer"]) {
    const el = document.getElementById(id);
    if (el) el.textContent = BENDR_VERSION;
  }

  initTextEditor();
  setInterval(drawModPage, 50);
  setDock("matrix");

  const bar = document.getElementById("dragbar");
  const low = document.getElementById("lower");
  if (bar && low) {
    let dragging = false;
    const move = (e) => {
      if (!dragging) return;
      const y = e.touches ? e.touches[0].clientY : e.clientY;
      const h = Math.max(110, Math.min(window.innerHeight - 220, window.innerHeight - y));
      low.style.height = h + "px";
      sizeCanvas();
    };
    bar.addEventListener("mousedown", () => { dragging = true; document.body.style.cursor = "ns-resize"; });
    bar.addEventListener("touchstart", () => { dragging = true; }, { passive: true });
    window.addEventListener("mousemove", move);
    window.addEventListener("touchmove", move, { passive: true });
    const stop = () => {
      if (!dragging) return;
      dragging = false;
      document.body.style.cursor = "";
      try { localStorage.setItem("bendr.dockh", parseInt(low.style.height, 10) || 0); } catch (_) {}
    };
    window.addEventListener("mouseup", stop);
    window.addEventListener("touchend", stop);
    let stashed = 0;
    function toggleDock(force) {
      const open = force !== undefined ? force : document.body.classList.contains("nodock");
      if (open) {
        document.body.classList.remove("nodock");
        low.style.height = (stashed || 250) + "px";
      } else {
        stashed = parseInt(low.style.height, 10) || low.getBoundingClientRect().height || 250;
        document.body.classList.add("nodock");
      }
      try { localStorage.setItem("bendr.dockopen", open ? "1" : "0"); } catch (_) {}
      markSizeDirty();
    }
    window.__toggleDock = toggleDock;
    bar.addEventListener("dblclick", () => toggleDock());
    let h = 0, wasOpen = true;
    try {
      h = parseInt(localStorage.getItem("bendr.dockh"), 10) || 0;
      wasOpen = (localStorage.getItem("bendr.dockopen") || "1") === "1";
    } catch (_) {}
    if (h > 110) low.style.height = h + "px";
    if (!wasOpen) toggleDock(false);
    const db = document.getElementById("dockFold");
    if (db) db.onclick = () => toggleDock();
  }

  document.querySelectorAll("#dockTabs button[data-dock]").forEach((b) => { b.onclick = () => setDock(b.dataset.dock); });

  {
    const pm = document.getElementById("btnPerfMode");
    if (pm) {
      let perfPref = false;
      try { perfPref = localStorage.getItem("bendr.perfmode") === "1"; } catch (_) {}
      pm.classList.toggle("on", perfPref);
      pm.textContent = "PERFORMANCE MODE: " + (perfPref ? "ON" : "OFF");
      setPerfMode(perfPref);
      pm.onclick = () => {
        perfPref = !perfPref;
        pm.classList.toggle("on", perfPref);
        pm.textContent = "PERFORMANCE MODE: " + (perfPref ? "ON" : "OFF");
        try { localStorage.setItem("bendr.perfmode", perfPref ? "1" : "0"); } catch (_) {}
        setPerfMode(perfPref);
        toast(perfPref
          ? "Performance mode on \u2014 resolution and rate will step down on their own if frames fall behind"
          : "Performance mode off");
      };
    }
    const fb = document.getElementById("btnFlush");
    if (fb) fb.onclick = () => { flushBuffers(); toast("Buffers flushed \u2014 feedback, flow, persistence and the frame ring"); };
    const ab = document.getElementById("selAudio");
    if (ab) {
      ab.onchange = () => {
        setAudioMode(ab.value);
        const other = document.getElementById("selAudioSrc");
        if (other) other.value = ab.value;
      };
    }
    const rt = document.getElementById("selRate");
    if (rt) {
      rt.onchange = () => {
        state.engineRate = parseInt(rt.value, 10) || 0;
        state.rateAcc = 0;
        toast(state.engineRate ? "Engine running at " + state.engineRate + " fps" : "Engine free-running at the display rate");
      };
    }
    const cf = document.getElementById("selCapFps");
    if (cf) cf.onchange = () => toast("Capture rate " + cf.value + " fps");
    const rs = document.getElementById("selRes");
    if (rs) {
      rs.onchange = () => {
        if (!setProcRes(parseInt(rs.value, 10))) { rs.value = String(state.procRes); return; }
        sizeCanvas();
        toast("Processing at " + state.procW + " \u00d7 " + state.procH);
      };
    }
    const asp = document.getElementById("selAspect");
    if (asp) {
      for (const [label, ar] of ASPECTS) {
        const o = document.createElement("option");
        o.value = String(ar); o.textContent = label;
        asp.appendChild(o);
      }
      asp.value = String(state.procAR);
      asp.onchange = () => {
        const was = state.procAR;
        if (!setProcRes(state.procRes, parseFloat(asp.value))) { asp.value = String(was); return; }
        sizeCanvas();
        const name = (ASPECTS.find((a) => Math.abs(a[1] - state.procAR) < 1e-6) || ["custom"])[0];
        toast("Frame shape " + name + " \u2014 processing at " + state.procW + " \u00d7 " + state.procH);
      };
    }
  }

  const wrap = document.getElementById("canvasWrap");
  if (wrap && window.ResizeObserver) new ResizeObserver(markSizeDirty).observe(wrap);
  window.addEventListener("resize", markSizeDirty);
  window.addEventListener("orientationchange", markSizeDirty);

  window.__adoptTitles = () => {
    for (const el of document.querySelectorAll("[title]")) {
      const t = el.getAttribute("title");
      if (!t) continue;
      el.removeAttribute("title");
      attachTip(el, "", t);
    }
  };
  window.__adoptTitles();
  setInterval(() => window.__adoptTitles(), 2000);

  wireMenus();
  wireDataTips();

  {
    const VIEWS = ["panel", "chain", "transport", "mix", "bend", "dock"];
    const hidden = {};
    try { Object.assign(hidden, JSON.parse(localStorage.getItem("bendr.view") || "{}")); } catch (_) {}
    function applyView() {
      for (const v of VIEWS) document.body.classList.toggle("hide-" + v, !!hidden[v]);
      for (const b of document.querySelectorAll("#mnuView [data-view]")) {
        b.classList.toggle("on", !hidden[b.dataset.view]);
      }
      try { localStorage.setItem("bendr.view", JSON.stringify(hidden)); } catch (_) {}
      markSizeDirty();
    }
    for (const b of document.querySelectorAll("#mnuView [data-view]")) {
      b.onclick = () => { hidden[b.dataset.view] = !hidden[b.dataset.view]; applyView(); };
    }
    const a = document.getElementById("viewAll");
    if (a) a.onclick = () => { for (const v of VIEWS) hidden[v] = false; applyView(); toast("Everything showing"); };
    const so = document.getElementById("viewSolo");
    if (so) {
      so.onclick = () => {
        const anyShown = VIEWS.some((v) => !hidden[v]);
        for (const v of VIEWS) hidden[v] = anyShown;
        applyView();
        toast(anyShown ? "Picture only \u2014 VIEW brings it back" : "Everything showing");
      };
    }
    applyView();
  }

  {
    const mb = document.getElementById("mixCollapse");
    const narrow = window.matchMedia && window.matchMedia("(max-width:900px)").matches;
    let open = !narrow;
    try { const v = localStorage.getItem("bendr.mixstrip"); if (v !== null) open = v === "1"; } catch (_) {}
    const apply = () => { document.body.classList.toggle("nomix", !open); markSizeDirty(); };
    if (mb) mb.onclick = () => { open = !open; apply(); try { localStorage.setItem("bendr.mixstrip", open ? "1" : "0"); } catch (_) {} };
    apply();
  }

  {
    const tb = document.getElementById("btnTopo");
    if (tb) tb.onclick = () => setTopology(state.switches.mixTopo === 1 ? 0 : 1);
    const bk = document.getElementById("btnTopoBack");
    if (bk) bk.onclick = () => setTopology(0);
    const bs = document.getElementById("btnTopoStack");
    if (bs) bs.onclick = () => setTopology(1);
    refreshLayerUI();
  }

  {
    const bb = document.getElementById("bendCollapse");
    let bopen = true;
    try { const v = localStorage.getItem("bendr.bendstrip"); if (v !== null) bopen = v === "1"; } catch (_) {}
    const bapply = () => { document.body.classList.toggle("nobend", !bopen); markSizeDirty(); };
    if (bb) bb.onclick = () => { bopen = !bopen; bapply(); try { localStorage.setItem("bendr.bendstrip", bopen ? "1" : "0"); } catch (_) {} };
    bapply();
  }
}
