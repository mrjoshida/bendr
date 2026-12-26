#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_res;
uniform float u_lines,u_samples,u_time;
uniform float u_scanAmt,u_scanWidth,u_scanVel,u_scanTiltX,u_scanTiltY,u_scanPersp;
uniform float u_scanCurve,u_scanCollapse,u_scanRevH,u_scanRevV;
uniform float u_scanWobAmt,u_scanWobFreq,u_scanWobLock,u_scanLissa,u_scanSkew;
out vec3 v_col;
out float v_gain;
float lum3v(vec3 c){ return dot(c, vec3(0.299,0.587,0.114)); }
/* where the beam is when it is this far along this line, before the ribbon is
   built around it. Everything that bends the raster happens here, so it all
   composes with everything else. */
vec2 beamAt(float sx, float line, out vec3 col){
  float u = sx;
  float v = 1.0 - line;
  if(u_scanRevH > 0.5) u = 1.0 - u;
  if(u_scanRevV > 0.5) v = 1.0 - v;
  col = texture(u_tex, vec2(u, v)).rgb;
  float y = lum3v(col);
  vec2 p = vec2(sx*2.0-1.0, (1.0-line)*2.0-1.0);
  /* S-curve: the continuous-wind yoke, bending the whole raster */
  p.x += sin(p.y*3.14159)*u_scanCurve*0.4;
  /* skew, which is the same control a bench monitor calls parallelogram */
  p.x += p.y*u_scanSkew*0.5;
  /* the deflection oscillators. Locked to a multiple of the field rate the
     pattern stands still; detuned it crawls, and that crawl is the whole
     gesture of the instrument. */
  if(u_scanWobAmt > 0.0005){
    float f = floor(u_scanWobFreq*12.0 + 0.5) + (1.0-u_scanWobLock)*fract(u_scanWobFreq*12.0);
    float ph = p.y*f*3.14159 + u_time*(1.0-u_scanWobLock)*2.0;
    p.x += sin(ph)*u_scanWobAmt*0.5;
    if(u_scanLissa > 0.0005) p.y += sin(p.x*f*1.61803*3.14159 + u_time*(1.0-u_scanWobLock)*1.7)*u_scanWobAmt*u_scanLissa*0.5;
  }
  /* raster collapse: remove the current from one deflection system and the
     whole frame smears down onto a single line, or a point */
  p.y *= 1.0 - clamp(u_scanCollapse, 0.0, 1.0);
  /* and the thing the machine is actually for: luminance into the vertical
     position control */
  p.y += (y - 0.35)*u_scanAmt*1.6;
  /* tilt is what turns a deflection into an apparent surface */
  float cx = cos(u_scanTiltX), sx2 = sin(u_scanTiltX);
  float cy = cos(u_scanTiltY), sy = sin(u_scanTiltY);
  float dz = (y - 0.35)*u_scanAmt*1.6;
  vec3 q = vec3(p.x, p.y, dz);
  q = vec3(q.x*cy + q.z*sy, q.y, -q.x*sy + q.z*cy);
  q = vec3(q.x, q.y*cx - q.z*sx2, q.y*sx2 + q.z*cx);
  float w = 1.0 + q.z*u_scanPersp*0.6;
  return vec2(q.x, q.y)/max(w, 0.15);
}
void main(){
  float line = (float(gl_InstanceID) + 0.5)/u_lines;
  int vid = gl_VertexID;
  float si = float(vid >> 1);
  float side = (vid & 1) == 0 ? -1.0 : 1.0;
  float sx = si/(u_samples-1.0);
  vec3 col;
  vec2 here = beamAt(sx, line, col);
  /* the tangent gives two things at once: which way to lay the ribbon, and how
     fast the beam is travelling, which is what sets its brightness */
  float d = 1.0/(u_samples-1.0);
  vec3 tc;
  vec2 ahead = beamAt(min(sx+d, 1.0), line, tc);
  vec2 back  = beamAt(max(sx-d, 0.0), line, tc);
  vec2 tang = ahead - back;
  float speed = max(length(tang)/(2.0*d), 0.02);
  vec2 rawN = vec2(-tang.y, tang.x*u_res.x/u_res.y);
  float nlen = length(rawN);
  vec2 nrm = nlen > 1e-6 ? rawN / nlen : vec2(0.0, 1.0);
  float wpx = (0.7 + u_scanWidth*7.0)/u_res.y*2.0;
  gl_Position = vec4(here + nrm*side*wpx, 0.0, 1.0);
  v_col = col;
  /* a slower beam deposits more energy per unit length. Without this you have
     a displacement map with extra steps. */
  /* a flat, undisplaced line sweeps two NDC units per unit of x, so that is
     the reference: gain one where the beam is at nominal speed, brighter
     where the displacement slows it, dimmer where it is thrown across */
  v_gain = mix(1.0, clamp(2.0/speed, 0.05, 8.0), u_scanVel);
}
