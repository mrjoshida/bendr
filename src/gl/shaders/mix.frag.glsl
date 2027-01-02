uniform sampler2D u_texA; uniform sampler2D u_texB;
uniform float u_mixMode,u_mixBlend,u_mixKey,u_hasB,u_abMix,u_mixAlphaLaw,u_time;
uniform float u_wipeSoft,u_wipeDetail,u_wipeX,u_wipeY,u_wipeInv;
uniform float u_wipeBord,u_wipeBordCol,u_wipeRep;
uniform float u_mixKeyThresh,u_mixKeySoft,u_mixKeyInv,u_mixKeyHue,u_mixKeySrc;
uniform float u_mixKeyGain,u_mixKeyDens,u_mixKeyEdge,u_mixKeyEdgeCol,u_mixKeyShadow;
uniform float u_pipX,u_pipY,u_pipSize,u_pipBorder;
uniform sampler2D u_prev; uniform float u_hasPrev;
uniform float u_edgeAmt,u_edgeWidth,u_edgeHold,u_edgeSwirl,u_edgeChroma,u_edgeCreep;
uniform float u_meltMode,u_meltZoom,u_meltHue,u_meltSoft;
uniform float u_mixDirt,u_mixDirtRate,u_mixDirtDrop,u_mixDirtCut,u_mixDirtKnock,u_mixDirtNoise;
uniform float u_linearHdr;
/* the eight back colours a bench mixer offers, in the order they are always
   listed: white, yellow, cyan, green, magenta, red, blue, black */
vec3 backCol(float i){
  int k = int(clamp(floor(i*7.999), 0.0, 7.0));
  if(k==0) return vec3(1.0);
  if(k==1) return vec3(1.0,1.0,0.0);
  if(k==2) return vec3(0.0,1.0,1.0);
  if(k==3) return vec3(0.0,1.0,0.0);
  if(k==4) return vec3(1.0,0.0,1.0);
  if(k==5) return vec3(1.0,0.0,0.0);
  if(k==6) return vec3(0.0,0.0,1.0);
  return vec3(0.0);
}
float wipeField(vec2 uv, float mode, float outA){
  /* MULTI tiles the whole pattern, the way a bench mixer's x4 / x16 does */
  float rep = max(1.0, floor(u_wipeRep + 0.5));
  vec2 tu = (rep > 1.5) ? fract(uv*rep) : uv;
  vec2 off = vec2(u_wipeX, u_wipeY)*0.5;
  vec2 c = tu - 0.5 - off;
  /* normalised against the distance to the farthest corner from wherever the
     origin has been moved to, so the fader travels evenly to full coverage */
  vec2 far = abs(off) + 0.5;
  float n = 2.0 + floor(u_wipeDetail*14.0);
  if(mode<1.5) return tu.x;
  if(mode<2.5) return 1.0-tu.y;
  if(mode<3.5) return (tu.x + (1.0-tu.y))*0.5;
  if(mode<4.5) return max(abs(c.x)/far.x, abs(c.y)/far.y);
  if(mode<5.5) return length(c*vec2(outA,1.0))/max(length(far*vec2(outA,1.0)), 0.0001);
  if(mode<6.5) return abs(c.x)/far.x;
  if(mode<7.5) return abs(c.y)/far.y;
  if(mode<8.5) return fract(tu.x*n);
  if(mode<9.5) return fract(tu.y*n);
  if(mode<10.5){ float a = ((abs(c.x) + abs(c.y)) > 1e-12 ? atan(c.y, c.x) : 0.0)/6.2832 + 0.5; return fract(a); }
  if(mode<11.5) return fract((tu.x + tu.y)*n*0.5);
  return h21(floor(tu*vec2(n*2.0, n)));
}
/* SLIDE moves the incoming picture in from an edge; STRETCH squashes it in.
   Both are transitions where B is repositioned rather than revealed. */
