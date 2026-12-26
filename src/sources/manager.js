/* Per-channel source manager: file/image/cam/screen/pattern/synth/text/glsl/feed, specs, copy/swap, flush. */
import BI from "../interchange/index.js";
import { CHANNELS } from "../core/params.js";
import { GEN_SHAPES } from "../core/discrete.js";
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { getGL } from "../gl/context.js";
import { targets, FEED_SRCS, clearRT, freeHist } from "../gl/targets.js";
import { resetRendererChannel, stillOf } from "../gl/renderer.js";
import { clearRawInput, swapRawInputs } from "../gl/raw_input.js";
import { hookVideoAudio, loadAudioFile } from "../audio/engine.js";
import { addStemFiles } from "../audio/stems.js";
import {
  IMG_RE, IMG_ANIM_RE, mediaEnsure, mediaGet, mediaBin, mediaSettle, srcWaiting,
} from "./media_bin.js";
import { drawPattern } from "./pattern.js";
import { drawTextSource, applyTextObject } from "./text.js";
import { GLSL_DEFAULT, glslProgOf, buildGlslDock, syncGlslEditor } from "./glsl_source.js";
import { srcCaps, setSpeed, applyMute, transportState } from "./transport.js";

export const SRC = {};
let camDeviceId = "";

const CAP_WHY = {
  live: "Not available on a live camera or screen capture: there is no timeline to move around in.",
  gen: "Not available on a generated source: there is no file to seek, loop or mute.",
  still: "Not available on a still: there is one frame, and it is already showing.",
};

export function patSizeFor() {
  const ar = (typeof state.procAR === "number" && state.procAR > 0) ? state.procAR : 16 / 9;
  const area = 960 * 540;
  const h = Math.max(64, Math.round(Math.sqrt(area / ar) / 2) * 2);
  return { w: Math.max(64, Math.round(h * ar / 2) * 2), h };
}

export function sizePatCanvases() {
  const r = patSizeFor();
  for (const ch of CHANNELS) {
    const S = SRC[ch];
    if (!S || !S.patCanvas) continue;
    if (S.patCanvas.width === r.w && S.patCanvas.height === r.h) continue;
    S.patCanvas.width = r.w;
    S.patCanvas.height = r.h;
  }
}

function newSource(ch) {
  const v = document.createElement("video");
  v.playsInline = true;
  v.loop = true;
  v.crossOrigin = "anonymous";
  if (ch !== "A") v.muted = true;
  const pc = document.createElement("canvas");
  const pr0 = patSizeFor();
  pc.width = pr0.w;
  pc.height = pr0.h;
  return {
    ch, video: v, mode: "pattern", pattern: "bars", cam: null,
    img: null, still: false, stillAnim: false, stillDirty: false,
    stillReady: false, stillEl: null, stillBuf: null, stillW: 0, stillH: 0,
    rawW: 0, rawH: 0, raw16: false,
    patCanvas: pc, pat: pc.getContext("2d"), patClock: 0,
    aspect: 16 / 9, has: 0, speed: 1, tpRate: 1, feed: "PGM", name: "", audioHooked: false,
    glsl: "", glslProg: null, glslErr: "", glslF0: "none", glslF2: "none", glslFrame: 0,
    text: { body: "BENDR", font: "mono", ink: "#ffffff", bg: "#000000", shape: "none", shpFill: "#ff2fa0" },
  };
}

export function curSource() {
  return SRC[state.activeChan];
}

export function stopCam(ch) {
  const S = SRC[ch];
  if (S && S.cam) { S.cam.getTracks().forEach((t) => t.stop()); S.cam = null; }
}

