uniform sampler2D u_tex;
uniform float u_time;
uniform float u_pixelSort,u_sortThresh,u_blockShift,u_blockSize,u_dotify,u_dotSize,u_driftWarp,u_fmWarp;
float lumAt(vec2 p){ return dot(texture(u_tex, clamp(p,0.0,1.0)).rgb, vec3(0.299,0.587,0.114)); }
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  vec2 suv = uv;
  /* channel-driven drift warp — pixels pushed by their own colour */
  if(u_driftWarp>0.003){
    for(int k=0;k<3;k++){
      vec2 w = (texture(u_tex, fract(suv)).rg - 0.5)*u_driftWarp*0.06;
      suv += w;
    }
  }
  /* FM warp — scan phase modulated by brightness, contours ripple */
  if(u_fmWarp>0.003){
    float ph = uv.y*u_res.y*0.35 + lumAt(suv)*u_fmWarp*24.0 + u_time*2.0;
    suv.x += sin(ph)*u_fmWarp*0.025;
  }
  vec3 c = texture(u_tex, fract(suv)).rgb;
  /* block trash — databent macroblocks jump and corrupt */
  if(u_blockShift>0.003){
    float bn = mix(52.0, 7.0, u_blockSize);
    vec2 cell = floor(uv*vec2(bn, bn*u_res.y/u_res.x));
    float tk = floor(u_time*2.3);
    float r1 = h21(cell*1.31 + tk*17.0);
    if(r1 < u_blockShift*0.4){
      vec2 off = (vec2(h21(cell+31.0+tk), h21(cell+57.0+tk))-0.5)*0.35*u_blockShift;
      vec3 bc = texture(u_tex, fract(suv+off)).rgb;
      float r2 = h21(cell+99.0);
      if(r2<0.22) bc = bc.gbr;
      else if(r2<0.38) bc = 1.0-bc;
      else if(r2<0.5) bc = floor(bc*3.0+0.5)/3.0;
      c = bc;
    }
  }
  /* pixel sort — bright runs stretch into streaks */
  if(u_pixelSort>0.003){
    float th = u_sortThresh;
    float l0 = dot(c, vec3(0.299,0.587,0.114));
    if(l0 > th){
      float py = 1.0/u_res.y;
      float d = 0.0;
      for(int k=1;k<=32;k++){
        if(lumAt(suv + vec2(0.0, float(k)*2.0*py)) <= th) break;
        d += 2.0*py;
      }
      vec3 sc = texture(u_tex, clamp(suv + vec2(0.0, d), 0.0, 1.0)).rgb;
      c = mix(c, sc, u_pixelSort);
    }
  }
  /* halftone — everything drops out except dots sized by brightness */
  if(u_dotify>0.003){
    float cellPx = mix(26.0, 6.0, u_dotSize);
    vec2 g = uv*u_res/cellPx;
    vec2 cc = (floor(g)+0.5)*cellPx/u_res;
    vec3 cs = texture(u_tex, cc).rgb;
    float lm = dot(cs, vec3(0.299,0.587,0.114));
    float r = length(fract(g)-0.5);
    float m = smoothstep(lm*0.72+0.06, lm*0.72-0.06, r);
    c = mix(c, cs*m, u_dotify);
  }
  O = vec4(c, texture(u_tex, uv).a);
}
