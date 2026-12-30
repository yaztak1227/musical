import {
  Color,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Vector2,
  WebGLRenderer,
} from "three";
import { HelixAttacks, helixBandCount as bandCount, readHelixBand } from "./helixAttacks";

type HelixColor = readonly [number, number, number];

export type HelixPalette = readonly HelixColor[];
export type HelixAudioBands = readonly number[] | Float32Array | Uint8Array;
export type HelixWebGLRenderFrame = {
  audioBands?: HelixAudioBands;
  audioFrequencyData: Uint8Array;
  isActive?: boolean;
  motionScale?: number;
  palette: HelixPalette;
  reducedMotion?: boolean;
  time: number;
};

type UpdateControlledUniform<T> = { value: T; needsUpdate?: boolean };

const historyFrameCount = 32;
const shaderColorCount = 8;
const captureIntervalMs = 58;
const activeRenderIntervalMs = 1000 / 30;
const reducedMotionRenderIntervalMs = 1000 / 18;
const idleRenderIntervalMs = 1000 / 15;
const maximumPixelRatio = 1.2;
const fallbackHelixColor: HelixColor = [99, 230, 255];

const vertexShader = `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    gl_Position = vec4(position, 1.0);
  }
`;

// Adapted from auroraWebgl. Each curtain follows one strand of the helix.
const fragmentShader = `
  precision highp float;

  varying vec2 vUv;
  uniform float uActivity;
  uniform bool uAttackActive;
  uniform float uHistoryPhase;
  uniform float uTransient;
  uniform float uBands[8];
  uniform vec2 uAttacks[8];
  uniform vec3 uColors[8];
  uniform float uHistory[256];
  uniform float uReducedMotion;
  uniform vec2 uResolution;
  uniform float uTime;


  const float TAU = 6.283185307179586;
  const float MAX_OUTPUT_ALPHA = 0.84;
  const float MAX_OUTPUT_CHANNEL = 0.88;

  float hash21(vec2 point) {
    point = fract(point * vec2(123.34, 456.21));
    point += dot(point, point + 45.32);
    return fract(point.x * point.y);
  }

  float valueNoise(vec2 point) {
    vec2 cell = floor(point);
    vec2 local = fract(point);
    local = local * local * (3.0 - 2.0 * local);
    float a = hash21(cell);
    float b = hash21(cell + vec2(1.0, 0.0));
    float c = hash21(cell + vec2(0.0, 1.0));
    float d = hash21(cell + vec2(1.0, 1.0));
    return mix(mix(a, b, local.x), mix(c, d, local.x), local.y);
  }

  float fbm(vec2 point) {
    float value = 0.0;
    float amplitude = 0.52;
    mat2 rotation = mat2(0.82, 0.57, -0.57, 0.82);
    for (int octave = 0; octave < 5; octave++) {
      value += amplitude * valueNoise(point);
      point = rotation * point * 2.03 + vec2(7.1, 3.7);
      amplitude *= 0.5;
    }
    return value;
  }

  float frequencyEnergy(float progress) {
    float position = clamp(progress, 0.0, 0.9999) * 7.0;
    if (position < 1.0) return mix(uBands[0], uBands[1], position);
    if (position < 2.0) return mix(uBands[1], uBands[2], position - 1.0);
    if (position < 3.0) return mix(uBands[2], uBands[3], position - 2.0);
    if (position < 4.0) return mix(uBands[3], uBands[4], position - 3.0);
    if (position < 5.0) return mix(uBands[4], uBands[5], position - 4.0);
    if (position < 6.0) return mix(uBands[5], uBands[6], position - 5.0);
    return mix(uBands[6], uBands[7], position - 6.0);
  }

  float historyFrequencyEnergy(int rowIndex, float progress) {
    float position = clamp(progress, 0.0, 0.9999) * 7.0;
    int firstBand = int(floor(position));
    int secondBand = min(7, firstBand + 1);
    int rowOffset = rowIndex * 8;
    return mix(
      uHistory[rowOffset + firstBand],
      uHistory[rowOffset + secondBand],
      fract(position)
    );
  }

  vec3 auroraColor(float progress) {
    float normalizedProgress = clamp(progress, 0.0, 0.9999);
    float position;
    if (normalizedProgress < 0.32) {
      position = normalizedProgress / 0.32 * 2.0;
    } else if (normalizedProgress < 0.55) {
      position = 2.0 + (normalizedProgress - 0.32) / 0.23 * 2.0;
    } else if (normalizedProgress < 0.75) {
      position = 4.0 + (normalizedProgress - 0.55) / 0.2 * 1.5;
    } else {
      position = 5.5 + (normalizedProgress - 0.75) / 0.25 * 1.5;
    }
    if (position < 1.0) return mix(uColors[0], uColors[1], smoothstep(0.0, 1.0, position));
    if (position < 2.0) return mix(uColors[1], uColors[2], smoothstep(0.0, 1.0, position - 1.0));
    if (position < 3.0) return mix(uColors[2], uColors[3], smoothstep(0.0, 1.0, position - 2.0));
    if (position < 4.0) return mix(uColors[3], uColors[4], smoothstep(0.0, 1.0, position - 3.0));
    if (position < 5.0) return mix(uColors[4], uColors[5], smoothstep(0.0, 1.0, position - 4.0));
    if (position < 6.0) return mix(uColors[5], uColors[6], smoothstep(0.0, 1.0, position - 5.0));
    return mix(uColors[6], uColors[7], smoothstep(0.0, 1.0, position - 6.0));
  }

  // Each history sample travels from the bottom of the helix to the top.
  // Interpolate both energy and positive changes, keeping each band's origin.
  vec2 bandHistory(float row, float band) {
    int base = int(floor(row));
    float a = historyFrequencyEnergy(max(0, base - 1), band);
    float b = historyFrequencyEnergy(base, band);
    float c = historyFrequencyEnergy(min(31, base + 1), band);
    return mix(vec2(b, max(0.0, b - a)), vec2(c, max(0.0, c - b)), fract(row));
  }

  float wavefront(float row, float origin) {
    float envelope = 1.0 - smoothstep(0.46, 0.65, abs(origin - 0.5));
    if (envelope == 0.0) return 0.0;
    float onset = bandHistory(row, origin).y;
    float cell = abs(fract(origin * 7.0 + 0.5) - 0.5);
    return envelope * smoothstep(0.012, 0.20, onset) * (0.32 + exp(-cell * cell * 58.0));
  }

  float attackLight(int band, float along, float outward, float side) {
    vec2 attack = uAttacks[band];
    if (attack.x == 0.0) return 0.0;

    // Low notes launch lower on the silhouette. The two sides splay differently.
    float seed = hash21(vec2(float(band) + 6.1, side + 2.7));
    float root = 0.86 - float(band) * 0.101 + (seed - 0.5) * 0.014;
    float age = attack.y;
    float impact = sqrt(attack.x);
    float reach = (0.13 + impact * 0.59) * mix(0.87, 1.13, seed)
      * (1.0 - pow(1.0 - age, 2.6));
    if (outward > reach || outward < -0.012) return 0.0;

    float distance = max(0.0, outward);
    float progress = distance / max(0.012, reach);
    float curve = root - distance * (0.09 + seed * 0.069)
      + sin(distance * 12.0 - age * 5.0 + seed * 7.0) * distance * 0.022;
    float fan = (along - curve) / (0.010 + distance * 0.042);
    float envelope = 1.0 - smoothstep(0.40, 1.0, abs(fan));
    float threads = pow(0.5 + 0.5 * sin(fan * 14.0 + seed * 9.0 + distance * 9.0), 8.0);
    float crestDistance = (progress - 0.79) * 4.8;
    float crest = exp(-crestDistance * crestDistance);
    float tail = (0.29 + 0.55 * crest) * (1.0 - smoothstep(0.85, 1.0, progress));
    float gain = smoothstep(0.018, 0.18, attack.x) * impact * 1.15;
    return envelope * (0.10 + threads * 0.9) * tail * gain
      * pow(1.0 - age, 1.37) * smoothstep(-0.012, 0.013, outward);
  }

  void main() {
    vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
    float aspect = uResolution.x / max(1.0, uResolution.y);
    // updateVisualTime already slows the clock for reduced motion.
    float motion = uTime * 0.16;
    // A single upright helix, sized relative to the shorter screen axis.
    float along = uv.y;
    float width = min(1.12, 0.84 / aspect);
    float localX = (uv.x - 0.5) / width;
    float edge = 1.0 - smoothstep(0.65, 1.15, abs(localX));
    if (edge == 0.0) {
      gl_FragColor = vec4(0.0);
      return;
    }

    float movement = 1.0 - uReducedMotion * 0.8;
    float age = 1.0 - along;
    float row = clamp(along * 31.0 + uHistoryPhase, 0.0, 31.0);
    float bass = frequencyEnergy(0.08);
    float bassPulse = bandHistory(row, 0.08).y;
    float density = min(mix(350.0, 250.0, uReducedMotion), uResolution.y * 0.62);
    float broadNoise = fbm(vec2(along * 3.4, motion * 0.35));
    float tailNoise = fbm(vec2(along * 18.0 - motion * 0.16, 4.7));
    float center = sin(along * 5.7 + motion * 0.7) * 0.035 + (broadNoise - 0.5) * 0.064;
    float phase = along * TAU * 2.48 + motion * 1.8
      + sin(along * 6.8 + motion * 0.46) * 0.32;
    float radius = 0.242 + (broadNoise - 0.5) * 0.032
      + movement * (bass * 0.043 + min(0.018, bassPulse * 0.06) + uTransient * 0.02);
    float offset = sin(phase) * radius;
    float separation = abs(offset);
    float across = abs(localX - center);
    float bridge = 1.0 - smoothstep(separation - 0.012, separation + 0.012, across);
    float span = smoothstep(0.012, 0.064, separation);
    float paletteX = 0.462 + localX * 1.03 + (broadNoise - 0.5) * 0.12;
    float frequency = clamp(0.5 + (localX - center) / (2.0 * radius), 0.0, 1.0);
    float energy = frequencyEnergy(frequency) * 0.72 + uActivity * 0.28;
    vec2 history = bandHistory(row, frequency);
    float reactiveEnergy = smoothstep(0.045, 0.55, energy);
    float signal = smoothstep(0.018, 0.62, history.x * 0.68 + energy * 0.32);
    float rise = history.y * movement;

    // The two halves of the helix share Aurora's folds, fine hairs and uneven
    // tails. Each side has its own delayed, fainter curtain behind the ridge.
    vec3 accumulated = vec3(0.0);
    float accumulatedAlpha = 0.0;
    float strandLight = 0.0;
    for (int layer = 0; layer < 4; layer++) {
      float side = mod(float(layer), 2.0) * 2.0 - 1.0;
      float depth = step(2.0, float(layer));
      float layerPhase = float(layer) * 1.713;
      float facing = 0.5 + side * cos(phase) * 0.5;
      float ridge = center + side * offset
        + (1.0 - depth) * (0.024 + sin(along * 11.8 - motion * 0.42 + layerPhase) * 0.018);
      float ridgeDistance = abs(localX - ridge);
      float foldNoise = fbm(vec2(along * 10.0 + layerPhase, ridgeDistance * 3.2 - motion * 0.48));
      float reach = 0.31 + reactiveEnergy * 0.35 + min(0.24, rise * 1.3) + (tailNoise - 0.5) * 0.25
        + sin(along * 9.0 + layerPhase) * 0.065;
      float veilStrength = (0.43 + 0.34 * bridge) * (0.56 + 0.44 * smoothstep(0.0, 0.20, separation));
      float body = veilStrength * (1.0 - smoothstep(reach * 0.46, reach, ridgeDistance + (foldNoise - 0.5) * 0.11));

      float warpedY = along + (foldNoise - 0.5) * (0.017 + energy * 0.012)
        + sin(ridgeDistance * 8.0 + layerPhase) * 0.004;
      float finePhase = warpedY * density
        + fbm(vec2(along * 28.0, motion * 0.42 + layerPhase)) * 15.0 + ridgeDistance * 7.0;
      float fineFilaments = pow(0.5 + 0.5 * sin(finePhase), 11.0);
      float hairFilaments = pow(0.5 + 0.5 * sin(finePhase * 1.91 + layerPhase * 2.7), 18.0);
      float mediumFolds = pow(0.5 + 0.5 * sin(warpedY * 104.0 - motion + layerPhase), 4.8);
      float filamentEnvelope = 0.16 + 0.84 * fbm(vec2(along * 7.4 + layerPhase, ridgeDistance * 1.9 - motion * 0.14));
      float strandCell = floor(warpedY * density * 0.41);
      float strandReach = reach * (0.4 + hash21(vec2(strandCell, layerPhase * 19.0)) * 0.78);
      float strandBottomMask = 1.0 - smoothstep(strandReach * 0.58, strandReach, ridgeDistance + (foldNoise - 0.5) * 0.14);
      float silk = fineFilaments * 1.22 * filamentEnvelope + hairFilaments * 0.88 + mediumFolds * 0.14;
      float wisps = veilStrength * strandBottomMask * silk * (0.48 + signal * 1.04 + rise * 0.75)
        + body * mediumFolds * (0.018 + signal * 0.12);
      float diffuseCurtain = body * (0.12 + signal * 0.1) * (0.55 + foldNoise * 0.45);

      float ridgeCore = exp(-ridgeDistance * 112.0);
      float shimmer = 0.5 + 0.5 * sin((localX - ridge) * 278.0 + foldNoise * 3.0);
      ridgeCore += exp(-ridgeDistance * 47.0) * pow(shimmer, 4.0) * 0.33;
      float ridgeHalo = exp(-ridgeDistance * 25.0);
      float curtainHalo = exp(-ridgeDistance * 4.6)
        * (1.0 - smoothstep(reach * 0.68, reach + 0.19, ridgeDistance))
        * smoothstep(-0.075, 0.015, ridgeDistance);
      float layerFade = mix(0.17, 0.47, depth) * (0.55 + 0.68 * facing);
      float ridgeStrength = (1.18 + signal * 0.8) * (0.12 + depth * 0.88);
      strandLight += ridgeCore * ridgeStrength * layerFade;
      float intensity = (wisps + diffuseCurtain) * layerFade;
      intensity += curtainHalo * (0.052 + signal * 0.054) * layerFade;
      intensity += ridgeHalo * (0.18 + signal * 0.14) * layerFade;
      intensity *= 0.82 + 0.18 * sin(along * aspect * 8.0 + layerPhase);

      float curtainProgress = clamp(ridgeDistance / reach, 0.0, 1.0);
      float palettePosition = paletteX + (foldNoise - 0.5) * 0.055 + depth * 0.018;
      vec3 ridgeColor = auroraColor(palettePosition - 0.025);
      vec3 tailColor = auroraColor(palettePosition + 0.11 + broadNoise * 0.035);
      vec3 color = mix(ridgeColor, tailColor, smoothstep(0.08, 0.94, curtainProgress) * 0.62);
      float whiteCore = ridgeCore * 0.045 + hairFilaments * signal * 0.009;
      color = mix(color, vec3(0.88, 0.98, 1.0), whiteCore);
      color *= mix(1.04, 0.58, smoothstep(0.18, 1.0, curtainProgress));
      accumulated += color * intensity * 1.22;
      accumulatedAlpha += intensity * 0.7;
    }

    // Slightly bowed, regularly spaced folds tie the two curtains together.
    float link = along * 31.0 + uHistoryPhase
      + (localX - center) * cos(phase) * 0.78;
    float linkDistance = abs(fract(link + 0.5) - 0.5);
    float linkLight = exp(-linkDistance * 13.0) + exp(-linkDistance * 4.5) * 0.3;
    float linkIntensity = bridge * span * linkLight * (0.12 + history.x * 0.33 + min(0.62, history.y * 3.0) * movement);
    accumulated += auroraColor(paletteX) * linkIntensity;
    accumulatedAlpha += linkIntensity * 0.7;

    // Integrate the broad light around both curtains analytically, in the
    // same pass as the fine strands. Keep a soft pool of light at crossings.
    float glowX = (localX - center) / (0.26 + 0.15 * reactiveEnergy);
    float glow = exp(-glowX * glowX) * (0.1 + reactiveEnergy * 0.10)
      * (0.64 + broadNoise * 0.72);
    accumulated += auroraColor(paletteX + 0.04) * glow;
    accumulatedAlpha += glow * 0.76;

    // Invert the path from each rising rung to the two expanding wavefronts.
    float travel = age * 0.73;
    float left = wavefront(row, 0.5 + (localX - center + travel) / (2.0 * radius));
    float right = wavefront(row, 0.5 + (localX - center - travel) / (2.0 * radius));
    float wave = (left + right) * (0.12 + 0.9 * exp(-linkDistance * 9.0))
      * (1.0 - age * 0.86) * movement;
    vec3 waveColor = auroraColor(0.5 + (localX - center) * 0.62);
    accumulated += waveColor * wave;
    accumulatedAlpha += wave * 0.7;

    // The attack travels with its own clock, while its trail stays attached
    // to the outside of the turning helix. Only nearby launch rows can reach here.
    if (uAttackActive && across > separation - 0.012) {
      int nearestBand = int(clamp(floor((0.86 - along) / 0.101 + 0.5), 0.0, 7.0));
      float side = sign(localX - center);
      float outward = across - separation;
      float burst = attackLight(nearestBand, along, outward, side);
      if (nearestBand > 0) burst += attackLight(nearestBand - 1, along, outward, side);
      if (nearestBand > 1) burst += attackLight(nearestBand - 2, along, outward, side);
      accumulated += auroraColor(paletteX + side * 0.036) * burst;
      accumulatedAlpha += burst * 0.72;
    }

    // Stable particle cells drift up and out, lighting up on treble attacks.
    vec2 grid = vec2((abs(localX) - motion * 0.17) * width * aspect, along + motion * 0.053) * 38.0;
    vec2 cell = floor(grid);
    cell.x += step(0.0, localX) * 53.0;
    float seed = hash21(cell);
    vec2 jitter = vec2(hash21(cell + 13.7), hash21(cell + 4.2)) - 0.5;
    vec2 delta = fract(grid) - 0.5 - jitter * 0.7;
    float sparkle = exp(-dot(delta, delta) * 56.0)
      + exp(-abs(delta.y) * 60.0 - abs(delta.x) * 7.0) * uTransient;
    vec2 high = bandHistory(row, 0.62 + hash21(cell + 7.1) * 0.38);
    float particles = sparkle * smoothstep(0.6, 0.92, seed)
      * (0.18 + high.x * 0.45 + high.y * 2.6 + uTransient * 0.58)
      * (1.0 - smoothstep(0.26, 1.0, across)) * movement;
    accumulated += waveColor * particles;
    accumulatedAlpha += particles * 0.76;

    float fade = edge * (1.0 - smoothstep(0.80, 1.18, along));
    // Leave headroom around the backbone even when all eight bands peak.
    float relief = exp(-abs(across - separation) * 31.0);
    float curtainGain = (1.0 - 0.32 * relief) * (1.0 - 0.16 * uActivity);
    accumulated = vec3(1.0) - exp(-accumulated * (1.65 * fade * curtainGain));
    // The full-screen pass writes directly to the canvas, without Aurora's OutputPass.
    accumulated = sqrt(accumulated);
    const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
    // Expose the fine curtain and the luminous backbone separately so
    // sustained loud passages still show the full outline at each crossing.
    float core = 1.0 - exp(-strandLight * fade * 3.0);
    accumulated = mix(accumulated, mix(auroraColor(paletteX), vec3(1.0), 0.59), core * 0.97);
    float luminance = dot(accumulated, luma);
    accumulated = mix(vec3(luminance), accumulated, 1.28);
    float peak = max(max(accumulated.r, accumulated.g), accumulated.b);
    // Roll off bright crossings uniformly across RGB to preserve their hue.
    float highlightCompression = smoothstep(0.68, 0.96, luminance);
    float limit = mix(MAX_OUTPUT_CHANNEL, 0.79, highlightCompression);
    limit = min(limit, 0.77 + 0.11 * core);
    accumulated *= min(1.0, limit / max(0.001, peak));
    float veilAlpha = accumulatedAlpha * fade * 0.43 + peak * 0.35;
    float alpha = min(MAX_OUTPUT_ALPHA, min(0.70, veilAlpha) * curtainGain + core * 0.80);
    gl_FragColor = vec4(clamp(accumulated, 0.0, MAX_OUTPUT_CHANNEL), alpha);
  }
`;

