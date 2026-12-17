/**
 * Microsoft Graph, app-only.
 *
 * The ERP already talks to Graph in two places - the ticket mailbox
 * (app/api/tickets/_ms-auth.ts) and the calendar - each with its own app
 * registration and its own copy of the token dance. This is the third
 * caller, and rather than a third copy it is a small shared client that
 * takes the credential prefix as an argument.
 *
 * It deliberately does NOT replace the ticket helper. That one works, is
 * on the hot path of a page people use all day, and rewriting it to prove
 * a point about duplication is how a working mailbox stops working.
 *
 * Auth is client credentials, not a signed-in user: the app registration
 * holds `Mail.Read` as an application permission, so a nightly job reads
 * the mailbox with nobody logged in. That is the whole reason the daily
 * analysis can run at 6am.
 */

const TOKEN_HOST = "https://login.microsoftonline.com";
const GRAPH = "https://graph.microsoft.com/v1.0";

type CredPrefix = "MS_TICKETS" | "MS_CALENDAR";

const tokenCache = new Map<string, { value: string; expiresAt: number }>();

export function isGraphConfigured(prefix: CredPrefix = "MS_TICKETS"): boolean {
  return Boolean(
    process.env[`${prefix}_TENANT_ID`] &&
      process.env[`${prefix}_CLIENT_ID`] &&
      process.env[`${prefix}_CLIENT_SECRET`],
  );
}

