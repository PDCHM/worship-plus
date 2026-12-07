import * as Sentry from "@sentry/nextjs";

// Server-side photo-import rate limit: 10 per rolling hour and 30 per
// Singapore calendar day, per signed-in user. The counting lives in Postgres
// (claim_photo_import(), migration 20261210120000) so it is durable and shared
// across every serverless instance — never in memory here.
//
// FAIL-OPEN: if the check itself fails (function not migrated yet, network
// blip, unexpected reply) the import is ALLOWED and the failure is logged, so
// a counter glitch never blocks a real user. Only an explicit
// {"allowed": false} from the database blocks.

export type PhotoImportLimit =
  | { allowed: true }
  | { allowed: false; scope: "hour" | "day"; limit: number; retryAfterSeconds: number };

// The slice of a Supabase client this needs (the route passes the caller's
// cookie-session client, so auth.uid() inside the function is that user).
type RpcClient = {
  rpc: (fn: string) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
};

let warnedMissing = false;

export async function claimPhotoImport(supabase: RpcClient): Promise<PhotoImportLimit> {
  try {
    const { data, error } = await supabase.rpc("claim_photo_import");
    if (error) {
      const missing = error.code === "PGRST202" || error.code === "42883";
      if (missing) {
        // Migration not applied yet: expected until it is. Log once per instance.
        if (!warnedMissing) console.warn("[import-photo] rate limit off: claim_photo_import() not found — apply migration 20261210120000");
        warnedMissing = true;
      } else {
        console.error("[import-photo] rate-limit check failed — allowing", error.code, error.message);
        Sentry.captureMessage("photo-import rate-limit check failed", { level: "warning", extra: { code: error.code, message: error.message } });
      }
      return { allowed: true };
    }
    const d = (data ?? {}) as { allowed?: unknown; scope?: unknown; limit?: unknown; retry_after_seconds?: unknown };
    if (d.allowed === false) {
      const scope = d.scope === "day" ? "day" : "hour";
      const limit = typeof d.limit === "number" ? d.limit : scope === "day" ? 30 : 10;
      const retry = typeof d.retry_after_seconds === "number" && d.retry_after_seconds > 0 ? Math.ceil(d.retry_after_seconds) : 3600;
      return { allowed: false, scope, limit, retryAfterSeconds: retry };
    }
    if (d.allowed !== true) {
      console.error("[import-photo] unexpected rate-limit reply — allowing", data);
      Sentry.captureMessage("photo-import rate-limit unexpected reply", { level: "warning", extra: { data } });
    }
    return { allowed: true };
  } catch (e) {
    console.error("[import-photo] rate-limit check threw — allowing", e);
    Sentry.captureException(e, { tags: { source: "photo-import-rate-limit" } });
    return { allowed: true };
  }
}

// Friendly 429 text. Hour: "in about N minutes"; day: "tomorrow".
export function photoImportLimitMessage(r: Extract<PhotoImportLimit, { allowed: false }>): string {
  if (r.scope === "day") {
    return `You've hit today's photo-import limit (${r.limit} a day). Try again tomorrow, or add the song manually.`;
  }
  const mins = Math.max(1, Math.ceil(r.retryAfterSeconds / 60));
  const when = mins >= 60 ? "in about an hour" : `in about ${mins} minute${mins === 1 ? "" : "s"}`;
  return `You've hit the photo-import limit (${r.limit} an hour). Try again ${when}, or add the song manually.`;
}
