/* Public BENDR interchange contract — pure, zero-DOM, zero-WebGL ES module. */
import {
  clone, GRADE_NEUTRAL, GRADE_CORRECT, GRADE_DAMAGE, PAL_METHODS, DITHER_KINDS,
  SWAP_ORDERS, ISO_CHANNELS, DEFAULT_RESTRICT, hexToRgb, rgbToHex, oklabToRgb,
  spotRgb, sortedPalette, paletteString, paletteFrom, gradeUniforms, gradeIsNeutral,
} from "./grade_math.js";
import {
  GUARD_MODES, GUARD_EDGES, GUARD_EDGE_MODE, GUARD_FEATURES, GUARD_BY_ID,
  guardDefault, guardNormalize, guardAllowed, guardEdgeMode, covers, overscan,
  clampCover, guardChannel, guardMaster, guardString, guardParse,
} from "./guard_math.js";
import {
  CHANNELS, BENDS, SWITCHES, parseKey, takeVersion, takeNormalize, takeLength,
  takeIndex, takeSample, takeCursor, takeKeys, takeDiff, takeLane, takeSetLane,
  takeClearKey, takeRestoreKey, takeOverdub, takeSlice, SOURCE_KINDS,
  sourceNormalize, sourceKey,
} from "./take.js";
import {
  HASH_FULL_LIMIT, HASH_SLICE, contentHash, mediaKindOf, mediaRefNormalize,
  isPatch, patchMedia, describePatch,
} from "./media_hash.js";
import {
  AUTOMATE_META_KEYS, MUSICAL_AUTOMATE_TRIGGER_KEYS, roundHalfToEven,
  beatGridFromDict, resolveMusicalFrame, frameToMusicalPos, indexSections,
  resolveSectionFrame, beatsToFrames, resolveVocalCue, ahdEnvelope,
  nearest, prevBefore, nextAfter, frameToS, sToFrame,
  isMusicalAutomate, compileMusicalAutomate,
} from "./timing.js";

export const FORMAT = {
  patch: 5,
  perf: 2,
  api: 1,
  module: 1,
};

export const BENDR_INTERCHANGE = {
  FORMAT, CHANNELS, clone,
  GRADE_NEUTRAL, GRADE_CORRECT, GRADE_DAMAGE, PAL_METHODS, DITHER_KINDS, SWAP_ORDERS, ISO_CHANNELS,
  DEFAULT_RESTRICT, hexToRgb, rgbToHex, oklabToRgb, spotRgb, sortedPalette, paletteString, paletteFrom,
  gradeUniforms, gradeIsNeutral,
  GUARD_MODES, GUARD_EDGES, GUARD_EDGE_MODE, GUARD_FEATURES, GUARD_BY_ID,
  guardDefault, guardNormalize, guardAllowed, guardEdgeMode, covers, overscan, clampCover,
  guardChannel, guardMaster, guardString, guardParse,
  BENDS, SWITCHES, parseKey, takeVersion, takeNormalize, takeLength, takeIndex, takeSample, takeCursor,
  takeKeys, takeDiff, takeLane, takeSetLane, takeClearKey, takeRestoreKey, takeOverdub, takeSlice,
  SOURCE_KINDS, sourceNormalize, sourceKey,
  HASH_FULL_LIMIT, HASH_SLICE, contentHash, mediaKindOf, mediaRefNormalize,
  isPatch, patchMedia, describePatch,
  AUTOMATE_META_KEYS, MUSICAL_AUTOMATE_TRIGGER_KEYS, roundHalfToEven,
  beatGridFromDict, resolveMusicalFrame, frameToMusicalPos, indexSections,
  resolveSectionFrame, beatsToFrames, resolveVocalCue, ahdEnvelope,
  nearest, prevBefore, nextAfter, frameToS, sToFrame,
  isMusicalAutomate, compileMusicalAutomate,
};

export default BENDR_INTERCHANGE;