vec2 slideUV(vec2 uv, float dir, float t, out float inside){
  vec2 d = dir<0.5 ? vec2(1.0,0.0) : dir<1.5 ? vec2(-1.0,0.0) : dir<2.5 ? vec2(0.0,1.0) : vec2(0.0,-1.0);
  vec2 p = uv + d*(1.0-t);
  inside = step(0.0,p.x)*step(p.x,1.0)*step(0.0,p.y)*step(p.y,1.0);
  return p;
}
vec2 stretchUV(vec2 uv, float dir, float t, out float inside){
  float k = max(t, 0.0001);
  vec2 p = uv;
  if(dir<0.5){ p.x = uv.x/k; }
  else if(dir<1.5){ p.x = 1.0-(1.0-uv.x)/k; }
  else if(dir<2.5){ p.y = uv.y/k; }
  else { p.y = 1.0-(1.0-uv.y)/k; }
  inside = step(0.0,p.x)*step(p.x,1.0)*step(0.0,p.y)*step(p.y,1.0);
  return p;
}
/* the keyer proper: clip and softness set where the matte turns over, GAIN
   sets how hard it turns, DENSITY sets how opaque it can ever get */
float keyMatte(vec2 pA, vec2 pB){
  vec3 ks = (u_mixKeySrc > 0.5) ? texture(u_texA, clamp(pA,0.0,1.0)).rgb
                                : texture(u_texB, clamp(pB,0.0,1.0)).rgb;
  float k = keyOf(ks,
                  u_mixKey > 2.5 ? 1.0 : 0.0,
                  u_mixKeyHue, u_mixKeyThresh, u_mixKeySoft,
                  (u_mixKey < 1.5) ? 1.0-u_mixKeyInv : u_mixKeyInv);
  k = pow(clamp(k,0.0,1.0), mix(3.2, 0.3, clamp(u_mixKeyGain,0.0,1.0)));
  return k * clamp(u_mixKeyDens, 0.0, 1.0);
}
/* The same coverage calculation the mixer uses, evaluated anywhere on the
   frame. The melt stage needs it at neighbouring points to find the boundary
   and which way it faces, which is cheap here because the wipe is analytic. */
