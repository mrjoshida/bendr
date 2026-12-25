uniform sampler2D u_tex; uniform vec2 u_ofs;
void main(){ O = texture(u_tex, (gl_FragCoord.xy-u_ofs)/u_res); }
