#version 300 es
precision highp float;
precision highp int;
out vec4 O;
uniform vec2 u_res;
float h21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
vec3 rgb2yiq(vec3 c){ return vec3(dot(c,vec3(0.299,0.587,0.114)), dot(c,vec3(0.596,-0.274,-0.322)), dot(c,vec3(0.211,-0.523,0.312))); }
vec3 yiq2rgb(vec3 y){ return vec3(y.x+0.956*y.y+0.621*y.z, y.x-0.272*y.y-0.647*y.z, y.x-1.106*y.y+1.703*y.z); }
uniform sampler2D u_cur; uniform sampler2D u_prev;
uniform float u_phosphor,u_phosR,u_phosG,u_phosB;
uniform float u_tubeLagModel,u_linearInput,u_tubeInit;
uniform vec3 u_rhoRgb;
vec3 phosSrgbToLinear(vec3 c){
  vec3 x = max(c, 0.0);
  return mix(x / 12.92, pow((x + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), x));
}
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  vec3 c = texture(u_cur, uv).rgb;
  vec3 p = texture(u_prev, uv).rgb;
  if(u_tubeLagModel >= 0.5){
    vec3 cLin = u_linearInput > 0.5 ? max(c, 0.0) : phosSrgbToLinear(c);
    vec3 pLin = max(p, 0.0);
    vec3 rho = clamp(u_rhoRgb, 0.0, 0.9999);
    vec3 outLin = u_tubeInit > 0.5 ? (1.0 - rho) * cLin : ((1.0 - rho) * cLin + rho * pLin);
    O = vec4(outLin, 1.0);
    return;
  }
  vec3 k = clamp(vec3(u_phosR, u_phosG, u_phosB)*u_phosphor, 0.0, 0.995);
  O = vec4(max(c, p*k), 1.0);
}
