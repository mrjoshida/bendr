/* Periodic localStorage patch autosave and session recovery. */
import { hooks } from "../core/hooks.js";
import { serializePatch, restoreState } from "../presets/serializer.js";
import { pushHistory } from "../presets/undo.js";

let autosaveLastJson = "";

export function writeAutosave() {
  try {
    let st = serializePatch({ orig: false });
    let body = JSON.stringify(st);
    if (body.length > 2.5e6 && st.perfTake) {
      st = serializePatch({ take: false });
      body = JSON.stringify(st);
    }
    if (body === autosaveLastJson) return;
    autosaveLastJson = body;
    localStorage.setItem("bendr.autosave", '{"t":' + Date.now() + ',"st":' + body + "}");
  } catch (_) {}
}

export function restoreAutosave() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem("bendr.autosave") || "null"); } catch (_) {}
  if (!saved || !saved.st) return false;
  if (Date.now() - (saved.t || 0) > 12 * 3600 * 1000) return false;
  try {
    pushHistory();
    restoreState(saved.st);
    hooks.toast("Picked up where you left off \u2014 press Z for a clean start");
    return true;
  } catch (_) {
    return false;
  }
}

export function initAutosave() {
  setInterval(writeAutosave, 7000);
  window.addEventListener("beforeunload", writeAutosave);
}
