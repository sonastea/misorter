import * as urls from "virtual:feature-urls";
import { retryable } from "@/utils/retry-import";

export const loadImport = retryable(
  () => import("@/components/ListImportDialog"),
  urls.ListImportDialog
);
export const loadExport = retryable(
  () => import("@/components/ListExportDialog"),
  urls.ListExportDialog
);
export const loadSort = retryable(() => import("@/components/Sort"), urls.Sort);
export const loadTour = retryable(
  () => import("@/components/QuickTour"),
  urls.QuickTour
);
export const loadPoll = retryable(
  () => import("@/components/CreatePollButton"),
  urls.CreatePollButton
);
