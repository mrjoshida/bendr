/* Deterministic sidecar provenance writer & fail-closed verifier (`bendr_render_prov_v1`).
   Omits wall-clock timestamps and transient paths so identical runs yield byte-identical JSON digests. */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

export const PROVENANCE_VERSION = "bendr_render_prov_v1";

const _commitCache = new Map();

/** Deterministic canonical JSON serializer with lexicographically sorted keys. */
export function canonicalSort(val) {
  if (Array.isArray(val)) return val.map(canonicalSort);
  if (val && typeof val === "object") {
    const out = {};
    for (const k of Object.keys(val).sort()) {
      if (val[k] !== undefined) out[k] = canonicalSort(val[k]);
    }
    return out;
  }
  return val;
}

export function canonicalStringify(val) {
  return JSON.stringify(canonicalSort(val), null, 2) + "\n";
}

export function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function canonicalObjectSha256(val) {
  return sha256Buffer(Buffer.from(canonicalStringify(val), "utf8"));
}

export function sha256File(filePath) {
  const fd = fs.openSync(filePath, "r");
  const h = crypto.createHash("sha256");
  const buf = Buffer.allocUnsafe(1 << 20);
  try {
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest("hex");
}

export function getBendrCommit(repoRoot) {
  const root = path.resolve(repoRoot);
  const gitPath = path.join(root, ".git");
  const pinPath = path.join(root, "PIN.json");
  if (!fs.existsSync(gitPath) && fs.existsSync(pinPath)) {
    try {
      const pin = JSON.parse(fs.readFileSync(pinPath, "utf8"));
      if (pin && typeof pin.commit === "string" && pin.commit.trim()) {
        return { commit: pin.commit.trim(), dirty: false };
      }
    } catch (_) {}
  }
  let commit = "unknown";
  let dirty = false;
  if (_commitCache.has(root)) commit = _commitCache.get(root);
  else {
    try {
      commit = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() || "unknown";
    } catch (_) {}
    _commitCache.set(root, commit);
  }
  try {
    const st = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    dirty = st.length > 0;
  } catch (_) {}
  return { commit, dirty };
}

export function getParamsSchemaSha256(repoRoot) {
  const schemaPath = path.join(path.resolve(repoRoot), "dist/params_schema.json");
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`Missing dist/params_schema.json at ${schemaPath}`);
  }
  return sha256File(schemaPath);
}

/** Hash all matching frame files in a directory deterministically (relative filenames sorted). */
export function hashDirectoryFrames(dirPath, filterRe = /\.(png|exr)$/i) {
  const absDir = path.resolve(dirPath);
  if (!fs.existsSync(absDir)) {
    throw new Error(`Output directory not found for provenance: ${dirPath}`);
  }
  const names = fs.readdirSync(absDir)
    .filter((f) => filterRe.test(f))
    .sort();
  if (!names.length) {
    throw new Error(`Output directory has no matching frame files: ${dirPath}`);
  }
  const files = {};
  const manifestHash = crypto.createHash("sha256");
  for (const name of names) {
    const sha = sha256File(path.join(absDir, name));
    files[name] = sha;
    manifestHash.update(`${name}:${sha}\n`);
  }
  return {
    count: names.length,
    manifest_sha256: manifestHash.digest("hex"),
    files,
  };
}

/** Convert printf sequence pattern (e.g. `shot_%04d.png`) into a filename RegExp. */
export function sequencePatternToRegex(patternPath) {
  const base = path.basename(patternPath);
  const esc = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const reStr = esc.replace(/%0?\d*d/g, "\\d+");
  return new RegExp(`^${reStr}$`);
}

/** Compute default sidecar provenance.json path beside the primary render output. */
export function defaultProvenancePath(outputs = {}) {
  if (outputs.exrDir) return path.join(path.resolve(outputs.exrDir), "provenance.json");
  if (outputs.framesDir) return path.join(path.resolve(outputs.framesDir), "provenance.json");
  const primaryFile = outputs.mp4 || outputs.prores || outputs.png || outputs.contactSheet;
  if (primaryFile) return `${path.resolve(primaryFile)}.provenance.json`;
  return null;
}

