uniform sampler2D u_lin;
uniform float u_halThresh;

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec3 lin = texture(u_lin, uv).rgb;
  float mx = max(lin.r, max(lin.g, lin.b));
  vec3 exc = max(lin - u_halThresh, 0.0) * smoothstep(u_halThresh * 0.7, u_halThresh * 1.4, mx);
  float scalar = 0.55 * exc.r + 0.35 * exc.g + 0.10 * exc.b + 0.25 * max(exc.r, max(exc.g, exc.b));
  O = vec4(scalar, scalar, scalar, 1.0);
}
