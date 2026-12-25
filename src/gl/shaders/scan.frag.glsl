#version 300 es
precision highp float;
in vec3 v_col;
in float v_gain;
out vec4 O;
uniform float u_scanGain,u_scanMono,u_scanHue;
vec3 hsv2s(vec3 c){
  vec3 p = abs(fract(c.xxx + vec3(0.0, 2.0/3.0, 1.0/3.0))*6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p-1.0, 0.0, 1.0), c.y);
}
void main(){
  vec3 c = v_col;
  float y = dot(c, vec3(0.299,0.587,0.114));
  c = mix(c, vec3(y), u_scanMono);
  if(u_scanHue > 0.002) c = mix(c, hsv2s(vec3(fract(u_scanHue + y*0.35), 0.85, 1.0))*y, u_scanHue);
  /* additive into a target cleared to alpha 1: contribute none, or the
     coverage would stack up past unity wherever lines bunch */
  O = vec4(c*v_gain*u_scanGain, 0.0);
}
