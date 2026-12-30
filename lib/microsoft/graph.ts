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
  /** Everyone copied in. Read so a task raised from a thread can be visible
   *  to the colleagues who were on it (lib/email-intel/run.ts). */
  ccRecipients: GraphAddress[];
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
    ccRecipients: ((raw.ccRecipients as unknown[]) ?? [])
      .map(toAddress)
      .filter((a): a is GraphAddress => a !== null),
    receivedDateTime: String(raw.receivedDateTime ?? ""),
    sentDateTime: String(raw.sentDateTime ?? raw.receivedDateTime ?? ""),
    bodyPreview: String(raw.bodyPreview ?? "").replace(/\s+/g, " ").trim(),
    isRead: Boolean(raw.isRead),
  };
}

const MESSAGE_SELECT =
  "id,conversationId,subject,from,sender,toRecipients,ccRecipients,receivedDateTime,sentDateTime,bodyPreview,isRead";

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

/**
 * Every message in one thread, oldest first.
 *
 * Threaded on Graph's `conversationId` rather than on the subject line,
 * because a subject is edited mid-thread often enough to break grouping -
 * "Re: PMD" and "FW: PMD services to cancel" are one conversation to Graph
 * and two to anything matching on text.
 *
 * Bodies are not fetched here. The support agent asks for the text of the
 * few messages it actually reads, which keeps a forty-message thread from
 * costing forty body fetches to discover it needs the last two.
 */
export async function listThread(opts: {
  mailbox: string;
  conversationId: string;
  top?: number;
  prefix?: CredPrefix;
}): Promise<GraphMessage[]> {
  const { mailbox, conversationId, top = 50, prefix = "MS_TICKETS" } = opts;
  const token = await getGraphToken(prefix);
  const u = new URL(`${GRAPH}/users/${encodeURIComponent(mailbox)}/messages`);
  u.searchParams.set("$top", String(top));
  u.searchParams.set("$orderby", "receivedDateTime asc");
  u.searchParams.set("$select", MESSAGE_SELECT);
  // conversationId needs quoting; Graph rejects it bare.
  u.searchParams.set("$filter", `conversationId eq '${conversationId.replace(/'/g, "''")}'`);

  const res = await fetch(u, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  const body = (await res.json()) as {
    value?: Record<string, unknown>[];
    error?: { code?: string; message?: string };
  };
  if (body.error) {
    if (NO_MAILBOX_CODES.has(String(body.error.code ?? ""))) {
      throw new Error(`${NO_MAILBOX}: ${mailbox} has no mailbox (${body.error.code})`);
    }
    throw new Error(`Graph thread read failed: ${body.error.code} ${body.error.message ?? ""}`.trim());
  }
  return (body.value ?? []).map(toMessage);
}

/**
 * Put a reply in somebody's Drafts folder. It is never sent.
 *
 * Two calls on purpose. `createReply` makes Outlook's own reply draft -
 * recipients filled in, subject prefixed, the quoted history underneath, and
 * crucially the headers that keep it attached to the thread. Then one PATCH
 * puts our text above that history.
 *
 * Writing the draft from scratch with `POST /messages` would be one call and
 * would produce an orphan: same subject, no `In-Reply-To`, so the customer's
 * client files it as a new conversation. The second call buys threading.
 *
 * There is deliberately no send function in this module. The app registration
 * holds `Mail.Send` tenant-wide, so anything able to call Graph here could
 * send mail as any employee in the company. The support agent writes drafts
 * and a person presses send; keeping the capability unexported means a later
 * change has to add it on purpose rather than reach for one already sitting
 * here.
 */
/**
 * A reply body as the HTML Outlook expects.
 *
 * Escape first, then insert the breaks. Doing it the other way - which is
 * how this started - turns every `<br>` the paragraph splitter just added
 * into a literal `&lt;br&gt;`, so the reply arrives as one run-on block with
 * the tags visible in it.
 */
function replyHtml(body: string): string {
  const esc = (t: string) =>
    t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return body
    .split(/\n{2,}/)
    .map((para) => `<p>${esc(para).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

export async function draftReply(opts: {
  mailbox: string;
  messageId: string;
  body: string;
  prefix?: CredPrefix;
}): Promise<string> {
  const { mailbox, messageId, body, prefix = "MS_TICKETS" } = opts;
  const token = await getGraphToken(prefix);
  const base = `${GRAPH}/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(messageId)}`;

  const made = await fetch(`${base}/createReply`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: "{}",
  });
  const draft = (await made.json()) as { id?: string; error?: { code?: string; message?: string } };
  if (draft.error || !draft.id) {
    throw new Error(
      `Graph createReply failed: ${draft.error?.code ?? made.status} ${draft.error?.message ?? ""}`.trim(),
    );
  }

  const html = replyHtml(body);

  const patched = await fetch(`${base.replace(/\/messages\/.*$/, "")}/messages/${encodeURIComponent(draft.id)}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ body: { contentType: "html", content: html } }),
  });
  if (!patched.ok) {
    const err = (await patched.json()) as { error?: { code?: string; message?: string } };
    throw new Error(
      `Graph draft update failed: ${err.error?.code ?? patched.status} ${err.error?.message ?? ""}`.trim(),
    );
  }
  return draft.id;
}

