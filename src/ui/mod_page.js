/* Live MOD dock cards (LFO/ENV/MACRO/Audio Tap) and AUDIO REACT + STEMS dock panels. */
import { CHANNELS, P } from "../core/params.js";
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import {
  AUD_BANDS, AUD_MAX, audioCfg, audioState,
  ensureAudioCtx, ensureAudioFileEl, wireAudioFile, wireMic, wireTaps, openMic,
  listAudioDevices, setAudioMode, mkAudTap, audTapById,
} from "../audio/engine.js";
import {
  STEM_MAX, stemsState, stemBytes, stemsPos, stemsPlay, stemsStop, stemsRewind,
  stemDrop, stemsClear, addStemFiles,
} from "../audio/stems.js";
import {
  MODHIST_N, LFO_SHAPES, SYNC_DIVS, ENV_MODES,
  modState, envTrigList, mkLfo, mkEnv, mkMacro, modById, rebuildMODSRC,
} from "../audio/mod_engine.js";
import { SRC } from "../sources/manager.js";
import { attachTip, toast, setReadout, makeNumField, lfoHz, lfoNote } from "./helpers.js";
import { openParamPicker, addRoute, focusModSource, renderRoutes } from "./mod_matrix.js";

export const modCards = {};
export const modMacroRefs = {};
export const audioUIRefs = [];
export const meterEls = {};
export const tapMeterEls = {};

let tapDock = null;
let _refreshStemUI = () => {};
let _buildStemList = () => {};
let _paintStemMeters = () => {};
let _refreshAudioDeviceUI = () => {};
let _refreshAudioFileUI = () => {};

export function hzFmt(v) {
  return v >= 1000 ? (v / 1000).toFixed(1) + "k" : Math.round(v);
}

export function fmtClock(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60), r = Math.floor(sec % 60);
  return m + ":" + (r < 10 ? "0" : "") + r;
}

export function refreshStemUI() { _refreshStemUI(); }
export function buildStemList() { _buildStemList(); }
export function paintStemMeters() { _paintStemMeters(); }
export function refreshAudioDeviceUI() { _refreshAudioDeviceUI(); }
export function refreshAudioFileUI() { _refreshAudioFileUI(); }
export function refreshAudioUI() { for (const r of audioUIRefs) r.refresh(); }

export function refreshLfoUI() {
  for (const id in modMacroRefs) {
    const m = modById(id), r = modMacroRefs[id];
    if (m && r) { r.slider.value = m.val; r.upd(); }
  }
}

