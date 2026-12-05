"use client";

import { deliverFile } from "@/lib/deliverFile";
import { FREE_MODEL } from "@/lib/flags";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Avatar from "@/app/_components/Avatar";
import {
  DEFAULT_SETTINGS,
  type Settings,
} from "@/lib/song";
import { type Plan } from "@/lib/plans";
import { createClient } from "@/lib/supabase/client";
import { clearCache } from "@/lib/offline/cache";
import SubscriptionSection from "@/app/_components/SubscriptionSection";
import SupportForm from "@/app/_components/SupportForm";
import SupportModal from "@/app/_components/SupportModal";
import { DISPLAY_NAME_MAX, validateDisplayName } from "@/lib/safeText";

type Props = {
  settings: Settings;
  onChange: (settings: Settings) => void;
  isDark: boolean;
  plan: Plan;
  onUpgrade: () => void;
  // "Your name" (profiles.full_name). onSaveName resolves to null on success
  // or an error message.
  fullName?: string | null;
  onSaveName?: (name: string) => Promise<string | null>;
  // Profile header + the items that used to live in the avatar dropdown (the
  // avatar now opens this page): Help & icon guide and Sign out.
  email?: string | null;
  avatarUrl?: string | null;
  onOpenHelp?: () => void;
  onSignOut?: () => void;
};

