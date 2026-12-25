/* ---------------- offline MP4 render (WebCodecs) ---------------- */
let renderCancel = false;
/* The blob handed to the download used to be left for the garbage collector,
   which cannot take it while a URL still refers to it. A session of renders
   therefore held every file it had ever made until the tab closed. The link
   has already been clicked by the time the next render starts, so releasing
   it then is safe and is the last moment it can be done automatically. */
let lastRenderUrl = null;
let renderResult = null;     /* the finished file, when the API asked for it back */
document.getElementById("btnRenderCancel").onclick = ()=>{ renderCancel = true; };
document.getElementById("btnRender").onclick = ()=>{ offlineRender().catch(e=>{
  console.error(e); toast("Render failed: "+e.message, true);
  offline=false; document.getElementById("renderOv").style.display="none";
}); };
/* ---- audio for the offline render ----
   REC can hand the recorder a live audio track because it runs in realtime.
   This does not: it steps the clip frame by frame as fast or as slowly as the
   machine manages, so there is no live graph to tap. The sound has to be
   decoded to PCM up front and encoded alongside the picture.

   What it lays down: the soundtrack of the clip in channel A, or the audio file
   if one is loaded and AUDIO REACT is listening to it, because that is then the
   piece's soundtrack rather than the clip's. A live input cannot be rendered
   offline at all, and says so instead of quietly producing silence. */
async function decodeRenderAudio(seconds, clockCh, audioChOpt, startAt){
  startAt = Math.max(0, startAt || 0);
  if(!("AudioEncoder" in window)) return {buf:null, why:"this browser has no audio encoder"};
  const tryDecode = async (url, label, loopAudio) => {
    try{
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      const src = await ac.decodeAudioData(await (await fetch(url)).arrayBuffer());
      const sr = src.sampleRate, ch = Math.min(2, src.numberOfChannels);
      const n = Math.max(1, Math.round(seconds * sr));
      const out = ac.createBuffer(ch, n, sr);
      const off = Math.round(startAt * sr);
      for(let c=0; c<ch; c++){
        const from = src.getChannelData(Math.min(c, src.numberOfChannels-1));
        const to = out.getChannelData(c);
        if(!from.length) continue;
        for(let i=0;i<n;i++){ const j = i + off; to[i] = loopAudio ? from[j % from.length] : (j < from.length ? from[j] : 0); }
      }
      ac.close();
      try{
        const ok = await AudioEncoder.isConfigSupported({
          codec:"mp4a.40.2", sampleRate:out.sampleRate,
          numberOfChannels:out.numberOfChannels, bitrate:192000});
        if(!ok || !ok.supported) return {buf:null, why:"this browser cannot encode AAC"};
      }catch(e){ return {buf:null, why:"this browser cannot encode AAC"}; }
      return {buf:out, label};
    }catch(e){
      return {buf:null, why:"could not decode the audio (" + String(e.message||e).slice(0,50) + ")"};
    }
  };
  if(audioMode === "file" && audioFileEl && audioFileEl.src){
    return tryDecode(audioFileEl.src, audioFileName || "audio file", true);
  }
  if(audioMode === "mic" && !audioChOpt){
    return {buf:null, why:"a live input cannot be rendered offline \u2014 use REC"};
  }
  const hasVid = (c) => c && SRC[c] && SRC[c].mode === "file" && !SRC[c].still && (SRC[c].objUrl || SRC[c].video.src);
  if(audioChOpt){
    if(!hasVid(audioChOpt)) return {buf:null, why:"audio channel "+audioChOpt+" has no video file"};
    const S = SRC[audioChOpt];
    return tryDecode(S.objUrl || S.video.src, "channel "+audioChOpt, !!(S.video && S.video.loop));
  }
  if(hasVid("A")){
    const S = SRC.A;
    const res = await tryDecode(S.objUrl || S.video.src, "the soundtrack of the clip on A", !!(S.video && S.video.loop));
    if(res.buf || !clockCh || clockCh === "A") return res;
  }
  if(hasVid(clockCh)){
    const S = SRC[clockCh];
    return tryDecode(S.objUrl || S.video.src, "the soundtrack of the clip on "+clockCh, !!(S.video && S.video.loop));
  }
  return {buf:null, why:"nothing to take audio from"};
}
/* Which clip the render steps through. It was channel A or nothing, which is a
   strange rule once you can put a clip on any of four channels and mix them:
   a patch running B against D would refuse to render at all. Any channel with a
   timeline will do, and when more than one has one the longest wins, since that
   is the one whose end is the end of the piece. */
/* A take is a clock too, and when there is one it wins if it is playing or
   there is no clip: the render is then the performance, start to finish (or
   the looped passage), with every source change in it. */
