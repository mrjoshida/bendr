#version 300 es
precision highp float;
uniform sampler2D u_planeG;
uniform sampler2D u_planeB;
uniform sampler2D u_planeR;
uniform sampler2D u_planeA;
out vec4 o;
float sanRgb(float v) { return (isnan(v) || isinf(v)) ? 0.0 : clamp(v, 0.0, 65504.0); }
float sanA(float v) { return (isnan(v) || isinf(v)) ? 1.0 : clamp(v, 0.0, 1.0); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float r = sanRgb(texelFetch(u_planeR, p, 0).r);
  float g = sanRgb(texelFetch(u_planeG, p, 0).r);
  float b = sanRgb(texelFetch(u_planeB, p, 0).r);
  float a = sanA(texelFetch(u_planeA, p, 0).r);
  o = vec4(r, g, b, a);
}
