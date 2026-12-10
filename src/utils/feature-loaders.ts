import * as urls from "virtual:feature-urls";

/**
 * Feature stylesheets (sort.css, import.css) are linked by Vite's preload
 * wrapper around the first `import()`. A link that failed (offline) stays
 * in the document, so the retry below requests it again at a fresh URL
 * before mounting the feature. A failed link still has an (empty) `sheet`
 * in Chromium, so failures are recorded as they happen.
 */
const failedStylesheets = new Set<HTMLLinkElement>();
if (typeof document !== "undefined") {
  document.addEventListener(
    "error",
    ({ target }) => {
      if (target instanceof HTMLLinkElement && target.rel === "stylesheet")
        failedStylesheets.add(target);
    },
    // Load errors don't bubble.
    true
  );
}

function reloadFailedStylesheets(attempt: number) {
  const failed = [...failedStylesheets];
  failedStylesheets.clear();
  return Promise.all(
    failed
      .filter((link) => link.isConnected)
      .map(
        (link) =>
          new Promise<void>((resolve, reject) => {
            const fresh = document.createElement("link");
            fresh.rel = "stylesheet";
            fresh.crossOrigin = link.crossOrigin;
            fresh.href = `${link.href.split("?")[0]}?retry=${attempt}`;
            fresh.addEventListener("load", () => {
              link.remove();
              resolve();
            });
            fresh.addEventListener("error", () => {
              // Keep the original; the next attempt tries again.
              fresh.remove();
              failedStylesheets.delete(fresh);
              failedStylesheets.add(link);
              reject(new Error(`Unable to load ${fresh.href}`));
            });
            link.after(fresh);
          })
      )
  );
}

/** Native module maps cache failed fetches; retry a fresh entry URL, never reload the document. */
function retryable<T>(load: () => Promise<T>, url: string) {
  let pending: Promise<T> | undefined;
  let attempt = 0;
  return () => {
    pending ??= (
      attempt === 0
        ? load()
        : reloadFailedStylesheets(attempt).then(
            () =>
              import(/* @vite-ignore */ `${url}?retry=${attempt}`) as Promise<T>
          )
    ).catch((error: unknown) => {
      pending = undefined;
      attempt++;
      throw error;
    });
    return pending;
  };
}

export const loadImport = retryable(
  () => import("@/components/ListImportDialog"),
  urls.ListImportDialog
);
export const loadExport = retryable(
  () => import("@/components/ListExportDialog"),
  urls.ListExportDialog
);
export const loadSort = retryable(() => import("@/components/Sort"), urls.Sort);
export const loadPoll = retryable(
  () => import("@/components/CreatePollButton"),
  urls.CreatePollButton
);
export const loadToaster = retryable(
  () => import("@/components/Toaster"),
  urls.Toaster
);