function renderClock(opts){
  opts = opts || {};
  const hasTake = perfRec.data.length > 0 && perfRec.len > 0;
  const clip = renderClipClock();
  if(hasTake && (opts.take || perfRec.mode === "play" || !clip) && opts.take !== false){
    const r = opts.range || (perfRec.range && perfRec.loop ? perfRec.range : null);
    const a = r ? r[0] : 0, b = r ? r[1] : perfRec.len;
    return {take:true, start:a, dur:Math.max(1/30, b - a), video:null, ch:null};
  }
  return clip;
}
function renderClipClock(){
  let best = null;
  for(const ch of CHANNELS){
    const S = SRC[ch];
    if(S.mode !== "file" || S.still) continue;
    const d = S.video.duration;
    if(!d || !isFinite(d)) continue;
    if(!best || d > best.dur) best = {ch, video:S.video, dur:d};
  }
  return best;
}
let lastOfflineStats = {frames:0, seekOverruns:0, channels:{}};
const DISCRETE_MIX = {
  mixTopo:    {kind:"int",  min:0, max:1,  get:()=>mixTopo,       set:v=>{mixTopo=v;}},
  mixMode:    {kind:"int",  min:0, max:20, get:()=>mixMode,       set:v=>{mixMode=v;}},
  mixMode2:   {kind:"int",  min:0, max:20, get:()=>mixMode2,      set:v=>{mixMode2=v;}},
  mixModeM:   {kind:"int",  min:0, max:20, get:()=>mixModeM,      set:v=>{mixModeM=v;}},
  wipeInv:    {kind:"bool", min:0, max:1,  get:()=>wipeInv?1:0,   set:v=>{wipeInv=!!v;}},
  wipeInv2:   {kind:"bool", min:0, max:1,  get:()=>wipeInv2?1:0,  set:v=>{wipeInv2=!!v;}},
  wipeInvM:   {kind:"bool", min:0, max:1,  get:()=>wipeInvM?1:0,  set:v=>{wipeInvM=!!v;}},
  mixBlend:   {kind:"int",  min:0, max:23, get:()=>mixBlend,      set:v=>{mixBlend=v;}},
  mixBlend2:  {kind:"int",  min:0, max:23, get:()=>mixBlend2,     set:v=>{mixBlend2=v;}},
  mixBlendM:  {kind:"int",  min:0, max:23, get:()=>mixBlendM,     set:v=>{mixBlendM=v;}},
  mixKey:     {kind:"int",  min:0, max:4,  get:()=>mixKey,        set:v=>{mixKey=v;}},
  mixKey2:    {kind:"int",  min:0, max:4,  get:()=>mixKey2,       set:v=>{mixKey2=v;}},
  mixKeyM:    {kind:"int",  min:0, max:4,  get:()=>mixKeyM,       set:v=>{mixKeyM=v;}},
  meltMode:   {kind:"int",  min:0, max:5,  get:()=>meltMode,      set:v=>{meltMode=v;}},
  meltMode2:  {kind:"int",  min:0, max:5,  get:()=>meltMode2,     set:v=>{meltMode2=v;}},
  meltModeM:  {kind:"int",  min:0, max:5,  get:()=>meltModeM,     set:v=>{meltModeM=v;}},
  busSrc1A:   {kind:"chan",                get:()=>busSrc.b1[0],  set:v=>{busSrc.b1[0]=v;}},
  busSrc1B:   {kind:"chan",                get:()=>busSrc.b1[1],  set:v=>{busSrc.b1[1]=v;}},
  busSrc2A:   {kind:"chan",                get:()=>busSrc.b2[0],  set:v=>{busSrc.b2[0]=v;}},
  busSrc2B:   {kind:"chan",                get:()=>busSrc.b2[1],  set:v=>{busSrc.b2[1]=v;}},
  laySrc1:    {kind:"chan",                get:()=>laySrc[0],     set:v=>{laySrc[0]=v;}},
  laySrc2:    {kind:"chan",                get:()=>laySrc[1],     set:v=>{laySrc[1]=v;}},
  laySrc3:    {kind:"chan",                get:()=>laySrc[2],     set:v=>{laySrc[2]=v;}},
  laySrc4:    {kind:"chan",                get:()=>laySrc[3],     set:v=>{laySrc[3]=v;}},
  layBlend1:  {kind:"int",  min:0, max:23, get:()=>layBlend[0],   set:v=>{layBlend[0]=v;}},
  layBlend2:  {kind:"int",  min:0, max:23, get:()=>layBlend[1],   set:v=>{layBlend[1]=v;}},
  layBlend3:  {kind:"int",  min:0, max:23, get:()=>layBlend[2],   set:v=>{layBlend[2]=v;}},
  layBlend4:  {kind:"int",  min:0, max:23, get:()=>layBlend[3],   set:v=>{layBlend[3]=v;}},
  layKeyMode1:{kind:"int",  min:0, max:3,  get:()=>layKeyMode[0], set:v=>{layKeyMode[0]=v;}},
  layKeyMode2:{kind:"int",  min:0, max:3,  get:()=>layKeyMode[1], set:v=>{layKeyMode[1]=v;}},
  layKeyMode3:{kind:"int",  min:0, max:3,  get:()=>layKeyMode[2], set:v=>{layKeyMode[2]=v;}},
  layKeyMode4:{kind:"int",  min:0, max:3,  get:()=>layKeyMode[3], set:v=>{layKeyMode[3]=v;}},
};
function normDiscreteVal(k, v){
  const sp = DISCRETE_MIX[k];
  if(!sp) throw new Error("Unknown discrete key: "+k);
  if(sp.kind === "chan"){
    if(typeof v !== "string") throw new Error("Discrete key \""+k+"\" requires channel string A/B/C/D (got "+JSON.stringify(v)+")");
    const u = v.toUpperCase();
    if(CHANNELS.indexOf(u) < 0) throw new Error("Illegal channel \""+v+"\" for discrete key \""+k+"\" (expected A, B, C, or D)");
    return u;
  }
  if(sp.kind === "bool"){
    if(typeof v === "boolean") return v ? 1 : 0;
    if(typeof v === "number" && (v === 0 || v === 1)) return v;
    throw new Error("Illegal value "+JSON.stringify(v)+" for boolean discrete key \""+k+"\" (expected 0, 1, false, or true)");
  }
  if(typeof v !== "number" || !Number.isFinite(v) || !Number.isInteger(v)){
    throw new Error("Discrete key \""+k+"\" requires integer step values in ["+sp.min+".."+sp.max+"] (got non-step value "+JSON.stringify(v)+")");
  }
  if(v < sp.min || v > sp.max){
    throw new Error("Illegal value "+v+" for discrete key \""+k+"\" (allowed: "+sp.min+".."+sp.max+")");
  }
  return v;
}
function validateAutomateMap(autoMapIn){
  if(!autoMapIn) return;
  if(typeof autoMapIn !== "object" || Array.isArray(autoMapIn)) throw new Error("automate must be an object {key: [[t, val], ...]}");
  for(const k in autoMapIn){
    const pts = autoMapIn[k];
    if(!Array.isArray(pts) || !pts.length) throw new Error("Automation key \""+k+"\" must be a non-empty array of [t, val] pairs");
    const isDisc = Object.prototype.hasOwnProperty.call(DISCRETE_MIX, k);
    if(!isDisc){
      const ci = k.indexOf(":");
      const okCont = (ci >= 0) ? (CHANNELS.indexOf(k.slice(0,ci).toUpperCase())>=0 && chanBase[k.slice(0,ci).toUpperCase()] && (k.slice(ci+1) in chanBase[k.slice(0,ci).toUpperCase()])) : ((k in mBase) || (chanBase.A && k in chanBase.A));
      if(!okCont) throw new Error("Unknown automation key: "+k);
    }
    for(let p=0; p<pts.length; p++){
      const pt = pts[p];
      if(!Array.isArray(pt) || pt.length !== 2 || typeof pt[0] !== "number" || !Number.isFinite(pt[0])){
        throw new Error((isDisc?"Discrete key \""+k+"\" only accepts [t, value] step pairs; ":"Invalid automation point for \""+k+"\": ")+"got "+JSON.stringify(pt));
      }
      if(isDisc) normDiscreteVal(k, pt[1]);
      else if(typeof pt[1] !== "number" || !Number.isFinite(pt[1])) throw new Error("Non-numeric value in automation for \""+k+"\": "+JSON.stringify(pt[1]));
    }
  }
}
async function offlineRender(opts){
  opts = opts || {};
  const fail = (msg) => {
    toast(msg, true);
    if(opts.throwErrors) throw new Error(msg);
  };
  validateAutomateMap(opts.automate);
  if(opts.audioChannel){
    const ac = String(opts.audioChannel).toUpperCase();
    if(CHANNELS.indexOf(ac) < 0) return fail("Unknown audio channel: "+opts.audioChannel);
    const AS = SRC[ac];
    if(!AS || AS.mode !== "file" || AS.still) return fail("Audio channel "+ac+" has no loaded video file");
  }
  let clock = renderClock(opts);
  if(clock && opts.duration > 0) clock = {...clock, dur:+opts.duration};
  if(!clock){
    const d = opts.duration > 0 ? +opts.duration : (audioMode === "file" && audioFileEl && isFinite(audioFileEl.duration) && audioFileEl.duration > 0 ? audioFileEl.duration : 0);
    if(d > 0) clock = {ch:null, video:null, dur:d};
    else return fail("Offline render needs a clip with a timeline on one of the channels \u2014 use REC to capture a live or generated patch");
  }
  if(!("VideoEncoder" in window)) return fail("This browser has no WebCodecs \u2014 use Chrome");
  if(lastRenderUrl){ try{ URL.revokeObjectURL(lastRenderUrl); }catch(e){} lastRenderUrl = null; }
  const fps = opts.fps > 0 ? +opts.fps : captureFps(), W = opts.width > 0 ? +opts.width : procW, H = opts.height > 0 ? +opts.height : procH;
  offline = true; renderCancel = false;
  const candidates = [["avc1.640028","avc"],["avc1.42003e","avc"],["vp09.00.10.08","vp9"]];
  let codec=null, mcodec=null;
  for(const [c,m] of candidates){
    try{
      const s = await VideoEncoder.isConfigSupported({codec:c, width:W, height:H, bitrate:bitrateFor(W,H,fps), framerate:fps});
      if(s.supported){ codec=c; mcodec=m; break; }
    }catch(e){}
  }
  if(!codec){ offline = false; return fail("No supported video encoder found"); }
  const ov = document.getElementById("renderOv");
  const ovTxt = document.getElementById("renderTxt");
  const ovBar = document.getElementById("renderBar");
  ov.style.display = "flex";
  const video = clock.video;
  const wasPlaying = {};
  for(const ch of CHANNELS){
    const S = SRC[ch];
    wasPlaying[ch] = (S.mode === "file" && !S.still && S.video && !S.video.paused);
    try{ S.video.pause(); }catch(e){}
  }
  const SEEK_LIMIT_MS = 8000;
  const seekRaw = (v, to, wantMt) => new Promise(res => {
    let mt = null, rDone = !wantMt || typeof v.requestVideoFrameCallback !== "function";
    let sDone = false, vid = 0, rTimer = 0, sTimer = 0, late = false;
    const fin = () => { if(rDone && sDone) res({late, mediaTime: mt}); };
    if(!rDone){
      vid = v.requestVideoFrameCallback((_, md) => {
        if(!rDone){ rDone = true; clearTimeout(rTimer); mt = (md && isFinite(md.mediaTime)) ? md.mediaTime : null; fin(); }
      });
      rTimer = setTimeout(() => { if(!rDone){ rDone = true; try{ v.cancelVideoFrameCallback(vid); }catch(e){} fin(); } }, 200);
    }
    if(renderCancel || Math.abs(v.currentTime - to) < 1e-4){ sDone = true; rDone = true; clearTimeout(rTimer); if(vid) try{ v.cancelVideoFrameCallback(vid); }catch(e){} fin(); return; }
    const h = (isLate) => {
      if(sDone) return;
      sDone = true; late = !!isLate;
      clearTimeout(sTimer); clearInterval(poll);
      v.removeEventListener("seeked", onSeek);
      fin();
    };
    const onSeek = () => h(false);
    v.addEventListener("seeked", onSeek);
    sTimer = setTimeout(() => h(true), SEEK_LIMIT_MS);
    const poll = setInterval(() => { if(renderCancel) h(false); }, 50);
    try{ v.currentTime = to; }catch(e){ h(false); }
  });
  const startPts = {}, effDur = {}, maxSeek = {}, lastMt = {}, lockStats = {};
  for(const ch of CHANNELS){
    const S = SRC[ch], v = S.video;
    if(S.mode !== "file" || S.still || !(v === video || (srcReady(ch) && v.duration && isFinite(v.duration)))) continue;
    const r0 = await seekRaw(v, 0.0001, true);
    const mt0 = (r0.mediaTime !== null) ? r0.mediaTime : v.currentTime;
    const sp = (isFinite(mt0) && mt0 > 0.005) ? mt0 : 0;
    startPts[ch] = sp;
    let dur = (sp > 0 && v.duration > sp + 0.01) ? (v.duration - sp) : v.duration;
    const ms = Math.max(0, v.duration - sp);
    if(sp > 0 && isFinite(v.duration) && v.duration > sp + 0.01){
      const rEnd = await seekRaw(v, v.duration, true);
      if(rEnd.mediaTime !== null && Math.abs(rEnd.mediaTime - v.duration) < 0.002) dur += 1 / fps;
    }
    effDur[ch] = dur;
    maxSeek[ch] = ms;
    lastMt[ch] = mt0;
    lockStats[ch] = {frames:0, mismatches:0, firstBadFrame:-1, firstExpected:0, firstGot:0, startPts:+sp.toFixed(6), seekOverruns:0};
  }
  if(!(opts.duration > 0) && clock.ch && effDur[clock.ch]) clock = {...clock, dur: effDur[clock.ch]};
  ovTxt.textContent = "PREPARING AUDIO\u2026";
  await new Promise(r=>setTimeout(r,0));
  const AU = await decodeRenderAudio(
    clock.dur,
    clock.ch,
    opts.audioChannel ? String(opts.audioChannel).toUpperCase() : null,
    clock.take && perfRec.audio ? (perfRec.audio.offset || 0) + clock.start : 0
  );
  const aBuf = AU.buf;
  const takeWas = clock.take ? {loop:perfRec.loop, mode:perfRec.mode} : null;
  const nativeRandom = Math.random;
  if(clock.take){
    perfReleaseAll(true);
    perfRec.loop = false;
    perfRec.mode = "play";
    let sd = (opts.seed === undefined ? 1 : opts.seed) >>> 0;
    Math.random = ()=>{ sd = (sd + 0x6D2B79F5) >>> 0; let t = sd; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  const oldW = canvas.width, oldH = canvas.height;
  canvas.width = W; canvas.height = H;
  /* This used to hold the whole file in one growing ArrayBuffer and then copy
     it again into a Blob. At 14 Mbit/s that is about 105 MB a minute, twice
     over, so a ten-minute render peaked around two gigabytes and took the tab
     with it. Write to disk directly where the browser allows it, and otherwise
     keep the chunks as a list, which a Blob can take without a second copy. */
  let fileHandle = null, fileStream = null;
  let enc = null, aenc = null, muxer = null;
  const parts = [];
  const savedAuto = [];
  const savedDiscrete = [];
  const savedFrameNo = frameNo;
  const suggested = "bendr-"+stamp()+".mp4";
  /* From here to the finally, everything is inside one guard. The cleanup used
     to sit after the frame loop, so anything that threw inside the loop left
     the canvas at the render size, both encoders open and every clip paused,
     and the only sign was a line in the console. A render can fail for reasons
     that are nobody's fault - a decoder giving up on a frame, the disk filling
     - and it has to put the machine back the way it found it when it does. */
  try{
  if(!opts.skipPicker && !opts.returnBlob && window.showSaveFilePicker){
    try{
      fileHandle = await window.showSaveFilePicker({suggestedName: suggested,
        types:[{description:"MP4 video", accept:{"video/mp4":[".mp4"]}}]});
      fileStream = await fileHandle.createWritable();
    }catch(e){ if(e && e.name === "AbortError") return; }
  }
  const target = fileStream
    ? new Mp4Muxer.FileSystemWritableFileStreamTarget(fileStream, {chunked: true})
    : new Mp4Muxer.StreamTarget({
        onData: (data, position) => { parts.push({position, data: data.slice()}); },
        chunked: true,
      });
  muxer = new Mp4Muxer.Muxer({
    target,
    video: {codec: mcodec, width: W, height: H},
    ...(aBuf ? {audio: {codec: "aac", sampleRate: aBuf.sampleRate, numberOfChannels: aBuf.numberOfChannels}} : {}),
    /* seeking metadata has to go at the front, which needs a rewrite the
       stream target cannot do, so it goes at the end when we are streaming */
    fastStart: fileStream ? false : "in-memory",
  });
  enc = new VideoEncoder({
    output: (chunk, meta) => { if(muxer) muxer.addVideoChunk(chunk, meta); },
    error: e => { console.error(e); toast("Encoder error: "+e.message, true); renderCancel = true; },
  });
  enc.configure({codec, width:W, height:H, bitrate:bitrateFor(W,H,fps), framerate:fps});
  /* The audio is fed a slice at a time, kept a second ahead of the picture
     rather than all at the end, so the muxer receives both tracks in roughly
     the order they play. A streaming target cannot go back and reorder. */
  let aAt = 0, aFail = "";
  const A_BLOCK = 4096;
  if(aBuf){
    try{
      aenc = new AudioEncoder({
        output: (chunk, meta) => { if(muxer) muxer.addAudioChunk(chunk, meta); },
        error: e => { console.error(e); aFail = e.message; },
      });
      aenc.configure({codec:"mp4a.40.2", sampleRate:aBuf.sampleRate,
                      numberOfChannels:aBuf.numberOfChannels, bitrate:192000});
    }catch(e){ aenc = null; aFail = String(e.message||e); }
  }
  const planar = aBuf ? new Float32Array(A_BLOCK * aBuf.numberOfChannels) : null;
  function pumpAudio(uptoSec){
    if(!aenc || aenc.state !== "configured") return;
    const sr = aBuf.sampleRate, chs = aBuf.numberOfChannels;
    const limit = Math.min(aBuf.length, Math.ceil(uptoSec * sr));
    while(aAt < limit){
      const n = Math.min(A_BLOCK, aBuf.length - aAt);
      for(let c=0;c<chs;c++) planar.set(aBuf.getChannelData(c).subarray(aAt, aAt+n), c*n);
      const ad = new AudioData({
        format:"f32-planar", sampleRate:sr, numberOfFrames:n, numberOfChannels:chs,
        timestamp: Math.round(aAt / sr * 1e6),
        data: planar.subarray(0, n*chs),
      });
      aenc.encode(ad); ad.close();
      aAt += n;
    }
  }
  function audioNote(){
    if(aenc && !aFail) return "with " + (AU.label || "audio");
    if(aFail) return "video only \u2014 the audio encoder failed (" + aFail.slice(0,40) + ")";
    return "video only \u2014 " + (AU.why || "no audio");
  }
  const total = Math.max(1, Math.floor(clock.dur*fps));
  /* A seek that never fires "seeked" used to hang the render for good: nothing
     settled the promise, so the loop never came back and CANCEL could not reach
     it either - the flag was set and nothing was ever going to read it again.
     It waits with a ceiling now, and polls the cancel flag while it waits so
     the button works mid-seek. The ceiling is deliberately generous, because a
     real seek into a large file on a slow disk is not quick and cutting one
     short costs a frame. When it is hit the picture captured is whatever the
     decoder happened to be showing, so those frames are counted and said out
     loud at the end rather than passed off as a clean render. */
  let seekOverruns = 0;
  /* a render that limped is still a render, but you should be told it limped */
  const seekNote = ()=> seekOverruns
    ? "  \u00b7  " + seekOverruns + " frame" + (seekOverruns===1?"":"s")
      + " captured before the seek finished"
    : "";
  const t0 = 1000;   // virtual clock offset so time-based effects behave
  const autoMap = opts && opts.automate;
  const sortedAuto = {};
  const autoTargets = {};
  const sortedDiscrete = {};
  const discreteInit = {};
  const resolveAutoTarget = (k) => {
    const ci = k.indexOf(":");
    if(ci >= 0){
      const ch = k.slice(0, ci).toUpperCase(), id = k.slice(ci + 1);
      if(CHANNELS.indexOf(ch) >= 0 && chanBase[ch] && id in chanBase[ch]) return [chanBase[ch], id];
      return null;
    }
    if(k in mBase) return [mBase, k];
    if(chanBase.A && k in chanBase.A) return [chanBase.A, k];
    return null;
  };
  if(autoMap){
    for(const k in autoMap){
      const pts = autoMap[k]; if(!Array.isArray(pts) || !pts.length) continue;
      if(Object.prototype.hasOwnProperty.call(DISCRETE_MIX, k)){
        const sp = DISCRETE_MIX[k];
        sortedDiscrete[k] = pts.slice().sort((a,b)=>a[0]-b[0]).map(pt=>[pt[0], normDiscreteVal(k, pt[1])]);
        discreteInit[k] = sp.get();
        savedDiscrete.push({sp, val: discreteInit[k]});
        continue;
      }
      const tgt = resolveAutoTarget(k);
      if(!tgt) continue;
      sortedAuto[k] = pts.slice().sort((a,b)=>a[0]-b[0]);
      autoTargets[k] = tgt;
      savedAuto.push([tgt[0], tgt[1], tgt[0][tgt[1]]]);
    }
  }
  const applyAuto = (t) => {
    for(const k in sortedAuto){
      const pts = sortedAuto[k];
      let v = pts[pts.length-1][1];
      if(t <= pts[0][0]) v = pts[0][1];
      else for(let j=1; j<pts.length; j++){
        if(t <= pts[j][0]){
          const a = (t - pts[j-1][0]) / Math.max(1e-6, pts[j][0] - pts[j-1][0]);
          v = pts[j-1][1] + (pts[j][1] - pts[j-1][1]) * a; break;
        }
      }
      const tgt = autoTargets[k];
      tgt[0][tgt[1]] = v;
    }
    for(const k in sortedDiscrete){
      const pts = sortedDiscrete[k];
      let v = discreteInit[k];
      for(let j=0; j<pts.length; j++){
        if(t + 1e-9 >= pts[j][0]) v = pts[j][1];
        else break;
      }
      DISCRETE_MIX[k].set(v);
    }
    bumpParams();
  };
  frameNo = 0;
  const nudge = 0.25 / fps, tol = 0.65 / fps;
  const seekChannels = async (t, tTake, frameIdx) => {
    for(const ch of CHANNELS){
      const S = SRC[ch], v = S.video;
      if(S.mode !== "file" || S.still) continue;
      if(v !== video && !(srcReady(ch) && v.duration && isFinite(v.duration))) continue;
      const d = effDur[ch] || v.duration, sp = startPts[ch] || 0;
      const want = clock.take ? perfVideoTime(ch, tTake) : null;
      let target = want !== null ? want : t, clampedHold = false;
      if(v.loop && d && isFinite(d)){
        target = ((target % d) + d) % d;
        if(target > d - 1e-5) target = 0;
      } else if(d && isFinite(d) && target >= d - 1e-5){
        clampedHold = true;
      }
      const ms = maxSeek[ch];
      const maxLocal = (ms && isFinite(ms)) ? ms : ((d && isFinite(d)) ? Math.max(0, d - 0.001) : (target + nudge));
      const localTo = Math.min(Math.max(0, target) + (clock.take ? 0 : nudge), maxLocal);
      const r = await seekRaw(v, sp + localTo, !clock.take);
      if(r.late) seekOverruns++;
      if(r.mediaTime !== null) lastMt[ch] = r.mediaTime;
      const st = lockStats[ch];
      if(st && frameIdx !== null && !clock.take){
        st.frames++;
        if(r.late) st.seekOverruns++;
        const rawMt = (lastMt[ch] !== null) ? lastMt[ch] : v.currentTime;
        const presented = rawMt - sp;
        const expected = clampedHold ? Math.max(0, d - 1/fps) : target;
        const bad = r.late || (clampedHold ? (presented < expected - tol) : (Math.abs(presented - expected) > tol));
        if(bad){
          st.mismatches++;
          if(st.firstBadFrame < 0){
            st.firstBadFrame = frameIdx;
            st.firstExpected = +expected.toFixed(4);
            st.firstGot = +presented.toFixed(4);
          }
        }
      }
    }
  };
  if(clock.take){
    /* PRE-ROLL: a feedback loop at the first frame holds what came before it.
       Running the take for a while first, without recording, fills it the way
       it was filled when the passage was played in place. */
    const pre = Math.max(0, Math.min(clock.start, opts.preroll || 0));
    engineReset();
    perfSeek(clock.start - pre);
    const nPre = Math.round(pre*fps);
    for(let i=0; i<nPre && !renderCancel; i++){
      const tt = clock.start - pre + i/fps;
      await seekChannels(tt, tt, null);
      renderFrame(t0 - pre + i/fps, 1/fps);
    }
    if(!nPre) perfSeek(clock.start);
  }
  for(let i=0; i<total && !renderCancel; i++){
    const t = i/fps;
    applyAuto(t);
    await seekChannels(t, clock.take ? clock.start + t : t, i);
    renderFrame(t0+t, 1/fps);
    if(opts.onFrame){ try{ opts.onFrame(i, t, total); }catch(e){ console.error(e); } }
    const vf = new VideoFrame(canvas, {timestamp: Math.round(i*1e6/fps), duration: Math.round(1e6/fps)});
    enc.encode(vf, {keyFrame: i%(fps*2)===0});
    vf.close();
    pumpAudio(t + 1);
    /* waiting on the picture alone let the audio encoder build a backlog of its
       own, which is memory nobody is watching */
    while((enc.encodeQueueSize > 6
           || (aenc && aenc.state === "configured" && aenc.encodeQueueSize > 30))
          && !renderCancel) await new Promise(r=>setTimeout(r,5));
    if(i%3===0){
      ovTxt.textContent = "RENDERING "+Math.round(i/total*100)+"%  ("+i+"/"+total+" frames, "+codec.split(".")[0].toUpperCase()+")";
      ovBar.style.width = (i/total*100)+"%";
      await new Promise(r=>setTimeout(r,0));
    }
  }
    lastOfflineStats = {frames: total, seekOverruns, channels: lockStats};
    if(opts.strict && !renderCancel){
      for(const ch of CHANNELS){
        const st = lockStats[ch];
        if(st && st.mismatches > 0){
          throw new Error("Strict frame lock failed on channel "+ch+" at frame "+st.firstBadFrame+" (expected "+st.firstExpected+"s, got "+st.firstGot+"s, mismatches="+st.mismatches+"/"+st.frames+")");
        }
      }
    }
    if(!renderCancel){
      ovTxt.textContent = "FINALIZING…";
      pumpAudio(clock.dur + 1);       /* whatever the loop did not reach */
      await enc.flush();
      if(aenc && aenc.state === "configured") await aenc.flush();
      muxer.finalize();
      if(fileStream){
        await fileStream.close();
        toast("Rendered "+total+" frames \u2192 "+fileHandle.name+" "+audioNote()+seekNote());
      } else {
        parts.sort((a,b)=>a.position-b.position);
        const blob = new Blob(parts.map(x=>x.data), {type:"video/mp4"});
        if(opts.returnBlob){ renderResult = blob; }
        else {
        lastRenderUrl = URL.createObjectURL(blob);
        dl(lastRenderUrl, suggested);
        }
        toast("Rendered "+total+" frames \u2192 MP4, "+(blob.size/1048576).toFixed(1)+" MB "+audioNote()+seekNote());
      }
    } else {
      if(fileStream){ try{ await fileStream.abort(); }catch(e){} }
      toast("Render cancelled", true);
    }
  }catch(e){
    console.error(e);
    if(fileStream){ try{ await fileStream.abort(); }catch(_){} }
    toast("Render failed: "+String((e && e.message) || e), true);
    if(opts.throwErrors) throw e;
  }finally{
    /* the encoder used to be closed only on the cancel path, so every
       completed render left one behind */
    try{ if(enc && enc.state !== "closed") enc.close(); }catch(e){}
    try{ if(aenc && aenc.state !== "closed") aenc.close(); }catch(e){}
    parts.length = 0;
    for(const [obj, k, v] of savedAuto) obj[k] = v;
    for(const d of savedDiscrete) d.sp.set(d.val);
    if(savedDiscrete.length){ refreshToggles(); refreshBusUI(); if(typeof refreshLayerUI==="function") refreshLayerUI(); }
    if(savedAuto.length) bumpParams();
    frameNo = savedFrameNo;
    canvas.width = oldW; canvas.height = oldH;
    ov.style.display = "none";
    offline = false; lastT = performance.now()/1000;
    Math.random = nativeRandom;
    if(takeWas){ perfRec.loop = takeWas.loop; perfRec.mode = "off"; refreshPerfUI(); }
    /* play() rejects rather than throws when the browser is not in the mood */
    for(const ch of CHANNELS){
      const S = SRC[ch];
      if(wasPlaying[ch] && S.mode === "file" && !S.still){
        try{ S.video.play().catch(()=>{}); }catch(e){}
      }
    }
  }
  const out = renderResult; renderResult = null;
  return out;
}

/* ---------------- init ---------------- */
/* Shown once, and it earns its interruption: this thing can produce full-frame
   flashing at any rate you ask it for, and it is meant to be projected in a
   room with other people in it. */
function firstRunNotice(){
  let seen = false;
  try{ seen = localStorage.getItem("bendr.seen") === "1"; }catch(e){}
  if(seen) return;
  const wrap = document.createElement("div");
  wrap.id = "firstrun";
  wrap.innerHTML =
    "<div class='frbox'>" +
    "<h3>BEFORE YOU START</h3>" +
    "<p><b>This tool can produce rapid full-frame flashing.</b> STROBE, INV FLICKER and the feedback " +
    "presets can all be driven to rates that are unsafe for people with photosensitive epilepsy, and " +
    "there is no rate ceiling because a ceiling would make some of it useless. If you are projecting " +
    "to a room, treat that as your responsibility: check the material before you show it, and warn " +
    "people at the door.</p>" +
    "<p>Four things worth knowing:</p>" +
    "<p>Drop a video anywhere on the picture to load it. Press <b>/</b> to search the panel. Hold " +
    "<b>Q W E R T Y</b> for the bend pads. Press <b>H</b> for the manual, which explains not just what " +
    "each control does but why it behaves the way it does.</p>" +
    "<p>Your patch saves itself as you work, so a reload picks up where you left off.</p>" +
    "<button id='frOk'>UNDERSTOOD</button>" +
    "</div>";
  document.body.appendChild(wrap);
  document.getElementById("frOk").onclick = ()=>{
    wrap.remove();
    try{ localStorage.setItem("bendr.seen", "1"); }catch(e){}
  };
}

/* the state a new session opens in */
function openingPatch(){
  initPatch();
  routes = [];
  for(const ch of CHANNELS){ SRC[ch].mode = "pattern"; SRC[ch].pattern = "testcard"; SRC[ch].name = "pattern"; }
  setBase("scanlines", 0.22); setBase("curvature", 0.18); setBase("vignette", 0.28);
  refreshUI(); renderRoutes(); refreshToggles(); syncChanInputUI();
  if(typeof selPreset !== "undefined") selPreset.value = "";
}
window.__pcur = (id,ch)=>getCur(id,ch);
window.__dbg = ()=>({chan:activeChan,
  ...Object.fromEntries(CHANNELS.map(ch=>[ch,
    {mode:SRC[ch].mode, rs:SRC[ch].video.readyState, has:SRC[ch].has, spd:SRC[ch].speed, rate:SRC[ch].video.playbackRate}]))});

/* ---------------- init ---------------- */
const OUTPUT_MODE = (location.hash === "#output") && !!window.opener;
if(OUTPUT_MODE){
  /* this window is a clean output monitor: show the opener's canvas stream
     and drive the opener's render loop so the picture never freezes, even
     when the main window is fully occluded (e.g. this one is fullscreen). */
  document.title = "BENDR — OUTPUT";
  document.body.innerHTML = "";
  document.body.style.cssText = "margin:0;background:#000;overflow:hidden;cursor:none;";
  const pv = document.createElement("video");
  pv.muted = true; pv.autoplay = true; pv.playsInline = true;
  pv.style.cssText = "width:100vw;height:100vh;object-fit:contain;display:block;";
  document.body.appendChild(pv);
  const hookStream = ()=>{
    try{
      pv.srcObject = window.opener.__getOutputStream();
      pv.play().catch(()=>{});
    }catch(e){ setTimeout(hookStream, 300); }
  };
  hookStream();
  pv.ondblclick = ()=>{
    if(document.fullscreenElement) document.exitFullscreen();
    else pv.requestFullscreen().catch(()=>{});
  };
  (function driveLoop(){
    requestAnimationFrame(driveLoop);
    try{ if(window.opener && !window.opener.closed && window.opener.__tick) window.opener.__tick(); }catch(e){}
  })();
} else {
  /* mobile: one pane at a time via the bottom tab bar */
  function setMTab(t){
    document.body.classList.remove("mtab-controls","mtab-bends","mtab-matrix","mtab-video");
    document.body.classList.add("mtab-"+t);
    document.querySelectorAll("#mtabs button").forEach(b=>b.classList.toggle("on", b.dataset.mtab===t));
    try{ localStorage.setItem("bendr.mtab", t); }catch(e){}
    setTimeout(sizeCanvas, 60);
  }
  document.querySelectorAll("#mtabs button").forEach(b=>{
    b.onclick = ()=>{
      setMTab(b.dataset.mtab);
      if(b.dataset.mtab === "bends") setDock("perform");
      if(b.dataset.mtab === "matrix" && dockTab === "perform") setDock("matrix");
    };
  });
  let startTab = "controls";
  try{ startTab = localStorage.getItem("bendr.mtab") || "controls"; }catch(e){}
  setMTab(startTab);
  window.addEventListener("orientationchange", ()=>setTimeout(sizeCanvas, 250));

  /* touch devices: lighter default so phones hold framerate */
  if(isTouch){
    setProcRes(360);
    const rs = document.getElementById("selRes");
    if(rs) rs.value = "360";
  }

  /* one version string, written into both places it is shown */
  for(const id of ["ver","helpVer"]){
    const el = document.getElementById(id);
    if(el) el.textContent = BENDR_VERSION;
  }

  buildPanel();
  buildMixStrip();
  buildModPage();
  buildPerformDock();
  setInterval(drawModPage, 50);
  setDock("matrix");
  {
    const bar = document.getElementById("dragbar"), low = document.getElementById("lower");
    let dragging = false;
    const move = e=>{
      if(!dragging) return;
      const y = (e.touches ? e.touches[0].clientY : e.clientY);
      const h = Math.max(110, Math.min(window.innerHeight-220, window.innerHeight - y));
      low.style.height = h + "px";
      sizeCanvas();
    };
    bar.addEventListener("mousedown", ()=>{ dragging = true; document.body.style.cursor="ns-resize"; });
    bar.addEventListener("touchstart", ()=>{ dragging = true; }, {passive:true});
    window.addEventListener("mousemove", move);
    window.addEventListener("touchmove", move, {passive:true});
    const stop = ()=>{
      if(!dragging) return;
      dragging=false; document.body.style.cursor="";
      /* the height you chose used to be forgotten the moment you reloaded */
      try{ localStorage.setItem("bendr.dockh", parseInt(low.style.height,10)||0); }catch(e){}
    };
    window.addEventListener("mouseup", stop);
    window.addEventListener("touchend", stop);
    /* double-clicking the bar folds the dock away entirely, so the picture can
       have the height when you are not patching */
    bar.addEventListener("dblclick", ()=>toggleDock());
    let stashed = 0;
    window.__toggleDock = toggleDock;
    function toggleDock(force){
      const open = force !== undefined ? force : document.body.classList.contains("nodock");
      if(open){
        document.body.classList.remove("nodock");
        low.style.height = (stashed || 250) + "px";
      } else {
        stashed = parseInt(low.style.height,10) || low.getBoundingClientRect().height || 250;
        document.body.classList.add("nodock");
      }
      try{ localStorage.setItem("bendr.dockopen", open ? "1" : "0"); }catch(e){}
      markSizeDirty();
      /* the caret rotates in CSS with every other fold control now, so the
         markup stays put and only the body class changes */
    }
    { let h = 0, wasOpen = true;
      try{ h = parseInt(localStorage.getItem("bendr.dockh"),10)||0;
           wasOpen = (localStorage.getItem("bendr.dockopen") || "1") === "1"; }catch(e){}
      if(h > 110) low.style.height = h + "px";
      if(!wasOpen) toggleDock(false);
    }
    { const db = document.getElementById("dockFold");
      if(db) db.onclick = ()=>toggleDock(); }
  }
  /* [data-dock] only: the fold button lives in this strip too and was having
     its own handler overwritten by this loop */
  document.querySelectorAll("#dockTabs button[data-dock]").forEach(b=>{ b.onclick = ()=>setDock(b.dataset.dock); });
  {
    /* Three controls in this menu were wired to nothing at all. FLUSH BUFFERS
       had no handler (the 0 key worked, the button did not), MIDI LEARN had no
       handler and nothing anywhere ever turned MIDI on, and the AUDIO REACT
       selector had no onchange — it was a mirror of the one on the AUDIO tab
       and changing it did nothing. */
    { const pm = document.getElementById("btnPerfMode");
      if(pm){
        let perfPref = false;
        try{ perfPref = localStorage.getItem("bendr.perfmode") === "1"; }catch(e){}
        pm.classList.toggle("on", perfPref);
        pm.textContent = "PERFORMANCE MODE: " + (perfPref ? "ON" : "OFF");
        setPerfMode(perfPref);
        pm.onclick = ()=>{
          perfPref = !perfPref;
          pm.classList.toggle("on", perfPref);
          pm.textContent = "PERFORMANCE MODE: " + (perfPref ? "ON" : "OFF");
          try{ localStorage.setItem("bendr.perfmode", perfPref ? "1" : "0"); }catch(e){}
          setPerfMode(perfPref);
          toast(perfPref
            ? "Performance mode on \u2014 resolution and rate will step down on their own if frames fall behind"
            : "Performance mode off");
        };
      }
    }
    { const fb = document.getElementById("btnFlush");
      if(fb) fb.onclick = ()=>{ flushBuffers(); toast("Buffers flushed \u2014 feedback, flow, persistence and the frame ring"); }; }
    { const mb = document.getElementById("btnMidi");
      if(mb) mb.onclick = ()=>toggleMidiLearn(); }
    { const ab = document.getElementById("btnAutoMap");
      if(ab) ab.onclick = ()=>toggleAutoMap(); }
    { const ab = document.getElementById("selAudio");
      if(ab) ab.onchange = ()=>{
        setAudioMode(ab.value);
        const other = document.getElementById("selAudioSrc");
        if(other) other.value = ab.value;
      }; }
    const rt = document.getElementById("selRate");
    if(rt) rt.onchange = ()=>{
      engineRate = parseInt(rt.value) || 0;
      rateAcc = 0;
      toast(engineRate ? "Engine running at "+engineRate+" fps" : "Engine free-running at the display rate");
    };
    const cf = document.getElementById("selCapFps");
    if(cf) cf.onchange = ()=>toast("Capture rate "+cf.value+" fps");
    const rs = document.getElementById("selRes");
    rs.onchange = ()=>{
      /* setProcRes refuses anything wider than the machine's maximum texture,
         and used to be congratulated for it anyway */
      if(!setProcRes(parseInt(rs.value))){ rs.value = String(procRes); return; }
      sizeCanvas();
      toast("Processing at "+procW+" \u00d7 "+procH);
    };
    const asp = document.getElementById("selAspect");
    if(asp){
      for(const [label, ar] of ASPECTS){
        const o = document.createElement("option");
        o.value = String(ar); o.textContent = label;
        asp.appendChild(o);
      }
      asp.value = String(procAR);
      asp.onchange = ()=>{
        const was = procAR;
        if(!setProcRes(procRes, parseFloat(asp.value))){ asp.value = String(was); return; }
        sizeCanvas();
        const name = (ASPECTS.find(a=>Math.abs(a[1]-procAR) < 1e-6) || ["custom"])[0];
        toast("Frame shape " + name + " \u2014 processing at " + procW + " \u00d7 " + procH);
      };
    }
  }
  /* the pane's own size changes drive the canvas fit, instead of measuring it
     every frame in case it moved */
  {
    const wrap = document.getElementById("canvasWrap");
    if(wrap && window.ResizeObserver) new ResizeObserver(markSizeDirty).observe(wrap);
    window.addEventListener("resize", markSizeDirty);
    window.addEventListener("orientationchange", markSizeDirty);
  }
  /* Two tooltip systems were running side by side - the custom panel and the
     browser's own title attribute - on controls sitting twenty pixels apart,
     with different delays and different appearance. Convert whatever is left. */
  {
    let n = 0;
    for(const el of document.querySelectorAll("[title]")){
      const t = el.getAttribute("title");
      if(!t) continue;
      el.removeAttribute("title");
      attachTip(el, "", t);
      n++;
    }
    /* and anything built later goes through the same door */
    window.__adoptTitles = ()=>{
      for(const el of document.querySelectorAll("[title]")){
        const t = el.getAttribute("title");
        if(!t) continue;
        el.removeAttribute("title");
        attachTip(el, "", t);
      }
    };
  }
  /* the pills, the route rows and the mod cards are rebuilt as you work, so
     sweep up anything they bring with them */
  setInterval(()=>window.__adoptTitles(), 2000);
  buildProbeUI();
  initHelpUI();
  { const hb = document.getElementById("btnHelpTop"); if(hb) hb.onclick = ()=>window.__openHelp(); }
  { const hb = document.getElementById("btnHelp"); if(hb) hb.onclick = ()=>window.__openHelp(); }
  setActiveChan("A");
  syncChanInputUI();
  renderChain();
  loadCollapse();
  loadSectionOrder();
  refreshStageLeds();
  setInterval(refreshStageLeds, 400);
  /* the section LEDs used to pulse identically whether a section was doing
     anything or sitting at defaults, which is worse than having none */
  setInterval(()=>{
    for(const sec of SECTIONS){
      const d = secEls[sec.id]; if(!d || !d.classList) continue;
      let live = false;
      for(const p of PLIST){
        if(p.sec !== sec.id) continue;
        if(Math.abs(getBase(p.id) - p.def) > 1e-6){ live = true; break; }
      }
      d.classList.toggle("active", live);
    }
  }, 700);
  document.getElementById("btnChainReset").onclick = ()=>{
    chainOrder = CHAIN_STAGES.slice();
    stageEnabled = {sig:true, col:true, glitch:true, lab:true, flow:true, scan:true, dct:true, tdisp:true};
    renderChain();
  };
  renderRoutes();
  wireMenus();
  wireDataTips();
  /* ---- VIEW: show or hide any region of the interface ----
     Six parts, one mechanism, and the choice is remembered. Hiding the whole
     interface and leaving the picture is one press, and reversible from the
     same place, which is what makes it safe to use mid-set. */
  {
    const VIEWS = ["panel","chain","transport","mix","bend","dock"];
    const hidden = {};
    try{ Object.assign(hidden, JSON.parse(localStorage.getItem("bendr.view") || "{}")); }catch(e){}
    function applyView(){
      for(const v of VIEWS) document.body.classList.toggle("hide-"+v, !!hidden[v]);
      for(const b of document.querySelectorAll("#mnuView [data-view]"))
        b.classList.toggle("on", !hidden[b.dataset.view]);
      try{ localStorage.setItem("bendr.view", JSON.stringify(hidden)); }catch(e){}
      markSizeDirty();
    }
    for(const b of document.querySelectorAll("#mnuView [data-view]")){
      b.onclick = ()=>{ hidden[b.dataset.view] = !hidden[b.dataset.view]; applyView(); };
    }
    { const a = document.getElementById("viewAll");
      if(a) a.onclick = ()=>{ for(const v of VIEWS) hidden[v] = false; applyView(); toast("Everything showing"); }; }
    { const so = document.getElementById("viewSolo");
      if(so) so.onclick = ()=>{
        const anyShown = VIEWS.some(v=>!hidden[v]);
        for(const v of VIEWS) hidden[v] = anyShown;
        applyView();
        toast(anyShown ? "Picture only \u2014 VIEW brings it back" : "Everything showing");
      }; }
    applyView();
  }
  {
    const mb = document.getElementById("mixCollapse");
    /* on a phone the expanded strip eats the screen and leaves the parameter
       panel as a four-line peephole, so it starts folded below the breakpoint */
    const narrow = window.matchMedia && window.matchMedia("(max-width:900px)").matches;
    let open = !narrow;
    try{ const v = localStorage.getItem("bendr.mixstrip"); if(v !== null) open = v === "1"; }catch(e){}
    const apply = ()=>{ document.body.classList.toggle("nomix", !open); markSizeDirty(); };
    mb.onclick = ()=>{ open = !open; apply(); try{ localStorage.setItem("bendr.mixstrip", open?"1":"0"); }catch(e){} };
    apply();
  }
  {
    /* the topology switch is on the strip as well as on the LAYERS tab,
       because the strip is where you find out the faders are not in the path */
    const tb = document.getElementById("btnTopo");
    if(tb) tb.onclick = ()=>setTopology(mixTopo === 1 ? 0 : 1);
    const bk = document.getElementById("btnTopoBack");
    if(bk) bk.onclick = ()=>setTopology(0);
    const bs = document.getElementById("btnTopoStack");
    if(bs) bs.onclick = ()=>setTopology(1);
    refreshLayerUI();
  }
  {
    const bb = document.getElementById("bendCollapse");
    let bopen = true;
    try{ const v = localStorage.getItem("bendr.bendstrip"); if(v !== null) bopen = v === "1"; }catch(e){}
    const bapply = ()=>{ document.body.classList.toggle("nobend", !bopen); markSizeDirty(); };
    if(bb) bb.onclick = ()=>{ bopen = !bopen; bapply(); try{ localStorage.setItem("bendr.bendstrip", bopen?"1":"0"); }catch(e){} };
    bapply();
  }
  /* A new session opens on a bare test card: no routes, no effects, nothing
     modulating. Somewhere to start from rather than something to undo. The
     presets are one keypress away when you want them. */
  openingPatch();
  histStack.length = 0;
  const resumed = restoreAutosave();
  sizeCanvas();
  window.__bendr = {
    presets: () => PRESETS.map((p,i)=>({i, name:p[0]})),
    loadPreset: (q) => {
      const i = typeof q === "number" ? q : PRESETS.findIndex(p=>p[0].toLowerCase().includes(String(q).toLowerCase()));
      if(i >= 0) loadPreset(i);
      return i >= 0 ? PRESETS[i][0] : null;
    },
    setParam: (k, v, ch, strictPrefix) => {
      if(Object.prototype.hasOwnProperty.call(DISCRETE_MIX, k)){
        if(strictPrefix) throw new Error("Discrete mixer key \""+k+"\" is global and cannot take channel prefix \""+ch+":\"");
        const nv = normDiscreteVal(k, v);
        DISCRETE_MIX[k].set(nv);
        refreshToggles(); refreshBusUI(); if(typeof refreshLayerUI==="function") refreshLayerUI();
        return true;
      }
      const c = ch || activeChan;
      if(k in mBase){
        if(strictPrefix) throw new Error("Master parameter \""+k+"\" is global and cannot take channel prefix \""+ch+":\"");
        mBase[k] = v; bumpParams(); refreshUI(); return true;
      }
      if(chanBase[c] && k in chanBase[c]){ chanBase[c][k] = v; bumpParams(); refreshUI(); return true; }
      return false;
    },
    setChannel: (ch) => {
      if(CHANNELS.indexOf(ch) < 0) return false;
      setActiveChan(ch);
      return true;
    },
    setLoop: (ch, on) => {
      const S = SRC[ch]; if(!S || !S.video) return false;
      S.video.loop = !!on;
      if(ch === activeChan && typeof syncChanInputUI === "function") syncChanInputUI();
      return true;
    },
    videoReady: (ch) => {
      const S = SRC[ch || "A"];
      return !!(S && S.mode === "file" && S.video && S.video.readyState >= 2 && isFinite(S.video.duration) && S.video.duration > 0);
    },
    videoError: (ch) => {
      const S = SRC[ch || "A"], v = S && S.video;
      if(!v || !v.error) return null;
      return v.error.message || ("MediaError code " + v.error.code);
    },
    setSource: (ch, mode, o) => {
      const c = ch || "A", S = SRC[c]; if(!S) return;
      S.mode = mode; S.name = mode;
      if(o && o.pattern) S.pattern = o.pattern;
      if(o && o.genMode) Object.assign(genMode[c], o.genMode);
      if(o && o.text) Object.assign(S.text, o.text);
      syncChanInputUI();
    },
    setSize: (w, h) => { procW = w; procH = h; allocRTs(); canvas.width = w; canvas.height = h; },
    loadPatch: (st) => restoreState(JSON.parse(JSON.stringify(st))),
    savePatch: () => captureState(),
    pauseAtZero: async () => {
      for(const ch of CHANNELS){
        const S = SRC[ch], v = S.video;
        if(S.mode !== "file" || S.still || !v) continue;
        try{ v.pause(); }catch(e){}
        if(Math.abs(v.currentTime) > 1e-4){
          await new Promise(res=>{ let d=false; const h=()=>{ if(!d){ d=true; v.removeEventListener("seeked",h); res(); } }; v.addEventListener("seeked",h); setTimeout(h, 2000); try{ v.currentTime = 0; }catch(e){ h(); } });
        }
      }
    },
    flush: () => {
      flushBuffers();
      if(typeof fieldPrev !== "undefined" && fieldPrev) clearRT(fieldPrev);
      if(typeof fieldOut !== "undefined" && fieldOut) clearRT(fieldOut);
      frameNo = 0;
    },
    renderAt: (t, dt) => { offline = true; canvas.width = procW; canvas.height = procH; renderFrame(t, dt || 1/30); offline = false; },
    grabPNG: () => canvas.toDataURL("image/png"),
    validateAutomate: (a) => validateAutomateMap(a),
    offlineRender: (o) => offlineRender({skipPicker:true, ...(o||{})}),
    lastRenderStats: () => ({...lastOfflineStats}),
  };
  requestAnimationFrame(frame);
  if(!resumed) toast("BENDR ready — drop a video anywhere, press / to search the panel, H for help");
  firstRunNotice();
}
