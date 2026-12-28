uniform sampler2D u_src;
uniform float u_hdrBoost;
uniform float u_isLinear;

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec3 c = texture(u_src, uv).rgb;
  if (u_isLinear > 0.5) {
    c = max(c, 0.0);
    float mx = max(c.r, max(c.g, c.b));
    O = vec4(c, mx);
    return;
  }
  c = clamp(c, 0.0, 1.0);
  float mx = max(c.r, max(c.g, c.b));
  vec3 lin = srgbToLinear(c);
  float scale = 1.0 + u_hdrBoost * smoothstep(0.48, 1.0, mx) / max(0.14, 1.0 - 0.86 * min(mx, 0.96));
  O = vec4(lin * scale, mx);
}
