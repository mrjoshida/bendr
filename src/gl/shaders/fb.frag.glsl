uniform sampler2D u_src; uniform sampler2D u_prev; uniform sampler2D u_delayT;
uniform float u_srcAspect,u_hasSrc,u_hasDelay,u_time,u_keyMode;
uniform float u_fbAmount,u_fbZoom,u_fbRotate,u_fbHue,u_fbShiftX,u_fbShiftY,u_fbMode;
uniform float u_echo,u_keyThresh,u_keySoft,u_keyInv,u_keyHue,u_keyFb;
uniform float u_srcZoom,u_srcX,u_srcY,u_srcRot,u_edgeMode;
uniform float u_flipMode,u_mirrorMode,u_multiN,u_shakeX,u_shakeY;
uniform float u_kaleido,u_kaleidoN,u_kaleidoRot,u_kaleidoX,u_kaleidoY;
uniform float u_fbShearX,u_fbShearY,u_fbGainR,u_fbGainG,u_fbGainB,u_fbSat,u_fbVal,u_fbPost,u_fbChromOff;
uniform float u_fbBlur,u_fbBlur2,u_fbSharp,u_fbDrive,u_fbPivot,u_fbThresh,u_fbThreshSoft;
uniform float u_fbNoise,u_fbNoiseScale,u_fbRoll,u_fbJitter;
uniform float u_fbWrap,u_fbMirror,u_fbBlend,u_fbNL,u_fbInvert,u_autoGain,u_fbFlip;
uniform float u_grain,u_grainSize,u_grainChroma,u_grainModel,u_grainStage;
uniform float u_linearHdr,u_srcIsLinear,u_hdrBoost;
uniform uint u_frameId;
vec2 wrapUV(vec2 p){
  if(u_fbWrap>1.5){ vec2 t=fract(p*0.5)*2.0; return 1.0-abs(t-1.0); }
  if(u_fbWrap>0.5) return fract(p);
  return clamp(p, 0.0, 1.0);
}
vec3 tapPrev(vec2 p){ return texture(u_prev, wrapUV(p)).rgb; }
vec3 blurPrev(vec2 p, float r){
  if(r<0.002) return tapPrev(p);
  vec2 px = r*9.0/u_res;
  vec3 a = tapPrev(p)*0.28;
  a += tapPrev(p+vec2(px.x,0))*0.12 + tapPrev(p-vec2(px.x,0))*0.12;
  a += tapPrev(p+vec2(0,px.y))*0.12 + tapPrev(p-vec2(0,px.y))*0.12;
  a += tapPrev(p+px*0.7)*0.06 + tapPrev(p-px*0.7)*0.06;
  a += tapPrev(p+vec2(px.x,-px.y)*0.7)*0.06 + tapPrev(p+vec2(-px.x,px.y)*0.7)*0.06;
  return a/1.0;
}
vec3 nonlin(vec3 c){
  c = (c - u_fbPivot)*u_fbDrive + u_fbPivot;
  if(u_fbNL<0.5) return (u_linearHdr>0.5) ? max(c, 0.0) : clamp(c, 0.0, 1.0);
  if(u_fbNL<1.5) return vec3(0.5) + tanh((c-0.5)*1.9)*0.5;
  if(u_fbNL<2.5) return fract(max(c,0.0));
  vec3 f = abs(fract(max(c,0.0)*0.5)*2.0-1.0); return f;
}
vec2 frameXf(vec2 uv, float rot, float zoom, float px, float py){
  vec2 q = uv-0.5;
  float a = rot*3.14159;
  float c = cos(a), s = sin(a);
  q = mat2(c,-s,s,c)*q;
  q /= pow(8.0, zoom);
  return q + 0.5 - vec2(px,py)*1.5;
}
/* Where the picture actually is. Move the framing, or shake it, and part of
   the raster has no source in it at all: that is blanking, and blanking is
   black. It did not stay black, because every stage downstream works on the
   whole raster and has no idea where the picture ends — a colouriser maps
   zero luma to a colour rather than to nothing, so the uncovered strip lit
   up flat. So the coverage travels with the picture, in the alpha channel,
   from here to the display. */
