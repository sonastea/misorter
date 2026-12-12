import { DialogTitle, Transition } from "@headlessui/react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Fragment, lazy, Suspense, useState, useRef } from "react";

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

const SupportForm = () => {
  const [isOpen, setIsOpen] = useState(false);
  // Only mount the lazy contents after first use, then retain unfinished drafts.
  const [hasOpened, setHasOpened] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <div className="supportForm-container">
      <Button
        ref={triggerRef}
        variant="outline"
        className="supportForm-trigger"
        aria-haspopup="dialog"
        onClick={() => {
          setHasOpened(true);
          setIsOpen(true);
        }}
      >
        {/* On the narrowest phones only "Help" shows; the name stays
            "Help & Feedback". */}
        <span>
          Help<span className="supportForm-labelTail"> & Feedback</span>
        </span>
      </Button>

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
    </div>
  );
};

export default SupportForm;
