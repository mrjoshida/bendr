/* Parameter sidebar panel, filter bar, drag-reorderable sections, grade/guard/discrete extras, and UI refresh loops. */
import BI from "../interchange/index.js";
import { CHANNELS, SECTIONS, ZONES, MASTER_SECS, P, PLIST, CLIST } from "../core/params.js";
import { TOPOLOGIES, LAYKEYS, GEN_SHAPES, GEN_WAVES, GEN_COLS } from "../core/discrete.js";
import { SECHELP, PHELP } from "../core/help.js";
import { state, getBase, setBase, getCur, bumpParams, snapshotAll } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import {
  GRADE_PAL_MAX, GRADE_PALETTES, guardFor, guardActive, setGradePalette,
} from "../gl/grade_pass.js";
import { toggleStill, stillOf } from "../gl/renderer.js";
import { audioState, audioBands } from "../audio/engine.js";
import { modState, BENDS, STRIP_PARAMS, tapTempo, initTempoField, updateTempoUI } from "../audio/mod_engine.js";
import { SRC } from "../sources/manager.js";
import { srcCaps, setTransport, transportOf } from "../sources/transport.js";
import { pushHistory, armGesture } from "../presets/undo.js";
import { randomizeSection } from "../presets/randomize.js";
import { getMoshStatusText } from "../capture/codec_mosh.js";
import { isMidiLearnMode, armMidiLearn } from "../io/midi.js";
import {
  uiRefs, secEls, zoneEls, toggleRefs, tapeBtnRefs, stripInvBtns, stripMelt,
  attachTip, toast, fmt, setReadout, makeReadoutField, resetParam,
} from "./helpers.js";
import { STAGE_INFO, EYE_OPEN, stageOfSection, refreshBypassBtns, renderChain } from "./chain_rail.js";
import { MIXBLENDS, BYPASS_SECS, buildChanBar, setTopology, refreshLayerUI } from "./mix_strip.js";
import { openModMenu, openParamJump, renderRoutes } from "./mod_matrix.js";
import { buildAudioSection, buildStemSection, meterEls, tapMeterEls } from "./mod_page.js";
import { openSectionHelp } from "./help_modal.js";

const SEC_FOR_SRC = { gen: ["synth"], text: ["text"] };
const CHAIN_HEAD = ["gen", "txt", "frame", "time", "feedback"];
const CHAIN_TAIL = ["keyer"];

let filterOn = false;
let applyFilter = () => {};
let dragSec = null;
let gradeUI = null;
let guardUI = null;
let guardScope = "M";

export function mkToggle(parent, id, labelFn, onClick, tip, options) {
  const b = document.createElement("button");
  b.textContent = labelFn();
  if (tip) {
    attachTip(
      b, labelFn().split(":")[0].trim(), tip,
      options && options.length ? "Cycles through: " + options.join(" \u00b7 ") : "Click to cycle"
    );
  }
  b.onclick = () => { onClick(); b.textContent = labelFn(); };
  parent.appendChild(b);
  toggleRefs[id] = { btn: b, labelFn };
  return b;
}

export function refreshGradeUI() {
  if (!gradeUI) return;
  const sw = gradeUI.sw;
  sw.innerHTML = "";
  if (!state.gradePalette.length) {
    const e = document.createElement("span"); e.className = "paldim"; e.textContent = "NO PALETTE";
    sw.appendChild(e);
  }
  state.gradePalette.forEach((hex, i) => {
    const s = document.createElement("input"); s.type = "color"; s.value = hex; s.className = "palcell";
    s.title = hex + " \u00b7 right-click to remove";
    s.addEventListener("pointerdown", () => pushHistory());
    s.oninput = () => { state.gradePalette[i] = s.value; };
    s.oncontextmenu = (e) => {
      e.preventDefault();
      pushHistory();
      const n = state.gradePalette.slice();
      n.splice(i, 1);
      setGradePalette(n);
    };
    sw.appendChild(s);
  });
}

function gradeExtras(d) {
  const box = document.createElement("div"); box.className = "gradepal";
  const head = document.createElement("div"); head.className = "trow";
  const sel = document.createElement("select"); sel.id = "selGradePal";
  attachTip(
    sel, "PALETTE",
    "The colours PALETTE, RESTRICT and GRADIENT MAP work with. Pick a starting palette here and then edit it swatch by swatch: click a swatch to change it, right-click to take it out.",
    "An empty palette restricts to an eight-colour home computer set and maps to a duotone on the SPOT HUE."
  );
  const o0 = document.createElement("option"); o0.value = ""; o0.textContent = "PALETTE\u2026"; sel.appendChild(o0);
  GRADE_PALETTES.forEach((p, i) => { const o = document.createElement("option"); o.value = i; o.textContent = p[0]; sel.appendChild(o); });
  sel.onchange = () => {
    if (sel.value === "") return;
    pushHistory();
    setGradePalette(GRADE_PALETTES[+sel.value][1]);
    sel.value = "";
  };
  const add = document.createElement("button"); add.textContent = "+ COLOUR";
  attachTip(add, "ADD A COLOUR", "Adds a swatch to the palette (up to " + GRADE_PAL_MAX + ").");
  add.onclick = () => {
    if (state.gradePalette.length >= GRADE_PAL_MAX) return;
    pushHistory();
    setGradePalette(state.gradePalette.concat([state.gradePalette.length ? state.gradePalette[state.gradePalette.length - 1] : "#808080"]));
  };
  const clr = document.createElement("button"); clr.textContent = "CLEAR";
  attachTip(clr, "CLEAR PALETTE", "Empties the palette. The palette controls fall back to their built-in colours.");
  clr.onclick = () => { pushHistory(); setGradePalette([]); };
  head.appendChild(sel); head.appendChild(add); head.appendChild(clr);
  const sw = document.createElement("div"); sw.className = "palsw";
  box.appendChild(head); box.appendChild(sw);
  d.appendChild(box);
  gradeUI = { sw };
  refreshGradeUI();
}

export function refreshGuardUI() {
  if (!guardUI) return;
  const u = guardUI;
  u.scope.value = guardScope;
  const isCh = guardScope !== "M";
  const followOpt = u.mode.querySelector("option[value=follow]");
  if (followOpt) followOpt.hidden = !isCh;
  const s = isCh ? (state.frameGuardCh[guardScope] || null) : state.frameGuard;
  const eff = isCh ? guardFor(guardScope) : state.frameGuard;
  u.mode.value = isCh && !s ? "follow" : eff.mode;
  u.edge.value = eff.edge;
  u.edge.disabled = eff.mode === "free" || (isCh && !s);
  for (const f of BI.GUARD_FEATURES) {
    const b = u.cells[f.id];
    const ok = BI.guardAllowed(eff, f.id);
    const manual = eff.allow && typeof eff.allow[f.id] === "boolean";
    b.textContent = (ok ? "\u25cb " : "\u25cf ") + f.label;
    b.classList.toggle("held", !ok);
    b.classList.toggle("manual", manual);
    b.disabled = eff.mode === "free" || (isCh && !s);
  }
  const owned = CHANNELS.filter((c) => state.frameGuardCh[c]);
  u.note.textContent = (eff.mode === "free" ? "FREE: nothing is held." : "\u25cf held \u00b7 \u25cb allowed \u00b7 underlined = set by hand.")
    + (owned.length ? "  Own guard: " + owned.join(" ") + "." : "");
  const led = secEls.guard && secEls.guard.querySelector(".led");
  if (led) led.classList.toggle("on", guardActive());
}

