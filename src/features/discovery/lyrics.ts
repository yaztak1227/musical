export type LyricLine = { text: string; startSeconds?: number };

// LRC timestamps are absolute. A positive offset advances every cue.
export function lyricCues(text: string): LyricLine[] {
  if (!text.trim()) return [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  const offset = Number(text.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] ?? 0) / 1000;
  const cues: LyricLine[] = [];
  for (const line of lines) {
    const stamp = /\[(\d{1,4}):([0-5]\d)(?:[.:](\d{1,3}))?\]/g;
    const body = line.replace(stamp, "").replace(/<\d+:[0-5]\d(?:\.\d+)?>/g, "").trim();
    for (const match of line.matchAll(stamp)) {
      const seconds = Number(match[1]) * 60 + Number(match[2]) + Number("0." + (match[3] ?? "0"));
      cues.push({ text: body, startSeconds: Math.max(0, seconds - offset) });
    }
  }
  return cues.length ? cues.sort((a,b) => a.startSeconds! - b.startSeconds!) : lines.map(text => ({text}));
}

export function activeCue(cues: LyricLine[], time: number) {
  let low = 0, high = cues.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if ((cues[mid].startSeconds ?? Infinity) <= time) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}
