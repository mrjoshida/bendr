float keyOf(vec3 c, float mode, float hue, float th, float soft, float inv){
  float v;
  if(mode<0.5){ v = dot(c, vec3(0.299,0.587,0.114)); }
  else {
    vec3 yq = rgb2yiq(c);
    float ang = (abs(yq.y) + abs(yq.z)) > 1e-12 ? atan(yq.z, yq.y) : 0.0;
    float target = (hue*2.0-1.0)*3.14159;
    float d = abs(atan(sin(ang-target), cos(ang-target)))/3.14159;
    v = (1.0-d)*smoothstep(0.02,0.25,length(yq.yz));
  }
  /* A soft key is not a smoothstep. On a real keyer it is a high-gain
     amplifier driven into its rails: k = clamp(gain*(v - threshold) + 0.5).
     The edge is therefore made of a percentage of the source itself, so noise
     in the source becomes noise in the edge and grain becomes grain. A
     smoothstep edge is clean in a way nothing else in this signal path is. */
  float gain = 1.0/max(soft, 0.0156);
  float k = clamp((v - th)*gain + 0.5, 0.0, 1.0);
  return mix(k, 1.0-k, clamp(inv,0.0,1.0));
}
