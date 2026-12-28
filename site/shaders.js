// The homepage's world: one shader for the sky, the sea and the sand, one for the robot's plastic, one for lines of light.
// The sky function is shared, so the sea, the wet sand and the robot all reflect the sky you are looking at.

export const SKY = `
uniform vec3 uSun, uZen, uMid, uHor, uGlow, uLit, uShade; uniform float uNight, uTime; uniform sampler2D uNoise;
vec3 skyBase(vec3 d) {
  float h = max(d.z, 0.0), s = max(dot(d, uSun), 0.0);
  vec2 a = normalize(d.xy + 1e-5), b = normalize(uSun.xy); float az = max(dot(a, b), 0.0), near = smoothstep(0.55, 0.985, az);   // the sky away from the sun is duller
  vec3 c = mix(mix(uMid * 0.82, uHor, 0.25 + 0.75 * near), uMid * (0.84 + 0.16 * near), smoothstep(0.0, 0.2, h)); c = mix(c, uZen, smoothstep(0.12, 0.7, h));
  c += uGlow * (0.16 * pow(az, 5.0) * exp(-h * 7.0) + 0.2 * pow(s, 10.0) + 0.45 * pow(s, 90.0));
  return c;
}`;

export const WORLD_VERT = 'varying vec3 vRay; uniform mat4 uUnproject; uniform vec3 uCam; void main() { vec4 p = uUnproject * vec4(position.xy, 1.0, 1.0); vRay = p.xyz / p.w - uCam; gl_Position = vec4(position.xy, 1.0, 1.0); }';

export const TONE = `
vec3 tone(vec3 c) { c *= 0.92; c = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14); return pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2)); }`;

