import { HelixAttacks, helixBandCount, readHelixBand } from "@/lib/helixAttacks";
import { deterministicNoise } from "../shared/analysis";
import { mixVisualizerColors, paletteColor, rgba } from "../../palette";
import type { VisualizerCanvasRenderInput, VisualizerModeDefinition, VisualizerModeRuntime, VisualizerPalette, VisualizerWebglAdapter, VisualizerWebglRenderInput } from "../../types";

const frequencyHelixFrameCount = 32;
const frequencyHelixCaptureIntervalMs = 58;
type FrequencyHelixTimelineState = {
  attacks: HelixAttacks;
  bands: Float32Array;
  frames: Float32Array[];
  lastCapturedAt: number;
};

function updateFrequencyHelixTimeline(
  state: FrequencyHelixTimelineState,
  values: Uint8Array,
  time: number,
  shouldCapture: boolean,
  reducedMotion: boolean,
) {
  if (shouldCapture) {
    for (let band = 0; band < helixBandCount; band += 1) {
      state.bands[band] = readHelixBand(values, band);
    }
  }
  state.attacks.update(state.bands, time, shouldCapture && !reducedMotion);
  if (!shouldCapture && state.frames.length > 0) return;
  const captureInterval = reducedMotion ? frequencyHelixCaptureIntervalMs * 1.8 : frequencyHelixCaptureIntervalMs;
  if (state.frames.length > 0 && time - state.lastCapturedAt < captureInterval) return;

  const frame = state.bands.slice();
  if (state.frames.length === 0) {
    state.frames = Array.from({ length: frequencyHelixFrameCount }, () => frame.slice());
  } else {
    state.frames.push(frame);
    if (state.frames.length > frequencyHelixFrameCount) state.frames.shift();
  }
  state.lastCapturedAt = time;
}

