uniform sampler2D u_linOrig;
uniform sampler2D u_blurH;
uniform vec2 u_dir;
uniform float u_sigma;
uniform int u_radius;
uniform float u_mtf;

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec4 orig = texture(u_linOrig, uv);
  if (u_mtf <= 1e-5) {
    O = orig;
    return;
  }
  float inv2s2 = -0.5 / max(u_sigma * u_sigma, 1e-4);
  vec3 acc = vec3(0.0);
  float wsum = 0.0;
  for (int i = -6; i <= 6; i++) {
    if (i < -u_radius || i > u_radius) continue;
    float fi = float(i);
    float w = exp(fi * fi * inv2s2);
    acc += texture(u_blurH, clamp(uv + u_dir * fi, 0.0, 1.0)).rgb * w;
    wsum += w;
  }
  vec3 blur = acc / max(wsum, 1e-6);
  vec3 hi = orig.rgb - blur;
  vec3 res = max(orig.rgb - hi * u_mtf, 0.0);
  O = vec4(res, orig.a);
}
