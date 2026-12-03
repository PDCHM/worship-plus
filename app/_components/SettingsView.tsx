"use client";

import { FREE_MODEL } from "@/lib/flags";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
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
};

export default function SettingsView({ settings, onChange, plan, onUpgrade, fullName = null, onSaveName }: Props) {
  const update = (patch: Partial<Settings>) =>
    onChange({ ...settings, ...patch });

  const resetAll = () => onChange(DEFAULT_SETTINGS);
  const [supportOpen, setSupportOpen] = useState(false);

  return (
    <div className="max-w-3xl w-full mx-auto px-4 sm:px-6 py-6 md:py-8 space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Settings</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
          Personalise the way Worship+ looks and prints
        </p>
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
      </Section>

      {/* ── Account ── */}
      <AccountSection fullName={fullName} onSaveName={onSaveName} />

      {/* ── Help & Support ── */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm p-5 md:p-6">
        <SectionHeader title="Help &amp; Support" icon="help" className="mb-4"
          sub={<>Found a bug, have feedback, or need a hand? Send us a note and we&rsquo;ll get back to you.</>} />
        <SupportForm />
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

      <div className="pt-4">
        <button
          type="button"
          onClick={resetAll}
          className="text-sm font-medium text-rose-700 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 transition-colors"
        >
          Reset all settings to defaults
        </button>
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
    <div className="mb-5" data-settings-name>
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
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `worship-plus-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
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
    <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm p-5 md:p-6">
      <SectionHeader title="Account" icon="account" className="mb-4" />

      {email && (
        <p className="text-xs text-slate-500 dark:text-slate-400 -mt-2 mb-4">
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
      <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800">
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

function Section({
  title, icon, action, children,
}: {
  title: string; icon: SectionIcon; action?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm p-5 md:p-6">
      <SectionHeader title={title} icon={icon} action={action} className="mb-4" />
      <div className="space-y-4">{children}</div>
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

