/* Deterministic Mulberry32 PRNG for reproducible offline and headless rendering. */

export function createPrng(seed = 1) {
  let sd = (Number(seed) >>> 0);
  return function next() {
    sd = (sd + 0x6D2B79F5) >>> 0;
    let t = sd;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
