float keyOf(vec3 c, float mode, float hue, float th, float soft, float inv){
  float v;
  if(mode<0.5){ v = dot(c, vec3(0.299,0.587,0.114)); }
  else {
    vec3 yq = rgb2yiq(c);
    float ang = (abs(yq.y) + abs(yq.z)) > 1e-12 ? atan(yq.z, yq.y) : 0.0;
    float target = (hue*2.0-1.0)*3.14159;
    float d = abs(atan(sin(ang-target), cos(ang-target)))/3.14159;
    v = (1.0-d)*smoothstep(0.02,0.25,length(yq.yz));
  }
  /* A soft key is not a smoothstep. On a real keyer it is a high-gain
     amplifier driven into its rails: k = clamp(gain*(v - threshold) + 0.5).
     The edge is therefore made of a percentage of the source itself, so noise
     in the source becomes noise in the edge and grain becomes grain. A
     smoothstep edge is clean in a way nothing else in this signal path is. */
  float gain = 1.0/max(soft, 0.0156);
  float k = clamp((v - th)*gain + 0.5, 0.0, 1.0);
  return mix(k, 1.0-k, clamp(inv,0.0,1.0));
}
uniform sampler2D u_tex;
uniform float u_time,u_bypass,u_saturation,u_hue,u_brightness,u_contrast,u_posterize,u_solarize,u_glow;
uniform float u_colorize,u_colorBands,u_colorSweep,u_lumaHue,u_sharpEcho,u_echoSpace,u_rgbSep,u_invFlick;
uniform float u_rGain,u_gGain,u_bGain;
uniform float u_contour,u_contourBands,u_contourWidth,u_contourHue,u_contourFill;
uniform float u_lumaSteps,u_stepCount,u_dither;
uniform float u_mline,u_mlineScale,u_mlineGain,u_mlineBias,u_mlineFb,u_mlineWin,u_mlineTint,u_mlineCol,u_mlineSerp;
uniform float u_keyMode,u_keyThresh,u_keySoft,u_keyInv,u_keyHue,u_keyFx,u_showKey;
uniform float u_negative,u_negMode,u_monoCol,u_monoHue,u_colorPass,u_passHue,u_passWidth;
uniform float u_silhouette,u_silThresh,u_silHue,u_findEdge,u_edgeHue,u_emboss,u_embossDir;
uniform float u_ampAmt,u_ampBands,u_ampPick,u_ampCol,u_diffAmt,u_diffScale,u_diffPolar;
uniform float u_fgPos,u_fgNeg,u_fgZero,u_linearHdr;
float lum(vec2 p){ return dot(texture(u_tex, clamp(p,0.0,1.0)).rgb, vec3(0.299,0.587,0.114)); }
vec3 hsv2(float h, float sa, float v){
  vec3 k = fract(vec3(h) + vec3(0.0, 2.0/3.0, 1.0/3.0));
  return v * mix(vec3(1.0), clamp(abs(k*6.0-3.0)-1.0, 0.0, 1.0), sa);
}
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  if(u_showKey>0.5){ float km = keyOf(texture(u_tex,uv).rgb, u_keyMode, u_keyHue, u_keyThresh, u_keySoft, u_keyInv); O = vec4(vec3(km),1.0); return; }
  if(u_bypass>0.5){ O=texture(u_tex,uv); return; }
  if(u_linearHdr>0.5){
    bool neutralCol = u_rgbSep <= 0.0005
      && abs(u_rGain - 1.0) <= 1e-4 && abs(u_gGain - 1.0) <= 1e-4 && abs(u_bGain - 1.0) <= 1e-4
      && u_sharpEcho <= 0.001 && abs(u_hue) <= 1e-4 && abs(u_lumaHue) <= 1e-4
      && abs(u_saturation - 1.0) <= 1e-4 && abs(u_contrast - 1.0) <= 1e-4 && abs(u_brightness) <= 1e-4
      && u_colorize <= 0.001 && u_solarize <= 0.001 && u_invFlick <= 0.001 && u_posterize <= 0.001
      && u_lumaSteps <= 0.003 && u_mline <= 0.003 && u_contour <= 0.003
      && u_negative <= 0.003 && u_colorPass <= 0.003 && u_monoCol <= 0.003
      && u_silhouette <= 0.003 && u_findEdge <= 0.003 && u_emboss <= 0.003
      && u_ampAmt <= 0.003 && u_diffAmt <= 0.003
      && abs(u_fgPos) <= 0.003 && abs(u_fgNeg) <= 0.003 && u_fgZero <= 0.003
      && u_glow <= 0.0005 && u_keyFx <= 0.001;
    if(neutralCol){ O = texture(u_tex, uv); return; }
  }
  float px = 1.0/u_res.x;
  /* bent enhancer: RGB channel split */
  float sep = u_rgbSep*20.0*px;
  vec3 c;
  c.r = texture(u_tex, uv+vec2(sep,0.0)).r;
  c.g = texture(u_tex, uv).g;
  c.b = texture(u_tex, uv-vec2(sep,0.0)).b;
  /* enhancer front panel: per-channel gain knobs */
  c *= vec3(u_rGain, u_gGain, u_bGain);
  /* bent enhancer: sharpness circuit driven into oscillation — repeated edge ghosts */
  if(u_sharpEcho>0.001){
    float y0 = dot(c, vec3(0.299,0.587,0.114));
    float sp = (2.0+u_echoSpace*22.0)*px;
    float e = 0.0; float w = 1.0;
    for(int k=1;k<=5;k++){ w *= 0.72; e += w*(y0 - lum(uv - vec2(float(k)*sp, 0.0))); }
    c += u_sharpEcho*2.2*e*vec3(1.25,1.0,1.45);
  }
  vec3 y = rgb2yiq(c);
  /* luma-driven hue slew (colours chase brightness) */
  float ha = u_hue*6.2832 + clamp(y.x,0.0,1.0)*u_lumaHue*6.2832;
  float hc=cos(ha), hs=sin(ha);
  y.yz = mat2(hc,-hs,hs,hc)*y.yz;
  y.yz *= u_saturation;
  y.x = (y.x-0.5)*u_contrast + 0.5 + u_brightness*0.5;
  c = yiq2rgb(y);
  /* bent enhancer: luma-keyed rainbow colorizer */
  if(u_colorize>0.001){
    float hph = clamp(y.x,0.0,1.2)*u_colorBands + u_time*u_colorSweep*0.55;
    vec3 pal = 0.5+0.5*cos(6.2832*(hph + vec3(0.0,0.33,0.67)));
    pal *= 0.3+1.0*smoothstep(0.02,0.85,y.x);
    c = mix(c, pal, u_colorize);
  }
  if(u_solarize>0.001){ c = mix(c, abs(1.0-abs(1.0-2.0*c)), u_solarize); }
  /* bent enhancer: flickering luma-keyed inversion */
  if(u_invFlick>0.001){
    float gate = step(fract(u_time*(1.5+13.0*u_invFlick)), 0.5);
    float thr = 0.45+0.3*sin(u_time*0.9);
    float m = gate*step(thr, dot(c,vec3(0.333)));
    c = mix(c, 1.0-c, m*min(1.0,u_invFlick*1.6));
  }
  if(u_posterize>0.001){ float L = 2.0 + (1.0-u_posterize)*14.0; c = mix(c, floor(c*L+0.5)/L, min(u_posterize*2.0,1.0)); }
  /* ---- flatten: quantise luma into hard steps for solid colour fields ---- */
  if(u_lumaSteps>0.003){
    float L0 = dot(c, vec3(0.299,0.587,0.114));
    float N = max(2.0, floor(u_stepCount));
    float dth = 0.0;
    if(u_dither>0.003){
      ivec2 bp = ivec2(mod(gl_FragCoord.xy, 4.0));
      float bayer[16] = float[16](0.0,8.0,2.0,10.0, 12.0,4.0,14.0,6.0, 3.0,11.0,1.0,9.0, 15.0,7.0,13.0,5.0);
      dth = (bayer[bp.y*4+bp.x]/16.0 - 0.5)*u_dither/N;
    }
    float Lq = floor((L0+dth)*N + 0.5)/N;
    vec3 flat_ = (L0 > 0.001) ? c*(Lq/max(L0,0.001)) : vec3(Lq);
    c = mix(c, clamp(flat_,0.0,1.6), u_lumaSteps);
  }
  if(u_mline > 0.003){
    float stp = (1.0/u_res.x) * u_mlineScale;
    int W = int(clamp(u_mlineWin, 4.0, 64.0));
    /* alternate rows sweep the other way, or the error lays the same diagonal
       down every line and the picture grows a corduroy that is not in it */
    float dir = (u_mlineSerp > 0.5 && mod(floor(gl_FragCoord.y), 2.0) > 0.5) ? -1.0 : 1.0;
    vec3 q = vec3(0.0), err = vec3(0.0);
    for(int i=0;i<64;i++){
      if(i > W) break;
      vec2 su = clamp(vec2(uv.x - dir*float(W-i)*stp, uv.y), 0.0, 1.0);
      vec3 sc = texture(u_tex, su).rgb;
      if(u_mlineCol < 0.5) sc = vec3(dot(sc, vec3(0.299,0.587,0.114)));
      vec3 v = sc*u_mlineGain + u_mlineBias + err;
      q = step(vec3(0.5), v);
      err = (v - q) * u_mlineFb;
    }
    /* the lines can be struck in white or in the colour that was there, which
       is the difference between an engraving and a screen print */
    c = mix(c, q * mix(vec3(1.0), c, u_mlineTint), u_mline);
  }
  /* ---- contour: draw the isolines between luma bands (bent-enhancer outlines) ---- */
  if(u_contour>0.003){
    /* smooth the luma first so grain doesn't spawn false isolines */
    vec2 sp = 1.4/u_res;
    float L1 = dot(c, vec3(0.299,0.587,0.114))*0.36;
    L1 += dot(texture(u_tex, uv+vec2( sp.x,0.0)).rgb, vec3(0.299,0.587,0.114))*0.16;
    L1 += dot(texture(u_tex, uv+vec2(-sp.x,0.0)).rgb, vec3(0.299,0.587,0.114))*0.16;
    L1 += dot(texture(u_tex, uv+vec2(0.0, sp.y)).rgb, vec3(0.299,0.587,0.114))*0.16;
    L1 += dot(texture(u_tex, uv+vec2(0.0,-sp.y)).rgb, vec3(0.299,0.587,0.114))*0.16;
    float b = L1*u_contourBands;
    float g = length(vec2(dFdx(b), dFdy(b))) + 1e-4;
    float f = fract(b);
    float dist = min(f, 1.0-f)/g;
    float line = 1.0 - smoothstep(u_contourWidth*0.5, u_contourWidth*0.5+1.0, dist);
    float band = floor(b);
    vec3 lc = 0.5+0.5*cos(6.2832*(band/u_contourBands*1.5 + u_contourHue + vec3(0.0,0.33,0.67)));
    lc = mix(vec3(1.0), lc, smoothstep(0.0,0.15,u_contourHue));
    vec3 bg = c*u_contourFill;
    c = mix(c, mix(bg, lc, line), u_contour);
  }
  /* ---- the video-mixer effect family ---- */
  float lm2 = dot(c, vec3(0.299,0.587,0.114));
  /* NEGATIVE: invert brightness, colour, or both */
  if(u_negative>0.003){
    vec3 nb = vec3(1.0) - c;
    vec3 nv;
    if(u_negMode < 0.5) nv = nb;
    else if(u_negMode < 1.5) nv = clamp(vec3(lm2) + (vec3(lm2) - (c - vec3(lm2))) - vec3(lm2), 0.0, 1.0);
    else nv = clamp(c + vec3(1.0 - 2.0*lm2), 0.0, 1.0);
    c = mix(c, nv, u_negative);
  }
  /* COLORPASS: one hue survives, everything else goes monochrome */
  if(u_colorPass>0.003){
    vec3 q = rgb2yiq(c);
    float ang = ((abs(q.y) + abs(q.z)) > 1e-12 ? atan(q.z, q.y) : 0.0)/6.2832 + 0.5;
    float d = abs(fract(ang - u_passHue + 0.5) - 0.5)*2.0;
    float keep = 1.0 - smoothstep(u_passWidth*0.5, u_passWidth*0.5 + 0.12, d);
    keep *= smoothstep(0.02, 0.16, length(q.yz));
    c = mix(mix(vec3(lm2), c, keep), c, 1.0 - u_colorPass);
  }
  /* MONOCOLOR: the whole picture through one colour */
  if(u_monoCol>0.003) c = mix(c, hsv2(u_monoHue, 1.0, 1.0)*(0.15 + lm2*1.15), u_monoCol);
  /* SILHOUETTE: threshold to a flat colour on black */
  if(u_silhouette>0.003){
    float sm = smoothstep(u_silThresh-0.06, u_silThresh+0.06, lm2);
    c = mix(c, hsv2(u_silHue, 1.0, 1.0)*sm, u_silhouette);
  }
  /* FINDEDGE: a Sobel outline, coloured, on a dark ground */
  if(u_findEdge>0.003){
    vec2 e = 1.0/u_res;
    float gx = lum(uv+vec2(e.x,0.0)) - lum(uv-vec2(e.x,0.0));
    float gy = lum(uv+vec2(0.0,e.y)) - lum(uv-vec2(0.0,e.y));
    float g = clamp(length(vec2(gx,gy))*4.5, 0.0, 1.0);
    c = mix(c, hsv2(u_edgeHue + g*0.25, 0.9, 1.0)*g, u_findEdge);
  }
  /* EMBOSS: a directional difference lit from one side */
  if(u_emboss>0.003){
    float a2 = u_embossDir*6.2832;
    vec2 d2 = vec2(cos(a2), sin(a2))*1.6/u_res;
    float em = (lum(uv+d2) - lum(uv-d2))*3.0 + 0.5;
    c = mix(c, vec3(em)*mix(vec3(1.0), c*1.6, 0.35), u_emboss);
  }
  /* ---- amplitude classifier ----
     A string of comparators against evenly spaced thresholds, producing a set
     of discrete binary channels rather than a colour map. The point is not the
     posterisation: it is that each band is a separate signal you can isolate,
     invert or colour independently, which is a combinatorial space rather than
     a look. */
  if(u_ampAmt > 0.003){
    float n = floor(2.0 + u_ampBands*6.0);
    float y = dot(c, vec3(0.299,0.587,0.114));
    float bi = floor(clamp(y,0.0,0.999)*n);
    vec3 banded;
    if(u_ampPick > 0.003){
      /* isolate one band as a matte */
      float want = floor(clamp(u_ampPick,0.0,0.999)*n);
      float on = abs(bi-want) < 0.5 ? 1.0 : 0.0;
      banded = mix(vec3(on), c*on, 1.0-u_ampCol);
    } else {
      float lev = (bi+0.5)/n;
      banded = mix(vec3(lev), hsv2(fract(bi/n + u_ampCol), 0.9, lev*1.15), u_ampCol);
    }
    c = mix(c, banded, u_ampAmt);
  }
  /* ---- differentiator bank ----
     Not one edge detector but a bank of six with progressively longer time
     constants, so you can pick how coarse the derivative is. Sharp finds
     texture; slow finds shape. */
  if(u_diffAmt > 0.003){
    float r = pow(2.0, floor(u_diffScale*5.999))/u_res.y;
    float cx = lum(uv+vec2(r,0.0)) - lum(uv-vec2(r,0.0));
    float cy = lum(uv+vec2(0.0,r)) - lum(uv-vec2(0.0,r));
    float mag = length(vec2(cx,cy));
    vec3 dv = (u_diffPolar > 0.5)
      ? hsv2(fract(((abs(cx) + abs(cy)) > 1e-12 ? atan(cy,cx) : 0.0)/6.2832 + 0.5), 0.9, clamp(mag*4.0,0.0,1.0))
      : vec3(clamp(mag*4.0, 0.0, 1.0));
    c = mix(c, dv, u_diffAmt);
  }
  /* ---- function generator ----
     A non-linear amplifier with independently shaped response above, below and
     around the midpoint. The dead zone is the part nobody implements and the
     part where the interesting behaviour lives: widen it and the picture
     separates into what is definitely bright, what is definitely dark, and a
     flat nothing in between. */
  if(abs(u_fgPos) > 0.003 || abs(u_fgNeg) > 0.003 || u_fgZero > 0.003){
    vec3 d = c - 0.5;
    vec3 dz = max(abs(d) - u_fgZero*0.5, 0.0)*sign(d);
    vec3 pos = pow(clamp(dz*2.0, 0.0, 1.0), vec3(exp(-u_fgPos*2.0)))*0.5;
    vec3 neg = pow(clamp(-dz*2.0, 0.0, 1.0), vec3(exp(-u_fgNeg*2.0)))*0.5;
    c = 0.5 + pos - neg;
  }
  c += c*c*u_glow*0.8;
  if(u_keyFx>0.001){
    vec3 dry = texture(u_tex, uv).rgb;
    float km = keyOf(dry, u_keyMode, u_keyHue, u_keyThresh, u_keySoft, u_keyInv);
    c = mix(dry, c, 1.0 - u_keyFx*(1.0-km));
  }
  O = vec4(u_linearHdr > 0.5 ? max(c, 0.0) : clamp(c, 0.0, 1.4), texture(u_tex, uv).a);
}
