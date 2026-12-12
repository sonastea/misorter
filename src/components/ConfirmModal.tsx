import { Description, DialogTitle } from "@headlessui/react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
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
  return (
    <Dialog
      className="confirmModal-dialog"
      open={open}
      role={required ? "alertdialog" : "dialog"}
      onClose={required ? () => {} : onCancel}
    >
      <div className="confirmModal-modal">
        <DialogContent className="confirmModal-panel">
          <DialogTitle aria-label={title} className="confirmModal-title">
            {title}
          </DialogTitle>
          <Description as="div" className="confirmModal-description">
            {message}
          </Description>

          <div className="confirmModal-buttonContainer">
            <Button variant="ghost" onClick={onCancel}>
              {cancelLabel ?? "Cancel"}
            </Button>
            <Button onClick={onConfirm}>{confirmLabel ?? "Yes"}</Button>
          </div>
        </DialogContent>
      </div>
    </Dialog>
  );
};

export default ConfirmModal;
