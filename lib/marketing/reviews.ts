/**
 * Real reviews from atlantisutility.com/reviews, word for word.
 *
 * The only customer stories a post may tell. Anything in quotation marks
 * that isn't in here is flagged to the approver.
 */
export const REVIEWS = [
  "Extremely time efficient, so happy with not only the install, but how easy they made it replace all of our phone systems with a new set up. Pricing, quality and ease made it one of the better experiences we have had here at the winery across all of the vendors we have used.",
  "Great customer service from Atlantis Utility! Our business unexpectedly lost phone service, and when I called, their team quickly identified the issue and had our phone lines back up and running within 10 minutes. Fast, friendly, and efficient service—thank you!",
  "Atlantis offers sophisticated and user-friendly VOIP phones. Their DND feature is particularly impressive as it forwards all your calls to your cell phone. You can even take the phone with you on vacation and plug it into the internet to answer all your calls, as if you were in your office.",
  "Our service experienced an unexpected outage, and Atlantis responded immediately. Their team arrived at our office the same day and worked directly with technical support to quickly diagnose and resolve the issue.",
  "Fantastic company, they just managed the data/phone cabling portion of our office move. Highly recommended.",
  "The service is very dependable, and they are pleasant and friendly to speak with.",
];

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const known = REVIEWS.map(plain);

/** Quotations of five words or more that no review contains. */
export function unknownQuotes(text: string): string[] {
  return [...text.matchAll(/["“]([^"“”]+)["”]/g)]
    .map((m) => m[1])
    .filter((q) => q.trim().split(/\s+/).length >= 5)
    // An ellipsis joins two real pieces, so each piece is checked on its own.
    .filter((q) => !q.split(/\.{3}|…/).every((part) => known.some((r) => r.includes(plain(part)))));
}
