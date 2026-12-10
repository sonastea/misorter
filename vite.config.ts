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
        // All static dependencies of a deferred feature must already be loaded.
        // This keeps retrying its entry URL sufficient after a failed native import.
        manualChunks(id) {
          if (
            /\/(?:utils\/(?:feature-loaders|react-keys|sort-engine)\.ts|components\/(?:ConfirmModal|ListTransferStatus)\.tsx|select\/select\.js|hooks\/use-resolve-button-type\.js|@headlessui\/react\/dist\/utils\/bugs\.js|sonner\/dist\/index\.mjs)$/.test(
              id
            )
          )
            return "feature-loading";
        },
      },
    },
  },
  // The list parser worker loads csv-parse on demand, which needs ES output.
  worker: { format: "es" },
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
