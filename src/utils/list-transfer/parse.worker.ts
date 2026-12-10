/**
 * Parses and validates a list off the main thread: a 1 MiB CSV can take
 * long enough to freeze the import dialog. Same code as the main thread,
 * so results and diagnostics are identical.
 */
import { parseList } from "@/utils/list-transfer/adapters";
import { validateDraft } from "@/utils/list-transfer/schema";
import type {
  ParseRequest,
  ParseResponse,
} from "@/utils/list-transfer/parse-client";

const respond = (message: ParseResponse) => self.postMessage(message);

self.onmessage = async ({ data }: MessageEvent<ParseRequest>) => {
  try {
    const result = await parseList(data.input, data.options);
    respond({
      id: data.id,
      result,
      validation: result.draft && validateDraft(result.draft),
    });
  } catch (error) {
    respond({ id: data.id, error: String(error) });
  }
};
