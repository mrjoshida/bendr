#version 300 es
precision highp float;
precision highp usampler2D;
uniform usampler2D u_raw16;
uniform float u_linearize;
uniform float u_hdrBoost;
out vec4 o;
vec3 srgbToLin(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow(max((c + 0.055) / 1.055, vec3(0.0)), vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), c));
}
void main() {
  uvec4 px = texelFetch(u_raw16, ivec2(gl_FragCoord.xy), 0);
  vec4 c = vec4(px) * (1.0 / 65535.0);
  if (u_linearize > 0.5) {
    float mx = max(c.r, max(c.g, c.b));
    vec3 lin = srgbToLin(clamp(c.rgb, 0.0, 1.0));
    if (u_hdrBoost > 0.0001) {
      float scale = 1.0 + u_hdrBoost * smoothstep(0.48, 1.0, mx) / max(0.14, 1.0 - 0.86 * min(mx, 0.96));
      lin *= scale;
    }
    o = vec4(lin, c.a);
  } else {
    o = c;
  }
}
