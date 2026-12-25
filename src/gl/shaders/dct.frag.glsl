uniform sampler2D u_tex;
uniform float u_axis,u_dctAmt,u_dctQ,u_dctTilt,u_dctChroma,u_dctBlock;
const float PI = 3.14159265;
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  vec3 src = texture(u_tex, uv).rgb;
  if(u_dctAmt < 0.003){ O = vec4(src,1.0); return; }
  float N = floor(4.0 + u_dctBlock*12.0);
  vec2 px = 1.0/u_res;
  vec2 dir = (u_axis < 0.5) ? vec2(px.x, 0.0) : vec2(0.0, px.y);
  float pos = (u_axis < 0.5) ? gl_FragCoord.x : gl_FragCoord.y;
  float base = floor(pos/N)*N;
  float k = pos - base;
  vec3 out3 = vec3(0.0);
  /* forward transform, quantise, inverse - all in one pass along this axis */
  for(int u=0; u<16; u++){
    if(float(u) >= N) break;
    float fu = float(u);
    vec3 co = vec3(0.0);
    for(int x=0; x<16; x++){
      if(float(x) >= N) break;
      vec2 sp = ((u_axis < 0.5) ? vec2(base+float(x)+0.5, gl_FragCoord.y)
                                : vec2(gl_FragCoord.x, base+float(x)+0.5))*px;
      co += texture(u_tex, clamp(sp,0.0,1.0)).rgb * cos((2.0*float(x)+1.0)*fu*PI/(2.0*N));
    }
    co *= (u == 0 ? sqrt(1.0/N) : sqrt(2.0/N));
    /* the quantiser gets coarser for higher frequencies, which is the whole
       reason compression looks the way it does */
    float step = (0.004 + u_dctQ*0.5) * (1.0 + fu*u_dctTilt*2.0);
    /* chroma is quantised harder than luma, as it always is */
    float y = dot(co, vec3(0.299,0.587,0.114));
    vec3 chroma = co - y;
    co = y + chroma*(1.0 - u_dctChroma*0.85);
    co = floor(co/step + 0.5)*step;
    out3 += co * (u == 0 ? sqrt(1.0/N) : sqrt(2.0/N)) * cos((2.0*k+1.0)*fu*PI/(2.0*N));
  }
  O = vec4(mix(src, out3, u_dctAmt), texture(u_tex, uv).a);
}
