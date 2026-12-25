uniform sampler2D u_tex; uniform sampler2D u_prevField;
uniform float u_ilAmt,u_ilMode,u_ilOrder,u_ilTwitter,u_ilJudder,u_parity,u_time;
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  vec3 cur = texture(u_tex, uv).rgb;
  if(u_ilAmt < 0.003){ O = vec4(cur,1.0); return; }
  float line = floor(gl_FragCoord.y);
  /* which field this line belongs to, and which field is being written now */
  float lineParity = mod(line, 2.0);
  float now = u_ilOrder > 0.5 ? 1.0 - u_parity : u_parity;
  bool thisField = abs(lineParity - now) < 0.5;
  vec3 prev = texture(u_prevField, uv).rgb;
  vec3 outc;
  if(u_ilMode < 0.5){
    /* WEAVE: the two fields simply interleave, so anything that moved between
       them serrates. This is what an interlaced signal actually is. */
    outc = thisField ? cur : prev;
  } else if(u_ilMode < 1.5){
    /* BOB: only the current field is real and the gaps are filled from its
       neighbours, so the whole picture jitters up and down by half a line at
       field rate. Cheap deinterlacers did this and it is unmistakable. */
    float py = 1.0/u_res.y;
    vec3 a = texture(u_tex, vec2(uv.x, uv.y + (thisField ? 0.0 : (now>0.5? py : -py)))).rgb;
    outc = a;
  } else {
    /* BLEND: average the fields. No comb, but everything that moves ghosts. */
    outc = mix(cur, prev, 0.5);
  }
  /* twitter: a high vertical frequency lands on one field only, so it flickers
     at half the frame rate. This is why broadcast graphics were soft. */
  if(u_ilTwitter > 0.003){
    float py = 1.0/u_res.y;
    vec3 up = texture(u_tex, vec2(uv.x, uv.y+py)).rgb;
    vec3 dn = texture(u_tex, vec2(uv.x, uv.y-py)).rgb;
    vec3 hf = cur - (up+dn)*0.5;
    float onThis = thisField ? 1.0 : -1.0;
    outc += hf*onThis*u_ilTwitter*1.6;
  }
  /* 3:2 pulldown: film at 24 into video at 30 means some frames are shown
     three fields and some two, and the unevenness is the judder everybody
     recognises without being able to name */
  if(u_ilJudder > 0.003){
    float ph = mod(floor(u_time*24.0), 5.0);
    float held = (ph < 2.0) ? 1.0 : 0.0;
    outc = mix(outc, prev, held*u_ilJudder*0.85);
  }
  O = vec4(mix(cur, outc, u_ilAmt), texture(u_tex, uv).a);
}
