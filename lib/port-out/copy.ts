/**
 * What we actually say.
 *
 * Three messages carry a port-out: the form going to the customer, the PIN
 * request going to RingLogix, and the record coming back with the PIN in it.
 * They live here rather than inline at the three call sites because the
 * wording went through six rounds with the people who have to stand behind
 * it, and the next round should be one edit rather than three.
 *
 * None of this is generated. The support agent decides *whether* to raise a
 * request and who it belongs to; the words a customer reads are fixed, and a
 * reviewer who wants different ones edits the draft before approving it.
 */

const SIGN_OFF = "Thanks,\nAtlantis Utility";

export interface FormEmail {
  subject: string;
  body: string;
}

/** Step 4a: the cancellation form, from ticket@ to the customer. */
export function cancellationFormEmail(opts: {
  contactFirstName: string;
  customerName: string;
}): FormEmail {
  const { contactFirstName, customerName } = opts;
  return {
    subject: `Cancellation form - ${customerName}`,
    body: [
      `Hi ${contactFirstName},`,
      "",
      "The cancellation form is attached. Once it is back with us we can submit it to the carrier for your port-out PIN, and we will send that over with the list of numbers.",
      "",
      "Please note that services are cancelled once the account balance is cleared and any Atlantis equipment is returned. A minimum 30 days' notice applies unless your agreement states otherwise.",
      "",
      "Let us know if you have any questions.",
      "",
      SIGN_OFF,
    ].join("\n"),
  };
}

/**
 * Step 4b: the PIN request to RingLogix.
 *
 * Deliberately plain, and deliberately from a person's own mailbox rather
 * than ticket@: this is the same message Ketan has been sending by hand, and
 * LNP replies to whoever asked.
 */
export function lnpPinRequest(opts: { customerName: string; senderFirstName: string }): FormEmail {
  const { customerName, senderFirstName } = opts;
  return {
    subject: `Port out for ${customerName}`,
    body: [
      "Hello,",
      "",
      `I need port out PIN for ${customerName}.`,
      "",
      "Thanks,",
      senderFirstName,
    ].join("\n"),
  };
}

/**
 * Step 7: the Customer Service Record, with the PIN in it.
 *
 * This is the one that matters. The PIN in the attachment is what lets
 * somebody take the numbers, so this message never goes out on the agent's
 * own judgement - a reviewer approves the recipient a second time, after the
 * form has come back signed.
 */
export function csrEmail(opts: { contactFirstName: string; customerName: string }): FormEmail {
  const { contactFirstName, customerName } = opts;
  return {
    subject: `Customer Service Record - ${customerName}`,
    body: [
      `Hi ${contactFirstName},`,
      "",
      "Thank you for returning the signed form. The Customer Service Record is attached.",
      "",
      "It lists your numbers and the port-out PIN, which is what your new provider will require. The PIN is issued for this port only, so please share it with them alone.",
      "",
      "Service remains active until the port completes. Any outstanding balance should be cleared and any Atlantis equipment returned before then.",
      "",
      "Let us know if you have any questions.",
      "",
      SIGN_OFF,
    ].join("\n"),
  };
}
