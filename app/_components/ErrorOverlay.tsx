"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import * as Sentry from "@sentry/nextjs";

/* On-screen error surface for debugging on real devices (no dev tools on an
   iPhone). The inline <head> script in app/layout.tsx (EARLY_ERROR_SCRIPT)
   starts recording window "error" + "unhandledrejection" into window.__wpErr
   BEFORE any app code runs, so even errors during startup/hydration are kept.
   This component shows every recorded error as a red banner at the top of the
   screen: message, source:line:col, stack, plus the browser and build — with
   Copy and ✕ (dismiss).

   Tap probe (DEVELOPMENT BUILDS ONLY): open any page with ?debug=1 (remembered
   on the device; ?debug=0 turns it off) to also show, after every tap, which
   element the tap actually landed on — that exposes an invisible layer
   swallowing taps. Never in production: a device that once opened ?debug=1
   kept showing the black tap bar to real users, so the probe is compiled out
   of production builds (TAP_PROBE below) regardless of that stored flag.

   Opaque errors are NOT shown: a window "error" whose message is exactly
   "Script error." with no file, line 0 and no stack is the browser masking an
   error from a script on another origin — Safari extensions, content blockers,
   password autofill, the Vercel toolbar. Worship+ serves all its scripts from
   its own origin, so these are never our bugs and carry nothing to act on.
   They are only counted (window.__wpOpaque) and reported to Sentry as one
   low-severity summary per batch (see useOpaqueSummary) so a spike is still
   visible. Every other error and every unhandled rejection shows as before. */

export type RecordedError = { t: number; kind: "error" | "rejection"; message: string; source?: string; stack?: string };
type WpWindow = Window & { __wpErr?: RecordedError[]; __wpOpaque?: number };

const EVT = "wp-error";
const OPAQUE_EVT = "wp-opaque-error";
// First opaque summary goes out this long after the first opaque error (or
// sooner, when the page is hidden/closed); later ones on the next hide.
const OPAQUE_FLUSH_MS = 5 * 60 * 1000;
// Off in every production build (Vercel); only `next dev` gets the tap probe.
const TAP_PROBE = process.env.NODE_ENV !== "production";
const subscribe = (cb: () => void) => { window.addEventListener(EVT, cb); return () => window.removeEventListener(EVT, cb); };
const getCount = () => ((window as WpWindow).__wpErr?.length ?? 0);

/** Inline script for <head>: records errors from the very first moment. */
export const EARLY_ERROR_SCRIPT = `(function(){try{
var L=window.__wpErr=window.__wpErr||[];
function push(o){o.t=Date.now();L.push(o);if(L.length>20)L.shift();try{window.dispatchEvent(new Event('${EVT}'))}catch(e){}}
window.addEventListener('error',function(e){
if(e.message==='Script error.'&&!e.filename&&!e.lineno&&!(e.error&&e.error.stack)){window.__wpOpaque=(window.__wpOpaque||0)+1;try{window.dispatchEvent(new Event('${OPAQUE_EVT}'))}catch(x){}return}
push({kind:'error',message:String(e.message||(e.error&&e.error.message)||'Error'),source:(e.filename||'')+':'+(e.lineno||0)+':'+(e.colno||0),stack:e.error&&e.error.stack?String(e.error.stack):''})});
window.addEventListener('unhandledrejection',function(e){var r=e.reason;push({kind:'rejection',message:'Unhandled promise rejection: '+(r&&r.message?r.message:String(r)),stack:r&&r.stack?String(r.stack):''})});
var q=location.search.match(/[?&]debug=(1|0)/);if(q){try{q[1]==='1'?localStorage.setItem('wp-debug','1'):localStorage.removeItem('wp-debug')}catch(e){}}
}catch(e){}})();`;

/** Let React code (e.g. the error boundary) add to the same banner. */
export function reportError(message: string, stack?: string) {
  const w = window as WpWindow;
  (w.__wpErr ??= []).push({ t: Date.now(), kind: "error", message, stack });
  window.dispatchEvent(new Event(EVT));
}

function describe(el: Element | null): string {
  if (!el) return "(nothing)";
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : "";
  const cls = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).slice(0, 4).join(".") : "";
  const label = el.getAttribute("aria-label") || el.getAttribute("data-chord-id") || (el.textContent || "").trim().slice(0, 24);
  const cs = getComputedStyle(el);
  return `${tag}${id}${cls}${label ? ` "${label}"` : ""} [pos:${cs.position} z:${cs.zIndex} pe:${cs.pointerEvents} ta:${cs.touchAction}]`;
}