export function handleImageFile(f, ch, opts) {
  const S = SRC[ch];
  stopCam(ch);
  clearRawInput(ch);
  try { S.video.pause(); } catch (_) {}
  S.video.srcObject = null;
  S.video.removeAttribute("src");
  const ent = mediaEnsure(f, opts);
  S.objUrl = ent.url;
  S.mediaId = ent.id;
  if (!S.img) { S.img = new Image(); S.img.decoding = "async"; }
  S.img.onload = () => {
    S.stillDirty = true;
    S.aspect = (S.img.naturalWidth || 16) / (S.img.naturalHeight || 9);
    syncChanInputUI();
    if (!(opts && opts.quiet)) hooks.toast("Channel " + ch + ": " + f.name + "  " + S.img.naturalWidth + "x" + S.img.naturalHeight);
  };
  S.img.onerror = () => { hooks.toast("Couldn't decode that image", true); };
  S.img.src = S.objUrl;
  S.still = true;
  S.stillReady = false;
  S.stillEl = null;
  S.stillBuf = null;
  S.stillAnim = IMG_ANIM_RE.test(f.name) || /gif|apng/i.test(f.type || "");
  S.stillDirty = true;
  S.name = f.name;
  S.mode = "file";
  S.speed = 1;
  syncChanInputUI();
}

export function handleFile(f, ch, opts) {
  ch = ch || state.activeChan;
  if (/\.json$/i.test(f.name)) { hooks.loadStateFile && hooks.loadStateFile(f); return; }
  if ((f.type && f.type.startsWith("image/")) || IMG_RE.test(f.name)) { handleImageFile(f, ch, opts); return; }
  if (!(f.type || "").startsWith("video/") && !/\.(mp4|mov|webm|m4v|mkv)$/i.test(f.name)) {
    hooks.toast("Not a video or image file", true);
    return;
  }
  const S = SRC[ch];
  stopCam(ch);
  clearRawInput(ch);
  S.still = false;
  S.stillAnim = false;
  S.stillReady = false;
  S.stillEl = null;
  S.stillBuf = null;
  S.video.srcObject = null;
  const ent = mediaEnsure(f, opts);
  S.objUrl = ent.url;
  S.mediaId = ent.id;
  S.video.src = S.objUrl;
  S.name = f.name;
  S.speed = 1;
  S.video.playbackRate = 1;
  S.video.defaultPlaybackRate = 1;
  S.video.muted = (ch !== "A") ? true : transportState.masterMuted;
  S.video.play().catch(() => { S.video.muted = true; S.video.play().catch(() => {}); });
  S.mode = "file";
  if (ch === "A") { hookVideoAudio(applyMute); applyMute(); }
  syncChanInputUI();
  if (!(opts && opts.quiet)) hooks.toast("Channel " + ch + ": " + f.name + " (" + (f.size / 1048576).toFixed(0) + " MB, streaming from disk)");
  setTimeout(() => {
    if (S.mode === "file" && S.video.readyState < 2) {
      hooks.toast("This browser can't decode that codec \u2014 try Chrome, or convert to H.264/WebM", true);
    }
  }, 3500);
}

async function listCamDevices() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs.filter((d) => d.kind === "videoinput");
  } catch (_) {
    return [];
  }
}

export async function refreshCamDevUI() {
  const sel = document.getElementById("selCamDev");
  if (!sel) return;
  const devs = await listCamDevices();
  const cur = sel.value;
  sel.innerHTML = "";
  const o0 = document.createElement("option");
  o0.value = "";
  o0.textContent = "DEFAULT CAMERA";
  sel.appendChild(o0);
  devs.forEach((dv, i) => {
    const o = document.createElement("option");
    o.value = dv.deviceId;
    o.textContent = (dv.label || ("DEVICE " + (i + 1))).toUpperCase().slice(0, 32);
    sel.appendChild(o);
  });
  sel.value = (cur && [...sel.options].some((o) => o.value === cur)) ? cur : camDeviceId;
}

