/**
 * What AI does for one person in the ERP, ticked in Edit Profile.
 *
 *   The Ask assistant lives in the portal; its abilities are the portal's
 *   (lib/ai/abilities.ts there), and the ERP sends the ones ticked here
 *   with every request it passes through. The portal can only narrow what
 *   its own record of the person allows, never widen it.
 *   Marketing writing is the AI drafting on the Marketing page (draft the
 *   week, draft outreach, rewrite a post), checked by those routes.
 *   AI Leads and Support Agent are pages of work AI did in the background:
 *   their tickboxes grant or remove the page itself (lib/nav-pages.ts).
 *
 * Stored in employees.data.aiAccess. No list saved = every ability.
 */
export interface AiAbility { key: string; label: string; hint: string; page?: string; staff?: boolean }

/** The portal's assistant abilities, same keys and meaning. */
export const ASSISTANT_ABILITIES: AiAbility[] = [
  { key: "tasks", label: "Tasks and calendar", hint: "Find, create and update tasks; add meetings; answer \"what's on today\"." },
  { key: "texts", label: "Texts", hint: "Find and read conversations they can see, and draft texts for them to send." },
  { key: "contacts", label: "Contacts", hint: "Look up contacts and draft new ones." },
  { key: "calls", label: "Calls and voicemail", hint: "Answer questions about recent calls and voicemails." },
  { key: "billing", label: "Billing", hint: "Answer questions about invoices and what's owed. Read only." },
  { key: "phone_system", label: "Customers' phone systems", hint: "Read any customer's setup and plan changes. Every plan still needs an approval." },
];

export const MARKETING_AI = "marketing_ai";

export const AI_ABILITY_KEYS = [...ASSISTANT_ABILITIES.map((a) => a.key), MARKETING_AI];

/** AI pages whose tickbox is the page grant itself. */
export const AI_PAGES = [
  { href: "/ai/leads", label: "AI Leads", hint: "Leads the AI found and sorted, with why each one fits." },
  { href: "/ai/support", label: "Support Agent", hint: "Replies the AI drafted to support emails, for them to check and send." },
];

export function aiAbilitiesOf(saved: unknown): string[] {
  if (!Array.isArray(saved)) return [...AI_ABILITY_KEYS];
  return saved.filter((k): k is string => typeof k === "string" && AI_ABILITY_KEYS.includes(k));
}