export function buildModPage() {
  const grid = document.getElementById("modgrid");
  if (!grid) return;
  for (const k in modCards) delete modCards[k];
  for (const k in modMacroRefs) delete modMacroRefs[k];
  grid.innerHTML = "";

  const addCard = document.createElement("div");
  addCard.className = "modcard addcard";
  const ah = document.createElement("h4"); ah.textContent = "ADD MODULATOR";
  addCard.appendChild(ah);
  for (const [label, make, tip] of [
    ["+ LFO", mkLfo, "A free-running or tempo-synced oscillator. Ten shapes, twenty sync divisions. Add as many as you want."],
    ["+ ENVELOPE", mkEnv, "Fires and decays when something happens rather than running continuously: a bend pad, an audio hit, a scene cut, or the tempo. This is how you get punctuation instead of constant motion."],
    ["+ MACRO", mkMacro, "One knob driving as many parameters as you point it at, each with its own depth, curve and direction. Build a 'more broken' control that means something specific to this patch."],
  ]) {
    const btn = document.createElement("button");
    btn.textContent = label;
    btn.style.width = "100%";
    attachTip(btn, label.replace("+ ", ""), tip);
    btn.onclick = () => {
      const m = make();
      modState.mods.push(m);
      rebuildMODSRC();
      buildModPage();
      renderRoutes();
      setTimeout(() => focusModSource(m.id), 30);
      toast(m.name + " added");
    };
    addCard.appendChild(btn);
  }
  {
    const btn = document.createElement("button");
    btn.textContent = "+ AUDIO TAP";
    btn.style.width = "100%";
    attachTip(
      btn, "AUDIO TAP",
      "A listener on one input channel, narrowed to one band. On an interface with separate outputs into it, that means the kick on input 1 can drive one parameter while the hats on input 3 drive another. Set the channel and the band on the AUDIO REACT \u00b7 CHANNEL TAPS panel, then patch it like any other modulator. Every tap is also an envelope trigger."
    );
    btn.onclick = () => {
      if (audioState.audioTaps.length >= AUD_MAX) { toast("That is as many taps as the interface list goes to", true); return; }
      const t = mkAudTap();
      audioState.audioTaps.push(t);
      rebuildMODSRC();
      wireTaps();
      buildAudTapList();
      buildModPage();
      renderRoutes();
      setTimeout(() => focusModSource(t.id), 30);
      toast(t.name + " added");
    };
    addCard.appendChild(btn);
  }
  grid.appendChild(addCard);

  const groups = [
    { cls: "", ids: modState.mods.map((m) => m.id) },
    { cls: "audio", ids: audioState.audioTaps.map((t) => t.id) },
    { cls: "audio", ids: ["bass", "mid", "high"] },
    { cls: "vid", ids: ["motion", "bright", "cut"] },
    { cls: "", ids: ["chaos", "drift", "spike"] },
  ];
  for (const g of groups) {
    for (const id of g.ids) {
      const src = modState.MODSRC.find((x) => x.id === id);
      if (!src) continue;
      const m = modById(id);
      const tp = audTapById(id);
      const own = m || tp;
      const card = document.createElement("div");
      card.className = "modcard " + g.cls + (own ? " usermod" : "");
      const h = document.createElement("h4");
      const nm = document.createElement("span");
      nm.textContent = src.name;
      if (own) {
        nm.className = "modname";
        nm.title = "Click to rename";
        nm.onclick = () => {
          const v = (prompt("Name this modulator", own.name) || "").trim();
          if (!v) return;
          own.name = v;
          rebuildMODSRC();
          buildModPage();
          renderRoutes();
        };
      }
      h.appendChild(nm);
      if (m && m.type !== "lfo") {
        const tag = document.createElement("i");
        tag.className = "mtype"; tag.textContent = m.type === "env" ? "ENV" : "MACRO";
        h.appendChild(tag);
      }
      if (tp) {
        const tag = document.createElement("i");
        tag.className = "mtype"; tag.textContent = "IN " + ((tp.chan | 0) + 1);
        h.appendChild(tag);
      }
      const val = document.createElement("span");
      val.style.cssText = "margin-left:auto; color:var(--txt); font-size:9px;";
      h.appendChild(val);
      if (own) {
        const del = document.createElement("button");
        del.className = "moddel"; del.textContent = "\u2715";
        attachTip(del, "REMOVE", "Deletes this modulator and every route using it.");
        del.onclick = () => {
          if (tp) {
            audioState.audioTaps.splice(audioState.audioTaps.indexOf(tp), 1);
            if (audioState.audNodes[tp.id]) {
              try { audioState.audNodes[tp.id].an.disconnect(); } catch (_) {}
              delete audioState.audNodes[tp.id];
            }
            for (const mm of modState.mods) if (mm.trig === "aud:" + tp.id) mm.trig = "manual";
            wireTaps();
            buildAudTapList();
          } else {
            modState.mods.splice(modState.mods.indexOf(m), 1);
          }
          modState.routes = modState.routes.filter((r) => r.src !== own.id);
          rebuildMODSRC();
          buildModPage();
          renderRoutes();
          toast(own.name + " removed");
        };
        h.appendChild(del);
      }
      card.appendChild(h);
      const cv = document.createElement("canvas");
      cv.width = 250; cv.height = 44;
      card.appendChild(cv);

      if (tp) {
        const mkrow = (label, el) => {
          const r = document.createElement("div"); r.className = "mcrow";
          const l = document.createElement("label"); l.textContent = label;
          r.appendChild(l); r.appendChild(el);
          card.appendChild(r);
          return r;
        };
        const chs = document.createElement("select");
        const fillCh = () => {
          chs.innerHTML = "";
          const n = Math.max(2, Math.min(AUD_MAX, audioState.audInChannels || 2));
          for (let i2 = 0; i2 < n; i2++) {
            const o = document.createElement("option"); o.value = i2; o.textContent = "INPUT " + (i2 + 1); chs.appendChild(o);
          }
          chs.value = String(Math.min(n - 1, tp.chan | 0));
        };
        fillCh();
        chs.onmousedown = fillCh;
        chs.onchange = () => { tp.chan = parseInt(chs.value, 10) || 0; wireTaps(); rebuildMODSRC(); buildModPage(); renderRoutes(); };
        mkrow("INPUT", chs);

        const bnd = document.createElement("select");
        for (const [nmb, lo, hi] of AUD_BANDS) {
          const o = document.createElement("option"); o.value = lo + "," + hi; o.textContent = nmb; bnd.appendChild(o);
        }
        const cust = document.createElement("option"); cust.value = "custom"; cust.textContent = "CUSTOM"; bnd.appendChild(cust);
        const matchBand = () => {
          const hit = AUD_BANDS.find((b) => b[1] === tp.lo && b[2] === tp.hi);
          bnd.value = hit ? (hit[1] + "," + hit[2]) : "custom";
        };
        matchBand();
        bnd.onchange = () => {
          if (bnd.value === "custom") return;
          const [lo, hi] = bnd.value.split(",").map(Number);
          tp.lo = lo; tp.hi = hi; tp.peak = 0.05;
          loS.value = Math.log10(tp.lo); hiS.value = Math.log10(tp.hi); updHz();
        };
        mkrow("BAND", bnd);

        const loS = document.createElement("input");
        loS.type = "range"; loS.step = 0.001; loS.min = Math.log10(20); loS.max = Math.log10(16000); loS.value = Math.log10(tp.lo);
        const loV = document.createElement("input"); loV.className = "mcval";
        const hiS = document.createElement("input");
        hiS.type = "range"; hiS.step = 0.001; hiS.min = Math.log10(20); hiS.max = Math.log10(16000); hiS.value = Math.log10(tp.hi);
        const hiV = document.createElement("input"); hiV.className = "mcval";
        const hzParse = (t) => {
          const n = parseFloat(String(t).replace(/[^0-9.+\-eE]/g, ""));
          return /k/i.test(String(t)) ? n * 1000 : n;
        };
        const showLo = makeNumField(loV, {
          label: "band low edge in hertz", min: 20, max: 16000, parse: hzParse,
          get: () => tp.lo,
          set: (v) => { tp.lo = Math.min(Math.max(20, v), tp.hi - 5); tp.peak = 0.05; loS.value = Math.log10(tp.lo); },
          fmt: hzFmt,
        });
        const showHi = makeNumField(hiV, {
          label: "band high edge in hertz", min: 20, max: 16000, parse: hzParse,
          get: () => tp.hi,
          set: (v) => { tp.hi = Math.max(Math.min(16000, v), tp.lo + 5); tp.peak = 0.05; hiS.value = Math.log10(tp.hi); },
          fmt: hzFmt,
        });
        const updHz = () => { showLo(); showHi(); matchBand(); };
        loS.addEventListener("input", () => { tp.lo = Math.min(Math.pow(10, parseFloat(loS.value)), tp.hi - 5); tp.peak = 0.05; updHz(); });
        hiS.addEventListener("input", () => { tp.hi = Math.max(Math.pow(10, parseFloat(hiS.value)), tp.lo + 5); tp.peak = 0.05; updHz(); });
        { const r = mkrow("LO", loS); r.appendChild(loV); }
        { const r = mkrow("HI", hiS); r.appendChild(hiV); }
        updHz();

        const gS = document.createElement("input");
        gS.type = "range"; gS.min = 0; gS.max = 3; gS.step = 0.01; gS.value = tp.gain;
        const gV = document.createElement("input"); gV.className = "mcval";
        const showG = makeNumField(gV, {
          label: "tap gain", min: 0, max: 3, get: () => tp.gain, set: (v) => { tp.gain = v; gS.value = v; }, fmt: (v) => v.toFixed(2),
        });
        gS.addEventListener("input", () => { tp.gain = parseFloat(gS.value); showG(); });
        showG();
        { const r = mkrow("GAIN", gS); r.appendChild(gV); }

        const rS = document.createElement("input");
        rS.type = "range"; rS.min = 0; rS.max = 1; rS.step = 0.01; rS.value = tp.resp;
        const rV = document.createElement("input"); rV.className = "mcval";
        const showR = makeNumField(rV, {
          label: "tap response", min: 0, max: 1, get: () => tp.resp, set: (v) => { tp.resp = v; rS.value = v; }, fmt: (v) => v.toFixed(2),
        });
        rS.addEventListener("input", () => { tp.resp = parseFloat(rS.value); showR(); });
        showR();
        { const r = mkrow("RESPONSE", rS); r.appendChild(rV); }
      }

      if (m && m.type === "lfo") {
        const r1 = document.createElement("div"); r1.className = "mcrow";
        const l1 = document.createElement("label"); l1.textContent = "RATE";
        const s1 = document.createElement("input");
        const LFO_LO = -4, LFO_HI = 1.2;
        s1.type = "range"; s1.min = LFO_LO; s1.max = LFO_HI; s1.step = 0.005;
        s1.value = Math.log10(Math.max(Math.pow(10, LFO_LO), m.rate));
        const v1 = document.createElement("input"); v1.className = "mcval";
        const per = document.createElement("span"); per.className = "mcunit";
        const showRate = makeNumField(v1, {
          label: "LFO rate in hertz",
          title: "Rate in hertz. Type one if you know it \u2014 0.0001 is about a cycle every three hours.",
          min: Math.pow(10, LFO_LO), max: Math.pow(10, LFO_HI),
          get: () => m.rate,
          set: (v) => { m.rate = v; s1.value = Math.log10(v); },
          fmt: lfoHz,
          after: () => { per.textContent = lfoNote(m); },
        });
        s1.addEventListener("input", () => { m.rate = Math.pow(10, parseFloat(s1.value)); showRate(); });
        showRate();
        r1.appendChild(l1); r1.appendChild(s1); r1.appendChild(v1);
        card.appendChild(r1);
        {
          const rp = document.createElement("div"); rp.className = "mcrow mcnote";
          rp.appendChild(document.createElement("label"));
          rp.appendChild(per); card.appendChild(rp); card.__lfoNote = per;
        }
        const r2 = document.createElement("div"); r2.className = "mcrow";
        const l2 = document.createElement("label"); l2.textContent = "SHAPE";
        const sh = document.createElement("select");
        for (const o of LFO_SHAPES) { const op = document.createElement("option"); op.value = o; op.textContent = o.toUpperCase(); sh.appendChild(op); }
        sh.value = m.shape;
        sh.onchange = () => { m.shape = sh.value; };
        const sy = document.createElement("select");
        for (const [v, n] of SYNC_DIVS) { const op = document.createElement("option"); op.value = v; op.textContent = n; sy.appendChild(op); }
        sy.value = String(m.sync || 0);
        attachTip(
          sy, "TEMPO LOCK",
          "Locks this LFO to the tempo instead of to its own rate, in note divisions: 1 BAR is one cycle every four beats, 1/16 is four cycles a beat. The tempo comes from TAP or from MIDI clock, so everything locked moves together and stays together when the tempo changes. FREE gives the rate control back.",
          "Below a thirty-second the division asks for more cycles a second than the render can draw and you get an alias rather than the rate on the label \u2014 a fast strobe reading as a slow crawl. The line under the rate says when that is happening, and it is worth hearing out: it is the same effect as a wheel filmed through a shutter appearing to turn backwards."
        );
        sy.onchange = () => {
          const was = m.sync || 0;
          m.sync = parseFloat(sy.value);
          s1.disabled = v1.disabled = m.sync > 0;
          if (m.sync > 0) {
            if (!(was > 0)) m.freeRate = m.rate;
            m.rate = (state.bpm / 60) / m.sync;
          } else {
            const lo = Math.pow(10, LFO_LO), hi = Math.pow(10, LFO_HI);
            const back = (m.freeRate > 0) ? m.freeRate : m.rate;
            m.rate = Math.min(hi, Math.max(lo, back));
            s1.value = Math.log10(m.rate);
          }
          showRate();
        };
        s1.disabled = v1.disabled = (m.sync || 0) > 0;
        r2.appendChild(l2); r2.appendChild(sh); r2.appendChild(sy);
        card.appendChild(r2);
      } else if (m && m.type === "env") {
        for (const [label, key, lo, hi] of [["ATTACK", "a", 0.005, 4], ["DECAY", "d", 0.02, 20]]) {
          const r = document.createElement("div"); r.className = "mcrow";
          const l = document.createElement("label"); l.textContent = label;
          const sl = document.createElement("input");
          sl.type = "range"; sl.min = Math.log10(lo); sl.max = Math.log10(hi); sl.step = 0.01;
          sl.value = Math.log10(Math.max(lo, m[key]));
          const vv = document.createElement("input"); vv.className = "mcval";
          const showT = makeNumField(vv, {
            label: label.toLowerCase() + " in seconds",
            title: "Time in seconds. Type one if you know it.",
            min: lo, max: hi,
            get: () => m[key],
            set: (v) => { m[key] = v; sl.value = Math.log10(Math.max(lo, v)); },
            fmt: (v) => (v < 1 ? (v * 1000).toFixed(0) + "ms" : v.toFixed(2) + "s"),
          });
          sl.addEventListener("input", () => { m[key] = Math.pow(10, parseFloat(sl.value)); showT(); });
          showT();
          r.appendChild(l); r.appendChild(sl); r.appendChild(vv);
          card.appendChild(r);
        }
        const r3 = document.createElement("div"); r3.className = "mcrow";
        const l3 = document.createElement("label"); l3.textContent = "TRIG";
        const tg = document.createElement("select");
        for (const [v, n] of envTrigList()) { const op = document.createElement("option"); op.value = v; op.textContent = n; tg.appendChild(op); }
        tg.value = m.trig;
        tg.onchange = () => { m.trig = tg.value; };
        r3.appendChild(l3); r3.appendChild(tg);
        card.appendChild(r3);

        const r4 = document.createElement("div"); r4.className = "mcrow";
        const l4 = document.createElement("label"); l4.textContent = "MODE";
        const md = document.createElement("select");
        for (const [v, n] of ENV_MODES) { const op = document.createElement("option"); op.value = v; op.textContent = n; md.appendChild(op); }
        md.value = m.mode;
        md.onchange = () => { m.mode = md.value; };
        const fire = document.createElement("button");
        fire.textContent = "FIRE";
        attachTip(fire, "FIRE", "Triggers the envelope by hand, whatever it is patched to.");
        fire.onclick = () => { m.manual = true; };
        r4.appendChild(l4); r4.appendChild(md); r4.appendChild(fire);
        card.appendChild(r4);
      } else if (m && m.type === "macro") {
        const r1 = document.createElement("div"); r1.className = "mcrow";
        const l1 = document.createElement("label"); l1.textContent = "VALUE";
        const s1 = document.createElement("input");
        s1.type = "range"; s1.min = -1; s1.max = 1; s1.step = 0.005; s1.value = m.val;
        const v1 = document.createElement("span"); v1.className = "mcval";
        const upd1 = () => { m.val = parseFloat(s1.value); v1.textContent = m.val.toFixed(2); };
        s1.addEventListener("input", upd1);
        s1.addEventListener("dblclick", () => { s1.value = 0; upd1(); });
        upd1();
        r1.appendChild(l1); r1.appendChild(s1); r1.appendChild(v1);
        card.appendChild(r1);
        modMacroRefs[m.id] = { slider: s1, upd: upd1 };
      }

      const dests = document.createElement("div");
      dests.className = "dests";
      card.appendChild(dests);
      const pk = document.createElement("button");
      pk.className = "patchpick";
      pk.textContent = "PATCH TO\u2026";
      attachTip(pk, "PATCH TO", "Points this modulator at a parameter. Opens a search field: type a few letters of the name or the section and press Enter.");
      pk.onclick = () => openParamPicker(null, (pid) => {
        addRoute(id, pid);
        toast(src.name + " \u2192 " + P[pid].name);
      }, "PATCH " + src.name.toUpperCase() + " TO");
      card.appendChild(pk);
      grid.appendChild(card);
      modCards[id] = {
        cv, ctx: cv.getContext("2d"), val, dests, card,
        lfoNoteEl: card.__lfoNote || null, lfoMod: (m && m.type === "lfo") ? m : null,
      };
    }
  }
}

