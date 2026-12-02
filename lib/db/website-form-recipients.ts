"use client";

/**
 * Who gets an alert when someone submits a form on the website. Everything
 * goes through /api/admin/website-form-recipients, which checks for an
 * administrator; the table has no browser policy.
 */

export interface WebsiteFormRecipient {
  id: string;
  email: string;
  name: string;
  active: boolean;
  createdBy: string;
  createdAt: string;
}

const ENDPOINT = "/api/admin/website-form-recipients";

async function call<T>(input: string, init?: RequestInit): Promise<T> {
  const res = await fetch(input, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? "Something went wrong. Try again.");
  return body;
}

function fromRow(row: Record<string, unknown>): WebsiteFormRecipient {
  return {
    id: row.id as string,
    email: row.email as string,
    name: (row.name as string) ?? "",
    active: row.active as boolean,
    createdBy: (row.created_by as string) ?? "",
    createdAt: row.created_at as string,
  };
}

export async function listWebsiteFormRecipients(): Promise<WebsiteFormRecipient[]> {
  const { recipients } = await call<{ recipients: Record<string, unknown>[] }>(ENDPOINT);
  return recipients.map(fromRow);
}

export async function addWebsiteFormRecipient(email: string, name: string): Promise<WebsiteFormRecipient> {
  const { recipient } = await call<{ recipient: Record<string, unknown> }>(ENDPOINT, {
    method: "POST",
    body: JSON.stringify({ email, name }),
  });
  return fromRow(recipient);
}

export async function setWebsiteFormRecipientActive(id: string, active: boolean): Promise<void> {
  await call(ENDPOINT, { method: "PATCH", body: JSON.stringify({ id, active }) });
}

export async function removeWebsiteFormRecipient(id: string): Promise<void> {
  await call(`${ENDPOINT}?id=${encodeURIComponent(id)}`, { method: "DELETE" });
}