/** Aggregate opaque "Script error." events into one low-severity Sentry message
 *  per batch instead of the banner. Individual "Script error." events stay
 *  dropped by Sentry's default filter; this summary's text doesn't match it. */
function useOpaqueSummary() {
  useEffect(() => {
    const w = window as WpWindow;
    let reported = 0;
    let timer: number | null = null;
    let firstSent = false;
    const flush = () => {
      if (timer !== null) { window.clearTimeout(timer); timer = null; }
      const n = (w.__wpOpaque ?? 0) - reported;
      if (n <= 0) return;
      reported += n;
      firstSent = true;
      Sentry.captureMessage(`opaque cross-origin script error (${n})`, {
        level: "info",
        fingerprint: ["opaque-cross-origin-script-error"],
        tags: { kind: "opaque_script_error" },
        extra: { count: n, totalThisPage: w.__wpOpaque ?? 0 },
      });
    };
    const onOpaque = () => {
      if (!firstSent && timer === null) timer = window.setTimeout(flush, OPAQUE_FLUSH_MS);
    };
    const onHidden = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener(OPAQUE_EVT, onOpaque);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHidden);
    if ((w.__wpOpaque ?? 0) > 0) onOpaque(); // recorded before hydration
    return () => {
      window.removeEventListener(OPAQUE_EVT, onOpaque);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHidden);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);
}

export default function ErrorOverlay() {
  useOpaqueSummary();
  const count = useSyncExternalStore(subscribe, getCount, () => 0);
  const [dismissedAt, setDismissedAt] = useState(0); // hide errors recorded up to this count
  const [copied, setCopied] = useState(false);
  const debug = useSyncExternalStore(subscribe, () => { if (!TAP_PROBE) return false; try { return localStorage.getItem("wp-debug") === "1"; } catch { return false; } }, () => false);
  const [lastTap, setLastTap] = useState<string | null>(null);

  useEffect(() => {
    if (!debug) return;
    const onDown = (e: PointerEvent) => {
      const under = document.elementFromPoint(e.clientX, e.clientY);
      setLastTap(`${e.pointerType} tap @${Math.round(e.clientX)},${Math.round(e.clientY)} → target: ${describe(e.target as Element)}${under && under !== e.target ? ` | topmost: ${describe(under)}` : ""}`);
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [debug]);

  const all = typeof window === "undefined" ? [] : ((window as WpWindow).__wpErr ?? []);
  const errors = all.slice(Math.min(dismissedAt, count));
  if (!errors.length && !(debug && lastTap)) return null;

  const text = [
    `Worship+ ${process.env.NEXT_PUBLIC_BUILD_ID?.slice(0, 7) || "dev"} · ${typeof navigator !== "undefined" ? navigator.userAgent : ""}`,
    ...errors.map((e) => `[${new Date(e.t).toLocaleTimeString()}] ${e.message}${e.source ? `\n  at ${e.source}` : ""}${e.stack ? `\n${e.stack}` : ""}`),
  ].join("\n\n");

  return (
    <div role="alert"
      className="fixed inset-x-0 top-0 z-[2147483647] max-h-[55vh] overflow-auto bg-red-700 text-white shadow-2xl print:hidden"
      style={{ paddingTop: "env(safe-area-inset-top, 0px)" }}>
      {errors.length > 0 && (
        <div className="px-3 py-2">
          <div className="flex items-center gap-2">
            <strong className="text-sm">⚠ {errors.length} error{errors.length > 1 ? "s" : ""} — screenshot this</strong>
            <button type="button" className="ml-auto h-8 rounded-md bg-white/20 px-3 text-xs font-semibold"
              onClick={() => { void navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(() => {}); }}>
              {copied ? "Copied" : "Copy"}
            </button>
            <button type="button" aria-label="Dismiss errors" className="h-8 w-8 rounded-md bg-white/20 text-sm font-bold"
              onClick={() => { setDismissedAt(count); setCopied(false); }}>✕</button>
          </div>
          <pre className="mt-1.5 whitespace-pre-wrap break-words font-mono text-[11px] leading-snug select-text">{text}</pre>
        </div>
      )}
      {debug && lastTap && (
        <div className="border-t border-white/20 bg-slate-900/90 px-3 py-1.5 font-mono text-[11px] leading-snug break-words select-text">
          {lastTap}
        </div>
      )}
    </div>
  );
}