function guardExtras(d) {
  const box = document.createElement("div"); box.className = "guardbox";
  const r1 = document.createElement("div"); r1.className = "trow";
  const scope = document.createElement("select"); scope.id = "selGuardScope";
  attachTip(scope, "WHICH FRAME",
    "The guard for the master output and every channel that follows it, or one channel's own setting.",
    "A channel set to FOLLOW takes the master's guard. A channel with its own guard keeps it whatever the master does.");
  [["M", "ALL CHANNELS"]].concat(CHANNELS.map((c) => [c, "CHANNEL " + c])).forEach(([v, t]) => {
    const o = document.createElement("option"); o.value = v; o.textContent = t; scope.appendChild(o);
  });
  scope.value = guardScope;
  scope.onchange = () => { guardScope = scope.value; refreshGuardUI(); };

  const mode = document.createElement("select"); mode.id = "selGuardMode";
  attachTip(mode, "GUARD MODE",
    "FREE: nothing is held, the default. PROTECTED: the frame stays a full rectangle; effects that pull it off its edges are held at zero and movements are covered by the EDGE FILL. STRICT: PROTECTED, and the vignette, bezel, glass and display furniture come off too.",
    "Each switch below can be set by hand, which overrides the mode for that one thing.");
  const own = document.createElement("option"); own.value = "follow"; own.textContent = "FOLLOW ALL CHANNELS"; mode.appendChild(own);
  BI.GUARD_MODES.forEach((m) => { const o = document.createElement("option"); o.value = m; o.textContent = m.toUpperCase(); mode.appendChild(o); });
  mode.onchange = () => {
    pushHistory();
    if (guardScope === "M") {
      const s = BI.clone(state.frameGuard);
      s.mode = mode.value === "follow" ? "free" : mode.value;
      if (s.mode === "free") s.allow = {};
      state.frameGuard = BI.guardNormalize(s);
    } else if (mode.value === "follow") {
      delete state.frameGuardCh[guardScope];
    } else {
      const s = BI.clone(guardFor(guardScope));
      s.mode = mode.value;
      state.frameGuardCh[guardScope] = BI.guardNormalize(s);
    }
    bumpParams();
    refreshGuardUI();
  };

  const edge = document.createElement("select"); edge.id = "selGuardEdge";
  attachTip(edge, "EDGE FILL",
    "What covers the frame when an allowed movement would show its edge. OVERSCAN zooms in just enough; MIRROR and WRAP fill with the picture folded or tiled; CLAMP scales the movement back; BLACK shows the edge.");
  BI.GUARD_EDGES.forEach((e) => { const o = document.createElement("option"); o.value = e; o.textContent = "EDGE: " + e.toUpperCase(); edge.appendChild(o); });
  edge.onchange = () => {
    pushHistory();
    const s = BI.clone(guardScope === "M" ? state.frameGuard : guardFor(guardScope));
    s.edge = edge.value;
    if (guardScope === "M") state.frameGuard = BI.guardNormalize(s);
    else state.frameGuardCh[guardScope] = BI.guardNormalize(s);
    bumpParams();
    refreshGuardUI();
  };
  r1.appendChild(scope); r1.appendChild(mode); r1.appendChild(edge);
  box.appendChild(r1);

  const grid = document.createElement("div"); grid.className = "guardgrid";
  const cells = {};
  for (const f of BI.GUARD_FEATURES) {
    const b = document.createElement("button"); b.className = "guardcell";
    attachTip(b, f.label, f.tip, "Click to cycle: as the mode says \u00b7 always allowed \u00b7 always held");
    b.onclick = () => {
      const target = guardScope === "M" ? state.frameGuard : state.frameGuardCh[guardScope];
      if (!target || target.mode === "free") return;
      pushHistory();
      const cur = target.allow[f.id];
      if (cur === undefined) target.allow[f.id] = true;
      else if (cur === true) target.allow[f.id] = false;
      else delete target.allow[f.id];
      bumpParams();
      refreshGuardUI();
    };
    grid.appendChild(b); cells[f.id] = b;
  }
  box.appendChild(grid);
  const note = document.createElement("div"); note.className = "guardnote";
  box.appendChild(note);
  d.appendChild(box);
  guardUI = { scope, mode, edge, cells, note };
  refreshGuardUI();
}

export function sectionExtrasAfter(id, d) {
  const sw = state.switches;
  if (id === "layers") {
    const rows = document.createElement("div"); rows.className = "laycols";
    for (let i = 0; i < 4; i++) {
      const n = i + 1;
      const row = document.createElement("div"); row.className = "layrow"; row.dataset.lay = i;
      row.id = "layRow" + i;

      const idb = document.createElement("div"); idb.className = "layid";
      const t1 = document.createElement("b"); t1.textContent = "LAYER " + n;
      const t2 = document.createElement("small"); t2.id = "layFrom" + i;
      idb.appendChild(t1); idb.appendChild(t2);
      row.appendChild(idb);

      const bl = document.createElement("select"); bl.id = "selLayBlend" + i; bl.className = "layblend";
      attachTip(bl, "LAYER " + n + " BLEND",
        "How this layer lands on everything below it. The same twenty-four rules the mixer uses, so a look you found on the strip transfers straight up here. DISSOLVE with the level down is a plain fade; ADDITIVE and SCREEN pile light on; MULTIPLY and the burns take it away; DIFFERENCE and the two bit operations are where it stops behaving like film.");
      MIXBLENDS.forEach((m, k) => { const o = document.createElement("option"); o.value = k; o.textContent = m; bl.appendChild(o); });
      bl.onchange = () => { sw.layBlend[i] = parseInt(bl.value, 10); };
      row.appendChild(bl);

      const ky = document.createElement("select"); ky.id = "selLayKey" + i; ky.className = "laykey";
      attachTip(ky, "LAYER " + n + " KEY",
        "Cuts part of this layer away before it lands, using the layer's own picture as the matte. WHITE drops its bright parts, BLACK drops its dark parts, CHROMA drops one colour. This is what a stack is for: the thing on top can sit in front of what is under it rather than dissolving into it.",
        "Choosing a key brings out the amount, threshold and softness for this layer; CHROMA brings out the hue as well.");
      LAYKEYS.forEach((m, k) => { const o = document.createElement("option"); o.value = k; o.textContent = m; ky.appendChild(o); });
      ky.onchange = () => { sw.layKeyMode[i] = parseInt(ky.value, 10); row.classList.remove("revealed"); refreshLayerUI(); };
      row.appendChild(ky);

      const prm = document.createElement("div"); prm.className = "layparams";
      for (const base of ["layOp", "layKey", "layKeyT", "layKeyS", "layKeyH"]) {
        const r = uiRefs[base + n];
        if (!r || !r.row) continue;
        if (base !== "layOp") r.row.classList.add("keyprm");
        if (base === "layKeyH") r.row.classList.add("hueprm");
        prm.appendChild(r.row);
      }
      row.appendChild(prm);
      rows.appendChild(row);
    }
    d.appendChild(rows);
  }
  if (id === "morph") {
    const tr2 = document.createElement("div"); tr2.className = "trow";
    const sa = document.createElement("button"); sa.textContent = "STORE A"; sa.id = "morphBtnA";
    sa.title = "Snapshot every slider as morph point A";
    sa.onclick = () => { modState.morphA = snapshotAll(); modState.morphOverride.clear(); sa.classList.add("on"); toast("Morph point A stored (both channels)"); };
    const sb = document.createElement("button"); sb.textContent = "STORE B"; sb.id = "morphBtnB";
    sb.title = "Snapshot every slider as morph point B";
    sb.onclick = () => { modState.morphB = snapshotAll(); modState.morphOverride.clear(); sb.classList.add("on"); toast("Morph point B stored \u2014 MORPH now blends the whole rig"); };
    const sc = document.createElement("button"); sc.textContent = "CLR";
    sc.title = "Clear morph points";
    sc.onclick = () => { modState.morphA = modState.morphB = null; modState.morphOverride.clear(); sa.classList.remove("on"); sb.classList.remove("on"); };
    tr2.appendChild(sa); tr2.appendChild(sb); tr2.appendChild(sc);
    d.appendChild(tr2);
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent = "Snapshot two whole panel states, then MORPH blends every slider between them. Moving any slider takes that control back.";
    d.appendChild(note);
  }
}

