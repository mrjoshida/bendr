uniform sampler2D u_tex;
uniform sampler2D u_kernTex;
uniform sampler2D u_dispT;
uniform float u_rows;
uniform float u_chanIdx;
uniform int u_pass;
uniform float u_comb;
uniform float u_chromaGain;
uniform float u_lumaSigma;
uniform float u_chromaSigma;
uniform float u_lumaSnrDb;
uniform float u_noiseGain;
uniform float u_tracking;
uniform float u_trackPos;
uniform float u_dropRate;
uniform float u_headSwitchRows;
uniform float u_headSwitchNoiseGain;
uniform float u_headSwitchFrac;
uniform uint u_genIdx;
uniform float u_isLastGen;
uniform uint u_frameId;
uniform uint u_seed;

/* Exact 754/colorspace.py RGB <-> YIQ matrices. */
vec3 tapeRgbToYiq(vec3 c) {
  return vec3(
    dot(c, vec3(0.299, 0.587, 0.114)),
    dot(c, vec3(0.5959, -0.2746, -0.3213)),
    dot(c, vec3(0.2115, -0.5227, 0.3112))
  );
}

vec3 tapeYiqToRgb(vec3 y) {
  return vec3(
    dot(y, vec3(1.0,  0.9560502264,  0.6207549413)),
    dot(y, vec3(1.0, -0.2720523437, -0.6472057135)),
    dot(y, vec3(1.0, -1.1067043153,  1.7044212837))
  );
}

uint t_pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

float t_u01(uint h) {
  return (float(h & 0x00FFFFFFu) + 0.5) / 16777216.0;
}

float t_gauss(uint idx, uint tag) {
  uint h1 = t_pcg(idx ^ tag);
  uint h2 = t_pcg(idx ^ (tag * 0x9E3779B9u + 17u));
  float a = max(t_u01(h1), 1e-6);
  float u = t_u01(h2);
  return sqrt(-2.0 * log(a)) * cos(6.2831853 * u);
}