export const WORLD_FRAG = `
precision highp float;
varying vec3 vRay; uniform vec3 uCam; uniform vec2 uRes;
${SKY}${TONE}
uniform float uDraw, uLight, uArc0, uArc1, uPen, uWheels, uTrack, uShore, uKeyI, uMoonI, uFoot; uniform vec3 uKeyDir, uKeyCol, uMoonDir, uMoonCol, uAmb, uLine, uLamp, uRobot; uniform float uYaw;
uniform sampler2D uMarks; uniform highp sampler2D uShadow; uniform mat4 uShadowM; uniform float uHasRobot;
#define TAU 6.2831853

// the clouds were worked out ahead of time (tools/bake-clouds.mjs): how solid, lit by two suns, lit by the rest of the sky
uniform sampler2D uSkyA, uSkyB; uniform vec4 uSkies; uniform vec3 uSunOn, uSunOn2, uMoonOn;
vec4 clouds(vec3 d, float detail) {
  float az = atan(d.x, d.y), el = asin(clamp(d.z, 0.0, 1.0)); vec2 uv = vec2(0.5 + az / 2.30383, pow(el / 0.80285, 0.75));
  float room = smoothstep(0.5, 0.45, abs(uv.x - 0.5)) * smoothstep(1.0, 0.86, uv.y); if (room <= 0.0) return vec4(0.0);
  // finer than the picture: the edges fray and slowly boil
  if (detail > 0.5) { vec2 q = vec2(az, el * 1.5); uv += ((texture2D(uNoise, q * 1.9 + uTime * 0.0011).gb - 0.5) * 0.0042 + (texture2D(uNoise, q * 7.0 - uTime * 0.0023).gb - 0.5) * 0.0016) * smoothstep(0.0, 0.25, uv.y); }
  float lod = detail > 0.5 ? 0.0 : 2.5; vec4 a = vec4(0.0);
  if (uSkies.x > 0.0) a = textureLod(uSkyA, uv + vec2(uSkies.z, 0.0), lod); if (uSkies.y > 0.0) a = a * uSkies.x + textureLod(uSkyB, uv + vec2(uSkies.w, 0.0), lod) * uSkies.y; else a *= uSkies.x;
  return a * a * room;
}
vec3 sky(vec3 d, float detail) {
  vec3 c = skyBase(d); float s = max(dot(d, uSun), 0.0), clear = 1.0;
  if (d.z > 0.0) {
    // stars first, so clouds can cover them
    if (uNight > 0.02 && detail > 0.5) {
      vec2 g = d.xy / (1.0 + d.z) * 190.0, id = floor(g), f = fract(g) - 0.5; vec4 r = texture2D(uNoise, (id + 0.5) / 256.0);
      float tw = 0.7 + 0.3 * sin(uTime * (1.0 + r.a * 3.0) + r.a * 40.0); float star = smoothstep(0.86, 1.0, r.a) * smoothstep(0.16, 0.0, length(f - (r.gb - 0.5) * 0.6));
      c += vec3(0.85, 0.92, 1.0) * star * tw * uNight * smoothstep(0.02, 0.25, d.z) * 1.5;
    }
    vec4 k = clouds(d, detail); clear = 1.0 - k.r;
    // thin edges near the sun light up, because light goes straight on through them
    c = c * clear + k.a * uShade * 1.5 + k.a * k.a * uMoonOn + (k.g * uSunOn + k.b * uSunOn2) * (1.0 + 1.5 * pow(s, 14.0) + 4.0 * pow(s, 90.0));
  }
  // the sun itself
  c += uGlow * (smoothstep(0.99976, 0.99992, s) * 12.0 + 1.6 * pow(s, 1500.0) + 0.5 * pow(s, 240.0)) * smoothstep(-0.012, 0.004, d.z) * (0.06 + 0.94 * clear * clear);
  return c;
}
float seg(vec2 p, vec2 a, vec2 b) { vec2 q = p - a, e = b - a; return length(q - e * clamp(dot(q, e) / dot(e, e), 0.0, 1.0)); }
// how far a point is from the drawn part of a circle that starts at angle a0 and covers len radians
float arc(vec2 p, float r, float a0, float len) {
  float a = mod(atan(p.y, p.x) - a0, TAU); if (a <= len) return abs(length(p) - r);
  float e = a0 + len; return min(distance(p, r * vec2(cos(a0), sin(a0))), distance(p, r * vec2(cos(e), sin(e))));
}
float gDraw(vec2 p) {   // distance to the wheel drawing
  float d = 9.0;
  if (uDraw > 0.0) d = arc(p, 1.0 + 0.012 * sin(atan(p.y, p.x) * 3.0), 1.2, TAU * min(1.0, uDraw / 0.42));
  float k = (uDraw - 0.42) / 0.5;
  for (int i = 0; i < 3; i++) { float q = clamp(k * 3.0 - float(i), 0.0, 1.0); if (q > 0.0) { float a = 0.52 + float(i) * 1.0472; vec2 u = vec2(cos(a), sin(a)); d = min(d, seg(p, u * 0.95, u * (0.95 - 1.9 * q))); } }
  if (uDraw > 0.92) d = min(d, arc(p, 0.2, 0.0, TAU * (uDraw - 0.92) / 0.08));
  return d;
}
float groove(float d, float w, float deep) { float x = d / w; return deep * (-exp(-x * x) + 0.42 * exp(-(x - 1.75) * (x - 1.75) * 2.2)); }
float height(vec2 p, float far) {
  vec4 n = texture2D(uNoise, p * 0.031); float soft = 1.0 - smoothstep(uShore - 7.0, uShore - 2.0, p.y);
  float big = textureLod(uNoise, p * 0.031, 4.0).r, h = big * 0.22;
  // wind ripples: long crests that wander, join and fade
  float ph = p.y * 19.0 + big * 34.0 + 2.6 * sin(p.x * 0.42 + big * 9.0) + (textureLod(uNoise, p * 0.12, 2.0).r - 0.5) * 9.0, w = 0.5 + 0.5 * sin(ph);
  float calm = 1.0 - 0.9 * exp(-dot(p, p) * 0.36);                      // smoothed by hand where the drawing is
  h += 0.0125 * w * sqrt(w) * soft * calm * (0.4 + 1.2 * n.g) * far * far;
  h += (texture2D(uNoise, p * 0.4).r - 0.5) * 0.007;
  h += (texture2D(uNoise, p * 2.3).a - 0.5) * 0.0022 * far;
  if (dot(p, p) < 2.4) h += groove(gDraw(p) + (texture2D(uNoise, p * 0.9).g - 0.5) * 0.022, 0.05, 0.07);
  vec2 m = p / 14.0 + 0.5; if (m.x > 0.0 && m.x < 1.0 && m.y > 0.0 && m.y < 1.0) { const vec2 o = vec2(0.75, 0.25) / 768.0; h -= (texture2D(uMarks, m + o).r + texture2D(uMarks, m - o).r + texture2D(uMarks, m + vec2(-o.y, o.x)).r + texture2D(uMarks, m + vec2(o.y, -o.x)).r) * 0.0235; }
  if (uArc1 > 0.0) h += groove(arc(p, uPen, uArc0, uArc1) + (texture2D(uNoise, p * 0.4).g - 0.5) * 0.05, 0.13, 0.17);
  if (uTrack > 0.0) {
    float r = length(p), a = mod(atan(p.y, p.x) + 1.5708, TAU); float on = smoothstep(0.0, 0.03, uTrack - a);
    for (int i = 0; i < 2; i++) { float q = (r - 8.0 - (i == 0 ? -uWheels : uWheels)) / 0.25; float e = 1.0 - smoothstep(0.85, 1.05, abs(q)); float lug = smoothstep(-0.35, 0.35, sin(a * r * 11.5)); h -= on * (e * (0.03 + 0.045 * lug) - 0.035 * exp(-(abs(q) - 1.35) * (abs(q) - 1.35) * 9.0)); }
  }
  return h;
}
float shadowAt(vec3 p) {
  if (uHasRobot < 0.5) return 1.0; vec4 q = uShadowM * vec4(p, 1.0); vec3 s = q.xyz * 0.5 + 0.5; if (s.x < 0.0 || s.y < 0.0 || s.x > 1.0 || s.y > 1.0) return 1.0; s.z = min(s.z, 0.9995);
  float o = 0.0, e = 1.2 / 1024.0; for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) o += step(s.z - 0.002, texture2D(uShadow, s.xy + vec2(float(i), float(j)) * e * 1.4).r);
  return o / 9.0;
}
float shoreAt(float x) { float n = texture2D(uNoise, vec2(x * 0.013, uTime * 0.004)).r; return uShore + (n - 0.5) * 7.0 + sin(uTime * 0.42 + x * 0.05) * 0.55 + sin(uTime * 0.23 + 1.7) * 0.35; }

void main() {
  vec3 rd = normalize(vRay); vec3 c;
  vec3 hz = skyBase(normalize(vec3(rd.xy, 0.012)));
  if (rd.z > -0.0006) c = sky(rd, 1.0);
  else {
    float t = -uCam.z / rd.z; vec3 p = uCam + rd * t; float far = exp(-t * 0.035);
    float edge = shoreAt(p.x), sea = p.y - edge;
    vec3 L = uKeyDir;
    // ---- sand
    vec3 sand = vec3(0.0);
    if (sea < 0.6) {
      float e = max(0.006, t * 0.0011); vec2 q = p.xy; float h = height(q, far), hx = height(q + vec2(e, 0.0), far), hy = height(q + vec2(0.0, e), far);
      vec3 n = normalize(vec3((h - hx) / e, (h - hy) / e, 1.0)); float wet = smoothstep(-3.4, -0.2, sea + (texture2D(uNoise, p.xy * 0.05).g - 0.5) * 1.6);
      n = normalize(mix(n, vec3(0.0, 0.0, 1.0), wet * 0.72));
      float sh = shadowAt(vec3(p.xy, 0.0)); vec4 g = texture2D(uNoise, p.xy * 1.7);
      vec3 al = mix(vec3(0.60, 0.43, 0.275), vec3(0.72, 0.545, 0.37), texture2D(uNoise, p.xy * 0.09).r) * (0.86 + 0.28 * g.a); al *= mix(1.0, 0.42, wet);
      float nl = max(dot(n, L), 0.0), hollow = clamp(1.0 + (h - 0.11) * 4.6, 0.3, 1.06);
      vec3 li = uKeyCol * uKeyI * (nl * 2.1 + 0.08) * sh + uMoonCol * uMoonI * max(dot(n, uMoonDir), 0.0) + uAmb * hollow * (0.75 + 0.25 * n.z);
      // the robot blocks the sky right under it
      if (uHasRobot > 0.5) { vec2 r = p.xy - uRobot.xy; float cs = cos(uYaw), sn = sin(uYaw); r = vec2(cs * r.x + sn * r.y, -sn * r.x + cs * r.y); vec2 b = abs(r) - vec2(2.2, 2.6); float dd = length(max(b, 0.0)); li *= 1.0 - 0.72 * uHasRobot * uFoot * exp(-dd * dd * 2.6); }
      // light from the drawing itself, and from the wheel once it has risen
      vec3 lampD = uLamp - vec3(p.xy, 0.0); float l2 = dot(lampD, lampD); li += uLine * uLight * 1.9 * max(dot(n, lampD) / sqrt(l2), 0.0) / (0.55 + l2);
      sand = al * li;
      vec3 v = -rd, hv = normalize(L + v); sand += uKeyCol * uKeyI * sh * 0.14 * pow(max(dot(n, hv), 0.0), 26.0) * (1.0 - wet);
      sand += uKeyCol * uKeyI * sh * smoothstep(0.93, 1.0, texture2D(uNoise, p.xy * 5.3).a) * 0.5 * far * pow(max(dot(n, hv), 0.0), 5.0);
      if (uDraw > 0.0 && uLight > 0.0 && dot(p.xy, p.xy) < 6.0) { float d = gDraw(p.xy); float up = clamp(1.0 - uLamp.z * 1.6, 0.0, 1.0); sand += uLine * uLight * up * (1.5 * exp(-d * d * 1400.0) + 0.22 * exp(-d * 9.0)); }
      if (wet > 0.01) { vec3 r = reflect(rd, normalize(vec3(n.xy * 0.16 + (g.gb - 0.5) * 0.012, 1.0))); r.z = abs(r.z); float f = 0.03 + 0.97 * pow(1.0 - max(dot(v, vec3(0.0, 0.0, 1.0)), 0.0), 5.0); sand = mix(sand, sky(r, 0.0), wet * f * 0.88); }
    }
    // ---- sea
    vec3 water = vec3(0.0);
    if (sea > -0.6) {
      vec2 q = p.xy; float ft = uTime; vec2 a = texture2D(uNoise, q * 0.045 + vec2(0.0, -ft * 0.012)).gb - 0.5, b = texture2D(uNoise, q * 0.013 + vec2(ft * 0.004, -ft * 0.006)).gb - 0.5, d = texture2D(uNoise, q * 0.17 + vec2(-ft * 0.02, -ft * 0.03)).gb - 0.5;
      float am = mix(0.42, 0.16, 1.0 - exp(-t * 0.018)) * smoothstep(-0.3, 5.0, sea); vec3 n = normalize(vec3((a * 0.9 + b * 1.1 + d * 0.5 * far) * am, 1.0));
      vec3 r = reflect(rd, n); r.z = abs(r.z) + 0.004; r = normalize(r); float f = 0.02 + 0.98 * pow(1.0 - max(dot(-rd, n), 0.0), 5.0);
      vec3 deep = mix(uMid * 0.10, uZen * 0.22, 0.6) + uAmb * vec3(0.02, 0.05, 0.06);
      water = mix(deep, sky(r, 0.0), clamp(f * 1.05, 0.0, 1.0));
      float s = max(dot(r, uSun), 0.0); water += uGlow * uKeyI * (1.5 * pow(s, 420.0) * 5.0 + 0.55 * pow(s, 60.0)) * smoothstep(-0.02, 0.03, uSun.z);
      // small breakers near the beach
      float br = sin(sea * 1.15 + ft * 0.55 + texture2D(uNoise, vec2(q.x * 0.02, ft * 0.01)).r * 7.0); float foamN = texture2D(uNoise, q * 0.24 + vec2(0.0, ft * 0.02)).r;
      float foam = smoothstep(0.86, 1.0, br) * smoothstep(9.0, 1.0, sea) * smoothstep(0.44, 0.62, foamN);
      foam = max(foam, smoothstep(0.75, 0.0, sea) * smoothstep(0.36, 0.56, foamN) * 0.95);
      water = mix(water, (uAmb * 1.5 + uKeyCol * uKeyI * 0.42 + uMoonCol * uMoonI * 0.4), foam * 0.8);
    }
    c = mix(sand, water, smoothstep(-0.12, 0.16, sea));
    c = mix(hz, c, exp(-t * 0.0052));
  }
  // haze that glows toward the sun, a little falloff in the corners, and grain so gradients never band
  vec2 uv = gl_FragCoord.xy / uRes - 0.5; c *= 1.0 - 0.34 * dot(uv, uv) * 1.6;
  c = tone(c); c += (texture2D(uNoise, gl_FragCoord.xy / 256.0 + fract(uTime * 7.13)).a - 0.5) * 0.022;
  gl_FragColor = vec4(c, 1.0);
}`;

