#!/usr/bin/env node
/**
 * BENDR Build Script (esbuild)
 *
 * Emits:
 *  - bendr-interchange.mjs  (pure standalone ESM from src/interchange/index.js)
 *  - dist/params_schema.json (machine-readable parameter & discrete switch schema)
 *  - index.html             (self-contained single-file classic IIFE app)
 *
 * Flags:
 *  --interchange-only  Build only bendr-interchange.mjs
 *  --schema-only       Build only dist/params_schema.json
 *  --watch             Rebuild incrementally on file save
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

async function buildInterchange() {
  await esbuild.build({
    entryPoints: [path.join(ROOT, "src/interchange/index.js")],
    bundle: true,
    format: "esm",
    target: "es2022",
    banner: { js: "/* BENDR interchange module, built from src/interchange/ by scripts/build.mjs. MIT. */" },
    outfile: path.join(ROOT, "bendr-interchange.mjs"),
  });
  const bytes = fs.statSync(path.join(ROOT, "bendr-interchange.mjs")).size;
  console.log(`built bendr-interchange.mjs (${bytes} bytes)`);
}

async function buildSchema() {
  const paramsUrl = new URL("../src/core/params.js?t=" + Date.now(), import.meta.url);
  const discreteUrl = new URL("../src/core/discrete.js?t=" + Date.now(), import.meta.url);
  const presetsUrl = new URL("../src/presets/builtins.js?t=" + Date.now(), import.meta.url);
  const { buildParamsSchema } = await import(paramsUrl);
  const { CLI_DISCRETE_SPECS, DISCRETE_SWITCHES } = await import(discreteUrl);
  const { PRESETS } = await import(presetsUrl);
  const presets = PRESETS.map((p, index) => ({ index, name: p[0] }));
  const schema = buildParamsSchema({ discrete: DISCRETE_SWITCHES, cliDiscrete: CLI_DISCRETE_SPECS, presets });
  const distDir = path.join(ROOT, "dist");
  fs.mkdirSync(distDir, { recursive: true });
  const outPath = path.join(distDir, "params_schema.json");
  fs.writeFileSync(outPath, JSON.stringify(schema, null, 2) + "\n", "utf8");
  console.log(`built dist/params_schema.json (${schema.params.length} params, ${Object.keys(schema.discrete).length} switches, ${presets.length} presets)`);
}

async function buildApp() {
  const tplPath = path.join(ROOT, "src/shell/template.html");
  const tpl = fs.readFileSync(tplPath, "utf8");
  for (const marker of ["<!-- BENDR:CSS -->", "<!-- BENDR:MUXER -->", "<!-- BENDR:APP -->"]) {
    if (!tpl.includes(marker)) throw new Error(`build: missing ${marker} in src/shell/template.html`);
  }

  const cssRes = await esbuild.build({
    entryPoints: [path.join(ROOT, "src/shell/styles/index.css")],
    bundle: true,
    write: false,
    loader: { ".css": "css" },
  });
  const cssText = cssRes.outputFiles[0].text;

  const jsRes = await esbuild.build({
    entryPoints: [path.join(ROOT, "src/main.js")],
    bundle: true,
    write: false,
    format: "iife",
    target: "es2022",
    loader: { ".glsl": "text" },
  });
  const jsText = jsRes.outputFiles[0].text;

  if (/<\/style/i.test(cssText)) throw new Error("build: bundled CSS contains closing </style> tag");
  if (/<\/script/i.test(jsText)) throw new Error("build: bundled JS contains closing </script> tag");

  // Syntax check emitted bundle via node --check
  const tmpCheck = path.join(os.tmpdir(), `bendr-build-check-${process.pid}.js`);
  fs.writeFileSync(tmpCheck, jsText, "utf8");
  try {
    execFileSync(process.execPath, ["--check", tmpCheck], { stdio: "pipe" });
  } finally {
    try { fs.unlinkSync(tmpCheck); } catch (_) {}
  }

  const m = jsText.match(/BENDR_VERSION\s*=\s*"([^"]+)"/);
  const version = m ? m[1] : "MISSING";
  if (version === "MISSING") throw new Error("build: no BENDR_VERSION found in bundle");

  const muxer = fs.readFileSync(path.join(ROOT, "src/vendor/mp4-muxer.min.js"), "utf8");
  const html = tpl
    .replace("<!-- BENDR:CSS -->", () => `<style>\n${cssText}\n</style>`)
    .replace(
      "<!-- BENDR:MUXER -->",
      () => `<script>/* mp4-muxer v5 (c) Vanilagy, MIT license — inlined for offline use */\n${muxer}\n</script>`
    )
    .replace("<!-- BENDR:APP -->", () => `<script>\n${jsText}\n</script>`);

  const outPath = path.join(ROOT, "index.html");
  fs.writeFileSync(outPath, html, "utf8");

  const raw = Buffer.from(html, "utf8");
  const gz = zlib.gzipSync(raw, { level: 9 }).length;
  const sha = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 12);
  console.log(`built ${version}  ${raw.length} bytes (${gz} gzipped, ${(raw.length / gz).toFixed(1)}:1)  sha ${sha}  syntax ok`);
}

async function run() {
  const args = new Set(process.argv.slice(2));
  if (args.has("--interchange-only")) {
    await buildInterchange();
    return;
  }
  if (args.has("--schema-only")) {
    await buildSchema();
    return;
  }
  await buildInterchange();
  await buildSchema();
  await buildApp();
}

if (process.argv.includes("--watch")) {
  await run();
  let timer = null;
  const trigger = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      run().catch((e) => console.error("[watch] build failed:", e.message));
    }, 60);
  };
  fs.watch(path.join(ROOT, "src"), { recursive: true }, trigger);
  console.log("watching src/ ...");
} else {
  await run();
}
