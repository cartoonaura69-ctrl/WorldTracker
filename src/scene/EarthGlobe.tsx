import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import earthDayUrl from '../assets/earth/earth_day.jpg';
import earthNightUrl from '../assets/earth/earth_night.jpg';
import earthNormalUrl from '../assets/earth/earth_normal.jpg';
import earthWaterUrl from '../assets/earth/earth_water.png';
import earthCloudsUrl from '../assets/earth/earth_clouds.png';
import type {
  ActiveFocusFilter,
  AircraftRecord,
  EarthquakeEvent,
  LayerVisibility,
  NaturalEvent,
  RocketLaunch,
  SatelliteLivePosition,
  SatelliteTle,
  SelectedEntity,
  TargetFocusMarker,
  WeatherStation,
} from '../types/worldtrack.ts';
import { createGlowSpriteTexture } from './earthTextures.ts';
import {
  destinationPoint,
  EARTH_RADIUS,
  getSunDirectionVector,
  latLonToVector3,
} from './geo.ts';
import {
  compileSatellites,
  computeOrbitTrack,
  propagateSatellite,
  satelliteAltToSceneRadius,
  type CompiledSatellite,
} from './satellites.ts';

export interface CameraTargetRequest {
  id: number;
  lat: number;
  lon: number;
  distance: number;
  followIss?: boolean;
}

interface EarthGlobeProps {
  earthquakes: EarthquakeEvent[];
  aircraft: AircraftRecord[];
  satellites: SatelliteTle[];
  weatherStations: WeatherStation[];
  naturalEvents: NaturalEvent[];
  layers: LayerVisibility;
  focusFilter: ActiveFocusFilter;
  autoRotate: boolean;
  cinematicMode: boolean;
  cameraRequest: CameraTargetRequest | null;
  targetFocus?: TargetFocusMarker | null;
  onSelectEntity: (entity: SelectedEntity | null) => void;
  onUserInteract?: () => void;
  onIssUpdate?: (iss: SatelliteLivePosition | null) => void;
  onSatCountUpdate?: (count: number) => void;
  kpIndex?: number;
  nextLaunch?: RocketLaunch | null;
}

const AURORA_VERTEX_SHADER = /* glsl */ `
  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vLocalDir = normalize(position);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

// Real-data-driven polar auroral oval shader (intensity & latitude expand with NOAA Kp index)
const AURORA_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uKp;
  uniform float uEnabled;
  varying vec3 vLocalDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    float absLat = abs(vLocalDir.y);
    // Oval expands southward as geomagnetic storm Kp rises (0..9)
    float ovalCenter = mix(0.945, 0.855, clamp(uKp / 8.0, 0.0, 1.0));
    float ovalWidth = mix(0.028, 0.072, clamp(uKp / 7.5, 0.0, 1.0));
    float band = exp(-pow((absLat - ovalCenter) / ovalWidth, 2.0));

    float lon = atan(vLocalDir.z, vLocalDir.x);
    float curtain = 0.5 + 0.5 * sin(lon * 9.0 + uTime * 0.6 + sin(lon * 4.0 - uTime * 0.35) * 1.4);
    float fine = 0.5 + 0.5 * sin(lon * 23.0 - uTime * 1.15);
    float rays = mix(0.45, 1.0, curtain) * mix(0.7, 1.0, fine);

    // Subtle visibility even during quiet Kp, vivid emerald/violet during G1-G5 storms
    float kpStrength = mix(0.16, 0.92, clamp((uKp - 1.0) / 5.5, 0.0, 1.0));
    float alpha = band * rays * kpStrength * uEnabled;
    if (alpha < 0.01) discard;

    vec3 emerald = vec3(0.08, 0.95, 0.62);
    vec3 violet = vec3(0.56, 0.24, 0.96);
    float hMix = smoothstep(ovalCenter - ovalWidth * 0.5, ovalCenter + ovalWidth * 0.85, absLat);
    vec3 color = mix(emerald, violet, hMix * 0.62);

    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float edgeFade = pow(clamp(1.0 - abs(dot(N, V)), 0.0, 1.0), 0.75);
    gl_FragColor = vec4(color * (0.75 + edgeFade * 0.85), alpha * (0.65 + edgeFade * 0.35));
  }
`;

