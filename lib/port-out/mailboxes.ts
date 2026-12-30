import "server-only";

/**
 * The shared mailboxes the port-out detector watches.
 *
 * Every cancellation we have on record arrived at service@ - the customer
 * writes to the support address, not to a person, and only sometimes copies
 * one in. The employee switch list cannot cover that, because a shared
 * mailbox has no employee record and never will.
 *
 * These are watched for one thing only: a customer asking to leave, and the
 * carrier's reply. The support agent does not draft replies here and nothing
 * is ever sent from a shared mailbox by the detector - it reads and raises a
 * card, and the sending is a person's click on the Review page.
 */
const DEFAULT = ["service@atlantisutility.com", "ticket@atlantisutility.com"];

export function sharedMailboxes(): string[] {
  const raw = process.env.PORT_OUT_SHARED_MAILBOXES?.trim();
  // An explicit empty value turns them off; an unset one takes the default.
  if (raw === "") return [];
  const list = raw ? raw.split(",") : DEFAULT;
  return [...new Set(list.map((m) => m.trim().toLowerCase()).filter((m) => m.includes("@")))];
}

/** Those of the shared boxes that are not already in the per-person list. */
export function extraMailboxes(already: string[]): string[] {
  const seen = new Set(already.map((m) => m.toLowerCase()));
  return sharedMailboxes().filter((m) => !seen.has(m));
}
