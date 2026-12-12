/** Remember each tip independently, even when local storage is blocked. */
export function tipDismissal(
  key: string,
  wasDismissed = (value: string | null): boolean => value === "true"
) {
  let dismissedThisVisit = false;
  return {
    isDismissed() {
      if (dismissedThisVisit) return true;
      try {
        return wasDismissed(localStorage.getItem(key));
      } catch {
        return false;
      }
    },
    dismiss() {
      if (dismissedThisVisit) return;
      dismissedThisVisit = true;
      try {
        localStorage.setItem(key, "true");
      } catch {
        // The in-memory dismissal still lasts for this visit.
      }
    },
  };
}
