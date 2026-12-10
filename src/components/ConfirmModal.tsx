import {
  Description,
  Dialog,
  DialogPanel,
  DialogTitle,
} from "@headlessui/react";
import { type ReactNode } from "react";

const ConfirmModal = ({
  title,
  message,
  onCancel,
  onConfirm,
  open,
  cancelLabel,
  confirmLabel,
  required = false,
}: {
  title: string;
  message: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
  open: boolean;
  cancelLabel?: string;
  confirmLabel?: string;
  /**
   * Both buttons are real choices: Escape and clicks outside don't close
   * it, and it is announced as an alert dialog.
   */
  required?: boolean;
}) => {
  const handleCancel = () => {
    onCancel();
  };

  const handleConfirm = () => {
    onConfirm();
  };

  return (
    <Dialog
      className="confirmModal-dialog"
      open={open}
      role={required ? "alertdialog" : "dialog"}
      onClose={required ? () => {} : handleCancel}
    >
      {/* The backdrop, rendered as a fixed sibling to the panel container */}
      <div className="confirmModal-backdrop" aria-hidden="true" />

      {/* Full-screen container to center the panel */}
      <div className="confirmModal-modal">
        <DialogPanel className="confirmModal-panel">
          <DialogTitle aria-label={title} className="confirmModal-title">
            {title}
          </DialogTitle>
          <Description as="div" className="confirmModal-description">
            {message}
          </Description>

          <div className="confirmModal-buttonContainer">
            <button
              aria-label={cancelLabel ? undefined : "Cancel Button"}
              className="confirmModal-cancel"
              onClick={handleCancel}
            >
              {cancelLabel ?? "Cancel"}
            </button>
            <button
              aria-label={confirmLabel ? undefined : "Confirm Button"}
              className="confirmModal-confirm"
              onClick={handleConfirm}
            >
              {confirmLabel ?? "Yes"}
            </button>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
};

export default ConfirmModal;
