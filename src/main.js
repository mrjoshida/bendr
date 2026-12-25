/* BENDR application entrypoint.
   Bundled by scripts/build.mjs into a classic synchronous IIFE <script> inside index.html
   so bendr-desktop's injected bridge.js / desktop-ui.js see all window hooks immediately. */
import BI from "./interchange/index.js";
import { CHANNELS } from "./core/params.js";
import { state, getCur } from "./core/state.js";
import * as SHADERS from "./gl/shader_sources.js";
import { initGLContext } from "./gl/context.js";
import { initTargets } from "./gl/targets.js";
import { initRenderer, doTick, sizeCanvas, startRenderLoop } from "./gl/renderer.js";
import { initAudio } from "./audio/engine.js";
import { initStems } from "./audio/stems.js";
import { initModEngine } from "./audio/mod_engine.js";
import { setGlslVertexShader } from "./sources/glsl_source.js";
import { SRC, initSources, syncChanInputUI } from "./sources/manager.js";
import { initTransport } from "./sources/transport.js";
import { initPresets } from "./presets/serializer.js";
import { histStack } from "./presets/undo.js";
import { initRecorder } from "./capture/recorder.js";
import { initStills } from "./capture/stills.js";
import { initOutputMode, initPopout, getOutputStream } from "./capture/popout.js";
import { initSnapshots } from "./capture/snapshots.js";
import { initPerfTake } from "./capture/perf_take.js";
import { initCodecMosh } from "./capture/codec_mosh.js";
import { initOfflineRender } from "./capture/offline_render.js";
import { initMidiIO, onMidi } from "./io/midi.js";
import { initKeyboardAndDrops } from "./io/keyboard.js";
import { initAutosave, restoreAutosave } from "./io/autosave.js";
import { BENDR_API, initApi } from "./io/api.js";
import { createHeadlessBridge } from "./io/headless.js";
import { initUiHelpers, toast } from "./ui/helpers.js";
import { buildProbeUI } from "./ui/scopes.js";
import { initHelpUI } from "./ui/help_modal.js";
import { initChainRail, renderChain, refreshStageLeds } from "./ui/chain_rail.js";
import { buildMixStrip, setActiveChan } from "./ui/mix_strip.js";
import { initModMatrix, openModMenu, renderRoutes } from "./ui/mod_matrix.js";
import { buildModPage } from "./ui/mod_page.js";
import { buildPanel, loadCollapse, loadSectionOrder, startPanelTimers } from "./ui/panel.js";
import { buildPerformDock, initDocksAndShell, openingPatch, firstRunNotice } from "./ui/docks.js";

function boot() {
  /* 1. Output monitor pop-out window short-circuit: never allocate WebGL/Audio/UI in #output windows. */
  const OUTPUT_MODE = location.hash === "#output" && !!window.opener;
  if (OUTPUT_MODE) {
    initOutputMode();
    return;
  }

  /* 2. Expose pure interchange namespace immediately. */
  window.BENDR_INTERCHANGE = BI;

  /* 3. UI helper & toast plumbing (so WebGL/shader errors can surface cleanly). */
  initUiHelpers();

  /* 4. WebGL2 context & shader compilation (bail gracefully if WebGL2 is unavailable). */
  const canvas = document.getElementById("glcanvas");
  if (!canvas || !initGLContext(canvas, SHADERS)) return;

  /* 5. GPU render targets, GLSL source vertex shader, and renderer. */
  initTargets();
  setGlslVertexShader(SHADERS.VS);
  initRenderer();

  /* 6. Audio, stems, and modulation engine. */
  initAudio();
  initStems();
  initModEngine();

  /* 7. Per-channel sources and transport bar. */
  initSources();
  initTransport();

  /* 8. Capture, snapshots, performance takes, codec mosh, and offline WebCodecs renderer. */
  initRecorder();
  initStills();
  initPopout();
  initSnapshots();
  initPerfTake();
  initCodecMosh();
  initOfflineRender();

  /* 9. Presets, MIDI, keyboard/drag-drop, and autosave. */
  initPresets();
  initMidiIO();
  initKeyboardAndDrops();
  initAutosave();

  /* 10. UI construction and event wiring. */
  initChainRail();
  initModMatrix();
  buildPanel();
  buildMixStrip(openModMenu);
  buildModPage();
  buildPerformDock();
  initDocksAndShell();
  buildProbeUI();
  initHelpUI();

  setActiveChan("A");
  syncChanInputUI();
  renderChain();
  loadCollapse();
  loadSectionOrder();
  refreshStageLeds();
  setInterval(refreshStageLeds, 400);
  renderRoutes();
  startPanelTimers();

  /* 11. Opening testcard patch or autosave restore. */
  openingPatch();
  histStack.length = 0;
  const resumed = restoreAutosave();
  sizeCanvas();

  /* 12. Synchronous global contracts (bendr-desktop, BENDR_API, headless CLI, diagnostics). */
  window.onMidi = onMidi;
  window.__getOutputStream = getOutputStream;
  window.__tick = doTick;
  window.BENDR_API = BENDR_API;
  window.__bendr = createHeadlessBridge();
  window.__pcur = (id, ch) => getCur(id, ch);
  window.__dbg = () => ({
    chan: state.activeChan,
    ...Object.fromEntries(CHANNELS.map((ch) => [
      ch,
      {
        mode: SRC[ch].mode,
        rs: SRC[ch].video.readyState,
        has: SRC[ch].has,
        spd: SRC[ch].speed,
        rate: SRC[ch].video.playbackRate,
      },
    ])),
  });

  /* 13. Mount link/media UI and emit BENDR_API ready. */
  initApi();

  /* 14. Start render loop and first-run epilepsy notice. */
  startRenderLoop();
  if (!resumed) toast("BENDR ready — drop a video anywhere, press / to search the panel, H for help");
  firstRunNotice();
}

boot();
