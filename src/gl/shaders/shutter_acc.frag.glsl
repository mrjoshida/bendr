uniform sampler2D u_tex;
uniform sampler2D u_acc;
uniform sampler2D u_weights;
uniform float u_sampleIdx;
uniform float u_nSamples;
uniform float u_useWeightTex;
uniform float u_first;
uniform float u_finalize;
uniform float u_srcIsLinear;

void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec4 texel = texelFetch(u_tex, ip, 0);
  vec3 c = (u_srcIsLinear < 0.5) ? srgbToLinear(clamp(texel.rgb, 0.0, 1.0)) : max(texel.rgb, 0.0);
  float a = max(texel.a, 0.0);

  int n = max(1, int(u_nSamples + 0.5));
  int h = max(1, int(u_res.y));
  int yTop = clamp(h - 1 - ip.y, 0, h - 1);
  float w = 1.0 / float(n);
  if (u_useWeightTex > 0.5) {
    int kIdx = clamp(int(floor(u_sampleIdx + 0.5)), 0, n - 1);
    w = texelFetch(u_weights, ivec2(kIdx, yTop), 0).r;
  }

  vec4 prev = (u_first > 0.5) ? vec4(0.0) : texelFetch(u_acc, ip, 0);
  vec3 sumRgb = prev.rgb + c * w;
  float sumA = prev.a + a * w;

  if (u_finalize > 0.5) {
    float sumW = 1.0;
    if (u_useWeightTex > 0.5) {
      sumW = 0.0;
      for (int j = 0; j < 1024; j++) {
        if (j >= n) break;
        sumW += texelFetch(u_weights, ivec2(j, yTop), 0).r;
      }
    }
    float invW = 1.0 / max(sumW, 1e-12);
    O = vec4(sumRgb * invW, max(sumA * invW, 0.0));
  } else {
    O = vec4(sumRgb, sumA);
  }
}
