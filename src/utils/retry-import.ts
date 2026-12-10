/**
 * Retrying a failed dynamic import without reloading the page. Kept apart
 * from the loaders, whose hashed chunk URLs change with every feature, so
 * modules that only need this helper stay cached across app edits.
 */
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

const linkedStylesheets = () =>
  new Set(
    typeof document === "undefined"
      ? []
      : document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')
  );

/**
 * Requests this feature's failed stylesheets again, each as a copy of the
 * original link (keeping its attributes) at a fresh URL. `links` is
 * updated in place with the copies that load.
 */
function reloadFailedStylesheets(links: HTMLLinkElement[], attempt: number) {
  return Promise.all(
    links.map(
      (link, index) =>
        new Promise<void>((resolve, reject) => {
          if (!failedStylesheets.has(link) || !link.isConnected) {
            resolve();
            return;
          }
          const fresh = link.cloneNode() as HTMLLinkElement;
          fresh.href = `${link.href.split("?")[0]}?retry=${attempt}`;
          fresh.addEventListener("load", () => {
            failedStylesheets.delete(link);
            link.remove();
            links[index] = fresh;
            resolve();
          });
          fresh.addEventListener("error", () => {
            // Keep the original; the next attempt tries again.
            fresh.remove();
            failedStylesheets.delete(fresh);
            reject(new Error(`Unable to load ${fresh.href}`));
          });
          link.after(fresh);
        })
    )
  );
}

/** Native module maps cache failed fetches; retry a fresh entry URL, never reload the document. */
export function retryable<T>(load: () => Promise<T>, url: string) {
  let pending: Promise<T> | undefined;
  let attempt = 0;
  // The stylesheets Vite linked for this feature: a retry requests only
  // these, so another feature's failed stylesheet never blocks this one.
  const ownStylesheets: HTMLLinkElement[] = [];
  const firstLoad = () => {
    // The preload wrapper links a feature's CSS synchronously on import().
    const before = linkedStylesheets();
    const loading = load();
    for (const link of linkedStylesheets())
      if (!before.has(link)) ownStylesheets.push(link);
    return loading;
  };
  return () => {
    pending ??= (
      attempt === 0
        ? firstLoad()
        : reloadFailedStylesheets(ownStylesheets, attempt).then(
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
