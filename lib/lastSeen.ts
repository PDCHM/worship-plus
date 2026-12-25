import type { SupabaseClient } from "@supabase/supabase-js";

// Records "last active" for the admin dashboard: calls touch_last_seen() at
// most once an hour per user per device (localStorage), and the database also
// only writes when the stored value is over an hour old. Fire-and-forget:
// failures (offline, migration not applied yet) are ignored.
const KEY = "wp-last-seen-v1";
const HOUR_MS = 60 * 60 * 1000;

export function touchLastSeen(supabase: SupabaseClient, userId: string): void {
  try {
    const raw = localStorage.getItem(KEY);
    const prev = raw ? (JSON.parse(raw) as { id?: string; at?: number }) : null;
    if (prev && prev.id === userId && typeof prev.at === "number" && Date.now() - prev.at < HOUR_MS) return;
    void Promise.resolve(supabase.rpc("touch_last_seen")).then(({ error }) => {
      if (!error) {
        try { localStorage.setItem(KEY, JSON.stringify({ id: userId, at: Date.now() })); } catch {}
      }
    }, () => {});
  } catch {}
}
