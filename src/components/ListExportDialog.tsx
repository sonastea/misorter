import { Icon, downloadPath } from "@/components/Icon";
import { Description, DialogTitle, Field, Label } from "@headlessui/react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/fields";
import { useEffect, useMemo, useRef, useState } from "react";
import { type ListDraft } from "@/utils/list-transfer/schema";
import {
  type ExportProgress,
  serializeList,
} from "@/utils/list-transfer/serialize";
import type { TransferFormat } from "@/utils/list-transfer/adapters";
import { downloadList } from "@/utils/list-transfer/download";
import ListTransferStatus from "@/components/ListTransferStatus";
import { withContentKeys } from "@/utils/react-keys";

export default function ListExportDialog({
  draft,
  progress,
  onClose,
}: {
  draft: ListDraft;
  /** The sort of this exact list so far; saved only in Misorter JSON. */
  progress?: ExportProgress | null;
  onClose: () => void;
}) {
  const [error, setError] = useState("");
  const [downloadStarted, setDownloadStarted] = useState(false);
  const [format, setFormat] = useState<TransferFormat>("json");
  const [copyState, setCopyState] = useState<"idle" | "copying" | "copied">(
    "idle"
  );
  const copyRevisionRef = useRef(0);
  useEffect(
    () => () => {
      copyRevisionRef.current++;
    },
    []
  );
  const result = useMemo(
    () => serializeList(draft, format, progress ?? undefined),
    [draft, format, progress]
  );
  const copy = async () => {
    if (!result.success || copyState === "copying") return;
    const request = ++copyRevisionRef.current;
    setCopyState("copying");
    setDownloadStarted(false);
    setError("");
    try {
      await navigator.clipboard.writeText(result.text);
      if (request === copyRevisionRef.current) setCopyState("copied");
    } catch {
      if (request !== copyRevisionRef.current) return;
      setCopyState("idle");
      setError(
        "Could not copy to the clipboard. Try again or download the file instead."
      );
    }
  };
  return (
    <Dialog open onClose={onClose} className="transfer-dialog">
      <div className="transfer-position">
        <DialogContent className="transfer-panel transfer-panel-small">
          <header className="transfer-header">
            <DialogTitle className="transfer-heading">
              Export input list
            </DialogTitle>
            <Description className="transfer-description">
              Save your input list for a backup, a spreadsheet, or another app.
            </Description>
          </header>
          <p className="transfer-description">
            {draft.items.length} items in their original input order.{" "}
            {progress && progress.decisions.length + progress.redo.length > 0
              ? "Misorter JSON also saves your sort progress, so importing it lets you resume."
              : "Rankings are not included."}
          </p>
          <Field className="transfer-field">
            <Label>Export format</Label>
            <NativeSelect
              className="transfer-input"
              value={format}
              onChange={(event) => {
                copyRevisionRef.current++;
                setCopyState("idle");
                setDownloadStarted(false);
                setFormat(event.target.value as TransferFormat);
                setError("");
              }}
            >
              <option value="json">Misorter JSON · exact backup</option>
              <option value="csv">CSV · spreadsheet</option>
              <option value="text">Plain text · items only</option>
            </NativeSelect>
            <Description className="transfer-help">
              {format === "json"
                ? "Preserves the title and item text exactly, including whitespace and duplicates."
                : format === "csv"
                  ? "Includes a title,value header and repeats the title in each row."
                  : "Items only; title not included."}
            </Description>
          </Field>
          {result.success &&
            result.notices?.map((notice) => (
              <p className="transfer-help" role="status" key={notice}>
                {notice}
              </p>
            ))}
          {!result.success && (
            <div role="alert">
              <p>Before exporting:</p>
              <ul className="transfer-errors">
                {withContentKeys(result.issues, (issue) =>
                  JSON.stringify(issue)
                ).map(({ key, item: issue }) => (
                  <li key={key}>
                    {issue.path?.join(".") || "List"}: {issue.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <ListTransferStatus
            tone={
              error
                ? "error"
                : copyState === "copied" || downloadStarted
                  ? "success"
                  : "info"
            }
            message={
              error ||
              (downloadStarted
                ? "Download started."
                : copyState === "copied"
                  ? `${format === "text" ? "Plain text" : format.toUpperCase()} copied to clipboard.`
                  : copyState === "copying"
                    ? "Copying to clipboard…"
                    : "")
            }
          />
          <div className="transfer-actions transfer-footer transfer-export-actions">
            <Button
              variant="outline"
              className="transfer-button"
              onClick={onClose}
            >
              Close
            </Button>
            <Button
              variant="outline"
              className="transfer-button transfer-icon-button"
              aria-label="Copy to clipboard"
              disabled={!result.success || copyState === "copying"}
              onClick={() => void copy()}
            >
              <Icon path="M9 5H6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9z" />
              Copy
            </Button>
            <Button
              className="transfer-button transfer-icon-button"
              aria-label={`Download ${format === "text" ? "TXT" : format.toUpperCase()}`}
              disabled={!result.success}
              onClick={() => {
                if (!result.success) return;
                copyRevisionRef.current++;
                setCopyState("idle");
                setDownloadStarted(false);
                try {
                  downloadList(
                    result.text,
                    result.mediaType,
                    draft.title,
                    format
                  );
                  setError("");
                  setDownloadStarted(true);
                } catch {
                  setError(
                    "The download could not be started. Your list is unchanged. Try downloading again."
                  );
                }
              }}
            >
              <Icon path={downloadPath} />
              Download
            </Button>
          </div>
        </DialogContent>
      </div>
    </Dialog>
  );
}