export default function SettingsView({ settings, onChange, plan, onUpgrade, fullName = null, onSaveName, email = null, avatarUrl = null, onOpenHelp, onSignOut }: Props) {
  const update = (patch: Partial<Settings>) =>
    onChange({ ...settings, ...patch });

  const resetAll = () => onChange(DEFAULT_SETTINGS);
  const [supportOpen, setSupportOpen] = useState(false);
  // Help & Support: the feedback form opens from a compact row.
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  // Pencil on the profile card → the EXISTING "Your name" field in Account.
  const editName = () => {
    const el = document.getElementById("settings-your-name") as HTMLInputElement | null;
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.focus({ preventScroll: true });
  };
  const profileName = fullName?.trim() || email?.split("@")[0] || "Your profile";

  return (
    <div className="max-w-3xl w-full mx-auto px-4 sm:px-6 py-5 md:py-6 space-y-3.5">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Settings</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
          Personalise the way Worship+ looks and prints
        </p>
      </div>

      {/* ── Profile ── */}
      <div data-settings-profile className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm px-4 py-3 md:px-5 flex items-center gap-3">
        <Avatar url={avatarUrl} name={fullName} email={email} className="w-12 h-12 text-base shrink-0" />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate">{profileName}</div>
          {email && <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">{email}</div>}
        </div>
        {onSaveName && (
          <button type="button" onClick={editName} aria-label="Edit your name" title="Edit your name"
            className="w-9 h-9 shrink-0 rounded-lg flex items-center justify-center text-slate-500 hover:text-[#6350ef] dark:hover:text-[#b3a3ff] hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
          </button>
        )}
      </div>

      {/* Hidden under the free model — see FREE_MODEL in lib/flags.ts. */}
      {!FREE_MODEL && <SubscriptionSection plan={plan} onUpgrade={onUpgrade} />}

      {/* ── Appearance ── */}
      {/* Lyric font size, chart font, and show-chords live in the Quick Actions
          panel instead — there the change previews live on the chart, which can't
          happen from this page. */}
      <Section title="Appearance" icon="appearance">
        <Row label="Dark mode" toggle>
          <button
            type="button"
            onClick={() => update({ darkMode: !settings.darkMode })}
            role="switch"
            aria-checked={settings.darkMode}
            aria-label="Toggle dark mode"
            className={`relative w-12 h-7 rounded-full transition-colors ${
              settings.darkMode ? "bg-[#9d8bff] dark:bg-[#7d6cf5]" : "bg-slate-200 dark:bg-slate-700"
            }`}
          >
            <span className={`absolute top-0.5 left-0.5 w-6 h-6 rounded-full bg-white shadow-md transition-transform ${
              settings.darkMode ? "translate-x-5" : "translate-x-0"
            }`} />
          </button>
        </Row>
      </Section>

      {/* ── Music & Playback ── (one card; each toggle keeps its own setting) */}
      <Section title="Music &amp; Playback" icon="music">
        <Row label="Capo on by default" hint="Show capo selector on new songs" toggle>
          <button
            type="button"
            onClick={() => update({ capoByDefault: !settings.capoByDefault })}
            role="switch"
            aria-checked={settings.capoByDefault}
            className={`relative w-12 h-7 rounded-full transition-colors ${
              settings.capoByDefault ? "bg-[#9d8bff] dark:bg-[#7d6cf5]" : "bg-slate-200 dark:bg-slate-700"
            }`}
          >
            <span className={`absolute top-0.5 left-0.5 w-6 h-6 rounded-full bg-white shadow-md transition-transform ${
              settings.capoByDefault ? "translate-x-5" : "translate-x-0"
            }`} />
          </button>
        </Row>
        <div className="h-px bg-slate-100 dark:bg-slate-800" aria-hidden="true" />
        <Row label="Show metronome pill" hint="The floating tempo control on songs with a saved BPM. Turn off to hide it everywhere." toggle>
          <button
            type="button"
            onClick={() => update({ showMetronomePill: !settings.showMetronomePill })}
            role="switch"
            aria-checked={settings.showMetronomePill}
            aria-label="Toggle metronome pill"
            className={`relative w-12 h-7 rounded-full transition-colors ${
              settings.showMetronomePill ? "bg-[#9d8bff] dark:bg-[#7d6cf5]" : "bg-slate-200 dark:bg-slate-700"
            }`}
          >
            <span className={`absolute top-0.5 left-0.5 w-6 h-6 rounded-full bg-white shadow-md transition-transform ${
              settings.showMetronomePill ? "translate-x-5" : "translate-x-0"
            }`} />
          </button>
        </Row>
      </Section>

      {/* ── Print ── */}
      <Section title="Print" icon="print">
        <Row label="Page size">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 seg-group">
            {(["A4", "Letter"] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => update({ printLayout: p })}
                className={`h-10 px-4 text-sm font-medium transition-colors ${
                  settings.printLayout === p
                    ? "bg-[#efe9fe] text-[#6350ef] ring-1 ring-inset ring-[#e0d6fb] dark:bg-[#2a2440] dark:text-[#b3a3ff] dark:ring-[#3a3358]"
                    : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                }`}
              >
                {p}
              </button>
            ))}
          </div>
        </Row>
        <Row label="Columns" hint="2-column layout fits more on one page">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 seg-group">
            {([1, 2] as const).map((cols) => (
              <button
                key={cols}
                type="button"
                onClick={() => update({ printColumns: cols })}
                className={`h-10 px-4 text-sm font-medium transition-colors ${
                  (settings.printColumns ?? 1) === cols
                    ? "bg-[#efe9fe] text-[#6350ef] ring-1 ring-inset ring-[#e0d6fb] dark:bg-[#2a2440] dark:text-[#b3a3ff] dark:ring-[#3a3358]"
                    : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                }`}
              >
                {cols === 1 ? "1 Column" : "2 Columns"}
              </button>
            ))}
          </div>
        </Row>
        <Row label="Setlist songs" hint="Compact fits several songs per page">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 seg-group">
            {([false, true] as const).map((pack) => (
              <button
                key={String(pack)}
                type="button"
                aria-pressed={(settings.printPackSongs ?? false) === pack}
                onClick={() => update({ printPackSongs: pack })}
                className={`h-10 px-4 text-sm font-medium transition-colors ${
                  (settings.printPackSongs ?? false) === pack
                    ? "bg-[#efe9fe] text-[#6350ef] ring-1 ring-inset ring-[#e0d6fb] dark:bg-[#2a2440] dark:text-[#b3a3ff] dark:ring-[#3a3358]"
                    : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                }`}
              >
                {pack ? "Compact" : "New page each"}
              </button>
            ))}
          </div>
        </Row>
      </Section>

      {/* ── Account ── */}
      <AccountSection fullName={fullName} onSaveName={onSaveName} />

      {/* ── Help & Support ── */}
      <div className={CARD}>
        <SectionHeader title="Help &amp; Support" icon="help" className="mb-2" />
        {onOpenHelp && (
          <button type="button" onClick={onOpenHelp} data-settings-help-guide
            className={LINK_ROW}>
            <span className="flex-1 text-left">Help &amp; icon guide</span>
            <Chevron />
          </button>
        )}
        <button type="button" onClick={() => setFeedbackOpen((o) => !o)} aria-expanded={feedbackOpen} data-settings-feedback
          className={LINK_ROW + (onOpenHelp ? " border-t border-slate-100 dark:border-slate-800" : "")}>
          <span className="flex-1 text-left">Report a bug or send feedback</span>
          <Chevron down={feedbackOpen} />
        </button>
        {feedbackOpen && (
          <div className="pt-2">
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
              Found a bug, have feedback, or need a hand? Send us a note and we&rsquo;ll get back to you.
            </p>
            <SupportForm />
          </div>
        )}
      </div>

      {/* ── Support Worship+ (optional Ko-fi tip jar; unlocks nothing) ── */}
      <button type="button" onClick={() => setSupportOpen(true)}
        className="w-full rounded-2xl bg-[#f3f0ff] dark:bg-violet-500/10 ring-1 ring-violet-200/80 dark:ring-violet-800/60 p-5 md:p-6 flex items-center gap-4 text-left hover:bg-[#ebe4ff] dark:hover:bg-violet-500/15 transition-colors">
        <span className="w-11 h-11 shrink-0 rounded-xl bg-white dark:bg-slate-900 flex items-center justify-center text-xl shadow-sm" aria-hidden="true">☕</span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-[#6a4cf0] dark:text-violet-300">Support Worship+</span>
          <span className="block text-xs text-slate-600 dark:text-slate-400 mt-0.5">Optional — the app stays free either way.</span>
        </span>
        <svg className="shrink-0 text-[#a99be0] dark:text-violet-400/70" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
      </button>
      {supportOpen && <SupportModal onClose={() => setSupportOpen(false)} />}

      {/* ── Sign out (moved here from the old avatar dropdown) ── */}
      {onSignOut && (
        <button type="button" onClick={onSignOut} data-settings-signout
          className="w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm px-4 py-3 md:px-5 flex items-center gap-3 text-sm font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" /></svg>
          Sign out
        </button>
      )}

      <div className="pt-2 flex flex-col items-center gap-3">
        <button
          type="button"
          onClick={resetAll}
          className="text-sm font-medium text-rose-700 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 transition-colors"
        >
          Reset all settings to defaults
        </button>
        {/* Legal — moved from the old avatar dropdown's footer. */}
        <div data-settings-legal className="text-xs text-slate-500 dark:text-slate-500">
          <Link href="/terms" className="hover:text-[#6a4cf0] dark:hover:text-violet-300 transition-colors">Terms</Link>
          <span className="mx-2" aria-hidden="true">·</span>
          <Link href="/privacy" className="hover:text-[#6a4cf0] dark:hover:text-violet-300 transition-colors">Privacy</Link>
        </div>
      </div>
    </div>
  );
}

