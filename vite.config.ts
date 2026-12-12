import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { featureUrls } from "./scripts/feature-urls-plugin";
import { homepagePreload } from "./scripts/homepage-preload-plugin";
import { immutableAssetHeaders } from "./scripts/immutable-headers-plugin";

export default defineConfig({
  build: {
    manifest: process.env.BUNDLE_ANALYSIS === "1",
    rolldownOptions: {
      output: {
        // Vendor code gets its own long-lived chunks, so an app edit rehashes
        // only app chunks (and their importers) while React, the router and
        // the data layer stay cached (public/_headers marks them immutable).
        // Higher priority claims a module first.
        codeSplitting: {
          groups: [
            {
              name: "react",
              test: /node_modules[\\/](?:react|react-dom|scheduler|use-sync-external-store)[\\/]/,
              priority: 40,
            },
            {
              // Shared by the loaders and the toast wrapper; stable code that
              // shouldn't travel with the loaders' changing URLs.
              name: "retry-import",
              test: /(?:\/utils\/retry-import\.ts|^\0vite\/preload-helper\.js)$/,
              priority: 36,
            },
            {
              // The feature loaders name every feature chunk by its hashed URL
              // (dynamic imports and the retry URLs), so they change with any
              // feature. Kept apart in a tiny chunk, that churn doesn't
              // rehash the shared feature-loading chunk below.
              name: "feature-loaders",
              test: /(?:^\0virtual:feature-urls|\/utils\/feature-loaders\.ts)$/,
              priority: 35,
            },
            {
              name: "router",
              test: /node_modules[\\/]@tanstack[\\/](?:react-router|router-core|history|store|react-store)[\\/]/,
              priority: 30,
            },
            {
              name: "query",
              test: /node_modules[\\/](?:@tanstack[\\/](?:query-core|react-query)|@trpc[\\/][^\\/]+|superjson|copy-anything|is-what)[\\/]/,
              priority: 20,
            },
            {
              // The parser worker shares validation, never React or the editor.
              name: "schema",
              test: /\/utils\/list-transfer\/schema\.ts$/,
              priority: 15,
            },
            {
              // All static dependencies of a deferred feature must already be
              // loaded. This keeps retrying its entry URL sufficient after a
              // failed native import. Keep the shared controls together rather
              // than making separate startup requests for each field type.
              name: "feature-loading",
              test: (id) =>
                /\/utils\/(?:notice|react-keys|sort-engine)\.ts$/.test(id) ||
                /\/components\/(?:ConfirmModal|Icon|ListTransferStatus|ThemeToggle|ui\/(?:button|dialog|fields))\.tsx$/.test(
                  id
                ) ||
                /\/@headlessui\/react\/dist\/components\/(?:button|field|input|radio-group|select|switch|textarea)\//.test(
                  id
                ),
              priority: 10,
            },
            {
              // Shared by the editor and its deferred features, not admin.
              name: "editor-shared",
              test: /\/(?:components\/(?:FeatureLoadStatus|ListPager)\.tsx|hooks\/useFeatureRequest\.ts|utils\/(?:sort-progress|tip-dismissal|list-transfer\/draft)\.ts)$/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  plugins: [
    featureUrls(),
    homepagePreload(),
    immutableAssetHeaders(),
    ...(process.env.BUNDLE_ANALYSIS === "1"
      ? [
          {
            name: "module-inventory",
            generateBundle(_options, bundle) {
              this.emitFile({
                type: "asset",
                fileName: "module-inventory.json",
                source: JSON.stringify(
                  Object.fromEntries(
                    Object.entries(bundle)
                      .filter(([, output]) => output.type === "chunk")
                      .map(([file, output]) => [
                        file,
                        output.type === "chunk"
                          ? Object.keys(output.modules)
                          : [],
                      ])
                  ),
                  null,
                  2
                ),
              });
            },
          } satisfies import("vite").Plugin,
        ]
      : []),
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
    }),
    react(),
  ],
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    // Pin to IPv4 loopback: on macOS "localhost" resolves to ::1 only, which
    // SSH port forwards to 127.0.0.1/0.0.0.0 cannot reach. Still loopback-only.
    host: "127.0.0.1",
    port: 3000,
    proxy: {
      "/trpc": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
      },
      // The admin API path (behind Cloudflare Access in production).
      "/admin/trpc": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
      },
    },
  },
});
