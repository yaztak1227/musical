import { useEffect, useState } from "react";
import type { TFunction } from "../types/app";
import { renderRemoteAccessQrCode } from "../lib/remoteAccess";
import {
  createDeviceKey,
  getPartyHost,
  getTvHandoffTargets,
  postDeviceRequest,
  type HandoffTargetStatus,
} from "../features/device-playback/devicePlaybackApi";

export function DevicePlaybackControls({ accessUrl, t, guestOnly = false }: { accessUrl: string; t: TFunction; guestOnly?: boolean }) {
  const [televisions, setTelevisions] = useState<string[]>([]);
  const [televisionId, setTelevisionId] = useState("");
  const [handoffId, setHandoffId] = useState<string | null>(null);
  const [handoffStatus, setHandoffStatus] = useState<HandoffTargetStatus["outgoing"]>(null);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffError, setHandoffError] = useState(false);
  const [remoteQr, setRemoteQr] = useState<string | null>(null);
  const [partyToken, setPartyToken] = useState<string | null>(null);
  const [partyQr, setPartyQr] = useState<string | null>(null);
  const [partyBusy, setPartyBusy] = useState(true);
  const [partyError, setPartyError] = useState(false);
  const remoteUrl = guestOnly ? null : new URL("/remote", accessUrl).href;
  const partyUrl = partyToken ? new URL(`/party#${partyToken}`, accessUrl).href : null;
  const chosenTv = televisions.includes(televisionId) ? televisionId : televisions[0] ?? "";
  const outgoingStatus = handoffStatus?.id === handoffId ? handoffStatus?.status : null;

  useEffect(() => {
    let active = true;
    let reading = false;
    async function refresh() {
      if (reading) return;
      reading = true;
      try {
        const status = await getTvHandoffTargets();
        if (active) {
          setTelevisions(status.televisions);
          setHandoffStatus(status.outgoing);
        }
      } catch {
        if (active) setTelevisions([]);
      } finally {
        reading = false;
      }
    }
    if (!guestOnly) void refresh();
    const timer = guestOnly ? undefined : window.setInterval(() => void refresh(), 1_200);
    void getPartyHost().then(({ token }) => {
      if (active) setPartyToken(token);
    }).catch(() => undefined).finally(() => {
      if (active) setPartyBusy(false);
    });
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [accessUrl, guestOnly]);

  useEffect(() => {
    let active = true;
    setPartyQr(null);
    void renderRemoteAccessQrCode(partyUrl).then((qr) => {
      if (active) setPartyQr(qr);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [partyUrl]);

  useEffect(() => {
    let active = true;
    void renderRemoteAccessQrCode(remoteUrl).then((qr) => {
      if (active) setRemoteQr(qr);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [remoteUrl]);

  async function sendToTv() {
    const id = createDeviceKey();
    setHandoffId(id);
    setHandoffStatus({ id, status: "pending" });
    setHandoffBusy(true);
    setHandoffError(false);
    try {
      await postDeviceRequest("/api/tv/handoff", { handoffId: id, televisionId: chosenTv });
    } catch {
      setHandoffError(true);
      setHandoffId(null);
    } finally {
      setHandoffBusy(false);
    }
  }

  async function toggleParty() {
    setPartyBusy(true);
    setPartyError(false);
    try {
      const { token } = await postDeviceRequest<{ token: string | null }>("/api/party/host", {
        token: partyToken ? null : createDeviceKey(),
      });
      setPartyToken(token);
    } catch {
      setPartyError(true);
    } finally {
      setPartyBusy(false);
    }
  }

  return (
    <div className="device-playback-controls">
      {remoteUrl && <>
        <details className="device-phone-invite">
          <summary>{t("devicesExtra.phoneRemote")}</summary>
          {remoteQr ? <img className="remote-access-qr" src={remoteQr} alt={t("devicesExtra.phoneRemote")} /> : null}
          <a className="remote-access-link" href={remoteUrl} target="_blank" rel="noreferrer">{t("devicesExtra.phoneRemote")}</a>
        </details>
        <div className="device-handoff-controls">
          {televisions.length ? (
            <select aria-label={t("devicesExtra.television")} value={chosenTv} onChange={(event) => setTelevisionId(event.target.value)}>
              {televisions.map((id) => <option key={id} value={id}>Fire TV · {id.slice(-4).toUpperCase()}</option>)}
            </select>
          ) : null}
          <button type="button" disabled={!chosenTv || handoffBusy || outgoingStatus === "pending"} onClick={() => void sendToTv()}>{t("devicesExtra.sendToTv")}</button>
          {handoffError || outgoingStatus === "failed" || outgoingStatus === "expired" ? <p role="status">{t("devicesExtra.handoffFailed")}</p> : null}
          {handoffBusy || outgoingStatus === "pending" ? <p role="status">{t("devicesExtra.handoffPending")}</p> : null}
          {outgoingStatus === "completed" ? <p role="status">{t("devicesExtra.handoffComplete")}</p> : null}
        </div>
      </>}
      <button type="button" disabled={partyBusy} onClick={() => void toggleParty()}>
        {t(partyToken ? "devicesExtra.endParty" : "devicesExtra.startParty")}
      </button>
      {partyUrl ? (
        <div className="device-party-invite">
          {partyQr ? <img className="remote-access-qr" src={partyQr} alt={t("devicesExtra.partyInvite")} /> : null}
          <a className="remote-access-link" href={partyUrl} target="_blank" rel="noreferrer">{t("devicesExtra.partyInvite")}</a>
        </div>
      ) : null}
      {partyError ? <p role="status">{t("devicesExtra.partyUnavailable")}</p> : null}
    </div>
  );
}