/**
 * Rewrite the body of a draft already in the mailbox.
 *
 * Used by the revise loop: the reviewer asks for a change, the model rewrites,
 * and the same draft is updated rather than a second one made - so the thread
 * keeps one reply in it and the reviewer is never choosing between versions
 * in their own Drafts folder.
 */
export async function updateDraft(opts: {
  mailbox: string;
  draftId: string;
  body: string;
  prefix?: CredPrefix;
}): Promise<void> {
  const { mailbox, draftId, body, prefix = "MS_TICKETS" } = opts;
  const token = await getGraphToken(prefix);

  const res = await fetch(
    `${GRAPH}/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(draftId)}`,
    {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ body: { contentType: "HTML", content: replyHtml(body) } }),
    },
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
    throw new Error(`Graph draft update failed: ${err.error?.code ?? res.status} ${err.error?.message ?? ""}`.trim());
  }
}

/**
 * Send a draft that is already in the mailbox.
 *
 * This is the one irreversible thing in the whole feature, so it is written
 * to be hard to call by accident: it sends a draft that exists rather than
 * taking a body, which means the only thing that can go out is text a person
 * has had in front of them on the review page.
 *
 * Sending the draft rather than composing a new message also keeps Outlook's
 * own threading and puts the result in Sent Items, so the conversation reads
 * the same to the customer as one typed by hand.
 */
export async function sendDraft(opts: {
  mailbox: string;
  draftId: string;
  prefix?: CredPrefix;
}): Promise<void> {
  const { mailbox, draftId, prefix = "MS_TICKETS" } = opts;
  const token = await getGraphToken(prefix);

  const res = await fetch(
    `${GRAPH}/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(draftId)}/send`,
    { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Length": "0" } },
  );
  // 202 Accepted with an empty body is the success case here.
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
    throw new Error(`Graph send failed: ${err.error?.code ?? res.status} ${err.error?.message ?? ""}`.trim());
  }
}

/** Remove a draft from the mailbox, for a reply the reviewer rejected. */
export async function deleteDraft(opts: {
  mailbox: string;
  draftId: string;
  prefix?: CredPrefix;
}): Promise<void> {
  const { mailbox, draftId, prefix = "MS_TICKETS" } = opts;
  const token = await getGraphToken(prefix);
  const res = await fetch(
    `${GRAPH}/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(draftId)}`,
    { method: "DELETE", headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok && res.status !== 404) {
    const err = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
    throw new Error(`Graph draft delete failed: ${err.error?.code ?? res.status} ${err.error?.message ?? ""}`.trim());
  }
}

/**
 * Send a new message, optionally carrying a PDF.
 *
 * Separate from sendDraft, which exists so that the only thing that can go
 * out is text a reviewer has had in front of them. This one composes and
 * sends in a single call, and is for the port-out flow, where the body is
 * fixed wording from lib/port-out/copy.ts and the thing being approved is
 * the attachment and the recipient rather than the prose.
 *
 * `inReplyTo` keeps the message on the customer's own thread where we have
 * one, so Outlook shows it under their original ask rather than as a new
 * conversation they have to connect up themselves.
 */
export async function sendMail(opts: {
  mailbox: string;
  to: { address: string; name?: string }[];
  cc?: { address: string; name?: string }[];
  subject: string;
  body: string;
  attachments?: { name: string; contentType: string; bytes: Uint8Array }[];
  saveToSentItems?: boolean;
  prefix?: CredPrefix;
}): Promise<void> {
  const { mailbox, to, cc = [], subject, body, attachments = [], prefix = "MS_TICKETS" } = opts;
  const token = await getGraphToken(prefix);

  const recipients = (list: { address: string; name?: string }[]) =>
    list.map((r) => ({ emailAddress: { address: r.address, name: r.name || undefined } }));

  const res = await fetch(`${GRAPH}/users/${encodeURIComponent(mailbox)}/sendMail`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: {
        subject,
        body: { contentType: "HTML", content: replyHtml(body) },
        toRecipients: recipients(to),
        ccRecipients: recipients(cc),
        attachments: attachments.map((a) => ({
          "@odata.type": "#microsoft.graph.fileAttachment",
          name: a.name,
          contentType: a.contentType,
          contentBytes: Buffer.from(a.bytes).toString("base64"),
        })),
      },
      // On by default here, unlike the sample sends: these are real customer
      // messages and have to be in Sent Items where a colleague can find them.
      saveToSentItems: opts.saveToSentItems ?? true,
    }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
    throw new Error(`Graph sendMail failed: ${err.error?.code ?? res.status} ${err.error?.message ?? ""}`.trim());
  }
}
