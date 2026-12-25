vec3 rgb2hsvM(vec3 c){
  vec4 K = vec4(0.0, -1.0/3.0, 2.0/3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y)/(6.0*d + 1e-10)), d/(q.x + 1e-10), q.x);
}
vec3 hsv2rgbM(vec3 c){
  vec3 p = abs(fract(c.xxx + vec3(0.0, 2.0/3.0, 1.0/3.0))*6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p-1.0, 0.0, 1.0), c.y);
}
float bits(float x, float y, float mode){
  int ix = int(clamp(x,0.0,1.0)*255.0), iy = int(clamp(y,0.0,1.0)*255.0);
  int r = (mode<0.5) ? (ix ^ iy) : (ix & iy);
  return float(r)/255.0;
}
/* Twenty-four ways for two pictures to meet. The first six keep the indices
   they have always had so old patches still load. */
vec3 combine(vec3 a, vec3 b, float m, float blend){
  if(blend<0.5) return mix(a, b, m);
  if(blend<1.5) return a + b*m;
  if(blend<2.5) return mix(a, max(a,b), m);
  if(blend<3.5) return mix(a, abs(a-b), m);
  if(blend<4.5) return mix(a, a*b*1.6, m);
  if(blend<5.5) return mix(a, 1.0-(1.0-a)*(1.0-b), m);
  if(blend<6.5) return mix(a, min(a,b), m);
  if(blend<7.5) return mix(a, a+b-2.0*a*b, m);
  if(blend<8.5) return mix(a, a-b, m);
  if(blend<9.5){                                     
    vec3 r = mix(2.0*a*b, 1.0-2.0*(1.0-a)*(1.0-b), step(0.5,a));
    return mix(a, r, m); }
  if(blend<10.5){                                    
    vec3 r = mix(2.0*a*b, 1.0-2.0*(1.0-a)*(1.0-b), step(0.5,b));
    return mix(a, r, m); }
  if(blend<11.5){                                    
    vec3 r = mix(2.0*a*b + a*a*(1.0-2.0*b), sqrt(max(a,0.0))*(2.0*b-1.0) + 2.0*a*(1.0-b), step(0.5,b));
    return mix(a, r, m); }
  if(blend<12.5){                                    
    vec3 r = mix(1.0 - (1.0-a)/max(2.0*b, 0.001), a/max(1.0-2.0*(b-0.5), 0.001), step(0.5,b));
    return mix(a, clamp(r,0.0,1.6), m); }
  if(blend<13.5){                                    
    vec3 r = mix(min(a, 2.0*b), max(a, 2.0*(b-0.5)), step(0.5,b));
    return mix(a, r, m); }
  if(blend<14.5) return mix(a, clamp(a/max(1.0-b, 0.004), 0.0, 1.6), m);
  if(blend<15.5) return mix(a, 1.0-clamp((1.0-a)/max(b, 0.004), 0.0, 1.6), m);
  if(blend<16.5) return mix(a, clamp(a/max(b, 0.004), 0.0, 1.6), m);
  if(blend<17.5) return mix(a, fract(a + b*1.5), m);
  if(blend<18.5) return mix(a, vec3(bits(a.r,b.r,0.0), bits(a.g,b.g,0.0), bits(a.b,b.b,0.0)), m);
  if(blend<19.5) return mix(a, vec3(bits(a.r,b.r,1.0), bits(a.g,b.g,1.0), bits(a.b,b.b,1.0)), m);
  vec3 ha = rgb2hsvM(clamp(a,0.0,1.0)), hb = rgb2hsvM(clamp(b,0.0,1.0));
  if(blend<20.5) return mix(a, hsv2rgbM(vec3(hb.x, ha.y, ha.z)), m);
  if(blend<21.5) return mix(a, hsv2rgbM(vec3(ha.x, hb.y, ha.z)), m);
  if(blend<22.5) return mix(a, hsv2rgbM(vec3(hb.x, hb.y, ha.z)), m);
  return mix(a, hsv2rgbM(vec3(ha.x, ha.y, hb.z)), m);
}
