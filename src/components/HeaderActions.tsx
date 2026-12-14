import { DialogTitle, Transition } from "@headlessui/react";
import ThemeToggle from "@/components/ThemeToggle";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  Fragment,
  lazy,
  type RefObject,
  Suspense,
  useEffect,
  useId,
  useState,
  useRef,
  useSyncExternalStore,
} from "react";

const SupportFormContent = lazy(
  () => import("@/components/SupportFormContent")
);

function SupportFormSkeleton() {
  return (
    <div className="supportForm-loading" role="status">
      <span className="supportForm-loadingLabel">Loading support form</span>
      <div aria-hidden="true">
        <div className="supportForm-typeToggle">
          <div className="supportForm-skeleton supportForm-skeleton-tab" />
          <div className="supportForm-skeleton supportForm-skeleton-tab" />
        </div>
        <div className="supportForm-form">
          <div className="supportForm-skeleton supportForm-skeleton-label" />
          <div className="supportForm-skeleton supportForm-skeleton-control" />
          <div className="supportForm-skeleton supportForm-skeleton-label" />
          <div className="supportForm-skeleton supportForm-skeleton-message" />
          <div className="supportForm-skeleton supportForm-skeleton-label" />
          <div className="supportForm-skeleton supportForm-skeleton-control" />
          <div className="supportForm-skeleton supportForm-skeleton-note" />
          <div className="supportForm-skeleton supportForm-skeleton-control" />
        </div>
      </div>
    </div>
  );
}

const compactQuery = "(max-width: 600px), (max-height: 500px)";
function subscribe(onChange: () => void) {
  const media = window.matchMedia(compactQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

// CSS anchors this panel to the header. Keep Popover and Floating UI in the
// deferred Twitch poll, which needs collision-aware positioning.
function CompactOptions({
  onTour,
  triggerRef,
  openSupport,
}: {
  onTour?: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
  openSupport: () => void;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    function dismissOutside(event: Event) {
      if (
        event.target instanceof Node &&
        !containerRef.current?.contains(event.target)
      )
        setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [open, triggerRef]);

  return (
    <div ref={containerRef} className="home-more">
      <Button
        ref={triggerRef}
        variant="outline"
        size="icon"
        className="home-moreButton"
        aria-label="More options"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
      >
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <circle cx="5" cy="12" r="2" />
          <circle cx="12" cy="12" r="2" />
          <circle cx="19" cy="12" r="2" />
        </svg>
      </Button>
      {open && (
        <div id={panelId} className="home-morePanel">
          <div className="home-themeRow">
            Theme <ThemeToggle />
          </div>
          {onTour && (
            <Button
              variant="ghost"
              aria-haspopup="dialog"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
                onTour();
              }}
            >
              Quick tour
            </Button>
          )}
          <Button
            variant="ghost"
            aria-haspopup="dialog"
            onClick={() => {
              setOpen(false);
              openSupport();
            }}
          >
            Help &amp; Feedback
          </Button>
        </div>
      )}
    </div>
  );
}

const HeaderActions = ({ onTour }: { onTour?: () => void }) => {
  const compact = useSyncExternalStore(
    subscribe,
    () => window.matchMedia(compactQuery).matches
  );
  const [isOpen, setIsOpen] = useState(false);
  // Only mount the lazy contents after first use, then retain unfinished drafts.
  const [hasOpened, setHasOpened] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const openSupport = () => {
    setHasOpened(true);
    setIsOpen(true);
  };

  return (
    <>
      {compact ? (
        <CompactOptions
          triggerRef={triggerRef}
          openSupport={openSupport}
          onTour={onTour}
        />
      ) : (
        <>
          <ThemeToggle />
          {onTour && (
            <Button
              className="home-tourTrigger"
              variant="outline"
              aria-haspopup="dialog"
              onClick={onTour}
            >
              Quick tour
            </Button>
          )}
          <div className="supportForm-container">
            <Button
              ref={triggerRef}
              variant="outline"
              className="supportForm-trigger"
              aria-haspopup="dialog"
              onClick={openSupport}
            >
              Help &amp; Feedback
            </Button>
          </div>
        </>
      )}

      {hasOpened && (
        <Transition
          appear
          show={isOpen}
          as={Fragment}
          unmount={false}
          afterLeave={() => triggerRef.current?.focus({ preventScroll: true })}
        >
          <Dialog
            className="supportForm-dialog"
            onClose={() => setIsOpen(false)}
            unmount={false}
          >
            <div className="supportForm-panelContainer">
              <DialogContent className="supportForm-panel">
                <div className="supportForm-headerRow">
                  <DialogTitle as="h3" className="supportForm-title">
                    Help & Feedback Form
                  </DialogTitle>
                  <Button
                    variant="ghost"
                    size="sm"
                    autoFocus
                    className="supportForm-close"
                    onClick={() => setIsOpen(false)}
                    aria-label="Close support form"
                  >
                    Close
                  </Button>
                </div>

                <Suspense fallback={<SupportFormSkeleton />}>
                  <SupportFormContent onClose={() => setIsOpen(false)} />
                </Suspense>
              </DialogContent>
            </div>
          </Dialog>
        </Transition>
      )}
    </>
  );
};

export default HeaderActions;
