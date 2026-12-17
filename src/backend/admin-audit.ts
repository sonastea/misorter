import type { Context } from "@/backend/context";
import { getCache } from "@/utils/cache";
import { delay } from "@/utils/delay";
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

const telegramSchema = v.object({
  botToken: v.pipe(v.string(), v.regex(/^\d+:[\w-]+$/)),
  chatId: v.pipe(v.number(), v.safeInteger(), v.notValue(0)),
  messageThreadId: v.optional(
    v.pipe(v.number(), v.safeInteger(), v.minValue(1))
  ),
});

export type AdminChanges = {
  notice?: { before: string | null; after: string | null };
  deletedLabels?: string[];
};

type AdminEvent = {
  actor: string;
  action: string;
  kind: "session" | "query" | "mutation" | "subscription";
  outcome: string;
  changes?: AdminChanges;
};

type AuditRecord = AdminEvent & {
  time: Date;
  country: string;
  maskedIp: string;
};

// Use only Cloudflare's client address, never a caller-supplied forwarding chain.
function maskIp(ip: string) {
  if (v.safeParse(v.pipe(v.string(), v.ipv4()), ip).success)
    return `${ip.split(".").slice(0, 3).join(".")}.0/24`;
  if (v.safeParse(v.pipe(v.string(), v.ipv6()), ip).success) {
    const [left, right] = ip.split("::");
    const prefix = left ? left.split(":") : [];
    if (right !== undefined) {
      const suffix = right ? right.split(":") : [];
      while (prefix.length + suffix.length < 8) prefix.push("0");
      prefix.push(...suffix);
    }
    return `${prefix.slice(0, 3).join(":")}::/48`;
  }
  return "unknown";
}

