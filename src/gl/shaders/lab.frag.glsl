uniform sampler2D u_tex;
uniform float u_time,u_frame;
uniform float u_sparseJit,u_jitThresh,u_ntscArt,u_ntscFringe,u_snow,u_snowAniso;
uniform float u_pngAmt,u_pngDir,u_pngRun;
uniform float u_fmAmt,u_fmCarrier,u_slitscan,u_slitDir,u_bitCrush,u_bitScale;
uniform float u_bandKey,u_bandN,u_bandHue,u_rowSmear,u_moire,u_moireFreq;
uniform float u_fieldMod,u_fieldHue,u_fieldWarp,u_fieldSrc;
float lum3(vec3 c){ return dot(c, vec3(0.299,0.587,0.114)); }
float fieldAt(vec2 uv){
  if(u_fieldSrc<0.5) return uv.x;
  if(u_fieldSrc<1.5) return 1.0-uv.y;
  if(u_fieldSrc<2.5) return clamp(length(uv-0.5)*1.9,0.0,1.0);
  if(u_fieldSrc<3.5) return 0.5+0.5*sin(uv.x*20.0+u_time);
  return h21(floor(uv*40.0));
}
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  vec2 suv = uv;
  float fld = fieldAt(uv);
  /* field modulation warps space per-pixel (video-rate modulation) */
  if(u_fieldMod>0.003 && abs(u_fieldWarp)>0.003)
    suv.x += (fld-0.5)*u_fieldWarp*u_fieldMod*0.15;
  /* sparse line jitter — only lines past the gate displace, and they displace hard */
  if(u_sparseJit>0.003){
    float row = floor(uv.y*u_res.y/2.0);
    float j = h21(vec2(row, floor(u_time*24.0)))*2.0-1.0;
    j *= step(u_jitThresh, abs(j));
    suv.x += j*u_sparseJit*0.25;
  }
  /* FM wobble — image treated as a frequency-modulated carrier */
  if(u_fmAmt>0.003){
    float car = mix(2.0, 60.0, u_fmCarrier);
    float m = lum3(texture(u_tex, fract(suv)).rgb);
    suv.x += sin((uv.y*car + m*8.0 + u_time)*3.14159)*u_fmAmt*0.03;
  }
  /* slitscan — each row (or column) samples a different moment of the frame */
  if(u_slitscan>0.003){
    float axis = mix(uv.y, uv.x, step(0.5,u_slitDir));
    float sh = (axis-0.5)*u_slitscan*0.35;
    suv += mix(vec2(sh,0.0), vec2(0.0,sh), step(0.5,u_slitDir));
  }
  /* row smear — reconstructing rows with the wrong predictor */
  if(u_rowSmear>0.003){
    float amt = u_rowSmear*0.35;
    suv.x -= amt*fract(uv.y*u_res.y*0.5)*0.4;
    suv.y -= amt*0.02;
  }
  vec3 c = texture(u_tex, fract(suv)).rgb;
  /* ---- reconstruction filter avalanche ----
     A PNG row is not stored as pixels, it is stored as a difference against a
     predictor, and the decoder rebuilds it by accumulating. Corrupt one byte
     and every pixel after it inherits the error, so a single bad value
     avalanches to the edge of the picture. Which direction it runs is decided
     by which predictor the row used: SUB accumulates along the line, UP down
     the column, AVERAGE diagonally with a soft tail. That directional,
     accumulating character is completely unlike a sorting or a smear. */
  if(u_pngAmt > 0.003){
    vec2 stepv = (u_pngDir < 0.5) ? vec2(1.0/u_res.x, 0.0)
               : (u_pngDir < 1.5) ? vec2(0.0, 1.0/u_res.y)
               : vec2(1.0/u_res.x, 1.0/u_res.y)*0.7071;
    /* where the corruption started on this row or column */
    float lane = (u_pngDir < 0.5) ? floor(suv.y*u_res.y) : floor(suv.x*u_res.x);
    float hit = h21(vec2(lane, floor(u_time*3.0)));
    if(hit < u_pngAmt*0.5){
      vec3 acc = vec3(0.0);
      float w = 0.0;
      float span = 2.0 + u_pngRun*40.0;
      for(int i=1;i<=32;i++){
        float fi = float(i);
        if(fi > span) break;
        vec2 tp = suv - stepv*fi;
        float inb = step(0.0,tp.x)*step(tp.x,1.0)*step(0.0,tp.y)*step(tp.y,1.0);
        /* the error is a difference, so what accumulates is the gradient */
        vec3 a1 = texture(u_tex, clamp(tp,0.0,1.0)).rgb;
        vec3 a2 = texture(u_tex, clamp(tp - stepv,0.0,1.0)).rgb;
        acc += (a1-a2)*inb;
        w += inb;
      }
      float seed = h21(vec2(lane*1.7, 11.0))*2.0-1.0;
      c = fract(c + acc*u_pngAmt*1.6 + seed*u_pngAmt*0.25);
    }
  }
  /* NTSC crosstalk: two scalars for the two canonical composite artefacts */
  if(u_ntscArt>0.003 || u_ntscFringe>0.003){
    float px = 1.0/u_res.x;
    vec3 yq = rgb2yiq(c);
    vec3 l = rgb2yiq(texture(u_tex, vec2(clamp(suv.x-px*2.0,0.0,1.0), fract(suv.y))).rgb);
    vec3 r = rgb2yiq(texture(u_tex, vec2(clamp(suv.x+px*2.0,0.0,1.0), fract(suv.y))).rgb);
    float carrier = sin(suv.x*u_res.x*1.8 + floor(suv.y*u_res.y)*2.4 + u_time*9.0);
    /* luma leaking into chroma = artifact colour; chroma leaking into luma = fringing */
    yq.yz += (yq.x - 0.5*(l.x+r.x))*u_ntscArt*2.2*vec2(carrier, carrier*0.87);
    yq.x  += (length(yq.yz))*u_ntscFringe*carrier*0.5;
    c = yiq2rgb(yq);
  }
  /* snow: sparse shaped transients, clumped by anisotropy */
  if(u_snow>0.003){
    float row = floor(uv.y*u_res.y);
    float lineGate = mix(1.0, step(0.82, h21(vec2(row, floor(u_time*30.0)))), u_snowAniso);
    float seed = h21(floor(uv*vec2(u_res.x/3.0, u_res.y)) + fract(u_time)*91.0);
    float hit = step(1.0 - u_snow*0.06*lineGate*3.0, seed);
    if(hit>0.5){
      float tail = fract(uv.x*u_res.x/3.0);
      c += vec3(1.0-tail)*u_snow*1.2;
    }
  }
  /* moire — interference against a virtual grid */
  if(u_moire>0.003){
    float f = mix(40.0, 400.0, u_moireFreq);
    float m = sin(uv.x*f)*sin(uv.y*f*1.03+u_time*0.4);
    c *= 1.0 + m*u_moire*0.5;
  }
  /* 1-bit crush: smooth downscale, threshold, hard upscale */
  if(u_bitCrush>0.003){
    float cell = mix(1.5, 14.0, u_bitScale);
    vec2 cuv = (floor(uv*u_res/cell)+0.5)*cell/u_res;
    vec3 sm = (texture(u_tex, cuv).rgb
             + texture(u_tex, cuv+vec2(cell,0.0)/u_res).rgb
             + texture(u_tex, cuv-vec2(cell,0.0)/u_res).rgb
             + texture(u_tex, cuv+vec2(0.0,cell)/u_res).rgb
             + texture(u_tex, cuv-vec2(0.0,cell)/u_res).rgb)/5.0;
    float L = lum3(sm);
    ivec2 bp = ivec2(mod(gl_FragCoord.xy/cell, 4.0));
    float bayer[16] = float[16](0.0,8.0,2.0,10.0, 12.0,4.0,14.0,6.0, 3.0,11.0,1.0,9.0, 15.0,7.0,13.0,5.0);
    float th = bayer[bp.y*4+bp.x]/16.0;
    c = mix(c, vec3(step(th, L)), u_bitCrush);
  }
  /* multi-band sequential keyer: split luma into N bands, colour each */
  if(u_bandKey>0.003){
    float L = lum3(c);
    float N = max(2.0, floor(u_bandN));
    float band = floor(L*N);
    vec3 bc = 0.5+0.5*cos(6.2832*(band/N + u_bandHue + vec3(0.0,0.33,0.67)));
    c = mix(c, bc*(0.35+0.75*band/N), u_bandKey);
  }
  /* field modulation into hue */
  if(u_fieldMod>0.003 && abs(u_fieldHue)>0.003){
    vec3 yq = rgb2yiq(c);
    float a = fld*u_fieldHue*u_fieldMod*6.2832;
    float cc=cos(a), ss=sin(a);
    yq.yz = mat2(cc,-ss,ss,cc)*yq.yz;
    c = yiq2rgb(yq);
  }
  O = vec4(c, texture(u_tex, uv).a);
}
