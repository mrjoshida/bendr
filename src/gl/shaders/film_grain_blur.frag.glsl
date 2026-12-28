uniform sampler2D u_tex;
uniform vec2 u_dir;
uniform vec3 u_sigmas;
uniform int u_radius;

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec3 inv2s2 = -0.5 / max(u_sigmas * u_sigmas, vec3(1e-4));
  vec3 acc = vec3(0.0);
  vec3 w2sum = vec3(0.0);
  for (int i = -8; i <= 8; i++) {
    if (i < -u_radius || i > u_radius) continue;
    float fi = float(i);
    vec3 w = exp((fi * fi) * inv2s2);
    acc += texture(u_tex, clamp(uv + u_dir * fi, 0.0, 1.0)).rgb * w;
    w2sum += w * w;
  }
  O = vec4(acc / max(sqrt(w2sum), vec3(1e-6)), 1.0);
}
