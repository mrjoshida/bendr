# BENDR Upstream Reconciliation & Modular ESM Refactor Design

**Date:** 2026-12-25  
**Status:** Draft for Review  
**Base Commit:** `283b6c5` (`main`)  
**Upstream Target:** `upstream/main` (`9d7315a`, `v39.0`) + `f9def68` (`upstream/claude/upbeat-mayer-ysdnrm`)

---

## 1. Purpose & Success Criteria

BENDR currently builds by concatenating numbered files (`src/p1_shell.html`, `src/p19..p45_*.js`) into a single classic `<script>` block with one shared implicit global scope. That structure makes navigation, dependency tracking, shader editing, and automated testing difficult:

- Dead legacy files (`src/p2_engine.js`, `src/p4_io_main.js`) and root clutter (`bendr-v17.html`..`bendr-v26.html`, `vercheck.js`, `out-test/*.mp4`, `test/e2e-example.js`) obscure what code is live.
- Large mixed-domain files (`p3_mod_ui.js` at 4,200+ lines, `p20_shaders.js` at 2,200+ lines, `p44_offline.js` at 960+ lines) couple unrelated subsystems.
- Load-bearing parse order relies on `try/catch` around Temporal Dead Zone (TDZ) references and `eval()` in `restoreState()`.
- `scripts/bendr-render.js` hand-mirrors discrete mixer validation tables separately from the browser source.
- The legacy `920,000 B` build budget is ~2.4 KB from breaking.

**Goal:** First reconcile our fork with `upstream/main` (`v39.0`) + `f9def68` while both share the `p*` layout, lock in deterministic golden renders, and then refactor the unified codebase into a clean, comprehensible ESM + raw `.glsl` + modular CSS architecture built with `esbuild`, with **zero behavioral regression** across interactive web, `bendr-desktop` (Tauri), headless CLI (`bendr-render.js`), and external interchange (`BENDR_API` / `bendr-interchange.mjs`).

**Success Criteria:**
1. All `upstream/main` (`v39.0`) features (`BENDR_INTERCHANGE`, `BENDR_API`, `GRADE`, `FRAME GUARD`, Take v2, Media Bin, v38.3–v38.8 perf/QoL fixes) and `f9def68` (modulatable TEXT numeric controls) work seamlessly alongside our fork features (film grain model, `mixAlphaLaw`, MIDI Auto-Map, multi-channel headless CLI).
2. Every subsystem lives in a focused ES module; every shader lives in its own `.glsl` file; CSS is split into logical stylesheets; `restoreState()` uses zero `eval()`; modules have zero parse-time DOM/WebGL side effects.
3. `npm run build` (`node scripts/build.mjs`) emits:
   - `index.html`: self-contained single-file classic IIFE app
   - `bendr-interchange.mjs`: pure standalone ES module
   - `dist/params_schema.json`: machine-readable parameter and discrete switch schema
4. Zero pixel drift (`max_abs_diff === 0`) against Phase 1 golden PNG renders across all test scenes.
5. `tests/interchange.test.mjs`, `tests/schema.test.mjs`, `tests/app.test.mjs`, `tests/golden_parity.test.mjs`, and `bendr-desktop/build.js` all pass cleanly.

---

## 2. Two-Phase Execution Strategy

### Phase 1: Upstream Merge, Repo Cleanup & Golden Baseline (on `p*` layout)
Performing the upstream merge before changing file layout lets Git 3-way merge ~7,200 lines of upstream additions against our ~10 modified files cleanly.

1. Cut working branch `refactor/esm-architecture` from `main` (`283b6c5`).
2. Merge `upstream/main` (`9d7315a`, `v39.0`), resolving conflicts across:
   - `build.py` (adopt upstream `PARTS` including `p19_interchange.js`, `p43g_grade.js`, `p45_api.js`, and `1,100,000` budget for Phase 1)
   - `src/p1_shell.html` (preserve any fork UI elements + upstream GRADE/GUARD/Media/Link elements)
   - `src/p20_shaders.js` (preserve fork film grain `GRAINFN` + `mixAlphaLaw` + upstream fixes)
   - `src/p21_params.js` & `src/p22_help.js` (preserve fork grain/alpha params + upstream GRADE/GUARD params)
   - `src/p3_mod_ui.js` (preserve fork MIDI Auto-Map + upstream ROLL/perf/UI changes)
   - `src/p43_render.js` (preserve fork deterministic grain/render hooks + upstream async thumbs/GRADE/GUARD hooks)
   - `src/p44_offline.js` (reconcile fork headless multi-channel CLI + `window.__bendr` with upstream take-render / `seed` / `preroll` / `apiInit()`)
