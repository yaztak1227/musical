export const helixBandEdges = [0, 0.012, 0.025, 0.05, 0.095, 0.18, 0.31, 0.5, 0.72] as const;
export const helixBandCount = helixBandEdges.length - 1;

export function readHelixBand(values: Uint8Array, band: number) {
  if (values.length === 0) return 0;
  const start = Math.min(values.length - 1, Math.floor(values.length * helixBandEdges[band]!));
  const end = Math.max(start + 1, Math.floor(values.length * helixBandEdges[band + 1]!));
  let total = 0;
  for (let index = start; index < end; index += 1) total += values[index]!;
  return total / (end - start) / 255;
}

export class HelixAttacks {
  // Each band exposes the strength and normalized age of its latest attack.
  readonly samples = new Float32Array(helixBandCount * 2);
  active = false;
  private readonly previous = new Float32Array(helixBandCount);
  private readonly startedAt = new Float64Array(helixBandCount);
  private initialized = false;

  update(bands: Float32Array, time: number, enabled: boolean) {
    if (!enabled) {
      this.reset();
      return;
    }
    if (!this.initialized) {
      this.previous.set(bands);
      this.initialized = true;
      return;
    }

    this.active = false;
    for (let band = 0; band < helixBandCount; band += 1) {
      const energy = bands[band]!;
      const previous = this.previous[band]!;
      this.previous[band] = energy;
      const index = band * 2;
      let strength = this.samples[index]!;
      let elapsed = Math.max(0, time - this.startedAt[band]!);
      const rise = Math.min(1, Math.max(0, (energy - previous * 1.035 - 0.018) * 3.25));
      const remaining = Math.max(0, 1 - elapsed / (560 + strength * 540));
      if (rise > 0 && (strength === 0 || (elapsed >= 150 && rise >= strength * remaining * remaining))) {
        strength = rise;
        this.startedAt[band] = time;
        elapsed = 0;
      } else if (elapsed < 70) {
        // A single attack can build across several analyser frames.
        strength = Math.max(strength, rise);
      }
      const age = Math.min(1, elapsed / (560 + strength * 540));
      this.samples[index] = age < 1 ? strength : 0;
      this.samples[index + 1] = age;
      this.active ||= this.samples[index]! > 0;
    }
  }

  reset() {
    if (!this.initialized) return;
    this.initialized = false;
    this.active = false;
    this.samples.fill(0);
  }
}
