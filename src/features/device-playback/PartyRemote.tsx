import { useEffect, useRef, useState } from "react";
import { AudioLines, Plus, Search } from "lucide-react";
import { getInitialLocale, translate } from "../../i18n";
import { addPartyTrack, createDeviceKey, getPartyTracks, type PartyTrack } from "./devicePlaybackApi";

export function PartyRemote() {
  const [locale] = useState(getInitialLocale);
  const [token] = useState(() => window.location.hash.slice(1));
  const [search, setSearch] = useState("");
  const [tracks, setTracks] = useState<PartyTrack[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const [feedback, setFeedback] = useState<{ track: PartyTrack; success: boolean } | null>(null);
  const [pendingTrackId, setPendingTrackId] = useState<string | null>(null);
  const requests = useRef(new Map<string, string>());
  const t = (key: Parameters<typeof translate>[1], replacements?: Record<string, string>) => translate(locale, key, replacements);

  useEffect(() => {
    if (!/^[a-f\d]{32}$/i.test(token)) {
      setStatus("unavailable");
      return;
    }
    const abort = new AbortController();
    async function refresh() {
      try {
        const response = await getPartyTracks(token, search, abort.signal);
        if (abort.signal.aborted) return;
        setTracks(response.tracks);
        setStatus("ready");
      } catch {
        if (!abort.signal.aborted) {
          setTracks([]);
          setStatus("unavailable");
        }
      }
    }
    const start = window.setTimeout(() => void refresh(), 250);
    const poll = window.setInterval(() => void refresh(), 15_000);
    return () => {
      abort.abort();
      window.clearTimeout(start);
      window.clearInterval(poll);
    };
  }, [search, token]);

  async function addTrack(track: PartyTrack) {
    const requestId = requests.current.get(track.id) ?? createDeviceKey();
    requests.current.set(track.id, requestId);
    setPendingTrackId(track.id);
    try {
      await addPartyTrack(token, track.id, requestId);
      requests.current.delete(track.id);
      setFeedback({ track, success: true });
    } catch {
      setFeedback({ track, success: false });
    } finally {
      setPendingTrackId(null);
    }
  }

  return (
    <main className="phone-remote party-remote">
      <header className="phone-remote-header"><AudioLines aria-hidden="true" size={22} /><h1>{t("devicesExtra.partyMode")}</h1></header>
      {status !== "unavailable" ? (
        <label className="party-remote-search">
          <Search aria-hidden="true" size={21} />
          <input aria-label={t("devicesExtra.partySearch")} placeholder={t("devicesExtra.partySearch")} maxLength={120} type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
      ) : null}
      {status === "unavailable" ? <p className="phone-remote-status" role="status">{t("devicesExtra.partyUnavailable")}</p> : null}
      {status === "ready" && tracks.length === 0 ? <p role="status">{t("devicesExtra.noPartyTracks")}</p> : null}
      <ul className="party-remote-tracks">
        {tracks.map((track) => (
          <li key={track.id}>
            <span><strong>{track.title}</strong><small>{[track.artist, track.album].filter(Boolean).join(" · ")}</small></span>
            <button type="button" aria-label={t("devicesExtra.partyAddTrack", { title: track.title })} disabled={pendingTrackId !== null} onClick={() => void addTrack(track)}><Plus aria-hidden="true" size={24} /></button>
          </li>
        ))}
      </ul>
      {feedback && status === "ready" ? (
        <p className="party-remote-feedback" role="status">{feedback.success ? t("devicesExtra.partyAdded", { title: feedback.track.title }) : t("devicesExtra.partyAddFailed")}</p>
      ) : null}
    </main>
  );
}
