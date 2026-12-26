/* Text & geometric shape 2D canvas generator (with modulatable numeric parameters). */
import { state, getBase, setBase } from "../core/state.js";

export const FONTS = {
  mono: '"SF Mono", ui-monospace, Menlo, monospace',
  sans: '"Helvetica Neue", Helvetica, Arial, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  cond: '"Arial Narrow", "Helvetica Neue Condensed", sans-serif',
  impact: 'Impact, "Haettenschweiler", sans-serif',
  courier: '"Courier New", Courier, monospace',
  times: '"Times New Roman", Times, serif',
  georgia: 'Georgia, serif',
  garamond: 'Garamond, "EB Garamond", serif',
  palatino: 'Palatino, "Palatino Linotype", serif',
  baskerville: 'Baskerville, "Libre Baskerville", serif',
  didot: 'Didot, "Bodoni MT", serif',
  futura: 'Futura, "Century Gothic", sans-serif',
  gill: '"Gill Sans", "Gill Sans MT", sans-serif',
  optima: 'Optima, Candara, sans-serif',
  avenir: 'Avenir, "Avenir Next", sans-serif',
  verdana: 'Verdana, Geneva, sans-serif',
  tahoma: 'Tahoma, Geneva, sans-serif',
  trebuchet: '"Trebuchet MS", sans-serif',
  rockwell: 'Rockwell, "Courier Bold", serif',
  copperplate: 'Copperplate, "Copperplate Gothic Light", fantasy',
  papyrus: 'Papyrus, fantasy',
  chalkduster: 'Chalkduster, fantasy',
  marker: '"Marker Felt", fantasy',
  bradley: '"Bradley Hand", cursive',
  snell: '"Snell Roundhand", cursive',
  zapfino: 'Zapfino, cursive',
  andale: '"Andale Mono", monospace',
  menlo: 'Menlo, monospace',
  monaco: 'Monaco, monospace',
  cursive: 'cursive',
  fantasy: 'fantasy',
  system: 'system-ui, -apple-system, sans-serif',
};

export const TXT_PARAM = {
  size: "txtSize", track: "txtTrack", x: "txtX", y: "txtY", rot: "txtRot",
  scrollX: "txtScrollX", scrollY: "txtScrollY", repeat: "txtRepeat", outline: "txtOutline",
  shpCount: "shpCount", shpSize: "shpSize", shpX: "shpX", shpY: "shpY", shpSpin: "shpSpin",
  shpStroke: "shpStroke", shpPulse: "shpPulse",
};

export const TXT_CTRL = [
  ["txtBody", "body", "s"], ["txtFont", "font", "s"], ["txtSize", "size", "f"], ["txtTrack", "track", "f"],
  ["txtX", "x", "f"], ["txtY", "y", "f"], ["txtRot", "rot", "f"], ["txtScrollX", "scrollX", "f"], ["txtScrollY", "scrollY", "f"],
  ["txtRepeat", "repeat", "f"], ["txtInk", "ink", "s"], ["txtBg", "bg", "s"], ["txtOutline", "outline", "f"],
  ["shpKind", "shape", "s"], ["shpCount", "shpCount", "f"], ["shpSize", "shpSize", "f"], ["shpX", "shpX", "f"], ["shpY", "shpY", "f"],
  ["shpSpin", "shpSpin", "f"], ["shpFill", "shpFill", "s"], ["shpStroke", "shpStroke", "f"], ["shpPulse", "shpPulse", "f"],
];