function paletteColor(palette: HelixPalette, index: number): HelixColor {
  if (palette.length === 0) return fallbackHelixColor;
  return palette[Math.max(0, Math.min(palette.length - 1, index))] ?? fallbackHelixColor;
}

function normalizeAudioBand(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value > 1 ? value / 255 : value));
}

function sampleProvidedBand(values: HelixAudioBands, progress: number) {
  if (values.length === 0) return 0;
  if (values.length === 1) return normalizeAudioBand(values[0] ?? 0);
  const position = Math.max(0, Math.min(values.length - 1, progress * (values.length - 1)));
  const firstIndex = Math.floor(position);
  const secondIndex = Math.min(values.length - 1, firstIndex + 1);
  const amount = position - firstIndex;
  const first = normalizeAudioBand(values[firstIndex] ?? 0);
  const second = normalizeAudioBand(values[secondIndex] ?? first);
  return first + (second - first) * amount;
}

function smoothValue(current: number, target: number, attack: number, release: number) {
  return current + (target - current) * (target > current ? attack : release);
}

export class FrequencyHelixWebGLVisualizer {
  private readonly renderer: WebGLRenderer;
  private readonly scene: Scene;
  private readonly camera: OrthographicCamera;
  private readonly geometry: PlaneGeometry;
  private readonly material: ShaderMaterial;
  private readonly bandUniform = new Float32Array(bandCount);
  private readonly rawBandScratch = new Float32Array(bandCount);
  private readonly previousRawBands = new Float32Array(bandCount);
  private readonly attacks = new HelixAttacks();
  private readonly historyUniform = new Float32Array(historyFrameCount * bandCount);
  private readonly paletteChannels = new Float64Array(shaderColorCount * 3);
  private readonly resizeObserver: ResizeObserver;
  private canvasWidth: number;
  private canvasHeight: number;
  private appliedPixelRatio: number;
  private activity = 0;
  private transient = 0;
  private visualTime = 0;
  private lastFrameTime = Number.NaN;
  private lastCapturedAt = Number.NEGATIVE_INFINITY;
  private nextRenderAt = Number.NEGATIVE_INFINITY;
  private hasHistory = false;
  private hasPalette = false;
  private sizeChanged = false;
  private historyNeedsUpload = true;
  private bandsNeedUpload = true;
  private paletteNeedsUpload = true;

