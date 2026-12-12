import { Button } from "@/components/ui/button";
import { type RefObject, useState } from "react";
import { trendingTip } from "@/components/TrendingTip";

const invitesKey = "misorter:trending-invites:v1";
/** Arrivals that flicker the flame before trending lists are ever opened. */
const MAX_INVITES = 3;
let invitedThisVisit: boolean | undefined;

/**
 * Whether the flame should flicker on arrival: on the first few visits,
 * until trending lists have been opened. Counted once per page load.
 */
function shouldInvite() {
  if (invitedThisVisit !== undefined) return invitedThisVisit;
  invitedThisVisit = false;
  if (trendingTip.isDismissed()) return false;
  try {
    const shown = Number(localStorage.getItem(invitesKey)) || 0;
    if (shown >= MAX_INVITES) return false;
    localStorage.setItem(invitesKey, String(shown + 1));
    invitedThisVisit = true;
  } catch {
    // Without storage, skip the arrival flicker rather than repeat it.
  }
  return invitedThisVisit;
}

const Flame = () => (
  <svg
    className="featuredLists-flame"
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    <path
      className="featuredLists-flameOuter"
      d="M13 1.5c.6 3.2-.7 5.3-2.4 7.2C8.6 10.9 5 13 5 16.6a6.9 6.9 0 0 0 7 5.9 7 7 0 0 0 7-7c0-3-1.4-5.4-3.2-7.2-.2 1.6-.9 3-2.2 3.8.5-4.3-.1-8.3-.6-10.6z"
    />
    <path
      className="featuredLists-flameCore"
      d="M12.2 12.6c-.6 1.9-3.3 3.2-3.3 5.8a3.2 3.2 0 0 0 6.4.1c0-2-1.5-3.7-3.1-5.9z"
    />
  </svg>
);

const FeaturedListsToggle = ({
  toggleFeaturedLists,
  open,
  loading,
  failed,
  buttonRef,
}: {
  toggleFeaturedLists: () => void;
  open: boolean;
  loading: boolean;
  failed: boolean;
  buttonRef?: RefObject<HTMLButtonElement | null>;
}) => {
  const [invite] = useState(shouldInvite);
  const explore = () => {
    trendingTip.dismiss();
    buttonRef?.current?.focus();
    toggleFeaturedLists();
  };

  return (
    <div className="featuredLists-discovery">
      <Button
        ref={buttonRef}
        className="featuredLists"
        variant="outline"
        onClick={explore}
        data-invite={invite || undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-busy={loading}
        disabled={loading}
      >
        {loading ? (
          <span className="featuredLists-pending" aria-hidden="true">
            …
          </span>
        ) : (
          <Flame />
        )}
        {/* On the narrowest phones only "Trending" shows; the name stays
            "Trending lists". */}
        <span className="featuredLists-label">
          Trending<span className="featuredLists-labelTail"> lists</span>
        </span>
      </Button>
      {loading && (
        <span className="sr-only" role="status">
          Loading trending lists
        </span>
      )}
      {failed && (
        <div className="tipCallout featuredLists-callout" role="alert">
          <p>Couldn’t load trending lists.</p>
          <Button
            variant="ghost"
            className="tipCallout-action"
            onClick={explore}
          >
            Retry loading lists
          </Button>
        </div>
      )}
    </div>
  );
};

export default FeaturedListsToggle;