/**
 * Build a deterministic, path-normalized provenance payload.
 * Never embeds wall-clock timestamps, elapsed timings, or transient output directories.
 */
export function buildRenderProvenance({
  repoRoot,
  version,
  workingSpace,
  float16,
  seed,
  width,
  height,
  fps,
  duration,
  frames,
  preset = null,
  hdrBoost = 0,
  shutter = null,
  timing = null,
  config = null,
  inputFiles = {},
  outputTargets = {},
} = {}) {
  const inputs_sha256 = {};
  for (const [label, filePath] of Object.entries(inputFiles || {})) {
    if (!filePath) continue;
    if (typeof filePath === "string") {
      const abs = path.resolve(filePath);
      if (/%0?\d*d/.test(path.basename(abs))) {
        const dir = path.dirname(abs);
        if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
          const hashed = hashDirectoryFrames(dir, sequencePatternToRegex(abs));
          inputs_sha256[label] = {
            kind: "sequence",
            pattern: path.basename(abs),
            ...hashed,
          };
        }
      } else if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        inputs_sha256[label] = {
          file: path.basename(abs),
          sha256: sha256File(abs),
        };
      }
    }
  }

  const outputs_sha256 = {};
  for (const [label, targetPath] of Object.entries(outputTargets || {})) {
    if (!targetPath) continue;
    const abs = path.resolve(targetPath);
    if (label === "framesDir" || label === "exrDir") {
      const extRe = label === "exrDir" ? /\.exr$/i : /\.png$/i;
      outputs_sha256[label] = hashDirectoryFrames(abs, extRe);
    } else if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      outputs_sha256[label] = {
        file: path.basename(abs),
        bytes: fs.statSync(abs).size,
        sha256: sha256File(abs),
      };
    }
  }

  const gitInfo = getBendrCommit(repoRoot);
  const indexHtmlPath = path.join(path.resolve(repoRoot), "index.html");
  const payload = {
    version: PROVENANCE_VERSION,
    bendr_version: version,
    bendr_commit: gitInfo.commit,
    bendr_dirty: gitInfo.dirty,
    index_html_sha256: fs.existsSync(indexHtmlPath) ? sha256File(indexHtmlPath) : null,
    params_schema_sha256: getParamsSchemaSha256(repoRoot),
    workingSpace,
    float16: Boolean(float16),
    seed: seed ?? null,
    width,
    height,
    fps,
    duration,
    frames,
    preset,
    hdrBoost,
    shutter: shutter ? canonicalSort(shutter) : null,
    timing: timing ? canonicalSort(timing) : null,
    config_sha256: config ? canonicalObjectSha256(config) : null,
    config: config ? canonicalSort(config) : null,
    inputs_sha256,
    outputs_sha256,
  };
  return canonicalSort(payload);
}

/** Atomically write deterministic provenance JSON and return { path, sha256 }. */
export function writeRenderProvenance(outPath, payload) {
  const absOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const text = canonicalStringify(payload);
  const tmp = path.join(path.dirname(absOut), `.${path.basename(absOut)}.tmp.${process.pid}`);
  try {
    fs.writeFileSync(tmp, text, "utf8");
    fs.renameSync(tmp, absOut);
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
  }
  return {
    path: absOut,
    sha256: sha256Buffer(Buffer.from(text, "utf8")),
  };
}

/**
 * Fail-closed verifier for sidecar `provenance.json`.
 * Throws Error on missing/corrupt provenance, schema mismatch, or missing/tampered output artifacts.
 */