// Account management: export every row the user owns as a JSON download, and a
// danger-zone delete guarded by a typed-DELETE confirmation. Both call
// server-side routes that resolve the user from the session cookie (the client
// never passes a user id). After a successful delete the session is already
// dead server-side, so we sign out locally and bounce to /login.
// "Your name": the signed-in user's own profiles.full_name — shown to their
// teams (e.g. "invited by <name>" on invites). Validated by validateDisplayName
// (unsafe characters stripped, 1–60 chars, no email addresses).
function NameField({ fullName, onSaveName }: { fullName: string | null; onSaveName: (name: string) => Promise<string | null> }) {
  const [value, setValue] = useState(fullName ?? "");
  const [saved, setSaved] = useState(fullName ?? "");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // Pick up the profile once it loads (or changes elsewhere) unless the user is mid-edit.
  const [prevProp, setPrevProp] = useState(fullName);
  if (fullName !== prevProp) {
    setPrevProp(fullName);
    if (value === saved) { setValue(fullName ?? ""); setSaved(fullName ?? ""); }
  }
  const check = validateDisplayName(value);
  const unchanged = check.ok && check.name === saved;
  const save = async () => {
    if (saving) return;
    if (!check.ok) { setMsg({ ok: false, text: check.error }); return; }
    if (unchanged) return;
    setSaving(true); setMsg(null);
    const err = await onSaveName(check.name);
    setSaving(false);
    if (err) { setMsg({ ok: false, text: err }); return; }
    setValue(check.name); setSaved(check.name);
    setMsg({ ok: true, text: "Name saved" });
  };
  return (
    <div className="mb-4" data-settings-name>
      <label htmlFor="settings-your-name" className="font-medium text-sm text-slate-900 dark:text-slate-100">Your name</label>
      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Shown to your teams, e.g. on invites you send</div>
      <form className="flex items-center gap-3 mt-2 flex-wrap" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <input
          id="settings-your-name"
          type="text"
          value={value}
          maxLength={DISPLAY_NAME_MAX}
          autoComplete="name"
          placeholder="e.g. Pastor Pete"
          onChange={(e) => { setValue(e.target.value); setMsg(null); }}
          className="h-10 flex-1 min-w-[12rem] px-3 rounded-xl text-base sm:text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-[#735fee]/40 focus:border-[#735fee]"
        />
        <button
          type="submit"
          disabled={saving || !check.ok || unchanged}
          className="h-10 px-4 rounded-xl text-sm font-semibold bg-slate-900 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </form>
      {(msg || (!check.ok && value !== saved)) && (
        <p role="status" data-settings-name-msg className={"text-xs mt-2 " + (msg?.ok ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400")}>
          {msg ? msg.text : !check.ok ? check.error : ""}
        </p>
      )}
    </div>
  );
}

function AccountSection({ fullName, onSaveName }: { fullName: string | null; onSaveName?: (name: string) => Promise<string | null> }) {
  const router = useRouter();
  const [supabase] = useState(() => createClient());
  const [email, setEmail] = useState<string | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const [confirm, setConfirm] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void supabase.auth.getUser().then(({ data }) => {
      if (active) setEmail(data.user?.email ?? null);
    });
    return () => {
      active = false;
    };
  }, [supabase]);

  const exportData = async () => {
    if (exporting) return;
    setExporting(true);
    setExportError(null);
    try {
      const res = await fetch("/api/account/export");
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setExportError(typeof data?.error === "string" ? data.error : "Could not build your export. Try again.");
        setExporting(false);
        return;
      }
      const blob = await res.blob();
      // Fetched first, so no tap gesture is left for the iOS share sheet;
      // deliverFile then falls back to a download (revoked after a delay, which
      // WebKit needs — an instant revoke could abort it).
      deliverFile(blob, `worship-plus-export-${new Date().toISOString().slice(0, 10)}.json`);
    } catch {
      setExportError("Could not build your export. Check your connection.");
    } finally {
      setExporting(false);
    }
  };

  const deleteAccount = async () => {
    if (deleting || confirm !== "DELETE") return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch("/api/account/delete", { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setDeleteError(typeof data?.error === "string" ? data.error : "Could not delete your account. Try again.");
        setDeleting(false);
        return;
      }
      // Account row is gone server-side; clear the local session, the offline
      // library cache, and leave.
      await clearCache();
      await supabase.auth.signOut();
      router.replace("/login");
    } catch {
      setDeleteError("Could not delete your account. Check your connection.");
      setDeleting(false);
    }
  };

  return (
    <div className={CARD}>
      <SectionHeader title="Account" icon="account" className="mb-3" />

      {email && (
        <p className="text-xs text-slate-500 dark:text-slate-400 -mt-1 mb-3">
          Signed in as <span className="font-medium text-slate-700 dark:text-slate-300">{email}</span>
        </p>
      )}

      {onSaveName && <NameField fullName={fullName} onSaveName={onSaveName} />}

      <Row label="Export your data" hint="Download all your songs, setlists and comments as a JSON file">
        <button
          type="button"
          onClick={exportData}
          disabled={exporting}
          className="h-10 px-4 rounded-xl text-sm font-semibold bg-slate-900 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200 transition-colors disabled:opacity-60"
        >
          {exporting ? "Preparing…" : "Export data"}
        </button>
      </Row>
      {exportError && (
        <p className="text-xs text-rose-700 dark:text-rose-400 mt-2">{exportError}</p>
      )}

      {/* ── Danger zone ── */}
      <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800">
        <h3 className="text-sm font-semibold text-rose-700 dark:text-rose-400">Delete account</h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          Permanently deletes your account and all your songs, setlists, folders and comments.
          This cannot be undone. Type <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">DELETE</span> to confirm.
        </p>
        <div className="flex items-center gap-3 mt-3 flex-wrap">
          <input
            type="text"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="DELETE"
            aria-label="Type DELETE to confirm account deletion"
            className="h-10 px-3 rounded-xl text-base sm:text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-rose-500/40 focus:border-rose-500"
          />
          <button
            type="button"
            onClick={deleteAccount}
            disabled={deleting || confirm !== "DELETE"}
            className="h-10 px-4 rounded-xl text-sm font-semibold bg-rose-600 text-white hover:bg-rose-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {deleting ? "Deleting…" : "Delete my account"}
          </button>
        </div>
        {deleteError && (
          <p className="text-xs text-rose-700 dark:text-rose-400 mt-2">{deleteError}</p>
        )}
      </div>
    </div>
  );
}