export function sectionExtras(id, d) {
  const sw = state.switches;
  if (id === "grade") { gradeExtras(d); return; }
  if (id === "guard") { guardExtras(d); return; }
  if (id === "layers") {
    const head = document.createElement("div"); head.className = "layhead";
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0 4px; line-height:1.5;";
    note.textContent = "BUSES is the mixer tree. LAYERS stacks all four channels instead, bottom to top. The matrix decides which channel feeds which layer.";
    head.appendChild(note);

    const tr = document.createElement("div"); tr.className = "trow";
    const tsel = document.createElement("select"); tsel.id = "selTopo";
    attachTip(tsel, "MIX TOPOLOGY",
      "How the four channels are wired together. BUSES is the bench mixer: channels into bus 1 and bus 2, the two buses into the master, everything arriving through a fader. LAYERS is a stack: four layers bottom to top, each landing on everything under it with its own blend mode, level and key, and the matrix below deciding which channel feeds which layer. The tree is better for cutting and wiping between sources; the stack is better for building one picture out of all four at once.",
      "The mixer strip's transitions belong to BUSES and keep their settings while the stack runs. The master melt still runs on the finished stack, so it can feed back into itself.");
    TOPOLOGIES.forEach((t, i) => { const o = document.createElement("option"); o.value = i; o.textContent = "TOPOLOGY: " + t; tsel.appendChild(o); });
    tsel.value = sw.mixTopo;
    tsel.onchange = () => { setTopology(parseInt(tsel.value, 10)); };
    tr.appendChild(tsel);
    head.appendChild(tr);

    const mx = document.createElement("div"); mx.className = "laymx";
    const hd = document.createElement("div"); hd.className = "laymxhead";
    hd.appendChild(document.createElement("span"));
    for (const ch of CHANNELS) { const c = document.createElement("span"); c.textContent = "CH " + ch; hd.appendChild(c); }
    mx.appendChild(hd);
    for (let i = 3; i >= 0; i--) {
      const row = document.createElement("div"); row.className = "laymxrow";
      const lab = document.createElement("span");
      lab.textContent = (i === 3 ? "L4 TOP" : i === 0 ? "L1 BASE" : "L" + (i + 1));
      row.appendChild(lab);
      for (const ch of CHANNELS) {
        const cell = document.createElement("button");
        cell.className = "laycell"; cell.dataset.lay = i; cell.dataset.ch = ch;
        cell.textContent = "\u25cf";
        cell.setAttribute("aria-label", "route channel " + ch + " to layer " + (i + 1));
        attachTip(cell, "LAYER " + (i + 1) + " \u2190 CHANNEL " + ch,
          "Routes channel " + ch + " into layer " + (i + 1) + ". A layer takes one channel, so choosing another in the same row replaces it. The same channel can feed more than one layer, which is how you stack a picture over a treated copy of itself.");
        cell.onclick = () => { sw.laySrc[i] = ch; refreshLayerUI(); };
        row.appendChild(cell);
      }
      mx.appendChild(row);
    }
    head.appendChild(mx);
    d.appendChild(head);
  }
  if (id === "mixer" || id === "mixer2" || id === "mixerM") {
    const which = id === "mixer" ? 1 : (id === "mixer2" ? 2 : 3);
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent =
      which === 1 ? "The detail behind bus 1's three mixer stages. SOFT feathers the wipe edge, DETAIL sets blind and bar counts, CTR X/Y moves the wipe origin. KEY THRESH, SOFT, INVERT and HUE shape whichever key is selected, and the PIP controls place the subscreen. The transition, mix type and key selectors are on the strip under the picture."
        : which === 2 ? "The same for bus 2. It only renders while the master fader is above zero, so leaving it alone costs nothing."
          : "The same again for the master crossfade between the two buses.";
    d.appendChild(note);
  }
  if (id === "scan") {
    const tr = document.createElement("div"); tr.className = "trow";
    mkToggle(tr, "scanRevH", () => "SWEEP: " + (sw.scanRevH ? "REVERSED" : "NORMAL"), () => { sw.scanRevH = !sw.scanRevH; },
      "Reverses the horizontal sweep. Not a mirror of the picture: the beam genuinely travels the other way, so it composes with everything that depends on scan order - the wobble phase, the velocity brightness, the sync model upstream.");
    mkToggle(tr, "scanRevV", () => "FIELD: " + (sw.scanRevV ? "REVERSED" : "NORMAL"), () => { sw.scanRevV = !sw.scanRevV; },
      "Reverses the field, so the raster is written from the bottom up.");
    d.appendChild(tr);
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent = "The picture is drawn as a stack of glowing lines whose vertical position is pushed by brightness, then photographed. Where the lines bunch you get a bright ridge, where they splay you get a gap - that density, not the displacement, is what the look actually is. SCAN DISPLACE is the only control that has to be above zero; TILT turns a deflection into an apparent surface; VELOCITY GAIN brightens the beam where it sweeps slower. LINES and DETAIL cost real geometry, so they are the two to pull back if it gets heavy.";
    d.appendChild(note);
  }
  if (id === "sync") {
    const tr = document.createElement("div"); tr.className = "trow";
    mkToggle(tr, "syncLatch", () => "LOCK: " + (sw.syncLatch ? "LATCHED OFF" : "RECOVERS"), () => { sw.syncLatch = !sw.syncLatch; },
      "Normally a loss of lock shears the picture and then the loop re-acquires over the next few hundred milliseconds, because that is what a working circuit does. LATCHED means it never comes back: every shear stays where it happened and the next one lands on top of it. Turn it off again and the whole accumulated mess unwinds at once.");
    d.appendChild(tr);
  }
  if (id === "feedback") {
    const tr = document.createElement("div"); tr.className = "trow";
    const bm = document.createElement("button"); bm.textContent = "MODE: MIX"; bm.id = "fbModeBtn";
    bm.onclick = () => { sw.fbTrailMode = !sw.fbTrailMode; bm.textContent = "MODE: " + (sw.fbTrailMode ? "TRAIL" : "MIX"); };
    tr.appendChild(bm);
    mkToggle(tr, "rescan", () => "RESCAN: " + (sw.rescanMode ? "FULL" : "CLEAN"), () => { sw.rescanMode = !sw.rescanMode; },
      "CLEAN taps the loop before the display stage. FULL taps it after, so scanlines, mask, curvature and bloom all go back round \u2014 the software equivalent of pointing a camera at the monitor it is feeding.");
    mkToggle(tr, "fbServo", () => "SERVO: " + (sw.fbNoServo ? "DEFEATED" : "ON"), () => { sw.fbNoServo = !sw.fbNoServo; },
      "The auto-level servo keeps the loop off the black and white attractors, which is why AUTO LEVEL exists and why the interesting settings stay findable. Defeating it removes the safety net: the loop is then free to run away to white or collapse to black and stay there, which is what a feedback rig with no operator actually does.");
    d.appendChild(tr);
    const tr2 = document.createElement("div"); tr2.className = "trow";
    const WRAPS = ["CLAMP", "REPEAT", "MIRROR"], MIRS = ["NO MIRROR", "MIRROR H", "MIRROR V", "QUAD"],
      BLENDS = ["MIX", "ADD", "SCREEN", "MAX", "MIN", "DIFF"], NLS = ["CLAMP", "SOFT", "WRAP", "FOLD"],
      FLIPS = ["NONE", "FLIP H", "FLIP V", "FLIP BOTH"];
    mkToggle(tr2, "fbWrap", () => "EDGE: " + WRAPS[sw.fbWrap], () => { sw.fbWrap = (sw.fbWrap + 1) % 3; },
      "What the loop does with picture that lands outside the frame. CLAMP smears the edge inward and builds tunnels; REPEAT tiles it into lattices; MIRROR reflects it into mandalas. This one choice decides the whole family of shapes the loop can make.");
    mkToggle(tr2, "fbMirror", () => MIRS[sw.fbMirror], () => { sw.fbMirror = (sw.fbMirror + 1) % 4; },
      "Mirrors the fed-back image about the centre before it re-enters, forcing symmetry into the loop. QUAD mirrors both axes.");
    mkToggle(tr2, "fbFlip", () => "SIGN: " + FLIPS[sw.fbFlip], () => { sw.fbFlip = (sw.fbFlip + 1) % 4; },
      "Flips the sign of one or both axes of the loop transform. A flip is a reflection, not a rotation, so it cannot be reached with ROTATE at any angle: it makes the loop alternate hand each pass. With a rotation near a whole fraction of a turn this is what separates a steady spiral from a pinwheel, and it is the switch that turns a locked pattern into a drifting one.");
    d.appendChild(tr2);
    const tr3 = document.createElement("div"); tr3.className = "trow";
    mkToggle(tr3, "fbBlend", () => "INJECT: " + BLENDS[sw.fbBlend], () => { sw.fbBlend = (sw.fbBlend + 1) % 6; },
      "How the live picture is injected into the loop each pass. MIX crossfades; ADD and SCREEN build brightness; MAX keeps the brighter of the two, which is what gives long non-fading trails; DIFF subtracts, and is where the harsh psychedelic looks come from.");
    mkToggle(tr3, "fbNL", () => "CURVE: " + NLS[sw.fbNL], () => { sw.fbNL = (sw.fbNL + 1) % 4; },
      "The non-linearity applied every pass, and the most important structural choice after EDGE. CLAMP simply limits; SOFT saturates gently; WRAP folds values that leave the range back round to the other end, which makes hard banded structure; FOLD reflects them, which makes smoother interference.");
    mkToggle(tr3, "fbInvert", () => "INVERT: " + (sw.fbInvert ? "ON" : "OFF"), () => { sw.fbInvert = !sw.fbInvert; },
      "Inverts the picture on every pass, so the loop alternates polarity and structures strobe.");
    d.appendChild(tr3);
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent = "EDGE decides the family: CLAMP = tunnels, REPEAT = lattices, MIRROR = mandalas. CURVE is where the structure lives. LOOP NOISE keeps patterns regenerating — at zero the loop dies into a flat attractor.";
    d.appendChild(note);
  }
  if (id === "lab") {
    const tr = document.createElement("div"); tr.className = "trow";
    const FIELDS = ["H RAMP", "V RAMP", "RADIAL", "H SINE", "NOISE"];
    mkToggle(tr, "fieldSrc", () => "FIELD: " + FIELDS[sw.fieldSrc], () => { sw.fieldSrc = (sw.fieldSrc + 1) % 5; },
      "The shape of the modulation field: a horizontal or vertical ramp, radial from the centre, a sine, or noise.");
    d.appendChild(tr);
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent = "FIELD MOD is video-rate modulation: the field varies across the frame, so FIELD>HUE and FIELD>WARP modulate per-pixel rather than per-frame.";
    d.appendChild(note);
  }
  if (id === "field") {
    const tr0 = document.createElement("div"); tr0.className = "trow";
    const IM = ["WEAVE", "BOB", "BLEND"];
    mkToggle(tr0, "ilMode", () => "FIELDS: " + IM[sw.ilMode], () => { sw.ilMode = (sw.ilMode + 1) % 3; },
      "How the two fields are recombined. WEAVE interleaves them, which is what an interlaced signal actually is, so anything that moved between them serrates. BOB shows only the current field and fills the gaps from its neighbours, so the picture jitters up and down by half a line at field rate - the signature of a cheap deinterlacer. BLEND averages them, which removes the comb and ghosts everything that moves.", IM);
    mkToggle(tr0, "ilOrder", () => "FIELD ORDER: " + (sw.ilOrder ? "SWAPPED" : "NORMAL"), () => { sw.ilOrder = !sw.ilOrder; },
      "Swaps which field is which. On a real signal this is a fault, and it produces the stuttering backward-and-forward motion that is instantly recognisable and almost impossible to fake convincingly any other way.");
    d.appendChild(tr0);
    const fnote = document.createElement("div");
    fnote.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    fnote.textContent = "Interlace is applied to the master output, after the mixer and before the display, because that is where it happened.";
    d.appendChild(fnote);
  }
  if (id === "codec") {
    const trc = document.createElement("div"); trc.className = "trow";
    mkToggle(trc, "moshRecycle", () => "FEED: " + (sw.moshRecycle ? "RECYCLED" : "CLEAN"), () => { sw.moshRecycle = !sw.moshRecycle; },
      "CLEAN encodes the clean picture every frame, so the damage never compounds and the moshed image stays legible. RECYCLED encodes what came out of the decoder instead, so each pass is built on the last one's wreckage and the picture walks away and does not come back.");
    const st = document.createElement("span");
    st.id = "moshStat"; st.style.cssText = "color:var(--dim); font-size:8.5px; padding:0 4px; align-self:center;";
    trc.appendChild(st);
    d.appendChild(trc);
    const cnote = document.createElement("div");
    cnote.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    cnote.textContent = "A real encode/decode round trip: CODEC MOSH above zero starts it. It costs a frame or two of delay and some CPU, and the decoder will occasionally give up and re-acquire, which looks like the picture snapping back.";
    d.appendChild(cnote);
  }
  if (id === "crt") {
    const tr = document.createElement("div"); tr.className = "trow";
    const MODELS = ["FLAT / RAW", "APERTURE GRILLE", "SLOT MASK", "SHADOW MASK", "LCD STRIPE", "MONO MONITOR", "GREEN SCREEN"];
    mkToggle(tr, "outModel", () => "DISPLAY: " + MODELS[sw.outModel], () => { sw.outModel = (sw.outModel + 1) % 7; },
      "Which display the output is drawn on. Each model has its own phosphor mask geometry, so the same picture reads as an aperture-grille tube, a shadow mask, an LCD panel or a mono monitor.", MODELS);
    d.appendChild(tr);
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent = "The master display stage: pick a tube, set the beam profile, then the output transform (gamma / levels / warmth) and persistence.";
    d.appendChild(note);
  }
  if (id === "overlay") {
    const tr = document.createElement("div"); tr.className = "trow";
    const TM = ["REC", "PLAY", "PAUSE", "STOP", "F FWD", "REWIND"];
    const DM = ["NO DATE", "DATE", "DATE + TIME"];
    mkToggle(tr, "osdMode", () => "DECK: " + TM[sw.osdMode], () => { sw.osdMode = (sw.osdMode + 1) % 6; state.osdLast = ""; },
      "Which transport the burnt-in display is showing. REC blinks the way it did, and the counter only runs on the transports that would actually move the tape - forward on PLAY and REC, seven times as fast on the shuttles, and backwards on rewind.", TM);
    mkToggle(tr, "osdDate", () => DM[sw.osdDate], () => { sw.osdDate = (sw.osdDate + 1) % 3; state.osdLast = ""; },
      "The date stamp in the corner. Today's date, taken from this machine.", DM);
    mkToggle(tr, "osdZero", () => "COUNTER 0", () => { state.osdCounter = 0; state.osdLast = ""; },
      "Resets the tape counter to zero, the way the button on the front of the deck did.");
    d.appendChild(tr);
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent = "Everything between the picture and the eye. The lens comes first (distortion, fringing, the anamorphic streak), then the glass in front of the screen (smears, reflections, dust, leaks), then the panel itself, then the deck's own display burnt in over the top. DECK DISPLAY has to be above zero for the readout to appear.";
    d.appendChild(note);
  }
  if (id === "keyer") {
    const tr = document.createElement("div"); tr.className = "trow";
    mkToggle(tr, "keyMode", () => "KEY: " + (sw.keyChroma ? "CHROMA" : "LUMA"), () => { sw.keyChroma = !sw.keyChroma; }, "Whether the key selects by brightness or by hue.");
    mkToggle(tr, "showKey", () => "VIEW MATTE: " + (sw.showKeyMatte ? "ON" : "OFF"), () => { sw.showKeyMatte = !sw.showKeyMatte; }, "Shows the key as a black-and-white matte, so you can see exactly what is selected before you apply anything to it.");
    d.appendChild(tr);
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent = "Selects part of the image by brightness (or hue). Turn on VIEW MATTE: white = selected. KEY>FX glitches only the selection; KEY>FB grows feedback only there.";
    d.appendChild(note);
  }
  if (id === "frame") {
    const tr = document.createElement("div"); tr.className = "trow";
    const EDGES = ["BLACK", "TILE", "MIRROR"];
    mkToggle(tr, "edgeMode", () => "EDGE: " + EDGES[sw.edgeMode], () => { sw.edgeMode = (sw.edgeMode + 1) % 3; }, "What fills the frame when the picture is zoomed or moved away from the edges: black, a tiled repeat, or a mirrored reflection.");
    d.appendChild(tr);
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent = "Frames this channel's picture inside the raster. Each channel has its own framing.";
    d.appendChild(note);
  }
  if (id === "vhs") {
    const tr = document.createElement("div"); tr.className = "trow";
    const MODES = [["rew", "\u25c0\u25c0"], ["still", "\u23f8"], ["play", "\u25b6"], ["ff", "\u25b6\u25b6"], ["jogr", "JOG \u25c0"], ["jogf", "JOG \u25b6"]];
    const btns = {};
    const TPT = {
      rew: ["REWIND", "Scrubs this channel's source backwards, with shuttle noise bands marching through the picture."],
      still: ["STILL", "Freezes the source and parks the noise bar a paused deck lays across a held field."],
      play: ["PLAY", "Normal playback at the speed set in the transport bar above the picture."],
      ff: ["SHUTTLE", "Runs the source forward at four times speed, with shuttle bands."],
      jogr: ["JOG BACK", "Creeps the source backwards a quarter speed, frame by frame."],
      jogf: ["JOG FORWARD", "Creeps the source forwards a quarter speed."],
    };
    for (const [m, lab] of MODES) {
      const b = document.createElement("button");
      b.textContent = lab; b.style.flex = "1"; b.style.minWidth = "0";
      attachTip(b, TPT[m][0], TPT[m][1], "Applies to the channel you are editing. Works on generated patterns and text as well as files.");
      b.onclick = () => {
        setTransport(m);
        for (const k in btns) btns[k].classList.toggle("on", k === m);
      };
      btns[m] = b; tr.appendChild(b);
    }
    btns.play.classList.add("on");
    d.appendChild(tr);
    tapeBtnRefs[0] = btns;
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent = "A whole deck, per channel. Transport drives this channel's source: STILL parks a noise bar across a held field, shuttle and jog scrub with head-crossing bands. TAPE SPEED runs SP to EP \u2014 the slower the tape, the less bandwidth survives. GENERATIONS compounds GEN LOSS as if the tape had been dubbed that many times. TRACK PHASE places the mistracking band, SERVO HUNT makes the auto-tracking circuit search for it.";
    d.appendChild(note);
  }
  if (id === "gen") {
    const tr = document.createElement("div"); tr.className = "trow";
    mkToggle(tr, "genShape", () => GEN_SHAPES[state.genMode[state.activeChan].shape],
      () => { const M = state.genMode[state.activeChan]; M.shape = (M.shape + 1) % GEN_SHAPES.length; },
      "The geometry the oscillator is drawn through. SCAN is two ramps crossing, which is the classic video-synth starting point; the others bend the coordinate system into rings, spirals, tunnels, cells and polygons before the oscillator ever sees it.");
    d.appendChild(tr);
    const tr2 = document.createElement("div"); tr2.className = "trow";
    mkToggle(tr2, "genWave", () => GEN_WAVES[state.genMode[state.activeChan].wave],
      () => { const M = state.genMode[state.activeChan]; M.wave = (M.wave + 1) % GEN_WAVES.length; },
      "The oscillator waveform. SINE gives soft gradients, TRIANGLE gives clean ramps up and down, SAW gives hard sawtooth edges, SQUARE and PULSE give solid shapes, and S&H gives stepped random values.");
    mkToggle(tr2, "genCol", () => GEN_COLS[state.genMode[state.activeChan].col],
      () => { const M = state.genMode[state.activeChan]; M.col = (M.col + 1) % GEN_COLS.length; },
      "How the pattern is coloured. MONO leaves it as brightness; RGB PHASE runs the same oscillator into the three channels at different phases, which is how analogue video synths make colour; HSV SWEEP maps the pattern to hue; DUOTONE mixes two inks; BANDS quantises into flat colour steps.");
    d.appendChild(tr2);
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent = "Set this channel to SYNTH under SOURCE and the picture is computed rather than filmed. Signal flow: coordinates \u2192 shape \u2192 oscillator \u2192 cross modulation \u2192 wavefolder \u2192 comparator \u2192 colouriser. Every control here is a modulation destination, so patch an LFO into FREQ X or CROSS MOD and it becomes a moving source.";
    d.appendChild(note);
  }
  if (id === "time") {
    const tr = document.createElement("div"); tr.className = "trow";
    const st = document.createElement("button"); st.id = "btnStill"; st.textContent = "STILL";
    attachTip(st, "STILL", "Freezes this channel's source outright. The effects keep running on the held frame, so you can wreck a still.",
      "STROBE below does the same thing rhythmically \u2014 it holds each frame for a while and then lets the next one through.");
    st.onclick = () => { toggleStill(); st.classList.toggle("on", stillOf()); };
    tr.appendChild(st);
    d.appendChild(tr);
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent = "A bent frame store. ECHO blends in a frame from the past and DELAY FRM says how far back; STUTTER freezes at random; STROBE freezes on a regular beat; SHAKE knocks the picture off its position.";
    d.appendChild(note);
  }
  if (id === "glitch") {
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent = "Digital corruption: pixel sorting, macroblock databending, halftone dropout, channel-driven warps.";
    d.appendChild(note);
  }
  if (id === "flow") {
    const tr = document.createElement("div"); tr.className = "trow";
    const FF = ["MOTION", "CONTOUR", "CURL", "RADIAL", "SPIRAL", "CHROMA", "WEAVE"];
    const FE = ["CLAMP", "REPEAT", "MIRROR"];
    mkToggle(tr, "flowField", () => "FIELD: " + FF[sw.flowField], () => { sw.flowField = (sw.flowField + 1) % 7; },
      "The vector field this stage advects along. MOTION is real optical flow estimated from the picture frame to frame \u2014 that is the one that makes proper datamosh. CONTOUR runs along brightness edges, CURL churns, RADIAL and SPIRAL push out and around, CHROMA steers by colour, WEAVE crosshatches.");
    mkToggle(tr, "flowEdge", () => "EDGE: " + FE[sw.flowEdge], () => { sw.flowEdge = (sw.flowEdge + 1) % 3; },
      "What the flow stage does with picture dragged off the edge of the frame: clamp it, wrap it round, or mirror it.");
    d.appendChild(tr);
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0;";
    note.textContent = "Temporal smear with its own frame store. P-FRAME PUSH advects the held frame along the FIELD \u2014 on MOTION that is real optical flow, which is what makes proper datamosh: the picture stops updating but the movement keeps dragging it. MOSH GATE picks whether only moving (+) or only still (\u2212) parts hold. CURL rotates the whole field, so drift becomes orbit.";
    d.appendChild(note);
  }
}

