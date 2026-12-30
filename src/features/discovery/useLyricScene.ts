import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime, isMockDataRuntime } from "@/lib/backend";
import type { EntityId } from "@/types/audio";
import type { PlayerBarHandle } from "@/components/PlayerBar";
import { mixVisualizerColors } from "@/features/visualizer/palette";
import type { VisualizerPalette } from "@/features/visualizer/types";
import { activeCue, lyricCues } from "./lyrics";

type Summary = { score: number | null };
type Analysis = { sentiment: Summary; blocks: { startLine: number; endLine: number; sentiment: Summary }[] };
const native = isTauriRuntime && !isMockDataRuntime;
const key = "musical.lyricColors";

export function tintPalette(colors: VisualizerPalette, mood: number) {
  if (!mood) return colors;
  return colors.map(color => mixVisualizerColors(color, mood > 0 ? [255, 175, 75] : [84, 120, 248], Math.min(0.58, 0.2 + Math.abs(mood) * 0.45)));
}

export function useLyricScene(
  trackId: EntityId | undefined, lyrics: string | null | undefined,
  clock: RefObject<PlayerBarHandle | null> | undefined, reducedMotion: boolean,
) {
  const [sidecar, setSidecar] = useState<{ id: EntityId; text: string }>();
  const [active, setActive] = useState(-1);
  const [enabled, setEnabled] = useState(() => native && localStorage.getItem(key) === "true");
  const [analysis, setAnalysis] = useState<Analysis | null>();
  const boxRef = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => {
    if (sidecar && sidecar.id === trackId) {
      const cues = lyricCues(sidecar.text);
      if (cues[0]?.startSeconds !== undefined) return cues;
    }
    return lyricCues(lyrics ?? "");
  }, [sidecar, trackId, lyrics]);
  useEffect(() => {
    if (!native || trackId == null) return;
    let stale = false;
    void invoke<string | null>("read_lrc", {trackId:String(trackId)}).then(text => {
      if (!stale) setSidecar(text ? { id: trackId, text } : undefined);
    }).catch(() => {});
    return () => { stale = true; };
  }, [trackId, lyrics]);

  useEffect(() => {
    setAnalysis(undefined);
    if (!enabled || !lines.length || trackId == null) return;
    let stale = false;
    void invoke<Analysis>("analyze_lyric_lines", {
      trackId:String(trackId), text:lines.map(l => l.text).join("\n"),
    }).then(a => { if (!stale) setAnalysis(a); }).catch(() => { if (!stale) setAnalysis(null); });
    return () => { stale = true; };
  }, [enabled, lines, trackId]);

  useEffect(() => {
    if (lines[0]?.startSeconds === undefined || !clock) { setActive(-1); return; }
    const update = () => setActive(activeCue(lines, clock.current?.getCurrentTime() ?? 0));
    update();
    const timer = window.setInterval(update, 100);
    return () => window.clearInterval(timer);
  }, [lines, clock]);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const line = box.children[active];
    const top = line ? box.scrollTop + line.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight * 0.4 : 0;
    box.scrollTo({ top, behavior: reducedMotion || !line ? "instant" : "smooth" });
  }, [active, lines, reducedMotion]);
  const block = analysis?.blocks.find(b => active + 1 >= b.startLine && active + 1 <= b.endLine);
  const mood = enabled ? block?.sentiment.score ?? analysis?.sentiment.score ?? 0 : 0;
  return {
    lines, active, boxRef, enabled, mood, available:native,
    unavailable:enabled && analysis !== undefined && analysis?.sentiment.score == null,
    toggle: () => { localStorage.setItem(key,String(!enabled)); setEnabled(!enabled); },
  };
}