float matteAt(vec2 uv, float mm, float t, float outA){
  float m = t, ins = 1.0;
  vec2 buv = uv;
  if(mm > 0.5 && mm < 12.5){
    float d = wipeField(uv, mm, outA);
    if(u_wipeInv>0.5) d = 1.0-d;
    float sw = max(u_wipeSoft*0.5, 0.002);
    m = smoothstep(d-sw, d+sw, t*(1.0+2.0*sw)-sw);
  } else if(mm > 12.5 && mm < 16.5){
    buv = slideUV(uv, mm-13.0, t, ins); m = ins;
  } else if(mm > 16.5 && mm < 20.5){
    buv = stretchUV(uv, mm-17.0, t, ins); m = ins;
  }
  if(u_mixKey > 0.5){
    if(u_mixKey < 3.5){
      m *= keyMatte(uv, buv);
    } else {
      float sz = 0.08 + u_pipSize*0.62;
      vec2 ctr = vec2(0.5,0.5) + vec2(u_pipX, u_pipY)*0.42;
      vec2 hw = vec2(sz*0.5, sz*0.5*outA);
      vec2 q = (uv - ctr)/hw;
      m = step(max(abs(q.x),abs(q.y)), 1.0)*t;
    }
  }
  return clamp(m, 0.0, 1.0);
}
vec3 applyMelt(vec3 src, vec2 uv, float outA, float band, vec2 en){
  /* ---- the melt's feedback ----
     EDGE keeps what this always did: only the band around the seam dissolves
     the last frame back in, so the boundary smears and creeps and the rest of
     the picture is untouched. It is also why the control appeared to do
     nothing on a plain dissolve — a dissolve has no seam to stand on.
     FRAME feeds the whole picture back through itself, rotated and scaled a
     little each pass, which is what video feedback actually is: a trail that
     goes somewhere rather than a smudge that sits still. MOTION does the same
     but weighted by how much the picture changed since last frame, so a still
     shot stays clean and anything that moves drags a tail. */
  bool meltOn = u_hasPrev > 0.5 && u_edgeHold > 0.002 &&
                ((u_meltMode > 0.5 && u_edgeAmt > 0.002) || (u_meltMode < 0.5 && band > 0.001));
  if(meltOn){
    vec2 puv = uv; float w = band;
    if(u_meltMode > 0.5){
      /* a rotation and a scale about the centre, per pass. Small numbers: at
         sixty passes a second a tenth of a degree is already a spiral. */
      vec2 c = (uv - 0.5) * vec2(outA, 1.0);
      float ro = u_edgeSwirl * 0.10;
      float zo = 1.0 - u_meltZoom * 0.05;
      float cs = cos(ro), sn = sin(ro);
      c = vec2(cs*c.x - sn*c.y, sn*c.x + cs*c.y) * zo;
      puv = c / vec2(outA, 1.0) + 0.5;
      w = 1.0;
      if(u_meltMode > 1.5 && u_meltMode < 2.5){
        vec3 lw = vec3(0.299, 0.587, 0.114);
        float d = abs(dot(src, lw) - dot(texture(u_prev, uv).rgb, lw));
        w = clamp(d * (3.0 + u_edgeWidth*14.0), 0.0, 1.0);
      }
    } else {
      puv = uv + en * (0.0015 + u_edgeAmt*0.04);
    }
    puv = clamp(puv, 0.0, 1.0);
    vec3 pv = texture(u_prev, puv).rgb;
    /* softening per pass is the difference between a smear and a stack of
       ghosts: without it every copy is sharp and the trail reads as strobing */
    if(u_meltSoft > 0.002){
      float sr = u_meltSoft * 0.006;
      pv = (pv + texture(u_prev, clamp(puv+vec2(sr/outA,0.0),0.0,1.0)).rgb
              + texture(u_prev, clamp(puv-vec2(sr/outA,0.0),0.0,1.0)).rgb
              + texture(u_prev, clamp(puv+vec2(0.0,sr),0.0,1.0)).rgb
              + texture(u_prev, clamp(puv-vec2(0.0,sr),0.0,1.0)).rgb) * 0.2;
    }
    if(u_edgeChroma > 0.002){
      /* colour runs further than luma, the way it does off a composite edge */
      vec2 co = (u_meltMode > 0.5) ? (puv - uv) : (en * (0.0015 + u_edgeAmt*0.04));
      vec3 pc = texture(u_prev, clamp(puv + co*3.0*u_edgeChroma, 0.0, 1.0)).rgb;
      vec3 y1 = rgb2yiq(pv), y2 = rgb2yiq(pc);
      pv = yiq2rgb(vec3(y1.x, mix(y1.yz, y2.yz, u_edgeChroma)));
    }
    /* a turn of the colour wheel on every pass, which is where feedback gets
       its rainbows from: the trail changes hue as it ages */
    if(abs(u_meltHue) > 0.002){
      vec3 yy = rgb2yiq(pv);
      float ha = u_meltHue * 0.22, hc = cos(ha), hs = sin(ha);
      pv = yiq2rgb(vec3(yy.x, hc*yy.y - hs*yy.z, hs*yy.y + hc*yy.z));
    }
    /* How much of the last frame survives, and the ceiling on it.
       The amount used to be clamped at unity before it reached the blend, so
       the whole top half of the MELT control did nothing at all in the frame
       modes: it only lengthened the edge offset. It drives the blend across
       its whole travel now, and both it and HOLD lift the ceiling as they go
       past one, so the top of the range is a picture made almost entirely of
       its own history — a trail that never quite settles, which is what a
       feedback loop pointed at itself actually does. */
    float hcap = min(0.90 + max(u_edgeAmt-1.0, 0.0)*0.055
                          + max(u_edgeHold-1.0, 0.0)*0.055, 0.998);
    float mixAmt = (u_meltMode < 0.5) ? (band * u_edgeHold)
                  : (u_meltMode > 2.5) ? (w * u_edgeHold)
                                       : (w * u_edgeHold * u_edgeAmt);
    if(u_meltMode > 4.5){
      float bg = smoothstep(0.001, 0.02, u_abMix) * smoothstep(0.001, 0.02, 1.0 - u_abMix) * (4.0 * u_abMix * (1.0 - u_abMix));
      mixAmt *= bg;
    }
    src = mix(src, pv, clamp(mixAmt, 0.0, hcap));
  }
  return src;}
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  float outA = u_res.x/u_res.y;
  /* One picture, or the fader down: there is nothing to mix, and running
     the wipes, the keyer and twenty-four blend modes to arrive back at
     picture A would be a waste. The melt still gets its turn, because it
     feeds back this stage's own output and that exists whether or not
     anything is being mixed into it. Without this the control did nothing
     at all unless the fader was up AND the transition had a visible seam,
     which is two invisible conditions and most of the reason it read as a
     control that does not work. */
  if(u_hasB<0.5 || u_abMix<0.0005){
    vec4 s0 = texture(u_texA, uv);
    if(u_meltMode > 0.5 && u_meltMode < 4.5) s0.rgb = applyMelt(s0.rgb, uv, outA, 0.0, vec2(0.0));
    O = s0; return;
  }
  float t = u_abMix;
  float mm = u_mixMode;
  /* ---- 0. the dirty mixer ----
     A bench mixer that has been dropped, or had its crossbar chip lifted,
     does not fail smoothly. It fires: the switcher jumps to the wrong input
     for a field, the timebase is knocked sideways and crawls back, a band of
     lines drops out to whatever is on the other side of the crossbar, and the
     switching transient sprays noise across the picture. So this runs on an
     event clock rather than as a continuous wobble: DIRT decides how often a
     tick fires at all, RATE how fast the clock runs, and the four flavours
     decide what a firing does. Everything decays inside its own tick. */
  float dirtE = 0.0, dirtSeed = 0.0;
  vec2 duv = uv;
  if(u_mixDirt > 0.002){
    float dr = 0.5 + u_mixDirtRate*15.0;
    float ph = u_time*dr;
    float tk = floor(ph), fr = fract(ph);
    dirtSeed = tk;
    float fire = step(h21(vec2(tk, 7.71)), clamp(u_mixDirt,0.0,1.0)*0.85);
    dirtE = fire * exp(-fr*mix(11.0, 1.6, u_mixDirt));
    /* the knock: a horizontal shove that shears down the frame and recovers */
    float kn = dirtE*u_mixDirtKnock;
    if(kn > 0.0005){
      float rowI = floor(uv.y*u_res.y);
      float shove = (h21(vec2(tk, 5.53))-0.5)*0.16*kn;
      shove *= mix(1.0, 1.0-uv.y, 0.6);
      shove += (h21(vec2(rowI, tk*0.77))-0.5)*0.05*kn;
      duv.x += shove;
      duv.y = fract(duv.y + (h21(vec2(tk, 2.19))-0.5)*0.06*kn);
    }
  }
  vec3 a = texture(u_texA, clamp(duv,0.0,1.0)).rgb;
  /* ---- 1. where does B come from, and how much of it shows ---- */
  vec2 buv = duv;
  float m = t, inside = 1.0, wipeBand = 0.0;
  if(mm > 0.5 && mm < 12.5){
    float d = wipeField(duv, mm, outA);
    if(u_wipeInv>0.5) d = 1.0-d;
    float sw = max(u_wipeSoft*0.5, 0.002);
    float tt = t*(1.0+2.0*sw)-sw;
    m = smoothstep(d-sw, d+sw, tt);
    /* BORDER WIPE: a coloured rule laid along the join, as on a bench mixer */
    if(u_wipeBord > 0.002){
      float bw = 0.004 + u_wipeBord*0.1;
      float borderDist = abs(d - tt);
      float clockFade = 1.0;
      if(mm > 9.5 && mm < 10.5){
        float ttClamped = clamp(tt, 0.0, 1.0);
        clockFade = smoothstep(0.0, 0.02, tt) * (1.0 - smoothstep(0.98, 1.0, tt));
        borderDist = abs(d - ttClamped);
        borderDist = min(borderDist, 1.0 - borderDist);
        float rep = max(1.0, floor(u_wipeRep + 0.5));
        vec2 tu = (rep > 1.5) ? fract(duv * rep) : duv;
        vec2 c = (tu - 0.5 - vec2(u_wipeX, u_wipeY) * 0.5) * vec2(outA, 1.0);
        borderDist *= max(length(c), 0.02) * 6.2831853;
        bw = 0.003 + u_wipeBord * 0.022;
      }
      wipeBand = (1.0 - smoothstep(bw*0.45, bw, borderDist)) * clockFade * step(0.004, t) * step(t, 0.996);
    }
  } else if(mm > 12.5 && mm < 16.5){
    buv = slideUV(duv, mm-13.0, t, inside);
    m = inside;
  } else if(mm > 16.5 && mm < 20.5){
    buv = stretchUV(duv, mm-17.0, t, inside);
    m = inside;
  }
  /* ---- 2. the key stage, independent of the transition ---- */
  float border = 0.0, keyEdge = 0.0, keyShad = 0.0;
  if(u_mixKey > 0.5){
    if(u_mixKey < 3.5){
      /* 1 = white luma, 2 = black luma, 3 = chroma. The key is taken from the
         incoming picture, so its bright, dark or coloured parts drop out. */
      float km = keyMatte(duv, buv);
      /* BORDER and SHADOW are the title-edge treatments a bench mixer offers:
         the matte is grown outward for an outline, and offset down-right and
         darkened for a drop shadow. Both read from the same matte. */
      if(u_mixKeyEdge > 0.002){
        float r = (0.002 + u_mixKeyEdge*0.02);
        vec2 rx = vec2(r/outA, 0.0), ry = vec2(0.0, r);
        float g = max(max(keyMatte(duv-rx, buv-rx), keyMatte(duv+rx, buv+rx)),
                      max(keyMatte(duv-ry, buv-ry), keyMatte(duv+ry, buv+ry)));
        g = max(g, max(keyMatte(duv-rx-ry, buv-rx-ry), keyMatte(duv+rx+ry, buv+rx+ry)));
        keyEdge = clamp(g - km, 0.0, 1.0);
      }
      if(u_mixKeyShadow > 0.002){
        float sh = u_mixKeyShadow*0.035;
        vec2 so = vec2(sh/outA, -sh);
        keyShad = clamp(keyMatte(duv - so, buv - so) - km, 0.0, 1.0);
      }
      m *= km;
    } else {
      /* picture in picture: B is scaled into a subscreen with a border */
      float sz = 0.08 + u_pipSize*0.62;
      vec2 ctr = vec2(0.5,0.5) + vec2(u_pipX, u_pipY)*0.42;
      vec2 hw = vec2(sz*0.5, sz*0.5*outA);
      vec2 q = (duv - ctr)/hw;
      buv = q*0.5 + 0.5;
      float bw = u_pipBorder*0.16;
      float inBox = step(max(abs(q.x),abs(q.y)), 1.0);
      border = step(max(abs(q.x),abs(q.y)), 1.0+bw) - inBox;
      m = inBox*t;
    }
  }
  /* ---- 3. the melt: treat the boundary itself as a feedback region ----
     The matte is sampled at four points a chosen distance away. Where those
     four disagree we are standing on the edge, and the direction in which
     they disagree is the way the edge faces. That gives a band of controlled
     width with a normal, and everything else follows from it: the incoming
     picture is dragged along the normal so the seam smears, and the mixer's
     own last frame is dissolved back in inside the band, so the smear stays
     put and creeps a little further out every frame. That is what makes it
     melt instead of blur, and it only happens at the edge. */
  float band = 0.0; vec2 en = vec2(0.0);
  if(u_edgeAmt > 0.002 && u_meltMode < 0.5){
    float r = 0.004 + u_edgeWidth*0.085;
    vec2 rx = vec2(r/outA, 0.0), ry = vec2(0.0, r);
    float mL = matteAt(duv-rx, mm, t, outA), mR = matteAt(duv+rx, mm, t, outA);
    float mD = matteAt(duv-ry, mm, t, outA), mU = matteAt(duv+ry, mm, t, outA);
    float mn = min(min(mL,mR),min(mD,mU)), mx = max(max(mL,mR),max(mD,mU));
    band = clamp((mx-mn)*1.25, 0.0, 1.0);
    vec2 g = vec2(mR-mL, mU-mD);
    float gl = length(g);
    en = (gl > 1e-5) ? g/gl : vec2(0.0);
    float sa = u_edgeSwirl*1.5708;
    en = vec2(cos(sa)*en.x - sin(sa)*en.y, sin(sa)*en.x + cos(sa)*en.y);
    /* CREEP pushes the melt onto the outgoing side, so the shape bleeds into
       the background rather than the background eating into the shape */
    band *= mix(1.0, 1.0 - clamp(m,0.0,1.0), u_edgeCreep);
  }
  if(u_meltMode > 2.5 && u_hasPrev > 0.5 && u_edgeAmt > 0.002){
    float amt = clamp(u_edgeAmt, 0.0, 2.0);
    /* both ends of the fader stay honest: with one picture showing there is
       nothing for it to melt into, and the trail alone carries the effect */
    float gt = smoothstep(0.0, 0.10, t) * smoothstep(0.0, 0.10, 1.0-t);
    float ro = u_edgeSwirl * 0.10, zo = 1.0 - u_meltZoom * 0.05;
    vec2 cc = (uv - 0.5) * vec2(outA, 1.0);
    cc = vec2(cos(ro)*cc.x - sin(ro)*cc.y, sin(ro)*cc.x + cos(ro)*cc.y) * zo;
    vec2 puv = clamp(cc / vec2(outA, 1.0) + 0.5, 0.0, 1.0);
    vec3 lwv = vec3(0.299, 0.587, 0.114);
    float pl = dot(texture(u_prev, puv).rgb, lwv);
    float sft = max(0.02, 0.34 - u_edgeWidth*0.30);
    if(u_meltMode < 3.5){
      /* MELD: the last frame is the wipe's contour map. Bright history pulls
         the incoming picture through, dark history holds the outgoing one, so
         islands of each open up inside the other and drift. */
      float mm2 = clamp((m + (pl-0.5)*amt*1.5 - 0.5)/sft + 0.5, 0.0, 1.0);
      m = mix(m, mm2, gt);
    } else if(u_meltMode < 4.5){
      /* DRIP: the same contour read along one direction and taken at its
         brightest, so the melted region runs the way wet paint runs. SWIRL
         turns the direction, MELT sets how far it reaches. */
      float ang = u_edgeSwirl * 6.28318;
      vec2 dir = vec2(sin(ang), -cos(ang));
      float acc = pl;
      for(int i=1;i<=6;i++){
        vec2 su = clamp(puv - dir*(float(i)/6.0)*amt*0.07, 0.0, 1.0);
        acc = max(acc, dot(texture(u_prev, su).rgb, lwv));
      }
      float mm2 = clamp((m + (acc-0.5)*amt*1.7 - 0.5)/sft + 0.5, 0.0, 1.0);
      m = mix(m, mm2, gt);
    } else {
      /* BLEED: 9-tap Sobel smoothed luminance stencil (2..4px) + abMix auto-gate */
      float bGate = smoothstep(0.001, 0.02, t) * smoothstep(0.001, 0.02, 1.0 - t) * (4.0 * t * (1.0 - t));
      if(bGate > 0.0001){
        vec2 px = 1.0 / u_res;
        float rad = mix(2.0, 4.0, clamp(u_edgeWidth * 0.5, 0.0, 1.0));
        vec2 sx = vec2(px.x * rad, 0.0), sy = vec2(0.0, px.y * rad);
        float lTL = dot(texture(u_prev, clamp(puv - sx + sy, 0.0, 1.0)).rgb, lwv);
        float lTC = dot(texture(u_prev, clamp(puv      + sy, 0.0, 1.0)).rgb, lwv);
        float lTR = dot(texture(u_prev, clamp(puv + sx + sy, 0.0, 1.0)).rgb, lwv);
        float lML = dot(texture(u_prev, clamp(puv - sx     , 0.0, 1.0)).rgb, lwv);
        float lMR = dot(texture(u_prev, clamp(puv + sx     , 0.0, 1.0)).rgb, lwv);
        float lBL = dot(texture(u_prev, clamp(puv - sx - sy, 0.0, 1.0)).rgb, lwv);
        float lBC = dot(texture(u_prev, clamp(puv      - sy, 0.0, 1.0)).rgb, lwv);
        float lBR = dot(texture(u_prev, clamp(puv + sx - sy, 0.0, 1.0)).rgb, lwv);
        vec2 g = vec2((lTR + 2.0*lMR + lBR) - (lTL + 2.0*lML + lBL),
                      (lTL + 2.0*lTC + lTR) - (lBL + 2.0*lBC + lBR)) * 0.25;
        float plSm = (lTL + lTR + lBL + lBR + 2.0*(lTC + lML + lMR + lBC) + 4.0*pl) * 0.0625;
        vec2 dsp = g * amt * 0.55 * bGate;
        a = texture(u_texA, clamp(duv - dsp, 0.0, 1.0)).rgb;
        buv = clamp(buv + dsp, 0.0, 1.0);
        m = clamp(m + (plSm - 0.5) * amt * 0.6 * bGate, 0.0, 1.0);
      }
    }
  }
  vec2 bd = en * band * u_edgeAmt * 0.055;
  vec3 b = texture(u_texB, clamp(buv + bd, 0.0, 1.0)).rgb;
  /* a firing can throw the crossbar to the wrong input for a moment */
  if(dirtE > 0.001 && u_mixDirtCut > 0.002){
    float want = step(0.5, h21(vec2(dirtSeed, 3.17)));
    m = mix(m, want, clamp(dirtE*u_mixDirtCut*1.4, 0.0, 1.0));
  }
  vec3 src = combine(a, b, clamp(m,0.0,1.0), u_mixBlend);
  /* the keyed edge treatments sit on top of the composite */
  if(keyShad > 0.001) src = mix(src, src*(1.0 - 0.8*u_mixKeyShadow), keyShad);
  if(keyEdge > 0.001) src = mix(src, backCol(u_mixKeyEdgeCol), keyEdge*clamp(u_mixKeyEdge*3.0,0.0,1.0));
  if(wipeBand > 0.001) src = mix(src, backCol(u_wipeBordCol), wipeBand*clamp(u_wipeBord*2.5,0.0,1.0));
  src = applyMelt(src, uv, outA, band, en);
  if(border > 0.5) src = mix(src, vec3(1.0), t);
  /* ---- 4. what is left of a firing: dropped lines and switching noise ---- */
  if(dirtE > 0.001){
    if(u_mixDirtDrop > 0.002){
      float bandH = 2.0 + 26.0*h21(vec2(dirtSeed, 1.31));
      float rowb = floor(uv.y*u_res.y/bandH);
      float dh = h21(vec2(rowb, dirtSeed*0.77));
      float drop = step(1.0 - clamp(u_mixDirtDrop*dirtE*1.3, 0.0, 0.95), dh);
      if(drop > 0.5){
        /* half the time the line drops through to the other side of the
           crossbar, half the time to nothing at all */
        float toOther = step(0.5, h21(vec2(rowb*1.7, dirtSeed)));
        float sk = (h21(vec2(rowb, dirtSeed*2.3))-0.5)*0.09;
        vec3 alt = mix(texture(u_texA, clamp(vec2(uv.x+sk, uv.y),0.0,1.0)).rgb,
                       texture(u_texB, clamp(vec2(uv.x+sk, uv.y),0.0,1.0)).rgb, toOther);
        float dead = step(0.82, h21(vec2(rowb*3.1, dirtSeed)));
        alt = mix(alt, vec3(h21(vec2(floor(uv.x*u_res.x/2.5), rowb+dirtSeed))*0.5), dead);
        src = mix(src, alt, clamp(u_mixDirtDrop*1.2, 0.0, 1.0));
      }
    }
    if(u_mixDirtNoise > 0.002){
      float nx = floor(uv.x*u_res.x/3.0);
      float ny = floor(uv.y*u_res.y);
      float nz = h21(vec2(nx + ny*13.7, dirtSeed*7.3)) - 0.5;
      src += nz*u_mixDirtNoise*dirtE*1.6;
      src = mix(src, vec3(dot(src, vec3(0.299,0.587,0.114))), u_mixDirtNoise*dirtE*0.5);
    }
  }
  /* coverage crossfades with the picture: where neither input has any, the
     mixer has none either, and the display leaves it black */
  float ca = texture(u_texA, clamp(duv,0.0,1.0)).a;
  float cb = texture(u_texB, clamp(buv + bd, 0.0, 1.0)).a;
  float mc = clamp(m, 0.0, 1.0);
  float alpha = (u_mixAlphaLaw > 0.5 || u_linearHdr > 0.5) ? mix(ca, cb, mc) : max(ca*(1.0-mc), cb*mc);
  O = vec4(u_linearHdr > 0.5 ? max(src, 0.0) : clamp(src, 0.0, 1.6), alpha);
}
