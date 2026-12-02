// Cleaning for user-provided names (display names, team names, slot names).
// Shared by the invite page / link preview and the Settings "Your name" field.
// Values are always rendered as text (React / Next metadata escape them); this
// additionally strips control, invisible and bidi-override characters so a name
// can't hide text or visually reorder a sentence.

export const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

export function clean(v: unknown, max = 60): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

// Anything with an "@" (incl. full-width / small "@") may be an email address —
// e.g. a leader with no profile name is stored under their email. The invite
// page and its public link preview must never show one, whatever the database
// returns, so such values are dropped here (the caller then falls back).
export const EMAIL_LIKE = /[@\uff20\ufe6b]/;

/** clean() + never an email-like value. */
export function safeName(v: unknown, max = 60): string | null {
  const s = clean(v, max);
  return s && !EMAIL_LIKE.test(s) ? s : null;
}

export const DISPLAY_NAME_MAX = 60;

/** A display name the user typed → the value to save, or an error message.
 *  Strips unsafe characters, collapses whitespace, trims; requires 1–60 chars
 *  and refuses anything email-like (it would be hidden on invites anyway). */
export function validateDisplayName(raw: string): { ok: true; name: string } | { ok: false; error: string } {
  const s = raw.replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();
  if (!s) return { ok: false, error: "Enter your name." };
  if (s.length > DISPLAY_NAME_MAX) return { ok: false, error: `Keep it to ${DISPLAY_NAME_MAX} characters or fewer.` };
  if (EMAIL_LIKE.test(s)) return { ok: false, error: "Use your name, not an email address." };
  return { ok: true, name: s };
}