3. Cherry-pick `f9def68` (modulatable TEXT / SHAPES numeric controls).
4. Remove repo clutter that is not part of the active project:
   - `bendr-v17.html`, `bendr-v18.html`, `bendr-v20.html`, `bendr-v22.html`, `bendr-v24.html`, `bendr-v26.html`
   - `vercheck.js`
   - `out-test/` (18 scratch MP4 files)
   - `test/e2e-example.js` (obsolete `signal-rot.html` test superseded by `tests/`)
   - (`src/p2_engine.js` and `src/p4_io_main.js` are already deleted by the `upstream/main` merge.)
5. Run `python3 build.py`, verify upstream `tests/interchange.test.mjs` and `tests/app.test.mjs` pass under Node 22 + Playwright, and capture deterministic golden reference PNGs under `tests/golden/` (committed or checksum-locked) covering:
   - `01_grain_clean.png` (single channel + opt-in film grain model)
   - `02_multichan_mix.png` (multi-channel A/B/C/D mix & layer stack)
   - `03_feedback.png` (`FS_FB` feedback stage)
   - `04_scan.png` (`VS_SCAN` / `FS_SCAN` instanced scan processor)
   - `05_flow.png` (`FS_FLOW` advection stage)
   - `06_grade_guard.png` (`GRADE` + `FRAME GUARD` active)
   - `07_automate.png` (headless `scripts/bendr-render.js --automate` curve output)

### Phase 2: Modular ESM + `.glsl` Restructure (Zero Behavior Change)
Extract the unified `v39.0` + fork codebase into the modular architecture below in verified vertical slices, keeping `npm run build && npm test` green after every slice and verifying `max_abs_diff === 0` against `tests/golden/` at completion.

---

## 3. Target Directory Architecture

