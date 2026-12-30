import "server-only";

/**
 * The two documents, drawn by the CPQ.
 *
 * Both the cancellation form and the CSR are rendered in the Forms project
 * (lib/form/pdf there), which owns the Atlantis letterhead and the terms. The
 * ERP asks for the bytes rather than keeping a second copy of that renderer,
 * so a change to the wording ships once and both places carry it.
 */

const RENDER_PATH = "/api/service/render";

function base(): string {
  const raw = process.env.CPQ_BASE_URL?.trim() || "https://cpq.atlantisutility.com";
  return raw.replace(/\/+$/, "");
}

export function isRenderConfigured(): boolean {
  return (process.env.SERVICE_RENDER_SECRET ?? "").length >= 16;
}

async function render(template: "cancellation" | "csr", values: Record<string, string>): Promise<Uint8Array> {
  if (!isRenderConfigured()) {
    throw new Error("SERVICE_RENDER_SECRET is not set - the document renderer is unreachable");
  }
  const res = await fetch(`${base()}${RENDER_PATH}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.SERVICE_RENDER_SECRET}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ template, values }),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`document render failed: ${res.status} ${(await res.text()).slice(0, 120)}`);
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  // A render that comes back as anything but a PDF has failed in a way the
  // status code did not say - an auth redirect, an error page. Attaching it
  // would send the customer a broken file under our letterhead.
  if (buf.length < 1000 || String.fromCharCode(...buf.slice(0, 4)) !== "%PDF") {
    throw new Error("document render returned something that is not a PDF");
  }
  return buf;
}

const today = () => new Date().toISOString().slice(0, 10);

/** The blank cancellation form, with what we already know filled in. */
export async function cancellationForm(opts: {
  customerName: string;
  address: string;
  email: string;
  phone: string;
}): Promise<Uint8Array> {
  return render("cancellation", {
    customer_business_name: opts.customerName,
    todays_date: today(),
    service_address: opts.address,
    email: opts.email,
    phone: opts.phone,
  });
}

/** The record, with the PIN in it. */
export async function customerServiceRecord(opts: {
  customerName: string;
  address: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  /**
   * One row per number, in the CSR table's own shape: who it belongs to, the
   * number, and the PIN that moves it. A number with no PIN of its own
   * carries the account PIN.
   */
  numbers: { customer: string; number: string; pin: string }[];
}): Promise<Uint8Array> {
  return render("csr", {
    csr_date: today(),
    customer_name: opts.customerName,
    address: opts.address,
    contact_name: opts.contactName,
    contact_phone: opts.contactPhone,
    contact_email: opts.contactEmail,
    numbers: JSON.stringify(opts.numbers),
  });
}
