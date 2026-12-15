import type { WorkerContext } from "@/backend/context";
import { getCache } from "@/utils/cache";

type AdminEvent = {
  actor: string;
  action: string;
  kind: "session" | "query" | "mutation" | "subscription";
  outcome: string;
};

const attribute = (key: string, stringValue: string) => ({
  key,
  value: { stringValue },
});

// OTLP/HTTP JSON. Only explicitly selected server fields leave the Worker.
async function send(event: AdminEvent, endpoint: string, token: string) {
  const record = {
    timeUnixNano: `${Date.now()}000000`,
    severityText: event.outcome === "success" ? "INFO" : "WARN",
    body: {
      stringValue: `admin.${event.kind} ${event.action} ${event.outcome}`,
    },
    attributes: [
      attribute("user.id", event.actor),
      attribute("admin.action", event.action),
      attribute("admin.kind", event.kind),
      attribute("admin.outcome", event.outcome),
    ],
  };
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      resourceLogs: [
        {
          resource: {
            attributes: [attribute("service.name", "misorter-admin")],
          },
          scopeLogs: [{ logRecords: [record] }],
        },
      ],
    }),
  });
  if (!response.ok) throw new Error("Collector rejected admin log");
  const result: { partialSuccess?: { rejectedLogRecords?: string } } =
    await response.json();
  if (Number(result.partialSuccess?.rejectedLogRecords) > 0)
    throw new Error("Collector dropped admin log");
}

// Access authenticates upstream. A new verified application token is the
// closest signal the Worker has to a login. Store only a digest until expiry.
async function sessionKey(jwt: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(jwt)
  );
  return `admin-session:${btoa(String.fromCharCode(...new Uint8Array(hash)))}`;
}

export function auditAdmin(
  ctx: WorkerContext,
  event: AdminEvent,
  session?: { jwt: string; expires: number }
) {
  const endpoint = process.env.SIGNOZ_LOGS_URL;
  const token = process.env.SIGNOZ_LOGS_TOKEN;
  if (!endpoint && !token) return;

  async function publish() {
    if (!endpoint || !token || new URL(endpoint).protocol !== "https:")
      throw new Error("Invalid admin log configuration");
    const key = session && (await sessionKey(session.jwt));
    if (key && (await getCache().get(key))) return;
    await send(event, endpoint, token);
    if (key && session)
      await getCache().set(
        key,
        true,
        session.expires - Math.floor(Date.now() / 1000)
      );
  }

  ctx.waitUntil(
    publish().catch(() => {
      // Network exceptions may contain private collector details.
      console.error("Admin audit export failed", event.action);
    })
  );
}