export async function openCam(ch) {
  const S = SRC[ch];
  stopCam(ch);
  clearRawInput(ch);
  const vc = camDeviceId
    ? { deviceId: { exact: camDeviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
    : { width: { ideal: 1920 }, height: { ideal: 1080 } };
  S.cam = await navigator.mediaDevices.getUserMedia({ video: vc, audio: false });
  S.video.srcObject = S.cam;
  S.video.muted = true;
  await S.video.play();
  S.mode = "cam";
  const tr = S.cam.getVideoTracks()[0];
  S.name = (tr && tr.label) ? tr.label.slice(0, 18) : "camera";
  syncChanInputUI();
  refreshCamDevUI();
}

export function syncChanInputUI() {
  const S = curSource();
  if (!S) return;
  const caps = srcCaps(S);
  const why = caps.still ? CAP_WHY.still : caps.live ? CAP_WHY.live : CAP_WHY.gen;
  for (const [id, need] of [["btnPlay", "timeline"], ["btnLoop", "timeline"], ["seek", "timeline"], ["btnMute", "audio"], ["btnVari", "audio"], ["spd", "clock"]]) {
    const el = document.getElementById(id);
    if (!el) continue;
    const off = !caps[need];
    el.disabled = off;
    el.classList.toggle("dim", off);
    el.title = off ? why : "";
  }
  const tc = document.getElementById("tcode");
  if (tc && !caps.timeline) tc.textContent = caps.still ? "STILL" : caps.live ? "LIVE" : "--:-- / --:--";
  hooks.refreshSourceSections && hooks.refreshSourceSections();
  for (const q of document.querySelectorAll(".mchan")) q.textContent = state.activeChan;
  const label = (ch2) => {
    const T = SRC[ch2];
    if (T.mode === "file") return T.name ? T.name.slice(0, 14).toUpperCase() : "FILE";
    if (T.mode === "cam") return (T.name === "screen") ? "SCREEN" : (T.name ? T.name.slice(0, 12).toUpperCase() : "CAM");
    if (T.mode === "pattern") return (T.pattern || "pattern").toUpperCase();
    if (T.mode === "text") return "TEXT";
    if (T.mode === "synth") return "SYNTH " + GEN_SHAPES[state.genMode[ch2].shape];
    if (T.mode === "glsl") return "SHADER";
    if (T.mode === "feed") return "FEED \u2190 " + (T.feed || "PGM");
    return T.mode.toUpperCase();
  };
  for (const q of document.querySelectorAll(".msrc")) q.textContent = label(state.activeChan);
  const mb = document.querySelector("#mnuSource .menubtn");
  if (mb) {
    const b = document.createElement("b");
    b.textContent = label(state.activeChan).slice(0, 13);
    const i = document.createElement("i");
    i.textContent = "\u25be";
    mb.replaceChildren(document.createTextNode("SRC "), b, document.createTextNode(" "), i);
  }
  for (const ch2 of CHANNELS) {
    const btn = document.querySelector(".chanbtn.ch" + ch2 + " small");
    if (btn) btn.textContent = label(ch2);
  }
  const sb = document.getElementById("btnStill");
  if (sb) sb.classList.toggle("on", stillOf(state.activeChan));
  const os = document.getElementById("osdsrc");
  if (os) os.textContent = CHANNELS.filter((c) => SRC[c].has).map((c) => c + " " + label(c)).join("   \u00b7   ");
  hooks.refreshDockTabs();
  if (S.mode !== "text" && state.dockTab === "text" && hooks.setDock) hooks.setDock("matrix");
  const tog = (id, on) => { const b = document.getElementById(id); if (b) b.classList.toggle("on", on); };
  tog("btnFile", S.mode === "file");
  tog("btnCam", S.mode === "cam");
  tog("btnPat", S.mode === "pattern");
  tog("btnSynth", S.mode === "synth");
  tog("btnFeed", S.mode === "feed");
  tog("btnText", S.mode === "text");
  tog("btnGlsl", S.mode === "glsl");
  const f = document.getElementById("selFeed");
  if (f) f.value = S.feed || "PGM";
  const bf = document.getElementById("btnFile");
  if (bf) bf.textContent = "FILE";
  const selPat = document.getElementById("selPat");
  if (selPat) selPat.value = S.pattern;
  const sp = document.getElementById("spd");
  if (sp) {
    sp.value = S.speed;
    sp.classList.toggle("hot", Math.abs(S.speed - 1) > 0.001);
  }
  const lp = document.getElementById("btnLoop");
  if (lp) lp.classList.toggle("on", S.video.loop);
  if (state.dockTab === "text") hooks.syncTextEditor();
  if (state.dockTab === "glsl") syncGlslEditor();
  if (S.mode !== "glsl" && state.dockTab === "glsl" && hooks.setDock) hooks.setDock("matrix");
}

export function swapSources(a, b) {
  const A = SRC[a], B = SRC[b];
  const keys = [
    "mode", "pattern", "cam", "patClock", "aspect", "has", "speed", "tpRate",
    "feed", "name", "text", "glsl", "glslF0", "glslF2",
    "glslProg", "glslErr", "glslFrame",
    "still", "stillAnim", "img", "stillDirty", "mediaId", "objUrl",
    "rawW", "rawH", "raw16",
  ];
  const hadRaw = A.mode === "raw" || B.mode === "raw";
  for (const k of keys) { const t = A[k]; A[k] = B[k]; B[k] = t; }
  if (hadRaw) swapRawInputs(a, b);
  if (A.still) A.stillDirty = true;
  if (B.still) B.stillDirty = true;
  const tv = A.video, tp = A.patCanvas, tc = A.pat;
  A.video = B.video; B.video = tv;
  A.patCanvas = B.patCanvas; B.patCanvas = tp;
  A.pat = B.pat; B.pat = tc;
  const gm = state.genMode[a]; state.genMode[a] = state.genMode[b]; state.genMode[b] = gm;
  A.ch = a; B.ch = b;
  syncChanInputUI();
}

export function copySource(from, to) {
  const A = SRC[from], B = SRC[to];
  if (A.mode === "cam" || A.mode === "raw") {
    stopCam(to);
    clearRawInput(to);
    B.mode = "pattern"; B.name = "pattern";
    hooks.toast((A.mode === "cam" ? "A live input" : "A raw piped input") + " cannot be on two channels at once \u2014 " + to + " kept its own source", true);
    syncChanInputUI();
    return;
  }
  stopCam(to);
  clearRawInput(to);
  B.mode = A.mode; B.name = A.name; B.pattern = A.pattern; B.feed = A.feed;
  B.speed = A.speed; B.tpRate = A.tpRate; B.patClock = A.patClock; B.aspect = A.aspect;
  B.text = JSON.parse(JSON.stringify(A.text));
  B.glsl = A.glsl; B.glslF0 = A.glslF0; B.glslF2 = A.glslF2;
  B.glslProg = null; B.glslErr = ""; B.glslFrame = 0;
  if (state.genMode[from]) state.genMode[to] = { ...state.genMode[from] };
  B.still = !!A.still; B.stillAnim = !!A.stillAnim;
  if (A.still && A.img) {
    if (!B.img) { B.img = new Image(); B.img.decoding = "async"; }
    B.img.src = A.img.src;
    B.stillDirty = true;
  } else if (A.mode === "file" && A.video.src) {
    B.video.srcObject = null;
    B.video.src = A.video.src;
    B.video.loop = A.video.loop;
    B.video.muted = true;
    try { B.video.currentTime = A.video.currentTime; } catch (_) {}
    B.video.play().catch(() => {});
  }
  B.has = A.has;
  B.mediaId = A.mediaId; B.objUrl = A.objUrl;
  syncChanInputUI();
}

export function currentSourceSpec(ch) {
  const S = SRC[ch];
  const m = S.mode;
  if (m === "pattern") return { kind: "pattern", pattern: S.pattern };
  if (m === "synth") return { kind: "synth", gen: Object.assign({}, state.genMode[ch] || { shape: 0, wave: 0, col: 1 }) };
  if (m === "text") return { kind: "text", text: Object.assign({}, S.text) };
  if (m === "glsl") return { kind: "glsl", code: S.glsl, f0: S.glslF0, f2: S.glslF2 };
  if (m === "feed") return { kind: "feed", feed: S.feed };
  if (m === "file") {
    const o = { kind: "file", media: S.mediaId || S.name || "", speed: S.speed };
    if (S.still) o.still = true;
    if (S.stillAnim) o.animated = true;
    if (!S.still && S.video && S.video.loop === false) o.loop = false;
    return o;
  }
  return { kind: "none" };
}

export function applySourceSpec(ch, spec, opts = {}) {
  spec = BI.sourceNormalize(spec);
  if (!spec) return false;
  const S = SRC[ch];
  if (spec.kind !== "file") delete srcWaiting[ch];
  if (spec.kind === "file") {
    const e = mediaGet(spec.media);
    if (!e) {
      srcWaiting[ch] = spec;
      if (!opts.quiet) hooks.toast("Channel " + ch + " is waiting for " + (spec.media || "its footage") + " \u2014 drop the file on the window", true);
      return false;
    }
    const same = S.mode === "file" && S.mediaId === e.id;
    if (!same) {
      if (e.kind === "image") handleImageFile(e.file, ch, { mediaId: e.id, quiet: true });
      else handleFile(e.file, ch, { mediaId: e.id, quiet: true });
    }
    if (!S.still) {
      setSpeed(spec.speed || 1, ch);
      S.video.loop = spec.loop !== false;
      if (opts.at !== undefined && isFinite(opts.at)) {
        const want = (spec.in || 0) + opts.at * (spec.speed || 1);
        const seek = () => {
          try {
            const d = S.video.duration;
            S.video.currentTime = (d && isFinite(d)) ? (S.video.loop ? want % d : Math.min(want, d - 0.001)) : want;
          } catch (_) {}
        };
        if (S.video.readyState >= 1) seek();
        else S.video.addEventListener("loadedmetadata", seek, { once: true });
      }
    }
    return true;
  }
  stopCam(ch);
  clearRawInput(ch);
  if (S.mode === "file") { try { S.video.pause(); } catch (_) {} S.still = false; S.stillAnim = false; }
  if (spec.kind === "none") { S.mode = "pattern"; S.pattern = "black"; S.name = "none"; }
  if (spec.kind === "pattern") { S.mode = "pattern"; S.pattern = spec.pattern; S.name = "pattern"; }
  if (spec.kind === "synth") { S.mode = "synth"; S.name = "synth"; state.genMode[ch] = Object.assign({ shape: 0, wave: 0, col: 1 }, spec.gen || {}); }
  if (spec.kind === "text") { S.mode = "text"; S.name = "text"; applyTextObject(ch, spec.text, S.text); }
  if (spec.kind === "glsl") {
    S.mode = "glsl"; S.name = "glsl";
    if (S.glsl !== spec.code || S.glslF0 !== spec.f0 || S.glslF2 !== spec.f2) {
      S.glsl = spec.code; S.glslF0 = spec.f0 || "none"; S.glslF2 = spec.f2 || "none";
      S.glslProg = null; S.glslErr = "";
    }
  }
  if (spec.kind === "feed") { S.mode = "feed"; S.feed = spec.feed; S.name = "feed"; }
  if (spec.clock !== undefined) S.patClock = spec.clock;
  if (!opts.noUI) syncChanInputUI();
  return true;
}

export function flushChannelState(ch) {
  const c = targets.chanRT[ch];
  const gl = getGL();
  freeHist(c);
  if (c && c.allocated) {
    for (const k in c) {
      const rt = c[k];
      if (rt && rt.fbo && rt.tex) clearRT(rt);
    }
    if (c.ring) {
      for (const rt of c.ring) if (rt && rt.fbo) clearRT(rt);
      c.ringW = 0; c.ringFilled = 0;
    }
    c.flowLast = -99;
    if (gl) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  targets.autoGain[ch] = 1;
  state.vrollpos[ch] = 0;
  state.humpos[ch] = 0;
  resetRendererChannel(ch);
  if (SRC[ch]) SRC[ch].glslFrame = 0;
}

export function initSources() {
  for (const ch of CHANNELS) SRC[ch] = newSource(ch);

  hooks.getSources = () => SRC;
  hooks.getCurSource = curSource;
  hooks.sizePatCanvases = sizePatCanvases;
  hooks.syncChanInputUI = syncChanInputUI;
  hooks.syncGlslEditor = syncGlslEditor;
  hooks.drawPattern = drawPattern;
  hooks.drawTextSource = drawTextSource;
  hooks.glslProgOf = glslProgOf;
  hooks.copySource = copySource;
  hooks.swapSources = swapSources;
  hooks.applySourceSpec = applySourceSpec;
  hooks.handleFile = handleFile;
  hooks.getMediaBin = () => mediaBin;
  hooks.mediaSettle = mediaSettle;

  const fileIn = document.getElementById("fileIn");
  const btnFile = document.getElementById("btnFile");
  if (btnFile && fileIn) {
    btnFile.onclick = () => { fileIn.accept = "video/*,image/*"; fileIn.dataset.chan = state.activeChan; fileIn.click(); };
  }
  if (fileIn) {
    fileIn.onchange = () => { if (fileIn.files[0]) handleFile(fileIn.files[0], fileIn.dataset.chan || state.activeChan); fileIn.value = ""; };
  }
  const afi = document.getElementById("audioFileIn");
  if (afi) afi.onchange = () => { if (afi.files[0]) loadAudioFile(afi.files[0]); afi.value = ""; };
  const sfi = document.getElementById("stemFileIn");
  if (sfi) sfi.onchange = () => { if (sfi.files && sfi.files.length) addStemFiles(sfi.files); sfi.value = ""; };
  const mfi = document.getElementById("mapFileIn");
  if (mfi) mfi.onchange = () => { if (mfi.files[0] && hooks.loadMapFile) hooks.loadMapFile(mfi.files[0], mfi.dataset.mode || "replace"); mfi.value = ""; };
  const pickMap = (m) => () => { const e = document.getElementById("mapFileIn"); if (e) { e.dataset.mode = m; e.value = ""; e.click(); } };
  const sv = document.getElementById("btnMapSave"); if (sv) sv.onclick = () => hooks.saveMapFile && hooks.saveMapFile();
  const ld = document.getElementById("btnMapLoad"); if (ld) ld.onclick = pickMap("replace");
  const mg = document.getElementById("btnMapMerge"); if (mg) mg.onclick = pickMap("merge");

  const btnCam = document.getElementById("btnCam");
  if (btnCam) {
    btnCam.onclick = async () => {
      const ch = state.activeChan;
      clearRawInput(ch);
      try { await openCam(ch); hooks.toast("Channel " + ch + ": " + SRC[ch].name + " live"); }
      catch (e) { hooks.toast("Camera unavailable: " + e.message, true); }
    };
  }
  const selCam = document.getElementById("selCamDev");
  if (selCam) {
    selCam.onmousedown = () => refreshCamDevUI();
    selCam.onchange = async () => {
      camDeviceId = selCam.value;
      if (curSource().mode === "cam") {
        try { await openCam(state.activeChan); hooks.toast("Switched capture device"); }
        catch (e) { hooks.toast("Could not open that device: " + e.message, true); }
      }
    };
    refreshCamDevUI();
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener("devicechange", refreshCamDevUI);
    }
  }
  const btnScreen = document.getElementById("btnScreen");
  if (btnScreen) {
    btnScreen.onclick = async () => {
      const ch = state.activeChan, S = SRC[ch];
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
        hooks.toast("This browser cannot capture the screen", true);
        return;
      }
      try {
        stopCam(ch);
        clearRawInput(ch);
        S.cam = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60 } }, audio: false });
        S.video.srcObject = S.cam; S.video.muted = true;
        await S.video.play();
        S.mode = "cam";
        const tr = S.cam.getVideoTracks()[0];
        S.name = "screen";
        if (tr) {
          tr.addEventListener("ended", () => {
            if (SRC[ch].mode === "cam" && SRC[ch].name === "screen") {
              SRC[ch].mode = "pattern"; SRC[ch].name = "pattern";
              SRC[ch].still = false; SRC[ch].stillReady = false; SRC[ch].stillEl = null; SRC[ch].stillBuf = null;
              syncChanInputUI();
              hooks.toast("Channel " + ch + ": screen capture stopped");
            }
          });
        }
        syncChanInputUI();
        hooks.toast("Channel " + ch + ": screen capture live");
      } catch (e) {
        if (e && e.name === "NotAllowedError") hooks.toast("Screen capture cancelled");
        else hooks.toast("Screen capture failed: " + (e && e.message), true);
      }
    };
  }
  const btnPat = document.getElementById("btnPat");
  if (btnPat) btnPat.onclick = () => { const ch = state.activeChan; stopCam(ch); clearRawInput(ch); SRC[ch].mode = "pattern"; SRC[ch].name = "pattern"; SRC[ch].still = false; SRC[ch].stillReady = false; SRC[ch].stillEl = null; SRC[ch].stillBuf = null; syncChanInputUI(); };
  const btnFeed = document.getElementById("btnFeed");
  if (btnFeed) {
    btnFeed.onclick = () => {
      const ch = state.activeChan;
      stopCam(ch);
      clearRawInput(ch);
      SRC[ch].mode = "feed"; SRC[ch].name = "feed";
      syncChanInputUI();
      hooks.toast("Channel " + ch + " now re-enters " + (SRC[ch].feed || "PGM") + " \u2014 process it and mix it back in");
    };
  }
  const selFeed = document.getElementById("selFeed");
  if (selFeed) {
    for (const o of FEED_SRCS) { const op = document.createElement("option"); op.value = o.id; op.textContent = o.name; selFeed.appendChild(op); }
    selFeed.onchange = () => { stopCam(state.activeChan); clearRawInput(state.activeChan); const S = curSource(); S.feed = selFeed.value; S.mode = "feed"; S.name = "feed"; syncChanInputUI(); };
  }
  const btnSynth = document.getElementById("btnSynth");
  if (btnSynth) {
    btnSynth.onclick = () => {
      const ch = state.activeChan;
      stopCam(ch);
      clearRawInput(ch);
      SRC[ch].mode = "synth"; SRC[ch].name = "synth";
      syncChanInputUI();
      hooks.revealSection && hooks.revealSection("gen");
      hooks.toast("Channel " + ch + ": pattern synth \u2014 shape it in the PATTERN SYNTH section");
    };
  }
  const selPat = document.getElementById("selPat");
  if (selPat) {
    selPat.onchange = () => {
      const S = curSource();
      S.pattern = selPat.value;
      stopCam(state.activeChan);
      clearRawInput(state.activeChan);
      S.mode = "pattern";
      syncChanInputUI();
    };
  }
  const btnGlsl = document.getElementById("btnGlsl");
  if (btnGlsl) {
    btnGlsl.onclick = () => {
      const S = curSource();
      stopCam(state.activeChan);
      clearRawInput(state.activeChan);
      S.mode = "glsl"; S.name = "shader";
      if (!S.glsl) S.glsl = GLSL_DEFAULT;
      S.glslErr = "";
      syncChanInputUI();
      syncGlslEditor();
      hooks.setDock && hooks.setDock("glsl");
      setTimeout(() => { const t = document.getElementById("glslBody"); if (t) t.focus(); }, 60);
      hooks.closeMenus && hooks.closeMenus();
    };
  }
  const btnText = document.getElementById("btnText");
  if (btnText) {
    btnText.onclick = () => {
      const S = curSource();
      stopCam(state.activeChan);
      clearRawInput(state.activeChan);
      S.mode = "text"; S.name = "text";
      syncChanInputUI();
      hooks.syncTextEditor();
      hooks.setDock && hooks.setDock("text");
      setTimeout(() => { const t = document.getElementById("txtBody"); if (t) t.focus(); }, 60);
    };
  }

  buildGlslDock();
  setInterval(() => { if (!state.offline) syncChanInputUI(); }, 900);
}
