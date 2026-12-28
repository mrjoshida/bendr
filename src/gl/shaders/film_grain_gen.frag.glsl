uniform uint u_seed;

uint f_pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

float f_u01(uint h) {
  return (float(h & 0x00FFFFFFu) + 0.5) / 16777216.0;
}

float f_gauss(uint b, uint c1, uint c2) {
  float a = max(f_u01(f_pcg(b ^ c1)), 1e-6);
  float u = f_u01(f_pcg(b ^ c2));
  return sqrt(-2.0 * log(a)) * cos(6.2831853 * u);
}

void main() {
  uvec2 p = uvec2(gl_FragCoord.xy);
  uint base = p.x * 1973u + p.y * 9277u + u_seed * 26699u;
  O = vec4(
    f_gauss(base, 0x9E3779B9u, 0x85EBCA6Bu),
    f_gauss(base, 0xC2B2AE35u, 0x27D4EB2Fu),
    f_gauss(base, 0x165667B1u, 0xD3A2646Cu),
    1.0
  );
}