export async function getGraphToken(prefix: CredPrefix = "MS_TICKETS"): Promise<string> {
  const cached = tokenCache.get(prefix);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.value;

  const tenantId = process.env[`${prefix}_TENANT_ID`];
  const clientId = process.env[`${prefix}_CLIENT_ID`];
  const clientSecret = process.env[`${prefix}_CLIENT_SECRET`];
  if (!tenantId || !clientId || !clientSecret) throw new Error(`${prefix}_NOT_CONFIGURED`);

  const res = await fetch(`${TOKEN_HOST}/${tenantId}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      scope: "https://graph.microsoft.com/.default",
    }),
    cache: "no-store",
  });

  const data = (await res.json()) as { access_token?: string; expires_in?: number; error_description?: string };
  if (!data.access_token) {
    // The description is the only thing that distinguishes "secret expired"
    // from "permission revoked", and both read as a bare 401 downstream.
    throw new Error(`Graph auth failed (${prefix}): ${data.error_description ?? res.status}`);
  }

  tokenCache.set(prefix, {
    value: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  });
  return data.access_token;
}

export interface GraphAddress {
  name: string;
  address: string;
}

export interface GraphMessage {
  id: string;
  conversationId: string;
  subject: string;
  from: GraphAddress | null;
  toRecipients: GraphAddress[];
  receivedDateTime: string;
  sentDateTime: string;
  bodyPreview: string;
  isRead: boolean;
}

function toAddress(v: unknown): GraphAddress | null {
  const ea = (v as { emailAddress?: { name?: string; address?: string } } | null)?.emailAddress;
  if (!ea?.address) return null;
  return { name: String(ea.name ?? "").trim(), address: String(ea.address).toLowerCase().trim() };
}

function toMessage(raw: Record<string, unknown>): GraphMessage {
  return {
    id: String(raw.id ?? ""),
    conversationId: String(raw.conversationId ?? ""),
    subject: String(raw.subject ?? "").trim(),
    from: toAddress(raw.from) ?? toAddress(raw.sender),
    toRecipients: ((raw.toRecipients as unknown[]) ?? [])
      .map(toAddress)
      .filter((a): a is GraphAddress => a !== null),
    receivedDateTime: String(raw.receivedDateTime ?? ""),
    sentDateTime: String(raw.sentDateTime ?? raw.receivedDateTime ?? ""),
    bodyPreview: String(raw.bodyPreview ?? "").replace(/\s+/g, " ").trim(),
    isRead: Boolean(raw.isRead),
  };
}

const MESSAGE_SELECT =
  "id,conversationId,subject,from,sender,toRecipients,receivedDateTime,sentDateTime,bodyPreview,isRead";

/**
 * Error prefix meaning "this account has no mailbox to read".
 *
 * A prefix rather than an exported error class on purpose: callers compare a
 * string, which survives bundling boundaries where `instanceof` across a
 * server/client split quietly stops matching.
 */
export const NO_MAILBOX = "NO_MAILBOX";

const NO_MAILBOX_CODES = new Set([
  "ErrorInvalidUser",            // the address is not a mail-enabled user
  "ResourceNotFound",
  "MailboxNotEnabledForRESTAPI", // exists, but not reachable over Graph
  "ErrorNonExistentMailbox",
]);

export function isMissingMailbox(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith(`${NO_MAILBOX}:`);
}

/**
 * Messages from one folder, newest first, since a point in time.
 *
 * `maxPages` is a bound rather than a budget: Graph pages at 100 and a
 * mailbox that answers a full page forever should stop this, not hang it.
 * A first run with no cursor is the case that needs the bound - 6,800
 * messages would otherwise be 68 round trips before anything is written.
 */
export async function listMessages(opts: {
  mailbox: string;
  folder?: "inbox" | "sentitems";
  since?: string;
  top?: number;
  maxPages?: number;
  prefix?: CredPrefix;
}): Promise<GraphMessage[]> {
  const { mailbox, folder = "inbox", since, top = 100, maxPages = 15, prefix = "MS_TICKETS" } = opts;
  const token = await getGraphToken(prefix);

  const dateField = folder === "sentitems" ? "sentDateTime" : "receivedDateTime";
  let url: string | undefined = (() => {
    const u = new URL(`${GRAPH}/users/${encodeURIComponent(mailbox)}/mailFolders/${folder}/messages`);
    u.searchParams.set("$top", String(top));
    u.searchParams.set("$orderby", `${dateField} desc`);
    u.searchParams.set("$select", MESSAGE_SELECT);
    if (since) u.searchParams.set("$filter", `${dateField} ge ${since}`);
    return u.toString();
  })();

  const out: GraphMessage[] = [];
  for (let page = 0; url && page < maxPages; page++) {
    const res: Response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const body = (await res.json()) as {
      value?: Record<string, unknown>[];
      error?: { code?: string; message?: string };
      "@odata.nextLink"?: string;
    };
    if (body.error) {
      // An account with no Exchange mailbox is a normal state, not a fault:
      // four of the seven staff accounts here have no mailbox provisioned.
      // Distinguished by a stable prefix so a caller iterating the staff
      // list can skip them quietly instead of reporting a failure every
      // night for somebody who simply does not have email.
      if (NO_MAILBOX_CODES.has(String(body.error.code ?? ""))) {
        throw new Error(`${NO_MAILBOX}: ${mailbox} has no mailbox (${body.error.code})`);
      }
      throw new Error(`Graph ${folder} read failed: ${body.error.code} ${body.error.message ?? ""}`.trim());
    }
    out.push(...(body.value ?? []).map(toMessage));
    url = body["@odata.nextLink"];
  }
  return out;
}

/**
 * One message's body as plain text.
 *
 * Fetched per message and only for senders we are actually deciding about -
 * a signature is the only place a job title or a direct line appears, and
 * `bodyPreview` is cut off long before the signature starts. Asking for
 * every body every night would be a lot of bytes for nothing.
 */
export async function getMessageText(
  mailbox: string,
  messageId: string,
  prefix: CredPrefix = "MS_TICKETS",
): Promise<string> {
  const token = await getGraphToken(prefix);
  const u = new URL(
    `${GRAPH}/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(messageId)}`,
  );
  u.searchParams.set("$select", "body");
  const res = await fetch(u, {
    headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.body-content-type="text"' },
    cache: "no-store",
  });
  const body = (await res.json()) as { body?: { content?: string }; error?: { message?: string } };
  if (body.error) return "";
  return String(body.body?.content ?? "");
}
