/* Composed GLSL ES 3.00 shader sources imported from raw .glsl files via esbuild. */
import VS_RAW from "./shaders/quad.vert.glsl";
import COMMON_RAW from "./shaders/common.glsl";
import KEYFN_RAW from "./shaders/key.glsl";
import GRAINFN_RAW from "./shaders/grain.glsl";
import BLENDFN_RAW from "./shaders/blend.glsl";
import FS_FB_RAW from "./shaders/fb.frag.glsl";
import FS_MIX_RAW from "./shaders/mix.frag.glsl";
import VS_SCAN_RAW from "./shaders/scan.vert.glsl";
import FS_SCAN_RAW from "./shaders/scan.frag.glsl";
import FS_PHOS_RAW from "./shaders/phos.frag.glsl";
import FS_FIELD_RAW from "./shaders/field.frag.glsl";
import FS_DCT_RAW from "./shaders/dct.frag.glsl";
import FS_TDISP_RAW from "./shaders/tdisp.frag.glsl";
import FS_SIG_RAW from "./shaders/sig.frag.glsl";
import FS_COL_RAW from "./shaders/col.frag.glsl";
import FS_CRT_RAW from "./shaders/crt.frag.glsl";
import FS_GLITCH_RAW from "./shaders/glitch.frag.glsl";
import FS_FLOW_RAW from "./shaders/flow.frag.glsl";
import FS_LAB_RAW from "./shaders/lab.frag.glsl";
import FS_GEN_RAW from "./shaders/gen.frag.glsl";
import FS_MULTI_RAW from "./shaders/multi.frag.glsl";
import FS_COPY_RAW from "./shaders/copy.frag.glsl";
import FS_LAYER_RAW from "./shaders/layer.frag.glsl";
import FS_TILE_RAW from "./shaders/tile.frag.glsl";
import FS_GRADE_RAW from "./shaders/grade.frag.glsl";
import FS_UNPACK16_RAW from "./shaders/unpack16.frag.glsl";
import FS_UNPACK_F32P_RAW from "./shaders/unpack_f32p.frag.glsl";
import FS_GAUSS1D_RAW from "./shaders/gauss1d.frag.glsl";
import FS_FILM_LIN_HDR_RAW from "./shaders/film_lin_hdr.frag.glsl";
import FS_FILM_MTF_RAW from "./shaders/film_mtf.frag.glsl";
import FS_FILM_EXCITE_RAW from "./shaders/film_excite.frag.glsl";
import FS_FILM_GRAIN_GEN_RAW from "./shaders/film_grain_gen.frag.glsl";
import FS_FILM_GRAIN_BLUR_RAW from "./shaders/film_grain_blur.frag.glsl";
import FS_FILM_FINAL_RAW from "./shaders/film.frag.glsl";
import FS_TAPE_RAW from "./shaders/tape.frag.glsl";
import FS_DISC_PSF_RAW from "./shaders/disc_psf.frag.glsl";
import FS_PSF_MIX_RAW from "./shaders/psf_mix.frag.glsl";
import FS_LEAK_RAW from "./shaders/leak.frag.glsl";
import FS_SHUTTER_ACC_RAW from "./shaders/shutter_acc.frag.glsl";

