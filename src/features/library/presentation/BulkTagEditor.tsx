import { confirm } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { TFunction } from "@/types/app";
import type { LibraryTrack } from "../domain/libraryManagement";
import {
  bulkEditTags, previewBulkTags,
  type BulkTagPatch, type BulkTagPreview, type BulkTagPreviewRow, type BulkTagResult,
} from "../infrastructure/libraryManagementBridge";
import type { RunLibraryAction } from "./LibraryTools";

const fields = ["artist", "albumTitle", "genre", "year"] as const;

function changed(row: BulkTagPreviewRow) {
  return row.before.artist !== row.after.artist || row.before.albumTitle !== row.after.albumTitle
    || row.before.genre !== row.after.genre || row.before.recordingDate !== row.after.recordingDate
    || row.before.yearText !== row.after.yearText;
}

export function BulkTagEditor({ disabled, rows, onRefresh, onUndoAvailable, run, t }: {
  disabled: boolean;
  rows: LibraryTrack[];
  onRefresh: () => void | Promise<void>;
  onUndoAvailable: (files: BulkTagPreviewRow[]) => void;
  run: RunLibraryAction;
  t: TFunction;
}) {
  const [draft, setDraft] = useState({ artist: "", albumTitle: "", genre: "", year: "" });
  const [preview, setPreview] = useState<BulkTagPreview | null>(null);
  const [previewPatch, setPreviewPatch] = useState<BulkTagPatch | null>(null);
  const [previewIds, setPreviewIds] = useState<string[]>([]);
  const [failed, setFailed] = useState<BulkTagResult["failedFiles"]>([]);
  const changedRows = preview?.rows.filter(changed) ?? [];
  const selectedIds = rows.map(({ track }) => String(track.id));
  const selectionMatchesPreview = selectedIds.length === previewIds.length
    && selectedIds.every((id, index) => id === previewIds[index]);

  return <details className="library-tools-section">
    <summary>{t("libraryExtra.bulkTags", { count: rows.length })}</summary>
    <p>{t("libraryExtra.bulkFields")}</p>
    <form onSubmit={(event) => {
      event.preventDefault();
      void run(async () => {
        const patch = {
          artist: draft.artist.trim() || null,
          albumTitle: draft.albumTitle.trim() || null,
          genre: draft.genre.trim() || null,
          year: draft.year ? Number(draft.year) : null,
        };
        const ids = rows.map(({ track }) => String(track.id));
        const result = await previewBulkTags(ids, patch);
        setPreview(result);
        setPreviewPatch(patch);
        setPreviewIds(ids);
        setFailed([]);
        return undefined;
      });
    }}>
      <div className="library-tools-controls">
        {fields.map((field) => <label key={field}>
          {t(`libraryExtra.${field}`)}
          <Input data-keyboard-scope="text" max={field === "year" ? 9999 : undefined}
            min={field === "year" ? 1 : undefined}
            onChange={(event) => {
              const value = event.currentTarget.value;
              setDraft((previous) => ({ ...previous, [field]: value }));
              setPreview(null);
              setPreviewPatch(null);
            }}
            type={field === "year" ? "number" : "text"} value={draft[field]} />
        </label>)}
      </div>
      <Button disabled={disabled || !Object.values(draft).some((value) => value.trim())}
        type="submit" variant="outline">{t("libraryExtra.previewTagChanges")}</Button>
    </form>
    {preview && previewPatch && <div className="library-tools-tag-preview">
      <strong>{t("libraryExtra.tagChanges", { count: changedRows.length })}</strong>
      <ul>{changedRows.map((row) => <li key={row.id}>
        <strong>{row.filePath}</strong>
        {(["artist", "albumTitle", "genre"] as const)
          .filter((field) => row.before[field] !== row.after[field])
          .map((field) => <span key={field}>{t(`libraryExtra.${field}`)}: {row.before[field] || t("libraryExtra.emptyTagValue")} → {row.after[field] || t("libraryExtra.emptyTagValue")}</span>)}
        {(row.before.recordingDate !== row.after.recordingDate || row.before.yearText !== row.after.yearText) &&
          <span>{t("libraryExtra.year")}: {row.before.recordingDate || row.before.yearText || t("libraryExtra.emptyTagValue")} → {row.after.recordingDate || row.after.yearText || t("libraryExtra.emptyTagValue")}</span>}
      </li>)}</ul>
      {preview.failedFiles.length > 0 && <ul>{preview.failedFiles.map(({ filePath, reason }) => <li key={filePath}>{filePath} · {reason}</li>)}</ul>}
      <Button disabled={disabled || changedRows.length === 0 || !selectionMatchesPreview} onClick={() => void run(async () => {
        if (!selectionMatchesPreview) return;
        if (!await confirm(t("libraryExtra.bulkConfirm", { count: changedRows.length }), { kind: "warning" })) return;
        const result = await bulkEditTags(changedRows.map((row) => row.id), previewPatch, changedRows);
        setFailed(result.failedFiles);
        if (result.undoFiles.length) onUndoAvailable(result.undoFiles);
        setPreview(null);
        setPreviewPatch(null);
        if (result.updatedFiles > 0) await onRefresh();
        return t("libraryExtra.bulkResult", { updated: result.updatedFiles, failed: result.failedFiles.length });
      })} type="button" variant="outline">{t("libraryExtra.applyTags")}</Button>
    </div>}
    {failed.length > 0 && <ul>{failed.map(({ filePath, reason }) => <li key={filePath}>{filePath} · {reason}</li>)}</ul>}
  </details>;
}
