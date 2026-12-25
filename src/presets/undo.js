/* Undo / redo history stack and pointer-gesture coalescing. */
import { state } from "../core/state.js";
import { hooks } from "../core/hooks.js";

export const histStack = [];
export const redoStack = [];
let gestureArmed = false;

export function pushHistory() {
  histStack.push(hooks.captureState());
  if (histStack.length > 24) histStack.shift();
  redoStack.length = 0;
  state.patchDirty++;
}

export function armGesture() {
  if (gestureArmed) return;
  gestureArmed = true;
  pushHistory();
  if (typeof window !== "undefined") {
    const done = () => {
      gestureArmed = false;
      window.removeEventListener("pointerup", done);
    };
    window.addEventListener("pointerup", done);
  } else {
    gestureArmed = false;
  }
}

export function undo() {
  const st = histStack.pop();
  if (!st) {
    hooks.toast("Nothing left to undo");
    return;
  }
  redoStack.push(hooks.captureState());
  if (redoStack.length > 24) redoStack.shift();
  hooks.restoreState(st);
}

export function redo() {
  const st = redoStack.pop();
  if (!st) {
    hooks.toast("Nothing to redo");
    return;
  }
  histStack.push(hooks.captureState());
  hooks.restoreState(st);
}