export const VS = VS_RAW;
export const COMMON = COMMON_RAW;
export const KEYFN = KEYFN_RAW;
export const GRAINFN = GRAINFN_RAW;
export const BLENDFN = BLENDFN_RAW;
export const FS_FB = COMMON + KEYFN + GRAINFN + FS_FB_RAW;
export const FS_MIX = COMMON + KEYFN + BLENDFN + FS_MIX_RAW;
export const VS_SCAN = VS_SCAN_RAW;
export const FS_SCAN = FS_SCAN_RAW;
export const FS_PHOS = FS_PHOS_RAW;
export const FS_FIELD = COMMON + FS_FIELD_RAW;
export const FS_DCT = COMMON + FS_DCT_RAW;
export const FS_TDISP = COMMON + FS_TDISP_RAW;
export const FS_SIG = COMMON + FS_SIG_RAW;
export const FS_COL = COMMON + FS_COL_RAW;
export const FS_CRT = COMMON + GRAINFN + FS_CRT_RAW;
export const FS_GLITCH = COMMON + FS_GLITCH_RAW;
export const FS_FLOW = COMMON + FS_FLOW_RAW;
export const FS_LAB = COMMON + FS_LAB_RAW;
export const FS_GEN = COMMON + FS_GEN_RAW;
export const FS_MULTI = COMMON + FS_MULTI_RAW;
export const FS_COPY = COMMON + FS_COPY_RAW;
export const FS_LAYER = COMMON + KEYFN + BLENDFN + FS_LAYER_RAW;
export const FS_TILE = COMMON + FS_TILE_RAW;
export const FS_GRADE = COMMON + FS_GRADE_RAW;
export const FS_UNPACK16 = FS_UNPACK16_RAW;
export const FS_UNPACK_F32P = FS_UNPACK_F32P_RAW;
export const FS_GAUSS1D = COMMON + FS_GAUSS1D_RAW;
export const FS_FILM_LIN_HDR = COMMON + FS_FILM_LIN_HDR_RAW;
export const FS_FILM_MTF = COMMON + FS_FILM_MTF_RAW;
export const FS_FILM_EXCITE = COMMON + FS_FILM_EXCITE_RAW;
export const FS_FILM_GRAIN_GEN = COMMON + FS_FILM_GRAIN_GEN_RAW;
export const FS_FILM_GRAIN_BLUR = COMMON + FS_FILM_GRAIN_BLUR_RAW;
export const FS_FILM_FINAL = COMMON + FS_FILM_FINAL_RAW;
export const FS_TAPE = COMMON + FS_TAPE_RAW;
export const FS_DISC_PSF = COMMON + FS_DISC_PSF_RAW;
export const FS_PSF_MIX = COMMON + FS_PSF_MIX_RAW;
export const FS_LEAK = COMMON + FS_LEAK_RAW;
export const FS_SHUTTER_ACC = COMMON + FS_SHUTTER_ACC_RAW;

export const SHADER_FILES = {
  "VS": "quad.vert.glsl",
  "COMMON": "common.glsl",
  "KEYFN": "key.glsl",
  "GRAINFN": "grain.glsl",
  "BLENDFN": "blend.glsl",
  "FS_FB": "fb.frag.glsl",
  "FS_MIX": "mix.frag.glsl",
  "VS_SCAN": "scan.vert.glsl",
  "FS_SCAN": "scan.frag.glsl",
  "FS_PHOS": "phos.frag.glsl",
  "FS_FIELD": "field.frag.glsl",
  "FS_DCT": "dct.frag.glsl",
  "FS_TDISP": "tdisp.frag.glsl",
  "FS_SIG": "sig.frag.glsl",
  "FS_COL": "col.frag.glsl",
  "FS_CRT": "crt.frag.glsl",
  "FS_GLITCH": "glitch.frag.glsl",
  "FS_FLOW": "flow.frag.glsl",
  "FS_LAB": "lab.frag.glsl",
  "FS_GEN": "gen.frag.glsl",
  "FS_MULTI": "multi.frag.glsl",
  "FS_COPY": "copy.frag.glsl",
  "FS_LAYER": "layer.frag.glsl",
  "FS_TILE": "tile.frag.glsl",
  "FS_GRADE": "grade.frag.glsl",
  "FS_UNPACK16": "unpack16.frag.glsl",
  "FS_UNPACK_F32P": "unpack_f32p.frag.glsl",
  "FS_GAUSS1D": "gauss1d.frag.glsl",
  "FS_FILM_LIN_HDR": "film_lin_hdr.frag.glsl",
  "FS_FILM_MTF": "film_mtf.frag.glsl",
  "FS_FILM_EXCITE": "film_excite.frag.glsl",
  "FS_FILM_GRAIN_GEN": "film_grain_gen.frag.glsl",
  "FS_FILM_GRAIN_BLUR": "film_grain_blur.frag.glsl",
  "FS_FILM_FINAL": "film.frag.glsl",
  "FS_TAPE": "tape.frag.glsl",
  "FS_DISC_PSF": "disc_psf.frag.glsl",
  "FS_PSF_MIX": "psf_mix.frag.glsl",
  "FS_LEAK": "leak.frag.glsl",
  "FS_SHUTTER_ACC": "shutter_acc.frag.glsl"
};
