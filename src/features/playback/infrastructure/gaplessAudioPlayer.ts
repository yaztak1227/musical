const maxDecodedSamples = 36_000_000;

export type DecodedTrack = { path: string; buffer: AudioBuffer };
type ScheduledTrack = DecodedTrack & {
  source: AudioBufferSourceNode;
  startsAt: number;
  offset: number;
};

export class GaplessAudioPlayer {
  private active: ScheduledTrack | null = null;
  private next: ScheduledTrack | null = null;
  private gain: GainNode;
  private nextGain: GainNode;
  private ended: ((path: string) => void) | null = null;

  constructor(private context: AudioContext) {
    this.gain = context.createGain();
    this.nextGain = context.createGain();
    this.gain.connect(context.destination);
    this.nextGain.connect(context.destination);
  }

  async decode(path: string, encoded: ArrayBuffer, signal: AbortSignal): Promise<DecodedTrack | null> {
    if (!encoded.byteLength || signal.aborted) return null;
    const buffer = await this.context.decodeAudioData(encoded);
    if (signal.aborted || buffer.length * buffer.numberOfChannels > maxDecodedSamples) return null;
    return { path, buffer };
  }

  prime() {
    if (this.context.state === "suspended") void this.context.resume().catch(() => {});
  }

  position(path: string | undefined) {
    if (!this.active || this.active.path !== path) return null;
    return Math.min(this.active.buffer.duration, this.active.offset + Math.max(0, this.context.currentTime - this.active.startsAt));
  }

  getDuration(path: string | undefined) {
    return this.active?.path === path ? this.active?.buffer.duration ?? null : null;
  }

  start(track: DecodedTrack, offset: number, volume: number, ended: (path: string) => void) {
    if (this.context.state !== "running" || offset >= track.buffer.duration) return false;
    this.stop();
    this.ended = ended;
    this.gain.gain.setValueAtTime(volume, this.context.currentTime);
    this.active = this.schedule(track, this.context.currentTime, offset, this.gain);
    return true;
  }

  scheduleNext(track: DecodedTrack | null, volume: number) {
    if (!this.active) return;
    if (track?.path !== this.next?.path) {
      this.stopSource(this.next);
      this.next = null;
    }
    if (!track) return;
    this.nextGain.gain.setValueAtTime(volume, this.context.currentTime);
    if (this.next) return;
    const end = this.active.startsAt + this.active.buffer.duration - this.active.offset;
    if (end > this.context.currentTime) this.next = this.schedule(track, end, 0, this.nextGain);
  }

  seek(path: string | undefined, offset: number) {
    const current = this.active;
    if (!current || current.path !== path || !this.ended) return;
    const next = this.next;
    const nextVolume = this.nextGain.gain.value;
    const target = Math.max(0, Math.min(offset, current.buffer.duration - 1 / current.buffer.sampleRate));
    if (this.start(current, target, this.gain.gain.value, this.ended)) this.scheduleNext(next, nextVolume);
  }

  changeVolume(volume: number, nextVolume: number) {
    this.gain.gain.setValueAtTime(volume, this.context.currentTime);
    this.nextGain.gain.setValueAtTime(nextVolume, this.context.currentTime);
  }

  stop() {
    this.stopSource(this.active);
    this.stopSource(this.next);
    this.active = null;
    this.next = null;
    this.ended = null;
  }

  dispose() {
    this.stop();
    void this.context.close().catch(() => {});
  }

  private schedule(track: DecodedTrack, startsAt: number, offset: number, gain: GainNode): ScheduledTrack {
    const source = this.context.createBufferSource();
    source.buffer = track.buffer;
    source.connect(gain);
    const scheduled = { ...track, source, startsAt, offset };
    source.onended = () => {
      source.disconnect();
      if (this.active !== scheduled) return;
      this.active = this.next;
      this.next = null;
      if (this.active) [this.gain, this.nextGain] = [this.nextGain, this.gain];
      this.ended?.(scheduled.path);
    };
    source.start(startsAt, offset);
    return scheduled;
  }

  private stopSource(track: ScheduledTrack | null) {
    if (!track) return;
    track.source.onended = null;
    track.source.stop();
    track.source.disconnect();
  }
}