export function resetChannelFX() {
  pushHistory();
  const targets = state.linkChans ? CHANNELS : [state.activeChan];
  for (const p of CLIST) {
    if (p.sec === "gen" || p.sec === "txt") continue;
    for (const ch of targets) { state.chanBase[ch][p.id] = p.def; modState.morphOverride.add(ch + ":" + p.id); }
  }
  const sw = state.switches;
  sw.fbTrailMode = false; sw.rescanMode = false;
  sw.fbWrap = 0; sw.fbMirror = 0; sw.fbBlend = 0; sw.fbNL = 0; sw.fbInvert = false; sw.fbFlip = 0; sw.fbTap = 0; sw.fbNoServo = false;
  sw.fieldSrc = 0; sw.flowField = 0; sw.flowEdge = 0;
  sw.scanRevH = false; sw.scanRevV = false; sw.syncLatch = false;
  sw.keyChroma = false; sw.showKeyMatte = false;
  for (const ch of targets) {
    setTransport("play", ch);
    Object.keys(state.stageEnabled).forEach((k) => { state.stageEnabled[k] = true; });
  }
  modState.routes = modState.routes.filter((r) => targets.indexOf(r.ch || "A") < 0);
  bumpParams();
  refreshUI();
  renderRoutes();
  refreshToggles();
  refreshBypassBtns();
  renderChain();
  toast("Reset the effects on channel " + targets.join("+") + " — source untouched");
}