```text
bendr/
├── package.json                     # "type": "module", devDependencies: { esbuild }, scripts: build/watch/test
├── scripts/
│   ├── build.mjs                    # esbuild bundler: index.html (IIFE), bendr-interchange.mjs, dist/params_schema.json
│   └── bendr-render.js              # Thin ESM compatibility shim forwarding directly to cli/bendr-render.js
├── cli/
│   └── bendr-render.js              # Headless Playwright CLI (ESM; uses createRequire for PLAYWRIGHT_PATH and imports src/core/discrete.js directly)
├── src/
│   ├── main.js                      # Ordered bootstrap, OUTPUT_MODE early short-circuit, window contract bindings
│   ├── shell/
│   │   ├── template.html            # Clean HTML document shell (markers for CSS, mp4-muxer, and main IIFE script)
│   │   └── styles/
│   │       ├── index.css            # Entrypoint importing the 6 modular stylesheets in cascade order
│   │       ├── tokens.css           # CSS custom properties (--panel2, --line, --dim, --txt, --font, --red, etc.)
│   │       ├── layout.css           # Header, menus, tooltips, toast, main grid, stage, transport, bendstrip
│   │       ├── controls.css         # Panel zones, channel bar, mix strip, chain rail, sliders, toggles
│   │       ├── docks.css            # Lower dock tabs, dragbar, modpage, matrix, audio/stems, glsl/text/grade/guard/media
│   │       ├── modals.css           # Help overlay, render overlay, first-run dialog
│   │       └── mobile.css           # Responsive @media rules and touch tab bar
│   ├── interchange/                 # Pure, DOM/WebGL-free ES modules (bundled standalone as bendr-interchange.mjs)
│   │   ├── index.js                 # Builds & exports BENDR_INTERCHANGE
│   │   ├── grade_math.js            # GRADE_NEUTRAL, DEFAULT_RESTRICT, gradeUniforms()
│   │   ├── guard_math.js            # guardDefault(), guard clamping, edge modes
│   │   ├── take.js                  # Take v2 normalization & key helpers
│   │   └── media_hash.js            # Content hashing & media reference helpers
│   ├── core/
│   │   ├── version.js               # BENDR_VERSION constant
│   │   ├── params.js                # SECTIONS, ZONES, PDEF, P, PLIST, CLIST, MLIST, schema builder
│   │   ├── discrete.js              # Canonical registry of all discrete mixer/chain/stage/display switches + validation
│   │   ├── help.js                  # PHELP, SECHELP (with bus2/master expansion)
│   │   └── state.js                 # Centralized mutable state container (chanBase/Cur, mBase/Cur, switches, runtime)
│   ├── gl/
│   │   ├── shaders/                 # Raw .glsl files imported as text via esbuild
│   │   │   ├── common.glsl
│   │   │   ├── key.glsl
│   │   │   ├── grain.glsl
│   │   │   ├── blend.glsl
│   │   │   ├── quad.vert.glsl
│   │   │   ├── fb.frag.glsl
│   │   │   ├── mix.frag.glsl
│   │   │   ├── scan.vert.glsl
│   │   │   ├── scan.frag.glsl
│   │   │   ├── phos.frag.glsl
│   │   │   ├── field.frag.glsl
│   │   │   ├── dct.frag.glsl
│   │   │   ├── tdisp.frag.glsl
│   │   │   ├── sig.frag.glsl
│   │   │   ├── col.frag.glsl
│   │   │   ├── crt.frag.glsl
│   │   │   ├── glitch.frag.glsl
│   │   │   ├── flow.frag.glsl
│   │   │   ├── lab.frag.glsl
│   │   │   ├── gen.frag.glsl
│   │   │   ├── multi.frag.glsl
│   │   │   ├── copy.frag.glsl
│   │   │   ├── layer.frag.glsl
│   │   │   ├── tile.frag.glsl
│   │   │   └── grade.frag.glsl
│   │   ├── shader_sources.js        # Composes shared chunks + .glsl imports into named shader strings
│   │   ├── context.js               # WebGL2 init (high-performance), program compilation w/ filename diagnostics, context loss
│   │   ├── targets.js               # FBO pool, lazy channel RTs, histArray 3D tex, ASPECTS/procRes, flushBuffers
│   │   ├── uniforms.js              # Cached param uniform table, setParamUniforms(), drawQuad()
│   │   ├── sync_model.js            # Per-channel CPU PLL scanline simulation -> dispTex
│   │   ├── grade_pass.js            # GRADE rendering pass, palette state, FRAME GUARD post-mod enforcement
│   │   └── renderer.js              # Stage runner, renderChannel, renderFrame, OSD, scopes/thumbs async readback, doTick/rAF
│   ├── audio/
│   │   ├── engine.js                # AudioContext, mic/video/file taps, FFT/envelope analysis
│   │   ├── stems.js                 # Synchronized multi-stem WebAudio playback & modulation sources
│   │   └── mod_engine.js            # LFOs, envelopes, macros, routes, BENDS, morph, applyParams()
│   ├── sources/
│   │   ├── manager.js               # SRC[A..D], file/image/camera/screen/re-entry loaders, srcCaps, copy/swap
│   │   ├── media_bin.js             # Content-hashed media bin, multi-file drop, relink missing media
│   │   ├── pattern.js               # 2D procedural pattern canvas generator
│   │   ├── text.js                  # Text & shape canvas generator (with modulatable params)
│   │   ├── glsl_source.js           # Channel live GLSL compiler & dock editor
│   │   └── transport.js             # Play/pause/loop/varispeed/seek/mute/shuttle controls
│   ├── capture/
│   │   ├── recorder.js              # Live MediaRecorder + disk writer
│   │   ├── stills.js                # Canvas grab / SNAP / fullscreen
│   │   ├── popout.js                # #output pop-out stream & window lifecycle
│   │   ├── snapshots.js             # 8-slot snapshot bank + glide interpolation
│   │   ├── perf_take.js             # 24Hz Take v2 recorder/player/overdub/marks/loop
│   │   ├── codec_mosh.js            # Live WebCodecs encode/corrupt/decode loop
│   │   └── offline_render.js        # Deterministic frame-stepped WebCodecs MP4 render, audio mux, take/curve automation
│   ├── presets/
│   │   ├── builtins.js              # Built-in presets (PRESETS, FBK, OUTP) & localStorage user presets
│   │   ├── serializer.js            # Unified serializePatch() / restoreState() (zero eval!)
│   │   ├── undo.js                  # Undo/redo stacks & gesture arming
│   │   └── randomize.js             # Section ROLL, rollChannel, randomizeAll, mutate
│   ├── io/
│   │   ├── midi.js                  # WebMIDI, MIDI learn, Auto-Map, onMidi()
│   │   ├── keyboard.js              # Keyboard shortcuts & file drag-and-drop
│   │   ├── autosave.js              # Periodic & beforeunload autosave
│   │   ├── api.js                   # BENDR_API v1 + postMessage live link (bendr-link/1)
│   │   └── headless.js              # window.__bendr headless bridge for cli/bendr-render.js
│   ├── ui/
│   │   ├── helpers.js               # Tooltips, header menus, toast, wheel-select, numeric/readout fields
│   │   ├── panel.js                 # Channel bar, filter bar, zones, collapsible/drag sections, param controls
│   │   ├── mix_strip.js             # Bus 1/2/Master faders & layer/bus topology UI
│   │   ├── chain_rail.js            # Draggable signal chain rail & bypass indicators
│   │   ├── mod_page.js              # MOD page & live trace rendering
│   │   ├── mod_matrix.js            # Route matrix, right-click mod menu, searchable param picker/jump
│   │   ├── docks.js                 # Dock tab bar, dragbar, audio/stem/perform/grade/guard/media/link UIs
│   │   ├── scopes.js                # Probe UI + waveform/vectorscope display
│   │   └── help_modal.js            # Searchable manual overlay & first-run notice
│   └── vendor/
│       └── mp4-muxer.min.js         # Unchanged; inlined before main IIFE in index.html
├── dist/
│   └── params_schema.json           # Generated machine-readable parameter & discrete switch schema
├── index.html                       # Built self-contained single-file app (classic IIFE)
├── bendr-interchange.mjs            # Built standalone ES module from src/interchange/
└── tests/
    ├── golden/                      # Locked Phase 1 reference PNGs + manifest.json
    ├── interchange.test.mjs         # Pure Node unit tests for BENDR_INTERCHANGE
    ├── schema.test.mjs              # Pure Node tests for params_schema.json, discrete validation, serializer
    ├── app.test.mjs                 # Browser Playwright suite (upstream v39.0 + fork grain/MIDI/headless)
    └── golden_parity.test.mjs       # Zero-pixel-diff check vs tests/golden/ + CLI smoke + desktop bridge check
```

