/* Pure-JS thin-lens CoC, disc PSF, PSF mixture validation, and CRT convergence/lag math
   ported from mediaphys/{lens,glare,tube,crt}.py. */

export function cocDiameterPx(fMm, nStop, focusM, subjectM, sensorWMm = 36.0, widthPx = 1280) {
  const f = Number(fMm);
  const n = Number(nStop);
  const s1 = Number(focusM) * 1000.0;
  const s2 = Number(subjectM) * 1000.0;
  if (!(f > 0 && n > 0 && sensorWMm > 0 && widthPx > 0)) {
    throw new Error("Lens parameters must be positive");
  }
  if (!(s1 > f)) throw new Error("Focus distance must exceed focal length");
  if (!(s2 > 0)) throw new Error("Subject distance must be positive");
  const cMm = !Number.isFinite(s2)
    ? ((f / n) * f / (s1 - f))
    : ((f / n) * f * Math.abs(s2 - s1) / (s2 * (s1 - f)));
  return cMm * (widthPx / sensorWMm);
}

/**
 * 4x-supersampled uniform circular / cat-eye bokeh PSF matching mediaphys/lens.py disc_psf().
 */
export function buildDiscPsf(diamPx, catEye = 0.0) {
  const d = Number(diamPx) || 0;
  if (d <= 1.0) {
    return { ksize: 1, data: new Float32Array([1.0]) };
  }
  const r = 0.5 * d;
  const r2 = r * r;
  let ksize = Math.ceil(d) + 2;
  if (ksize % 2 === 0) ksize += 1;
  const c = Math.floor(ksize / 2);
  const ce = Math.max(0.0, Math.min(0.99, Number(catEye) || 0));
  const sub = [-0.375, -0.125, 0.125, 0.375];
  const data = new Float32Array(ksize * ksize);
  let sum = 0.0;

  for (let iy = 0; iy < ksize; iy++) {
    const cy = iy - c;
    for (let ix = 0; ix < ksize; ix++) {
      const cx = ix - c;
      let hits = 0;
      for (let sy = 0; sy < 4; sy++) {
        const py = cy + sub[sy];
        for (let sx = 0; sx < 4; sx++) {
          const px = cx + sub[sx];
          const inMain = (px * px + py * py) <= r2;
          const inCat = ce <= 0 || (((px - ce * r) * (px - ce * r) + py * py) <= r2);
          if (inMain && inCat) hits++;
        }
      }
      const w = hits / 16.0;
      data[iy * ksize + ix] = w;
      sum += w;
    }
  }
  if (sum > 0) {
    const inv = 1.0 / sum;
    for (let i = 0; i < data.length; i++) data[i] *= inv;
  } else {
    data[c * ksize + c] = 1.0;
  }
  return { ksize, data };
}

export function validatePsfMix(components) {
  if (!Array.isArray(components) || components.length === 0) {
    throw new Error("psf_mix requires at least one (weight, sigma) component");
  }
  let sumW = 0;
  const out = [];
  for (const item of components) {
    const w = Number(item[0]);
    const sigma = Number(item[1]);
    if (!(w >= 0) || !(sigma >= 0)) {
      throw new Error(`Invalid psf_mix component [${w}, ${sigma}]`);
    }
    sumW += w;
    out.push([w, sigma]);
  }
  if (Math.abs(sumW - 1.0) > 1e-6) {
    throw new Error(`psf_mix weights must sum to 1.0 (got ${sumW})`);
  }
  return out;
}

export const DEFAULT_TUBE_RHO = [0.50, 0.32, 0.22];
export const DEFAULT_CRT_STATIC = [[1.6, 0.0], [0.0, 0.0], [-1.6, 0.0]];
export const DEFAULT_CRT_DYNAMIC = [[4.5, 1.2], [0.0, 0.0], [-4.5, -1.2]];

export function crtParamsFromStrength(strength, widthPx = 1280) {
  const sf = Math.max(0.0, Number(strength) || 0);
  if (sf === 0.0) {
    return {
      rho_rgb: [0, 0, 0],
      static_px: [[0, 0], [0, 0], [0, 0]],
      dynamic_px: [[0, 0], [0, 0], [0, 0]],
      halo: 0.0,
      halo_sigma_px: 0.0,
    };
  }
  const scale = widthPx / 1280.0;
  const sClamp = Math.min(1.0, sf);
  return {
    rho_rgb: DEFAULT_TUBE_RHO.map((r) => r * sClamp),
    static_px: DEFAULT_CRT_STATIC.map(([x, y]) => [x * sf * scale, y * sf * scale]),
    dynamic_px: DEFAULT_CRT_DYNAMIC.map(([x, y]) => [x * sf * scale, y * sf * scale]),
    halo: 0.12 * Math.min(1.0, sf / 0.2),
    halo_sigma_px: 7.0 * (0.6 + 0.4 * sClamp) * scale,
  };
}

export function prerollFrames(rhoRgb, tol = 1e-3) {
  const maxRho = Math.max(...rhoRgb.map(Number));
  if (!(maxRho > 0)) return 0;
  return Math.ceil(Math.log(tol) / Math.log(maxRho));
}