function noticeAction(notice: NonNullable<AdminChanges["notice"]>) {
  if (notice.before === null) return "created";
  return notice.after === null ? "deleted" : "updated";
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function telegramText(event: Omit<AuditRecord, "actor">) {
  const { notice, deletedLabels } = event.changes ?? {};
  const title = notice
    ? `Notice ${noticeAction(notice)}`
    : event.kind === "session"
      ? "New admin session observed"
      : event.action;
  const lines = [
    `<b>Misorter · ${escapeHtml(title)}</b>`,
    `Outcome: ${escapeHtml(event.outcome)}`,
    `Origin: ${event.country} · ${event.maskedIp}`,
    `Time: ${event.time.toISOString()}`,
  ];
  if (notice?.before != null)
    lines.push(`Previous:<pre>${escapeHtml(notice.before)}</pre>`);
  if (notice?.after != null)
    lines.push(`New:<pre>${escapeHtml(notice.after)}</pre>`);
  if (deletedLabels)
    lines.push(
      `Deleted lists (${deletedLabels.length}): ${escapeHtml(deletedLabels.join(", "))}`
    );
  return lines.join("\n");
}

type Delivery = "sent" | "unknown" | "failed" | "off" | "audit_only";

async function notify(
  event: AuditRecord,
  secret: string
): Promise<"sent" | "unknown"> {
  const { botToken, chatId, messageThreadId } = v.parse(
    telegramSchema,
    JSON.parse(secret)
  );
  const body = JSON.stringify({
    chat_id: chatId,
    message_thread_id: messageThreadId,
    text: telegramText(event),
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
  });
  // A burst of edits can hit Telegram's per-chat limit. Only retry an
  // explicit rejection, never an ambiguous timeout that may have delivered.
  for (let attempt = 0; attempt < 2; attempt++) {
    let response: Response;
    let result: { ok?: boolean; parameters?: { retry_after?: number } };
    try {
      response = await fetch(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        {
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(5000),
          headers: { "Content-Type": "application/json" },
          body,
        }
      );
      result = await response.json();
    } catch {
      // The request may have succeeded before we lost the acknowledgement.
      return "unknown";
    }
    if (response.ok && result?.ok === true) return "sent";
    if (result?.ok !== false) return "unknown";
    const wait = result.parameters?.retry_after;
    if (attempt || response.status !== 429 || !wait || wait > 8) break;
    await delay(wait * 1000);
  }
  throw new Error("Telegram rejected admin notification");
}

const attribute = (key: string, stringValue: string) => ({
  key,
  value: { stringValue },
});

// OTLP/HTTP JSON. Only explicitly selected server fields leave the Worker.
async function send(event: AuditRecord, config: string, delivery: Delivery) {
  const { url: endpoint, token } = v.parse(endpointSchema, JSON.parse(config));
  const { notice, deletedLabels } = event.changes ?? {};
  const record = {
    timeUnixNano: `${event.time.getTime()}000000`,
    severityText: event.outcome === "success" ? "INFO" : "WARN",
    body: {
      stringValue: `admin.${event.kind} ${event.action} ${event.outcome}`,
    },
    attributes: [
      attribute("user.id", event.actor),
      attribute("admin.action", event.action),
      attribute("admin.kind", event.kind),
      attribute("admin.outcome", event.outcome),
      attribute("admin.telegram", delivery),
      attribute("client.geo.country.iso_code", event.country),
      attribute("client.ip_masked", event.maskedIp),
    ],
  };
  if (notice) {
    record.attributes.push(attribute("notice.action", noticeAction(notice)));
    if (notice.before !== null)
      record.attributes.push(attribute("notice.previous", notice.before));
    if (notice.after !== null)
      record.attributes.push(attribute("notice.new", notice.after));
  }
  if (deletedLabels)
    record.attributes.push(
      attribute("listing.deleted_labels", deletedLabels.join(", "))
    );
  const response = await fetch(endpoint, {
    method: "POST",
    // Workers rejects "error" at our compatibility date. Never follow a
    // redirect with the bearer token; the response.ok check rejects 3xx.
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
  ctx: Context,
  event: AdminEvent,
  session?: { jwt: string; expires: number }
) {
  // The dashboard polls the trending cache every minute. Keep errors, but
  // don't turn an idle tab into a stream of successful admin reads.
  if (
    event.kind === "query" &&
    event.action === "listing.featuredStatus" &&
    event.outcome === "success"
  )
    return;

  const logs = process.env.SIGNOZ_LOGS_ENDPOINT;
  const direct = event.kind === "session" || event.kind === "mutation";
  const telegram = direct ? process.env.ADMIN_TELEGRAM : undefined;
  if (!logs && !telegram) return;

  async function publish() {
    const req: Request & { cf?: { country?: string } } = ctx.req;
    const country = req.cf?.country ?? req.headers.get("cf-ipcountry") ?? "";
    const record: AuditRecord = {
      ...event,
      time: new Date(),
      country: /^[A-Z]{2}$/.test(country) ? country : "unknown",
      maskedIp: maskIp(ctx.req.headers.get("cf-connecting-ip") ?? ""),
    };
    const key = session && (await sessionKey(session.jwt));
    // Fail open on deduplication: a duplicate is preferable to a silent login.
    const marker =
      key &&
      (await getCache()
        .get(key)
        .catch(() => {
          console.error("Admin session marker lookup failed");
          return null;
        }));
    if (marker === true) return;
    let delivery: Delivery = direct ? "off" : "audit_only";
    if (marker === "telegram-sent") delivery = "sent";
    else if (marker === "telegram-unknown") delivery = "unknown";
    else if (telegram) {
      try {
        delivery = await notify(record, telegram);
      } catch {
        // Invalid configuration or explicit rejection: safe to fall back.
        delivery = "failed";
      }
      // Exceptions can contain the bot token. Log only the outcome and action.
      if (delivery !== "sent")
        console.error(`Admin Telegram delivery ${delivery}`, event.action);
    }
    let logged = false;
    if (logs) {
      try {
        await send(record, logs, delivery);
        logged = true;
      } catch {
        console.error("Admin audit export failed", event.action);
      }
    }
    // Retry a failed export without sending another possible session notice.
    if (
      key &&
      session &&
      (logged || delivery === "sent" || delivery === "unknown")
    )
      await getCache().set(
        key,
        logs && !logged ? `telegram-${delivery}` : true,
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
