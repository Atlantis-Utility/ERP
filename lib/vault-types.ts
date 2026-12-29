// Shared between client and server, no server-only imports here.

export type VaultCategory =
  | "infrastructure"
  | "hosting"
  | "software"
  | "email"
  | "domain"
  | "financial"
  | "social"
  | "networking"
  | "other";

export const VAULT_CATEGORIES: { value: VaultCategory; label: string }[] = [
  { value: "infrastructure", label: "Infrastructure" },
  { value: "hosting",        label: "Hosting" },
  { value: "software",       label: "Software / SaaS" },
  { value: "email",          label: "Email" },
  { value: "domain",         label: "Domain / DNS" },
  { value: "financial",      label: "Financial" },
  { value: "social",         label: "Social Media" },
  { value: "networking",     label: "Networking" },
  { value: "other",          label: "Other" },
];

// ── Folders ──────────────────────────────────────────────────────────────

/**
 * A folder's colour, stored as a token rather than a hex.
 *
 * Every one of these resolves to a pair that globals.css maps for dark
 * mode. Storing the token means the palette can be restyled without a
 * migration, and means a folder can never hold a colour the dark theme
 * does not know about - which is the usual way a "pick any colour" field
 * ends up as a white block on a black page.
 */
export type VaultFolderColor = "slate" | "blue" | "green" | "amber" | "red" | "violet";

export const VAULT_FOLDER_COLORS: { value: VaultFolderColor; label: string; bg: string; text: string; dot: string }[] = [
  { value: "slate",  label: "Grey",   bg: "bg-[#f5f5f5]", text: "text-[#666]",     dot: "bg-[#999]"    },
  { value: "blue",   label: "Blue",   bg: "bg-[#eff6ff]", text: "text-[#0070f3]",  dot: "bg-[#0070f3]" },
  { value: "green",  label: "Green",  bg: "bg-[#f0fdf4]", text: "text-[#15803d]",  dot: "bg-[#16a34a]" },
  { value: "amber",  label: "Amber",  bg: "bg-[#fff7e6]", text: "text-[#92400e]",  dot: "bg-[#d97706]" },
  { value: "red",    label: "Red",    bg: "bg-[#fef2f2]", text: "text-[#b91c1c]",  dot: "bg-[#dc2626]" },
  { value: "violet", label: "Violet", bg: "bg-[#f3e8ff]", text: "text-[#7c3aed]",  dot: "bg-[#7c3aed]" },
];

export function folderColor(c: string | undefined) {
  return VAULT_FOLDER_COLORS.find((x) => x.value === c) ?? VAULT_FOLDER_COLORS[0];
}

export interface VaultFolder {
  id: string;
  name: string;
  color: VaultFolderColor;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  /** How many of the credentials this person can see are filed here. */
  entryCount: number;
}

export interface VaultFolderInput {
  name: string;
  color?: VaultFolderColor;
}

export interface VaultFolderUpdateInput {
  name?: string;
  color?: VaultFolderColor;
  sortOrder?: number;
}

// Metadata only, the encrypted password/PIN (ciphertext/iv/authTag) never
// leaves the server via this shape. Plaintext only ever travels over the
// dedicated /reveal endpoint, on explicit user action.
export interface VaultEntryMeta {
  id: string;
  name: string; // "Key Name"
  accountId?: string; // "ID"
  email?: string;
  website?: string;
  phoneNumbers: string[];
  pointsOfContact: string[];
  category: VaultCategory;
  notes?: string;
  tags: string[];
  hasPin: boolean;
  customerId?: string;
  customerName?: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  lastRevealedAt?: string;
  lastRevealedBy?: string;
  // Ownership/sharing, computed per-request relative to the caller.
  //
  // folderId is in this group for the same reason the rest of it is: two
  // people looking at one shared credential each see their own filing of
  // it, so it is a fact about the caller, not about the row.
  folderId: string | null;
  ownerUid: string | null;
  ownerName: string;
  isOwner: boolean;
  /**
   * Somebody granted this to the caller, by name.
   *
   * Distinct from `!isOwner`, which an admin sees on every row in the
   * company. Before this existed the two were indistinguishable, so a
   * credential genuinely shared with an administrator was labelled as an
   * admin override - it read as "you are only seeing this because you are
   * an admin" when the truth was "Baljinder sent you this".
   */
  isSharedWithMe: boolean;
  isAdminView: boolean; // true when this row is visible ONLY because the caller is an admin
  shareCount?: number;  // only populated for the owner/admin, how many people it's shared with
}

