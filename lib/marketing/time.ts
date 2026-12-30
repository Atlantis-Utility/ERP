const OFFICE_TZ = "America/Los_Angeles";
/** When a post goes out, office time. */
const POST_HOUR = 9;

/** Today's date at the office, as yyyy-mm-dd. */
export function officeDate(at = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: OFFICE_TZ }).format(at);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 9am at the office on that date, in UTC, whichever side of a clock change it falls. */
export function postTime(date: string): string {
  for (const offset of [7, 8]) {
    const at = new Date(`${date}T${String(POST_HOUR + offset).padStart(2, "0")}:00:00Z`);
    const hour = new Intl.DateTimeFormat("en-US", { timeZone: OFFICE_TZ, hour: "numeric", hourCycle: "h23" }).format(at);
    if (Number(hour) === POST_HOUR) return at.toISOString();
  }
  throw new Error(`No ${POST_HOUR}am on ${date}`);
}