export const PLASTIC_VERT = `
attribute float occ; attribute vec3 tint; varying vec3 vN, vW, vC; varying float vO; varying vec3 vL;
void main() { vC = tint * tint; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vL = position; vN = normalize(mat3(modelMatrix) * normal); vO = occ; gl_Position = projectionMatrix * viewMatrix * w; }`;

export const PLASTIC_FRAG = `
precision highp float;
varying vec3 vN, vW, vL, vC; varying float vO; ${SKY}${TONE}
uniform vec3 uCol, uKeyDir, uKeyCol, uMoonDir, uMoonCol, uAmb, uLine, uCamP, uLamp; uniform float uKeyI, uMoonI, uRough, uShow, uGlowing, uFill, uWR, uTinted, uLight; uniform highp sampler2D uShadow; uniform mat4 uShadowM; uniform vec2 uRes;
float shadowAt(vec3 p) { vec4 q = uShadowM * vec4(p, 1.0); vec3 s = q.xyz * 0.5 + 0.5; float o = 0.0; for (int i = 0; i < 4; i++) { vec2 e = vec2(i < 2 ? -0.7 : 0.7, mod(float(i), 2.0) < 0.5 ? -0.7 : 0.7) / 1024.0; o += step(s.z - 0.006, texture2D(uShadow, s.xy + e).r); } return o * 0.25; }
void main() {
  if (uShow < 0.999 && texture2D(uNoise, gl_FragCoord.xy / 256.0).a > uShow) discard;
  float edge = 0.0;
  if (uFill < 1.5) { float k = uFill * 1.12 - 0.06 - length(vL.xy) / (uWR + 0.02); if (k < 0.0) discard; edge = exp(-k * 30.0) * smoothstep(1.06, 0.9, uFill); }   // the wheel turning solid, from the hub outwards
  vec3 n = normalize(vN), v = normalize(uCamP - vW); if (dot(n, v) < 0.0) n = -n;
  float see = 1.0 - vO * (0.55 + 0.4 * vO), sh = uKeyI > 0.01 ? shadowAt(vW + n * 0.02) : 1.0;
  float ground = smoothstep(0.0, 1.6, vW.z) * 0.45 + 0.55;
  vec3 up = skyBase(normalize(vec3(n.xy, max(n.z, 0.0) + 0.35))) * 0.9, down = vec3(0.60, 0.44, 0.29) * (uAmb * 0.8 + uKeyCol * uKeyI * 0.22);
  vec3 dif = mix(down, up + uAmb * 0.55, n.z * 0.5 + 0.5) * see * ground;
  dif += uKeyCol * uKeyI * max(dot(n, uKeyDir), 0.0) * sh * mix(1.0, see, 0.6) * 1.15 + uMoonCol * uMoonI * max(dot(n, uMoonDir), 0.0) * see;
  vec3 ld = uLamp - vW; float l2 = dot(ld, ld); dif += uLine * uLight * max(dot(n, ld) / sqrt(l2), 0.0) / (0.8 + l2);
  vec3 r = reflect(-v, n); float f = 0.04 + 0.96 * pow(1.0 - max(dot(n, v), 0.0), 5.0); float gl = 1.0 - uRough;
  vec3 spec = skyBase(normalize(vec3(r.xy, abs(r.z) + 0.02))) * f * gl * 1.5 * see; vec3 h = normalize(uKeyDir + v); float pw = mix(12.0, 190.0, gl * gl);
  spec += uKeyCol * uKeyI * sh * see * pow(max(dot(n, h), 0.0), pw) * (0.25 + gl) * (0.5 + 3.0 * f);
  vec3 own = uCol * mix(vec3(1.0), vC, uTinted), c = own * dif + spec; c = mix(c, uCol * (1.6 + 0.2 * sin(uTime * 2.0)), uGlowing);
  c += uLine * edge * 3.0;
  float t = distance(uCamP, vW); c = mix(uHor, c, exp(-t * 0.0052));
  vec2 uv = gl_FragCoord.xy / uRes - 0.5; c *= 1.0 - 0.34 * dot(uv, uv) * 1.6;
  gl_FragColor = vec4(tone(c), 1.0);
}`;