export function drawModPage() {
  const grid = document.getElementById("modgrid");
  if (!grid || !grid.classList.contains("on")) return;
  for (const id in modCards) {
    const c = modCards[id];
    const g = c.ctx, W = c.cv.width, H = c.cv.height;
    g.clearRect(0, 0, W, H);
    g.strokeStyle = "#1e1e26"; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
    const h = modState.modHist[id];
    const mm = modById(id);
    g.strokeStyle = mm
      ? (mm.type === "env" ? "#b4ff5a" : mm.type === "macro" ? "#ff2fa0" : "#ff7a18")
      : (["bass", "mid", "high"].includes(id) ? "#2ee6d6" : "#ff3ea5");
    g.lineWidth = 1.5; g.beginPath();
    if (h) {
      for (let i = 0; i < MODHIST_N; i++) {
        const v = h.buf[(h.w + i) % MODHIST_N];
        const x = i / (MODHIST_N - 1) * W;
        const y = H / 2 - v * (H / 2 - 3);
        if (i) g.lineTo(x, y); else g.moveTo(x, y);
      }
    }
    g.stroke();
    c.val.textContent = (modState.modVal[id] || 0).toFixed(2);
    if (c.lfoNoteEl && c.lfoMod) {
      const want = lfoNote(c.lfoMod);
      if (c.lfoNoteEl.textContent !== want) c.lfoNoteEl.textContent = want;
    }
    const rs = modState.routes.filter((r) => r.src === id);
    if (rs.length) {
      const nodes = [];
      rs.forEach((r, idx) => {
        if (idx > 0) nodes.push(document.createTextNode(" \u00a0 "));
        const b = document.createElement("b");
        b.textContent = String(P[r.dst] ? P[r.dst].name : r.dst);
        nodes.push(b);
        const chTag = P[r.dst] && P[r.dst].master ? "" : String(r.ch || "A");
        nodes.push(document.createTextNode(" " + chTag + " " + Number(r.amt).toFixed(2)));
      });
      c.dests.replaceChildren(...nodes);
    } else {
      c.dests.textContent = "not patched \u2014 right-click a parameter to assign";
    }
  }
}

