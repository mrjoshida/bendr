uniform sampler2D u_tex;
uniform vec2 u_dir;
uniform float u_sigma;
uniform int u_radius;
uniform int u_padMode; /* 0 = clamp, 1 = zeroPad, 2 = reflect */

float reflectIdx(float idx, float n) {
  float period = 2.0 * n;
  float m = mod(idx, period);
  if (m < 0.0) m += period;
  return m < n ? m : (period - 1.0 - m);
}

void main() {
  vec2 fc = gl_FragCoord.xy;
  vec2 uv = fc / u_res;
  if (u_sigma <= 1e-4 || u_radius <= 0) {
    O = texture(u_tex, uv);
    return;
  }
  float inv2s2 = -0.5 / max(u_sigma * u_sigma, 1e-4);
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  for (int i = -64; i <= 64; i++) {
    if (i < -u_radius || i > u_radius) continue;
    float fi = float(i);
    float w = exp(fi * fi * inv2s2);
    vec2 tp = uv + u_dir * fi;
    if (u_padMode == 1) {
      float inb = step(0.0, tp.x) * step(tp.x, 1.0) * step(0.0, tp.y) * step(tp.y, 1.0);
      acc += texture(u_tex, clamp(tp, 0.0, 1.0)) * (w * inb);
    } else if (u_padMode == 2) {
      vec2 texDim = vec2(textureSize(u_tex, 0));
      vec2 pix = floor((fc / u_res) * texDim) + u_dir * texDim * fi;
      vec2 rpix = vec2(reflectIdx(pix.x, texDim.x), reflectIdx(pix.y, texDim.y));
      acc += texelFetch(u_tex, ivec2(rpix), 0) * w;
    } else {
      acc += texture(u_tex, clamp(tp, 0.0, 1.0)) * w;
    }
    wsum += w;
  }
  O = acc / max(wsum, 1e-6);
}
