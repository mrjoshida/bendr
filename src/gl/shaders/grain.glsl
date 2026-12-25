uint g_pcg(uint v){
  uint s = v*747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s)*277803737u;
  return (w >> 22u) ^ w;
}
float g_u01(uint h){ return (float(h & 0x00FFFFFFu) + 0.5)/16777216.0; }
float g_layer(vec2 px, float sig, uint fseed, uint ctag){
  float sp = (sig <= 1.25) ? 1.0 : sig*1.10;
  float sk = (sp <= 1.0) ? sig : sig*1.20;
  vec2 cell = floor(px/sp);
  float inv2s2 = -0.5/(sk*sk);
  float acc = 0.0, w2 = 0.0;
  uint fs = fseed*26699u + ctag;
  for(int j=-2;j<=2;j++){
    uint iy = uint(int(cell.y) + j + 16384);
    float cyb = (cell.y + float(j) + 0.5)*sp;
    float cxb0 = cell.x*sp;
    for(int i=-2;i<=2;i++){
      uint ix = uint(int(cell.x) + i + 16384);
      float cxj = cxb0 + (float(i) + 0.5)*sp;
      float cyj = cyb;
      uint b = (ix*1973u + iy*9277u) ^ fs;
      if(sp > 1.0){
        cxj += (g_u01(g_pcg(b ^ 0x68E31DA4u)) - 0.5)*sp;
        cyj += (g_u01(g_pcg(b ^ 0xB5297A4Du)) - 0.5)*sp;
      }
      float dx = px.x - cxj, dy = px.y - cyj;
      float r2 = dx*dx + dy*dy;
      float w = exp(r2*inv2s2);
      if(sp > 1.0){
        float r = sqrt(r2)/sp;
        float tp = clamp((2.0 - r)*2.0, 0.0, 1.0);
        w *= tp*tp*(3.0 - 2.0*tp);
      }
      float a = max(g_u01(g_pcg(b ^ 0x9E3779B9u)), 1e-6);
      float u = g_u01(g_pcg(b ^ 0x85EBCA6Bu));
      acc += w*sqrt(-2.0*log(a))*cos(6.2831853*u);
      w2 += w*w;
    }
  }
  return acc/max(sqrt(w2), 1e-6);
}
vec3 applyGrain(vec3 c, vec2 px, float gs, float t, uint frameId, float grain, float chroma, float model, float maxClip){
  if(grain <= 0.003) return c;
  if(model <= 0.5){
    float gn = h21(px + fract(t)*vec2(37.7,71.3));
    return c + (gn-0.5)*grain*0.16*(0.35+0.65*(1.0-dot(c,vec3(0.299,0.587,0.114))));
  }
  float mx = max(c.r, max(c.g, c.b));
  if(mx <= 1e-5) return c;
  uint fs = g_pcg(frameId);
  vec3 gRaw = vec3(
    g_layer(px, max(0.25, 0.72*gs), fs, 0xA5A5A5A5u),
    g_layer(px, max(0.20, 0.42*gs), fs, 0x3C6EF372u),
    g_layer(px, max(0.35, 1.15*gs), fs, 0x517CC1B7u)
  );
  float gLum = (0.25*gRaw.r + 0.55*gRaw.g + 0.20*gRaw.b)*1.57135;
  vec3 gRgb = ((1.0-chroma)*vec3(gLum) + chroma*gRaw)*1.10;
  float Y = dot(clamp(c, 0.0, 1.0), vec3(0.2126, 0.7152, 0.0722));
  float b0 = Y > 0.0 ? pow(Y, 0.55) : 0.0;
  float b1 = Y < 1.0 ? pow(1.0 - Y, 1.35) : 0.0;
  float mask = 0.14*smoothstep(0.006, 0.055, Y) + 0.86*(b0*b1*2.95);
  return clamp(c + gRgb*(0.25*grain)*mask, 0.0, maxClip);
}
