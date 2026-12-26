uniform float u_time,u_shape,u_wave,u_colmode;
uniform float u_genFreqX,u_genFreqY,u_genPhase,u_genRate,u_genRot,u_genSkew;
uniform float u_genFM,u_genPulse,u_genFold,u_genComp,u_genThresh,u_genSoft;
uniform float u_genFoldN,u_genCX,u_genCY,u_genWarp,u_genHue,u_genSpread;
uniform float u_genSat,u_genBright,u_genBands,u_genZoom;
#define TAU 6.2831853
float vn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x), f.y); }
vec3 hsv(float h, float s, float v){
  vec3 k = fract(vec3(h) + vec3(0.0, 2.0/3.0, 1.0/3.0));
  return v * mix(vec3(1.0), clamp(abs(k*6.0-3.0)-1.0, 0.0, 1.0), s);
}
/* the oscillator: one cycle of the selected waveform per unit of phase */
float wv(float x){
  x = fract(x);
  if(u_wave<0.5) return 0.5+0.5*sin(x*TAU);
  if(u_wave<1.5) return abs(x*2.0-1.0);
  if(u_wave<2.5) return x;
  if(u_wave<3.5) return step(0.5, x);
  if(u_wave<4.5) return step(1.0-clamp(u_genPulse,0.02,0.98), x);
  return h21(vec2(floor(x*48.0), 7.31));
}
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  float t = u_time*u_genRate*0.5;
  float ar = u_res.x/u_res.y;
  vec2 p = uv - 0.5 - vec2(u_genCX, u_genCY)*0.5;
  p.x *= ar;
  float zm = pow(2.0, u_genZoom*2.0);
  p *= zm;
  float a0 = u_genRot*3.14159;
  p = vec2(p.x*cos(a0) - p.y*sin(a0), p.x*sin(a0) + p.y*cos(a0));
  p.x += p.y*u_genSkew*2.0;
  /* domain warp: the coordinate system itself breathes */
  if(u_genWarp>0.003){
    p += (vec2(vn(p*3.0 + t*0.2), vn(p*3.0 + 17.3 - t*0.15)) - 0.5)*u_genWarp*1.2;
  }
  float fx = 0.2 + u_genFreqX*u_genFreqX*40.0;
  float fy = 0.2 + u_genFreqY*u_genFreqY*40.0;
  float ph = u_genPhase;
  float nf = max(1.0, floor(u_genFoldN));
  float r = length(p);
  float ang = ((abs(p.x) + abs(p.y)) > 1e-12 ? atan(p.y, p.x) : 0.0)/TAU + 0.5;
  float f;
  if(u_shape<0.5){
    float b = wv(p.y*fy + t*0.7);
    float a = wv(p.x*fx + ph + t + b*u_genFM*3.0);
    f = 0.5*(a + b);
  } else if(u_shape<1.5){
    f = wv(r*fx + ph + t + wv(ang*nf)*u_genFM*2.0);
  } else if(u_shape<2.5){
    f = wv(r*fx + ang*nf + ph + t);
  } else if(u_shape<3.5){
    f = 0.25*(wv(p.x*fx*0.5 + t) + wv(p.y*fy*0.5 - t*0.8)
            + wv((p.x+p.y)*fx*0.35 + t*1.3) + wv(r*fy*0.5 - t*0.6));
    f = fract(f*(1.0 + u_genFM*3.0));
  } else if(u_shape<4.5){
    float lx = sin(p.x*fx + t), ly = sin(p.y*fy + t*1.37 + ph*TAU);
    f = wv(lx*ly*(0.5 + u_genFM*3.0) + ph);
  } else if(u_shape<5.5){
    f = wv(floor(r*fx*0.5 + t)/max(1.0,nf) + ph);
  } else if(u_shape<6.5){
    f = wv(ang*nf + ph + t + r*fx*0.06*u_genFM*10.0);
  } else if(u_shape<7.5){
    f = max(wv(p.x*fx + ph + t), wv(p.y*fy - t));
  } else if(u_shape<8.5){
    float rr = 0.35/max(r, 0.02);
    f = 0.5*(wv(rr*fx*0.25 + t) + wv(ang*nf + ph));
  } else if(u_shape<9.5){
    vec2 g = p*max(1.0, fx*0.25);
    vec2 gi = floor(g), gf = fract(g);
    float md = 8.0;
    for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){
      vec2 o = vec2(float(x), float(y));
      vec2 pt = o + 0.5 + 0.5*vec2(sin(h21(gi+o)*TAU + t*2.0), cos(h21(gi+o+3.1)*TAU + t*1.7));
      md = min(md, length(pt - gf));
    }
    f = wv(md*(0.5 + u_genFM*3.0) + ph);
  } else if(u_shape<10.5){
    float d1 = length(p - vec2(0.28, 0.0)), d2 = length(p + vec2(0.28, 0.0));
    f = 0.5*(wv(d1*fx + t) + wv(d2*fy - t));
  } else {
    float aa = (abs(p.x) + abs(p.y)) > 1e-12 ? atan(p.y, p.x) : 0.0;
    float seg = TAU/nf;
    float rp = r*cos(mod(aa, seg) - seg*0.5)/max(cos(seg*0.5), 0.01);
    f = wv(rp*fx*0.5 + ph + t);
  }
  /* wavefolder: keeps folding the signal back on itself, which is where the
     hard banded video-synth structure comes from */
  if(u_genFold>0.003){
    float k = 1.0 + u_genFold*7.0;
    f = abs(fract(f*k)*2.0 - 1.0);
  }
  /* comparator: the hard-edged shape maker */
  if(u_genComp>0.003){
    float sf = max(0.001, u_genSoft*0.5);
    f = mix(f, smoothstep(u_genThresh-sf, u_genThresh+sf, f), u_genComp);
  }
  f = clamp(f, 0.0, 1.0);
  vec3 c;
  float sp = u_genSpread;
  if(u_colmode<0.5){ c = vec3(f); }
  else if(u_colmode<1.5){
    c = vec3(wv(f + u_genHue), wv(f + u_genHue + sp*0.33), wv(f + u_genHue + sp*0.66));
  }
  else if(u_colmode<2.5){ c = hsv(u_genHue + f*sp, u_genSat, mix(1.0, f, 0.25)); }
  else if(u_colmode<3.5){
    c = mix(hsv(u_genHue, u_genSat, 1.0), hsv(fract(u_genHue+sp*0.5), u_genSat, 1.0), f);
  }
  else {
    float nb = max(2.0, floor(u_genBands));
    float q = floor(f*nb)/nb;
    c = hsv(u_genHue + q*sp, u_genSat, 1.0);
  }
  O = vec4(clamp(c*u_genBright, 0.0, 1.0), 1.0);
}
