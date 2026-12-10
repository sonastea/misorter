/**
 * Sonner, loaded on the first notification (see src/utils/notify.ts):
 * most visits never show a toast. A feature entry of its own, so a failed
 * download can be retried at a fresh URL like the other features.
 */
import { Toaster as SonnerToaster, toast } from "sonner";

export { toast };

export default function Toaster() {
  return (
    <SonnerToaster
      position="top-right"
      toastOptions={{ duration: 1000 }}
      closeButton
    />
  );
}
