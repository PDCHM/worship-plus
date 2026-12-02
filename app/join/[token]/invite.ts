// Personalised-invite helpers shared by the server wrapper (link preview) and
// the client join page. Pure: no Supabase, no React.
//
// Everything here is user-provided (a leader typed the name; team names and
// display names are free text), so values are only ever rendered as TEXT —
// React escapes it in the page and Next escapes it in <meta> attributes. On
// top of that, clean() strips control and bidi-override characters (so a name
// can't visually reorder the sentence) and caps the length for previews.

export type InvitePreview = {
  name: string;
  roleLabel: string | null;
  instrumentId: string | null;
  instrumentLabel: string | null;
  instrumentEmoji: string | null;
  teamName: string | null;
  leaderName: string | null;
};

const ROLE_LABELS: Record<string, string> = { co_leader: "Co-leader", editor: "Editor", member: "Member" };

// Same ids/labels as the Teams instrument picker (GroupsView INSTRUMENTS).
const INSTRUMENTS: Record<string, { label: string; emoji: string }> = {
  guitar: { label: "Guitar", emoji: "🎸" },
  keys: { label: "Keys", emoji: "🎹" },
  drums: { label: "Drums", emoji: "🥁" },
  vocals: { label: "Vocals", emoji: "🎤" },
  bass: { label: "Bass", emoji: "🎸" },
  cajon: { label: "Cajon", emoji: "🪘" },
  sound_team: { label: "Sound", emoji: "🎚️" },
  other: { label: "Other", emoji: "🎵" },
};

const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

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
const EMAIL_LIKE = /[@\uff20\ufe6b]/;

/** clean() + never an email-like value. */
export function safeName(v: unknown, max = 60): string | null {
  const s = clean(v, max);
  return s && !EMAIL_LIKE.test(s) ? s : null;
}

/** The /join/[token] path segment → the real token. Next can hand the segment
 *  over still percent-encoded ("+" as "%2B", "/" as "%2F"); tokens are base64
 *  or base64url and never contain "%", so one safe decode gives the stored
 *  token. Used by the server preview AND the client join calls. */
export function readToken(raw: string): string {
  try { return decodeURIComponent(raw); } catch { return raw; }
}

type PreviewRow = {
  display_name?: unknown; role?: unknown; instrument?: unknown;
  instrument_detail?: unknown; group_name?: unknown; leader_name?: unknown;
};

/** invite_preview row → display data, or null when there's no name to greet
 *  (the page and link preview then stay generic). */
export function toPreview(row: PreviewRow | null | undefined): InvitePreview | null {
  if (!row) return null;
  const name = safeName(row.display_name, 40);
  if (!name) return null;
  const role = typeof row.role === "string" ? row.role : "";
  const insId = typeof row.instrument === "string" && INSTRUMENTS[row.instrument] ? row.instrument : null;
  const ins = insId ? INSTRUMENTS[insId] : null;
  // Sound role ("FOH") or a custom "Other" instrument lives in instrument_detail,
  // as in the Teams member list; blank falls back to the category name.
  const custom = insId === "sound_team" || insId === "other" ? safeName(row.instrument_detail, 20) : null;
  return {
    name,
    roleLabel: ROLE_LABELS[role] ?? null,
    instrumentId: insId,
    instrumentLabel: ins ? custom ?? ins.label : null,
    instrumentEmoji: ins ? ins.emoji : null,
    teamName: safeName(row.group_name, 60),
    leaderName: safeName(row.leader_name, 40),
  };
}

/** Link-preview (Open Graph) title + description for a personalised invite. */
export function inviteOgText(p: InvitePreview): { title: string; description: string } {
  const as = [p.roleLabel, p.instrumentLabel].filter(Boolean).join(" · ");
  const who = p.leaderName
    ? `${p.leaderName} invited you to join`
    : `You've been invited to join${p.teamName ? ` ${p.teamName}` : ""}`;
  return {
    title: `${p.name}, you're invited to the worship team`,
    description: `${who} on Worship+${as ? ` as ${as}` : ""}. Tap to accept.`,
  };
}