export function resetSection(id) {
  for (const p of PLIST) {
    if (p.sec !== id) continue;
    if (p.master) { state.mBase[p.id] = p.def; modState.morphOverride.add("M:" + p.id); }
    else if (state.linkChans) { for (const ch of CHANNELS) { state.chanBase[ch][p.id] = p.def; modState.morphOverride.add(ch + ":" + p.id); } }
    else { state.chanBase[state.activeChan][p.id] = p.def; modState.morphOverride.add(state.activeChan + ":" + p.id); }
  }
  const sw = state.switches;
  if (id === "feedback") { sw.fbTrailMode = false; sw.rescanMode = false; sw.fbWrap = 0; sw.fbMirror = 0; sw.fbBlend = 0; sw.fbNL = 0; sw.fbInvert = false; sw.fbFlip = 0; }
  if (id === "lab") sw.fieldSrc = 0;
  if (id === "flow") { sw.flowField = 0; sw.flowEdge = 0; }
  if (id === "gen") state.genMode[state.activeChan] = { shape: 0, wave: 0, col: 1 };
  if (id === "vhs") {
    setTransport("play");
    if (tapeBtnRefs[0]) for (const k in tapeBtnRefs[0]) tapeBtnRefs[0][k].classList.toggle("on", k === "play");
  }
  if (id === "crt") sw.outModel = 0;
  if (id === "mixer") { sw.mixMode = 0; sw.wipeInv = false; const sm = document.getElementById("selMixMode"); if (sm) sm.value = 0; }
  if (id === "frame") sw.edgeMode = 0;
  if (id === "keyer") { sw.keyChroma = false; sw.showKeyMatte = false; }
  if (id === "grade") { state.gradePalette = []; state.gradeHuePhase = 0; refreshGradeUI(); }
  if (id === "guard") {
    state.frameGuard = BI.guardDefault("free");
    for (const c of CHANNELS) delete state.frameGuardCh[c];
    bumpParams();
    refreshGuardUI();
  }
  bumpParams();
  refreshUI();
  refreshToggles();
}

