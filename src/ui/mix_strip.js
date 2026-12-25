/* Channel selector bar, bus/layer topology switcher, and horizontal mixer strip fader bank. */
import { CHANNELS, P } from "../core/params.js";
import { MELTMODES, MIXBUS, MIXP_EDGE } from "../core/discrete.js";
import { SECHELP, PHELP } from "../core/help.js";
import { state, getBase, setBase, copyChannel, swapChannels, BUSPAIR } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { modState } from "../audio/mod_engine.js";
import { copySource, swapSources } from "../sources/manager.js";
import { pushHistory } from "../presets/undo.js";
import { uiRefs, stripInvBtns, stripMelt, attachTip, toast, fmt, setReadout, makeReadoutField, resetParam } from "./helpers.js";
import { stageOfSection } from "./chain_rail.js";

export const MIXMODES = [
  "MIX / DISSOLVE", "WIPE H", "WIPE V", "DIAGONAL", "BOX", "CIRCLE", "SPLIT H", "SPLIT V",
  "BLINDS V", "BLINDS H", "CLOCK", "DIAG BARS", "BLOCKS",
  "SLIDE \u2192", "SLIDE \u2190", "SLIDE \u2191", "SLIDE \u2193",
  "STRETCH \u2192", "STRETCH \u2190", "STRETCH \u2191", "STRETCH \u2193",
];
export const MIXBLENDS = [
  "DISSOLVE", "ADDITIVE", "NON-ADD", "DIFFERENCE", "MULTIPLY", "SCREEN",
  "DARKEN", "EXCLUSION", "SUBTRACT", "OVERLAY", "HARD LIGHT", "SOFT LIGHT", "VIVID LIGHT", "PIN LIGHT",
  "COLOUR DODGE", "COLOUR BURN", "DIVIDE", "WRAP ADD", "XOR BITS", "AND BITS",
  "HUE", "SATURATION", "COLOUR", "LUMINOSITY",
];
export const MIXKEYS = ["KEY OFF", "LUMA WHITE", "LUMA BLACK", "CHROMA", "PICTURE IN PICTURE"];
export const BYPASS_SECS = new Set([
  "mixer", "mixer2", "mixerM", "layers", "frame", "time", "feedback",
  "keyer", "field", "codec", "crt", "overlay", "grade", "guard",
]);

export const chanThumbs = {};

export function sectionCanBypass(id) {
  return !!stageOfSection(id) || BYPASS_SECS.has(id);
}

export function fillChanDest(sel) {
  sel = sel || document.getElementById("chanDest");
  if (!sel) return;
  const want = (state.copyDest && state.copyDest !== state.activeChan) ? state.copyDest : BUSPAIR[state.activeChan];
  sel.innerHTML = "";
  for (const ch of CHANNELS) {
    if (ch === state.activeChan) continue;
    const o = document.createElement("option");
    o.value = ch;
    o.textContent = "\u2192 " + ch;
    sel.appendChild(o);
  }
  sel.value = want;
  state.copyDest = sel.value;
}

export function setActiveChan(ch) {
  state.activeChan = ch;
  fillChanDest();
  if (typeof document !== "undefined") {
    document.querySelectorAll(".chanbtn").forEach((b) => b.classList.toggle("on", b.dataset.chan === ch));
    for (const c of CHANNELS) document.body.classList.toggle("chan-" + c.toLowerCase(), c === ch);
  }
  hooks.refreshUI();
  hooks.refreshToggles();
  hooks.syncChanInputUI();
}

export function setTopology(v) {
  state.switches.mixTopo = v ? 1 : 0;
  refreshLayerUI();
  toast(state.switches.mixTopo === 1
    ? "LAYER STACK \u2014 four layers, bottom to top. The bus faders are out of the path."
    : "BUS TREE \u2014 two buses into master. The layer stack is out of the path.");
}