  private readonly handleContextRestored = () => {
    this.nextRenderAt = Number.NEGATIVE_INFINITY;
    this.sizeChanged = true;
    this.historyNeedsUpload = true;
    this.bandsNeedUpload = true;
    this.paletteNeedsUpload = true;
  };

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.canvasWidth = Math.max(1, canvas.clientWidth);
    this.canvasHeight = Math.max(1, canvas.clientHeight);
    this.appliedPixelRatio = Math.min(window.devicePixelRatio || 1, maximumPixelRatio);
    this.renderer = new WebGLRenderer({
      alpha: true,
      antialias: false,
      canvas,
      depth: false,
      powerPreference: "high-performance",
      premultipliedAlpha: false,
    });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setPixelRatio(this.appliedPixelRatio);
    this.renderer.setSize(this.canvasWidth, this.canvasHeight, false);

    const targetWidth = Math.floor(this.canvasWidth * this.appliedPixelRatio);
    const targetHeight = Math.floor(this.canvasHeight * this.appliedPixelRatio);
    this.scene = new Scene();
    this.camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.geometry = new PlaneGeometry(2, 2);
    this.material = new ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      fragmentShader,
      toneMapped: false,
      // A single full-screen quad writes straight alpha for the WebView.
      transparent: false,
      uniforms: {
        uActivity: { value: 0 },
        uAttackActive: { value: false },
        uHistoryPhase: { value: 0 },
        uTransient: { value: 0 },
        uBands: { value: this.bandUniform },
        uAttacks: { value: this.attacks.samples },
        uColors: { value: Array.from({ length: shaderColorCount }, () => new Color()) },
        uHistory: { value: this.historyUniform },
        uReducedMotion: { value: 0 },
        uResolution: { value: new Vector2(targetWidth, targetHeight) },
        uTime: { value: 0 },
      },
      vertexShader,
    });
    this.scene.add(new Mesh(this.geometry, this.material));

    this.resizeObserver = new ResizeObserver(() => {
      const width = Math.max(1, canvas.clientWidth);
      const height = Math.max(1, canvas.clientHeight);
      if (width === this.canvasWidth && height === this.canvasHeight) return;
      this.canvasWidth = width;
      this.canvasHeight = height;
      this.sizeChanged = true;
    });
    this.resizeObserver.observe(canvas);
    canvas.addEventListener("webglcontextrestored", this.handleContextRestored);
  }

  private updateSize() {
    const pixelRatio = Math.min(window.devicePixelRatio || 1, maximumPixelRatio);
    const pixelRatioChanged = pixelRatio !== this.appliedPixelRatio;
    if (!this.sizeChanged && !pixelRatioChanged) return;

    if (pixelRatioChanged) this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(this.canvasWidth, this.canvasHeight, false);
    (this.material.uniforms.uResolution?.value as Vector2).set(
      Math.floor(this.canvasWidth * pixelRatio),
      Math.floor(this.canvasHeight * pixelRatio),
    );
    this.appliedPixelRatio = pixelRatio;
    this.sizeChanged = false;
  }

  private captureRawBands(audioFrequencyData: Uint8Array, audioBands?: HelixAudioBands) {
    for (let band = 0; band < bandCount; band += 1) {
      this.rawBandScratch[band] = audioBands
        ? sampleProvidedBand(audioBands, band / (bandCount - 1))
        : readHelixBand(audioFrequencyData, band);
    }
  }

  private resetAudio() {
    if (!this.hasHistory) return;
    this.bandUniform.fill(0);
    this.rawBandScratch.fill(0);
    this.historyUniform.fill(0);
    this.activity = 0;
    this.transient = 0;
    this.attacks.reset();
    this.hasHistory = false;
    this.lastCapturedAt = Number.NEGATIVE_INFINITY;
    this.nextRenderAt = Number.NEGATIVE_INFINITY;
    this.bandsNeedUpload = true;
    this.historyNeedsUpload = true;
  }

  private updateAudio(
    audioFrequencyData: Uint8Array,
    audioBands: HelixAudioBands | undefined,
    time: number,
    reducedMotion: boolean,
    isActive: boolean,
  ) {
    if (!isActive) {
      this.resetAudio();
      return;
    }

    this.captureRawBands(audioFrequencyData, audioBands);
    this.attacks.update(this.rawBandScratch, time, !reducedMotion);
    let energySquares = 0;
    let positiveDelta = 0;
    for (let band = 0; band < bandCount; band += 1) {
      const rawEnergy = this.rawBandScratch[band] ?? 0;
      if (this.hasHistory) positiveDelta += Math.max(0, rawEnergy - this.previousRawBands[band]!);
      this.previousRawBands[band] = rawEnergy;
      const current = this.bandUniform[band] ?? 0;
      const next = smoothValue(current, rawEnergy, 0.46, 0.14);
      if (next !== current) this.bandsNeedUpload = true;
      this.bandUniform[band] = next;
      energySquares += rawEnergy * rawEnergy;
    }

    const targetActivity = Math.min(1, Math.sqrt(energySquares / bandCount) * 1.32);
    this.activity = smoothValue(this.activity, targetActivity, 0.32, 0.085);
    this.transient = smoothValue(this.transient, Math.min(1, positiveDelta * 6.8 / bandCount), 0.56, 0.075);

    const interval = captureIntervalMs * (reducedMotion ? 1.8 : 1);
    if (this.hasHistory && time - this.lastCapturedAt < interval) return;
    if (this.hasHistory) {
      this.historyUniform.copyWithin(0, bandCount);
      const newestFrameOffset = (historyFrameCount - 1) * bandCount;
      for (let band = 0; band < bandCount; band += 1) {
        this.historyUniform[newestFrameOffset + band] = this.rawBandScratch[band] ?? 0;
      }
    } else {
      for (let frame = 0; frame < historyFrameCount; frame += 1) {
        const frameOffset = frame * bandCount;
        for (let band = 0; band < bandCount; band += 1) {
          this.historyUniform[frameOffset + band] = this.rawBandScratch[band] ?? 0;
        }
      }
      this.hasHistory = true;
    }
    // Keep fractional progress across display frames to prevent the rising
    // history from stuttering when 58 ms is not a multiple of the RAF period.
    const elapsed = time - this.lastCapturedAt;
    this.lastCapturedAt = elapsed < interval * 2 ? this.lastCapturedAt + interval : time;
    this.historyNeedsUpload = true;
  }

  private updatePalette(palette: HelixPalette) {
    const colors = this.material.uniforms.uColors?.value as Color[];
    const maxPaletteIndex = Math.max(0, palette.length - 1);
    for (let index = 0; index < shaderColorCount; index += 1) {
      const palettePosition = (index / (shaderColorCount - 1)) * maxPaletteIndex;
      const firstIndex = Math.floor(palettePosition);
      const secondIndex = Math.min(maxPaletteIndex, firstIndex + 1);
      const amount = palettePosition - firstIndex;
      const first = paletteColor(palette, firstIndex);
      const second = paletteColor(palette, secondIndex);
      const red = first[0] + (second[0] - first[0]) * amount;
      const green = first[1] + (second[1] - first[1]) * amount;
      const blue = first[2] + (second[2] - first[2]) * amount;
      const channelOffset = index * 3;
      if (
        this.hasPalette
        && this.paletteChannels[channelOffset] === red
        && this.paletteChannels[channelOffset + 1] === green
        && this.paletteChannels[channelOffset + 2] === blue
      ) continue;

      this.paletteChannels[channelOffset] = red;
      this.paletteChannels[channelOffset + 1] = green;
      this.paletteChannels[channelOffset + 2] = blue;
      colors[index]?.setRGB(red / 255, green / 255, blue / 255);
      this.paletteNeedsUpload = true;
    }
    this.hasPalette = true;
  }

  private updateVisualTime(time: number, reducedMotion: boolean, isActive: boolean, motionScale: number) {
    if (!Number.isFinite(this.lastFrameTime)) {
      this.lastFrameTime = time;
      return;
    }
    const elapsedSeconds = Math.max(0, Math.min(0.1, (time - this.lastFrameTime) * 0.001));
    const activeScale = isActive ? 1 : 0.12;
    const reducedScale = reducedMotion ? 0.18 : 1;
    this.visualTime += elapsedSeconds * activeScale * reducedScale * motionScale;
    this.lastFrameTime = time;
  }

  render(
    audioFrequencyData: Uint8Array,
    time: number,
    palette: HelixPalette,
    reducedMotion: boolean,
    isActive = true,
    motionScale = 1,
    audioBands?: HelixAudioBands,
  ) {
    this.updateSize();
    this.updateAudio(audioFrequencyData, audioBands, time, reducedMotion, isActive);
    this.updatePalette(palette);
    this.updateVisualTime(time, reducedMotion, isActive, Math.max(0, Math.min(2, motionScale)));

    const interval = captureIntervalMs * (reducedMotion ? 1.8 : 1);
    this.material.uniforms.uHistoryPhase!.value = this.hasHistory
      ? Math.min(1, Math.max(0, (time - this.lastCapturedAt) / interval)) : 0;
    this.material.uniforms.uTransient!.value = this.transient;
    this.material.uniforms.uActivity!.value = this.activity;
    this.material.uniforms.uAttackActive!.value = this.attacks.active;
    this.material.uniforms.uReducedMotion!.value = reducedMotion ? 1 : 0;
    this.material.uniforms.uTime!.value = this.visualTime;

    const renderInterval = !isActive
      ? idleRenderIntervalMs
      : reducedMotion
        ? reducedMotionRenderIntervalMs
        : activeRenderIntervalMs;
    if (time < this.nextRenderAt && !this.paletteNeedsUpload) return;
    this.nextRenderAt = time + renderInterval;

    const bandsUniform = this.material.uniforms.uBands as UpdateControlledUniform<Float32Array>;
    const historyUniform = this.material.uniforms.uHistory as UpdateControlledUniform<Float32Array>;
    const colorsUniform = this.material.uniforms.uColors as UpdateControlledUniform<Color[]>;
    bandsUniform.needsUpdate = this.bandsNeedUpload;
    historyUniform.needsUpdate = this.historyNeedsUpload;
    colorsUniform.needsUpdate = this.paletteNeedsUpload;
    this.renderer.render(this.scene, this.camera);
    this.bandsNeedUpload = false;
    this.historyNeedsUpload = false;
    this.paletteNeedsUpload = false;
    bandsUniform.needsUpdate = false;
    historyUniform.needsUpdate = false;
    colorsUniform.needsUpdate = false;
  }

  renderFrame(frame: HelixWebGLRenderFrame) {
    this.render(
      frame.audioFrequencyData,
      frame.time,
      frame.palette,
      frame.reducedMotion ?? false,
      frame.isActive ?? true,
      frame.motionScale ?? 1,
      frame.audioBands,
    );
  }

  reset() {
    this.bandUniform.fill(0);
    this.rawBandScratch.fill(0);
    this.historyUniform.fill(0);
    this.activity = 0;
    this.transient = 0;
    this.attacks.reset();
    this.visualTime = 0;
    this.lastFrameTime = Number.NaN;
    this.lastCapturedAt = Number.NEGATIVE_INFINITY;
    this.nextRenderAt = Number.NEGATIVE_INFINITY;
    this.hasHistory = false;
    this.bandsNeedUpload = true;
    this.historyNeedsUpload = true;
  }

  dispose() {
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener("webglcontextrestored", this.handleContextRestored);
    this.geometry.dispose();
    this.material.dispose();
    this.renderer.dispose();
  }
}

export { FrequencyHelixWebGLVisualizer as HelixWebGLVisualizer };
