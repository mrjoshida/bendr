uniform sampler2D u_texA; uniform sampler2D u_texB;
uniform float u_layOp,u_layBlend,u_layKey,u_layKeyMode,u_layKeyT,u_layKeyS,u_layKeyHue;
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  vec4 base = texture(u_texA, uv);
  vec4 lay  = texture(u_texB, uv);
  float m = clamp(u_layOp, 0.0, 1.0);
  /* the key is per layer and works on the layer's own picture, which is what
     makes a stack useful: the thing on top can be cut out of its background
     rather than dissolved into it */
  if(u_layKeyMode > 0.5 && u_layKey > 0.003){
    float mode = (u_layKeyMode > 2.5) ? 1.0 : 0.0;
    float inv  = (u_layKeyMode > 1.5 && u_layKeyMode < 2.5) ? 1.0 : 0.0;
    float k = keyOf(lay.rgb, mode, u_layKeyHue, u_layKeyT, u_layKeyS, inv);
    m *= mix(1.0, k, u_layKey);
  }
  /* the coverage matte is carried the same way the mixer carries it, so the
     display stage still knows which parts of the raster were never painted */
  O = vec4(combine(base.rgb, lay.rgb, m, u_layBlend), max(base.a, lay.a*m));
}