export function refreshLayerUI() {
  if (typeof document === "undefined") return;
  const sw = state.switches;
  const onStack = sw.mixTopo === 1;
  document.body.classList.toggle("topo-layers", onStack);
  const tb = document.getElementById("btnTopo");
  if (tb) {
    tb.textContent = onStack ? "LAYERS" : "BUSES";
    tb.classList.toggle("on", onStack);
  }
  for (const b of document.querySelectorAll(".laycell")) {
    b.classList.toggle("on", sw.laySrc[+b.dataset.lay] === b.dataset.ch);
  }
  for (let i = 0; i < 4; i++) {
    const bl = document.getElementById("selLayBlend" + i);
    if (bl) bl.value = sw.layBlend[i] || 0;
    const ky = document.getElementById("selLayKey" + i);
    if (ky) ky.value = sw.layKeyMode[i] || 0;
    const fr = document.getElementById("layFrom" + i);
    if (fr) fr.textContent = (i === 0 ? "BASE \u00b7 " : "") + "CH " + (sw.laySrc[i] || "\u2014");
    const rw = document.getElementById("layRow" + i);
    if (rw) {
      const km = sw.layKeyMode[i] || 0;
      rw.classList.toggle("key-off", km === 0);
      rw.classList.toggle("key-luma", km === 1 || km === 2);
    }
  }
  const t = document.getElementById("selTopo");
  if (t) t.value = sw.mixTopo;
}

export function refreshBusUI() {
  if (typeof document === "undefined") return;
  for (const key of ["b1", "b2"]) {
    for (const side of [0, 1]) {
      const el = document.getElementById("busSrc" + key + side);
      if (el) el.value = state.switches.busSrc[key][side];
    }
  }
}

export function buildChanBar(panel) {
  const bar = document.createElement("div");
  bar.id = "chanbar";
  const mk = (ch) => {
    const b = document.createElement("button");
    b.className = "chanbtn ch" + ch;
    b.dataset.chan = ch;
    b.innerHTML = "<b>" + ch + "</b>";
    const cv = document.createElement("canvas");
    cv.width = 48;
    cv.height = 27;
    cv.className = "chanthumb";
    b.appendChild(cv);
    const sm = document.createElement("small");
    sm.textContent = "\u2014";
    b.appendChild(sm);
    chanThumbs[ch] = cv.getContext("2d", { willReadFrequently: false });
    attachTip(
      b, "CHANNEL " + ch,
      "Everything below this bar - the source, the framing, the whole effect chain and the bend pads - belongs to the channel selected here. Channels A and B feed mixer bus 1; C and D feed bus 2.",
      "Sections tagged MASTER are shared across all four."
    );
    b.onclick = () => { setActiveChan(ch); };
    return b;
  };
  for (const ch of CHANNELS) bar.appendChild(mk(ch));
  const tools = document.createElement("div");
  tools.className = "chantools";
  const lk = document.createElement("button");
  lk.id = "btnLinkChans";
  lk.textContent = "LINK";
  attachTip(lk, "LINK", "Edits all four channels at once, so every slider and every bend pad moves them together.");
  lk.onclick = () => { state.linkChans = !state.linkChans; lk.classList.toggle("on", state.linkChans); };

  const dst = document.createElement("select");
  dst.id = "chanDest";
  dst.className = "chandest";
  attachTip(
    dst, "TARGET CHANNEL",
    "The channel that COPY writes to and SWAP exchanges with. Any of the other three, not just the partner on the same bus.",
    "It opens on the bus partner and remembers your choice while that stays valid."
  );
  fillChanDest(dst);
  dst.onchange = () => { state.copyDest = dst.value; };

  const cm = document.createElement("button");
  cm.className = "copymode";
  const setCM = () => { cm.textContent = state.copyMode === "all" ? "ALL" : "FX ONLY"; };
  attachTip(
    cm, "WHAT COPY TAKES",
    "ALL copies the source as well as the effects, so the target channel becomes this one. FX ONLY copies the treatment and leaves the target looking at whatever it was already looking at, which is how you put one look on four different clips.",
    "A live camera or screen capture cannot be on two channels at once, so that one is never copied."
  );
  cm.onclick = () => { state.copyMode = (state.copyMode === "all") ? "fx" : "all"; setCM(); };
  setCM();

  const cp = document.createElement("button");
  cp.textContent = "COPY";
  attachTip(cp, "COPY", "Copies this channel onto the channel in the selector. The button beside it decides whether the source comes too.", "Shift-click copies onto all three of the others at once.");
  cp.onclick = (e) => {
    if (e.shiftKey) {
      pushHistory();
      for (const ch of CHANNELS) if (ch !== state.activeChan) copyChannel(state.activeChan, ch, state.copyMode, copySource);
      toast("Copied channel " + state.activeChan + " onto all others");
      return;
    }
    const other = state.copyDest;
    if (other === state.activeChan) return;
    pushHistory();
    copyChannel(state.activeChan, other, state.copyMode, copySource);
    toast("Copied channel " + state.activeChan + " \u2192 " + other);
  };

  const swBtn = document.createElement("button");
  swBtn.textContent = "SWAP";
  attachTip(swBtn, "SWAP", "Exchanges this channel with the one in the selector, sources as well as effects - so whatever was sitting on top swaps places.");
  swBtn.onclick = () => {
    const other = state.copyDest;
    if (other === state.activeChan) return;
    pushHistory();
    swapChannels(state.activeChan, other);
    swapSources(state.activeChan, other);
    hooks.refreshUI();
    toast("Swapped " + state.activeChan + " \u2194 " + other + " (effects and sources)");
  };

  tools.appendChild(lk);
  tools.appendChild(dst);
  tools.appendChild(cm);
  tools.appendChild(cp);
  tools.appendChild(swBtn);
  bar.appendChild(tools);
  panel.appendChild(bar);
}