Legacy `build.py` is retired in Phase 2 and replaced by `npm run build` (`node scripts/build.mjs`), with `.github/workflows/test.yml` updated accordingly.

---

## 4. State Architecture, Bootstrap Order & Data Flow

### 4.1 Centralized Explicit State (Zero `eval()`)
In the legacy layout, 29 discrete/engine `let` variables live in top-level script scope and `restoreState()` mutates them via `eval(k + " = st." + k)`.

In the refactored architecture:
- `src/core/discrete.js` defines the single declarative specification (`DISCRETE_SWITCHES`) for every discrete mixer, routing, chain, field, scan, and feedback switch (type, min/max or allowed enum values, default, CLI exposure flag, and patch key).
- `src/core/state.js` creates and exports the centralized `state` object:
  - `state.chanBase` / `state.chanCur` (`A..D` numeric param maps)
  - `state.mBase` / `state.mCur` (master numeric param maps)
  - `state.switches` (all discrete switches, initialized from `DISCRETE_SWITCHES` defaults)
  - `state.chainOrder`, `state.stageEnabled`, `state.secBypass`
  - `state.activeChan`, `state.linkChans`, `state.bypass`, `state.multiView`, `state.procAR`, `state.procRes`, `state.perfMode`
  - `state.gradePalette`, `state.frameGuard`, `state.frameGuardCh`
  - `state.frameNo`, `state.vrollpos`, `state.humpos`