export function refreshToggles() {
  if (typeof document === "undefined") return;
  const sw = state.switches;
  const setSel = (id, v) => { const e = document.getElementById(id); if (e) e.value = String(v); };
  setSel("selMixMode", sw.mixMode); setSel("selMixMode2", sw.mixMode2); setSel("selMixModeM", sw.mixModeM);
  setSel("selMixBlendb1", sw.mixBlend); setSel("selMixBlendb2", sw.mixBlend2); setSel("selMixBlendbM", sw.mixBlendM);
  setSel("selMeltb1", sw.meltMode); setSel("selMeltb2", sw.meltMode2); setSel("selMeltbM", sw.meltModeM);
  setSel("selMixKeyb1", sw.mixKey); setSel("selMixKeyb2", sw.mixKey2); setSel("selMixKeybM", sw.mixKeyM);
  for (const k in stripInvBtns) {
    const r = stripInvBtns[k];
    const isWipe = r.mode() >= 1 && r.mode() <= 12;
    r.btn.disabled = !isWipe;
    r.btn.classList.toggle("dim", !isWipe);
    r.btn.classList.toggle("on", isWipe && r.get());
  }
  for (const k in toggleRefs) toggleRefs[k].btn.textContent = toggleRefs[k].labelFn();
  const fm = document.getElementById("fbModeBtn");
  if (fm) fm.textContent = "MODE: " + (sw.fbTrailMode ? "TRAIL" : "MIX");
  if (tapeBtnRefs[0]) {
    const m = transportOf(state.activeChan);
    for (const k in tapeBtnRefs[0]) tapeBtnRefs[0][k].classList.toggle("on", k === m);
  }
}

export function refreshUI() {
  bumpParams();
  hooks.syncTextEditor();
  for (const p of PLIST) {
    const r = uiRefs[p.id]; if (!r) continue;
    const v = getBase(p.id);
    r.slider.value = v;
    setReadout(r.val, fmt(p, v));
  }
  for (const m of stripMelt) {
    const v = getBase(m.p.id);
    m.slider.value = v;
    setReadout(m.val, fmt(m.p, v));
  }
  const fm = document.getElementById("fbModeBtn");
  if (fm) fm.textContent = "MODE: " + (state.switches.fbTrailMode ? "TRAIL" : "MIX");
  if (tapeBtnRefs[0]) {
    const m = transportOf(state.activeChan);
    for (const k in tapeBtnRefs[0]) tapeBtnRefs[0][k].classList.toggle("on", k === m);
  }
}

function chainZoneOrder(followRail) {
  const stageSecs = followRail
    ? state.chainOrder.flatMap((k) => (STAGE_INFO[k] ? STAGE_INFO[k].sec : []))
    : ["signal", "sync", "vhs", "enhancer", "contour", "color", "glitch", "lab", "flow"];
  const seen = new Set();
  const out = [];
  for (const id of CHAIN_HEAD.concat(stageSecs, CHAIN_TAIL)) {
    if (secEls[id] && !seen.has(id)) { seen.add(id); out.push(id); }
  }
  for (const sec of SECTIONS) {
    if (sec.zone === "chain" && !seen.has(sec.id) && secEls[sec.id]) out.push(sec.id);
  }
  return out;
}

function orderChainZone(followRail) {
  const body = zoneEls.chain;
  if (!body) return;
  for (const id of chainZoneOrder(followRail)) body.appendChild(secEls[id]);
}

export function saveSectionOrder() {
  try {
    if (!zoneEls.chain) return;
    const ids = [...zoneEls.chain.children].map((el) => {
      for (const k in secEls) if (secEls[k] === el) return k;
      return null;
    }).filter(Boolean);
    localStorage.setItem("bendr.secorder2", JSON.stringify(ids));
  } catch (_) {}
}

export function loadSectionOrder() {
  try {
    const ids = JSON.parse(localStorage.getItem("bendr.secorder2") || "[]");
    if (!ids.length || !zoneEls.chain) return;
    const valid = ids.filter((id) => {
      const sec = SECTIONS.find((x) => x.id === id);
      return sec && sec.zone === "chain" && secEls[id];
    });
    for (const id of valid) zoneEls.chain.appendChild(secEls[id]);
  } catch (_) {}
}

export function saveCollapse() {
  try {
    const st = {};
    for (const k in secEls) st[k] = secEls[k].classList.contains("collapsed");
    localStorage.setItem("bendr.collapse", JSON.stringify(st));
  } catch (_) {}
}

export function loadCollapse() {
  let st = null;
  try { st = JSON.parse(localStorage.getItem("bendr.collapse")); } catch (_) {}
  if (!st) st = { gen: true };
  const SECZONE = {};
  for (const q of SECTIONS) SECZONE[q.id] = q.zone;
  for (const k in st) if (secEls[k] && st[k] && SECZONE[k] === "chain") secEls[k].classList.add("collapsed");
}

export function revealSection(id) {
  const d = secEls[id];
  if (!d) return;
  d.classList.remove("collapsed");
  saveCollapse();
  d.scrollIntoView({ block: "start", behavior: "smooth" });
}

export function collapseAll(v) {
  for (const k in secEls) secEls[k].classList.toggle("collapsed", v);
  saveCollapse();
}

function makeSectionDraggable(el, head, id) {
  const grab = document.createElement("span");
  grab.className = "grab"; grab.textContent = "\u2059";
  grab.draggable = true;
  grab.title = "Drag to reorder this section";
  grab.onclick = (e) => e.stopPropagation();
  grab.addEventListener("dragstart", (e) => {
    dragSec = el; el.classList.add("secdrag");
    e.dataTransfer.effectAllowed = "move";
    try { e.dataTransfer.setData("text/plain", id); } catch (_) {}
    e.stopPropagation();
  });
  grab.addEventListener("dragend", () => {
    if (dragSec) dragSec.classList.remove("secdrag");
    dragSec = null;
    document.querySelectorAll(".sec").forEach((x) => x.classList.remove("secover"));
    saveSectionOrder();
  });
  head.insertBefore(grab, head.firstChild);
  el.addEventListener("dragover", (e) => {
    if (!dragSec || dragSec === el) return;
    e.preventDefault(); e.dataTransfer.dropEffect = "move";
    el.classList.add("secover");
  });
  el.addEventListener("dragleave", () => el.classList.remove("secover"));
  el.addEventListener("drop", (e) => {
    if (!dragSec || dragSec === el) return;
    e.preventDefault(); e.stopPropagation();
    el.classList.remove("secover");
    const host = el.parentNode;
    if (host && host === dragSec.parentNode) host.insertBefore(dragSec, el);
    saveSectionOrder();
  });
}