export function buildAudTapList() {
  if (!tapDock) return;
  for (const k in tapMeterEls) delete tapMeterEls[k];
  const body = tapDock.querySelector(".secbody");
  if (body) body.innerHTML = "";
  {
    const note = document.createElement("div");
    note.style.cssText = "color:var(--dim); font-size:8.5px; padding:0 0 6px;";
    note.textContent = "A tap listens to one input channel through one band, and becomes a modulation source you can patch to anything — and an envelope trigger. On an interface fed by separate sends, put the kick on input 1 and the hats on input 3 and they drive different parameters. The controls live on each tap's card on the MOD page; these are the meters. Live input reports "
      + Math.max(2, audioState.audInChannels || 2) + " channel" + ((audioState.audInChannels || 2) === 1 ? "" : "s") + ".";
    tapDock.appendChild(note);
  }
  {
    const row = document.createElement("div"); row.className = "prow";
    const add = document.createElement("button"); add.textContent = "+ TAP";
    attachTip(add, "ADD AUDIO TAP", "Adds a listener on an input channel. It appears on the MOD page with its input, band, gain and response, and in every modulation source list.");
    add.onclick = () => {
      if (audioState.audioTaps.length >= AUD_MAX) { toast("That is as many taps as the interface list goes to", true); return; }
      const t = mkAudTap();
      audioState.audioTaps.push(t);
      rebuildMODSRC();
      wireTaps();
      buildAudTapList();
      buildModPage();
      renderRoutes();
      toast(t.name + " added");
    };
    const go = document.createElement("button"); go.textContent = "MOD PAGE";
    go.onclick = () => { const b = document.querySelector('[data-dock="mod"]'); if (b) b.click(); };
    row.appendChild(add); row.appendChild(go);
    tapDock.appendChild(row);
  }
  for (const t of audioState.audioTaps) {
    const row = document.createElement("div");
    row.style.cssText = "display:flex; align-items:center; gap:6px; padding:2px 0;";
    const lab = document.createElement("span");
    lab.style.cssText = "font-size:8.5px; color:var(--txt); min-width:96px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;";
    lab.textContent = t.name;
    const sub = document.createElement("span");
    sub.style.cssText = "font-size:8px; color:var(--dim); min-width:74px;";
    sub.textContent = "IN " + ((t.chan | 0) + 1) + " \u00b7 " + hzFmt(t.lo) + "-" + hzFmt(t.hi);
    const box = document.createElement("div");
    box.style.cssText = "flex:1; height:8px; background:#22222c; border-radius:2px; overflow:hidden;";
    const fill = document.createElement("div");
    fill.style.cssText = "height:100%; width:0%; background:linear-gradient(90deg,var(--cyan),var(--mag)); transition:width 60ms linear;";
    box.appendChild(fill);
    row.appendChild(lab); row.appendChild(sub); row.appendChild(box);
    tapDock.appendChild(row);
    tapMeterEls[t.id] = fill;
  }
  if (!audioState.audioTaps.length) {
    const e = document.createElement("div");
    e.style.cssText = "color:var(--dim); font-size:8.5px; padding:4px 0;";
    e.textContent = "No taps yet.";
    tapDock.appendChild(e);
  }
}

