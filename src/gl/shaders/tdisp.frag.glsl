uniform sampler2D u_tex;
uniform mediump sampler2DArray u_hist;
uniform float u_layers,u_head,u_tdAmt,u_tdMap,u_tdSpread,u_tdSoft,u_tdWarp,u_time;
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  vec3 cur = texture(u_tex, uv).rgb;
  if(u_tdAmt < 0.003){ O = vec4(cur,1.0); return; }
  float m;
  if(u_tdMap < 0.5)      m = 1.0 - uv.y;
  else if(u_tdMap < 1.5) m = uv.x;
  else if(u_tdMap < 2.5) m = dot(cur, vec3(0.299,0.587,0.114));
  else if(u_tdMap < 3.5) m = clamp(length(uv-0.5)*1.6, 0.0, 1.0);
  else                   m = fract(uv.y*u_res.y/8.0);
  m = mix(m, fract(m + u_time*0.05), u_tdWarp);
  float age = clamp(m, 0.0, 1.0)*u_tdSpread*(u_layers-1.0);
  float f = fract(age);
  float l0 = mod(u_head - floor(age) + u_layers*2.0, u_layers);
  float l1 = mod(l0 - 1.0 + u_layers, u_layers);
  vec3 a = texture(u_hist, vec3(uv, l0)).rgb;
  vec3 b = texture(u_hist, vec3(uv, l1)).rgb;
  vec3 past = mix(a, b, f*u_tdSoft);
  O = vec4(mix(cur, past, u_tdAmt), texture(u_tex, uv).a);
}