export function mkSection(id, cls, name, hostEl) {
  const d = document.createElement("div"); d.className = "sec " + cls;
  const h = document.createElement("h3");
  h.innerHTML = "<span class='caret'>\u25be</span><span class='led'></span>" + name;
  h.onclick = () => { d.classList.toggle("collapsed"); saveCollapse(); };
  if (SECHELP[id]) attachTip(h, name, SECHELP[id], "Click to collapse");
  d.appendChild(h);
  const body = document.createElement("div"); body.className = "secbody";
  d.appendChild(body);
  secEls[id] = d;
  const host = hostEl || zoneEls.tools;
  if (host) host.appendChild(d);
  d.appendChild = body.appendChild.bind(body);
  return d;
}

function buildZones(panel) {
  for (const z of ZONES) {
    const wrap = document.createElement("div");
    wrap.className = "zone zone-" + z.id;
    const h = document.createElement("div");
    h.className = "zonehead";
    const lab = document.createElement("span");
    lab.textContent = z.label;
    h.appendChild(lab);
    attachTip(h, z.label, z.note);
    if (z.id === "chain") {
      const fc = document.createElement("button");
      fc.textContent = "FOLLOW CHAIN";
      attachTip(fc, "FOLLOW CHAIN", "Reorders these sections to match the order of the stages on the rail above the picture, so the panel reads in the order the signal is actually processed.");
      fc.onclick = () => { orderChainZone(true); saveSectionOrder(); toast("Panel follows the signal chain"); };
      const rs = document.createElement("button");
      rs.textContent = "RESET ORDER";
      attachTip(rs, "RESET ORDER", "Puts these sections back into the default signal-path order. Does not touch any value.");
      rs.onclick = () => { orderChainZone(false); saveSectionOrder(); toast("Panel order reset"); };
      const rf = document.createElement("button");
      rf.textContent = "RESET FX";
      attachTip(rf, "RESET THIS CHANNEL", "Every effect on this channel back to default in one press, without touching what the channel is looking at. The source stays loaded, the pattern synth keeps its patch, and the other three channels and the master are untouched. LINK does all four. Undoable with Z.");
      rf.onclick = () => resetChannelFX();
      h.appendChild(fc); h.appendChild(rs); h.appendChild(rf);
    }
    wrap.appendChild(h);
    const body = document.createElement("div");
    body.className = "zonebody";
    wrap.appendChild(body);
    zoneEls[z.id] = body;
    panel.appendChild(wrap);
  }
}

function buildFilterBar(panel) {
  const bar = document.createElement("div"); bar.id = "pfilter";
  const inp = document.createElement("input");
  inp.type = "text"; inp.id = "pfilterInput"; inp.placeholder = "NARROW THIS PANEL";
  inp.spellcheck = false;
  const mk = (label, tip) => {
    const b = document.createElement("button"); b.className = "fchip"; b.textContent = label;
    attachTip(b, label, tip);
    b.onclick = () => { b.classList.toggle("on"); applyFilter(); };
    return b;
  };
  const cMod = mk("MOVING", "Show only the parameters something is currently driving \u2014 a modulator, or a bend pad you are holding.");
  const cChg = mk("CHANGED", "Show only the parameters that are away from their default on the channel you are editing.");
  const clr = document.createElement("button"); clr.className = "fchip"; clr.textContent = "\u2715";
  attachTip(clr, "CLEAR FILTER", "Back to the whole panel. Escape does the same.");
  clr.onclick = () => { inp.value = ""; cMod.classList.remove("on"); cChg.classList.remove("on"); applyFilter(); };
  window.__clearFilter = () => { inp.value = ""; cMod.classList.remove("on"); cChg.classList.remove("on"); applyFilter(); };
  {
    const find = document.createElement("button");
    find.id = "pfilterFind"; find.textContent = "FIND \u2026";
    attachTip(
      find, "FIND A PARAMETER",
      "Searches all four hundred and thirteen controls by name, by section, and by what the help says they do, then takes you to the one you pick \u2014 opening the right tab and section on the way. Keyboard: /",
      "The box beside it does something different: it narrows the panel you are already looking at."
    );
    find.onclick = () => openParamJump();
    bar.appendChild(find);
  }
  const count = document.createElement("span"); count.id = "pfilterCount";
  inp.addEventListener("input", () => applyFilter());
  inp.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") { inp.value = ""; cMod.classList.remove("on"); cChg.classList.remove("on"); applyFilter(); inp.blur(); }
  });
  bar.appendChild(inp); bar.appendChild(cMod); bar.appendChild(cChg); bar.appendChild(clr); bar.appendChild(count);
  panel.appendChild(bar);
  window.__focusFilter = () => { inp.focus(); inp.select(); };
  hooks.focusFilter = window.__focusFilter;

  applyFilter = function () {
    const q = (inp.value || "").trim().toLowerCase();
    const modOnly = cMod.classList.contains("on"), chgOnly = cChg.classList.contains("on");
    filterOn = !!(q || modOnly || chgOnly);
    document.body.classList.toggle("filtering", filterOn);
    const routed = new Set(modState.routes.map((r) => r.dst));
    for (const b in modState.bendMix) if (modState.bendMix[b] > 0.01) for (const pid in BENDS[b]) routed.add(pid);
    let shown = 0;
    for (const p of PLIST) {
      const r = uiRefs[p.id];
      if (!r || !r.row) continue;
      let ok = true;
      if (q) {
        ok = p.name.toLowerCase().indexOf(q) >= 0
          || p.sec.toLowerCase().indexOf(q) >= 0
          || (PHELP[p.id] || "").toLowerCase().indexOf(q) >= 0;
      }
      if (ok && modOnly) ok = routed.has(p.id);
      if (ok && chgOnly) ok = Math.abs(getBase(p.id) - p.def) > 1e-6;
      r.row.style.display = ok ? "" : "none";
      if (ok) shown++;
    }
    for (const id in secEls) {
      const d = secEls[id];
      if (!d.closest) continue;
      if (d.classList.contains("srcoff")) { d.style.display = "none"; continue; }
      if (!filterOn) { d.style.display = ""; continue; }
      const any = Array.prototype.some.call(d.querySelectorAll(".prow"), (x) => x.style.display !== "none");
      d.style.display = any ? "" : "none";
    }
    count.textContent = filterOn ? shown + " OF " + PLIST.length : "";
  };
}

export function refreshSourceSections() {
  const mode = SRC[state.activeChan] ? SRC[state.activeChan].mode : "";
  for (const id in SEC_FOR_SRC) {
    const d = secEls[id];
    if (!d) continue;
    const off = SEC_FOR_SRC[id].indexOf(mode) < 0;
    d.classList.toggle("srcoff", off);
    if (!off) d.style.display = "";
  }
  const btns = tapeBtnRefs[0];
  if (btns && SRC[state.activeChan]) {
    const caps = srcCaps(SRC[state.activeChan]);
    for (const k in btns) {
      const off = caps.live && k !== "play" && k !== "still";
      btns[k].disabled = off;
      btns[k].classList.toggle("dim", off);
    }
  }
  if (filterOn) applyFilter();
}

