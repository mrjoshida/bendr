/* Physical film stock presets ported from workspace/film_kit/film_stock_gl.py (lines 23-78). */

export const FILM_STOCK_NAMES = [
  "off",
  "vision3_250d",
  "vision3_500t",
  "pilot_16mm_pro",
  "kodak_2383_warm",
];

export const FILM_PRESETS = {
  vision3_250d: {
    hdr_boost: 0.45,
    mtf: 0.14,
    hal_thresh: 0.58,
    hal_strength: 0.24,
    warmth: 0.18,
    toe: 0.0020,
    vignette: 0.11,
    grain_amp: 0.022,
    grain_size: 0.92,
    grain_chroma: 0.24,
    black_guard: 1.0,
  },
  vision3_500t: {
    hdr_boost: 0.60,
    mtf: 0.20,
    hal_thresh: 0.48,
    hal_strength: 0.36,
    warmth: 0.24,
    toe: 0.0030,
    vignette: 0.13,
    grain_amp: 0.028,
    grain_size: 1.05,
    grain_chroma: 0.26,
    black_guard: 1.0,
  },
  pilot_16mm_pro: {
    hdr_boost: 0.72,
    mtf: 0.28,
    hal_thresh: 0.44,
    hal_strength: 0.44,
    warmth: 0.26,
    toe: 0.0045,
    vignette: 0.16,
    grain_amp: 0.036,
    grain_size: 1.35,
    grain_chroma: 0.28,
    black_guard: 1.0,
  },
  kodak_2383_warm: {
    hdr_boost: 0.50,
    mtf: 0.12,
    hal_thresh: 0.54,
    hal_strength: 0.28,
    warmth: 0.36,
    toe: 0.0025,
    vignette: 0.14,
    grain_amp: 0.024,
    grain_size: 0.95,
    grain_chroma: 0.22,
    black_guard: 1.0,
  },
};

export function resolveFilmPreset(stockIndex, overrides = null) {
  const idx = Math.round(Number(stockIndex) || 0);
  const name = FILM_STOCK_NAMES[idx] || "off";
  const base = FILM_PRESETS[name] ? { ...FILM_PRESETS[name], name } : {
    name: "off",
    hdr_boost: 0,
    mtf: 0,
    hal_thresh: 0.55,
    hal_strength: 0,
    warmth: 0,
    toe: 0,
    vignette: 0,
    grain_amp: 0,
    grain_size: 1.0,
    grain_chroma: 0.25,
    black_guard: 1.0,
  };
  if (overrides && typeof overrides === "object") {
    for (const [k, v] of Object.entries(overrides)) {
      if (v !== undefined && v !== null && k in base && k !== "name") base[k] = Number(v);
    }
  }
  return base;
}
