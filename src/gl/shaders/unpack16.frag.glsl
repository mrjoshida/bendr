#version 300 es
precision highp float;
precision highp usampler2D;
uniform usampler2D u_raw16;
out vec4 o;
void main() {
  uvec4 px = texelFetch(u_raw16, ivec2(gl_FragCoord.xy), 0);
  o = vec4(px) * (1.0 / 65535.0);
}