float g_cover = 1.0;
vec3 fitSample(sampler2D tx, vec2 uv, float srcA, float outA){
  vec2 p = uv-0.5;
  /* FLIP turns the picture over; MIRROR reflects one half onto the other;
     MULTI tiles it into a grid. All before the aspect fit, so they act on the
     picture rather than on the raster. */
  if(u_flipMode>0.5){
    if(u_flipMode<1.5) p.x = -p.x;
    else if(u_flipMode<2.5) p.y = -p.y;
    else p = -p;
  }
  if(u_multiN>1.5){
    float n = floor(u_multiN);
    vec2 g = fract((p+0.5)*n);
    /* odd cells mirror, so the tiles meet instead of butting hard */
    vec2 cell = floor((p+0.5)*n);
    if(mod(cell.x,2.0)>0.5) g.x = 1.0-g.x;
    if(mod(cell.y,2.0)>0.5) g.y = 1.0-g.y;
    p = g-0.5;
  }
  if(u_mirrorMode>0.5){
    if(u_mirrorMode<1.5) p.x = abs(p.x)-0.25;
    else if(u_mirrorMode<2.5) p.y = abs(p.y)-0.25;
    else p = abs(p)-0.25;
  }
  p += vec2(u_shakeX, u_shakeY);
  if(srcA>outA){ p.y *= srcA/outA; } else { p.x *= outA/srcA; }
  p += 0.5;
  if(u_edgeMode>1.5){ vec2 t = fract(p*0.5)*2.0; p = 1.0-abs(t-1.0); }
  else if(u_edgeMode>0.5){ p = fract(p); }
  else if(p.x<0.0||p.x>1.0||p.y<0.0||p.y>1.0){ g_cover = 0.0; return vec3(0.0); }
  vec3 c = texture(tx, p).rgb;
  if(u_linearHdr > 0.5 && u_srcIsLinear < 0.5){
    vec3 cd = clamp(c, 0.0, 1.0);
    float mx = max(cd.r, max(cd.g, cd.b));
    c = srgbToLinear(cd);
    if(u_hdrBoost > 0.0001){
      float scale = 1.0 + u_hdrBoost * smoothstep(0.48, 1.0, mx) / max(0.14, 1.0 - 0.86 * min(mx, 0.96));
      c *= scale;
    }
  }
  if(u_grainStage > 0.5 && u_grain > 0.003){
    float picH = (srcA > outA) ? (u_res.x / max(srcA, 1e-4)) : u_res.y;
    vec2 picDim = vec2(picH * max(srcA, 1e-4), picH);
    c = applyGrain(c, p * picDim, (picH / 720.0) * max(u_grainSize, 0.25), u_time, u_frameId, u_grain, u_grainChroma, u_grainModel, 1.0);
  }
  return c;
}
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  float outA = u_res.x/u_res.y;
  vec2 kuv = uv;
  if(u_kaleido>0.003){
    vec2 ctr = vec2(0.5) + vec2(u_kaleidoX, u_kaleidoY)*0.5;
    vec2 q = (uv - ctr) * vec2(u_res.x/u_res.y, 1.0);
    float ang = ((abs(q.x) + abs(q.y)) > 1e-12 ? atan(q.y, q.x) : 0.0) + u_kaleidoRot*3.14159;
    float rad = length(q);
    float seg = 6.28318/max(2.0, floor(u_kaleidoN));
    ang = mod(ang, seg);
    ang = abs(ang - seg*0.5);
    vec2 f = ctr + vec2(cos(ang), sin(ang))*rad / vec2(u_res.x/u_res.y, 1.0);
    kuv = mix(uv, f, clamp(u_kaleido,0.0,1.0));
  }
  vec2 fuv = frameXf(kuv, u_srcRot, u_srcZoom, u_srcX, u_srcY);
  vec3 src = (u_hasSrc>0.5) ? fitSample(u_src, fuv, u_srcAspect, outA) : vec3(0.0);
  /* ---- feedback loop warp ---- */
  vec2 p = uv-0.5;
  if(u_fbMirror>0.5){
    if(u_fbMirror<1.5) p.x = abs(p.x);
    else if(u_fbMirror<2.5) p.y = abs(p.y);
    else p = abs(p);
  }
  /* sign switch: a reflection, determinant -1, which no rotation can reach.
     It is what turns a rotating tunnel into an alternating one, and it is the
     axis the classic feedback regimes are organised along. */
  if(u_fbFlip>0.5){
    if(u_fbFlip<1.5) p.x = -p.x;
    else if(u_fbFlip<2.5) p.y = -p.y;
    else p = -p;
  }
  float ang = u_fbRotate*1.0;
  float ca = cos(ang), sa = sin(ang);
  p = mat2(ca,-sa,sa,ca)*p;
  p += vec2(p.y*u_fbShearX*0.4, p.x*u_fbShearY*0.4);
  p *= (1.0 - u_fbZoom*0.3);
  p += vec2(u_fbShiftX,u_fbShiftY)*0.3;
  p.y += u_fbRoll*0.05;
  if(u_fbJitter>0.003 && h21(vec2(floor(u_time*60.0),7.0)) < u_fbJitter*0.4) p.y += 0.01;
  p += 0.5;
  /* ---- loop filter: blur, DoG sharpen ---- */
  vec3 prev = blurPrev(p, u_fbBlur);
  if(u_fbSharp>0.003 || u_fbBlur2>0.003){
    vec3 wide = blurPrev(p, max(u_fbBlur2, u_fbBlur*3.0+0.05));
    prev += (prev - wide)*u_fbSharp;
  }
  /* ---- chromatic displacement in the loop ---- */
  if(abs(u_fbChromOff)>0.003){
    float co = u_fbChromOff*6.0/u_res.x;
    prev.r = tapPrev(p+vec2(co,0.0)).r;
    prev.b = tapPrev(p-vec2(co,0.0)).b;
  }
  /* ---- colour per pass ---- */
  float ha = u_fbHue*1.2;
  vec3 py = rgb2yiq(prev);
  float hc=cos(ha), hs=sin(ha);
  py.yz = mat2(hc,-hs,hs,hc)*py.yz;
  py.yz *= u_fbSat;
  py.x *= u_fbVal;
  prev = yiq2rgb(py);
  prev *= vec3(u_fbGainR, u_fbGainG, u_fbGainB) * u_autoGain;
  if(u_fbInvert>0.5) prev = 1.0-prev;
  if(u_fbPost>0.003){ float L=2.0+(1.0-u_fbPost)*14.0; prev = mix(prev, floor(prev*L+0.5)/L, min(u_fbPost*2.0,1.0)); }
  if(u_fbThresh>0.003){
    float lv = dot(prev, vec3(0.299,0.587,0.114));
    float k = smoothstep(u_fbThresh-u_fbThreshSoft, u_fbThresh+u_fbThreshSoft, lv);
    prev = mix(prev*0.15, prev, k);
  }
  if(u_fbNoise>0.003){
    float ns = mix(120.0, 6.0, u_fbNoiseScale);
    vec3 n3 = vec3(h21(floor(uv*ns)+fract(u_time)*17.0),
                   h21(floor(uv*ns)+fract(u_time)*31.0+5.0),
                   h21(floor(uv*ns)+fract(u_time)*43.0+9.0)) - 0.5;
    prev += n3*u_fbNoise*0.06;
  }
  prev = nonlin(prev);
  /* ---- inject the live source ---- */
  float fbA = u_fbAmount * mix(1.0, keyOf(src, u_keyMode, u_keyHue, u_keyThresh, u_keySoft, u_keyInv), u_keyFb);
  vec3 col;
  if(u_fbMode>0.5) col = max(src, prev*fbA);
  else if(u_fbBlend<0.5) col = mix(src, prev, fbA);
  else if(u_fbBlend<1.5) col = src + prev*fbA;
  else if(u_fbBlend<2.5) col = 1.0-(1.0-src)*(1.0-prev*fbA);
  else if(u_fbBlend<3.5) col = max(src, prev*fbA);
  else if(u_fbBlend<4.5) col = mix(src, min(src, prev), fbA);
  else col = mix(src, abs(src-prev), fbA);
  if(u_hasDelay>0.5) col = mix(col, texture(u_delayT, uv).rgb, u_echo);
  /* the loop legitimately carries picture out into the blanking, so the
     coverage is the union of what the source reaches and what the feedback
     is still holding there */
  float cover = (u_hasSrc>0.5) ? g_cover : 0.0;
  cover = max(cover, texture(u_prev, p).a * step(0.003, u_fbAmount));
  O = vec4(u_linearHdr > 0.5 ? max(col, 0.0) : clamp(col, -0.5, 2.0), cover);
}
