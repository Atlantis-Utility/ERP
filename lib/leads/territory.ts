/**
 * Who we sell to, read off who we already serve.
 *
 * Both lists below were derived from the 152 open accounts and their
 * addresses rather than chosen: the cities are where customers actually are,
 * most-served first, and the verticals are the trades those accounts turn
 * out to be in. That matters because the prospector pays per business it
 * looks at, so a guessed vertical is money spent on the wrong street.
 *
 * Re-derive them when the customer base shifts; do not add a city because it
 * sounds nearby.
 */

/** Cities, most-served first. The prospector works down this list. */
export const TERRITORY = [
  "Ventura, California",
  "Oxnard, California",
  "Camarillo, California",
  "Santa Paula, California",
  "Thousand Oaks, California",
  "Simi Valley, California",
  "Santa Barbara, California",
  "Goleta, California",
  "Carpinteria, California",
  "Ojai, California",
  "Port Hueneme, California",
  "Fillmore, California",
  "Moorpark, California",
  "Newbury Park, California",
  "Westlake Village, California",
  "Santa Maria, California",
];

/**
 * Trades we already serve, as Google Maps would name them.
 *
 * Each of these has a real counterpart in the account list - plumbing from
 * B & L Plumbing, nurseries from the five Green Thumb sites, insurance from
 * Maher and George Piper, and so on. A business with several locations or a
 * front desk that cannot miss a call is the shape that buys a phone system,
 * which is why trades with neither are absent.
 */
export const VERTICALS = [
  "plumber",
  "HVAC contractor",
  "roofing contractor",
  "flooring store",
  "garden center",
  "florist",
  "insurance agency",
  "medical clinic",
  "dental clinic",
  "veterinary clinic",
  "law firm",
  "property management company",
  "auto repair shop",
  "tire shop",
  "restaurant",
  "hardware store",
  "pest control service",
  "electrician",
  "landscaper",
  "storage facility",
  "dialysis center",
  "physical therapy clinic",
  "accounting firm",
  "print shop",
];
