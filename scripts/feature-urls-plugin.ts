import { resolve } from "node:path";
import type { Plugin } from "vite";

/**
 * Emit the same chunks as the explicit imports, exposing their URLs for
 * native-import retry: `virtual:feature-urls` for the feature loaders, and
 * `virtual:feature-urls/<Name>` for a loader that needs only its own URL
 * (so its importers don't change whenever another feature does).
 */
export function featureUrls(): Plugin {
  let build = false;
  let root = "";
  return {
    name: "feature-urls",
    configResolved(config) {
      build = config.command === "build";
      root = config.root;
    },
    resolveId(id) {
      if (
        id === "virtual:feature-urls" ||
        id.startsWith("virtual:feature-urls/")
      )
        return `\0${id}`;
    },
    load(id) {
      const url = (name: string, source = `/src/components/${name}.tsx`) => {
        return build
          ? `import.meta.ROLLUP_FILE_URL_${this.emitFile({ type: "chunk", id: resolve(root, source.slice(1)) })}`
          : JSON.stringify(source);
      };
      if (id === "\0virtual:feature-urls")
        return [
          "ListImportDialog",
          "ListExportDialog",
          "QuickTour",
          "Sort",
          "CreatePollButton",
        ]
          .map((name) => `export const ${name} = ${url(name)};`)
          .join("\n");
      const single = /^\0virtual:feature-urls\/(\w+)$/.exec(id)?.[1];
      if (single === "Toaster") return `export default ${url(single)};`;
      if (single === "ResultsPng")
        return `export default ${url(single, "/src/utils/results-png.ts")};`;
      // Build the module worker as a second entry in the same graph. Its
      // imports can then reuse the page's CSV reader and validation chunks.
      if (single === "ParseWorker")
        return `export default ${url(single, "/src/utils/list-transfer/parse.worker.ts")};`;
    },
  };
}