export interface VaultShareInfo {
  granteeUid: string;
  granteeName: string;
  granteeEmail: string;
  grantedAt: string;
  grantedByUid: string;
  grantedByName: string;
}

export interface VaultPasskeyStatus {
  hasPasskey: boolean;
  isUnlocked: boolean;
  unlockedUntil?: string;
  lockedUntil?: string;
  identityVerified: boolean; // emailed code entered in the last few minutes, valid for a set/reset action
}

export interface VaultEntryInput {
  name: string;
  accountId?: string;
  email?: string;
  website?: string;
  phoneNumbers?: string[];
  pointsOfContact?: string[];
  category: VaultCategory;
  notes?: string;
  tags?: string[];
  password: string;
  pin?: string;
  customerId?: string;
  customerName?: string;
}

export interface VaultEntryUpdateInput {
  name?: string;
  accountId?: string;
  email?: string;
  website?: string;
  phoneNumbers?: string[];
  pointsOfContact?: string[];
  category?: VaultCategory;
  notes?: string;
  tags?: string[];
  password?: string; // omitted/empty = keep the existing password
  pin?: string;       // omitted/empty = keep the existing PIN
  clearPin?: boolean; // explicit removal, since empty string can't distinguish "keep" from "clear"
  customerId?: string | null;
  customerName?: string | null;
}

// ── Sharing outside the organisation ─────────────────────────────────────

export type VaultExternalShareStatus = "active" | "expired" | "revoked" | "used_up";

/** What the recipient did, in order of how far they got. */
export type VaultShareEventKind = "email_opened" | "link_opened" | "details_viewed";

export interface VaultShareEvent {
  kind: VaultShareEventKind;
  at: string;
  /** "Chrome on Windows", read from the user agent; empty when it says nothing useful. */
  device: string;
}

// What the owner sees about a link they sent. Never the token: only its
// hash is stored, so the link can't be shown again after it's created.
export interface VaultExternalShareInfo {
  id: string;
  recipientEmail: string;
  recipientName?: string;
  message?: string;
  includeNotes: boolean;
  expiresAt: string;
  maxViews: number | null;
  viewCount: number;
  lastViewedAt?: string;
  createdAt: string;
  createdByName: string;
  revokedAt?: string;
  status: VaultExternalShareStatus;
  /** Oldest first. */
  events: VaultShareEvent[];
  notifyOwner: boolean;
}

export interface VaultExternalShareInput {
  recipientEmail: string;
  recipientName?: string;
  message?: string;
  /** ISO timestamp. Between a minute and VAULT_EXTERNAL_MAX_DAYS out. */
  expiresAt: string;
  /** null = as many times as they like until it expires. */
  maxViews: number | null;
  includeNotes: boolean;
  /** Email the sender the first time the details are viewed. */
  notifyOwner: boolean;
  /** The sender's IANA zone, so the email states the expiry in their terms. */
  timeZone?: string;
}

export const VAULT_EXTERNAL_MAX_DAYS = 90;

// What the public page gets before the recipient asks to see anything:
// enough to say what this is and who sent it, none of the credential.
export type VaultSharedLinkPreview =
  | {
      status: "active";
      entryName: string;
      senderName: string;
      recipientEmail: string;
      message?: string;
      expiresAt: string;
      viewsLeft: number | null;
    }
  | { status: Exclude<VaultExternalShareStatus, "active">; senderName: string };

export interface VaultSharedCredentials {
  entryName: string;
  accountId?: string;
  email?: string;
  website?: string;
  password: string;
  pin?: string;
  notes?: string;
  expiresAt: string;
  viewsLeft: number | null;
}