- `src/presets/serializer.js` iterates `DISCRETE_SWITCHES` to read/write `state.switches[key]` cleanly with validation — zero `eval()`.
- `cli/bendr-render.js` imports the CLI-exposed discrete definitions directly from `src/core/discrete.js`, eliminating the duplicated `DISCRETE_SPECS` map.

### 4.2 Deterministic Zero-Side-Effect Bootstrap
Every module under `src/` is pure at import time (no top-level `document.getElementById`, no top-level `getContext("webgl2")`, no `setInterval`). `src/main.js` owns the entire boot sequence:

1. **Early Pop-out Short-Circuit (`OUTPUT_MODE`):** Check `location.hash === "#output" && !!window.opener` *before* allocating WebGL, sources, or UI. If true, initialize the lightweight pop-out `<video>` receiver and return immediately (fixing the legacy bug where pop-out windows allocated full WebGL programs/FBOs before wiping `document.body`).
2. **Core State:** Initialize parameter/switch registries and default state (`src/core/state.js`).
3. **WebGL Engine:** Create WebGL2 context (`powerPreference: "high-performance"`), compile shaders (with `.glsl` filename reporting), allocate shared targets and initial `procRes` (`src/gl/`).
4. **Audio & Modulators:** Initialize modulator/route structures, audio tap state, and stem engine (`src/audio/`).
5. **Sources & Media Bin:** Instantiate `SRC[A..D]` elements, pattern/text/GLSL generators, transport, and media bin (`src/sources/`).
6. **UI Construction:** Build panel, mix strip, chain rail, mod page, docks, probes, help modal, and bind listeners (`src/ui/`).
7. **Presets, Capture & IO:** Load user presets, wire capture/popout/snapshots/takes/offline render, initialize MIDI/keyboard/autosave/BENDR_API/live link/headless bridge (`src/presets/`, `src/capture/`, `src/io/`).
8. **Restore & Start:** Apply `openingPatch()`, restore autosave, call `sizeCanvas()`, bind explicit `window.*` contracts, start `requestAnimationFrame` loop, and show `firstRunNotice()` if unseen.

### 4.3 Preserved External Contracts
All external consumers continue working without modification:

| Consumer | Contract Preserved |
| :--- | :--- |
| **`bendr-desktop` (Tauri)** | `index.html` contains a classic synchronous IIFE `<script>` before `</body>` so injected `bridge.js` and `desktop-ui.js` execute after BENDR init. Explicitly binds `window.onMidi`, `window.__getOutputStream`, `window.__tick`. Preserves `#btnPop`, CSS custom properties (`--panel2`, `--line`, `--dim`, `--txt`, `--font`, `--red`), and programmatic `<input type="file">.click()` flow. |
| **Headless CLI (`bendr-render.js`)** | Preserves `scripts/bendr-render.js` entrypoint via thin shim -> `cli/bendr-render.js`. Preserves all CLI flags (`--preset`, `--patch`, `--video`, `--channel`, `--loop`, `--audio`, `--audio-channel`, `--source`, `--text`, `--font`, `--text-size`, `--ink`, `--bg`, `--param`, `--automate`, `--width`, `--height`, `--fps`, `--duration`, `--warmup`, `--strict`, `--timeout`, `--png`, `--out`), `#fileIn`, `#audioFileIn`, `localStorage["bendr.seen"]`, and all 18 methods on `window.__bendr`. |
| **External Interchange (`CUTR`, etc.)** | Preserves `window.BENDR_API` (v1), `window.BENDR_INTERCHANGE`, `bendr-link/1` `postMessage` protocol, standalone `bendr-interchange.mjs`, and `.bendr.json` patch v5 / take v2 round-trip compatibility. |
| **Python Pipelines (`FWDBIAS-3D-Studio`, `mv_parametric_kit`)** | Emits `dist/params_schema.json` with exact `{ version, sections, params: [{ id, label, section, scope, min, max, default }], discrete: { ... } }` so callers never regex-scrape JS source. |

---

## 5. Build Pipeline & Error Handling

`scripts/build.mjs` (invoked via `npm run build` or `npm run watch`) runs on Node 22+ using `esbuild`:

