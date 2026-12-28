uniform sampler2D u_src;
uniform float u_exposure,u_black,u_white,u_contrast,u_bright,u_gamma,u_sat,u_vib,u_hue;
uniform vec3 u_gain,u_spot;
uniform float u_swap,u_swapAmt,u_iso,u_isoAmt,u_falseCol,u_thresh,u_gradMap;
uniform float u_palMethod,u_palAmt,u_palSmooth,u_ditherKind,u_ditherAmt,u_palN;
uniform float u_linearHdr,u_linearOdt;
uniform vec3 u_pal[32];
float bayer(vec2 p, float k){
  vec2 a=mod(floor(p),2.0), b=mod(floor(p*0.5),2.0), c=mod(floor(p*0.25),2.0);
  if(k<0.5) return (2.0*a.x+3.0*a.y-4.0*a.x*a.y+0.5)/4.0;
  float v4=(2.0*a.x+3.0*a.y-4.0*a.x*a.y)*4.0+(2.0*b.x+3.0*b.y-4.0*b.x*b.y);
  if(k<1.5) return (v4+0.5)/16.0;
  float v8=v4*4.0+(2.0*c.x+3.0*c.y-4.0*c.x*c.y);
  if(k<2.5) return (v8+0.5)/64.0;
  return h21(floor(p)*0.0137+0.31);
}
vec3 palAt(int i){ return u_pal[clamp(i,0,31)]; }
vec3 nearestPal(vec3 c){
  vec3 best=palAt(0); float bd=1e9;
  for(int i=0;i<32;i++){ if(float(i)>=u_palN) break; vec3 d=c-u_pal[i]; d*=vec3(0.30,0.59,0.11)*3.0+0.2; float e=dot(d,d); if(e<bd){bd=e;best=u_pal[i];} }
  return best;
}
vec3 gradPal(float y, float smooth_){
  float p=clamp(y,0.0,1.0)*(u_palN-1.0); float n0=floor(p); float fr=p-n0;
  if(smooth_<0.5) fr=step(0.5,fr);
  return mix(palAt(int(n0)), palAt(int(min(n0+1.0,u_palN-1.0))), fr);
}
vec3 heat(float y){ return clamp(vec3(1.5-abs(4.0*y-3.0), 1.5-abs(4.0*y-2.0), 1.5-abs(4.0*y-1.0)),0.0,1.0); }
vec3 swapc(vec3 c, float m){
  if(m<0.5) return c; if(m<1.5) return c.rbg; if(m<2.5) return c.grb; if(m<3.5) return c.gbr; if(m<4.5) return c.brg; return c.bgr;
}
void main(){
  vec2 uv=gl_FragCoord.xy/u_res;
  vec3 c=texture(u_src,uv).rgb;
  c*=exp2(u_exposure)*u_gain;
  c=(c-u_black)/max(1e-3,u_white-u_black);
  c=(c-0.5)*u_contrast+0.5+u_bright;
  c=pow(max(c,0.0),vec3(1.0/max(0.05,u_gamma)));
  if(u_linearHdr>0.5 && u_linearOdt<0.5){
    if(abs(u_hue)>1e-4 || abs(u_sat-1.0)>1e-4 || abs(u_vib)>1e-4){
      vec3 y=rgb2yiq(c);
      float a=u_hue*6.2831853; float ca=cos(a), sa=sin(a);
      y.yz=vec2(y.y*ca-y.z*sa, y.y*sa+y.z*ca);
      float chromaN=min(1.0,length(y.yz)/0.5);
      y.yz*=u_sat*(1.0+u_vib*(1.0-chromaN));
      c=max(yiq2rgb(y),0.0);
    }
    O=vec4(max(c,0.0),1.0);
    return;
  }
  vec3 y=rgb2yiq(c);
  float a=u_hue*6.2831853; float ca=cos(a), sa=sin(a);
  y.yz=vec2(y.y*ca-y.z*sa, y.y*sa+y.z*ca);
  float chromaN=min(1.0,length(y.yz)/0.5);
  y.yz*=u_sat*(1.0+u_vib*(1.0-chromaN));
  c=clamp(yiq2rgb(y),0.0,1.0);
  if(u_swapAmt>0.0) c=mix(c,swapc(c,u_swap),clamp(u_swapAmt,0.0,1.0));
  if(u_isoAmt>0.0){ float v=u_iso<0.5?c.r:(u_iso<1.5?c.g:c.b); vec3 iso=u_iso<0.5?vec3(v,0.0,0.0):(u_iso<1.5?vec3(0.0,v,0.0):vec3(0.0,0.0,v)); c=mix(c,iso,clamp(u_isoAmt,0.0,1.0)); }
  float L=dot(c,vec3(0.299,0.587,0.114));
  if(u_falseCol>0.0) c=mix(c,heat(L),u_falseCol);
  if(u_gradMap>0.0){ vec3 g = u_palN>1.5 ? gradPal(L,1.0) : mix(vec3(0.0), u_spot, smoothstep(0.0,1.0,L)) + vec3(smoothstep(0.75,1.0,L)); c=mix(c,g,u_gradMap); }
  float dth = u_ditherAmt>0.0 ? (bayer(gl_FragCoord.xy, u_ditherKind)-0.5)*u_ditherAmt : 0.0;
  if(u_thresh>0.0){ L=dot(c,vec3(0.299,0.587,0.114)); vec3 t = (L+dth*0.5)>0.5 ? u_spot : vec3(0.0); c=mix(c,t,u_thresh); }
  if(u_palN>0.5 && u_palAmt>0.0){
    L=dot(c,vec3(0.299,0.587,0.114));
    vec3 p;
    if(u_palMethod<1.5){ vec3 n=nearestPal(c); vec3 ny=rgb2yiq(n), cy=rgb2yiq(c); p=yiq2rgb(vec3(cy.x, mix(cy.yz, ny.yz, 0.85))); }
    else if(u_palMethod<2.5){ p=gradPal(L, u_palSmooth); }
    else if(u_palMethod<3.5){ p=nearestPal(c); }
    else if(u_palMethod<4.5){ p=nearestPal(clamp(c+vec3(dth==0.0?(bayer(gl_FragCoord.xy,u_ditherKind)-0.5)*0.35:dth*0.35),0.0,1.0)); }
    else { vec3 avg=vec3(0.0); for(int i=0;i<32;i++){ if(float(i)>=u_palN) break; avg+=u_pal[i]; } avg/=max(1.0,u_palN); p=clamp(L*avg/max(0.15,dot(avg,vec3(0.299,0.587,0.114))),0.0,1.0); }
    c=mix(c,clamp(p,0.0,1.0),u_palAmt);
  } else if(u_ditherAmt>0.0){ c=floor(c*4.0+0.5+dth*1.0)/4.0; }
  O=vec4(clamp(c,0.0,1.0),1.0);
}
