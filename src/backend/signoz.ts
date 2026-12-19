import * as v from "valibot";

// Keep collector credentials out of the request URL.
const endpointSchema = v.object({
  url: v.pipe(
    v.string(),
    v.url(),
    v.check((value) => {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    })
  ),
  token: v.pipe(v.string(), v.regex(/^[A-Za-z0-9._~+/-]+=*$/)),
});

export const attribute = (key: string, stringValue: string) => ({
  key,
  value: { stringValue },
});

type LogRecord = {
  timeUnixNano: string;
  severityText: string;
  body: { stringValue: string };
  attributes: ReturnType<typeof attribute>[];
};

export async function sendLog(config: string, record: LogRecord) {
  const { url: endpoint, token } = v.parse(endpointSchema, JSON.parse(config));
  const response = await fetch(endpoint, {
    method: "POST",
    // Never follow a redirect with the bearer token.
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      resourceLogs: [
        {
          resource: {
            attributes: [attribute("service.name", "misorter")],
          },
          scopeLogs: [{ logRecords: [record] }],
        },
      ],
    }),
  });
  if (!response.ok) throw new Error("Collector rejected log");
  const result: { partialSuccess?: { rejectedLogRecords?: string } } =
    await response.json();
  if (Number(result.partialSuccess?.rejectedLogRecords) > 0)
    throw new Error("Collector dropped log");
}

// Exact body values are used by the SigNoz rules. No exception text, request
// inputs, cache keys or provider responses are included.
export async function reportFailure(
  event:
    | "api.error"
    | "api.storage_error"
    | "storage.error"
    | "support.email_failed",
  operation: string,
  req?: Request
) {
  const config = process.env.SIGNOZ_LOGS_ENDPOINT;
  if (!config) return;
  const attrs = [attribute("operation", operation)];
  const ray = req?.headers.get("cf-ray");
  if (ray) attrs.push(attribute("cf.ray", ray));
  try {
    await sendLog(config, {
      timeUnixNano: `${Date.now()}000000`,
      severityText: "ERROR",
      body: { stringValue: event },
      attributes: attrs,
    });
  } catch {
    console.error("Operational log export failed", event);
  }
}
