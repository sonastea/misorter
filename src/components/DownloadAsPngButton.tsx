import { Button } from "@headlessui/react";
import { useRef, useState } from "react";
import { toast } from "@/utils/notify";
import type { ResultRow } from "@/utils/sort-engine";
import { renderResultPages } from "@/utils/results-png";
import { zipStore } from "@/utils/zip";

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  try {
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    // Revoke once the browser has taken the download.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

const baseName = () =>
  `misorter-results-${new Date().toLocaleString("default", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })}`;

/**
 * Downloads the ranking as one PNG, or, when it needs more than one
 * readable page, as a ZIP of numbered PNG pages.
 */
const DownloadAsPngButton = ({ rows }: { rows: readonly ResultRow[] }) => {
  const [progress, setProgress] = useState<number | null>(null);
  const busyRef = useRef(false);

  const exportToPng = async () => {
    if (busyRef.current) return;
    if (rows.length === 0) {
      toast.error("Nothing to export yet.");
      return;
    }
    busyRef.current = true;
    setProgress(0);
    try {
      const pages = await renderResultPages(rows, (done, total) =>
        setProgress(Math.floor((done * 100) / total))
      );
      const name = baseName();
      if (pages.length === 1) {
        download(pages[0].blob, `${name}.png`);
      } else {
        const digits = String(pages.length).length;
        const entries = await Promise.all(
          pages.map(async ({ blob }, index) => ({
            name: `misorter-results-page-${String(index + 1).padStart(digits, "0")}.png`,
            data: new Uint8Array(await blob.arrayBuffer()),
          }))
        );
        download(zipStore(entries), `${name}.zip`);
        toast.success(
          `Saved ${pages.length} PNG pages in a ZIP file, ${rows.length.toLocaleString()} items in all.`
        );
      }
    } catch (error) {
      console.error(error);
      toast.error("Unable to export PNG.");
    } finally {
      busyRef.current = false;
      setProgress(null);
    }
  };

  const busy = progress !== null;
  return (
    <>
      <Button
        className="sort-export"
        type="button"
        aria-disabled={busy}
        aria-busy={busy}
        onClick={() => void exportToPng()}
      >
        Download as png
      </Button>
      <p className="sort-exportStatus" role="status">
        {busy && `Preparing image… ${progress}%`}
      </p>
    </>
  );
};

export default DownloadAsPngButton;
