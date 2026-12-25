# BENDR Upstream Reconciliation & Modular ESM Refactor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merge `upstream/main` (`v39.0`) + `f9def68` into our BENDR fork, lock deterministic golden renders, and refactor the concatenated `src/p1..p45` monolith into clean ESM + raw `.glsl` + modular CSS built with `esbuild` at zero pixel drift.

**Architecture:** Phase 1 performs a Git 3-way merge of `upstream/main` (`9d7315a`) and cherry-picks `f9def68` while both repos share the `src/p*` layout, cleans root clutter, and locks 7 deterministic reference PNGs. Phase 2 extracts every subsystem into side-effect-free ES modules and raw `.glsl` shaders driven by a single centralized `state` store (`src/core/state.js`) and switch registry (`src/core/discrete.js`, eliminating `eval()`), bundled by `scripts/build.mjs` (`esbuild`) into a single-file classic IIFE `index.html`, standalone `bendr-interchange.mjs`, and `dist/params_schema.json`.

**Tech Stack:** Node 22 (`/opt/homebrew/opt/node@22/bin`), `esbuild`, native `node:test`, Playwright Chromium (SwiftShader), WebGL2 / GLSL ES 3.00, WebCodecs + `mp4-muxer`.

**Spec:** [2026-12-25-bendr-refactor-design.md](file:///Users/joshcaldwell/dev/bendr/docs/superpowers/specs/2026-12-25-bendr-refactor-design.md)

## Global Constraints
- Run all `node`/`npm` commands with `PATH="/opt/homebrew/opt/node@22/bin:$PATH"` (system Node 26 fails on `libsimdjson.34.dylib`).
- `index.html` MUST inline BENDR as a classic synchronous IIFE `<script>` (never `<script type="module">`) directly before `</body>` so `bendr-desktop/build.js` injections (`bridge.js`, `desktop-ui.js`) execute synchronously after BENDR init.
- Preserve exact external contracts: `window.onMidi`, `window.__getOutputStream`, `window.__tick`, `window.__bendr` (all 18 methods), `window.BENDR_API` (v1), `window.BENDR_INTERCHANGE`, `#btnPop`, `#fileIn`, `#audioFileIn`, CSS variables `--panel2`/`--line`/`--dim`/`--txt`/`--font`/`--red`, `scripts/bendr-render.js` path, `bendr-interchange.mjs`, and `.bendr.json` patch v5 / take v2 compatibility.
- Zero `eval()` in `src/`; zero DOM/WebGL side effects at module import time.
- Zero behavioral regression: Phase 2 must pass `tests/golden_parity.test.mjs` with `max_abs_diff === 0` per RGBA channel across all 7 golden PNGs.
- Use `PLAYWRIGHT_PATH=/Users/joshcaldwell/dev/lof/node_modules/playwright` (or local `node_modules/playwright` if installed) when running browser tests.

## Review Focus
1. **`bendr-desktop` synchronous injection order:** `bridge.js` expects `window.onMidi`, `window.__tick`, `window.__getOutputStream`, and `#btnPop` to exist synchronously when a `<script>` injected before `</body>` executes -> pinned by desktop bridge contract test in Task 13.
2. **`OUTPUT_MODE` (`#output` pop-out window with `window.opener`):** Must short-circuit before WebGL2/UI allocation and attach `<video>` to `window.opener.__getOutputStream()` cleanly -> pinned in Task 12 (`tests/app.test.mjs`).
3. **Legacy patch migration without `eval()`:** Pre-v39 / pre-melt patches (missing `meltMode`, legacy `mixMode` indices, arbitrary `ext` app data) must restore cleanly with `meltMode* = 0` and `ext` preserved verbatim -> pinned in Task 9 (`tests/schema.test.mjs`).
4. **CLI discrete & channel-prefixed validation parity:** `cli/bendr-render.js` importing `src/core/discrete.js` must reject invalid discrete values and invalid `CH:` prefixes synchronously before rendering, matching `window.__bendr.validateAutomate` -> pinned in Task 11 (`tests/schema.test.mjs`).
5. **WebGL shader compile filename diagnostics & missing-WebGL2 fallback:** A failing shader reports its `.glsl` filename without crashing init, and missing WebGL2 renders the fallback banner cleanly -> pinned in Task 6 & Task 12 (`tests/app.test.mjs`).

---

## Phase 1: Upstream Merge, Repo Cleanup & Golden Baseline

### Task 1: Merge `upstream/main` (`v39.0`), Cherry-Pick `f9def68`, and Clean Repo Clutter

**Files:**
- Merge into: `build.py`, `src/p1_shell.html`, `src/p20_shaders.js`, `src/p21_params.js`, `src/p22_help.js`, `src/p23_gl.js`, `src/p3_mod_ui.js`, `src/p40_presets.js`, `src/p41_sources.js`, `src/p42_capture.js`, `src/p43_render.js`, `src/p44_offline.js`
- Add from upstream: `src/p19_interchange.js`, `src/p43g_grade.js`, `src/p45_api.js`, `bendr-interchange.mjs`, `docs/API.md`, `tests/interchange.test.mjs`, `tests/app.test.mjs`, `tests/fixtures/still.png`, `.github/workflows/test.yml`
- Delete clutter: `bendr-v17.html`..`bendr-v26.html`, `vercheck.js`, `out-test/`, `test/e2e-example.js` (upstream merge already removes `src/p2_engine.js` and `src/p4_io_main.js`)

**Interfaces:**
- Produces: Unified `v39.0` + fork `p*` codebase with film grain (`grainModel`, `grainSize`, `grainChroma`, `grainStage`), `mixAlphaLaw`, MIDI Auto-Map (`toggleAutoMap`), multi-channel headless `window.__bendr`, `BENDR_API`, `BENDR_INTERCHANGE`, `GRADE`, `FRAME GUARD`, and modulatable TEXT numeric parameters (`f9def68`).

- [ ] **Step 1: Merge `upstream/main` into `refactor/esm-architecture` and inspect conflicts**

Run:
```bash
git merge --no-commit --no-ff upstream/main || true
git status -s
```
Expected: Clean auto-merge on all files except `build.py`, `index.html`, `src/p3_mod_ui.js`, and `src/p44_offline.js`.

- [ ] **Step 2: Resolve conflicts cleanly**
  - `build.py`: Keep upstream `PARTS` (including `p19_interchange.js`, `p43g_grade.js`, `p45_api.js`), upstream `bendr-interchange.mjs` emission, and `SIZE_BUDGET = 1_100_000`.
  - `src/p3_mod_ui.js`: Keep both upstream `v38.3`–`v39.0` UI/ROLL/GRADE/GUARD changes and fork MIDI Auto-Map (`autoMap*`, `toggleAutoMap`, `onMidi` auto-assign hook).
  - `src/p44_offline.js`: Keep both upstream take-render (`seed`, `preroll`, `returnBlob`, `onFrame`), `apiInit()`, and fork headless multi-channel `offlineRender` (`curves`, `strict`, `audioChan`, `DISCRETE_MIX`, `validateAutomateMap`) plus `window.__bendr`. Ensure `offlineRender` handles both upstream `BENDR_API.render(opts)` calls and `window.__bendr.offlineRender(opts)` calls cleanly.
  - Rebuild `index.html` and `bendr-interchange.mjs` via `python3 build.py` (resolving `index.html` conflict from source).

- [ ] **Step 3: Verify Phase 1 merge builds and passes upstream tests**

Run:
```bash
python3 build.py
PATH="/opt/homebrew/opt/node@22/bin:$PATH" NODE_PATH="/Users/joshcaldwell/dev/lof/node_modules" node --test tests/interchange.test.mjs tests/app.test.mjs
```
Expected: `build.py` exits 0 (`syntax ok`), all tests in `interchange.test.mjs` and `app.test.mjs` pass (zero skipped!).

- [ ] **Step 4: Commit the upstream merge**

```bash
git add -A
git reset -- docs/BENDR_STANDALONE_HANDOFF.md
git commit -m "merge: reconcile upstream/main (v39.0) with fork grain, MIDI auto-map, and headless CLI"
```

- [ ] **Step 5: Cherry-pick `f9def68` (modulatable TEXT numeric controls) and verify**

Run:
```bash
git cherry-pick --no-commit f9def68 || true
```
Resolve any conflict in `index.html` by running `python3 build.py`, verify `tests/app.test.mjs` passes, then commit:
```bash
python3 build.py
PATH="/opt/homebrew/opt/node@22/bin:$PATH" NODE_PATH="/Users/joshcaldwell/dev/lof/node_modules" node --test tests/interchange.test.mjs tests/app.test.mjs
git add -A && git reset -- docs/BENDR_STANDALONE_HANDOFF.md
git commit -m "feat: cherry-pick modulatable TEXT/SHAPES numeric controls (upstream f9def68)"
```

- [ ] **Step 6: Remove legacy repo clutter and commit**

```bash
git rm -f bendr-v17.html bendr-v18.html bendr-v20.html bendr-v22.html bendr-v24.html bendr-v26.html vercheck.js test/e2e-example.js
git rm -rf out-test
git commit -m "chore: remove legacy HTML snapshots, vercheck, scratch MP4s, and obsolete e2e script"
```

---

### Task 2: Capture Deterministic Phase 1 Golden Reference Renders & Parity Test Harness

**Files:**
- Create: `tests/capture_golden.mjs`
- Create: `tests/golden_parity.test.mjs`
- Generate & Commit: `tests/golden/manifest.json` and `tests/golden/01_grain_clean.png` .. `tests/golden/07_automate.png`

**Interfaces:**
- Produces: Locked golden PNG suite (`tests/golden/`) and `tests/golden_parity.test.mjs` asserting `max_abs_diff === 0` per RGBA pixel against `tests/golden/*.png` (using raw canvas pixel comparison via Chromium `ImageData` so PNG compression differences cannot cause false negatives, while storing exact RGBA PNG files).

- [ ] **Step 1: Define the 7 deterministic golden scenes in `tests/capture_golden.mjs`**
  Each scene opens `file://<repo>/index.html` with `window.requestAnimationFrame = () => 0`, fixed canvas size (`320x240` for fast SwiftShader execution), deterministic source (`pattern` / `synth` / `text` — zero `Math.random()` in scene content), steps a fixed number of frames via `window.__bendr.renderAt(t, 1/30)`, and captures raw PNG via `window.__bendr.grabPNG()`:
  1. `01_grain_clean.png`: Pattern source on A + opt-in film grain (`grainModel=1`, `grain=0.45`, `grainSize=0.5`, `grainChroma=0.35`, `grainStage=0`).
  2. `02_multichan_mix.png`: 4 channels (`A=pattern`, `B=synth`, `C=text`, `D=pattern`), `mixTopo=1` (LAYERS) with mixed `layBlend1..4` and `layOp1..4`.
  3. `03_feedback.png`: Pattern source + `fbAmt=0.72`, `fbZoom=0.04`, `fbRot=0.08`, 8 stepped frames.
  4. `04_scan.png`: Pattern source + `scanAmt=0.8`, `scanLines=0.5`, `scanDisp=0.6`, 4 stepped frames.
  5. `05_flow.png`: Pattern source + `flowAmt=0.75`, `flowSwirl=0.5`, 6 stepped frames.
  6. `06_grade_guard.png`: Pattern source + `gradeMix=0.8`, `gradeExposure=0.4`, `gradeSat=1.4`, `gradePal=0.5` with custom 4-color palette + `FRAME GUARD` set to `protected` with `srcRot=0.25`.
  7. `07_automate.png`: End-to-end invocation of `scripts/bendr-render.js` with `--source pattern --width 320 --height 240 --fps 24 --duration 1 --warmup 4 --automate <temp curves json> --png tests/golden/07_automate.png`.

- [ ] **Step 2: Run `tests/capture_golden.mjs` to generate `tests/golden/*.png` and `tests/golden/manifest.json`**

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" PLAYWRIGHT_PATH="/Users/joshcaldwell/dev/lof/node_modules/playwright" NODE_PATH="/Users/joshcaldwell/dev/lof/node_modules" node tests/capture_golden.mjs
```
Expected: All 7 PNGs written under `tests/golden/`, non-empty, `manifest.json` records dimensions and SHA-256 hashes.

- [ ] **Step 3: Write `tests/golden_parity.test.mjs`**
  Imports the shared scene runner from `tests/capture_golden.mjs`, renders each scene in memory, decodes both golden PNG and newly rendered PNG to RGBA pixel arrays inside Chromium's `<canvas>` `getImageData()`, and asserts:
  - Identical `width` and `height`
  - `maxAbsDiff === 0` across all RGBA channels (printing diff summary on failure)
  - Zero `pageerror` or console errors.

- [ ] **Step 4: Run `tests/golden_parity.test.mjs` against Phase 1 `index.html` to verify baseline determinism**

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" PLAYWRIGHT_PATH="/Users/joshcaldwell/dev/lof/node_modules/playwright" NODE_PATH="/Users/joshcaldwell/dev/lof/node_modules" node --test tests/golden_parity.test.mjs
```
Expected: PASS (7/7 scenes, `max_abs_diff === 0`). If any scene uses non-deterministic `Math.random()` in a shader/CPU path, pin its seed or parameter before proceeding so the baseline is 100% deterministic.

- [ ] **Step 5: Commit golden baseline**

```bash
git add tests/capture_golden.mjs tests/golden_parity.test.mjs tests/golden/
git commit -m "test: capture deterministic Phase 1 golden renders and parity harness"
```

---

## Phase 2: Modular ESM + `.glsl` Restructure

### Task 3: Initialize `package.json`, `esbuild`, `scripts/build.mjs`, and Extract `src/interchange/`

**Files:**
- Create: `package.json`
- Create: `scripts/build.mjs`
- Create: `src/interchange/grade_math.js`
- Create: `src/interchange/guard_math.js`
- Create: `src/interchange/take.js`
- Create: `src/interchange/media_hash.js`
- Create: `src/interchange/index.js`
- Modify: `.gitignore` (ensure `node_modules/` is ignored)

**Interfaces:**
- Produces:
  - `src/interchange/index.js`: exports `default BENDR_INTERCHANGE` and named `BENDR_INTERCHANGE` with 100% API parity with `src/p19_interchange.js`.
  - `scripts/build.mjs`: CLI supporting `--interchange-only`, `--schema-only`, `--watch`, and full build (in Tasks 3–11, `--interchange-only` / `--schema-only` let us verify generated outputs while `index.html` stays on `p*` until Task 12 switches full build on).

- [ ] **Step 1: Create `package.json` and install `esbuild`**
  Set `"type": "module"`, `"scripts": { "build": "node scripts/build.mjs", "watch": "node scripts/build.mjs --watch", "test": "node --test tests/interchange.test.mjs tests/schema.test.mjs tests/app.test.mjs tests/golden_parity.test.mjs" }`. Install `esbuild` as a `devDependency` using Node 22 npm (`PATH="/opt/homebrew/opt/node@22/bin:$PATH" npm install -D esbuild`).

- [ ] **Step 2: Split `src/p19_interchange.js` into pure ES modules under `src/interchange/`**
  - `grade_math.js`: `GRADE_NEUTRAL`, `DEFAULT_RESTRICT`, `gradeUniforms`, color/palette math
  - `guard_math.js`: `GUARD_MODES`, `GUARD_EDGES`, `guardDefault`, `guardApply`, `guardNormalize`
  - `take.js`: take v2 format helpers, key classification, normalization
  - `media_hash.js`: SHA-256 full/slice hashing & media ref helpers
  - `index.js`: re-assembles and exports `BENDR_INTERCHANGE` (default + named) matching every key and constant of `src/p19_interchange.js`.

- [ ] **Step 3: Write initial `scripts/build.mjs` to bundle `src/interchange/index.js` -> `bendr-interchange.mjs`**
  Uses `esbuild.build({ entryPoints: ["src/interchange/index.js"], bundle: true, format: "esm", outfile: "bendr-interchange.mjs" })`.

- [ ] **Step 4: Run `scripts/build.mjs --interchange-only` and verify `tests/interchange.test.mjs` passes**

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" node scripts/build.mjs --interchange-only
PATH="/opt/homebrew/opt/node@22/bin:$PATH" node --test tests/interchange.test.mjs
```
Expected: `bendr-interchange.mjs` builds cleanly; all tests in `tests/interchange.test.mjs` PASS.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json .gitignore scripts/build.mjs src/interchange/ bendr-interchange.mjs
git commit -m "refactor: add esbuild toolchain and extract pure src/interchange modules"
```

---

### Task 4: Extract `src/core/` (`version`, `params`, `discrete`, `help`, `state`) & `dist/params_schema.json`

**Files:**
- Create: `src/core/version.js`
- Create: `src/core/params.js`
- Create: `src/core/discrete.js`
- Create: `src/core/help.js`
- Create: `src/core/state.js`
- Modify: `scripts/build.mjs` (emit `dist/params_schema.json`)
- Create: `tests/schema.test.mjs`

**Interfaces:**
- Produces:
  - `src/core/version.js`: `export const BENDR_VERSION`
  - `src/core/params.js`: `SECTIONS`, `ZONES`, `MASTER_SECS`, `CHANNELS`, `BUSPAIR`, `PDEF`, `P`, `PLIST`, `CLIST`, `MLIST`, `buildParamsSchema()`
  - `src/core/discrete.js`: `DISCRETE_SWITCHES`, `CLI_DISCRETE_SPECS`, `MELTMODES`, `TOPOLOGIES`, `LAYKEYS`, `MIXMODES`, `MIXBLENDS`, `MIXKEYS`, `CHAIN_STAGES`, `parseDiscreteValue(key, rawVal, fromCliString)`, `defaultSwitches()`
  - `src/core/help.js`: `PHELP`, `SECHELP`
  - `src/core/state.js`: `state`, `createInitialState()`, `getBase(id, ch)`, `setBase(id, v, ch)`, `getCur(id, ch)`, `bumpParams()`, `paramsRevision()`, `copyChannel(from, to, mode)`, `swapChannels(a, b)`, `resetSwitchDefaults()`

- [ ] **Step 1: Write failing unit tests in `tests/schema.test.mjs`**
  Assert:
  - `dist/params_schema.json` parses as JSON and contains `version`, `sections`, `params` (every entry has `id`, `label`, `section`, `scope` in `["channel","master"]`, numeric `min <= default <= max`), and `discrete`.
  - Every key in `CLI_DISCRETE_SPECS` (all 32 discrete mixer/routing keys: `mixTopo`, `mixMode/2/M`, `wipeInv/2/M`, `mixBlend/2/M`, `mixKey/2/M`, `meltMode/2/M`, `busSrc1A..2B`, `laySrc1..4`, `layBlend1..4`, `layKeyMode1..4`) is present in `DISCRETE_SWITCHES` and validates bounds/booleans/channels cleanly.
  - `state.switches` initializes every switch to its exact default without `eval()`.
  - `setBase` clamps to `[min, max]`, respects `linkChans`, and increments `paramsRevision()`.

- [ ] **Step 2: Run `tests/schema.test.mjs` to confirm it fails**

Run: `PATH="/opt/homebrew/opt/node@22/bin:$PATH" node --test tests/schema.test.mjs`
Expected: FAIL (`Cannot find module`).

- [ ] **Step 3: Implement `src/core/{version,params,discrete,help,state}.js` and schema emission in `scripts/build.mjs`**
  Extract exact definitions from `src/p21_params.js` and `src/p22_help.js`. Ensure every single one of the 29+ discrete `let` variables previously restored via `eval()` in `p40_presets.js` is explicitly declared in `DISCRETE_SWITCHES` with its exact default, type, and patch key (including array switches `laySrc`, `layBlend`, `layKeyMode`, `busSrc` and scalar aliases `busSrc1A..2B`, `laySrc1..4`, etc.).

- [ ] **Step 4: Generate `dist/params_schema.json` and run `tests/schema.test.mjs`**

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" node scripts/build.mjs --schema-only
PATH="/opt/homebrew/opt/node@22/bin:$PATH" node --test tests/schema.test.mjs
```
Expected: `dist/params_schema.json` written; `tests/schema.test.mjs` PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/ scripts/build.mjs dist/params_schema.json tests/schema.test.mjs
git commit -m "refactor: extract src/core state, params, help, discrete registry, and schema generation"
```

---

### Task 5: Extract `src/shell/` (HTML Template + Split CSS) & `src/gl/shaders/*.glsl`

**Files:**
- Create: `src/shell/template.html`
- Create: `src/shell/styles/{index,tokens,layout,controls,docks,modals,mobile}.css`
- Create: `src/gl/shaders/*.glsl` (all 25 shader files: `common.glsl`, `key.glsl`, `grain.glsl`, `blend.glsl`, `quad.vert.glsl`, `fb.frag.glsl`, `mix.frag.glsl`, `scan.vert.glsl`, `scan.frag.glsl`, `phos.frag.glsl`, `field.frag.glsl`, `dct.frag.glsl`, `tdisp.frag.glsl`, `sig.frag.glsl`, `col.frag.glsl`, `crt.frag.glsl`, `glitch.frag.glsl`, `flow.frag.glsl`, `lab.frag.glsl`, `gen.frag.glsl`, `multi.frag.glsl`, `copy.frag.glsl`, `layer.frag.glsl`, `tile.frag.glsl`, `grade.frag.glsl`)
- Create: `src/gl/shader_sources.js`
- Modify: `tests/schema.test.mjs` (add shader parity test)

**Interfaces:**
- Produces:
  - `src/gl/shader_sources.js`: exports `{ VS, COMMON, KEYFN, GRAINFN, BLENDFN, FS_FB, FS_MIX, VS_SCAN, FS_SCAN, FS_PHOS, FS_FIELD, FS_DCT, FS_TDISP, FS_SIG, FS_COL, FS_CRT, FS_GLITCH, FS_FLOW, FS_LAB, FS_GEN, FS_MULTI, FS_COPY, FS_LAYER, FS_TILE, FS_GRADE, SHADER_FILES }` where `SHADER_FILES` maps program/shader keys to `.glsl` filenames for compile-error diagnostics.
  - `src/shell/template.html`: contains `<!-- BENDR:CSS -->`, `<!-- BENDR:MUXER -->`, and `<!-- BENDR:APP -->` markers, preserving every DOM ID, class, and `</body>` closing tag from `src/p1_shell.html`.

- [ ] **Step 1: Split `src/p1_shell.html` into `src/shell/template.html` and `src/shell/styles/*.css`**
  Preserve exact CSS rules and cascade order across `tokens.css` -> `layout.css` -> `controls.css` -> `docks.css` -> `modals.css` -> `mobile.css` imported by `index.css`.

- [ ] **Step 2: Extract every shader constant from `src/p20_shaders.js` + `FS_GRADE` from `src/p43g_grade.js` into `src/gl/shaders/*.glsl` and wire `src/gl/shader_sources.js`**
  Preserve exact GLSL source strings (concatenating `COMMON`, `KEYFN`, `GRAINFN`, `BLENDFN` in `shader_sources.js` identically to `p20_shaders.js` and `p43g_grade.js`) so compiled GPU bytecode is 100% identical.

- [ ] **Step 3: Add a build/parity test to `tests/schema.test.mjs` verifying `shader_sources.js` bundles cleanly with `esbuild --loader:.glsl=text`, every exported shader string is non-empty valid GLSL ES 3.00 (`#version 300 es`), and `src/shell/styles/index.css` bundles cleanly**

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" node --test tests/schema.test.mjs
```
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/shell/ src/gl/shaders/ src/gl/shader_sources.js tests/schema.test.mjs
git commit -m "refactor: extract HTML shell, modular CSS, and 25 raw .glsl shader files"
```

---

### Task 6: Extract `src/gl/` WebGL2 Engine (`context`, `targets`, `uniforms`, `sync_model`, `grade_pass`, `renderer`)

**Files:**
- Create: `src/gl/context.js`
- Create: `src/gl/targets.js`
- Create: `src/gl/uniforms.js`
- Create: `src/gl/sync_model.js`
- Create: `src/gl/grade_pass.js`
- Create: `src/gl/renderer.js`

**Interfaces:**
- Consumes: `src/core/{params,discrete,state}.js`, `src/gl/shader_sources.js`, `src/interchange/index.js`, runtime callbacks injected at init (`getSources`, `getAudio`, `getMod`, `getCapture`, `toast`).
- Produces:
  - `context.js`: `initGLContext(canvas, opts)`, `compileShader(gl, type, src, filename)`, `makeProgram(gl, vsSrc, fsSrc, label)`, `getGL()`, `getPrograms()`, `checkPrograms()`
  - `targets.js`: `ASPECTS`, `rasterFor()`, `setProcRes()`, `ensureShared()`, `allocChan(ch)`, `flushBuffers()`, `allocRTs()`, `getTargets()`, `getTextures()`
  - `uniforms.js`: `setParamUniforms(prog, ch)`, `drawQuad(prog)`
  - `sync_model.js`: `updateSyncChannel(ch, dt)`, `updateSyncModel(dt)`, `resetSyncState(ch)`
  - `grade_pass.js`: `guardFor(ch)`, `guardActive()`, `guardEdgeFor(ch)`, `guardApplyParams()`, `gradeAdvance(dt)`, `gradePass(dt)`, `gradeGuardState()`, `setGradePalette(list)`, `setFrameGuard(s)`, `setFrameGuardChannel(ch, s)`, `resetGradeGuard()`, `applyGradeGuardState(st)`, `rollGrade()`
  - `renderer.js`: `initRenderer(deps)`, `sizeCanvas()`, `sizeCanvasIfNeeded()`, `renderChannel(ch, now, dt)`, `renderFrame(now, dt)`, `doTick()`, `startRenderLoop()`, `updateOSD(dt)`, `toggleStill(ch)`, `stillOf(ch)`, `chanHasSource(ch)`, `setThumbSize()`, `getScopesCanvas()`

- [ ] **Step 1: Implement `context.js`, `targets.js`, `uniforms.js` from `src/p23_gl.js`**
  Remove all top-level side effects (no immediate `canvas.getContext("webgl2")` or `setProcRes(1080)` at import time). Include `SHADER_FILES[label]` in shader compile error diagnostics (Review Focus #5). Preserve `powerPreference: "high-performance"`, OOM fallback handling from v38.3, and lazy channel RT allocation.

- [ ] **Step 2: Implement `sync_model.js` and `grade_pass.js` from `src/p43_render.js` (sync section) and `src/p43g_grade.js` (GL/state section; grade/guard dock UI moves to `src/ui/docks.js`)**

- [ ] **Step 3: Implement `renderer.js` from `src/p43_render.js`**
  Preserve exact pass order, feedback/rescan taps, BUSES vs LAYERS topology, `mixAlphaLaw`, deterministic offline film grain uniforms, async hidden-panel thumbnail readback (v38.7), PERFORMANCE MODE stepping (v38.5), OSD canvas, WebGL context-loss/restore, and `doTick()`.

- [ ] **Step 4: Verify `src/gl/` bundles cleanly with zero unresolved imports and add `compileShader` filename diagnostic unit test (mock `gl`) in `tests/schema.test.mjs`**

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" npx esbuild src/gl/renderer.js --bundle --format=esm --loader:.glsl=text --outfile=/dev/null
PATH="/opt/homebrew/opt/node@22/bin:$PATH" node --test tests/schema.test.mjs
```
Expected: Zero esbuild errors; `tests/schema.test.mjs` PASS.

- [ ] **Step 5: Commit**

```bash
git add src/gl/ tests/schema.test.mjs
git commit -m "refactor: extract src/gl WebGL2 engine, targets, sync model, grade pass, and renderer"
```

---

### Task 7: Extract `src/audio/` (`engine`, `stems`, `mod_engine`)

**Files:**
- Create: `src/audio/engine.js`
- Create: `src/audio/stems.js`
- Create: `src/audio/mod_engine.js`

**Interfaces:**
- Consumes: `src/core/{params,state}.js`, `src/gl/grade_pass.js` (`guardApplyParams`).
- Produces:
  - `engine.js`: `audioCfg`, `audioTaps`, `audioState`, `ensureAudioCtx()`, `hookVideoAudio(ch, vid)`, `openMic()`, `loadAudioFile(file)`, `setAudioMode(m)`, `updateAudio(dt)`
  - `stems.js`: `stemsState`, `loadStemFiles(files)`, `updateStems(dt)`, `applyStemState(st)`, `captureStemState()`
  - `mod_engine.js`: `LFOKEYS`, `FIXED_SRC`, `ENV_TRIGS`, `SYNC_DIVS`, `ROUTE_CURVES`, `mods`, `routes`, `lfoOut`, `BENDS`, `bpmState`, `tapTempo()`, `updateMod(dt, now)`, `applyParams()`, `pushModHistory()`, `getModSnapshot()`, `setMorphSnapshot()`

- [ ] **Step 1: Extract audio analysis & taps (`p3_mod_ui.js:527-1014`) into `src/audio/engine.js` and `src/audio/stems.js`**
- [ ] **Step 2: Extract modulation engine (`p3_mod_ui.js:91-525`) into `src/audio/mod_engine.js`**
  Ensure zero top-level DOM queries; bind `#bpmVal` / UI callbacks lazily via `initAudio()` / `initModEngine()`.
- [ ] **Step 3: Verify `src/audio/` bundles cleanly with `esbuild`**

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" npx esbuild src/audio/mod_engine.js src/audio/engine.js src/audio/stems.js --bundle --format=esm --outdir=/tmp/bendr-check-audio && rm -rf /tmp/bendr-check-audio
```
Expected: Exit 0, zero warnings/errors.

- [ ] **Step 4: Commit**

```bash
git add src/audio/
git commit -m "refactor: extract src/audio engine, stems, and modulation engine"
```

---

### Task 8: Extract `src/sources/` (`manager`, `media_bin`, `pattern`, `text`, `glsl_source`, `transport`)

**Files:**
- Create: `src/sources/manager.js`
- Create: `src/sources/media_bin.js`
- Create: `src/sources/pattern.js`
- Create: `src/sources/text.js`
- Create: `src/sources/glsl_source.js`
- Create: `src/sources/transport.js`

**Interfaces:**
- Consumes: `src/core/{params,state}.js`, `src/interchange/index.js`, `src/gl/{context,targets}.js`, `src/audio/engine.js`.
- Produces:
  - `manager.js`: `SRC`, `initSources(deps)`, `sizePatCanvases()`, `srcCaps(ch)`, `handleFile(file, ch)`, `handleImageFile(file, ch)`, `openCam()`, `stopCam()`, `copySource(from, to)`, `swapSources(a, b)`, `setSourceMode(ch, mode, opts)`, `getSourceSpec(ch)`
  - `media_bin.js`: `mediaBin`, `mediaAdd(blob, ref)`, `mediaHas(hashes)`, `mediaList()`, `mediaMissing()`, `mediaRelink()`
  - `pattern.js`: `drawPattern(ch, t)`
  - `text.js`: `FONTS`, `drawTextSource(ch, t)` (with `f9def68` modulatable numeric controls!)
  - `glsl_source.js`: `glslWrap`, `glslCompile`, `glslProgOf(ch)`, `buildGlslDock()`, `syncGlslEditor()`
  - `transport.js`: `initTransport(deps)`, `setSpeed(ch, s)`, `setTransport(ch, mode)`, `transportOf(ch)`, `driveTransport(dt)`, `applyMute()`

- [ ] **Step 1: Split `src/p41_sources.js` (including v39.0 media bin & `f9def68` text params) cleanly across the 6 modules in `src/sources/`**
  Keep `#fileIn`, `#audioFileIn`, `#stemFileIn` programmatic `.click()` and `onchange` wiring intact for `bendr-desktop` and `bendr-render.js`.
- [ ] **Step 2: Verify `src/sources/` bundles cleanly with `esbuild`**

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" npx esbuild src/sources/manager.js --bundle --format=esm --loader:.glsl=text --outfile=/dev/null
```
Expected: Exit 0.

- [ ] **Step 3: Commit**

```bash
git add src/sources/
git commit -m "refactor: extract src/sources manager, media bin, pattern, text, glsl, and transport"
```

---

### Task 9: Extract `src/presets/` (`builtins`, `serializer`, `undo`, `randomize`) & Eliminate `eval()`

**Files:**
- Create: `src/presets/builtins.js`
- Create: `src/presets/serializer.js`
- Create: `src/presets/undo.js`
- Create: `src/presets/randomize.js`
- Modify: `tests/schema.test.mjs` (add legacy patch migration, zero-`eval`, and `ext` preservation tests)

**Interfaces:**
- Consumes: `src/core/{version,params,discrete,state}.js`, `src/gl/grade_pass.js`, `src/audio/{engine,stems,mod_engine}.js`, `src/sources/{manager,media_bin}.js`.
- Produces:
  - `builtins.js`: `PRESETS`, `userPresets`, `loadUserPresets()`, `saveUserPresets()`, `applyState(obj, meta)`, `loadPreset(idxOrName)`
  - `serializer.js`: `snapshotAll()`, `trimState(st)`, `captureState()`, `serializePatch(opts)`, `migrateMixMode(st)`, `restoreState(st)`, `applyExtras(st)`, `resetGlobals()`, `initPatch()`, `stamp()`, `dl(blob, name)`
  - `undo.js`: `pushHistory()`, `undo()`, `redo()`, `armGesture()`
  - `randomize.js`: `rndOpts`, `rollChannel(ch)`, `rollSection(sec, ch)`, `randomizeAll()`, `mutate()`

- [ ] **Step 1: Add failing serializer round-trip & legacy patch tests to `tests/schema.test.mjs` (Review Focus #3)**
  Test pure `restoreState()` / `serializePatch()` logic:
  - Restores every discrete switch onto `state.switches` without `eval()` (assert source of `src/presets/serializer.js` contains zero `eval(` calls!).
  - Legacy pre-melt patch (no `meltMode` key) forces `state.switches.meltMode === 0`, `meltMode2 === 0`, `meltModeM === 0`.
  - Unknown `ext: { cutr: { clipId: "c1" } }` round-trips through `restoreState` -> `serializePatch` verbatim.
  - `captureState()` attaches `_take` as non-enumerable (`Object.keys(cs).includes("_take") === false`).

- [ ] **Step 2: Implement `src/presets/{builtins,serializer,undo,randomize}.js` from `src/p40_presets.js`**
  Replace the `eval(k + " = st." + k)` loop with explicit iteration over `DISCRETE_SWITCHES` writing to `state.switches[k]`. Preserve `v39.0` unified `serializePatch()` (including `midiMap`, `audioTaps`, `stems`, `procAR`, `procRes`, `gradePalette`, `frameGuard`, `perfTake`, `media`, `ext`) and `randomizeAll()` skipping GRADE/GUARD sections (`7cda4db`).

- [ ] **Step 3: Run `tests/schema.test.mjs` to verify serializer tests pass**

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" node --test tests/schema.test.mjs
```
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/presets/ tests/schema.test.mjs
git commit -m "refactor: extract src/presets and replace restoreState eval() with explicit switch registry"
```

---

### Task 10: Extract `src/capture/` (`recorder`, `stills`, `popout`, `snapshots`, `perf_take`, `codec_mosh`, `offline_render`)

**Files:**
- Create: `src/capture/recorder.js`
- Create: `src/capture/stills.js`
- Create: `src/capture/popout.js`
- Create: `src/capture/snapshots.js`
- Create: `src/capture/perf_take.js`
- Create: `src/capture/codec_mosh.js`
- Create: `src/capture/offline_render.js`

**Interfaces:**
- Consumes: `src/core/{params,discrete,state}.js`, `src/gl/{targets,renderer,grade_pass}.js`, `src/sources/{manager,transport}.js`, `src/presets/serializer.js`, `src/audio/{engine,mod_engine}.js`.
- Produces:
  - `recorder.js`: `toggleRec()`, `isRecording()`
  - `stills.js`: `grabCanvas()`, `snapStill()`, `toggleFullscreen()`
  - `popout.js`: `getOutputStream()`, `openPopout()`, `initOutputMode()` (standalone pop-out `#output` receiver!)
  - `snapshots.js`: `snapSlots`, `snapGlide`, `snapCapture()`, `snapStore(i)`, `snapRecall(i)`, `updateGlide(dt)`, `cancelGlide()`
  - `perf_take.js`: `perfRec`, `updatePerf(dt)`, `refreshPerfUI()`, Take v2 transport/overdub/marks/clearKey/restoreKey helpers
  - `codec_mosh.js`: `moshBuild()`, `moshPush()`, `moshDraw()`, `moshReset()`
  - `offline_render.js`: `validateAutomateMap(a)`, `offlineRender(opts)`, `lastRenderStats()`, `renderClock`

- [ ] **Step 1: Split `src/p42_capture.js` and the offline render section of `src/p44_offline.js` across the 7 modules in `src/capture/`**
  - `offline_render.js` imports discrete specs directly from `src/core/discrete.js` (no duplicate `DISCRETE_MIX` table!).
  - `popout.js` exposes `getOutputStream()` (bound to `window.__getOutputStream` in `main.js`) and `initOutputMode()` for early `#output` short-circuiting.

- [ ] **Step 2: Verify `src/capture/` bundles cleanly with `esbuild` and add `validateAutomateMap` tests to `tests/schema.test.mjs`**

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" npx esbuild src/capture/offline_render.js src/capture/popout.js src/capture/perf_take.js --bundle --format=esm --loader:.glsl=text --outdir=/tmp/bendr-check-cap && rm -rf /tmp/bendr-check-cap
PATH="/opt/homebrew/opt/node@22/bin:$PATH" node --test tests/schema.test.mjs
```
Expected: Exit 0; `tests/schema.test.mjs` PASS.

- [ ] **Step 3: Commit**

```bash
git add src/capture/ tests/schema.test.mjs
git commit -m "refactor: extract src/capture recorder, stills, popout, snapshots, takes, mosh, and offline render"
```

---

### Task 11: Extract `src/io/` (`midi`, `keyboard`, `autosave`, `api`, `headless`) & Convert `cli/bendr-render.js` to Shared Schema ESM

**Files:**
- Create: `src/io/midi.js`
- Create: `src/io/keyboard.js`
- Create: `src/io/autosave.js`
- Create: `src/io/api.js`
- Create: `src/io/headless.js`
- Create: `cli/bendr-render.js`
- Modify: `scripts/bendr-render.js` (convert to thin ESM shim forwarding to `../cli/bendr-render.js`)
- Modify: `tests/schema.test.mjs` (add CLI discrete/prefix validation parity tests — Review Focus #4)

**Interfaces:**
- Consumes: `src/core/{version,params,discrete,state}.js`, `src/interchange/index.js`, `src/gl/{targets,renderer,grade_pass}.js`, `src/sources/{manager,media_bin,transport}.js`, `src/presets/{builtins,serializer,undo,randomize}.js`, `src/capture/{stills,snapshots,perf_take,offline_render}.js`.
- Produces:
  - `midi.js`: `midiMap`, `initMidi()`, `onMidi(e)`, `toggleMidiLearn()`, `toggleAutoMap()`, `renderMidiMap()`
  - `keyboard.js`: `initKeyboard(deps)`, `initDragDrop(deps)`
  - `autosave.js`: `writeAutosave()`, `restoreAutosave()`, `startAutosaveTimer()`
  - `api.js`: `BENDR_API`, `apiEmit(ev, data)`, `apiInit(deps)` (preserving `bendr-link/1` protocol and all `BENDR_API` v1 methods)
  - `headless.js`: `createHeadlessBridge(deps)` returning the exact 18-method `window.__bendr` object plus `window.__bendr._test` read/write state helpers for `tests/app.test.mjs`.
  - `cli/bendr-render.js`: exports `parseArgs`, `validateCliParams`, `runCli` and executes when invoked as main script; imports `CLI_DISCRETE_SPECS` and `parseDiscreteValue` directly from `../src/core/discrete.js` and resolves Playwright via `createRequire(import.meta.url)`.

- [ ] **Step 1: Add failing CLI validation parity tests to `tests/schema.test.mjs` (Review Focus #4)**
  Assert `cli/bendr-render.js` exports `parseDiscreteValue` / validation helpers that accept valid discrete values (`mixMode=5`, `busSrc1A=C`, `wipeInv=true`), reject out-of-range discrete values (`mixMode=99`), reject illegal channel letters (`busSrc1A=Z`), and reject malformed prefixes (`E:hue=0.5`), matching `validateAutomateMap` in `src/capture/offline_render.js`.

- [ ] **Step 2: Implement `src/io/{midi,keyboard,autosave,api,headless}.js`**
  Extract MIDI + fork Auto-Map from `p3_mod_ui.js`, keyboard/drag-drop/autosave from `p42_capture.js`, `BENDR_API` + live link from `p45_api.js`, and `window.__bendr` from `p44_offline.js`.

- [ ] **Step 3: Move `scripts/bendr-render.js` to ESM `cli/bendr-render.js` importing `src/core/discrete.js` directly, and replace `scripts/bendr-render.js` with a 4-line ESM forwarding shim**

- [ ] **Step 4: Run `tests/schema.test.mjs` and `node scripts/bendr-render.js --help`**

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" node --test tests/schema.test.mjs
PATH="/opt/homebrew/opt/node@22/bin:$PATH" node scripts/bendr-render.js --help
```
Expected: `tests/schema.test.mjs` PASS; `--help` prints complete CLI usage with exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/io/ cli/bendr-render.js scripts/bendr-render.js tests/schema.test.mjs
git commit -m "refactor: extract src/io modules and share discrete schema with ESM cli/bendr-render.js"
```

---

### Task 12: Extract `src/ui/`, Wire `src/main.js`, Cut Over `scripts/build.mjs`, and Retire Legacy `p*` & `build.py`

**Files:**
- Create: `src/ui/{helpers,panel,mix_strip,chain_rail,mod_page,mod_matrix,docks,scopes,help_modal}.js`
- Create: `src/main.js`
- Modify: `scripts/build.mjs` (full single-file IIFE `index.html` build + `node --check` + size/SHA report + `--watch`)
- Modify: `tests/app.test.mjs` (adapt direct top-level `let` pokes to `BENDR_API` / `window.__bendr._test`; add `OUTPUT_MODE` early-short-circuit test & missing-WebGL2 fallback test — Review Focus #2 & #5)
- Delete: `build.py`, `src/p1_shell.html`, `src/p19_interchange.js`, `src/p20_shaders.js`, `src/p21_params.js`, `src/p22_help.js`, `src/p23_gl.js`, `src/p3_mod_ui.js`, `src/p40_presets.js`, `src/p41_sources.js`, `src/p42_capture.js`, `src/p43_render.js`, `src/p43g_grade.js`, `src/p44_offline.js`, `src/p45_api.js`

**Interfaces:**
- Consumes: All modules under `src/{interchange,core,gl,audio,sources,presets,capture,io}/`.
- Produces:
  - `src/main.js`: ordered boot sequence (`OUTPUT_MODE` check -> `state` -> `gl` -> `audio` -> `sources` -> `ui` -> `presets` -> `capture` -> `io` -> `openingPatch`/`restoreAutosave` -> `sizeCanvas` -> `window.*` bindings -> `rAF` -> `firstRunNotice`). Explicitly assigns `window.onMidi`, `window.__getOutputStream`, `window.__tick`, `window.__bendr`, `window.BENDR_API`, `window.BENDR_INTERCHANGE`.
  - Complete `npm run build` emitting `index.html`, `bendr-interchange.mjs`, and `dist/params_schema.json`.

- [ ] **Step 1: Split UI code from `src/p3_mod_ui.js`, `src/p43g_grade.js` (grade/guard UI), `src/p45_api.js` (link/media UI), and `src/p44_offline.js` (first-run/dock wiring) into `src/ui/` modules**
  - `helpers.js`: menus, tooltips, toast, wheel-select, `makeNumField`/`makeReadoutField`, `resetParam`
  - `panel.js`: channel bar, filter bar, zones, collapsible/drag sections, section ROLL die glyph, parameter rows, `refreshUI`
  - `mix_strip.js`: bus 1/2/master fader strip, topology switch, layer/bus UI refresh
  - `chain_rail.js`: draggable signal chain rail, stage LEDs, bypass buttons
  - `mod_page.js`: MOD page & live traces
  - `mod_matrix.js`: route table, right-click mod menu, searchable parameter picker/jump
  - `docks.js`: dock tab switching, dragbar/fold, audio/stem/perform/grade/guard/media/link dock UIs
  - `scopes.js`: probe UI & waveform/vectorscope display
  - `help_modal.js`: searchable manual overlay, section help, first-run notice

- [ ] **Step 2: Implement `src/main.js` with ordered bootstrap, early `OUTPUT_MODE` short-circuit, and explicit `window.*` contract bindings**

- [ ] **Step 3: Complete `scripts/build.mjs` to bundle `src/shell/styles/index.css` + `src/main.js` (classic IIFE, `.glsl` text loader) + `src/vendor/mp4-muxer.min.js` into `src/shell/template.html` -> `index.html`, verify `node --check` and `BENDR_VERSION`, and support `--watch`**

- [ ] **Step 4: Build `index.html` via `npm run build` and inspect output**

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" npm run build
```
Expected: Prints version, byte/gzipped size, SHA, `syntax ok`, and emits `index.html`, `bendr-interchange.mjs`, `dist/params_schema.json`.

- [ ] **Step 5: Update `tests/app.test.mjs` for ESM scope & add `OUTPUT_MODE` + missing-WebGL2 tests (Review Focus #2 & #5), then run the browser test suite**
  - Where upstream `tests/app.test.mjs` referenced unexported top-level symbols (`renderFrame`, `midiMap`, `applyExtras`, `scanRevH`, `mBase`, `setGradePalette`, `setFrameGuard`, `snapSlots`, `snapCapture`), route them cleanly through `BENDR_API` / `window.__bendr._test` while keeping every assertion identical.
  - Add test: opening `index.html#output` with mocked `window.opener.__getOutputStream` renders `<video>` without calling `getContext("webgl2")`.
  - Add test: mocking `HTMLCanvasElement.prototype.getContext = () => null` renders the missing-WebGL2 fallback cleanly with zero uncaught `pageerror`.

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" NODE_PATH="/Users/joshcaldwell/dev/lof/node_modules" node --test tests/interchange.test.mjs tests/schema.test.mjs tests/app.test.mjs
```
Expected: 100% PASS, zero skipped, zero pageerrors.

- [ ] **Step 6: Remove legacy `build.py` and `src/p*.js` / `src/p1_shell.html`, rebuild, and commit**

```bash
git rm build.py src/p1_shell.html src/p19_interchange.js src/p20_shaders.js src/p21_params.js src/p22_help.js src/p23_gl.js src/p3_mod_ui.js src/p40_presets.js src/p41_sources.js src/p42_capture.js src/p43_render.js src/p43g_grade.js src/p44_offline.js src/p45_api.js
PATH="/opt/homebrew/opt/node@22/bin:$PATH" npm run build
git add src/ui/ src/main.js scripts/build.mjs index.html bendr-interchange.mjs dist/params_schema.json tests/app.test.mjs
git commit -m "refactor: complete ESM + .glsl cutover, remove legacy p* files and build.py"
```

---

### Task 13: Golden-Frame Parity Gate, `bendr-desktop` Contract Verification & CI Update

**Files:**
- Modify: `tests/golden_parity.test.mjs` (add `bendr-desktop` synchronous injection contract test — Review Focus #1)
- Modify: `.github/workflows/test.yml` (update CI from `python3 build.py` to Node 22 + `npm ci && npm run build && npm test`)

**Interfaces:**
- Consumes: Built `index.html`, `bendr-interchange.mjs`, `dist/params_schema.json`, `scripts/bendr-render.js`, `tests/golden/*.png`, and `/Users/joshcaldwell/dev/bendr-desktop/build.js`.

- [ ] **Step 1: Add the `bendr-desktop` synchronous injection contract test to `tests/golden_parity.test.mjs` (Review Focus #1)**
  Reads built `index.html`, injects a classic `<script>` immediately before `</body>` (mirroring `bendr-desktop/build.js`) that synchronously inspects `typeof window.onMidi`, `typeof window.__tick`, `typeof window.__getOutputStream`, `!!document.getElementById("btnPop")`, and CSS vars `--panel2`/`--red`, and asserts all are defined synchronously at parse completion and that calling `window.onMidi({ data: new Uint8Array([0xB0, 1, 64]), timeStamp: 1 })` does not throw.

- [ ] **Step 2: Run the entire test suite (`interchange`, `schema`, `app`, `golden_parity`)**

Run:
```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" PLAYWRIGHT_PATH="/Users/joshcaldwell/dev/lof/node_modules/playwright" NODE_PATH="/Users/joshcaldwell/dev/lof/node_modules" npm test
```
Expected: 100% PASS across all 4 test files; all 7 golden PNG scenes report `max_abs_diff === 0`; `scripts/bendr-render.js` smoke render passes; desktop bridge synchronous contract passes.

- [ ] **Step 3: Verify `bendr-desktop` compatibility check (read-only dry check against new `index.html`)**
  Verify `index.html` contains `</body>`, classic `<script>` tags (zero `<script type="module">`), and passes `bendr-desktop`'s injection check cleanly.

- [ ] **Step 4: Update `.github/workflows/test.yml` to use Node 22, `npm ci`, `npm run build`, and `npm test`**

- [ ] **Step 5: Final build + full test verification and commit**

```bash
PATH="/opt/homebrew/opt/node@22/bin:$PATH" npm run build
PATH="/opt/homebrew/opt/node@22/bin:$PATH" PLAYWRIGHT_PATH="/Users/joshcaldwell/dev/lof/node_modules/playwright" NODE_PATH="/Users/joshcaldwell/dev/lof/node_modules" npm test
git add tests/golden_parity.test.mjs .github/workflows/test.yml
git commit -m "test: verify 0-pixel-diff golden parity, desktop bridge contract, and update CI workflow"
```