export function buildPanel() {
  const panel = document.getElementById("panel");
  if (!panel) return;
  buildChanBar(panel);
  buildFilterBar(panel);
  buildZones(panel);

  for (const sec of SECTIONS) {
    const d = document.createElement("div");
    d.className = "sec " + sec.cls;
    const h = document.createElement("h3");
    const tag = MASTER_SECS.has(sec.id) ? "<span class='sectag master'>MASTER</span>" : "<span class='sectag chan'></span>";
    h.innerHTML = "<span class='caret'>\u25be</span><span class='led'></span>" + sec.name + tag;

    const stg = stageOfSection(sec.id);
    if (stg || BYPASS_SECS.has(sec.id)) {
      const by = document.createElement("button");
      by.className = "secbypass";
      if (stg) by.dataset.stage = stg;
      by.dataset.sec = sec.id;
      attachTip(
        by, "SWITCH THIS SECTION OUT",
        "Takes this section out of the signal path and nothing else, on every channel. Its controls keep their values and stop having any effect, so shutting the eye and opening it again puts you back exactly where you were.",
        "The pills on the rail above the picture switch out a whole stage at once, which is several sections."
      );
      by.onclick = (e) => {
        e.stopPropagation();
        state.secBypass[sec.id] = !state.secBypass[sec.id];
        state.secBypassOn = Object.keys(state.secBypass).some((k) => state.secBypass[k]);
        bumpParams();
        refreshBypassBtns();
      };
      by.innerHTML = EYE_OPEN;
      h.appendChild(by);
    }

    const hb = document.createElement("button");
    hb.className = "sechelp"; hb.textContent = "?";
    attachTip(hb, "SECTION REFERENCE", "Opens the manual at this section, with every control in it and what each one does.");
    hb.onclick = (e) => { e.stopPropagation(); openSectionHelp(sec.id); };
    h.appendChild(hb);

    const rl = document.createElement("button");
    rl.className = "secroll"; rl.textContent = "\u2684";
    attachTip(rl, "RANDOMIZE SECTION", "Rolls every control in this section only, on the channels the big RANDOMIZE button is currently set to touch \u2014 leaving every other section exactly as it is.", "Z undoes it, same as RANDOMIZE.");
    rl.onclick = (e) => { e.stopPropagation(); randomizeSection(sec.id); };
    h.appendChild(rl);

    const rb = document.createElement("button");
    rb.className = "secreset"; rb.textContent = "RESET";
    attachTip(rb, "RESET SECTION", "Returns every control in this section to its default, on the channel you are editing.", "Individual controls reset with a double-click, or the \u21ba that appears when you hover the row.");
    rb.onclick = (e) => { e.stopPropagation(); resetSection(sec.id); };
    h.appendChild(rb);

    if (sec.zone === "chain") h.onclick = () => { d.classList.toggle("collapsed"); saveCollapse(); };
    d.appendChild(h);
    if (sec.zone === "chain") makeSectionDraggable(d, h, sec.id);
    if (SECHELP[sec.id]) {
      attachTip(
        h, sec.name, SECHELP[sec.id],
        (sec.zone === "chain" ? "Click to collapse \u00b7 drag the handle to reorder \u00b7 " : "Click to collapse \u00b7 ")
        + "ROLL randomizes just this section \u00b7 RESET returns the whole section to defaults"
      );
    }

    const body = document.createElement("div"); body.className = "secbody";
    d.appendChild(body);
    secEls[sec.id] = d;
    sectionExtras(sec.id, body);

    for (const p of PLIST.filter((p2) => p2.sec === sec.id && !STRIP_PARAMS.has(p2.id))) {
      const row = document.createElement("div"); row.className = "prow";
      const lab = document.createElement("label"); lab.textContent = p.name;
      lab.htmlFor = "prm_" + p.id;
      attachTip(
        lab, p.name, PHELP[p.id] || "",
        "Type into the number to set it exactly \u00b7 double-click the slider or press \u21ba to reset \u00b7 right-click to patch a modulator \u00b7 click while MIDI learn is on to map a controller"
      );
      lab.onclick = () => { if (isMidiLearnMode()) armMidiLearn(p.id); };
      lab.addEventListener("dblclick", () => resetParam(p));
      row.addEventListener("contextmenu", (e) => { e.preventDefault(); openModMenu(e, p); });

      const wrap = document.createElement("div"); wrap.className = "sldwrap";
      const s = document.createElement("input");
      s.type = "range"; s.min = p.min; s.max = p.max; s.step = (p.max - p.min) / 400; s.value = getBase(p.id);
      s.id = "prm_" + p.id;
      s.setAttribute("aria-label", p.name + " (" + p.sec + ")");
      s.addEventListener("pointerdown", armGesture);
      s.addEventListener("input", () => {
        const v = parseFloat(s.value);
        setBase(p.id, v);
        setReadout(val, fmt(p, v));
        if (p.master) modState.morphOverride.add("M:" + p.id);
        else if (state.linkChans) { for (const ch of CHANNELS) modState.morphOverride.add(ch + ":" + p.id); }
        else modState.morphOverride.add(state.activeChan + ":" + p.id);
        if (p.id === "abMix" && v > 0.03 && SRC.B && !SRC.B.has) {
          if (!window.__abHintT || performance.now() - window.__abHintT > 6000) {
            window.__abHintT = performance.now();
            toast("A>B FADER brings in channel B — give channel B a source first (switch to B and pick FILE / CAM / PATTERN)");
          }
        }
      });
      s.addEventListener("dblclick", () => { setBase(p.id, p.def); s.value = p.def; setReadout(val, fmt(p, p.def)); });
      const tick = document.createElement("div"); tick.className = "modtick";
      wrap.appendChild(s); wrap.appendChild(tick);
      const val = document.createElement("input"); val.className = "val"; val.value = fmt(p, getBase(p.id));
      makeReadoutField(p, val, s);
      const rst = document.createElement("button"); rst.className = "prst"; rst.textContent = "\u21ba";
      attachTip(rst, "RESET " + p.name, "Back to the default (" + fmt(p, p.def) + ").",
        "Shift-click for the bottom of the range (" + fmt(p, p.min) + "). Double-clicking the slider does the same as a plain click.");
      rst.onclick = (e) => { e.stopPropagation(); resetParam(p, e.shiftKey); };
      row.appendChild(lab); row.appendChild(wrap); row.appendChild(val); row.appendChild(rst);
      body.appendChild(row);
      uiRefs[p.id] = { slider: s, val, tick, row, label: lab };
    }

    sectionExtrasAfter(sec.id, body);
    const DOCKZONE = { mix: "mixdock", layerdock: "layerdock", perform: "performdock", outdock: "outdock" };
    const host = DOCKZONE[sec.zone] ? document.getElementById(DOCKZONE[sec.zone]) : (zoneEls[sec.zone] || zoneEls.chain);
    if (host) host.appendChild(d);
  }

  const tap = document.getElementById("btnTap");
  if (tap) tap.onclick = tapTempo;
  initTempoField();
  updateTempoUI();

  buildAudioSection(mkSection);
  buildStemSection(mkSection);

  hooks.refreshUI = refreshUI;
  hooks.refreshToggles = refreshToggles;
  hooks.refreshGradeUI = refreshGradeUI;
  hooks.refreshGuardUI = refreshGuardUI;
  hooks.refreshSourceSections = refreshSourceSections;
  hooks.revealSection = revealSection;
  hooks.resetSection = resetSection;
}

export function startPanelTimers() {
  setInterval(() => {
    const el = document.getElementById("moshStat");
    if (el) el.textContent = getMoshStatusText();
  }, 500);

  setInterval(() => {
    const routed = new Set(modState.routes.map((r) => r.dst));
    for (const b in modState.bendMix) if (modState.bendMix[b] > 0.01) for (const pid in BENDS[b]) routed.add(pid);
    for (const p of PLIST) {
      const r = uiRefs[p.id]; if (!r) continue;
      if (routed.has(p.id)) {
        const f = (getCur(p.id) - p.min) / (p.max - p.min);
        r.tick.style.display = "block";
        r.tick.style.left = "calc(" + (f * 100).toFixed(1) + "% - 1px)";
      } else {
        r.tick.style.display = "none";
      }
    }
    for (const m of stripMelt) {
      if (routed.has(m.p.id)) {
        const f = (getCur(m.p.id) - m.p.min) / (m.p.max - m.p.min);
        m.tick.style.display = "block";
        m.tick.style.left = "calc(" + (f * 100).toFixed(1) + "% - 1px)";
      } else {
        m.tick.style.display = "none";
      }
    }
    for (const k in meterEls) {
      meterEls[k].style.width = (Math.min(1, audioBands[k]) * 100).toFixed(0) + "%";
    }
    for (const t of audioState.audioTaps) {
      const el = tapMeterEls[t.id];
      if (el) el.style.width = (Math.min(1, t.val) * 100).toFixed(0) + "%";
    }
  }, 66);

  setInterval(() => {
    for (const sec of SECTIONS) {
      const d = secEls[sec.id];
      if (!d || !d.classList) continue;
      let live = false;
      for (const p of PLIST) {
        if (p.sec !== sec.id) continue;
        if (Math.abs(getBase(p.id) - p.def) > 1e-6) { live = true; break; }
      }
      d.classList.toggle("active", live);
    }
  }, 700);
}
