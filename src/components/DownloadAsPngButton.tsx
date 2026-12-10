import { Button } from "@headlessui/react";
import { useRef, useState } from "react";
import resultsPngUrl from "virtual:feature-urls/ResultsPng";
import { toast } from "@/utils/notify";
import { retryable } from "@/utils/retry-import";
import type { ResultRow } from "@/utils/sort-engine";

// Its own URL module: the shared one changes with every feature chunk.
const loadResultsPng = retryable(
  () => import("@/utils/results-png"),
  resultsPngUrl
);

/** Start loading the renderer once someone heads for the button. */
const preload = () => {
  loadResultsPng().catch(() => {
    // Reported when they press it; the press retries.
  });
};

type Status =
  | { kind: "idle" }
  | { kind: "busy"; progress: number }
  | { kind: "error"; message: string };

/**
 * Downloads the ranking as PNG. The renderer loads on intent (hover, focus
 * or press), so the results never wait on it, and a failed load (offline)
 * stays inside this control, ready to retry.
 */
const DownloadAsPngButton = ({
  rows,
  title,
}: {
  rows: readonly ResultRow[];
  title: string;
}) => {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const busyRef = useRef(false);

  const exportToPng = async () => {
    if (busyRef.current) return;
    if (rows.length === 0) {
      toast.error("Nothing to export yet.");
      return;
    }
    busyRef.current = true;
    setStatus({ kind: "busy", progress: 0 });
    let module;
    try {
      module = await loadResultsPng();
    } catch {
      busyRef.current = false;
      setStatus({
        kind: "error",
        message:
          "Couldn’t load the image export. Check your connection and try again.",
      });
      return;
    }
    try {
      const pages = await module.downloadResultsPng(
        rows,
        title,
        (done, total) =>
          setStatus({
            kind: "busy",
            progress: Math.floor((done * 100) / total),
          })
      );
      setStatus({ kind: "idle" });
      if (pages > 1) {
        toast.success(
          `Saved ${pages} PNG pages in a ZIP file, ${rows.length.toLocaleString()} items in all.`
        );
      }
    } catch (error) {
      console.error(error);
      setStatus({
        kind: "error",
        message: "Couldn’t create the image. Try again.",
      });
    } finally {
      busyRef.current = false;
    }
  };

  const busy = status.kind === "busy";
  return (
    <>
      <Button
        className="sort-export"
        type="button"
        aria-disabled={busy}
        aria-busy={busy}
        onPointerEnter={preload}
        onFocus={preload}
        onClick={() => void exportToPng()}
      >
        Download as png
      </Button>
      <p
        className="sort-exportStatus"
        role="status"
        data-error={status.kind === "error" || undefined}
      >
        {status.kind === "busy" && `Preparing image… ${status.progress}%`}
        {status.kind === "error" && status.message}
      </p>
    </>
  );
};

export default DownloadAsPngButton;
