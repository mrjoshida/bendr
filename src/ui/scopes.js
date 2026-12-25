/* Signal probe selector (Picture / Sync Trace / Line State) for the SCOPE dock. */
import { state } from "../core/state.js";

export const PROBES = [
  { v: 0, name: "PICTURE", note: "Normal output." },
  {
    v: 1,
    name: "SYNC TRACE",
    note: "The per-scanline horizontal displacement the sync model is producing this frame, drawn as a trace against a centre line. Every shear, every loss of lock and every recovery is visible as a shape here before it is visible in the picture.",
  },
  {
    v: 2,
    name: "LINE STATE",
    note: "The other three values the sync model hands the GPU per scanline: AGC gain in red, noise gain in green, and lost high-frequency detail in blue. Bands and drifts in this are what the tape controls are actually doing.",
  },
];

export function buildProbeUI() {
  const row = document.getElementById("probeRow");
  const note = document.getElementById("probeNote");
  if (!row) return;
  row.innerHTML = "";
  const refresh = () => {
    for (const b of row.children) b.classList.toggle("on", +b.dataset.v === state.switches.probeMode);
    const p = PROBES.find((x) => x.v === state.switches.probeMode);
    if (note) note.textContent = p ? p.note : "";
  };
  for (const p of PROBES) {
    const b = document.createElement("button");
    b.textContent = p.name;
    b.dataset.v = p.v;
    b.onclick = () => { state.switches.probeMode = p.v; refresh(); };
    row.appendChild(b);
  }
  refresh();
}