/* ── Section header: category icon badge + title ─────────────────────────── */
type SectionIcon = "appearance" | "music" | "print" | "account" | "help";
// `lightIcon`: optional deeper icon colour for LIGHT mode only (the tint and the
// dark-mode icon still use `color`). Print's amber needs it to reach ~3:1.
const SECTION_ICON: Record<SectionIcon, { color: string; lightIcon?: string; paths: React.ReactNode }> = {
  appearance: { color: "#7C5CFC", paths: <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /> },
  music: { color: "#EC4899", paths: <><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></> },
  print: { color: "#F59E0B", lightIcon: "#D97706", paths: <><polyline points="6 9 6 2 18 2 18 9" /><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" /><rect x="6" y="14" width="12" height="8" /></> },
  account: { color: "#64748B", paths: <><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></> },
  help: { color: "#3B82F6", paths: <><circle cx="12" cy="12" r="10" /><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" /><line x1="12" y1="17" x2="12.01" y2="17" /></> },
};

/* Theme-safe badge: the background is a translucent tint OF the icon colour
   (12% light / 22% dark) and the dark-mode icon is lifted toward white, so one
   colour per section works on both themes — no light-only pastel. */
function SectionBadge({ icon }: { icon: SectionIcon }) {
  const { color, lightIcon, paths } = SECTION_ICON[icon];
  return (
    <span aria-hidden="true" data-section-badge={icon}
      style={{ "--badge": color, "--badge-fg": lightIcon ?? color } as React.CSSProperties}
      className="w-[42px] h-[42px] rounded-[13px] shrink-0 flex items-center justify-center bg-[color-mix(in_srgb,var(--badge)_12%,transparent)] dark:bg-[color-mix(in_srgb,var(--badge)_22%,transparent)] text-[var(--badge-fg)] dark:text-[color-mix(in_srgb,var(--badge)_70%,white)]">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{paths}</svg>
    </span>
  );
}

function SectionHeader({ title, icon, sub, action, className = "" }: {
  title: string; icon: SectionIcon; sub?: React.ReactNode; action?: React.ReactNode; className?: string;
}) {
  return (
    <div className={"flex items-center gap-3 " + className}>
      <SectionBadge icon={icon} />
      <div className="min-w-0 flex-1">
        <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">{title}</h2>
        {sub && <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{sub}</p>}
      </div>
      {action}
    </div>
  );
}

// Compact card used by every settings section.
const CARD = "rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm px-4 py-3.5 md:px-5 md:py-4";
// A tappable row inside a card (Help & icon guide, Report a bug…).
const LINK_ROW = "w-full min-h-[44px] flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-slate-100 hover:text-[#6350ef] dark:hover:text-[#b3a3ff] transition-colors";
function Chevron({ down = false }: { down?: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
      className={"shrink-0 text-slate-400 dark:text-slate-500 transition-transform " + (down ? "rotate-90" : "")}><polyline points="9 18 15 12 9 6" /></svg>
  );
}

function Section({
  title, icon, action, children,
}: {
  title: string; icon: SectionIcon; action?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <div className={CARD}>
      <SectionHeader title={title} icon={icon} action={action} className="mb-3" />
      <div className="space-y-3">{children}</div>
    </div>
  );
}

/* Label (+ hint) on the left, control on the right. Toggle rows never wrap
   (the switch stays right, the text wraps); other rows (Print's segmented
   controls) still wrap on narrow screens, with the control kept right-aligned. */
function Row({
  label, hint, toggle = false, children,
}: {
  label: string; hint?: string; toggle?: boolean; children: React.ReactNode;
}) {
  return (
    <div data-settings-row className={"flex items-center justify-between gap-4 " + (toggle ? "" : "flex-wrap")}>
      <div className="min-w-0 flex-1">
        <div className="font-medium text-sm text-slate-900 dark:text-slate-100">{label}</div>
        {hint && <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{hint}</div>}
      </div>
      <div className={"shrink-0 " + (toggle ? "" : "ml-auto")}>{children}</div>
    </div>
  );
}

