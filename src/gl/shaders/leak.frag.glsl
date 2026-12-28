uniform sampler2D u_tex;
uniform sampler2D u_leakTex;
uniform vec3 u_fogRgb;
uniform float u_strength;
uniform float u_linearize;
uniform float u_delinearize;

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec4 src = texture(u_tex, uv);
  vec3 c = u_linearize > 0.5 ? srgbToLinear(clamp(src.rgb, 0.0, 1.0)) : max(src.rgb, 0.0);
  float f = texture(u_leakTex, vec2(uv.x, 1.0 - uv.y)).r;
  c = max(c + u_strength * f * u_fogRgb, 0.0);
  O = vec4(u_delinearize > 0.5 ? clamp(linearToSrgb(c), 0.0, 1.0) : c, src.a);
}