void main() {
  vec2 fc = gl_FragCoord.xy;
  vec2 uv = fc / u_res;
  float halfPx = 0.5 / u_res.x;

  if (u_pass == 0) {
    float yAcc = 0.0;
    vec2 iqAcc = vec2(0.0);
    for (int i = 0; i < 128; i++) {
      int k = i - 48;
      float sx = clamp(fc.x - float(k), 0.5, u_res.x - 0.5) / u_res.x;
      vec3 yiq = tapeRgbToYiq(texture(u_tex, vec2(sx, uv.y)).rgb);
      float hy = texelFetch(u_kernTex, ivec2(i, 0), 0).r;
      float hc = texelFetch(u_kernTex, ivec2(i, 1), 0).r;
      yAcc += hy * yiq.x;
      iqAcc += hc * yiq.yz;
    }
    O = vec4(yAcc, iqAcc.x * u_chromaGain, iqAcc.y * u_chromaGain, texture(u_tex, uv).a);
    return;
  }

  /* Pass 1: 1H comb + continuous TBE horizontal shift + FM luma/chroma noise + dropouts + tracking. */
  float row = uv.y * u_rows;
  int i0 = clamp(int(row), 0, int(u_rows) - 1);
  int i1 = min(i0 + 1, int(u_rows) - 1);
  int ci = int(u_chanIdx);
  vec4 D = mix(texelFetch(u_dispT, ivec2(i0, ci), 0), texelFetch(u_dispT, ivec2(i1, ci), 0), fract(row));
  float dxFrac = D.x;

  bool inTrack = false;
  float trackSign = 1.0;
  if (u_tracking > 0.001) {
    float barH = max(1.0, floor(0.06 * u_res.y + 0.5));
    float barC = clamp(u_trackPos, 0.0, 1.0) * u_res.y;
    if (abs(fc.y - barC) <= 0.5 * barH) {
      inTrack = true;
      uint rIdx = uint(floor(fc.y));
      uint sh = t_pcg(rIdx * 7919u + u_seed * 131u + u_frameId * 977u + u_genIdx * 53u);
      trackSign = (t_u01(sh) < 0.5) ? -1.0 : 1.0;
      dxFrac += trackSign * u_headSwitchFrac * u_tracking;
    }
  }

  float xShifted = clamp(uv.x - dxFrac, halfPx, 1.0 - halfPx);
  vec4 yiqA = texture(u_tex, vec2(xShifted, uv.y));
  vec3 yiq = yiqA.rgb;

  if (u_comb > 1e-4) {
    float dy = (u_res.y / 240.0) * u_comb / u_res.y;
    float y1 = clamp(uv.y + dy, 0.5 / u_res.y, 1.0 - 0.5 / u_res.y);
    float y2 = clamp(uv.y + 2.0 * dy, 0.5 / u_res.y, 1.0 - 0.5 / u_res.y);
    vec2 iq1 = texture(u_tex, vec2(xShifted, y1)).yz;
    vec2 iq2 = texture(u_tex, vec2(xShifted, y2)).yz;
    yiq.yz = mix(yiq.yz, 0.5 * (iq1 + iq2), clamp(u_comb, 0.0, 1.0));
  }

  if (inTrack) {
    yiq.yz *= (1.0 - clamp(u_tracking, 0.0, 1.0));
  }

  if (u_lumaSigma > 1e-6 || u_chromaSigma > 1e-6 || inTrack) {
    float effY = u_lumaSigma;
    if (fc.y < u_headSwitchRows) effY *= u_headSwitchNoiseGain;
    if (inTrack && u_lumaSnrDb < 119.5) {
      float barSnr = u_lumaSnrDb - 20.0 * clamp(u_tracking, 0.0, 1.0);
      float barSig = pow(10.0, -barSnr / 20.0) * max(0.0, u_noiseGain);
      effY = max(effY, barSig);
    }
    uint rowSeed = (uint(floor(fc.y)) * 10007u) ^ (u_frameId * 26699u) ^ (u_genIdx * 9277u) ^ u_seed;
    float nyAcc = 0.0, niAcc = 0.0, nqAcc = 0.0;
    int col = int(floor(fc.x));
    for (int i = 0; i < 128; i++) {
      int k = i - 48;
      int sx = clamp(col - k, 0, int(u_res.x) - 1);
      float hyN = texelFetch(u_kernTex, ivec2(i, 0), 0).g;
      float hcN = texelFetch(u_kernTex, ivec2(i, 1), 0).g;
      uint pixIdx = rowSeed + uint(sx) * 1973u;
      if (abs(hyN) > 1e-7 && effY > 1e-6) nyAcc += hyN * t_gauss(pixIdx, 0xA5A5A5A5u);
      if (abs(hcN) > 1e-7 && u_chromaSigma > 1e-6) {
        niAcc += hcN * t_gauss(pixIdx, 0x3C6EF372u);
        nqAcc += hcN * t_gauss(pixIdx, 0x517CC1B7u);
      }
    }
    yiq.x += nyAcc * effY;
    yiq.yz += vec2(niAcc, nqAcc) * u_chromaSigma;
  }

  if (u_dropRate > 1e-4) {
    float rpl = max(1.0, u_res.y / 240.0);
    float bandH = max(1.0, floor(rpl + 0.5));
    uint bandI = uint(floor(fc.y / bandH));
    uint dHash = t_pcg(bandI * 4999u ^ (u_frameId * 31337u) ^ (u_genIdx * 7919u) ^ u_seed);
    float pBand = clamp(u_dropRate * bandH / max(1.0, u_res.y), 0.0, 0.5);
    if (t_u01(dHash) < pBand) {
      float xs = t_u01(t_pcg(dHash ^ 0x13579BDFu)) * 0.85;
      float len = max(4.0 / u_res.x, -log(max(1e-4, t_u01(t_pcg(dHash ^ 0x2468ACE0u)))) * 0.08);
      if (uv.x >= xs && uv.x <= xs + len) {
        float yAbove = clamp(uv.y + bandH / u_res.y, 0.5 / u_res.y, 1.0 - 0.5 / u_res.y);
        vec3 above = texture(u_tex, vec2(xShifted, yAbove)).rgb;
        yiq = above;
        if (fc.x - xs * u_res.x < 3.0) yiq.x += 0.35;
      }
    }
  }

  vec3 rgb = tapeYiqToRgb(yiq);
  if (u_isLastGen > 0.5) rgb = clamp(rgb, 0.0, 1.0);
  O = vec4(rgb, yiqA.a);
}
