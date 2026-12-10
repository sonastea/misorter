import { Button } from "@headlessui/react";
import { type RefObject } from "react";
import { rememberTrendingTipDismissal } from "@/components/TrendingTip";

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
  const explore = () => {
    rememberTrendingTipDismissal();
    buttonRef?.current?.focus();
    toggleFeaturedLists();
  };

  return (
    <div className="featuredLists-discovery">
      <Button
        ref={buttonRef}
        className="toggle featuredLists group"
        type="button"
        onClick={explore}
        title="Explore trending lists"
        aria-label="Explore trending lists"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-busy={loading}
        disabled={loading}
      >
        <span className="toggleIcon" aria-hidden="true">
          {loading ? "…" : "🔥"}
        </span>
      </Button>
      {loading && (
        <span className="sr-only" role="status">
          Loading trending lists
        </span>
      )}
      {failed && (
        <div className="featuredLists-callout" role="alert">
          <p>Couldn’t load trending lists.</p>
          <Button className="home-start" onClick={explore}>
            Retry loading lists
          </Button>
        </div>
      )}
    </div>
  );
};

export default FeaturedListsToggle;
