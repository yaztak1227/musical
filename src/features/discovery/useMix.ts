import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AppController } from "@/app/hooks/useAppController";
import type { EntityId, Track } from "@/types/audio";
import { defaults, libraryRows, rankTracks, sequence, type MixOptions, type SoundProfile } from "./mix";
import { soundAnalysisPriorityIds, type SoundAnalysisAction, type SoundAnalysisStatus, type SoundProfileUpdated } from "./soundAnalysis";

type MoodResult = { status: string; results: { trackId: string }[] };
type Radio = { options: MixOptions; used: Set<EntityId>; first: EntityId };
type Notice = "missingProfile" | "index" | "empty" | "error" | "finished" | "changed" | "fallback";

export function useMix(c: AppController, open: boolean) {
  const rows = useMemo(() => libraryRows(c.albums), [c.albums]);
  const [options, setOptions] = useState(defaults);
  const [results, setResults] = useState<Track[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [profileState, setProfileState] = useState<{ root: string; profiles: Map<string, SoundProfile> }>();
  const [statusState, setStatusState] = useState<SoundAnalysisStatus>();
  const [buffering, setBuffering] = useState(false);
  const [analysisError, setAnalysisError] = useState(false);
  const [radio, setRadio] = useState<Radio>();
  const [loadingProfiles, setLoadingProfiles] = useState(false);
  const native = c.isTauriRuntime && !c.isMockDataRuntime;
  const root = c.analysisLibraryPath;
  const profiles = profileState?.root === root ? profileState.profiles : new Map<string, SoundProfile>();
  const status = statusState?.libraryPath === root ? statusState : undefined;
  const priorityIds = soundAnalysisPriorityIds(c.currentTrack?.id ?? null, c.queue, c.currentTrackIndex);
  const priorityKey = priorityIds.join("\u0000");
  const request = useRef(0);
  const profileEvents = useRef(new Map<string, SoundProfile>());
  const pendingProfiles = useRef(new Map<string, SoundProfile>());
  const profileFlush = useRef<ReturnType<typeof setTimeout> | null>(null);
  const profileLoadInFlight = useRef(false);
  const profileLoad = useRef(0);
  const analysisCommand = useRef(0);
  const statusEventVersion = useRef(0);
  const manualIntent = useRef<"start" | "stop" | null>(null);
  const lastConfiguration = useRef<{ root: string; revision: number } | undefined>(undefined);
  const current = useRef(c);
  const openRef = useRef(open);
  const radioRef = useRef(radio);
  current.current = c;
  openRef.current = open;
  radioRef.current = radio;

  useEffect(() => () => {
    request.current++;
    profileLoad.current++;
    analysisCommand.current++;
    if (profileFlush.current !== null) clearTimeout(profileFlush.current);
  }, []);

  useEffect(() => {
    if (!native) return;
    const audioElements = [c.primaryAudioRef.current, c.secondaryAudioRef.current].filter((audio): audio is HTMLAudioElement => audio !== null);
    const onBuffering = (event: Event) => {
      if (event.currentTarget === current.current.audioRef.current && current.current.isPlaying) setBuffering(true);
    };
    const onReady = (event: Event) => {
      if (event.currentTarget === current.current.audioRef.current) setBuffering(false);
    };
    for (const audio of audioElements) {
      audio.addEventListener("waiting", onBuffering);
      audio.addEventListener("stalled", onBuffering);
      audio.addEventListener("playing", onReady);
      audio.addEventListener("canplay", onReady);
    }
    return () => {
      for (const audio of audioElements) {
        audio.removeEventListener("waiting", onBuffering);
        audio.removeEventListener("stalled", onBuffering);
        audio.removeEventListener("playing", onReady);
        audio.removeEventListener("canplay", onReady);
      }
    };
  }, [native]);

  useEffect(() => { setBuffering(false); }, [c.currentTrack?.id, c.isPlaying]);

  useEffect(() => {
    if (!native || !root) return;
    let disposed = false;
    const statusListener = listen<SoundAnalysisStatus>("musical-sound-analysis-status", (event) => {
      if (disposed || event.payload.libraryPath !== current.current.analysisLibraryPath) return;
      if (manualIntent.current === "stop" && !event.payload.paused) return;
      if (manualIntent.current === "start" && event.payload.paused) return;
      statusEventVersion.current++;
      setStatusState(event.payload);
    });
    const profileListener = listen<SoundProfileUpdated>("musical-sound-profile-updated", (event) => {
      const { libraryPath, profile } = event.payload;
      if (disposed || libraryPath !== current.current.analysisLibraryPath || !profile?.id) return;
      if (!openRef.current && !radioRef.current) return;
      if (profileLoadInFlight.current) profileEvents.current.set(profile.id, profile);
      pendingProfiles.current.set(profile.id, profile);
      if (profileFlush.current !== null) return;
      profileFlush.current = setTimeout(() => {
        profileFlush.current = null;
        const changes = pendingProfiles.current;
        pendingProfiles.current = new Map();
        if ((!openRef.current && !radioRef.current) || libraryPath !== current.current.analysisLibraryPath) return;
        setProfileState((previous) => {
          const next = new Map(previous?.root === libraryPath ? previous.profiles : []);
          for (const [id, updated] of changes) next.set(id, updated);
          return { root: libraryPath, profiles: next };
        });
      }, 250);
    });
    void statusListener.catch(console.error);
    void profileListener.catch(console.error);
    return () => {
      disposed = true;
      if (profileFlush.current !== null) clearTimeout(profileFlush.current);
      profileFlush.current = null;
      pendingProfiles.current.clear();
      void statusListener.then((unlisten) => unlisten()).catch(() => {});
      void profileListener.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [native, root]);

  useEffect(() => {
    if (!open || !native || !root) return;
    let stale = false;
    const generation = ++profileLoad.current;
    profileLoadInFlight.current = true;
    profileEvents.current.clear();
    setLoadingProfiles(true);
    invoke<SoundProfile[]>("sound_profiles")
      .then(all => {
        if (stale || generation !== profileLoad.current || root !== current.current.analysisLibraryPath) return;
        const next = new Map(all.map((profile) => [profile.id, profile]));
        for (const [id, profile] of profileEvents.current) next.set(id, profile);
        setProfileState({ root, profiles: next });
        profileEvents.current.clear();
        pendingProfiles.current.clear();
        if (profileFlush.current !== null) clearTimeout(profileFlush.current);
        profileFlush.current = null;
      })
      .catch(() => { if (!stale) setNotice("error"); })
      .finally(() => {
        if (!stale) {
          profileLoadInFlight.current = false;
          setLoadingProfiles(false);
        }
      });
    return () => { stale = true; profileLoadInFlight.current = false; };
  }, [open, rows, native, root]);

  async function configureAnalysis(action: SoundAnalysisAction, ids: string[], playing: boolean, isBuffering: boolean) {
    if (!native || !root) return;
    const command = ++analysisCommand.current;
    const eventVersion = statusEventVersion.current;
    const previousStatus = status;
    try {
      const result = await invoke<SoundAnalysisStatus>("configure_sound_analysis", {
        request: { libraryPath: root, action, priorityIds: ids, playing, buffering: isBuffering },
      });
      if (command === analysisCommand.current && root === current.current.analysisLibraryPath && eventVersion === statusEventVersion.current && result.libraryPath === root) {
        setStatusState(result);
      }
      if (command === analysisCommand.current && root === current.current.analysisLibraryPath) setAnalysisError(false);
    } catch {
      if (command === analysisCommand.current && root === current.current.analysisLibraryPath) {
        if (action === "start" || action === "stop") {
          manualIntent.current = null;
          setStatusState(previousStatus);
        }
        setAnalysisError(true);
      }
    }
  }

  useEffect(() => {
    if (!native || !root) return;
    const previous = lastConfiguration.current;
    const action = previous?.root === root && previous.revision !== c.libraryRevision ? "refresh" : "sync";
    lastConfiguration.current = { root, revision: c.libraryRevision };
    void configureAnalysis(action, priorityIds, c.isPlaying, buffering);
  }, [native, root, c.libraryRevision, priorityKey, c.isPlaying, buffering]);

  function analyze() {
    const action = status?.running ? "stop" : "start";
    manualIntent.current = action;
    if (root) setStatusState({
      libraryPath: root,
      running: action === "start",
      paused: action === "stop",
      failed: status?.failed ?? 0,
      completed: status?.completed ?? profiles.size,
      total: status?.total ?? rows.length,
    });
    void configureAnalysis(action, priorityIds, c.isPlaying, buffering);
  }

  function change(patch: Partial<MixOptions>) {
    request.current++;
    setBusy(false);
    setOptions(old => ({...old, ...patch}));
    setResults([]);
    setNotice(undefined);
  }

  async function choose(o: MixOptions, previous?: Track, used = new Set<EntityId>()) {
    const seed = rows.find(r => r.track.id === previous?.id);
    const allowed = c.playlists.find(p => String(p.id) === o.source);
    const allowedIds = new Set(allowed?.tracks.map(t => t.id));
    const exclude = new Set(used);
    for (const { track } of rows) {
      if ((o.source === "favorites" && !track.isFavorite) ||
        (o.source && o.source !== "favorites" && !allowedIds.has(track.id)) ||
        (track.rating ?? 0) < o.rating) exclude.add(track.id);
    }
    const semantic: EntityId[] = [];
    let warning: Notice | undefined;
    if (o.mode !== "sound" && native) {
      const relative = o.mode === "radio" ? o.direction : undefined;
      const response = await invoke<MoodResult>("mood_mix", {
        currentId: previous && String(previous.id),
        request: {
          prompt: relative ? (previous?.title || c.t("mix.similar")).slice(0, 480) : o.prompt,
          relativeToCurrent: relative, moodStrength: o.strength, favoriteOnly: o.source === "favorites",
          minRating: o.rating || undefined, avoidTrackIds: [...exclude].map(String),
          maxTracksPerArtist: o.perArtist || 100, limit: 100,
        },
      }).catch(error => {
        if (!relative) throw error;
        return null;
      });
      if (response?.status === "ok") semantic.push(...response.results.map(t => t.trackId));
      else if (relative) warning = "fallback";
      else if (response?.status === "indexNotReady") warning = "index";
    } else if (o.mode === "mood") {
      const query = o.prompt.trim().toLowerCase();
      semantic.push(...rows.filter(({track, album}) =>
        [track.title, track.artist, track.lyrics, album.genre].some(s => s?.toLowerCase().includes(query))
      ).map(r => r.track.id));
    }
    const tracks = sequence(rankTracks(rows, profiles, o, seed, semantic, exclude), o, previous);
    return { tracks, warning };
  }

  const previewSeed = useRef<EntityId | undefined>(undefined);
  async function preview() {
    const id = ++request.current;
    const similarity = options.mode === "sound" && !options.bpm && options.brightness < 0 && options.energy < 0;
    const previous = options.mode === "radio" || similarity ? c.currentTrack ?? undefined : undefined;
    previewSeed.current = previous?.id;
    if (similarity && (!previous || !profiles.has(String(previous.id)))) {
      setResults([]);
      setNotice("missingProfile");
      return;
    }
    setBusy(true);
    setResults([]);
    setNotice(undefined);
    try {
      const { tracks, warning } = await choose(options, previous, new Set(previous ? [previous.id] : []));
      if (id !== request.current) return;
      setResults(tracks);
      setNotice(warning ?? (tracks.length ? undefined : "empty"));
    } catch { if (id === request.current) setNotice("error"); }
    finally { if (id === request.current) setBusy(false); }
  }

  function play() {
    const ids = results.map(t => t.id);
    if (!ids.length) return false;
    if (options.mode === "radio") {
      if (!c.currentTrack || c.currentTrack.id !== previewSeed.current) {
        setNotice("changed"); setResults([]); return false;
      }
      ids.unshift(c.currentTrack.id);
      setRadio({ options, used: new Set(ids), first: ids[0] });
    } else setRadio(undefined);
    c.playTrackIds(ids);
    return true;
  }

  const trackId = c.currentTrack?.id;
  const tail = c.queue[c.queue.length - 1];
  const first = c.queue[0]?.id;
  const remaining = c.queue.length - c.currentTrackIndex - 1;
  useEffect(() => {
    if (!radio) return;
    if (first !== radio.first || !tail || trackId == null || !radio.used.has(trackId)) {
      setRadio(undefined);
      return;
    }
    if (remaining > 2 || !c.isPlaying || c.repeatMode === "one") return;
    let stale = false;
    const used = new Set([...radio.used, ...c.queue.map(t => t.id)]);
    void choose(radio.options, tail, used).then(({ tracks }) => {
      if (stale) return;
      if (!tracks.length) { setNotice("finished"); setRadio(undefined); return; }
      const ids = tracks.map(t => t.id);
      current.current.enqueueTrackIds(ids, "end");
      setRadio({ ...radio, used: new Set([...used, ...ids]) });
    }).catch(() => {
      if (!stale) { setRadio(undefined); setNotice("error"); }
    });
    return () => { stale = true; };
  }, [radio, first, trackId, tail?.id, remaining, c.isPlaying, c.repeatMode, rows, c.queue]);

  return { options, results, profiles, analyzing: status?.running ?? false, paused: status?.paused ?? false,
    loadingProfiles, analyze, analysisError, failed: status?.failed ?? 0, analyzed: status?.completed ?? profiles.size,
    change,
    play, preview, busy, notice, radio, stop: () => setRadio(undefined), count: rows.length };
}
