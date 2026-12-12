/**
 * Parses and validates a list off the main thread: a 1 MiB CSV can take
 * long enough to freeze the import dialog. Same code as the main thread,
 * so results and diagnostics are identical.
 */
import { parseCsv } from "@/utils/list-transfer/csv-parse";
import { readListSource } from "@/utils/list-transfer/schema";
import type {
  ParseRequest,
  ParseResponse,
} from "@/utils/list-transfer/parse-client";

const respond = (message: ParseResponse) => self.postMessage(message);

self.onmessage = ({ data }: MessageEvent<ParseRequest>) => {
  try {
    const { text, issue } = readListSource(data.input);
    respond({
      id: data.id,
      result: issue
        ? { success: false, format: "csv", issues: [issue] }
        : parseCsv(text, data.options),
    });
  } catch (error) {
    respond({ id: data.id, error: String(error) });
  }
};
