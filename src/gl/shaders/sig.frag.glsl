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
uniform sampler2D u_tex; uniform sampler2D u_dispT;
uniform float u_time,u_frame,u_bypass,u_rows,u_rollBar;
uniform float u_vrollpos,u_humpos;
uniform float u_jitter,u_humBar;
uniform float u_chromaBleed,u_chromaDelay,u_rainbow,u_dotCrawl,u_ringing,u_signalNoise,u_chromaNoise;
uniform float u_lumaBleed,u_bleedDir,u_vBleed;
uniform float u_dropout,u_genLoss,u_genCount,u_dropoutLen,u_chromaLoss;
uniform float u_tapeSpeed,u_edgeDmg,u_printThru,u_hiss,u_stillNoise,u_shuttleNz;
uniform float u_chanIdx,u_tpStill,u_tpShuttle;
uniform float u_keyMode,u_keyThresh,u_keySoft,u_keyInv,u_keyHue,u_keyFx;
float lum(vec2 p){ return dot(texture(u_tex, vec2(clamp(p.x,0.0,1.0), fract(p.y))).rgb, vec3(0.299,0.587,0.114)); }
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  if(u_bypass>0.5){ O = texture(u_tex,uv); return; }
  float t = u_time;
  /* per-scanline sync signal from the CPU PLL model: x=displacement y=AGC gain z=noise gain */
  float row = uv.y*u_rows;
  int i0 = clamp(int(row),0,int(u_rows)-1);
  int i1 = min(i0+1,int(u_rows)-1);
  int ci = int(u_chanIdx);
  vec4 D = mix(texelFetch(u_dispT,ivec2(i0,ci),0), texelFetch(u_dispT,ivec2(i1,ci),0), fract(row));
  float dx = D.x, rowGain = D.y, noiseG = D.z, hfl = clamp(D.w,0.0,1.0);
  float sigOn = abs(dx) + abs(1.0-rowGain) + noiseG + hfl + abs(u_vrollpos) + u_rollBar
    + u_jitter + u_humBar + u_chromaBleed + abs(u_chromaDelay) + u_rainbow + u_dotCrawl
    + u_ringing + u_signalNoise + u_chromaNoise + u_lumaBleed + u_vBleed + u_dropout
    + u_genLoss + u_chromaLoss + u_tapeSpeed + u_edgeDmg + u_printThru + u_hiss
    + u_stillNoise + u_shuttleNz + u_tpStill + abs(u_tpShuttle);
  if(sigOn < 0.0001){ O = texture(u_tex, uv); return; }
  /* generation loss compounds: each dub costs bandwidth, adds noise, loses chroma */
  float gEff = 1.0 - pow(1.0 - clamp(u_genLoss,0.0,0.98)*0.5, max(u_genCount,1.0));
  float sp = u_tapeSpeed;
  float rowI = floor(uv.y*u_res.y);
  dx += (h21(vec2(rowI, floor(t*479.0)))-0.5)*0.0018*u_jitter;
  /* interlace comb shimmer (only when jitter > 0) */
  float dy = u_vrollpos + ((u_jitter > 0.0005) ? ((mod(u_frame,2.0)<1.0)?0.5:-0.5)*(0.25+0.75*u_jitter)/u_res.y : 0.0);
  vec2 suv = vec2(uv.x+dx, fract(uv.y+dy));
  /* ---- composite / NTSC decode ---- */
  float px = 1.0/u_res.x;
  vec3 c0 = rgb2yiq(texture(u_tex, fract(suv)).rgb);
  float y = c0.x;
  float yl = lum(suv-vec2(2.0*px,0.0)), yr = lum(suv+vec2(2.0*px,0.0));
  y += u_ringing*1.4*(y - 0.5*(yl+yr));
  vec2 iq = c0.yz;
  if(u_chromaBleed > 0.0005 || abs(u_chromaDelay) > 0.0005 || sp > 0.0005 || gEff > 0.0005 || hfl > 0.0005){
    iq = vec2(0.0);
    float spread = mix(0.6, 11.0, u_chromaBleed)*(1.0 + sp*1.7 + gEff*1.1 + hfl*2.2);
    float cdel = u_chromaDelay*10.0*px;
    /* taps that fall outside the frame contribute nothing rather than wrapping
       round to the opposite edge, so the bleed fades out at the sides */
    float iqw = 0.0;
    for(int i=0;i<9;i++){
      float fi = float(i)-4.0;
      vec2 tp = suv + vec2(fi*spread*px - cdel, 0.0);
      float inb = step(0.0, tp.x)*step(tp.x, 1.0);
      iq += rgb2yiq(texture(u_tex, clamp(tp, 0.0, 1.0)).rgb).yz * inb;
      iqw += inb;
    }
    iq /= max(iqw, 1.0);
  }
  float edge = lum(suv+vec2(px,0.0)) - lum(suv-vec2(px,0.0));
  float ph = suv.x*u_res.x*1.85 + rowI*2.3 + t*10.0;
  iq += u_rainbow*edge*2.6*vec2(sin(ph), cos(ph*0.93));
  float crawl = sin(suv.x*u_res.x*3.14159 + rowI*3.14159 + t*7.0);
  y += u_dotCrawl*length(iq)*crawl*0.35;
  float ys = 0.25*(lum(suv-vec2(3.0*px,0.0)) + lum(suv+vec2(3.0*px,0.0)) + lum(suv-vec2(6.0*px,0.0)) + lum(suv+vec2(6.0*px,0.0)));
  y = mix(y, ys, clamp(gEff*0.7 + sp*0.35 + hfl*0.9, 0.0, 1.0));
  iq *= 1.0 - clamp(gEff*0.45 + sp*0.25 + hfl*0.7, 0.0, 1.0);
  /* chroma loss: the colour-under signal gives up before the luma does */
  if(u_chromaLoss>0.003){
    float cs = h21(vec2(rowI*0.37, floor(t*3.0)));
    float band = smoothstep(1.0-u_chromaLoss, 1.02-u_chromaLoss, cs);
    iq *= 1.0 - u_chromaLoss*(0.45+0.55*band);
  }
  /* print-through: a faint pre-echo of the picture bleeding off the next tape layer */
  if(u_printThru>0.003){
    vec3 gh = rgb2yiq(texture(u_tex, fract(suv+vec2(0.004*u_printThru, 0.055*u_printThru))).rgb);
    y += (gh.x-0.5)*u_printThru*0.22;
  }
  /* luma bleed: hot signal smears along the scan direction */
  if(u_lumaBleed>0.003){
    float bdir = (u_bleedDir>=0.0)?1.0:-1.0;
    float bstep = (2.0+9.0*abs(u_bleedDir))*px*bdir;
    float fall = 0.22*(1.05-u_lumaBleed);
    float acc = y;
    for(int k=1;k<=6;k++){
      float sx = suv.x - float(k)*bstep;
      /* nothing to bleed from beyond the edge of the frame */
      if(sx < 0.0 || sx > 1.0) continue;
      acc = max(acc, lum(vec2(sx, suv.y)) - float(k)*fall);
    }
    y = mix(y, acc, min(1.0, u_lumaBleed*1.4));
  }
  /* vertical bleed: colour drips across scanlines */
  if(u_vBleed>0.003){
    float pyx = 1.0/u_res.y;
    vec2 iqv = vec2(0.0);
    float wsum = 0.0;
    for(int k=1;k<=4;k++){
      float w = 1.0/float(k);
      vec2 tp = suv + vec2(0.0, float(k)*(1.0+u_vBleed*5.0)*pyx);
      float inb = step(0.0, tp.y)*step(tp.y, 1.0);
      iqv += w*inb*rgb2yiq(texture(u_tex, clamp(tp, 0.0, 1.0)).rgb).yz;
      wsum += w*inb;
    }
    iq = mix(iq, iqv/max(wsum, 0.0001), u_vBleed*0.75*step(0.0001, wsum));
  }
  /* ---- analogue noise: bandwidth-limited along the line, streaky by row ---- */
  float nx = suv.x*u_res.x/3.5;
  float nseed = rowI*7.13 + floor(t*61.0)*13.7;
  float nb = mix(h21(vec2(floor(nx),nseed)), h21(vec2(floor(nx)+1.0,nseed)), smoothstep(0.0,1.0,fract(nx)));
  float streak = smoothstep(0.55,0.95,h21(vec2(rowI, floor(t*61.0)+3.0)));
  y += (nb-0.5)*(u_signalNoise*(0.22+0.85*streak) + noiseG*0.55 + gEff*0.14 + sp*0.05);
  /* tape hiss: fine, uncorrelated, sits in the luma */
  if(u_hiss>0.003) y += (h21(uv*u_res*1.7+fract(t)*vec2(91.3,57.1))-0.5)*u_hiss*0.28;
  y += (h21(suv*u_res+fract(t)*vec2(31.7,17.3))-0.5)*u_signalNoise*0.1;
  iq += (vec2(h21(vec2(floor(nx)*1.7,nseed+31.0)), h21(vec2(floor(nx)*2.3,nseed+57.0)))-0.5)*u_chromaNoise*0.55;
  iq *= 1.0/(1.0+noiseG*2.5);
  /* dropouts — comet-tail streaks */
  float dr = h21(vec2(rowI*1.31, floor(t*24.0)));
  if(dr < u_dropout*0.05*(1.0+sp*1.5)){
    float xs = h21(vec2(rowI, floor(t*24.0)+7.0));
    float len = (0.06 + h21(vec2(rowI,99.0))*0.5)*(0.25+u_dropoutLen*2.4);
    float f = (suv.x-xs)/len;
    if(f>0.0 && f<1.0){ float k = pow(1.0-f,1.8)*0.95; y = mix(y,1.05,k); iq *= 1.0-k; }
  }
  /* edge damage: the top and bottom of the tape wears first */
  if(u_edgeDmg>0.003){
    float ed = smoothstep(0.10*u_edgeDmg+0.02, 0.0, min(uv.y, 1.0-uv.y));
    float en = h21(vec2(floor(suv.x*u_res.x/2.0), rowI+floor(t*50.0)*3.0));
    y = mix(y, en*0.9, ed*u_edgeDmg);
    iq *= 1.0 - ed*u_edgeDmg;
  }
  /* still-frame: the noise bar a deck parks across a paused field */
  float stAmt = max(u_stillNoise, u_tpStill);
  if(stAmt>0.003){
    float bp = fract(0.5 + t*0.03);
    float bd = abs(fract(uv.y - bp + 0.5) - 0.5);
    float bm = smoothstep(0.045*stAmt+0.004, 0.0, bd);
    float bn = h21(vec2(floor(suv.x*u_res.x/2.5), rowI*1.7+floor(t*50.0)*11.0));
    y = mix(y, bn, bm*0.95); iq *= 1.0-bm*0.9;
  }
  /* shuttle: bands of head-crossing noise march through the picture */
  float shA = max(u_shuttleNz, abs(u_tpShuttle));
  if(shA>0.003){
    float dir = (u_tpShuttle<0.0)?-1.0:1.0;
    float nb2 = 3.0 + floor(shA*7.0);
    float ph2 = fract(uv.y*nb2 - t*dir*1.6);
    float bm2 = smoothstep(0.55, 0.98, ph2)*shA;
    float sn = h21(vec2(floor(suv.x*u_res.x/2.0), rowI+floor(t*50.0)*7.0));
    y = mix(y, sn*0.85, bm2*0.9); iq *= 1.0-bm2*0.85;
  }
  /* hum bar */
  float hb = smoothstep(0.18,0.0,abs(fract(uv.y-u_humpos)-0.5))*u_humBar;
  y -= hb*0.25;
  /* vertical blanking bar rolls through when v-hold slips */
  float bw2 = min(suv.y, 1.0-suv.y);
  float bar = smoothstep(0.05,0.018,bw2)*u_rollBar;
  if(bar>0.001){ float syncp = 0.03 + 0.2*h21(vec2(floor(suv.x*32.0), rowI)); y = mix(y, syncp, bar*0.92); iq *= 1.0-bar*0.9; }
  /* AGC breathing */
  y = (y-0.02)*rowGain + 0.02 - (1.0-rowGain)*0.06;
  vec3 wet = yiq2rgb(vec3(y,iq));
  /* keyer: apply the damage only inside (or outside) the key */
  if(u_keyFx>0.001){
    vec3 dry = texture(u_tex, uv).rgb;
    float km = keyOf(dry, u_keyMode, u_keyHue, u_keyThresh, u_keySoft, u_keyInv);
    wet = mix(dry, wet, 1.0 - u_keyFx*(1.0-km));
  }
  O = vec4(wet, texture(u_tex, uv).a);
}
