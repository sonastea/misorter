import { useQuery } from "@tanstack/react-query";
import { trpc } from "@utils/trpc";
import { useEffect, useState } from "react";
import { type NoticeType, noticeTypes } from "@/utils/notice";

/**
 * The last active notice, kept on this device. A notice fetched after the
 * first paint pushed the whole page down (a layout shift on every visit
 * while one is active); with the stored copy, the banner is there from the
 * first paint and the request only confirms or replaces it.
 */
const storageKey = "misorter:notice:v1";
type StoredNotice = {
  message: string;
  type: NoticeType;
  /** Milliseconds; a stored notice past its end is not shown. */
  expiresAt: number | null;
};

function readStoredNotice(): StoredNotice | undefined {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(storageKey) ?? "null"
    );
    if (
      stored &&
      typeof stored === "object" &&
      "message" in stored &&
      typeof stored.message === "string" &&
      "type" in stored &&
      noticeTypes.includes(stored.type as NoticeType) &&
      "expiresAt" in stored &&
      (stored.expiresAt === null ||
        (typeof stored.expiresAt === "number" && stored.expiresAt > Date.now()))
    ) {
      return stored as StoredNotice;
    }
  } catch {
    // Unavailable or corrupt storage: wait for the request.
  }
  return undefined;
}

function storeNotice(notice: StoredNotice | null) {
  try {
    if (notice) localStorage.setItem(storageKey, JSON.stringify(notice));
    else localStorage.removeItem(storageKey);
  } catch {
    // The banner still shows; it just isn't remembered.
  }
}

const typeClasses: Record<NoticeType, string> = {
  warning: "notice-banner-warning",
  error: "notice-banner-error",
  success: "notice-banner-success",
  info: "notice-banner-info",
};

const NoticeBanner = () => {
  const [dismissed, setDismissed] = useState(false);
  const [stored] = useState(readStoredNotice);

  const { data, isSuccess } = useQuery({
    ...trpc.notice.getActive.queryOptions(),
    refetchInterval: 60000, // Refetch every minute to check for new notices
  });

  const fetched = data && {
    message: data.message,
    type: data.type,
    expiresAt: data.expiresAt ? new Date(data.expiresAt).getTime() : null,
  };
  const fetchedKey = isSuccess ? JSON.stringify(fetched ?? null) : undefined;
  useEffect(() => {
    if (fetchedKey === undefined) return;
    storeNotice(JSON.parse(fetchedKey) as StoredNotice | null);
  }, [fetchedKey]);

  // Offline or failing, the stored notice stays up.
  const notice = isSuccess ? fetched : stored;
  if (!notice || dismissed) {
    return null;
  }

  return (
    <div className={`notice-banner ${typeClasses[notice.type]}`}>
      <div className="notice-banner-content">
        <p className="notice-banner-message">{notice.message}</p>
        <button
          onClick={() => setDismissed(true)}
          className="notice-banner-dismiss"
          aria-label="Dismiss notice"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            stroke="currentColor"
            className="notice-banner-dismiss-icon"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      </div>
    </div>
  );
};

export default NoticeBanner;
