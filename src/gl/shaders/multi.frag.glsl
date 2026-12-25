uniform sampler2D u_a; uniform sampler2D u_b; uniform sampler2D u_c;
uniform sampler2D u_d; uniform sampler2D u_b1; uniform sampler2D u_pgm;
uniform float u_active, u_liveA, u_liveB, u_liveC, u_liveD;
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  vec2 g = vec2(3.0, 2.0);
  vec2 cell = floor(uv*g);
  vec2 luv = fract(uv*g);
  /* gl_FragCoord runs bottom-up, so row 0 of the grid is the bottom one */
  int row = 1 - int(cell.y);
  int idx = row*3 + int(cell.x);
  vec3 c;
  float lit = 1.0;
  if(idx==0){ c = texture(u_a, luv).rgb; lit = u_liveA; }
  else if(idx==1){ c = texture(u_b, luv).rgb; lit = u_liveB; }
  else if(idx==2){ c = texture(u_b1, luv).rgb; }
  else if(idx==3){ c = texture(u_c, luv).rgb; lit = u_liveC; }
  else if(idx==4){ c = texture(u_d, luv).rgb; lit = u_liveD; }
  else { c = texture(u_pgm, luv).rgb; }
  c *= mix(0.18, 1.0, lit);
  /* cell borders, and a hot border on the channel you are editing */
  vec2 e = min(luv, 1.0-luv)*vec2(u_res.x/3.0, u_res.y/2.0);
  float edge = 1.0 - smoothstep(0.0, 1.5, min(e.x, e.y));
  float sel = (float(idx) == u_active) ? 1.0 : 0.0;
  float hot = 1.0 - smoothstep(0.0, 3.0, min(e.x, e.y));
  c = mix(c, vec3(0.09,0.09,0.11), edge*0.85);
  c = mix(c, vec3(1.0,0.48,0.09), hot*sel);
  O = vec4(c, 1.0);
}