// Lines of light: each stroke is a flat ribbon turned to the camera, bright in the middle with a soft glow round it.
export const LINE_VERT = `
attribute vec3 a, b; attribute float order; uniform vec2 uRes; uniform float uWide, uDrawn; varying float vS, vA;
void main() {
  vec4 p = projectionMatrix * modelViewMatrix * vec4(a, 1.0), q = projectionMatrix * modelViewMatrix * vec4(b, 1.0); vec2 s = uRes / min(uRes.x, uRes.y);
  vec2 d = q.xy / q.w * s - p.xy / p.w * s; d = length(d) > 1e-6 ? normalize(d) : vec2(1.0, 0.0); vec2 nrm = vec2(-d.y, d.x); vec4 o = position.x < 0.5 ? p : q; float w = uWide / o.w;
  o.xy += (nrm * position.y + d * (position.x - 0.5) * 1.2) * w / s * o.w; vS = position.y; vA = smoothstep(order, order + 0.06, uDrawn * 1.06); gl_Position = o;
}`;
export const LINE_FRAG = `
precision highp float; varying float vS, vA; uniform vec3 uLine; uniform float uAlpha;
void main() { float x = abs(vS); float k = exp(-x * x * 90.0) * 1.0 + exp(-x * x * 7.0) * 0.13 * (1.0 - x); gl_FragColor = vec4(mix(uLine, vec3(1.0), exp(-x * x * 160.0) * 0.7) * k * vA * uAlpha, 1.0); }`;
