uniform sampler2D u_tex;
uniform sampler2D u_psfTex;
uniform int u_ksize;
uniform float u_linearize;
uniform float u_delinearize;

float reflectIdx(float idx, float n) {
  float period = 2.0 * n;
  float m = mod(idx, period);
  if (m < 0.0) m += period;
  return m < n ? m : (period - 1.0 - m);
}

vec3 fetchLin(ivec2 p) {
  vec3 c = texelFetch(u_tex, p, 0).rgb;
  return u_linearize > 0.5 ? srgbToLinear(clamp(c, 0.0, 1.0)) : max(c, 0.0);
}

void main() {
  vec2 fc = floor(gl_FragCoord.xy);
  if (u_ksize <= 1) {
    vec3 c = fetchLin(ivec2(fc));
    O = vec4(u_delinearize > 0.5 ? clamp(linearToSrgb(c), 0.0, 1.0) : c, 1.0);
    return;
  }
  int halfK = u_ksize / 2;
  vec3 acc = vec3(0.0);
  for (int ky = 0; ky < 49; ky++) {
    if (ky >= u_ksize) break;
    float ry = reflectIdx(fc.y + float(ky - halfK), u_res.y);
    for (int kx = 0; kx < 49; kx++) {
      if (kx >= u_ksize) break;
      float w = texelFetch(u_psfTex, ivec2(kx, ky), 0).r;
      if (w <= 0.0) continue;
      float rx = reflectIdx(fc.x + float(kx - halfK), u_res.x);
      acc += fetchLin(ivec2(int(rx), int(ry))) * w;
    }
  }
  acc = max(acc, 0.0);
  O = vec4(u_delinearize > 0.5 ? clamp(linearToSrgb(acc), 0.0, 1.0) : acc, 1.0);
}
