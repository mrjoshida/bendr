/* Content-hashed media bin, deduplication, and relinking for clips & stills. */
import BI from "../interchange/index.js";
import { CHANNELS } from "../core/params.js";
import { hooks } from "../core/hooks.js";

export const IMG_RE = /\.(jpe?g|png|gif|webp|bmp|avif|apng|svg)$/i;
export const IMG_ANIM_RE = /\.(gif|webp|apng)$/i;

export const mediaBin = new Map();
export const mediaByHash = new Map();
const mediaHashing = new Map();
let mediaSeq = 0;
let mediaWanted = [];
export const srcWaiting = {};

export function setMediaWanted(list) {
  mediaWanted = Array.isArray(list) ? list : [];
}

export function getMediaWanted() {
  return mediaWanted;
}

export function mediaRefOf(e) {
  const r = { id: e.id, name: e.name, hash: e.hash || "", mime: e.mime || "", bytes: e.bytes || 0, kind: e.kind };
  if (e.animated) r.animated = true;
  return r;
}

function mediaRetarget(from, to) {
  const perf = hooks.getPerf();
  if (!perf || !perf.sources) return;
  for (const s of perf.sources) {
    if (s && s.kind === "file" && s.media === from) s.media = to;
  }
}

function mediaHashLater(e) {
  if (mediaHashing.has(e.id)) return mediaHashing.get(e.id);
  const pr = BI.contentHash(e.file).then((r) => {
    const old = e.id;
    const dup = mediaByHash.get(r.hash);
    const SRC = hooks.getSources();
    e.hash = r.hash;
    if (dup && dup !== e) {
      if (SRC) {
        for (const ch of CHANNELS) if (SRC[ch].mediaId === old) SRC[ch].mediaId = dup.id;
      }
      mediaBin.delete(old);
      URL.revokeObjectURL(e.url);
      if (SRC) {
        for (const ch of CHANNELS) {
          if (SRC[ch].objUrl === e.url) {
            SRC[ch].objUrl = dup.url;
            if (SRC[ch].still && SRC[ch].img) SRC[ch].img.src = dup.url;
            else {
              const t = SRC[ch].video.currentTime;
              SRC[ch].video.src = dup.url;
              try { SRC[ch].video.currentTime = t; } catch (_) {}
              SRC[ch].video.play().catch(() => {});
            }
          }
        }
      }
      mediaRetarget(old, dup.id);
      hooks.renderMediaPanel();
      return dup.hash;
    }
    mediaBin.delete(old);
    e.id = r.hash;
    mediaBin.set(e.id, e);
    mediaByHash.set(e.hash, e);
    if (SRC) {
      for (const ch of CHANNELS) if (SRC[ch].mediaId === old) SRC[ch].mediaId = e.id;
    }
    mediaRetarget(old, e.id);
    hooks.renderMediaPanel();
    return e.hash;
  }).catch((err) => {
    console.warn("media hash failed", err);
    return "";
  }).finally(() => mediaHashing.delete(e.id));
  mediaHashing.set(e.id, pr);
  return pr;
}

export function mediaEnsure(f, opts = {}) {
  if (opts.mediaId && mediaBin.has(opts.mediaId)) return mediaBin.get(opts.mediaId);
  for (const e of mediaBin.values()) if (e.file === f) return e;
  const e = {
    id: opts.hash || ("local" + (++mediaSeq)),
    name: f.name || "media",
    hash: opts.hash || "",
    mime: f.type || "",
    bytes: f.size || 0,
    kind: BI.mediaKindOf(f.name, f.type),
    file: f,
    url: URL.createObjectURL(f),
    at: Date.now(),
  };
  if (IMG_ANIM_RE.test(e.name)) e.animated = true;
  if (opts.hash && mediaByHash.has(opts.hash)) {
    URL.revokeObjectURL(e.url);
    return mediaByHash.get(opts.hash);
  }
  mediaBin.set(e.id, e);
  if (e.hash) mediaByHash.set(e.hash, e);
  else mediaHashLater(e);
  hooks.renderMediaPanel();
  return e;
}

export function mediaSettle() {
  return Promise.all([...mediaHashing.values()]);
}

export function mediaAddBlob(blob, ref) {
  ref = BI.mediaRefNormalize(ref) || {};
  const key = ref.hash || ref.id;
  if (key && mediaByHash.has(key)) return mediaByHash.get(key);
  if (key && mediaBin.has(key)) return mediaBin.get(key);
  const f = (typeof File === "function" && !(blob instanceof File))
    ? new File([blob], ref.name || "media", { type: ref.mime || blob.type || "" })
    : blob;
  return mediaEnsure(f, { hash: ref.hash || "" });
}

export function mediaHas(hashOrId) {
  return mediaByHash.has(hashOrId) || mediaBin.has(hashOrId);
}

export function mediaGet(hashOrId) {
  return mediaByHash.get(hashOrId) || mediaBin.get(hashOrId) || null;
}

export function mediaInUse() {
  const used = new Set();
  const SRC = hooks.getSources();
  if (SRC) {
    for (const ch of CHANNELS) if (SRC[ch].mode === "file" && SRC[ch].mediaId) used.add(SRC[ch].mediaId);
  }
  const perf = hooks.getPerf();
  if (perf && perf.sources) {
    for (const s of perf.sources) if (s && s.kind === "file" && s.media) used.add(s.media);
  }
  if (perf && perf.audio && perf.audio.media) used.add(perf.audio.media);
  return used;
}

export function mediaForgetUnused() {
  const used = mediaInUse();
  let n = 0;
  for (const [id, e] of [...mediaBin]) {
    if (used.has(id)) continue;
    try { URL.revokeObjectURL(e.url); } catch (_) {}
    mediaBin.delete(id);
    if (e.hash) mediaByHash.delete(e.hash);
    n++;
  }
  hooks.renderMediaPanel();
  return n;
}

export function mediaMissing() {
  return mediaWanted.filter((r) => !mediaHas(r.hash || r.id) && !mediaHas(r.id));
}

export function mediaResolveWaiting() {
  for (const ch of CHANNELS) {
    const spec = srcWaiting[ch];
    if (spec && mediaGet(spec.media)) {
      delete srcWaiting[ch];
      hooks.applySourceSpec(ch, spec, { quiet: true });
    }
  }
}

export async function mediaRelink(files) {
  const want = mediaMissing();
  if (!want.length) return [];
  const got = [];
  for (const f of files) {
    let ref = want.find((r) => r.name === f.name && (!r.bytes || r.bytes === f.size));
    let hash = "";
    try { hash = (await BI.contentHash(f)).hash; } catch (_) {}
    const byHash = want.find((r) => r.hash && r.hash === hash);
    if (byHash) ref = byHash;
    if (!ref) continue;
    const e = mediaEnsure(f, { hash: hash || ref.hash });
    if (ref.id !== e.id) mediaBin.set(ref.id, e);
    got.push({ ref, file: f });
  }
  if (got.length) mediaResolveWaiting();
  hooks.renderMediaPanel();
  return got;
}