export function buildStemSection(mkSection) {
  const dock = document.getElementById("audiodock");
  const d = mkSection("stems", "cyan", "STEMS \u00b7 A TRACK IN PARTS", dock);
  d.classList.add("stems");
  const note = document.createElement("div");
  note.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0 5px; line-height:1.5;";
  note.textContent = "Load the stems of one track and they play as one, locked together on the audio clock rather than nudged into line. Each becomes a modulation source: right-click a parameter to patch one. Level is what you hear; every stem drives across its full range whatever its level.";
  d.appendChild(note);

  {
    const r = document.createElement("div"); r.className = "trow";
    const ld = document.createElement("button"); ld.textContent = "LOAD STEMS"; ld.className = "cy";
    attachTip(ld, "LOAD STEMS", "Pick several audio files at once, or drop them on this panel. Up to " + STEM_MAX + " of them. They are decoded into memory so they can be started on the same instant, which is what keeps them together; the panel says how much that is costing.");
    ld.onclick = () => { const fi = document.getElementById("stemFileIn"); if (fi) { fi.value = ""; fi.click(); } };
    const pp = document.createElement("button"); pp.id = "stemPlay"; pp.textContent = "PLAY";
    attachTip(pp, "PLAY / PAUSE THE SET", "Starts every stem on one scheduled instant. Pausing keeps the position, so starting again picks up where it left off with the set still locked.");
    pp.onclick = () => { if (stemsState.stemPlaying) stemsStop(); else stemsPlay(); };
    const rw = document.createElement("button"); rw.textContent = "\u21ba";
    attachTip(rw, "BACK TO THE TOP", "Returns the whole set to zero.");
    rw.onclick = () => stemsRewind();
    const lp = document.createElement("button"); lp.id = "stemLoop"; lp.textContent = "LOOP";
    attachTip(lp, "LOOP", "Runs the set round for as long as you leave it. Stems of one track are the same length, so they stay together across the loop; anything of a different length will part company there, and loading one says so.");
    lp.onclick = () => { stemsState.stemLoop = !stemsState.stemLoop; if (stemsState.stemPlaying) stemsPlay(stemsPos()); refreshStemUI(); };
    const cl = document.createElement("button"); cl.textContent = "CLEAR";
    attachTip(cl, "CLEAR THE SET", "Drops every stem and the memory they were holding. Routes pointing at them go too.");
    cl.onclick = () => { stemsClear(); rebuildMODSRC(); renderRoutes(); buildStemList(); refreshStemUI(); buildModPage(); };
    const pos = document.createElement("span"); pos.id = "stemPos";
    pos.style.cssText = "color:var(--dim); font-size:9px; margin-left:auto; letter-spacing:1px;";
    r.appendChild(ld); r.appendChild(pp); r.appendChild(rw); r.appendChild(lp); r.appendChild(cl); r.appendChild(pos);
    d.appendChild(r);
  }
  {
    const row = document.createElement("div"); row.className = "prow";
    const lab = document.createElement("label"); lab.textContent = "RESPONSE";
    attachTip(lab, "STEM RESPONSE", "How quickly every stem follows its own level. Slow gives you the shape of a part over bars; fast gives you the hits. One control for the set, because stems out of one session want one answer.");
    const sl = document.createElement("input"); sl.type = "range";
    sl.min = 0; sl.max = 1; sl.step = 0.01; sl.value = stemsState.stemResp;
    const wrap = document.createElement("div"); wrap.className = "sldwrap"; wrap.appendChild(sl);
    const val = document.createElement("input"); val.className = "mval";
    const show = makeNumField(val, {
      label: "stem response", min: 0, max: 1,
      get: () => stemsState.stemResp, set: (v) => { stemsState.stemResp = v; sl.value = v; }, fmt: (v) => v.toFixed(2),
    });
    sl.addEventListener("input", () => { stemsState.stemResp = parseFloat(sl.value); show(); });
    row.appendChild(lab); row.appendChild(wrap); row.appendChild(val);
    d.appendChild(row);
  }
  const list = document.createElement("div"); list.id = "stemList";
  d.appendChild(list);
  const foot = document.createElement("div"); foot.id = "stemFoot";
  foot.style.cssText = "color:var(--dim); font-size:8.5px; padding:4px 0 0;";
  d.appendChild(foot);

  d.addEventListener("dragover", (e) => { e.preventDefault(); d.classList.add("dropping"); });
  d.addEventListener("dragleave", () => d.classList.remove("dropping"));
  d.addEventListener("drop", (e) => {
    e.preventDefault(); e.stopPropagation();
    d.classList.remove("dropping");
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) addStemFiles(e.dataTransfer.files);
  });

  const meters = {};
  _buildStemList = () => {
    list.innerHTML = "";
    for (const k in meters) delete meters[k];
    if (!stemsState.stems.length) {
      const e = document.createElement("div");
      e.style.cssText = "color:var(--dim); font-size:9px; padding:8px 0; text-align:center; border:1px dashed var(--line); border-radius:3px;";
      e.textContent = "no stems \u2014 LOAD, or drop audio files here";
      list.appendChild(e);
      return;
    }
    for (const st of stemsState.stems) {
      const r = document.createElement("div"); r.className = "stemrow";
      const nm = document.createElement("span"); nm.className = "stemname";
      nm.textContent = st.name; nm.title = st.name;
      const sl = document.createElement("input"); sl.type = "range";
      sl.min = 0; sl.max = 1.5; sl.step = 0.01; sl.value = st.level;
      attachTip(sl, st.name.toUpperCase() + " LEVEL",
        "How loud this stem plays. It does not change what the stem drives \u2014 that reads the part itself, so a stem you have pulled right down still moves whatever it is patched to. Pull it to zero for a part you want driving something but do not want to hear.");
      sl.addEventListener("input", () => {
        st.level = parseFloat(sl.value);
        if (st.lv) st.lv.gain.value = st.level;
      });
      const mt = document.createElement("div"); mt.className = "stemmeter";
      const fill = document.createElement("i"); mt.appendChild(fill);
      meters[st.id] = fill;
      const rm = document.createElement("button"); rm.className = "stemx"; rm.textContent = "\u2715";
      attachTip(rm, "DROP THIS STEM", "Takes it out of the set and frees the memory. Anything patched to it loses that route.");
      rm.onclick = () => stemDrop(st.id);
      r.appendChild(nm); r.appendChild(sl); r.appendChild(mt); r.appendChild(rm);
      list.appendChild(r);
    }
  };
  _paintStemMeters = () => {
    if (!dock || !dock.classList.contains("on")) return;
    for (const st of stemsState.stems) {
      const f = meters[st.id];
      if (f) f.style.width = Math.round(Math.min(1, st.val) * 100) + "%";
    }
    const p = document.getElementById("stemPos");
    if (p) p.textContent = stemsState.stems.length ? fmtClock(stemsPos()) + " / " + fmtClock(stemsState.stemDur) : "";
  };
  _refreshStemUI = () => {
    const pp = document.getElementById("stemPlay");
    if (pp) { pp.textContent = stemsState.stemPlaying ? "PAUSE" : "PLAY"; pp.classList.toggle("on", stemsState.stemPlaying); }
    const lp = document.getElementById("stemLoop");
    if (lp) lp.classList.toggle("on", stemsState.stemLoop);
    const mb = stemBytes() / 1048576;
    foot.textContent = stemsState.stems.length
      ? stemsState.stems.length + (stemsState.stems.length === 1 ? " stem \u00b7 " : " stems \u00b7 ") + fmtClock(stemsState.stemDur)
        + " \u00b7 " + mb.toFixed(0) + " MB held in memory"
        + (mb > 500 ? " \u2014 that is a lot; drop one if the tab gets unhappy" : "")
      : "";
    const p = document.getElementById("stemPos");
    if (p) p.textContent = stemsState.stems.length ? fmtClock(stemsPos()) + " / " + fmtClock(stemsState.stemDur) : "";
  };
  hooks.buildStemList = buildStemList;
  hooks.refreshStemUI = refreshStemUI;
  hooks.paintStemMeters = paintStemMeters;
  buildStemList();
  refreshStemUI();
}

