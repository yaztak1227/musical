import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { TFunction } from "@/types/app";
import { applyBatchRelink, previewBatchRelink, type MissingTrack } from "../infrastructure/libraryManagementBridge";
import type { RunLibraryAction } from "./LibraryTools";

export function BatchRelinkPanel({ busy, onRefresh, run, t }: {
  busy: boolean;
  onRefresh: () => void | Promise<void>;
  run: RunLibraryAction;
  t: TFunction;
}) {
  const [rows, setRows] = useState<MissingTrack[] | null>(null);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const mappings = Object.entries(selected).filter(([, replacementId]) => replacementId)
    .map(([oldId, replacementId]) => ({ oldId, replacementId }));
  return <section className="library-tools-section">
    <h3>{t("libraryExtra.batchRelink")}</h3>
    <Button disabled={busy} onClick={() => void run(async () => {
      setRows(await previewBatchRelink());
      setSelected({});
      return undefined;
    })} type="button" variant="outline">{t("libraryExtra.findMovedTracks")}</Button>
    {rows?.length === 0 && <p>{t("libraryExtra.noMovedTracks")}</p>}
    {rows && rows.length > 0 && <>
      <p>{t("libraryExtra.movedTrackCount", { count: rows.length })}</p>
      <div className="library-tools-preview-list">
        {rows.map((row) => <label key={row.oldId}>
          <span>{row.oldId} · {t("libraryExtra.movedTrackReferences", { count: row.playlistCount })}
            {row.favorite ? " ♥" : ""}{row.rating ? ` · ${row.rating} ★` : ""}</span>
          <select value={selected[row.oldId] ?? ""} onChange={(event) => {
            const replacementId = event.currentTarget.value;
            setSelected((previous) => ({ ...previous, [row.oldId]: replacementId }));
          }}>
            <option value="">{t("libraryExtra.chooseTrack")}</option>
            {row.candidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.filePath}</option>)}
          </select>
        </label>)}
      </div>
      <Button disabled={busy || mappings.length === 0 || new Set(mappings.map((mapping) => mapping.replacementId)).size !== mappings.length}
        onClick={() => void run(async () => {
          const result = await applyBatchRelink(mappings);
          setRows(await previewBatchRelink());
          setSelected({});
          await onRefresh();
          return t("libraryExtra.batchRelinkResult", { entries: result.playlistEntries, states: result.transferredStates });
        })}
        type="button" variant="outline">{t("libraryExtra.applyBatchRelink", { count: mappings.length })}</Button>
    </>}
  </section>;
}
