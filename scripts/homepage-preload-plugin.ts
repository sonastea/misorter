import type { Plugin } from "vite";

/**
 * Discover hashed route chunks at build time without eagerly importing the
 * route. For a shared list (`/?list=<label>`), also start its `listing.get`
 * request while the app boots, as a preload the app's own fetch consumes.
 */
export function homepagePreload(): Plugin {
  let base = "/";
  let api = "";
  return {
    name: "homepage-preload",
    apply: "build",
    configResolved(config) {
      base = config.base;
      // Same origin unless VITE_API_URL is set, as in src/utils/trpc.ts.
      const host = config.env.VITE_API_URL as string | undefined;
      api = host ? `https://${host}` : "";
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, { bundle }) {
        if (!bundle) return;
        const home = Object.values(bundle).find(
          (output) =>
            output.type === "chunk" &&
            Object.keys(output.modules).some((id) =>
              id.endsWith("/src/routes/index.tsx?tsr-split=component")
            )
        );
        if (!home) throw new Error("Homepage split chunk was not found");

        const files = new Set<string>();
        const visit = (file: string) => {
          if (files.has(file)) return;
          const chunk = bundle[file];
          if (chunk?.type !== "chunk") return;
          files.add(file);
          // Only static dependencies: optional features stay deferred.
          chunk.imports.forEach(visit);
        };
        visit(home.fileName);
        return [
          {
            tag: "script",
            injectTo: "head-prepend",
            // The SPA shell also serves login/admin URLs. Don't preload Home there.
            children: `if (location.pathname === ${JSON.stringify(new URL(base, "https://build.invalid").pathname)}) {
  for (const href of ${JSON.stringify([...files].map((file) => `${base}${file}`))}) {
    if (document.querySelector('link[rel="modulepreload"][href="' + href + '"]')) continue;
    const link = document.createElement("link");
    link.rel = "modulepreload";
    link.crossOrigin = "";
    link.href = href;
    document.head.appendChild(link);
  }
  ${sharedListPreload(api)}
}`,
          },
        ];
      },
    },
  };
}

/**
 * The exact unbatched GET that tRPC's httpLink sends for
 * `listing.get({ label })` (superjson input, see src/utils/trpc.ts), as a
 * fetch preload: same URL, CORS mode and same-origin credentials as the
 * app's fetch, so Chromium hands the response to it and React Query still
 * owns the data. Only labels the router passes through unchanged qualify:
 * TanStack Router turns numbers, booleans and JSON-looking values into
 * other types (router-core searchParams/qss), which wouldn't match.
 */
function sharedListPreload(api: string) {
  return `const lists = new URLSearchParams(location.search).getAll("list");
  const label = lists.length === 1 ? lists[0] : "";
  let exact = label !== "" && label !== "true" && label !== "false" && !(+label * 0 === 0 && +label + "" === label);
  if (exact && /^(?:\\s|["[{\\d-]|fa|nu|tr)/.test(label)) {
    try { JSON.parse(label); exact = false; } catch {}
  }
  if (exact) {
    const link = document.createElement("link");
    link.rel = "preload";
    link.as = "fetch";
    link.crossOrigin = "anonymous";
    link.href = ${JSON.stringify(`${api}/trpc/listing.get?input=`)} + encodeURIComponent(JSON.stringify({ json: { label } }));
    document.head.appendChild(link);
  }`;
}