function drawFrequencyHelix(
  context: CanvasRenderingContext2D,
  values: Uint8Array,
  width: number,
  height: number,
  time: number,
  palette: VisualizerPalette,
  reducedMotion: boolean,
  timeline: FrequencyHelixTimelineState,
  shouldCapture: boolean,
) {
  updateFrequencyHelixTimeline(timeline, values, time, shouldCapture, reducedMotion);
  const frames = timeline.frames;
  if (frames.length === 0) return;

  const motion = time * (reducedMotion ? 0.0000288 : 0.00016);
  const spacing = Math.min(width * 1.12, height * 0.84);
  const count = Math.max(64, Math.min(reducedMotion ? 86 : 168, Math.ceil(height / 3)));
  const newest = frames[frames.length - 1]!;
  const stops = Math.max(1, palette.length - 1);
  const colorAt = (progress: number) => {
    const position = Math.min(1, Math.max(0, progress)) * stops;
    return mixVisualizerColors(paletteColor(palette, Math.floor(position)),
      paletteColor(palette, Math.ceil(position)), position % 1);
  };

  context.save();
  context.globalCompositeOperation = "lighter";
  context.lineCap = "round";
  const axis = width * 0.5;
  const radius = spacing * (0.242 + (reducedMotion ? 0 : (newest[0] ?? 0) * 0.055));
  const phaseAt = (progress: number) => progress * Math.PI * 2 * 2.48 + motion * 1.8
    + Math.sin(progress * 6.8 + motion * 0.46) * 0.32;
  const centerAt = (progress: number) => axis + Math.sin(progress * 5.7 + motion * 0.7) * spacing * 0.035;
  const hue = 0.46;
  const gradient = context.createLinearGradient(axis - radius, 0, axis + radius, 0);
  for (let i = 0; i <= 6; i++) gradient.addColorStop(i / 6, rgba(colorAt(hue + (i / 6 - 0.5) * 0.5)));
  const first = new Path2D();
  const second = new Path2D();
  for (let i = 0; i <= count; i++) {
    const progress = i / count;
    const y = progress * height;
    const phase = phaseAt(progress);
    const center = centerAt(progress);
    const offset = Math.sin(phase) * radius;
    first.lineTo(center + offset, y);
    second.lineTo(center - offset, y);

    // Spread the frequency history across each loop, feathering both ends.
    const seed = deterministicNoise(i * 3.17);
    const halfWidth = Math.abs(offset) + spacing * (0.035 + seed * 0.12);
    const fiber = context.createLinearGradient(center - halfWidth, 0, center + halfWidth, 0);
    const row = Math.round(progress * (frames.length - 1));
    const frame = frames[row] ?? newest;
    fiber.addColorStop(0, rgba(colorAt(hue - 0.3), 0));
    for (let band = 0; band < helixBandCount; band++) {
      const energy = (newest[band] ?? 0) * 0.5 + (frame[band] ?? 0) * 0.5;
      const alpha = (0.12 + energy * 0.7) * (0.46 + seed * 0.54);
      fiber.addColorStop((band + 1) / (helixBandCount + 1), rgba(colorAt(hue + (band / (helixBandCount - 1) - 0.5) * 0.5), alpha));
    }
    fiber.addColorStop(1, rgba(colorAt(hue + 0.3), 0));
    const sway = Math.sin(phase + seed * 4) * height * 0.01;
    context.strokeStyle = fiber;
    context.beginPath();
    context.moveTo(center - halfWidth, y);
    context.bezierCurveTo(center - halfWidth * 0.3, y + sway, center + halfWidth * 0.3, y - sway, center + halfWidth, y);
    context.globalAlpha = 0.3;
    context.lineWidth = height / count * 2;
    context.stroke();
    context.globalAlpha = 0.94;
    context.lineWidth = 0.7 + seed;
    context.stroke();
  }
  if (timeline.attacks.active) {
    for (let band = 0; band < helixBandCount; band += 1) {
      const strength = timeline.attacks.samples[band * 2]!;
      if (strength === 0) continue;
      const age = timeline.attacks.samples[band * 2 + 1]!;
      const impact = Math.sqrt(strength);
      const reach = spacing * (0.13 + impact * 0.59) * (1 - (1 - age) ** 2.6);
      if (reach < 1) continue;
      for (const direction of [-1, 1]) {
        const seed = deterministicNoise(band * 7.9 + direction * 3.7);
        const root = 0.86 - band * 0.101 + (seed - 0.5) * 0.014;
        const x = centerAt(root) + direction * Math.abs(Math.sin(phaseAt(root)) * radius);
        const y = root * height;
        const travel = direction * reach * (0.87 + seed * 0.26);
        const lift = reach * (0.1 + seed * 0.1);
        const color = colorAt(hue + direction * 0.25);
        const trail = context.createLinearGradient(x, 0, x + travel, 0);
        trail.addColorStop(0, rgba(color, 0.16));
        trail.addColorStop(0.65, rgba(color, 0.55));
        trail.addColorStop(0.82, rgba(color, 0.88));
        trail.addColorStop(1, rgba(color, 0));
        context.strokeStyle = trail;
        const gain = Math.min(1, Math.max(0, (strength - 0.018) / 0.162));
        context.globalAlpha = gain * impact * (1 - age) ** 1.37;
        context.lineWidth = 1;
        for (const fiber of [-1, 0, 1]) {
          const spread = fiber * reach * 0.04;
          context.beginPath();
          context.moveTo(x, y + fiber);
          context.bezierCurveTo(x + travel * 0.3, y + spread, x + travel * 0.73, y - lift * 0.62 - spread, x + travel, y - lift + spread);
          context.stroke();
        }
      }
    }
  }
  context.strokeStyle = gradient;
  for (const ridge of [first, second]) {
    context.globalAlpha = 0.14;
    context.lineWidth = 8;
    context.stroke(ridge);
    context.globalAlpha = 0.75;
    context.lineWidth = 1.5;
    context.stroke(ridge);
  }
  context.restore();
}

function createRuntime(): VisualizerModeRuntime {
  const timeline: FrequencyHelixTimelineState = {
    attacks: new HelixAttacks(), bands: new Float32Array(helixBandCount), frames: [], lastCapturedAt: 0,
  };
  return {
    render: ({ context, values, width, height, time, palette, reducedMotion, isLive }: VisualizerCanvasRenderInput) => {
      drawFrequencyHelix(context, values, width, height, time, palette, reducedMotion, timeline, isLive);
    },
    reset: () => {
      timeline.attacks.reset();
      timeline.bands.fill(0);
      timeline.frames = [];
      timeline.lastCapturedAt = 0;
    },
  };
}

const load = async (canvas: HTMLCanvasElement): Promise<VisualizerWebglAdapter> => {
  const { FrequencyHelixWebGLVisualizer } = await import("@/lib/helixWebgl");
  const visualizer = new FrequencyHelixWebGLVisualizer(canvas);
  return {
    render: ({ values, time, palette, reducedMotion, isLive }: VisualizerWebglRenderInput) => {
      visualizer.render(values, time, palette, reducedMotion, isLive);
    },
    dispose: () => visualizer.dispose(),
    reset: () => visualizer.reset(),
  };
};

export const tunnelDefinition = {
  id: "tunnel",
  labelKey: "player.visualizerTunnel",
  icon: "tunnel",
  renderer: "webgl",
  canvas: "helix",
  canvasClassName: "visualizer-helix-canvas",
  webglPaletteRole: "mode",
  supportsChibi: false,
  createRuntime,
  createCanvasRenderer: (runtime) => runtime.render,
  createFallbackRenderer: (runtime) => runtime.render,
  load,
} as const satisfies VisualizerModeDefinition;
