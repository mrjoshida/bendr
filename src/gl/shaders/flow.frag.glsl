uniform sampler2D u_tex; uniform sampler2D u_flowPrev; uniform sampler2D u_srcPrev;
uniform float u_time,u_flowField,u_flowEdge;
uniform float u_mosh,u_moshGate,u_moshVec,u_melt,u_meltDir,u_meltGate;
uniform float u_swirl,u_swirlScale,u_swirlSpeed,u_moshBlock,u_moshBlockSize,u_moshRate;
uniform float u_timeGrad,u_shearAxis,u_flowCurl,u_flowGain,u_flowSharp;
uniform float u_flowNoise,u_flowHue,u_flowFade,u_flowRepel,u_flowStretch,u_linearHdr;
float vn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x), f.y); }
float lm(vec3 c){ return dot(c, vec3(0.299,0.587,0.114)); }
vec2 fedge(vec2 p){
  if(u_flowEdge>1.5){ vec2 t=fract(p*0.5)*2.0; return 1.0-abs(t-1.0); }
  if(u_flowEdge>0.5) return fract(p);
  return clamp(p, 0.0, 1.0);
}
vec3 tapF(vec2 p){ return texture(u_flowPrev, fedge(p)).rgb; }
/* 16x16 macroblock coarse-to-fine SAD block matching (u_tex vs u_srcPrev) */
float blkSad(vec2 blk, vec2 off, vec3 c0, vec3 c1, vec3 c2, vec3 c3, vec3 c4){
  vec2 inv = 1.0 / u_res;
  vec2 d = blk + off;
  vec3 s0 = texture(u_srcPrev, clamp((d+vec2(3.5,3.5))*inv, 0.0, 1.0)).rgb;
  vec3 s1 = texture(u_srcPrev, clamp((d+vec2(12.5,3.5))*inv, 0.0, 1.0)).rgb;
  vec3 s2 = texture(u_srcPrev, clamp((d+vec2(8.0,8.0))*inv, 0.0, 1.0)).rgb;
  vec3 s3 = texture(u_srcPrev, clamp((d+vec2(3.5,12.5))*inv, 0.0, 1.0)).rgb;
  vec3 s4 = texture(u_srcPrev, clamp((d+vec2(12.5,12.5))*inv, 0.0, 1.0)).rgb;
  vec3 ad = abs(c0-s0) + abs(c1-s1) + abs(c2-s2) + abs(c3-s3) + abs(c4-s4);
  return dot(ad, vec3(0.35, 0.45, 0.20)) + 0.004 * length(off) * 0.0625;
}
vec2 blockMatch(vec2 px){
  vec2 inv = 1.0 / u_res;
  vec2 blk = floor(px / 16.0) * 16.0;
  vec3 c0 = texture(u_tex, clamp((blk+vec2(3.5,3.5))*inv, 0.0, 1.0)).rgb;
  vec3 c1 = texture(u_tex, clamp((blk+vec2(12.5,3.5))*inv, 0.0, 1.0)).rgb;
  vec3 c2 = texture(u_tex, clamp((blk+vec2(8.0,8.0))*inv, 0.0, 1.0)).rgb;
  vec3 c3 = texture(u_tex, clamp((blk+vec2(3.5,12.5))*inv, 0.0, 1.0)).rgb;
  vec3 c4 = texture(u_tex, clamp((blk+vec2(12.5,12.5))*inv, 0.0, 1.0)).rgb;
  vec2 best = vec2(0.0);
  float bSad = blkSad(blk, best, c0, c1, c2, c3, c4);
  for(int iy=-2;iy<=2;iy++) for(int ix=-2;ix<=2;ix++){
    if(ix==0 && iy==0) continue;
    vec2 o = vec2(float(ix)*6.0, float(iy)*6.0);
    float s = blkSad(blk, o, c0, c1, c2, c3, c4);
    if(s < bSad){ bSad = s; best = o; }
  }
  vec2 b1 = best;
  for(int iy=-1;iy<=1;iy++) for(int ix=-1;ix<=1;ix++){
    if(ix==0 && iy==0) continue;
    vec2 o = b1 + vec2(float(ix)*3.0, float(iy)*3.0);
    float s = blkSad(blk, o, c0, c1, c2, c3, c4);
    if(s < bSad){ bSad = s; best = o; }
  }
  vec2 b2 = best;
  for(int iy=-1;iy<=1;iy++) for(int ix=-1;ix<=1;ix++){
    if(ix==0 && iy==0) continue;
    vec2 o = b2 + vec2(float(ix), float(iy));
    float s = blkSad(blk, o, c0, c1, c2, c3, c4);
    if(s < bSad){ bSad = s; best = o; }
  }
  return best;
}
vec3 hrot(vec3 c, float a){
  vec3 q = rgb2yiq(c); float s=sin(a), k=cos(a);
  return yiq2rgb(vec3(q.x, q.y*k-q.z*s, q.y*s+q.z*k));
}
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  vec3 cur = texture(u_tex, uv).rgb;
  float l = lm(cur);
  float ar = u_res.y/u_res.x;
  vec2 bmv = (u_flowField<0.5 && (u_moshVec>0.001 || abs(u_moshGate)>0.003 || abs(u_flowStretch)>0.003 || u_mosh>=0.003))
             ? blockMatch(gl_FragCoord.xy) : vec2(0.0);
  vec2 mv = bmv / u_res;
  float mmag = length(bmv) * 0.0625;
  vec2 v = vec2(0.0);
  /* --- the driving vector field --- */
  vec2 F = vec2(0.0);
  if(u_flowField<0.5){ v += mv * u_moshVec; }
  else {
    if(u_flowField<1.5){
      vec2 e = 1.5/u_res;
      vec2 g = vec2(lm(texture(u_tex, uv+vec2(e.x,0.0)).rgb) - lm(texture(u_tex, uv-vec2(e.x,0.0)).rgb),
                    lm(texture(u_tex, uv+vec2(0.0,e.y)).rgb) - lm(texture(u_tex, uv-vec2(0.0,e.y)).rgb));
      F = vec2(-g.y, g.x)*2.2;
    }
    else if(u_flowField<2.5){
      float e = 0.02;
      vec2 np = uv*vec2(4.0, 4.0*ar) + u_time*0.05;
      F = vec2(vn(np+vec2(0.0,e)) - vn(np-vec2(0.0,e)), -(vn(np+vec2(e,0.0)) - vn(np-vec2(e,0.0))))/e*0.5;
    }
    else if(u_flowField<3.5){ vec2 fv = uv-0.5+1e-5; float fl = length(fv); F = (fl > 1e-8 ? fv/fl : vec2(1.0, 0.0))*0.7; }
    else if(u_flowField<4.5){ vec2 c2 = uv-0.5; F = vec2(-c2.y, c2.x)*2.2; }
    else if(u_flowField<5.5){ vec3 q = rgb2yiq(cur); F = q.yz*3.0; }
    else { F = vec2(sin(uv.y*22.0+u_time*0.7), sin(uv.x*17.0-u_time*0.5))*0.8; }
    v += F*u_moshVec*0.006;
  }
  /* melt: gravity along an arbitrary angle, gated on brightness */
  if(u_melt>0.003){
    float a = u_meltDir*3.14159;
    float gate = mix(1.0, smoothstep(u_meltGate-0.18, u_meltGate+0.18, l), step(0.001,u_meltGate));
    v += vec2(sin(a), -cos(a))*u_melt*(0.15+0.85*l)*gate*0.006;
  }
  if(u_swirl>0.003){
    float e = 0.02;
    float sc = 1.0 + u_swirlScale*11.0;
    vec2 np = uv*vec2(sc, sc*ar) + u_time*(0.02+u_swirlSpeed*0.5);
    float dnx = vn(np+vec2(0.0,e)) - vn(np-vec2(0.0,e));
    float dny = vn(np+vec2(e,0.0)) - vn(np-vec2(e,0.0));
    v += u_swirl*0.004*vec2(dnx,-dny)/e;
  }
  /* vector trash: macroblocks shoved by garbage motion vectors */
  if(u_moshBlock>0.003){
    float bs = mix(46.0, 5.0, u_moshBlockSize);
    vec2 cell = floor(uv*vec2(bs, bs*ar));
    float tk = floor(u_time*(0.25+u_moshRate*11.0));
    vec2 bv = vec2(h21(cell+tk*7.0), h21(cell+tk*13.0))-0.5;
    v += u_moshBlock*0.03*bv;
  }
  /* stretch: displacement grows with distance from centre, so the frame smears outward */
  if(abs(u_flowStretch)>0.003) v += (uv-0.5)*u_flowStretch*mmag*0.05;
  /* edge repel: push away from contrast so shapes peel apart */
  if(abs(u_flowRepel)>0.003){
    vec2 e = 1.5/u_res;
    vec2 g = vec2(lm(texture(u_tex, uv+vec2(e.x,0.0)).rgb) - lm(texture(u_tex, uv-vec2(e.x,0.0)).rgb),
                  lm(texture(u_tex, uv+vec2(0.0,e.y)).rgb) - lm(texture(u_tex, uv-vec2(0.0,e.y)).rgb));
    v += g*u_flowRepel*0.05;
  }
  if(u_flowNoise>0.003){
    v += (vec2(h21(uv*u_res+fract(u_time)*vec2(37.1,11.7)), h21(uv*u_res+fract(u_time)*vec2(19.3,53.9)))-0.5)
         *u_flowNoise*0.01;
  }
  /* curl knob rotates the whole field: 0 = as-is, 0.5 = fully perpendicular (orbit instead of drift) */
  if(abs(u_flowCurl)>0.003){
    float a = u_flowCurl*3.14159;
    float s = sin(a), k = cos(a);
    v = vec2(v.x*k - v.y*s, v.x*s + v.y*k);
  }
  v *= u_flowGain;
  vec3 prev = tapF(uv+v);
  /* re-sharpen: repeated bilinear resampling melts detail, this claws some back */
  if(u_flowSharp>0.003){
    vec2 e = 1.6/u_res;
    vec3 b = (tapF(uv+v+vec2(e.x,0.0)) + tapF(uv+v-vec2(e.x,0.0)) +
              tapF(uv+v+vec2(0.0,e.y)) + tapF(uv+v-vec2(0.0,e.y)))*0.25;
    prev = max(prev + (prev-b)*u_flowSharp*1.5, vec3(0.0));
  }
  if(abs(u_flowHue)>0.003) prev = max(hrot(prev, u_flowHue*0.06), vec3(0.0));
  prev *= 1.0 - u_flowFade*0.09;
  /* how much of the held frame survives */
  float pers = max(u_mosh, clamp((u_melt+u_swirl+u_moshBlock+u_moshVec)*0.7, 0.0, 0.92));
  /* mosh gate: hold only where the picture is moving (or only where it is still) */
  if(abs(u_moshGate)>0.003){
    float mg = smoothstep(0.02, 0.32, mmag);
    pers *= mix(1.0, (u_moshGate>0.0)?mg:(1.0-mg), abs(u_moshGate));
  }
  float ax = mix(uv.y, uv.x, clamp(u_shearAxis,0.0,1.0)) - 0.5;
  pers = clamp(pers + u_timeGrad*ax*1.4, 0.0, 1.0);
  if(pers >= 0.99) pers = 1.0;
  vec3 outCol = mix(cur, prev, pers);
  O = vec4(u_linearHdr > 0.5 ? max(outCol, 0.0) : clamp(outCol, -0.2, 2.0), texture(u_tex, uv).a);
}