export function buildMixStrip(openModMenuFn) {
  const host = document.getElementById("mixbuses");
  if (!host) return;
  host.innerHTML = "";
  const sw = state.switches;
  const buses = [
    {
      key: "b1", pid: "abMix", label: "BUS 1", routed: true,
      get: () => sw.mixMode, set: (v) => { sw.mixMode = v; }, inv: () => sw.wipeInv, tinv: () => { sw.wipeInv = !sw.wipeInv; },
      getBlend: () => sw.mixBlend, setBlend: (v) => { sw.mixBlend = v; }, getKey: () => sw.mixKey, setKey: (v) => { sw.mixKey = v; },
      getMelt: () => sw.meltMode, setMelt: (v) => { sw.meltMode = v; },
    },
    {
      key: "b2", pid: "cdMix", label: "BUS 2", routed: true,
      get: () => sw.mixMode2, set: (v) => { sw.mixMode2 = v; }, inv: () => sw.wipeInv2, tinv: () => { sw.wipeInv2 = !sw.wipeInv2; },
      getBlend: () => sw.mixBlend2, setBlend: (v) => { sw.mixBlend2 = v; }, getKey: () => sw.mixKey2, setKey: (v) => { sw.mixKey2 = v; },
      getMelt: () => sw.meltMode2, setMelt: (v) => { sw.meltMode2 = v; },
    },
    {
      key: "bM", pid: "busMix", label: "MASTER \u00b7 BUS 1 \u2194 BUS 2", routed: false,
      get: () => sw.mixModeM, set: (v) => { sw.mixModeM = v; }, inv: () => sw.wipeInvM, tinv: () => { sw.wipeInvM = !sw.wipeInvM; },
      getBlend: () => sw.mixBlendM, setBlend: (v) => { sw.mixBlendM = v; }, getKey: () => sw.mixKeyM, setKey: (v) => { sw.mixKeyM = v; },
      getMelt: () => sw.meltModeM, setMelt: (v) => { sw.meltModeM = v; },
    },
  ];
  for (const bus of buses) {
    const p = P[bus.pid];
    const el = document.createElement("div");
    el.className = "mixbus" + (bus.routed ? "" : " mixmaster");
    const h = document.createElement("h5");
    h.textContent = bus.label;
    attachTip(h, bus.label, SECHELP[bus.routed ? (bus.key === "b1" ? "mixer" : "mixer2") : "mixerM"]);
    el.appendChild(h);

    const row = document.createElement("div");
    row.className = "mixrow";
    if (bus.routed) {
      for (const side of [0, 1]) {
        const sel = document.createElement("select");
        sel.id = "busSrc" + bus.key + side;
        attachTip(sel, side === 0 ? "BUS INPUT A" : "BUS INPUT B",
          "Which channel feeds this side of the bus. Any channel can go to any bus, so A can wipe against C, or D against B.");
        for (const c of CHANNELS) {
          const o = document.createElement("option"); o.value = c; o.textContent = "CH " + c; sel.appendChild(o);
        }
        sel.value = sw.busSrc[bus.key][side];
        sel.onchange = () => { sw.busSrc[bus.key][side] = sel.value; };
        row.appendChild(sel);
        if (side === 0) {
          const a = document.createElement("span"); a.className = "arrow"; a.textContent = "\u2194";
          row.appendChild(a);
        }
      }
    }
    const mode = document.createElement("select");
    mode.id = bus.key === "b1" ? "selMixMode" : (bus.key === "b2" ? "selMixMode2" : "selMixModeM");
    attachTip(mode, "TRANSITION",
      "How the fader reveals the second input: a plain dissolve, one of twelve wipe shapes, a slide in from an edge, or a stretch. This is independent of the key, so a wipe and a key can run at the same time.");
    MIXMODES.forEach((m, i) => { const o = document.createElement("option"); o.value = i; o.textContent = m; mode.appendChild(o); });
    mode.value = bus.get();
    mode.onchange = () => { bus.set(parseInt(mode.value, 10)); hooks.refreshToggles(); };
    row.appendChild(mode);

    const iv = document.createElement("button");
    iv.textContent = "INV";
    attachTip(iv, "INVERT WIPE", "Runs the wipe from the other side.",
      "Only wipes have a direction to reverse, so this greys out on a dissolve, a slide or a stretch.");
    iv.classList.toggle("on", bus.inv());
    iv.onclick = () => { if (iv.disabled) return; bus.tinv(); iv.classList.toggle("on", bus.inv()); };
    stripInvBtns[bus.key] = { btn: iv, get: bus.inv, mode: bus.get };
    row.appendChild(iv);
    el.appendChild(row);

    const row2 = document.createElement("div");
    row2.className = "mixrow";
    const bl = document.createElement("select");
    bl.id = "selMixBlend" + bus.key;
    attachTip(bl, "MIX TYPE",
      "How the two pictures combine where both are visible. DISSOLVE crossfades; ADDITIVE sums them, which is the classic full-additive mix; NON-ADD keeps whichever is brighter, so neither picture dims the other; then difference, multiply and screen.");
    MIXBLENDS.forEach((m, i) => { const o = document.createElement("option"); o.value = i; o.textContent = m; bl.appendChild(o); });
    bl.value = bus.getBlend();
    bl.onchange = () => { bus.setBlend(parseInt(bl.value, 10)); };

    const ky = document.createElement("select");
    ky.id = "selMixKey" + bus.key;
    attachTip(ky, "KEY / COMPOSITE",
      "A compositing stage on top of the transition. LUMA WHITE drops the bright parts of the incoming picture out, LUMA BLACK drops the dark parts, CHROMA drops a colour, and PICTURE IN PICTURE insets it as a subscreen.",
      "Because this is separate from the transition, you can run a circle wipe and a luma key together. The threshold, softness and subscreen controls are on the MIX tab.");
    MIXKEYS.forEach((m, i) => { const o = document.createElement("option"); o.value = i; o.textContent = m; ky.appendChild(o); });
    ky.value = bus.getKey();
    ky.onchange = () => { bus.setKey(parseInt(ky.value, 10)); };

    const ml = document.createElement("select");
    ml.id = "selMelt" + bus.key;
    attachTip(ml, "MELT MODE",
      "What the MELT control does. The first three act on the composite once it exists. EDGE treats the seam between the two pictures as a feedback region and leaves everything else alone, which is why it looks dead on a plain dissolve: a dissolve has no seam to stand on. FRAME feeds the whole picture back through itself, turned and scaled a little each pass, which is video feedback and trails like it. MOTION does the same but only where the picture is changing. The last three act on the mix itself, and are the ones that melt the layers into each other: MELD lets the last frame decide where the boundary between them runs, so each opens islands inside the other and they drift; DRIP reads that history along one direction so the melted region runs, the way wet paint runs; BLEED drags the two layers along the slope of what is already on screen, in opposite directions, so they smear through one another instead of meeting at a line.",
      "The last three need the fader off both ends to have two layers to work with. ZOOM, HUE and SOFTEN on the MIX tab shape the trail; SWIRL turns it, and on MELD, DRIP and BLEED it is HOLD alone that sets how long the trail lasts.");
    MELTMODES.forEach((m, i) => { const o = document.createElement("option"); o.value = i; o.textContent = "MELT: " + m; ml.appendChild(o); });
    ml.value = bus.getMelt();
    ml.onchange = () => { bus.setMelt(parseInt(ml.value, 10)); };

    row2.appendChild(bl);
    row2.appendChild(ky);
    el.appendChild(row2);
    const row2b = document.createElement("div");
    row2b.className = "mixrow";
    row2b.appendChild(ml);
    el.appendChild(row2b);

    const fr = document.createElement("div");
    fr.className = "mixfader";
    const wrap = document.createElement("div");
    wrap.className = "sldwrap";
    const sl = document.createElement("input");
    sl.type = "range"; sl.min = p.min; sl.max = p.max; sl.step = (p.max - p.min) / 400;
    sl.value = getBase(p.id);
    attachTip(sl, p.name, PHELP[p.id] || "", "Double-click to return it to zero.");
    const val = document.createElement("input");
    val.className = "mval";
    val.value = fmt(p, getBase(p.id));
    sl.addEventListener("input", () => {
      const v = parseFloat(sl.value);
      setBase(p.id, v);
      setReadout(val, fmt(p, v));
      modState.morphOverride.add("M:" + p.id);
    });
    sl.addEventListener("dblclick", () => { resetParam(p); });
    makeReadoutField(p, val, sl);
    const tick = document.createElement("div");
    tick.className = "modtick";
    wrap.appendChild(sl);
    wrap.appendChild(tick);
    fr.appendChild(wrap);
    fr.appendChild(val);
    el.appendChild(fr);

    const ep = P[MIXBUS[bus.key][MIXP_EDGE]];
    const er = document.createElement("div");
    er.className = "mixfader mixmelt";
    const elab = document.createElement("span");
    elab.className = "mlab";
    elab.textContent = "MELT";
    attachTip(elab, "EDGE MELT", PHELP[ep.id] || "", "Width, hold, swirl, chroma and creep are on the MIX tab.");
    const ewrap = document.createElement("div");
    ewrap.className = "sldwrap";
    const esl = document.createElement("input");
    esl.type = "range"; esl.min = ep.min; esl.max = ep.max; esl.step = (ep.max - ep.min) / 400;
    esl.value = getBase(ep.id);
    const eval_ = document.createElement("input");
    eval_.className = "mval";
    eval_.value = fmt(ep, getBase(ep.id));
    esl.addEventListener("input", () => {
      const v = parseFloat(esl.value);
      setBase(ep.id, v);
      setReadout(eval_, fmt(ep, v));
      modState.morphOverride.add("M:" + ep.id);
      const r0 = uiRefs[ep.id];
      if (r0 && r0.slider !== esl) { r0.slider.value = v; setReadout(r0.val, fmt(ep, v)); }
    });
    esl.addEventListener("dblclick", () => { resetParam(ep); });
    esl.addEventListener("contextmenu", (e) => { e.preventDefault(); if (openModMenuFn) openModMenuFn(e, ep); });
    makeReadoutField(ep, eval_, esl);
    const etick = document.createElement("div");
    etick.className = "modtick";
    ewrap.appendChild(esl);
    ewrap.appendChild(etick);
    er.appendChild(elab);
    er.appendChild(ewrap);
    er.appendChild(eval_);
    el.appendChild(er);
    stripMelt.push({ p: ep, slider: esl, val: eval_, tick: etick });
    uiRefs[p.id] = { slider: sl, val, tick, row: el, label: h };
    host.appendChild(el);
  }
  hooks.getChanThumbs = () => chanThumbs;
  hooks.setActiveChan = setActiveChan;
  hooks.refreshBusUI = refreshBusUI;
  hooks.refreshLayerUI = refreshLayerUI;
  refreshBusUI();
  refreshLayerUI();
  hooks.refreshToggles();
}
