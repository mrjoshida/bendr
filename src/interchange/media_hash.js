/* Pure content-hashing, media ref, and patch inspection helpers shared by BENDR and bendr-interchange.mjs. */
import { num } from "./grade_math.js";
import { takeNormalize, takeKeys, takeVersion, takeLength } from "./take.js";

export const HASH_FULL_LIMIT = 64 * 1024 * 1024;
export const HASH_SLICE = 2 * 1024 * 1024;

function hexOf(buf) {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}

export async function contentHash(blob) {
  const subtle = (typeof crypto !== "undefined" && crypto.subtle) ? crypto.subtle : null;
  if (!subtle) throw new Error("content hashing needs crypto.subtle");
  if (blob.size <= HASH_FULL_LIMIT) return { hash: hexOf(await subtle.digest("SHA-256", await blob.arrayBuffer())), mode: "full" };
  const enc = new TextEncoder().encode("cutr-sampled:" + blob.size + ":");
  const parts = [enc];
  for (const at of [0, Math.floor(blob.size / 2 - HASH_SLICE / 2), blob.size - HASH_SLICE]) {
    parts.push(new Uint8Array(await blob.slice(at, at + HASH_SLICE).arrayBuffer()));
  }
  let n = 0; for (const p of parts) n += p.length;
  const all = new Uint8Array(n); let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  return { hash: "s" + hexOf(await subtle.digest("SHA-256", all)), mode: "sampled" };
}

export function mediaKindOf(name, mime) {
  if (/^image\//.test(mime || "") || /\.(jpe?g|png|gif|webp|bmp|avif|apng|svg)$/i.test(name || "")) return "image";
  if (/^audio\//.test(mime || "") || /\.(wav|mp3|ogg|flac|m4a|aac|aiff?)$/i.test(name || "")) return "audio";
  if (/^video\//.test(mime || "") || /\.(mp4|mov|webm|m4v|mkv)$/i.test(name || "")) return "video";
  return "other";
}

export function mediaRefNormalize(m) {
  if (!m || typeof m !== "object") return null;
  const o = { id: String(m.id || m.hash || ""), name: String(m.name || "media"), hash: String(m.hash || "") };
  if (!o.id) return null;
  o.mime = String(m.mime || "");
  o.bytes = num(m.bytes, 0);
  o.kind = ["video", "image", "audio", "other"].indexOf(m.kind) >= 0 ? m.kind : mediaKindOf(o.name, o.mime);
  if (m.animated) o.animated = true;
  return o;
}

export function isPatch(o) {
  return !!o && typeof o === "object" && (o.app === "bendr" || !!o.chan || !!o.bases);
}

export function patchMedia(p) {
  const refs = (Array.isArray(p && p.media) ? p.media : []).map(mediaRefNormalize).filter(Boolean);
  const used = new Set();
  for (const s of (p && p.perfSources) || []) if (s && s.kind === "file" && s.media) used.add(s.media);
  if (p && p.srcFile) for (const ch in p.srcFile) { const s = p.srcFile[ch]; if (s && s.media) used.add(s.media); }
  if (p && p.perfAudio && p.perfAudio.media) used.add(p.perfAudio.media);
  return { refs, used: Array.from(used) };
}

export function describePatch(p) {
  const take = takeNormalize(p && p.perfTake);
  const keys = takeKeys(take);
  const m = patchMedia(p);
  return {
    app: p && p.app, v: p && p.v, perfV: takeVersion(p),
    frames: take.length, seconds: takeLength(take, p && p.perfLen), keys: Object.keys(keys).length,
    sources: ((p && p.perfSources) || []).length, marks: ((p && p.perfMarks) || []).length,
    media: m.refs.length, audio: !!(p && p.perfAudio),
    grade: !!(p && p.master && Object.keys(p.master).some((k) => k.indexOf("grade") === 0)) || !!(p && p.gradePalette && p.gradePalette.length),
    guard: !!(p && p.frameGuard && p.frameGuard.mode && p.frameGuard.mode !== "free"),
    ext: p && p.ext ? Object.keys(p.ext) : [],
  };
}
