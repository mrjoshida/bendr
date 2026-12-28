/* Deterministic Mulberry32 PRNG for reproducible offline and headless rendering. */

let _runtimeSeed = null;
let _runtimeRng = null;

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

export function setRuntimeSeed(seed) {
  if (seed === null || seed === undefined) {
    _runtimeSeed = null;
    _runtimeRng = null;
    return null;
  }
  const n = Number(seed);
  if (!Number.isFinite(n)) throw new Error("Invalid runtime seed: " + seed);
  _runtimeSeed = n >>> 0;
  _runtimeRng = createPrng(_runtimeSeed);
  return _runtimeSeed;
}

export function getRuntimeSeed() {
  return _runtimeSeed;
}

export function resetRuntimeRng() {
  if (_runtimeSeed !== null) {
    _runtimeRng = createPrng(_runtimeSeed);
  }
}

export function runtimeRandom() {
  return _runtimeRng ? _runtimeRng() : Math.random();
}
