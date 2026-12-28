/**
 * Sending the alert as a text.
 *
 * The PBX will text any number it is given, which is exactly the risk, so
 * the number is never a parameter that travelled far: it comes off an
 * employee record and is checked again here. Nothing a model wrote can
 * become a destination.
 *
 * Which number we send *from* is learned rather than configured. The
 * `/messages/new` route already does this - it reads the mailbox and builds
 * a map of our own SMS numbers to the extension that owns each one - and the
 * same lookup is used here so an alert arrives from the number people
 * already have in their phone as Atlantis, not from a stranger.
 */

import { getMessageSessions, sendMessage, isConfigured, ourDomain } from "@/lib/ringlogix";
import { digitsOf, type RawMessageSession } from "@/lib/ringlogix-messages";

/** Ten segments. Past this a carrier starts dropping the tail. */
const MAX_LENGTH = 1600;

export function isSmsConfigured(): boolean {
  return isConfigured();
}

/**
 * A US mobile, as the PBX wants it: eleven digits beginning with 1.
 * Returns "" for anything else, and "anything else" includes a number that
 * is simply missing - a blank field must never become a send.
 */
export function asSendable(raw: string | null | undefined): string {
  const digits = digitsOf(String(raw ?? ""));
  if (digits.length === 10) return `1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return digits;
  return "";
}

export interface Sender {
  domain: string;
  /** Our number, as the recipient will see it. */
  fromNumber: string;
  /** The extension that owns it; the PBX needs one to send as. */
  user: string;
}

/**
 * Work out who we can send as, from the threads already in the mailbox.
 *
 * Picks the busiest of our numbers rather than the first: the one that has
 * carried the most conversations is the one a recipient is most likely to
 * recognise, and the first in an unordered list is nobody in particular.
 */
export async function resolveSender(): Promise<Sender | null> {
  const domain = ourDomain();
  if (!domain) return null;

  const sessions = ((await getMessageSessions(domain, "*")) ?? []) as RawMessageSession[];
  const seen = new Map<string, { user: string; threads: number }>();
  for (const s of sessions) {
    const ani = digitsOf(s.smsani);
    if (!ani || !s.user) continue;
    const row = seen.get(ani);
    if (row) row.threads += 1;
    else seen.set(ani, { user: s.user, threads: 1 });
  }

  const best = [...seen.entries()].sort((a, b) => b[1].threads - a[1].threads)[0];
  if (!best) return null;
  return { domain, fromNumber: best[0], user: best[1].user };
}

export async function sendAlert(opts: {
  sender: Sender;
  to: string;
  text: string;
  /** Build and check everything, send nothing. */
  dryRun?: boolean;
}): Promise<{ sent: boolean; reason?: string }> {
  const destination = asSendable(opts.to);
  if (!destination) return { sent: false, reason: "no usable mobile number" };

  const text = opts.text.trim();
  if (!text) return { sent: false, reason: "nothing to say" };
  const body = text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1)}…` : text;

  if (opts.dryRun) return { sent: false, reason: "dry run" };

  await sendMessage({
    domain: opts.sender.domain,
    user: opts.sender.user,
    destination,
    message: body,
    fromNumber: opts.sender.fromNumber,
  });
  return { sent: true };
}
