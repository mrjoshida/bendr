uniform sampler2D u_tex0;
uniform sampler2D u_tex1;
uniform sampler2D u_tex2;
uniform float u_w0;
uniform float u_w1;
uniform float u_w2;
uniform int u_count;
uniform float u_delinearize;

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec3 acc = texture(u_tex0, uv).rgb * u_w0;
  if (u_count >= 2) acc += texture(u_tex1, uv).rgb * u_w1;
  if (u_count >= 3) acc += texture(u_tex2, uv).rgb * u_w2;
  acc = max(acc, 0.0);
  O = vec4(u_delinearize > 0.5 ? clamp(linearToSrgb(acc), 0.0, 1.0) : acc, 1.0);
}
