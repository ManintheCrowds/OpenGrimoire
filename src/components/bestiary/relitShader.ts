/** Single-pass relighting shader for the Builder baked auxiliary atlases. */
export const RELIT_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const RELIT_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uAlbedo;
uniform sampler2D uNormal;
uniform sampler2D uOrm;
uniform sampler2D uHeight;
uniform vec2 uAtlasSize;
uniform vec2 uGrid;
uniform float uFrame;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uCoreColor;
uniform vec3 uRimColor;
uniform vec3 uBackground;
uniform float uParallax;
uniform float uGrayscale;
varying vec2 vUv;

vec2 cellUv(vec2 localUv) {
  float columns = uGrid.x;
  float rows = uGrid.y;
  float col = mod(uFrame, columns);
  float row = floor(uFrame / columns);
  vec2 halfTexel = 0.5 / uAtlasSize;
  vec2 cell = vec2(1.0 / columns, 1.0 / rows);
  vec2 uvMin = vec2(col * cell.x, 1.0 - (row + 1.0) * cell.y) + halfTexel;
  vec2 uvMax = vec2((col + 1.0) * cell.x, 1.0 - row * cell.y) - halfTexel;
  return mix(uvMin, uvMax, clamp(localUv, 0.0, 1.0));
}

void main() {
  vec2 uv = cellUv(vUv);
  float height = texture2D(uHeight, uv).r;
  vec2 local = vUv + normalize(uLightDir).xy * (height - 0.5) * uParallax;
  uv = cellUv(local);

  vec4 albedoSample = texture2D(uAlbedo, uv);
  // Albedo is uploaded as SRGB8_ALPHA8, so the sampler already returns linear RGB.
  vec3 albedo = albedoSample.rgb;
  float alpha = albedoSample.a;

  vec3 packedNormal = texture2D(uNormal, uv).xyz * 2.0 - 1.0;
  // OpenGL +Y-up: +X right, +Y up, +Z toward camera.
  vec3 normal = normalize(vec3(packedNormal.x, packedNormal.y, packedNormal.z));

  vec3 orm = texture2D(uOrm, uv).rgb;
  float ao = orm.r;
  float roughness = clamp(orm.g, 0.04, 1.0);
  float metal = clamp(orm.b, 0.0, 1.0);
  float emissiveMask = texture2D(uHeight, uv).g;

  vec3 lightDir = normalize(uLightDir);
  vec3 view = vec3(0.0, 0.0, 1.0);
  vec3 halfDir = normalize(lightDir + view);
  float ndotl = max(dot(normal, lightDir), 0.0);
  float ndotv = max(dot(normal, view), 0.0);
  float ndoth = max(dot(normal, halfDir), 0.0);

  vec3 f0 = mix(vec3(0.04), albedo, metal);
  vec3 diffuse = albedo * (1.0 - metal) * ndotl * uLightColor;
  float specPower = mix(96.0, 8.0, roughness);
  vec3 specular = f0 * pow(ndoth, specPower) * ndotl * uLightColor;
  vec3 ambient = albedo * 0.18 * ao;
  vec3 lit = (diffuse + specular) * ao + ambient;

  float fresnel = pow(1.0 - ndotv, 3.0);
  lit += uRimColor * fresnel * 0.28;
  lit += uCoreColor * emissiveMask * 1.15;

  vec3 color = mix(uBackground, lit, alpha);
  if (uGrayscale > 0.5) {
    float gray = dot(color, vec3(0.299, 0.587, 0.114));
    color = vec3(gray);
  }

  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