export function drawTextSource(S, t) {
  const g = S.pat, W = S.patCanvas.width, H = S.patCanvas.height;
  const cc = state.chanCur[S.ch];
  const T = S.textLive || (S.textLive = {});
  Object.assign(T, S.text);
  for (const k in TXT_PARAM) T[k] = cc[TXT_PARAM[k]];
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = T.bg;
  g.fillRect(0, 0, W, H);

  if (T.shape !== "none") {
    const n = Math.max(1, Math.round(T.shpCount));
    const pulse = 1 + T.shpPulse * 0.45 * Math.sin(t * 3.1);
    for (let i = 0; i < n; i++) {
      const f = n === 1 ? 0 : i / (n - 1);
      g.save();
      g.translate(T.shpX * W, T.shpY * H);
      g.rotate(T.shpSpin * t + f * Math.PI * 2 / Math.max(1, n));
      const sz = T.shpSize * H * pulse * (1 - f * 0.55);
      g.fillStyle = T.shpFill;
      g.strokeStyle = T.shpFill;
      g.lineWidth = T.shpStroke;
      const stroked = T.shpStroke > 0.2;
      g.beginPath();
      switch (T.shape) {
        case "circle": g.arc(0, 0, sz, 0, 7); break;
        case "ring": g.arc(0, 0, sz, 0, 7); g.arc(0, 0, sz * 0.55, 0, 7); break;
        case "rect": g.rect(-sz, -sz * 0.62, sz * 2, sz * 1.24); break;
        case "tri": g.moveTo(0, -sz); g.lineTo(sz * 0.87, sz * 0.5); g.lineTo(-sz * 0.87, sz * 0.5); g.closePath(); break;
        case "cross": g.rect(-sz, -sz * 0.18, sz * 2, sz * 0.36); g.rect(-sz * 0.18, -sz, sz * 0.36, sz * 2); break;
        case "bars": for (let b = 0; b < 8; b++) g.rect(-sz + b * sz / 4, -sz, sz / 8, sz * 2); break;
        case "grid": for (let b = -4; b <= 4; b++) { g.rect(b * sz / 4 - sz * 0.02, -sz, sz * 0.04, sz * 2); g.rect(-sz, b * sz / 4 - sz * 0.02, sz * 2, sz * 0.04); } break;
        case "rings": for (let b = 1; b <= 6; b++) { g.moveTo(sz * b / 6, 0); g.arc(0, 0, sz * b / 6, 0, 7); } break;
        case "starburst": for (let b = 0; b < 16; b++) { const a = b * Math.PI / 8; g.moveTo(0, 0); g.lineTo(Math.cos(a) * sz, Math.sin(a) * sz); } break;
      }
      if (T.shape === "rings" || T.shape === "starburst" || stroked) { g.lineWidth = Math.max(1, T.shpStroke || 2); g.stroke(); }
      else g.fill();
      g.restore();
    }
  }

  const body = (T.body || "").split("\n");
  if (body.length && body.join("").length) {
    const px = Math.max(4, T.size * H);
    g.font = "bold " + px + "px " + (FONTS[T.font] || FONTS.mono);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = T.ink;
    g.strokeStyle = T.ink;
    g.lineWidth = T.outline;
    const reps = Math.max(1, Math.round(T.repeat));
    for (let r = 0; r < reps; r++) {
      g.save();
      const ox = ((T.x + T.scrollX * t) % 1 + 1) % 1;
      const oy = ((T.y + T.scrollY * t) % 1 + 1) % 1;
      g.translate(ox * W, oy * H + (r - (reps - 1) / 2) * px * 1.35 * Math.max(1, reps > 1 ? 1.2 : 1));
      g.rotate(T.rot * Math.PI / 180);
      body.forEach((line, li) => {
        const yy = (li - (body.length - 1) / 2) * px * 1.15;
        if (T.track !== 0) {
          const chars = [...line];
          const sp = T.track * px;
          let total = 0;
          for (const c of chars) total += g.measureText(c).width + sp;
          let cx = -total / 2;
          for (const c of chars) {
            const w = g.measureText(c).width;
            if (T.outline > 0.2) g.strokeText(c, cx + w / 2, yy);
            else g.fillText(c, cx + w / 2, yy);
            cx += w + sp;
          }
        } else {
          if (T.outline > 0.2) g.strokeText(line, 0, yy);
          else g.fillText(line, 0, yy);
        }
      });
      g.restore();
    }
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
}

export function applyTextObject(ch, textObj, dstText) {
  if (!textObj) return;
  for (const k in textObj) {
    if (TXT_PARAM[k]) setBase(TXT_PARAM[k], +textObj[k], ch);
    else dstText[k] = textObj[k];
  }
}

export function readTextParamVal(key, ch, textObj) {
  return TXT_PARAM[key] ? getBase(TXT_PARAM[key], ch) : textObj[key];
}
