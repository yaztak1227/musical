import { getTrackDurationSeconds } from "@/lib/formatUtils";
import { useMemo, useState } from "react";
import { Dialog } from "radix-ui";
import { AudioLines, Music2, Play, Radio, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AppController } from "@/app/hooks/useAppController";
import type { Direction, MixOptions } from "./mix";
import { useMix } from "./useMix";
import "./discovery.css";

export function Discovery({ controller }: { controller: AppController }) {
  const { t, playlists, currentTrack } = controller;
  const [open, setOpen] = useState(false);
  const m = useMix(controller, open);
  const { options: o, change } = m;
  const [visibleCount, setVisibleCount] = useState(100);
  const [saveName, setSaveName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"saved" | "failed" | null>(null);
  const duration = useMemo(() => Math.round(
    m.results.reduce((n, track) => n + getTrackDurationSeconds(track), 0) / 60,
  ), [m.results]);
  const select = <T extends string | number,>(label: string, value: T, entries: [T, string][], update: (v:T) => void) => (
    <label>{label}
      <select value={value} onChange={e => update(entries[e.target.selectedIndex][0])}>
        {entries.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select>
    </label>
  );
  const any = t("mix.any");
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant="outline" className="mix-trigger">
          {m.radio ? <Radio /> : <Sparkles />}{m.radio ? t("mix.live") : t("mix.title")}
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="mix-shade"/>
        <Dialog.Content aria-describedby={undefined} className="mix-dialog">
          <header>
            <Dialog.Title>{t("mix.title")}</Dialog.Title>
            <Dialog.Close asChild><Button size="icon" variant="ghost" aria-label={t("mix.close")}><X/></Button></Dialog.Close>
          </header>
          <div className="mix-modes">
            {([["mood", Sparkles], ["sound", AudioLines], ["radio", Radio]] as const).map(([mode, Icon]) =>
              <Button key={mode} variant={o.mode === mode ? "default" : "ghost"} aria-pressed={o.mode === mode} onClick={() => change({mode})}>
                <Icon/>{t(`mix.${mode}`)}
              </Button>)}
          </div>
          <div className="mix-body">
            <form onSubmit={event => { event.preventDefault(); setVisibleCount(100); void m.preview(); }}>
              {m.radio && <Button type="button" variant="secondary" onClick={m.stop}>{t("mix.stopRadio")}</Button>}
              {o.mode === "mood" && <label>{t("mix.prompt")}
                <input type="text" maxLength={500} placeholder={t("mix.example")} required value={o.prompt}
                  onChange={e => change({prompt:e.target.value})}/>
              </label>}
              {o.mode === "radio" && <>
                <p className="mix-seed"><Music2 size={16}/>{currentTrack?.title ?? t("player.nothingSelected")}</p>
                {select<Direction>(t("mix.direction"), o.direction, [["similar",t("mix.similar")],["brighter",t("mix.brighter")],["darker",t("mix.darker")]], direction => change({direction}))}
              </>}
              {controller.isTauriRuntime && !controller.isMockDataRuntime && <div className="mix-index">
                <span>{t("mix.analyzed",{done:m.analyzed,total:m.count})}</span>
                {m.analyzing || m.paused ? <span role="status">{t(m.paused ? "mix.analysisPaused" : "mix.analysisRunning")}</span> : null}
                <Button type="button" size="sm" variant="outline" disabled={!m.analyzing && (!controller.analysisLibraryPath || !m.count)} onClick={m.analyze}>
                  {m.analyzing ? t("mix.cancel") : m.paused ? t("mix.resume") : t("mix.analyze")}
                </Button>
                {m.failed > 0 && <span>{t("mix.failed",{count:m.failed})}</span>}
                {m.analysisError && <span role="alert">{t("mix.analysisError")}</span>}
              </div>}
              <div className="mix-fields">
                {o.mode === "sound" && <>
                  <label>{t("mix.tempo")}<input type="number" min={60} max={200} value={o.bpm || ""} placeholder={any} onChange={e => change({bpm:Number(e.target.value)})}/></label>
                  {select(t("mix.brightness"),o.brightness,[[-1,any],[0.12,t("mix.warm")],[0.6,t("mix.bright")]], brightness => change({brightness}))}
                  {select(t("mix.energy"),o.energy,[[-1,any],[0.25,t("mix.calm")],[0.85,t("mix.high")]],energy => change({energy}))}
                </>}
                {o.mode !== "sound" && select<MixOptions["strength"]>(t("mix.strength"),o.strength,[["subtle",t("mix.low")],["balanced",t("mix.medium")],["strong",t("mix.high")]], strength => change({strength}))}
                {o.mode !== "radio" && select(t("mix.length"),o.minutes, [30,60,120,0].map(n => [n, n ? t("mix.minutes",{n}) : any]), minutes => change({minutes}))}
                {select(t("mix.artist"),o.perArtist,[[1,t("mix.one")],[2,t("mix.two")],[0,any]],perArtist => change({perArtist}))}
                {select(t("mix.rating"),o.rating,[[0,any],[3,"★★★+"],[4,"★★★★+"],[5,"★★★★★"]],rating => change({rating}))}
                {select(t("mix.source"),o.source,[["",t("mix.all")],["favorites",t("trackDetail.favorite")],...playlists.map((p):[string,string] => [String(p.id),p.name])],source => change({source}))}
              </div>
              <Button type="submit" disabled={!m.count || m.busy || (o.mode === "mood" && !o.prompt.trim()) || (o.mode === "radio" && !currentTrack) || (o.mode === "sound" && !m.profiles.size)}>
                {m.busy ? t("mix.searching") : t("mix.preview")}
              </Button>
            </form>
            <section className="mix-result" aria-live="polite">
              {m.notice && <p>{t(`mix.${m.notice}`)}</p>}
              {m.results.length ? <>
                <header><strong>{t("mix.summary",{n:m.results.length, duration})}</strong>
                  <Button onClick={() => { if (m.play()) setOpen(false); }}><Play/>{o.mode === "radio" ? t("mix.start") : t("mix.play")}</Button>
                </header>
                <form className="mix-save-form" onSubmit={(event) => {
                  event.preventDefault();
                  if (saving) return;
                  setSaving(true);
                  setSaveStatus(null);
                  void controller.saveTrackIdsAsPlaylist(m.results.map((track) => track.id), saveName || t("playlists.savedMixName"))
                    .then((saved) => setSaveStatus(saved ? "saved" : "failed"))
                    .catch(() => setSaveStatus("failed"))
                    .finally(() => setSaving(false));
                }}>
                  <input aria-label={t("playlists.mixNamePrompt")} data-keyboard-scope="text"
                    onChange={(event) => setSaveName(event.currentTarget.value)}
                    placeholder={t("playlists.savedMixName")} value={saveName} />
                  <Button disabled={saving} type="submit" variant="outline">{t("playlists.saveSelection")}</Button>
                  {saveStatus ? <span role="status">{t(saveStatus === "saved" ? "playlists.saveSuccess" : "playlists.saveFailed")}</span> : null}
                </form>
                <ol>{m.results.slice(0, visibleCount).map(track => {
                  const p = m.profiles.get(String(track.id));
                  return <li key={track.id}><strong>{track.title}</strong><span>{track.artist}
                    {p && o.mode !== "mood" && ` · ${p.bpm ?? "–"} BPM · ${Math.round(p.db)} dBFS`}</span></li>;
                })}</ol>
                {m.results.length > visibleCount && (
                  <Button variant="ghost" onClick={() => setVisibleCount(n => n + 100)}>{t("mix.more")}</Button>
                )}
              </> : !m.notice && <p>{t(o.mode === "radio" ? "mix.radioHint" : o.mode === "sound" ? "mix.soundHint" : "mix.previewHint")}</p>}
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
