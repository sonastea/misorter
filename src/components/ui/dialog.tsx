import {
  Dialog as DialogPrimitive,
  DialogBackdrop,
  DialogPanel,
  type DialogProps,
  type DialogPanelProps,
} from "@headlessui/react";
import type { ReactNode } from "react";

// Leave the positioning wrapper to the caller: import accepts file drops
// across the entire viewport, while the other dialogs can simply center.
export function Dialog({
  children,
  ...props
}: DialogProps & { children: ReactNode }) {
  return (
    <DialogPrimitive data-slot="dialog" {...props}>
      <DialogBackdrop data-slot="dialog-overlay" />
      {children}
    </DialogPrimitive>
  );
}

export function DialogContent(props: DialogPanelProps) {
  return <DialogPanel data-slot="dialog-content" {...props} />;
}