export function buildAudioSection(mkSection) {
  const dock = document.getElementById("audiodock");
  const d = mkSection("audio", "cyan", "AUDIO REACT \u00b7 INPUT", dock);
  {
    const row = document.createElement("div"); row.className = "prow";
    const lab = document.createElement("label"); lab.textContent = "LISTEN TO";
    const sel = document.createElement("select"); sel.id = "selAudioSrc"; sel.style.flex = "1";
    attachTip(sel, "AUDIO SOURCE",
      "Where the audio-reactive modulators listen. VIDEO taps the soundtrack of the clip loaded into channel A. INPUT opens a microphone, an audio interface or any capture device. FILE plays an audio file you load here, which is how you build a piece against the track it will be shown with.");
    for (const [v, t] of [["off", "OFF"], ["source", "VIDEO SOUNDTRACK"], ["mic", "LIVE INPUT"], ["file", "AUDIO FILE"], ["stems", "STEMS"]]) {
      const o = document.createElement("option"); o.value = v; o.textContent = t; sel.appendChild(o);
    }
    sel.value = state.audioMode;
    sel.onchange = () => { const m = document.getElementById("selAudio"); if (m) m.value = sel.value; setAudioMode(sel.value); };
    row.appendChild(lab); row.appendChild(sel);
    d.appendChild(row);
  }
  {
    const row = document.createElement("div"); row.className = "prow";
    const lab = document.createElement("label"); lab.textContent = "FILE";
    const ld = document.createElement("button"); ld.textContent = "LOAD";
    attachTip(ld, "LOAD AUDIO FILE", "Any audio file your browser can decode: wav, mp3, m4a, flac, ogg. It stays on your machine and streams from disk like the video does.");
    ld.onclick = () => { const fi = document.getElementById("audioFileIn"); if (fi) fi.click(); };
    const pp = document.createElement("button"); pp.textContent = "PLAY";
    pp.onclick = async () => {
      const el = ensureAudioFileEl();
      if (!el.src) { const fi = document.getElementById("audioFileIn"); if (fi) fi.click(); return; }
      ensureAudioCtx(); wireAudioFile();
      if (el.paused) { try { await el.play(); } catch (_) {} } else el.pause();
      refreshAudioFileUI();
    };
    const st = document.createElement("button"); st.textContent = "STOP";
    attachTip(st, "STOP", "Stops the track and returns it to the beginning, so the next PLAY starts from the top. PAUSE leaves it where it is.");
    st.onclick = () => {
      const el = ensureAudioFileEl();
      el.pause();
      try { el.currentTime = 0; } catch (_) {}
      refreshAudioFileUI();
    };
    const sy = document.createElement("button"); sy.textContent = "SYNC";
    attachTip(sy, "SYNC START",
      "Cues the audio file and every channel holding a clip back to zero and starts them together, so the track and the picture line up from the first frame.",
      "Shift-click to cue everything to the top and leave it stopped, ready to release by hand.");
    sy.onclick = async (e) => {
      const el = ensureAudioFileEl();
      const clips = CHANNELS.map((c) => SRC[c]).filter((S) => S && S.mode === "file" && !S.still && S.video.src);
      for (const S of clips) { try { S.video.pause(); } catch (_) {} }
      el.pause();
      for (const S of clips) { try { S.video.currentTime = 0; } catch (_) {} }
      try { el.currentTime = 0; } catch (_) {}
      if (e.shiftKey) {
        refreshAudioFileUI();
        toast("Cued to the top \u2014 " + clips.length + " clip" + (clips.length === 1 ? "" : "s") + " and the track");
        return;
      }
      ensureAudioCtx(); wireAudioFile();
      const go = [];
      for (const S of clips) go.push(S.video.play().catch(() => {}));
      if (el.src) go.push(el.play().catch(() => {}));
      await Promise.all(go);
      refreshAudioFileUI();
      toast(clips.length
        ? "Started together: the track and " + clips.length + " clip" + (clips.length === 1 ? "" : "s")
        : "No clip loaded \u2014 started the track from the top");
    };
    const lp = document.createElement("button"); lp.textContent = "LOOP"; lp.classList.add("on");
    lp.onclick = () => { const el = ensureAudioFileEl(); el.loop = !el.loop; lp.classList.toggle("on", el.loop); };
    row.appendChild(lab); row.appendChild(ld); row.appendChild(pp); row.appendChild(st); row.appendChild(lp);
    d.appendChild(row);
    const row1b = document.createElement("div"); row1b.className = "prow";
    const lab1b = document.createElement("label"); lab1b.textContent = "TOGETHER";
    row1b.appendChild(lab1b); row1b.appendChild(sy);
    d.appendChild(row1b);

    const nrow = document.createElement("div"); nrow.className = "prow";
    const nlab = document.createElement("label"); nlab.textContent = "POSITION";
    const sk = document.createElement("input"); sk.type = "range"; sk.min = 0; sk.max = 1; sk.step = 0.0005; sk.value = 0;
    sk.style.flex = "1";
    let scrubbing = false;
    sk.addEventListener("pointerdown", () => { scrubbing = true; });
    sk.addEventListener("pointerup", () => { scrubbing = false; });
    sk.addEventListener("input", () => {
      const el = ensureAudioFileEl();
      if (el.duration) el.currentTime = parseFloat(sk.value) * el.duration;
    });
    const tc = document.createElement("span"); tc.className = "val"; tc.style.width = "86px"; tc.textContent = "--:-- / --:--";
    nrow.appendChild(nlab); nrow.appendChild(sk); nrow.appendChild(tc);
    d.appendChild(nrow);
    const nm = document.createElement("div");
    nm.style.cssText = "color:var(--dim); font-size:8.5px; padding:2px 0 6px;";
    nm.textContent = "No audio file loaded";
    d.appendChild(nm);
    const mmss = (t) => {
      if (!isFinite(t)) return "--:--";
      const m2 = Math.floor(t / 60), s2 = Math.floor(t % 60);
      return (m2 < 10 ? "0" : "") + m2 + ":" + (s2 < 10 ? "0" : "") + s2;
    };
    _refreshAudioFileUI = () => {
      const el = audioState.audioFileEl;
      pp.textContent = (el && !el.paused) ? "PAUSE" : "PLAY";
      pp.classList.toggle("on", !!(el && !el.paused));
      if (el) lp.classList.toggle("on", el.loop);
      nm.textContent = audioState.audioFileName || "No audio file loaded";
      if (el && el.duration && !scrubbing) {
        sk.value = el.currentTime / el.duration;
        tc.textContent = mmss(el.currentTime) + " / " + mmss(el.duration);
      }
    };
  }

  const sep = document.createElement("div");
  sep.style.cssText = "border-top:1px solid var(--line); margin:6px 0 8px;";
  d.appendChild(sep);

  let dTarget = d;
  const mrow = document.createElement("div");
  mrow.style.cssText = "display:flex; gap:6px; padding:2px 0 8px;";
  for (const k of ["bass", "mid", "high"]) {
    const box = document.createElement("div");
    box.style.cssText = "flex:1; height:8px; background:#22222c; border-radius:2px; overflow:hidden; position:relative;";
    const fill = document.createElement("div");
    fill.style.cssText = "height:100%; width:0%; background:linear-gradient(90deg,var(--cyan),var(--mag)); transition:width 60ms linear;";
    box.appendChild(fill); mrow.appendChild(box);
    meterEls[k] = fill;
  }
  d.appendChild(mrow);

  function slider(label, get, set, min, max, fmtFn, log) {
    const row = document.createElement("div"); row.className = "prow";
    const lab = document.createElement("label"); lab.textContent = label;
    const wrap = document.createElement("div"); wrap.className = "sldwrap";
    const s = document.createElement("input");
    s.type = "range"; s.step = 0.001;
    if (log) { s.min = Math.log10(min); s.max = Math.log10(max); s.value = Math.log10(get()); }
    else { s.min = min; s.max = max; s.value = get(); }
    const val = document.createElement("input"); val.className = "val";
    const upd = () => {
      const v = log ? Math.pow(10, parseFloat(s.value)) : parseFloat(s.value);
      set(v); setReadout(val, fmtFn(v));
    };
    s.addEventListener("input", upd);
    upd();
    val.type = "text"; val.inputMode = "decimal"; val.autocomplete = "off"; val.spellcheck = false;
    val.setAttribute("aria-label", label);
    val.title = "Type a value \u2014 " + fmtFn(min) + " to " + fmtFn(max);
    let held = val.value;
    const putV = (v) => {
      set(Math.min(max, Math.max(min, v)));
      const actual = get();
      s.value = log ? Math.log10(actual) : actual;
      val.value = fmtFn(actual);
    };
    const commitV = () => {
      const t = String(val.value).trim().toLowerCase();
      const mul = /k$/.test(t) ? 1000 : 1;
      const n = parseFloat(t.replace(/[^0-9.+\-eE]/g, ""));
      if (!isFinite(n)) { val.value = fmtFn(get()); return; }
      putV(n * mul);
      held = val.value;
    };
    val.addEventListener("focus", () => { held = val.value; val.select(); });
    val.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { commitV(); val.blur(); return; }
      if (e.key === "Escape") { val.value = held; val.blur(); }
    });
    val.addEventListener("blur", commitV);
    wrap.appendChild(s);
    row.appendChild(lab); row.appendChild(wrap); row.appendChild(val);
    dTarget.appendChild(row);
    audioUIRefs.push({
      s, val, get, log, fmtFn,
      refresh() { s.value = log ? Math.log10(get()) : get(); setReadout(val, fmtFn(get())); },
    });
  }

  dTarget = mkSection("audioband", "cyan", "AUDIO REACT \u00b7 BANDS", document.getElementById("audiodock"));
  for (const k of ["bass", "mid", "high"]) {
    const K = k.toUpperCase();
    slider(K + " LO", () => audioCfg[k].lo, (v) => { audioCfg[k].lo = Math.min(v, audioCfg[k].hi - 5); }, 20, 16000, hzFmt, true);
    slider(K + " HI", () => audioCfg[k].hi, (v) => { audioCfg[k].hi = Math.max(v, audioCfg[k].lo + 5); }, 20, 16000, hzFmt, true);
    slider(K + " GAIN", () => audioCfg[k].gain, (v) => { audioCfg[k].gain = v; }, 0, 3, (v) => v.toFixed(2), false);
  }
  slider("RESPONSE", () => audioCfg.response, (v) => { audioCfg.response = v; }, 0, 1, (v) => v.toFixed(2), false);

  {
    const row = document.createElement("div"); row.className = "prow";
    const lab = document.createElement("label"); lab.textContent = "DEVICE";
    const sel = document.createElement("select"); sel.id = "selAudioDev"; sel.style.flex = "1";
    sel.title = "Audio input device (used when AUDIO = MIC). Select MIC once to grant access and reveal device names.";
    const op = document.createElement("option"); op.value = ""; op.textContent = "DEFAULT INPUT"; sel.appendChild(op);
    sel.onmousedown = async () => {
      const devs = await listAudioDevices();
      const cur = sel.value;
      sel.innerHTML = "";
      const o0 = document.createElement("option"); o0.value = ""; o0.textContent = "DEFAULT INPUT"; sel.appendChild(o0);
      devs.forEach((dv, i) => {
        const o = document.createElement("option"); o.value = dv.deviceId;
        o.textContent = (dv.label || ("INPUT " + (i + 1))).toUpperCase().slice(0, 34);
        sel.appendChild(o);
      });
      sel.value = cur;
    };
    sel.onchange = async () => {
      audioState.audioDeviceId = sel.value;
      if (state.audioMode === "mic") {
        try { await openMic(); toast("Audio input switched"); } catch (_) { toast("Couldn't open that device", true); }
      }
    };
    row.appendChild(lab); row.appendChild(sel);
    d.appendChild(row);
  }
  {
    const row = document.createElement("div"); row.className = "prow";
    const lab = document.createElement("label"); lab.textContent = "CHANNEL";
    const sel = document.createElement("select"); sel.id = "selAudioCh"; sel.style.flex = "1";
    sel.title = "Which input channel to analyse — pick a single channel on a multi-channel interface";
    row.appendChild(lab); row.appendChild(sel);
    d.appendChild(row);
    _refreshAudioDeviceUI = () => {
      const nCh = (audioState.micNode && audioState.micNode.channelCount) ? audioState.micNode.channelCount : 2;
      sel.innerHTML = "";
      const o0 = document.createElement("option"); o0.value = "-1"; o0.textContent = "MIX (ALL)"; sel.appendChild(o0);
      for (let i = 0; i < nCh; i++) { const o = document.createElement("option"); o.value = i; o.textContent = "CH " + (i + 1); sel.appendChild(o); }
      sel.value = String(audioState.audioChannel);
    };
    refreshAudioDeviceUI();
    sel.onchange = () => { audioState.audioChannel = parseInt(sel.value, 10); if (state.audioMode === "mic") wireMic(); };
  }

  tapDock = mkSection("audiotaps", "cyan", "AUDIO REACT \u00b7 CHANNEL TAPS", document.getElementById("audiodock"));
  buildAudTapList();

  hooks.buildModPage = buildModPage;
  hooks.buildAudTapList = buildAudTapList;
  hooks.refreshAudioUI = refreshAudioUI;
  hooks.refreshLfoUI = refreshLfoUI;
  hooks.refreshAudioDeviceUI = refreshAudioDeviceUI;
  hooks.refreshAudioFileUI = refreshAudioFileUI;
  hooks.getModCards = () => modCards;
}