1. **Schema Generation:** Imports `src/core/params.js` and `src/core/discrete.js` directly in Node and writes formatted `dist/params_schema.json`.
2. **Interchange Bundle:** Bundles `src/interchange/index.js` with `format: "esm"` -> `bendr-interchange.mjs` (zero external dependencies, exporting default and named `BENDR_INTERCHANGE`).
3. **App Bundle:**
   - Bundles `src/shell/styles/index.css` (importing the 6 split CSS files in order) via `esbuild` CSS bundler.
   - Bundles `src/main.js` with `bundle: true`, `format: "iife"`, `target: "es2022"`, `loader: { ".glsl": "text" }`.
   - Reads `src/shell/template.html` and injects the bundled CSS, `src/vendor/mp4-muxer.min.js`, and the IIFE JS bundle into `index.html`.
4. **Validation & Reporting:**
   - Verifies the template markers exist and `BENDR_VERSION` is present.
   - Runs `node --check` on the emitted JS bundle before finalizing `index.html`.
   - Reports version, raw byte size, gzipped byte size, compression ratio, and SHA-256 prefix (no artificial 920 KB hard failure cap).
5. **Watch Mode:** `npm run watch` runs `esbuild` incremental rebuilds on file save (~50ms turnaround).

**Error Handling:**
- Shader compilation failures report the exact `.glsl` filename (`context.js` maps program names to filenames) and display the existing non-fatal toast/diagnostic path.
- Missing WebGL2 displays the existing fallback UI cleanly without throwing uncaught bootstrap errors.
- WebGL context loss/restore preserves all render target re-allocation behavior.
- Offline headless rendering preserves upfront synchronous validation of `--param` and `--automate` keys, `--strict` frame-seek mismatch failure, and immediate abort on download/render timeouts.

---

## 6. Testing & Verification Strategy

All tests run via Node 22 (`node --test`, wired to `npm test`) using installed Playwright (`PLAYWRIGHT_PATH` fallback to local `node_modules` or system install):

1. **`tests/interchange.test.mjs` (pure Node):** Upstream's pure unit tests against `bendr-interchange.mjs` (grade math, frame guard math, take v2, media hash).
2. **`tests/schema.test.mjs` (pure Node):** Validates `dist/params_schema.json` completeness, `DISCRETE_SWITCHES` bounds/defaults, `cli/bendr-render.js` discrete value parsing, and pure patch v5 serializer round-trips.
3. **`tests/app.test.mjs` (Playwright browser):** Upstream `v39.0` browser test suite plus fork tests (film grain model, `mixAlphaLaw`, MIDI Auto-Map, `window.__bendr` headless hooks). Where upstream's tests mutated unexported script-level `let` variables directly in `page.evaluate(...)`, they are updated to use `BENDR_API` / `window.__bendr._test` without weakening a single assertion.
4. **`tests/golden_parity.test.mjs` (Playwright + CLI):**
   - Renders the 7 deterministic scenes captured at the end of Phase 1 and asserts **`max_abs_diff === 0`** per RGBA channel against `tests/golden/*.png`.
   - Runs an end-to-end `scripts/bendr-render.js` smoke test (verifying shim compatibility, `--param`, `--automate`, `--png`, and `--strict`).
   - Runs `node /Users/joshcaldwell/dev/bendr-desktop/build.js` (or verifies `bendr-desktop` bridge contract globals `window.onMidi`, `window.__tick`, `window.__getOutputStream`, `#btnPop` directly inside Chromium after simulating `bridge.js` load order).

---

## 7. Explicit Non-Goals (Deferred Until After Refactor)

To keep the refactor strictly structural and verifiable via zero-pixel-diff parity, the following features from `docs/BENDR_STANDALONE_HANDOFF.md` are explicitly **out of scope** for this spec and will be built cleanly on top of the refactored codebase afterward:
- Porting laptop commit `7548714` (`mixKeySrc` external matte keying, Sobel melt bleed, 16x16 block-match datamosh, `cornerRound == 0` shader fix)
- Replacing `Math.random()` in `updateSyncChannel()` with a seeded PRNG
- Adding declarative `__flush` cut-boundary events to `--automate`
- Adding `RGBA16F` raw-frame / ProRes pipe or chained Stage 2 film emulation
- TypeScript migration (can be layered incrementally via `esbuild` once module boundaries are stable)