const EARTH_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec3 vLocalPos;

  void main() {
    vUv = uv;
    vLocalPos = normalize(position);
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

/**
 * Physically inspired photorealistic Earth surface shader:
 * - Real 4K NASA Blue Marble albedo with natural sRGB response
 * - Real 2K topographic normal map perturbing sunlight along mountain ridges
 * - Real water/river mask for broad-to-sharp solar glint over oceans
 * - Soft real cloud shadows projected onto oceans/continents beneath clouds
 * - Real 4K NASA Black Marble golden metropolitan city lights on night side
 * - Natural Rayleigh atmospheric aerial perspective + sunset terminator scattering
 */
const EARTH_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uDayMap;
  uniform sampler2D uNightMap;
  uniform sampler2D uWaterMap;
  uniform sampler2D uNormalMap;
  uniform sampler2D uCloudMap;
  uniform float uCloudOffsetU;
  uniform float uCloudsEnabled;
  uniform vec3 uSunDir;
  uniform float uTerminatorEnabled;
  uniform float uAtmosphereEnabled;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec3 vLocalPos;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);

    vec3 dayTex = texture2D(uDayMap, vUv).rgb;
    vec3 nightTex = texture2D(uNightMap, vUv).rgb;
    float waterMask = texture2D(uWaterMap, vUv).r;

    // Gentle topographic relief shading from real Earth normal map (strongest near terminator)
    vec3 nSample = texture2D(uNormalMap, vUv).rgb * 2.0 - 1.0;
    vec3 upRef = abs(N.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 T = normalize(cross(upRef, N));
    vec3 B = normalize(cross(N, T));
    vec3 reliefN = normalize(N + (T * nSample.x + B * nSample.y) * 0.42);

    // Real cloud shadow subtly cast onto surface below
    vec2 cloudShadowUv = vec2(fract(vUv.x - uCloudOffsetU - 0.0022), clamp(vUv.y + 0.0012, 0.0, 1.0));
    float cloudShadow = texture2D(uCloudMap, cloudShadowUv).r * uCloudsEnabled;
    float shadowFactor = 1.0 - smoothstep(0.12, 0.85, cloudShadow) * 0.36;

    // Smooth physical solar illumination
    float rawNdl = dot(N, L);
    float reliefNdl = dot(reliefN, L);
    float dayMix = mix(0.95, smoothstep(-0.14, 0.22, rawNdl), uTerminatorEnabled);
    float nightMix = mix(0.08, 1.0 - smoothstep(-0.18, 0.12, rawNdl), uTerminatorEnabled);

    // Lift deep ocean blues subtly and give true-to-life sunlit brilliance without over-saturation
    vec3 trueOcean = mix(dayTex, vec3(0.03, 0.12, 0.29), 0.12 * waterMask);
    vec3 balancedDay = mix(dayTex * 1.08, trueOcean * 1.24, waterMask);

    // Warm-white solar illumination + subtle relief contrast
    float diffuse = max(reliefNdl, 0.0) * shadowFactor;
    float hemiAmbient = 0.055; // realistic very dark earthshine/space shadow floor
    vec3 sunTint = vec3(1.04, 1.01, 0.97);
    vec3 litDay = balancedDay * (hemiAmbient + diffuse * 1.18 * sunTint + (1.0 - uTerminatorEnabled) * 0.82);

    // Faint blue earthshine on dark hemisphere so continents are barely legible like real night ISS frames
    vec3 darkEarth = balancedDay * vec3(0.025, 0.042, 0.075);
    vec3 surfaceColor = mix(darkEarth, litDay, dayMix);

    // Broad + tight dual-lobe specular solar glint across real oceans (blocked under clouds)
    vec3 H = normalize(L + V);
    float ndh = max(dot(N, H), 0.0);
    float oceanBroad = pow(ndh, 14.0) * 0.14;
    float oceanSharp = pow(ndh, 72.0) * 0.42;
    float glintAtten = waterMask * (1.0 - cloudShadow * 0.82) * smoothstep(-0.02, 0.25, rawNdl);
    vec3 oceanGlint = vec3(0.86, 0.93, 1.0) * (oceanBroad + oceanSharp) * glintAtten;

    // Realistic sunset/sunrise warm atmospheric scatter strictly along the thin terminator band
    float terminatorBand = uTerminatorEnabled * exp(-pow((rawNdl + 0.01) / 0.085, 2.0));
    float limbBoost = 0.45 + 0.55 * pow(1.0 - max(dot(N, V), 0.0), 1.6);
    vec3 twilightScatter = vec3(0.88, 0.34, 0.11) * terminatorBand * limbBoost * 0.24 * (1.0 - cloudShadow * 0.4);

    // Separate real golden city lights from blue moonlight inside NASA Black Marble map
    float warmCityMask = smoothstep(0.03, 0.22, nightTex.r - nightTex.b * 0.42);
    float lum = dot(nightTex, vec3(0.299, 0.587, 0.114));
    vec3 goldenCities = vec3(1.0, 0.74, 0.40) * max(lum, 0.0) * (0.45 + 1.85 * warmCityMask) * 2.2;
    vec3 nightLights = (nightTex * 0.45 + goldenCities) * nightMix * (1.0 - cloudShadow * 0.42);

    // Physical Rayleigh atmospheric aerial perspective fading distant surface toward sky-blue near limb
    float ndv = max(dot(N, V), 0.0);
    float fresnelSharp = pow(1.0 - ndv, 4.2);
    float fresnelSoft = pow(1.0 - ndv, 2.2);
    float atmoSunWeight = mix(0.85, smoothstep(-0.28, 0.45, rawNdl), uTerminatorEnabled);
    vec3 horizonBlue = vec3(0.26, 0.58, 0.98) * fresnelSoft * 0.34 * atmoSunWeight;
    vec3 limbCyan = vec3(0.46, 0.78, 1.0) * fresnelSharp * 0.92 * atmoSunWeight;
    vec3 innerAtmo = (horizonBlue + limbCyan) * uAtmosphereEnabled;

    vec3 finalColor = surfaceColor + oceanGlint + nightLights + twilightScatter + innerAtmo;
    gl_FragColor = vec4(finalColor, 1.0);
  }
`;

// Thin bright ISS-like blue horizon scattering shell
const ATMOSPHERE_VERTEX_SHADER = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vWorldPos;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const ATMOSPHERE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  uniform float uTerminatorEnabled;
  uniform float uIntensity;
  uniform float uPower;
  uniform float uEdgeBias;

  varying vec3 vNormal;
  varying vec3 vWorldPos;

  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float viewDot = clamp(dot(-N, V), 0.0, 1.0);
    float rim = pow(clamp(uEdgeBias - viewDot, 0.0, 1.0), uPower);
    float ndl = dot(N, normalize(uSunDir));
    float daySide = mix(0.85, 0.10 + 0.90 * smoothstep(-0.34, 0.48, ndl), uTerminatorEnabled);
    // Warm tint near terminator transition fading into real Rayleigh electric sky blue
    float sunset = uTerminatorEnabled * exp(-pow((ndl + 0.08) / 0.18, 2.0));
    vec3 rayleigh = mix(vec3(0.18, 0.52, 1.0), vec3(0.54, 0.84, 1.0), smoothstep(0.0, 0.7, rim));
    vec3 col = mix(rayleigh, vec3(0.95, 0.56, 0.30), sunset * 0.22);
    float alpha = rim * daySide * uIntensity;
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.92));
  }
`;

// Real satellite cloud layer using luminance (`tex.r`) since NOAA/NASA cloud PNG is black-and-white
const CLOUD_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const CLOUD_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uCloudMap;
  uniform vec3 uSunDir;
  uniform float uTerminatorEnabled;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);
    vec3 V = normalize(cameraPosition - vWorldPos);

    float density = texture2D(uCloudMap, vUv).r;
    float cloudAlpha = smoothstep(0.08, 0.78, density);
    if (cloudAlpha < 0.01) discard;

    float ndl = dot(N, L);
    float sunLight = mix(0.92, smoothstep(-0.18, 0.26, ndl), uTerminatorEnabled);
    float sunsetBand = uTerminatorEnabled * exp(-pow((ndl + 0.01) / 0.11, 2.0));

    // Crisp bright sunlit white clouds with warm sunset blush and soft blue night shadow
    vec3 dayCloud = vec3(0.98, 0.99, 1.0);
    vec3 sunsetCloud = vec3(1.0, 0.64, 0.42);
    vec3 nightCloud = vec3(0.06, 0.10, 0.18);

    vec3 col = mix(nightCloud, dayCloud, sunLight);
    col = mix(col, sunsetCloud, sunsetBand * 0.42);

    // Subtle atmospheric forward tint near the grazing limb
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
    col = mix(col, vec3(0.45, 0.74, 1.0), fresnel * 0.28 * sunLight);

    float alpha = cloudAlpha * mix(0.22, 0.86, sunLight);
    gl_FragColor = vec4(col, alpha);
  }