export function verifyRenderProvenance(provPath, { repoRoot, outputTargets = null, checkSchema = true } = {}) {
  const absProv = path.resolve(provPath);
  if (!fs.existsSync(absProv)) {
    throw new Error(`Missing provenance file: ${absProv}`);
  }
  let prov;
  try {
    prov = JSON.parse(fs.readFileSync(absProv, "utf8"));
  } catch (err) {
    throw new Error(`Corrupt provenance JSON ${absProv}: ${err.message}`);
  }
  if (!prov || prov.version !== PROVENANCE_VERSION) {
    throw new Error(`Unsupported provenance version in ${absProv}: ${prov && prov.version}`);
  }
  if (checkSchema && repoRoot) {
    const liveSchemaSha = getParamsSchemaSha256(repoRoot);
    if (prov.params_schema_sha256 !== liveSchemaSha) {
      throw new Error(
        `Provenance params_schema_sha256 mismatch: recorded=${prov.params_schema_sha256}, live=${liveSchemaSha}`
      );
    }
  }

  const provDir = path.dirname(absProv);
  const recOut = prov.outputs_sha256 || {};
  const recKeys = Object.keys(recOut);
  if (!recKeys.length) {
    throw new Error(`Provenance contains no recorded outputs: ${absProv}`);
  }
  if (outputTargets && typeof outputTargets === "object") {
    for (const [k, v] of Object.entries(outputTargets)) {
      if (v && !(k in recOut)) {
        throw new Error(`Provenance missing expected output entry "${k}"`);
      }
    }
  }

  for (const [label, entry] of Object.entries(recOut)) {
    if (label === "framesDir" || label === "exrDir") {
      const targetDir = (outputTargets && outputTargets[label])
        ? path.resolve(outputTargets[label])
        : provDir;
      const expectedFiles = (entry && entry.files) || {};
      const names = Object.keys(expectedFiles).sort();
      if (!names.length || names.length !== Number(entry.count)) {
        throw new Error(`Provenance ${label} count mismatch: expected ${entry && entry.count}, keys=${names.length}`);
      }
      if (typeof prov.frames === "number" && prov.frames > 0 && names.length !== prov.frames) {
        throw new Error(`Provenance ${label} count ${names.length} != expected frames=${prov.frames}`);
      }
      const extRe = label === "exrDir" ? /\.exr$/i : /\.png$/i;
      const actualDiskNames = fs.readdirSync(targetDir).filter((f) => extRe.test(f)).sort();
      if (actualDiskNames.length !== names.length) {
        throw new Error(`Provenance ${label} directory count mismatch in ${targetDir}: expected ${names.length}, found ${actualDiskNames.length}`);
      }
      const manifestHash = crypto.createHash("sha256");
      for (const fname of names) {
        const fp = path.join(targetDir, fname);
        if (!fs.existsSync(fp)) {
          throw new Error(`Provenance missing output frame: ${fp}`);
        }
        const got = sha256File(fp);
        if (got !== expectedFiles[fname]) {
          throw new Error(`Provenance SHA-256 mismatch on ${fp}: got ${got}, expected ${expectedFiles[fname]}`);
        }
        manifestHash.update(`${fname}:${got}\n`);
      }
      const gotManifest = manifestHash.digest("hex");
      if (gotManifest !== entry.manifest_sha256) {
        throw new Error(`Provenance ${label} manifest_sha256 mismatch: got ${gotManifest}, expected ${entry.manifest_sha256}`);
      }
    } else if (entry && entry.sha256) {
      let targetFile = outputTargets && outputTargets[label] ? path.resolve(outputTargets[label]) : null;
      if (!targetFile) {
        targetFile = absProv.endsWith(".provenance.json") && entry.file === path.basename(absProv.slice(0, -".provenance.json".length))
          ? absProv.slice(0, -".provenance.json".length)
          : path.join(provDir, entry.file);
      }
      if (!fs.existsSync(targetFile)) {
        throw new Error(`Provenance missing output file (${label}): ${targetFile}`);
      }
      const got = sha256File(targetFile);
      if (got !== entry.sha256) {
        throw new Error(`Provenance SHA-256 mismatch on ${targetFile}: got ${got}, expected ${entry.sha256}`);
      }
    } else {
      throw new Error(`Invalid provenance output entry for "${label}"`);
    }
  }
  return prov;
}
