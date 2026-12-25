uniform sampler2D u_tex;
void main(){ O = texture(u_tex, gl_FragCoord.xy/u_res); }