`;

// Reusable module-scope math objects (zero GC per frame)
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _tangent = new THREE.Vector3();
const _east = new THREE.Vector3();
const _north = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _color = new THREE.Color();
const _dummy = new THREE.Object3D();

function buildAircraftGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.013);
  shape.lineTo(0.0034, 0.0028);
  shape.lineTo(0.012, -0.0045);
  shape.lineTo(0.012, -0.0078);
  shape.lineTo(0.003, -0.0045);
  shape.lineTo(0.0022, -0.011);
  shape.lineTo(0.0056, -0.0135);
  shape.lineTo(0.0056, -0.0155);
  shape.lineTo(0, -0.013);
  shape.lineTo(-0.0056, -0.0155);
  shape.lineTo(-0.0056, -0.0135);
  shape.lineTo(-0.0022, -0.011);
  shape.lineTo(-0.003, -0.0045);
  shape.lineTo(-0.012, -0.0078);
  shape.lineTo(-0.012, -0.0045);
  shape.lineTo(-0.0034, 0.0028);
  shape.closePath();

  const geo = new THREE.ShapeGeometry(shape);
  geo.rotateX(-Math.PI / 2);
  return geo;
}

function buildIssGroup(glowSprite: THREE.CanvasTexture): THREE.Group {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    metalness: 0.85,
    roughness: 0.22,
    emissive: 0x38bdf8,
    emissiveIntensity: 0.3,
  });
  const panelMat = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    metalness: 0.65,
    roughness: 0.3,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.35,
  });

  const truss = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.0036, 0.0036), bodyMat);
  g.add(truss);
  const core = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.02, 8), bodyMat);
  core.rotation.x = Math.PI / 2;
  g.add(core);
  const wingGeo = new THREE.BoxGeometry(0.0065, 0.0009, 0.032);
  for (const x of [-0.017, -0.01, 0.01, 0.017]) {
    const wing = new THREE.Mesh(wingGeo, panelMat);
    wing.position.x = x;
    g.add(wing);
  }
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowSprite,
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  sprite.scale.set(0.075, 0.075, 1);
  g.add(sprite);
  return g;
}

/**
 * Natural deep-space pinpoint starfield mimicking high-dynamic-range orbital photography.
 */
function createStarfield(): THREE.Points {
  const count = 3200;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);

  const spectralColors = [
    new THREE.Color(0x9bc4ff),
    new THREE.Color(0xdfeaff),
    new THREE.Color(0xffffff),
    new THREE.Color(0xfff5de),
    new THREE.Color(0xffdcb2),
  ];

  let seed = 13379;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < count; i++) {
    const radius = 32 + rand() * 38;
    const u = rand();
    const v = rand();
    const theta = 2 * Math.PI * u;
    let phi = Math.acos(2 * v - 1);

    if (i < count * 0.3) {
      phi = Math.PI * 0.5 + (rand() - 0.5) * 0.28;
    }

    let x = radius * Math.sin(phi) * Math.cos(theta);
    let y = radius * Math.cos(phi);
    let z = radius * Math.sin(phi) * Math.sin(theta);

    if (i < count * 0.3) {
      const tilt = 0.48;
      const ny = y * Math.cos(tilt) - z * Math.sin(tilt);
      const nz = y * Math.sin(tilt) + z * Math.cos(tilt);
      y = ny;
      z = nz;
    }

    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;

    const c = spectralColors[Math.floor(rand() * spectralColors.length)];
    const brightness = 0.28 + Math.pow(rand(), 2.4) * 0.72;
    colors[i * 3] = c.r * brightness;
    colors[i * 3 + 1] = c.g * brightness;
    colors[i * 3 + 2] = c.b * brightness;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: 0.088,
    sizeAttenuation: true,
    vertexColors: true,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });

  return new THREE.Points(geo, mat);
}

/**
 * Refined, minimal surface focus beacon marking whichever real live event
 * the 24/7 broadcast director is locked onto — delicate so real Earth stays hero.
 */
function buildTargetLockGroup(glowSprite: THREE.CanvasTexture): {
  group: THREE.Group;
  outerRing: THREE.Mesh;
  innerRing: THREE.Mesh;
  beam: THREE.Line;
  halo: THREE.Sprite;
  setColor: (hex: string) => void;
} {
  const group = new THREE.Group();

  const innerMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const innerRing = new THREE.Mesh(new THREE.RingGeometry(0.026, 0.031, 48), innerMat);
  group.add(innerRing);

  const outerMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.45,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const outerRing = new THREE.Mesh(
    new THREE.RingGeometry(0.056, 0.06, 48, 1, 0, Math.PI * 1.35),
    outerMat
  );
  group.add(outerRing);

  const beamGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, 0.19),
  ]);
  const beamMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.62,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const beam = new THREE.Line(beamGeo, beamMat);
  group.add(beam);

  const haloMat = new THREE.SpriteMaterial({
    map: glowSprite,
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.8,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const halo = new THREE.Sprite(haloMat);
  halo.scale.set(0.06, 0.06, 1);
  group.add(halo);

  group.visible = false;

  return {
    group,
    outerRing,
    innerRing,
    beam,
    halo,
    setColor: (hex: string) => {
      innerMat.color.set(hex);
      outerMat.color.set(hex);
      beamMat.color.set(hex);
      haloMat.color.set(hex);
    },
  };
}

function buildIssFootprintRing(): THREE.LineLoop {
  const segs = 72;
  const r = 0.22;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0));
  }
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  const mat = new THREE.LineBasicMaterial({
    color: 0x7dd3fc,
    transparent: true,
    opacity: 0.34,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const loop = new THREE.LineLoop(geo, mat);
  loop.visible = false;
  return loop;
}

function orientTangent(pos: THREE.Vector3, headingDeg: number, outQuat: THREE.Quaternion) {
  const normal = _v2.copy(pos).normalize();
  _east.crossVectors(_up, normal);
  if (_east.lengthSq() < 1e-6) {
    _east.set(1, 0, 0);
  } else {
    _east.normalize();
  }
  _north.crossVectors(normal, _east).normalize();

  const rad = THREE.MathUtils.degToRad(headingDeg);
  _tangent
    .copy(_north)
    .multiplyScalar(Math.cos(rad))
    .addScaledVector(_east, Math.sin(rad))
    .normalize();
  _east.crossVectors(normal, _tangent).normalize();

  _mat4.makeBasis(_east, normal, _tangent);
  outQuat.setFromRotationMatrix(_mat4);
}

function weatherTempColor(tempC: number): number {
  if (tempC <= 2) return 0x60a5fa;
  if (tempC <= 14) return 0x38bdf8;
  if (tempC <= 24) return 0x34d399;
  if (tempC <= 31) return 0xfbbf24;
  return 0xf97316;
}

function quakeColor(mag: number): number {
  if (mag >= 5.5) return 0xef4444;
  if (mag >= 4.0) return 0xf97316;
  return 0xfbbf24;
}

export default function EarthGlobe({
  earthquakes,
  aircraft,
  satellites,
  weatherStations,
  naturalEvents,
  layers,
  focusFilter,
  autoRotate,
  cinematicMode,
  cameraRequest,
  targetFocus,
  onSelectEntity,
  onUserInteract,
  onIssUpdate,
  onSatCountUpdate,
  kpIndex = 0,
  nextLaunch = null,
}: EarthGlobeProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const [contextLost, setContextLost] = useState(false);

  const propsRef = useRef({
    earthquakes,
    aircraft,
    satellites,
    weatherStations,
    naturalEvents,
    layers,
    focusFilter,
    autoRotate,
    cinematicMode,
    cameraRequest,
    targetFocus,
    onSelectEntity,
    onUserInteract,
    onIssUpdate,
    onSatCountUpdate,
    kpIndex,
    nextLaunch,
  });
  propsRef.current = {
    earthquakes,
    aircraft,
    satellites,
    weatherStations,
    naturalEvents,
    layers,
    focusFilter,
    autoRotate,
    cinematicMode,
    cameraRequest,
    targetFocus,
    onSelectEntity,
    onUserInteract,
    onIssUpdate,
    onSatCountUpdate,
    kpIndex,
    nextLaunch,
  };

  const dataVersionRef = useRef({ eq: 0, fl: 0, sat: 0, wx: 0, ev: 0, camId: 0 });
  const sceneRefs = useRef<{
    rebuildQuakes?: () => void;
    rebuildFlights?: () => void;
    rebuildSatellites?: () => void;
    rebuildWeather?: () => void;
    rebuildEvents?: () => void;
    rebuildLaunch?: () => void;
    applyCameraRequest?: (req: CameraTargetRequest) => void;
  }>({});

  useEffect(() => {
    dataVersionRef.current.eq += 1;
    sceneRefs.current.rebuildQuakes?.();
  }, [earthquakes]);

  useEffect(() => {
    dataVersionRef.current.fl += 1;
    sceneRefs.current.rebuildFlights?.();
  }, [aircraft]);

  useEffect(() => {
    dataVersionRef.current.sat += 1;
    sceneRefs.current.rebuildSatellites?.();
  }, [satellites]);

  useEffect(() => {
    dataVersionRef.current.wx += 1;
    sceneRefs.current.rebuildWeather?.();
  }, [weatherStations]);

  useEffect(() => {
    dataVersionRef.current.ev += 1;
    sceneRefs.current.rebuildEvents?.();
  }, [naturalEvents]);

  useEffect(() => {
    sceneRefs.current.rebuildLaunch?.();
  }, [nextLaunch]);

  useEffect(() => {
    if (cameraRequest && cameraRequest.id !== dataVersionRef.current.camId) {
      dataVersionRef.current.camId = cameraRequest.id;
      sceneRefs.current.applyCameraRequest?.(cameraRequest);
    }
  }, [cameraRequest]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      const probeCanvas = document.createElement('canvas');
      const gl = probeCanvas.getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
      alpha: false,
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0x010205, 1);

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    renderer.setSize(width, height);
    container.appendChild(renderer.domElement);

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const handleContextRestored = () => setContextLost(false);
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x010205);

    const camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 160);
    const initialDist = 4.25;
    latLonToVector3(20, -15, initialDist, camera.position);
    camera.lookAt(0, 0, 0);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = false;
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.rotateSpeed = 0.48;
    controls.zoomSpeed = 0.68;
    controls.minDistance = 1.48;
    controls.maxDistance = 8.0;
    controls.target.set(0, 0, 0);

    const sunDirInit = getSunDirectionVector(new Date());
    const keyLight = new THREE.DirectionalLight(0xfff8ee, 2.4);
    keyLight.position.copy(sunDirInit).multiplyScalar(12);
    scene.add(keyLight);
    scene.add(new THREE.HemisphereLight(0x88c2ff, 0x050814, 0.55));

    // Load 100% local, bundled real NASA satellite imagery (zero external runtime requests)
    const loader = new THREE.TextureLoader();
    const maxAniso = renderer.capabilities.getMaxAnisotropy();

    const configureTex = (tex: THREE.Texture, isSrgb: boolean) => {
      tex.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.anisotropy = isSoftwareGl ? 1 : maxAniso;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      return tex;
    };

    const dayMap = configureTex(loader.load(earthDayUrl), true);
    const nightMap = configureTex(loader.load(earthNightUrl), true);
    const waterMap = configureTex(loader.load(earthWaterUrl), false);
    const normalMap = configureTex(loader.load(earthNormalUrl), false);
    const cloudMap = configureTex(loader.load(earthCloudsUrl), false);
    const glowSprite = createGlowSpriteTexture();

    // Crisp natural deep-space starfield (zero holographic clutter)
    const stars = createStarfield();
    scene.add(stars);

    // Active broadcast target-lock surface reticle & beam
    const targetLock = buildTargetLockGroup(glowSprite);
    scene.add(targetLock.group);

    // ISS projected horizon footprint ring on Earth surface
    const issFootprint = buildIssFootprintRing();
    scene.add(issFootprint);

    // Ultra-high-detail Earth Sphere with real NASA 4K textures & physical shader
    const earthGeo = new THREE.SphereGeometry(EARTH_RADIUS, 128, 96);
    const earthMat = new THREE.ShaderMaterial({
      uniforms: {
        uDayMap: { value: dayMap },
        uNightMap: { value: nightMap },
        uWaterMap: { value: waterMap },
        uNormalMap: { value: normalMap },
        uCloudMap: { value: cloudMap },
        uCloudOffsetU: { value: 0.0 },
        uCloudsEnabled: { value: 1.0 },
        uSunDir: { value: sunDirInit.clone() },
        uTerminatorEnabled: { value: 1.0 },
        uAtmosphereEnabled: { value: 1.0 },
      },
      vertexShader: EARTH_VERTEX_SHADER,
      fragmentShader: EARTH_FRAGMENT_SHADER,
    });
    const earthMesh = new THREE.Mesh(earthGeo, earthMat);
    scene.add(earthMesh);

    // Realistic satellite cloud layer floating organically above surface
    const cloudGeo = new THREE.SphereGeometry(EARTH_RADIUS * 1.0085, 96, 64);
    const cloudMat = new THREE.ShaderMaterial({
      uniforms: {
        uCloudMap: { value: cloudMap },
        uSunDir: { value: sunDirInit.clone() },
        uTerminatorEnabled: { value: 1.0 },
      },
      vertexShader: CLOUD_VERTEX_SHADER,
      fragmentShader: CLOUD_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
    });
    const cloudMesh = new THREE.Mesh(cloudGeo, cloudMat);
    cloudMesh.renderOrder = 2;
    scene.add(cloudMesh);

    // Dual-layer real ISS atmospheric glow:
    // 1. Tight razor-crisp horizon limb shell
    const innerAtmoGeo = new THREE.SphereGeometry(EARTH_RADIUS * 1.048, 72, 54);
    const innerAtmoMat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: sunDirInit.clone() },
        uTerminatorEnabled: { value: 1.0 },
        uIntensity: { value: 1.05 },
        uPower: { value: 4.4 },
        uEdgeBias: { value: 0.62 },
      },
      vertexShader: ATMOSPHERE_VERTEX_SHADER,
      fragmentShader: ATMOSPHERE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
    });
    const innerAtmoMesh = new THREE.Mesh(innerAtmoGeo, innerAtmoMat);
    innerAtmoMesh.renderOrder = 3;
    scene.add(innerAtmoMesh);

    // 2. Soft wide orbital corona halo fading gently into deep space
    const outerAtmoGeo = new THREE.SphereGeometry(EARTH_RADIUS * 1.135, 72, 54);
    const outerAtmoMat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: sunDirInit.clone() },
        uTerminatorEnabled: { value: 1.0 },
        uIntensity: { value: 0.56 },
        uPower: { value: 3.1 },
        uEdgeBias: { value: 0.72 },
      },
      vertexShader: ATMOSPHERE_VERTEX_SHADER,
      fragmentShader: ATMOSPHERE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
    });
    const outerAtmoMesh = new THREE.Mesh(outerAtmoGeo, outerAtmoMat);
    outerAtmoMesh.renderOrder = 4;
    scene.add(outerAtmoMesh);

    // Real-data-driven Aurora Borealis & Australis shell
    const auroraGeo = new THREE.SphereGeometry(EARTH_RADIUS * 1.028, 72, 48);
    const auroraMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uKp: { value: propsRef.current.kpIndex ?? 0 },
        uEnabled: { value: 1.0 },
      },
      vertexShader: AURORA_VERTEX_SHADER,
      fragmentShader: AURORA_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
    });
    const auroraMesh = new THREE.Mesh(auroraGeo, auroraMat);
    auroraMesh.renderOrder = 5;
    scene.add(auroraMesh);

    // Live data overlay groups
    const earthquakesGroup = new THREE.Group();
    const flightsGroup = new THREE.Group();
    const satellitesGroup = new THREE.Group();
    const orbitsGroup = new THREE.Group();
    const weatherGroup = new THREE.Group();
    const eventsGroup = new THREE.Group();
    const launchGroup = new THREE.Group();
    scene.add(
      earthquakesGroup,
      flightsGroup,
      orbitsGroup,
      satellitesGroup,
      weatherGroup,
      eventsGroup,
      launchGroup
    );

    const pickTargets: THREE.Object3D[] = [];
    const registerPick = (obj: THREE.Object3D, entity: SelectedEntity) => {
      obj.userData.entity = entity;
      pickTargets.push(obj);
    };

    const clearGroup = (group: THREE.Group, filterOut?: Set<THREE.Object3D>) => {
      for (let i = group.children.length - 1; i >= 0; i--) {
        const child = group.children[i];
        child.traverse((node) => {
          if (filterOut?.has(node)) return;
          if ((node as THREE.Mesh).geometry && !node.userData.sharedGeometry) {
            (node as THREE.Mesh).geometry.dispose();
          }
          const mat = (node as THREE.Mesh).material;
          if (mat && !node.userData.sharedMaterial) {
            if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
            else mat.dispose();
          }
        });
        group.remove(child);
      }
      for (let i = pickTargets.length - 1; i >= 0; i--) {
        let p: THREE.Object3D | null = pickTargets[i];
        let inGroup = false;
        while (p) {
          if (p === group) {
            inGroup = true;
            break;
          }
          p = p.parent;
        }
        if (inGroup) pickTargets.splice(i, 1);
      }
    };

    const aircraftGeo = buildAircraftGeometry();
    const sharedUnitSphere = new THREE.SphereGeometry(1, 10, 10);
    const sharedRingGeo = new THREE.RingGeometry(0.78, 1.0, 28);
    const sharedDiamondGeo = new THREE.OctahedronGeometry(1, 0);

    const quakeRings: Array<{
      mesh: THREE.Mesh;
      baseScale: number;
      phase: number;
      mat: THREE.MeshBasicMaterial;
    }> = [];

    const rebuildQuakes = () => {
      clearGroup(earthquakesGroup);
      quakeRings.length = 0;

      const list = propsRef.current.earthquakes;
      for (let i = 0; i < list.length; i++) {
        const eq = list[i];
        const mag = eq.magnitude;
        const hex = quakeColor(mag);
        const pos = latLonToVector3(eq.lat, eq.lon, EARTH_RADIUS + 0.0045);
        const normal = _v2.copy(pos).normalize();

        const dotMat = new THREE.SpriteMaterial({
          map: glowSprite,
          color: hex,
          transparent: true,
          opacity: 0.92,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const dot = new THREE.Sprite(dotMat);
        dot.position.copy(pos);
        const dotSize = 0.017 + Math.max(0, mag - 1.5) * 0.009;
        dot.scale.set(dotSize, dotSize, 1);
        earthquakesGroup.add(dot);

        const hitMat = new THREE.MeshBasicMaterial({ visible: false });
        const hit = new THREE.Mesh(sharedUnitSphere, hitMat);
        hit.userData.sharedGeometry = true;
        hit.position.copy(pos);
        hit.scale.setScalar(Math.max(0.022, dotSize * 0.65));
        registerPick(hit, { kind: 'earthquake', data: eq });
        earthquakesGroup.add(hit);

        if (mag >= 3.2) {
          const ringMat = new THREE.MeshBasicMaterial({
            color: hex,
            transparent: true,
            opacity: 0.68,
            side: THREE.DoubleSide,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          });
          const ring = new THREE.Mesh(sharedRingGeo, ringMat);
          ring.userData.sharedGeometry = true;
          ring.position.copy(pos).multiplyScalar(1.001);
          ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
          const baseScale = 0.018 + (mag - 2.8) * 0.012;
          ring.scale.setScalar(baseScale);
          earthquakesGroup.add(ring);
          quakeRings.push({ mesh: ring, baseScale, phase: i * 0.45, mat: ringMat });
        }

        if (mag >= 4.5) {
          const h = 0.032 + (mag - 4.0) * 0.038;
          const pts = [pos.clone(), pos.clone().normalize().multiplyScalar(EARTH_RADIUS + h)];
          earthquakesGroup.add(
            new THREE.Line(
              new THREE.BufferGeometry().setFromPoints(pts),
              new THREE.LineBasicMaterial({ color: hex, transparent: true, opacity: 0.78 })
            )
          );
        }
      }
    };

    let flightInstancedMesh: THREE.InstancedMesh | null = null;
    let currentAircraftList: AircraftRecord[] = [];

    const rebuildFlights = () => {
      clearGroup(flightsGroup);
      flightInstancedMesh = null;
      const list = propsRef.current.aircraft;
      currentAircraftList = list;
      if (list.length === 0) return;

      const mat = new THREE.MeshBasicMaterial({
        color: 0xfde68a,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
      });
      const inst = new THREE.InstancedMesh(aircraftGeo, mat, list.length);
      inst.userData.sharedGeometry = true;
      inst.frustumCulled = false;

      const linePositions = new Float32Array(list.length * 2 * 3);
      const lineColors = new Float32Array(list.length * 2 * 3);
      const headColor = new THREE.Color(0xfbbf24);
      const tailColor = new THREE.Color(0x0ea5e9);

      for (let i = 0; i < list.length; i++) {
        const ac = list[i];
        const altNorm = Math.min(ac.altitudeM / 13000, 1);
        const r = EARTH_RADIUS + 0.015 + altNorm * 0.011;
        const pos = latLonToVector3(ac.lat, ac.lon, r, _v1);

        orientTangent(pos, ac.headingDeg, _quat);
        const s = 0.65 + altNorm * 0.3;
        _scale.set(s, s, s);
        _mat4.compose(pos, _quat, _scale);
        inst.setMatrixAt(i, _mat4);

        const distKm = Math.max(110, Math.min(460, ac.velocityMs * 1.35));
        const dest = destinationPoint(ac.lat, ac.lon, ac.headingDeg, distKm);
        const endPos = latLonToVector3(dest.lat, dest.lon, r, _v2);

        const base = i * 6;
        linePositions[base] = pos.x;
        linePositions[base + 1] = pos.y;
        linePositions[base + 2] = pos.z;
        linePositions[base + 3] = endPos.x;
        linePositions[base + 4] = endPos.y;
        linePositions[base + 5] = endPos.z;

        lineColors[base] = headColor.r;
        lineColors[base + 1] = headColor.g;
        lineColors[base + 2] = headColor.b;
        lineColors[base + 3] = tailColor.r * 0.3;
        lineColors[base + 4] = tailColor.g * 0.3;
        lineColors[base + 5] = tailColor.b * 0.3;

        _color.setHSL(0.11 - altNorm * 0.02, 0.9, 0.68 + altNorm * 0.1);
        inst.setColorAt(i, _color);
      }

      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.computeBoundingSphere();
      flightInstancedMesh = inst;
      flightsGroup.add(inst);

      const lineGeo = new THREE.BufferGeometry();
      lineGeo.setAttribute('position', new THREE.BufferAttribute(linePositions, 3));
      lineGeo.setAttribute('color', new THREE.BufferAttribute(lineColors, 3));
      flightsGroup.add(
        new THREE.LineSegments(
          lineGeo,
          new THREE.LineBasicMaterial({
            vertexColors: true,
            transparent: true,
            opacity: 0.35,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })
        )
      );
    };

    let compiledSats: CompiledSatellite[] = [];
    const satNodes: Array<{
      entry: CompiledSatellite;
      obj: THREE.Object3D;
      hit: THREE.Mesh;
      lastPos: SatelliteLivePosition | null;
    }> = [];
    const issGroup = buildIssGroup(glowSprite);
    let issWorldPos = new THREE.Vector3();
    let hasIssPos = false;

    const rebuildSatellites = () => {
      clearGroup(orbitsGroup);
      for (let i = satellitesGroup.children.length - 1; i >= 0; i--) {
        const ch = satellitesGroup.children[i];
        if (ch === issGroup) continue;
        ch.traverse((node) => {
          if ((node as THREE.Mesh).geometry && !node.userData.sharedGeometry) {
            (node as THREE.Mesh).geometry.dispose();
          }
          const m = (node as THREE.Mesh).material;
          if (m && !node.userData.sharedMaterial) {
            if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
            else m.dispose();
          }
        });
        satellitesGroup.remove(ch);
      }
      for (let i = pickTargets.length - 1; i >= 0; i--) {
        if (pickTargets[i].userData.entity?.kind === 'satellite') pickTargets.splice(i, 1);
      }
      satNodes.length = 0;
      hasIssPos = false;

      compiledSats = compileSatellites(propsRef.current.satellites);
      propsRef.current.onSatCountUpdate?.(compiledSats.length);

      const now = new Date();
      let orbitTracksDrawn = 0;

      for (const entry of compiledSats) {
        const isIss = entry.tle.noradId === '25544';
        const colorHex = isIss
          ? 0x38bdf8
          : entry.tle.category === 'station'
          ? 0x7dd3fc
          : entry.tle.category === 'weather'
          ? 0x34d399
          : entry.tle.category === 'science'
          ? 0xc084fc
          : 0x94a3b8;

        let visualObj: THREE.Object3D;
        if (isIss) {
          if (!issGroup.parent) satellitesGroup.add(issGroup);
          visualObj = issGroup;
        } else {
          const sp = new THREE.Sprite(
            new THREE.SpriteMaterial({
              map: glowSprite,
              color: colorHex,
              transparent: true,
              opacity: 0.85,
              blending: THREE.AdditiveBlending,
              depthWrite: false,
            })
          );
          sp.scale.set(0.025, 0.025, 1);
          satellitesGroup.add(sp);
          visualObj = sp;
        }

        const hit = new THREE.Mesh(
          sharedUnitSphere,
          new THREE.MeshBasicMaterial({ visible: false })
        );
        hit.userData.sharedGeometry = true;
        hit.scale.setScalar(isIss ? 0.055 : 0.025);
        satellitesGroup.add(hit);

        const pos = propagateSatellite(entry, now);
        if (pos) {
          const r = satelliteAltToSceneRadius(pos.altitudeKm);
          latLonToVector3(pos.lat, pos.lon, r, visualObj.position);
          hit.position.copy(visualObj.position);
          if (isIss) {
            issWorldPos.copy(visualObj.position);
            hasIssPos = true;
            propsRef.current.onIssUpdate?.(pos);
          }
          registerPick(hit, { kind: 'satellite', data: pos });
        }

        satNodes.push({ entry, obj: visualObj, hit, lastPos: pos });

        if (isIss || (orbitTracksDrawn < 8 && entry.tle.category !== 'visual')) {
          const track = computeOrbitTrack(entry, now, isIss ? 95 : 102, 128);
          if (track.length > 2) {
            const pts = track.map((p) =>
              latLonToVector3(p.lat, p.lon, satelliteAltToSceneRadius(p.altitudeKm))
            );
            orbitsGroup.add(
              new THREE.Line(
                new THREE.BufferGeometry().setFromPoints(pts),
                new THREE.LineBasicMaterial({
                  color: isIss ? 0x38bdf8 : colorHex,
                  transparent: true,
                  opacity: isIss ? 0.65 : 0.18,
                  blending: THREE.AdditiveBlending,
                  depthWrite: false,
                })
              )
            );
            if (!isIss) orbitTracksDrawn += 1;
          }
        }
      }
    };

    const rebuildWeather = () => {
      clearGroup(weatherGroup);
      for (const st of propsRef.current.weatherStations) {
        const col = weatherTempColor(st.temperatureC);
        const pos = latLonToVector3(st.lat, st.lon, EARTH_RADIUS + 0.013);
        const sp = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: glowSprite,
            color: col,
            transparent: true,
            opacity: 0.78,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })
        );
        sp.position.copy(pos);
        sp.scale.set(0.028, 0.028, 1);
        weatherGroup.add(sp);

        const stemGeo = new THREE.BufferGeometry().setFromPoints([
          latLonToVector3(st.lat, st.lon, EARTH_RADIUS + 0.001),
          pos.clone(),
        ]);
        weatherGroup.add(
          new THREE.Line(
            stemGeo,
            new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.36 })
          )
        );

        const hit = new THREE.Mesh(
          sharedUnitSphere,
          new THREE.MeshBasicMaterial({ visible: false })
        );
        hit.userData.sharedGeometry = true;
        hit.position.copy(pos);
        hit.scale.setScalar(0.026);
        registerPick(hit, { kind: 'weather', data: st });
        weatherGroup.add(hit);
      }
    };

    const rebuildEvents = () => {
      clearGroup(eventsGroup);
      for (const ev of propsRef.current.naturalEvents) {
        const cat = ev.category.toLowerCase();
        const col = cat.includes('volcan')
          ? 0xf43f5e
          : cat.includes('fire')
          ? 0xf97316
          : cat.includes('storm')
          ? 0x2dd4bf
          : 0x60a5fa;

        const pos = latLonToVector3(ev.lat, ev.lon, EARTH_RADIUS + 0.019);
        const mesh = new THREE.Mesh(
          sharedDiamondGeo,
          new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.9 })
        );
        mesh.userData.sharedGeometry = true;
        mesh.position.copy(pos);
        mesh.scale.setScalar(0.009);
        mesh.lookAt(0, 0, 0);
        registerPick(mesh, { kind: 'event', data: ev });
        eventsGroup.add(mesh);

        const halo = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: glowSprite,
            color: col,
            transparent: true,
            opacity: 0.5,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })
        );
        halo.position.copy(pos);
        halo.scale.set(0.036, 0.036, 1);
        eventsGroup.add(halo);
      }
    };

    const rebuildLaunch = () => {
      clearGroup(launchGroup);
      const launch = propsRef.current.nextLaunch;
      if (!launch) return;
      const pos = latLonToVector3(launch.lat, launch.lon, EARTH_RADIUS + 0.022);
      const topPos = latLonToVector3(launch.lat, launch.lon, EARTH_RADIUS + 0.14);

      const beacon = new THREE.Mesh(
        sharedDiamondGeo,
        new THREE.MeshBasicMaterial({ color: 0xfb923c, transparent: true, opacity: 0.96 })
      );
      beacon.userData.sharedGeometry = true;
      beacon.position.copy(pos);
      beacon.scale.setScalar(0.014);
      beacon.lookAt(0, 0, 0);
      registerPick(beacon, { kind: 'launch', data: launch });
      launchGroup.add(beacon);

      const spireGeo = new THREE.BufferGeometry().setFromPoints([pos, topPos]);
      const spire = new THREE.Line(
        spireGeo,
        new THREE.LineBasicMaterial({
          color: 0xfdba74,
          transparent: true,
          opacity: 0.72,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      launchGroup.add(spire);

      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: glowSprite,
          color: 0xfb923c,
          transparent: true,
          opacity: 0.78,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      halo.position.copy(pos);
      halo.scale.set(0.06, 0.06, 1);
      launchGroup.add(halo);
    };

    rebuildQuakes();
    rebuildFlights();
    rebuildSatellites();
    rebuildWeather();
    rebuildEvents();
    rebuildLaunch();

    const camTransition = {
      targetPos: camera.position.clone(),
      active: false,
      followIss: false,
    };

    const applyCameraRequest = (req: CameraTargetRequest) => {
      if (req.followIss && hasIssPos) {
        camTransition.targetPos.copy(issWorldPos).normalize().multiplyScalar(req.distance);
        camTransition.active = true;
        camTransition.followIss = true;
        return;
      }
      latLonToVector3(req.lat, req.lon, req.distance, camTransition.targetPos);
      camTransition.active = true;
      camTransition.followIss = Boolean(req.followIss);
    };

    controls.addEventListener('start', () => {
      camTransition.active = false;
      camTransition.followIss = false;
      propsRef.current.onUserInteract?.();
    });

    sceneRefs.current = {
      rebuildQuakes,
      rebuildFlights,
      rebuildSatellites,
      rebuildWeather,
      rebuildEvents,
      rebuildLaunch,
      applyCameraRequest,
    };

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const handlePointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const l = propsRef.current.layers;
      const activeTargets = pickTargets.filter((t) => {
        const k = t.userData.entity?.kind;
        if (k === 'earthquake') return l.earthquakes;
        if (k === 'satellite') return l.satellites;
        if (k === 'weather' || k === 'event') return l.weather;
        return false;
      });

      const hits = raycaster.intersectObjects(activeTargets, false);
      if (hits.length > 0 && hits[0].object.userData.entity) {
        propsRef.current.onSelectEntity(hits[0].object.userData.entity as SelectedEntity);
        return;
      }

      if (l.flights && flightInstancedMesh && currentAircraftList.length > 0) {
        const acHits = raycaster.intersectObject(flightInstancedMesh, false);
        if (acHits.length > 0 && typeof acHits[0].instanceId === 'number') {
          const ac = currentAircraftList[acHits[0].instanceId];
          if (ac) {
            propsRef.current.onSelectEntity({ kind: 'flight', data: ac });
            return;
          }
        }
      }
      propsRef.current.onSelectEntity(null);
    };

    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    renderer.domElement.addEventListener('pointerup', handlePointerUp);

    let lastHoverCheck = 0;
    const handlePointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastHoverCheck < 90) return;
      lastHoverCheck = now;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const l = propsRef.current.layers;
      const activeTargets = pickTargets.filter((t) => {
        const k = t.userData.entity?.kind;
        if (k === 'earthquake') return l.earthquakes;
        if (k === 'satellite') return l.satellites;
        if (k === 'weather' || k === 'event') return l.weather;
        return false;
      });

      if (raycaster.intersectObjects(activeTargets, false).length > 0) {
        renderer.domElement.style.cursor = 'pointer';
        return;
      }
      if (l.flights && flightInstancedMesh && raycaster.intersectObject(flightInstancedMesh, false).length > 0) {
        renderer.domElement.style.cursor = 'pointer';
        return;
      }
      renderer.domElement.style.cursor = 'grab';
    };
    renderer.domElement.addEventListener('pointermove', handlePointerMove);

    const handleResize = () => {
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    let frameId = 0;
    let disposed = false;
    let lastTimeMs = performance.now();
    let lastSatPropMs = 0;
    let lastSunUpdateMs = 0;
    let lastIssCallbackMs = 0;
    let cloudOffsetRad = 0;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) frameId = window.setTimeout(poll, 6);
        else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 6);
    }

    const spherical = new THREE.Spherical();
    const targetSpherical = new THREE.Spherical();

    function tick() {
      if (disposed) return;
      const nowPerf = performance.now();
      const dt = Math.min(0.1, (nowPerf - lastTimeMs) / 1000);
      lastTimeMs = nowPerf;
      const elapsedSec = nowPerf / 1000;

      const { layers: l, autoRotate: shouldRotate, cinematicMode: isCine } = propsRef.current;

      earthquakesGroup.visible = l.earthquakes;
      flightsGroup.visible = l.flights;
      satellitesGroup.visible = l.satellites;
      orbitsGroup.visible = l.satellites && l.orbits;
      weatherGroup.visible = l.weather;
      eventsGroup.visible = l.weather;
      cloudMesh.visible = l.clouds;
      innerAtmoMesh.visible = l.atmosphere;
      outerAtmoMesh.visible = l.atmosphere;
      auroraMesh.visible = l.atmosphere;
      auroraMat.uniforms.uTime.value = nowPerf * 0.001;
      auroraMat.uniforms.uKp.value = propsRef.current.kpIndex ?? 0;

      const termFloat = l.terminator ? 1.0 : 0.0;
      const atmoFloat = l.atmosphere ? 1.0 : 0.0;
      earthMat.uniforms.uTerminatorEnabled.value = termFloat;
      earthMat.uniforms.uAtmosphereEnabled.value = atmoFloat;
      earthMat.uniforms.uCloudsEnabled.value = l.clouds ? 1.0 : 0.0;
      cloudMat.uniforms.uTerminatorEnabled.value = termFloat;
      innerAtmoMat.uniforms.uTerminatorEnabled.value = termFloat;
      outerAtmoMat.uniforms.uTerminatorEnabled.value = termFloat;

      if (nowPerf - lastSunUpdateMs > 15_000) {
        lastSunUpdateMs = nowPerf;
        const sunVec = getSunDirectionVector(new Date(), _v1);
        earthMat.uniforms.uSunDir.value.copy(sunVec);
        cloudMat.uniforms.uSunDir.value.copy(sunVec);
        innerAtmoMat.uniforms.uSunDir.value.copy(sunVec);
        outerAtmoMat.uniforms.uSunDir.value.copy(sunVec);
        keyLight.position.copy(sunVec).multiplyScalar(12);
      }

      // Gently drift real cloud cover eastwards & keep surface cloud shadows synced!
      cloudOffsetRad += dt * 0.0085;
      cloudMesh.rotation.y = cloudOffsetRad;
      earthMat.uniforms.uCloudOffsetU.value = cloudOffsetRad / (Math.PI * 2);

      if (satNodes.length > 0 && nowPerf - lastSatPropMs > 250) {
        lastSatPropMs = nowPerf;
        const nowDate = new Date();
        for (const node of satNodes) {
          const pos = propagateSatellite(node.entry, nowDate);
          if (!pos) continue;
          node.lastPos = pos;
          const r = satelliteAltToSceneRadius(pos.altitudeKm);
          latLonToVector3(pos.lat, pos.lon, r, node.obj.position);
          node.hit.position.copy(node.obj.position);
          node.hit.userData.entity = { kind: 'satellite', data: pos };
          if (node.entry.tle.noradId === '25544') {
            issWorldPos.copy(node.obj.position);
            hasIssPos = true;
            node.obj.lookAt(0, 0, 0);
            _v2.copy(issWorldPos).normalize();
            issFootprint.position.copy(_v2).multiplyScalar(EARTH_RADIUS + 0.0055);
            issFootprint.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), _v2);
            issFootprint.visible = l.satellites;
            if (nowPerf - lastIssCallbackMs > 1500) {
              lastIssCallbackMs = nowPerf;
              propsRef.current.onIssUpdate?.(pos);
            }
          }
        }
      } else if (!l.satellites) {
        issFootprint.visible = false;
      }

      const tf = propsRef.current.targetFocus;
      if (tf) {
        if (tf.followIss && hasIssPos) {
          _v2.copy(issWorldPos).normalize();
        } else {
          latLonToVector3(tf.lat, tf.lon, 1.0, _v2).normalize();
        }
        targetLock.group.position.copy(_v2).multiplyScalar(EARTH_RADIUS + 0.006);
        targetLock.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), _v2);
        targetLock.setColor(tf.color);
        targetLock.group.visible = true;
        targetLock.outerRing.rotation.z = elapsedSec * 0.85;
        targetLock.innerRing.scale.setScalar(0.94 + Math.sin(elapsedSec * 2.6) * 0.1);
        targetLock.halo.scale.setScalar(0.056 + Math.sin(elapsedSec * 3.0) * 0.01);
      } else {
        targetLock.group.visible = false;
      }

      for (let i = 0; i < quakeRings.length; i++) {
        const q = quakeRings[i];
        const t = (elapsedSec * 0.62 + q.phase) % 1;
        q.mesh.scale.setScalar(q.baseScale * (0.65 + t * 2.2));
        q.mat.opacity = (1 - t) * (1 - t) * 0.78;
      }

      if (hasIssPos) _dummy.position.copy(issWorldPos);

      if (camTransition.followIss && hasIssPos) {
        const dist = camTransition.targetPos.length();
        camTransition.targetPos.copy(issWorldPos).normalize().multiplyScalar(dist);
        camTransition.active = true;
      }

      if (camTransition.active) {
        spherical.setFromVector3(camera.position);
        targetSpherical.setFromVector3(camTransition.targetPos);

        let dTheta = targetSpherical.theta - spherical.theta;
        while (dTheta > Math.PI) dTheta -= Math.PI * 2;
        while (dTheta < -Math.PI) dTheta += Math.PI * 2;

        const dampRate = isCine ? 1.75 : 3.0;
        spherical.theta = THREE.MathUtils.damp(spherical.theta, spherical.theta + dTheta, dampRate, dt);
        spherical.phi = THREE.MathUtils.damp(spherical.phi, targetSpherical.phi, dampRate, dt);
        spherical.radius = THREE.MathUtils.damp(spherical.radius, targetSpherical.radius, dampRate, dt);
        camera.position.setFromSpherical(spherical);

        if (
          !camTransition.followIss &&
          Math.abs(dTheta) < 0.004 &&
          Math.abs(targetSpherical.phi - spherical.phi) < 0.004 &&
          Math.abs(targetSpherical.radius - spherical.radius) < 0.015
        ) {
          camTransition.active = false;
        }
      } else if (shouldRotate) {
        spherical.setFromVector3(camera.position);
        spherical.theta -= dt * (isCine ? 0.095 : 0.045);
        camera.position.setFromSpherical(spherical);
      }

      controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', handleResize);
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      renderer.domElement.removeEventListener('pointerup', handlePointerUp);
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
      controls.dispose();
      clearGroup(earthquakesGroup);
      clearGroup(flightsGroup);
      clearGroup(satellitesGroup);
      clearGroup(orbitsGroup);
      clearGroup(weatherGroup);
      clearGroup(eventsGroup);
      clearGroup(launchGroup);
      clearGroup(targetLock.group);
      issFootprint.geometry.dispose();
      (issFootprint.material as THREE.Material).dispose();
      aircraftGeo.dispose();
      sharedUnitSphere.dispose();
      sharedRingGeo.dispose();
      sharedDiamondGeo.dispose();
      earthGeo.dispose();
      earthMat.dispose();
      cloudGeo.dispose();
      cloudMat.dispose();
      innerAtmoGeo.dispose();
      innerAtmoMat.dispose();
      outerAtmoGeo.dispose();
      outerAtmoMat.dispose();
      auroraGeo.dispose();
      auroraMat.dispose();
      stars.geometry.dispose();
      (stars.material as THREE.Material).dispose();
      dayMap.dispose();
      nightMap.dispose();
      waterMap.dispose();
      normalMap.dispose();
      cloudMap.dispose();
      glowSprite.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  if (contextLost) {
    return (
      <div className="absolute inset-0 flex items-center justify-center bg-[#010205] text-slate-300">
        <div className="wt-panel rounded-xl px-6 py-4 text-center">
          <p className="font-display text-lg font-medium text-white">3D View Paused</p>
          <p className="mt-1 text-sm text-slate-400">
            Graphics context was interrupted. Waiting for restoration...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={mountRef}
      className="absolute inset-0 h-full w-full cursor-grab active:cursor-grabbing"
      aria-label="Interactive photorealistic Earth monitor"
    />
  );
}
