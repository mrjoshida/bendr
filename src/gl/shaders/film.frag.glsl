uniform sampler2D u_lin;
uniform sampler2D u_halCore;
uniform sampler2D u_halMid;
uniform sampler2D u_halWide;
uniform sampler2D u_grainTex;
uniform float u_halStrength;
uniform float u_warmth;
uniform float u_toe;
uniform float u_vignette;
uniform float u_grainAmp;
uniform float u_grainChroma;
uniform float u_blackGuard;
uniform float u_outLinear;

vec3 softShoulder(vec3 x) {
  vec3 s = 0.52 + 0.48 * tanh((x - 0.52) / 0.85);
  return mix(x, s, step(vec3(0.52), x));
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec4 linA = texture(u_lin, uv);
  float srcMax = linA.a;
  if (u_blackGuard <= 1e-5 || srcMax <= 1e-5) {
    O = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  float core = texture(u_halCore, uv).r;
  float mid  = texture(u_halMid,  uv).r;
  float wide = texture(u_halWide, uv).r;
  vec3 hal = 0.48 * core * vec3(1.00, 0.36, 0.04)
           + 0.36 * mid  * vec3(1.00, 0.13, 0.015)
           + 0.16 * wide * vec3(1.00, 0.04, 0.005);
  vec3 col = linA.rgb + u_halStrength * hal;

  /* Column-major GLSL mat3 for Kodak 2383 crosstalk matrix (matching film_stock_gl.py lines 286-291). */
  mat3 M_2383 = mat3(
    1.04, -0.02, -0.04,
    0.01,  1.04,  0.02,
   -0.05, -0.02,  0.96
  );
  vec3 printCol = max(M_2383 * col, 0.0);
  col = mix(col, printCol, u_warmth);

  float mxH = max(col.r, max(col.g, col.b));
  float lumaLin = dot(col, vec3(0.2126, 0.7152, 0.0722));
  float satRoll = smoothstep(1.05, 3.60, mxH) * 0.38;
  col = mix(col, vec3(lumaLin) * vec3(1.02, 1.00, 0.96), satRoll);

  col = softShoulder(max(col, 0.0));
  if (u_outLinear > 0.5) {
    O = vec4(col * clamp(u_blackGuard, 0.0, 1.0), 1.0);
    return;
  }
  vec3 c_srgb = clamp(linearToSrgb(col), 0.0, 1.0);

  c_srgb = clamp(c_srgb + u_toe * vec3(1.0, 0.86, 0.72) * u_blackGuard, 0.0, 1.0);

  vec2 vd = (uv - 0.5) * vec2(1.0, 0.5625);
  float r2 = dot(vd, vd);
  float cos4 = pow(1.0 / (1.0 + 1.15 * r2), 2.0);
  c_srgb *= mix(1.0, cos4, clamp(u_vignette * 2.1, 0.0, 0.55));

  if (u_grainAmp > 1e-5) {
    vec3 gRaw = texture(u_grainTex, uv).rgb;
    float gLum = (0.25 * gRaw.r + 0.55 * gRaw.g + 0.20 * gRaw.b) * 1.57135;
    vec3 grain_rgb = ((1.0 - u_grainChroma) * vec3(gLum) + u_grainChroma * gRaw) * 1.10;
    float Y = dot(c_srgb, vec3(0.2126, 0.7152, 0.0722));
    float bell = pow(clamp(Y, 0.0, 1.0), 0.55) * pow(clamp(1.0 - Y, 0.0, 1.0), 1.35) * 2.95;
    float mask = (0.14 * smoothstep(0.006, 0.055, Y) + 0.86 * bell) * u_blackGuard;
    c_srgb = clamp(c_srgb + grain_rgb * u_grainAmp * mask, 0.0, 1.0);
  }

  c_srgb *= clamp(u_blackGuard, 0.0, 1.0);
  O = vec4(clamp(c_srgb, 0.0, 1.0), 1.0);
}
