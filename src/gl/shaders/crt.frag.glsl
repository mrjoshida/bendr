uniform sampler2D u_tex; uniform sampler2D u_persist;
uniform vec2 u_procRes;
uniform float u_scanlines,u_beamWidth,u_beamShape,u_aperture,u_maskDark,u_curvature,u_cornerRound;
uniform float u_vignette,u_time,u_outModel,u_hasPersist;
uniform float u_bloom,u_bloomRad,u_halation,u_defocus,u_grain,u_grainSize,u_grainChroma,u_grainModel,u_grainStage;
uniform uint u_frameId;
uniform float u_outGamma,u_outBright,u_outContrast,u_outSat,u_outWarmth,u_blackLevel,u_whiteClip;
uniform float u_phosphor,u_hvSag;
uniform float u_letterbox,u_pillarbox,u_bezel,u_glassRefl,u_dust,u_scratches,u_ovMoire,u_rollShutter,u_safeArea;
uniform sampler2D u_osd;
uniform float u_lensDist,u_lensCA,u_lensStreak,u_streakHue,u_lensSmudge;
uniform float u_lightLeak,u_leakHue,u_gateWeave,u_gateHair,u_stuckPix,u_lcdGrid;
uniform float u_osdShow,u_osdGlow;
uniform float u_linearHdr,u_linearOdt;
uniform float u_crtDynConv,u_tubeLagModel,u_leakModel,u_lensPsfModel,u_filmDone,u_texIsLinear,u_physActive;
uniform vec2 u_crtStaticR,u_crtStaticB,u_crtDynR,u_crtDynB;
uniform sampler2D u_probeT; uniform float u_probe,u_rows;
vec3 hsvOut(vec3 c){
  vec3 q = abs(fract(c.xxx + vec3(0.0, 2.0/3.0, 1.0/3.0))*6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(q-1.0, 0.0, 1.0), c.y);
}
/* value noise: four hashed corners, smoothstep between them. Used for the
   smears on the glass and for the gate weave, both of which need something
   that drifts rather than fizzes. */
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f*f*(3.0-2.0*f);
  float a = h21(i), b = h21(i+vec2(1.0,0.0)), c2 = h21(i+vec2(0.0,1.0)), d2 = h21(i+vec2(1.0,1.0));
  return mix(mix(a,b,f.x), mix(c2,d2,f.x), f.y);
}
float fbm2(vec2 p){ return vnoise(p)*0.6 + vnoise(p*2.1+7.3)*0.3 + vnoise(p*4.3+13.1)*0.1; }
float lum3(vec3 c){ return dot(c, vec3(0.299,0.587,0.114)); }
vec3 maskAt(vec2 fc, float model){
  float dark = 1.0 - u_maskDark*0.55;
  if(model<1.5){ float m = mod(fc.x, 3.0);
    return vec3(m<1.0?1.0:dark, (m>=1.0&&m<2.0)?1.0:dark, m>=2.0?1.0:dark); }
  if(model<2.5){ vec2 g = floor(fc/vec2(3.0,6.0));
    float off = mod(g.y,2.0)*1.5;
    float m = mod(fc.x+off, 3.0);
    float v = mod(fc.y, 6.0) < 5.0 ? 1.0 : dark;
    return vec3(m<1.0?1.0:dark, (m>=1.0&&m<2.0)?1.0:dark, m>=2.0?1.0:dark)*v; }
  if(model<3.5){ vec2 q = fc/vec2(6.0,6.0);
    vec2 f = fract(q)-0.5;
    float r = length(f);
    float tri = mod(floor(q.x)+floor(q.y)*2.0, 3.0);
    vec3 t = vec3(tri<0.5?1.0:dark, (tri>=0.5&&tri<1.5)?1.0:dark, tri>=1.5?1.0:dark);
    return t*(1.0-smoothstep(0.28,0.5,r)*u_maskDark); }
  if(model<4.5){ float m = mod(fc.x, 2.0);
    return mix(vec3(1.0), vec3(m<1.0?1.06:dark), 0.85); }
  return vec3(1.0);
}
vec3 sampleDispBilinear(sampler2D tx, vec2 uv, vec2 res, bool doOdt){
  if(!doOdt) return texture(tx, uv).rgb;
  vec2 f = clamp(uv * res - 0.5, vec2(0.0), res - 1.0);
  ivec2 i0 = ivec2(floor(f));
  ivec2 i1 = min(i0 + 1, ivec2(res) - 1);
  vec2 w = fract(f);
  vec3 c00 = linearToSrgb(clamp(texelFetch(tx, i0, 0).rgb, 0.0, 1.0));
  vec3 c10 = linearToSrgb(clamp(texelFetch(tx, ivec2(i1.x, i0.y), 0).rgb, 0.0, 1.0));
  vec3 c01 = linearToSrgb(clamp(texelFetch(tx, ivec2(i0.x, i1.y), 0).rgb, 0.0, 1.0));
  vec3 c11 = linearToSrgb(clamp(texelFetch(tx, i1, 0).rgb, 0.0, 1.0));
  return mix(mix(c00, c10, w.x), mix(c01, c11, w.x), w.y);
}
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  vec2 p = uv*2.0-1.0;
  /* geometry: barrel + HV sag (picture breathes wider as it gets brighter) */
  float sag = 0.0;
  if(u_hvSag>0.003){ sag = u_hvSag*0.035*(lum3(texture(u_tex, vec2(0.5)).rgb)+0.35); }
  p *= 1.0 + u_curvature*0.09*dot(p,p) - sag;
  vec2 cuv = p*0.5+0.5;
  /* the lens, as distinct from the tube: a real barrel or pincushion term
     applied to the whole picture, plus the gate weave of a projector whose
     registration pins have worn. Both happen before anything is sampled, so
     the picture genuinely moves rather than being smeared. */
  if(abs(u_lensDist)>0.003){
    vec2 dl = cuv-0.5; float r2 = dot(dl,dl);
    cuv = 0.5 + dl*(1.0 + u_lensDist*0.9*r2);
  }
  if(u_gateWeave>0.003){
    float tw = u_time*1.7;
    vec2 wv = vec2(vnoise(vec2(tw, 3.1))-0.5, vnoise(vec2(tw*0.8+11.0, 7.9))-0.5);
    wv += vec2(0.0, (h21(vec2(floor(u_time*24.0), 5.0))-0.5)*0.35);
    cuv += wv*u_gateWeave*0.03;
  }
  /* Rounded corners and the raster edge, anti-aliased.
     This used to be a hard discard, which put a full-brightness picture texel
     immediately against pure black. On bright material that reads as a lit rim
     tracing the tube, and every curve stair-steps. The mask is now built in
     screen space with fwidth, so the picture fades out across the pixel the
     edge actually falls on, the way a real raster does. */
  float tube = 1.0;
  bool flatPhys = (u_physActive > 0.5)
    && (u_curvature <= 0.001) && (u_cornerRound <= 0.001)
    && (abs(u_lensDist) <= 0.003) && (u_gateWeave <= 0.003) && (abs(u_hvSag) <= 0.003);
  if (!flatPhys) {
    vec2 ab = abs(p) - vec2(1.0 - u_cornerRound*0.18);
    float corner = length(max(ab,0.0)) + min(max(ab.x, ab.y), 0.0) - u_cornerRound*0.18;
    float caa = fwidth(corner)*0.75 + 1e-6;
    tube = 1.0 - smoothstep(-caa, caa, corner);
    /* the same for the edge of the picture itself: the last texel is not a
       bright line, it is where the raster stops */
    vec2 ed = min(cuv, 1.0-cuv);
    vec2 ew = fwidth(cuv)*0.75 + vec2(1e-6);
    tube *= smoothstep(0.0, ew.x, ed.x) * smoothstep(0.0, ew.y, ed.y);
    if(tube <= 0.0){ O=vec4(0.0,0.0,0.0,1.0); return; }
  }
  /* rolling shutter beat against the field rate */
  if(u_rollShutter>0.003){ cuv.y += sin((uv.y*3.0 + u_time*0.7)*3.14159)*u_rollShutter*0.004; }
  vec3 c = texture(u_tex, clamp(cuv,0.0,1.0)).rgb;
  /* r^2 corner-growing CRT gun misconvergence (mediaphys/tube.py crt_convergence). */
  bool alreadyOdt = false;
  if(u_crtDynConv > 0.001){
    bool rawHdr = (u_linearHdr > 0.5 && u_linearOdt < 0.5);
    bool doOdt = (u_filmDone < 0.5) && (u_linearHdr > 0.5 || u_texIsLinear > 0.5) && !rawHdr;
    vec2 texDim = vec2(textureSize(u_tex, 0));
    vec2 center = 0.5 * (u_res - 1.0);
    vec2 nc = ((gl_FragCoord.xy - 0.5) - center) / max(center, vec2(1.0));
    float r2 = dot(nc, nc);
    vec2 minUv = 0.5 / texDim;
    vec2 maxUv = (texDim - 0.5) / texDim;
    vec2 dR = u_crtStaticR + u_crtDynR * r2;
    vec2 dB = u_crtStaticB + u_crtDynB * r2;
    float rSamp = sampleDispBilinear(u_tex, clamp(cuv + vec2(-dR.x, dR.y) / u_res, minUv, maxUv), texDim, doOdt).r;
    float bSamp = sampleDispBilinear(u_tex, clamp(cuv + vec2(-dB.x, dB.y) / u_res, minUv, maxUv), texDim, doOdt).b;
    if(doOdt){
      c = linearToSrgb(clamp(c, 0.0, 1.0));
      alreadyOdt = true;
    }
    c.r = rSamp;
    c.b = bSamp;
  }
  /* PROBE: put an internal signal on the output instead of the picture. Every
     one of these already exists and drives something; none of them was ever
     visible. A tool you cannot see inside is a tool you can only use the way
     it was designed to be used. */
  if(u_probe > 0.5){
    float row = clamp(cuv.y, 0.0, 0.999)*u_rows;
    vec4 D = texelFetch(u_probeT, ivec2(int(row), 0), 0);
    if(u_probe < 1.5){
      /* the sync model's per-line displacement, drawn as a trace */
      float x = 0.5 + D.x*6.0;
      float tr = 1.0 - smoothstep(0.0, 3.0/u_res.x, abs(cuv.x - x));
      c = vec3(0.1,0.12,0.16)*step(abs(cuv.x-0.5), 0.0015)
        + vec3(0.15,1.0,0.85)*tr;
    } else if(u_probe < 2.5){
      /* per-line AGC gain and noise, as two stacked bars */
      c = vec3(D.y*0.9, D.z*0.9, D.w*0.9);
    }
  }
  /* transverse chromatic aberration: the three primaries focus at slightly
     different scales, so colour fringes grow towards the corners */
  if(u_lensCA>0.003){
    vec2 dc = cuv-0.5;
    float kr = 1.0 + u_lensCA*0.012, kb = 1.0 - u_lensCA*0.012;
    c.r = texture(u_tex, clamp(0.5+dc*kr, 0.0, 1.0)).r;
    c.b = texture(u_tex, clamp(0.5+dc*kb, 0.0, 1.0)).b;
  }
  /* phosphor persistence */
  if(u_tubeLagModel < 0.5 && u_phosphor>0.003 && u_hasPersist>0.5){
    /* the decay has already been applied in the store, per channel */
    c = max(c, texture(u_persist, clamp(cuv,0.0,1.0)).rgb);
  }
  /* defocus + bloom + halation */
  if((u_lensPsfModel < 0.5 && u_defocus>0.003) || u_bloom>0.003){
    vec2 px = 1.0/u_res;
    vec3 blur = vec3(0.0); float wsum = 0.0;
    float rad = (1.5 + u_bloomRad*16.0);
    for(int i=0;i<12;i++){
      float a = float(i)*0.5236;
      float r = (1.0 + mod(float(i),3.0))*0.45;
      vec2 off = vec2(cos(a), sin(a))*rad*r*px;
      vec2 tp = cuv+off;
      /* a tap past the edge of the picture contributes nothing, rather than
         returning the edge pixel again and stacking it into a bright rim */
      float inb = step(0.0,tp.x)*step(tp.x,1.0)*step(0.0,tp.y)*step(tp.y,1.0);
      float w = inb/(1.0+r*1.4);
      vec3 bt = texture(u_tex, clamp(tp,0.0,1.0)).rgb;
      if(alreadyOdt) bt = linearToSrgb(clamp(bt, 0.0, 1.0));
      blur += bt*w; wsum += w;
    }
    blur = (wsum > 0.0001) ? blur/wsum : c;
    if(u_lensPsfModel < 0.5) c = mix(c, blur, u_defocus*0.85);
    if(u_bloom>0.003){
      vec3 hot = max(blur - 0.42, 0.0)*1.9;
      vec3 tint = mix(vec3(1.0), vec3(1.25,0.62,0.42), u_halation);
      c += hot*u_bloom*1.5*tint;
    }
  }
  if(u_filmDone < 0.5 && (u_linearHdr > 0.5 || u_texIsLinear > 0.5)){
    if(u_linearHdr > 0.5 && u_lensStreak>0.003){
      vec3 st = vec3(0.0); float sw = 0.0;
      for(int i=1;i<=10;i++){
        float o = float(i)*(0.006 + u_bloomRad*0.02);
        float ww = 1.0/float(i);
        vec2 lp = cuv+vec2(o,0.0), rp = cuv-vec2(o,0.0);
        float li = step(0.0,lp.x)*step(lp.x,1.0), ri = step(0.0,rp.x)*step(rp.x,1.0);
        st += max(texture(u_tex, clamp(lp,0.0,1.0)).rgb-0.62, 0.0)*ww*li;
        st += max(texture(u_tex, clamp(rp,0.0,1.0)).rgb-0.62, 0.0)*ww*ri;
        sw += ww*2.0;
      }
      st /= max(sw, 0.0001);
      c += st*u_lensStreak*6.0*mix(vec3(1.0), vec3(0.3,0.55,1.7), u_streakHue);
    }
    if(u_linearHdr > 0.5 && u_linearOdt < 0.5){
      /* Linear HDR output mode (--out-exr / readFrameF32): stay unbounded scene-linear >= 0. */
      c = max(c - u_blackLevel, 0.0);
      if(abs(u_outGamma - 1.0) > 1e-4) c = pow(max(c, 0.0), vec3(1.0/max(0.05, u_outGamma)));
      if(abs(u_outContrast - 1.0) > 1e-4 || abs(u_outBright) > 1e-4) c = max((c - 0.5)*u_outContrast + 0.5 + u_outBright, 0.0);
      if(abs(u_outSat - 1.0) > 1e-4){
        float Llin = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = max(mix(vec3(Llin), c, u_outSat), 0.0);
      }
      if(abs(u_outWarmth) > 1e-4){
        c *= mix(vec3(1.0), vec3(1.12,1.0,0.86), max(u_outWarmth,0.0)) * mix(vec3(1.0), vec3(0.86,1.0,1.14), max(-u_outWarmth,0.0));
      }
      c *= 1.0 - u_vignette*0.9*pow(length(p*0.75), 2.6);
      if(u_letterbox>0.001 && (uv.y < u_letterbox || uv.y > 1.0-u_letterbox)) c = vec3(0.0);
      if(u_pillarbox>0.001 && (uv.x < u_pillarbox || uv.x > 1.0-u_pillarbox)) c = vec3(0.0);
      O = vec4(max(c,0.0)*tube*texture(u_tex, clamp(cuv,0.0,1.0)).a, 1.0);
      return;
    }
    /* Single explicit ODT linear -> sRGB before display-referred scanlines/mask/grain/overlays. */
    if(!alreadyOdt) c = linearToSrgb(clamp(c, 0.0, 1.0));
  }
  /* ---- display model ---- */
  float model = u_outModel;
  if(model > 0.5){
    /* beam profile scanlines (Lottes-style: gaussian beam whose width tracks brightness) */
    float lines = u_procRes.y;
    float fy = fract(cuv.y*lines) - 0.5;
    float bright = lum3(c);
    float w = u_beamWidth*(0.35 + 0.65*mix(1.0, bright, u_beamShape));
    float beam = exp(-(fy*fy)/max(0.005, w*w*0.22));
    c *= mix(1.0, beam*1.35, u_scanlines);
    c *= mix(vec3(1.0), maskAt(gl_FragCoord.xy, model), u_aperture);
    if(model>4.5) c = mix(c, vec3(lum3(c)), 0.85);
    if(model>5.5) c *= vec3(0.75,1.0,0.8);
  }
  /* ---- output transform ---- */
  c = max(c - u_blackLevel, 0.0);
  if(u_physActive < 0.5 || abs(u_outGamma - 1.0) > 1e-4) c = pow(max(c,0.0), vec3(1.0/max(0.05,u_outGamma)));
  c = (c-0.5)*u_outContrast + 0.5 + u_outBright;
  float L = lum3(c);
  c = mix(vec3(L), c, u_outSat);
  c *= mix(vec3(1.0), vec3(1.12,1.0,0.86), max(u_outWarmth,0.0)) * mix(vec3(1.0), vec3(0.86,1.0,1.14), max(-u_outWarmth,0.0));
  c = min(c, vec3(u_whiteClip));
  /* ---- overlays ---- */
  c *= 1.0 - u_vignette*0.9*pow(length(p*0.75), 2.6);
  if(u_glassRefl>0.003){
    float g = smoothstep(0.75, 0.0, length(uv-vec2(0.28,0.78)));
    c += g*u_glassRefl*0.16;
    c += smoothstep(0.5,0.0,abs(uv.x-uv.y*0.4-0.15))*u_glassRefl*0.05;
  }
  if(u_bezel>0.003){
    float edge = smoothstep(0.0, 0.06, min(min(cuv.x,1.0-cuv.x), min(cuv.y,1.0-cuv.y)));
    c = mix(c*0.15, c, mix(1.0, edge, u_bezel));
  }
  if(u_ovMoire>0.003){
    float mo = sin(gl_FragCoord.x*2.399)*sin(gl_FragCoord.y*2.017);
    c *= 1.0 + mo*u_ovMoire*0.18;
  }
  if(u_dust>0.003){
    float d = h21(floor(uv*vec2(180.0,140.0)) + floor(u_time*8.0)*13.0);
    if(d > 1.0-u_dust*0.012) c += 0.7;
    float dk = h21(floor(uv*vec2(150.0,120.0)) + 77.0);
    if(dk > 1.0-u_dust*0.008) c *= 0.25;
  }
  if(u_scratches>0.003){
    float sx = h21(vec2(floor(uv.x*90.0), floor(u_time*3.0)));
    if(sx > 1.0-u_scratches*0.05) c += vec3(0.35)*smoothstep(0.0,0.3,uv.y);
  }
  if(u_grainStage <= 0.5) c = applyGrain(c, gl_FragCoord.xy, (u_res.y/720.0)*max(u_grainSize, 0.25), u_time, u_frameId, u_grain, u_grainChroma, u_grainModel, max(1.0, u_whiteClip));
  /* ---- the lens and the room in front of the screen ---- */
  if(u_linearHdr <= 0.5 && u_lensStreak>0.003){
    /* anamorphic streak: a horizontal flare off anything hot enough to bloom,
       which is the one artefact that reads instantly as a lens rather than a
       filter, and it is blue because the coatings that cause it are */
    vec3 st = vec3(0.0); float sw = 0.0;
    for(int i=1;i<=10;i++){
      float o = float(i)*(0.006 + u_bloomRad*0.02);
      float ww = 1.0/float(i);
      vec2 lp = cuv+vec2(o,0.0), rp = cuv-vec2(o,0.0);
      float li = step(0.0,lp.x)*step(lp.x,1.0), ri = step(0.0,rp.x)*step(rp.x,1.0);
      st += max(texture(u_tex, clamp(lp,0.0,1.0)).rgb-0.62, 0.0)*ww*li;
      st += max(texture(u_tex, clamp(rp,0.0,1.0)).rgb-0.62, 0.0)*ww*ri;
      sw += ww*2.0;
    }
    st /= max(sw, 0.0001);
    c += st*u_lensStreak*6.0*mix(vec3(1.0), vec3(0.3,0.55,1.7), u_streakHue);
  }
  if(u_lensSmudge>0.003){
    /* dirty glass. A smear is only visible where something bright is behind
       it, which is why this is gated on the highlights rather than laid over
       the picture like a texture. */
    float sm = fbm2(uv*vec2(5.0,3.0)) * fbm2(uv*vec2(11.0,7.0)+4.4);
    sm = smoothstep(0.18, 0.62, sm);
    float hl = max(lum3(c)-0.35, 0.0);
    c += sm*hl*u_lensSmudge*1.6;
    c = mix(c, c*(1.0-sm*0.35), u_lensSmudge*0.4);
  }
  if(u_leakModel < 0.5 && u_lightLeak>0.003){
    /* film edge fog: light getting past the felt and fogging one side of the
       frame, wandering slowly and breathing */
    float ang = u_time*0.043;
    vec2 dir = vec2(cos(ang), sin(ang));
    float g = clamp(dot(uv-0.5, dir)*1.6 + 0.55, 0.0, 1.0);
    g = pow(g, 2.4) * (0.55 + 0.45*sin(u_time*0.61) * 0.5 + 0.225);
    g *= 0.75 + 0.25*fbm2(uv*3.0 + u_time*0.05);
    c += g*u_lightLeak*1.1*hsvOut(vec3(fract(u_leakHue), 0.75, 1.0));
  }
  if(u_gateHair>0.003){
    /* a hair caught in the gate, hanging from the top and twitching */
    float sway = (vnoise(vec2(u_time*1.3, 2.0))-0.5)*0.05;
    float hx = 0.26 + sway + sin(uv.y*9.0 + u_time*0.4)*0.02;
    float hair = 1.0 - smoothstep(0.0008, 0.0026, abs(uv.x-hx));
    hair *= smoothstep(1.0, 0.72, uv.y);
    c = mix(c, c*0.12, hair*u_gateHair);
  }
  if(u_lcdGrid>0.003){
    /* a flat panel rather than a tube: a subpixel lattice with a black grid */
    vec2 g = fract(gl_FragCoord.xy/3.0);
    float gx = smoothstep(0.0,0.16,g.x)*smoothstep(1.0,0.84,g.x);
    float gy = smoothstep(0.0,0.22,g.y)*smoothstep(1.0,0.78,g.y);
    c *= mix(1.0, gx*gy*1.22, u_lcdGrid);
  }
  if(u_stuckPix>0.003){
    /* dead and stuck pixels. They never move, which is exactly what makes
       them read as a fault in the panel and not as noise in the signal. */
    vec2 pc = floor(gl_FragCoord.xy);
    float r = h21(pc*0.371 + 3.7);
    if(r > 1.0 - u_stuckPix*0.0035){
      float kind = h21(pc*1.73 + 9.1);
      if(kind < 0.42) c = vec3(0.0);
      else if(kind < 0.66) c = vec3(1.0);
      else if(kind < 0.78) c = vec3(1.0,0.0,0.0);
      else if(kind < 0.9) c = vec3(0.0,1.0,0.0);
      else c = vec3(0.0,0.0,1.0);
    }
  }
  /* mattes and guides last */
  if(u_letterbox>0.001 && (uv.y < u_letterbox || uv.y > 1.0-u_letterbox)) c = vec3(0.0);
  if(u_pillarbox>0.001 && (uv.x < u_pillarbox || uv.x > 1.0-u_pillarbox)) c = vec3(0.0);
  if(u_safeArea>0.003){
    vec2 d90 = abs(uv-0.5)-vec2(0.45,0.45);
    vec2 d80 = abs(uv-0.5)-vec2(0.40,0.40);
    float g1 = step(-0.002, max(d90.x,d90.y))*step(max(d90.x,d90.y), 0.002);
    float g2 = step(-0.002, max(d80.x,d80.y))*step(max(d80.x,d80.y), 0.002);
    c = mix(c, vec3(0.2,1.0,0.9), (g1+g2)*u_safeArea*0.8);
  }
  /* the deck's own display, drawn last because on the machine it is burnt in
     after everything else and never obeys the picture's geometry */
  if(u_osdShow>0.003){
    vec4 od = texture(u_osd, vec2(uv.x, 1.0-uv.y));
    if(u_osdGlow>0.003){
      vec2 gp = 1.6/u_res;
      float ga = 0.0;
      for(int i=0;i<8;i++){
        float an = float(i)*0.7854;
        ga += texture(u_osd, vec2(uv.x,1.0-uv.y) + vec2(cos(an),sin(an))*gp*3.0).a;
      }
      c += od.rgb*(ga/8.0)*u_osdGlow*0.7*u_osdShow;
    }
    c = mix(c, od.rgb, od.a*u_osdShow);
  }
  /* the raster stops here, so everything laid over the picture stops with it */
  /* and blanking is black on the tube, whatever the chain painted there */
  O = vec4(max(c,0.0)*tube*texture(u_tex, clamp(cuv,0.0,1.0)).a, 1.0);
}
