"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { createClient } from "@/lib/supabase/client";
import OAuthButtons from "@/app/_components/OAuthButtons";
import EmailSignIn from "@/app/_components/EmailSignIn";
import { cacheGetIdentity } from "@/lib/offline/cache";
import { isPaidPlan } from "@/lib/plans";

// Where to send the user after auth. If they arrived from a paid pricing CTA
// (/login?plan=team), carry the plan so /app can auto-resume Stripe Checkout.
function postAuthNext(): string {
  const params = new URLSearchParams(window.location.search);
  const plan = params.get("plan");
  if (plan && isPaidPlan(plan)) return `/app?plan=${encodeURIComponent(plan)}`;
  // "Open in Worship+" on a shared setlist page: land on that setlist after
  // signing in. Only this exact shape is honoured (no open redirect).
  const next = params.get("next");
  if (next && /^\/app\?setlist=[A-Za-z0-9-]{1,64}$/.test(next)) return next;
  return "/app";
}

// The OAuth/magic-link redirect target. Threads `next` through the callback so
// the chosen plan survives the round-trip through Google / the email link.
function authCallbackUrl(): string {
  return `${window.location.origin}/auth/callback?next=${encodeURIComponent(postAuthNext())}`;
}

export default function LoginPage() {
  const router = useRouter();
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();
    (async () => {
      // OFFLINE FIRST. getUser() is a live request; with no network it fails and
      // would strand a signed-in musician on a login page whose only methods
      // (Google/Apple OAuth, magic link) all need the internet they don't have.
      // A locally persisted session — or, if its access token has expired,
      // simply the identity of whoever last signed in on this device — is enough
      // to hand them back to /app, which opens the cached library.
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        const { data } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
        const known = data?.session?.user ?? (await cacheGetIdentity().catch(() => undefined));
        if (cancelled) return;
        if (known) { router.replace(postAuthNext()); return; }
        setCheckingAuth(false);
        return;
      }
      // Time-boxed: a getUser() that never settles (auth storage lock, half-dead
      // network) used to leave this page on an endless spinner. After 6s show
      // the sign-in form; a later answer still redirects if they're signed in.
      const failsafe = setTimeout(() => { if (!cancelled) setCheckingAuth(false); }, 6000);
      const { data: { user } } = await supabase.auth.getUser()
        .catch(() => ({ data: { user: null } }))
        .finally(() => clearTimeout(failsafe));
      if (cancelled) return;
      if (user) {
        // Already authed (e.g. a logged-in user hit a pricing CTA): honour the
        // pending plan instead of dropping them on a bare /app.
        router.replace(postAuthNext());
      } else {
        setCheckingAuth(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  useEffect(() => {
    // Reasons handed back by /auth/callback. A magic link that silently does
    // nothing is the worst failure mode there is — the user can't tell whether
    // to wait, retry, or check a different inbox — so each case says what to do.
    const params = new URLSearchParams(window.location.search);
    const reason = params.get("error");
    if (reason === "link_expired") {
      setError("That sign-in link has expired. Enter your email below for a fresh one.");
    } else if (reason === "link_unusable") {
      setError("That link couldn't be used — open it in the same browser you requested it from, and only once. Send yourself a new one below.");
    } else if (reason) {
      setError("Sign-in failed. Please try again.");
    }
  }, []);

  // Leaving the checking state: drop the installed-app launch colours (set by
  // the head script in app/layout.tsx) so the form renders on its own theme.
  useEffect(() => {
    if (checkingAuth) return;
    document.documentElement.classList.remove("wp-launch");
    document.getElementById("wp-launch-theme")?.remove();
  }, [checkingAuth]);

  if (checkingAuth) {
    // Same static splash as /app (no spinner): dark in the installed app.
    return (
      <div role="status" aria-label="Loading Worship+" className="wp-splash fixed inset-0 flex items-center justify-center">
        <Image src="/icon-512.png" alt="" width={512} height={512} priority unoptimized draggable={false}
          className="w-40 h-40 md:w-56 md:h-56 select-none" />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-6 pt-[calc(3rem+env(safe-area-inset-top,0px))] pb-[calc(3rem+env(safe-area-inset-bottom,0px))] bg-gradient-to-b from-slate-50 via-white to-slate-50 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950 text-slate-900 dark:text-slate-100">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center mb-8">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/worship-plus-icon.png"
            alt="Worship+"
            className="w-[72px] h-[72px] sm:w-20 sm:h-20 object-contain mb-4"
          />
          <Image
            src="/worship-plus-wordmark.png"
            alt="Worship+"
            width={1404}
            height={477}
            priority
            className="w-full max-w-[215px] h-auto object-contain mx-auto"
          />
        </div>

        {sent ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 text-center shadow-sm">
            <div className="w-12 h-12 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto mb-3">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
                <polyline points="22,6 12,13 2,6" />
              </svg>
            </div>
            <h2 className="font-semibold mb-1">Check your email</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              We sent a sign-in link to{" "}
              <span className="font-medium text-slate-700 dark:text-slate-200">
                {email}
              </span>
            </p>
            <button
              type="button"
              onClick={() => {
                setSent(false);
                setEmail("");
              }}
              className="mt-4 text-xs text-[#6350ef] dark:text-[#b3a3ff] hover:underline"
            >
              Use a different address
            </button>
          </div>
        ) : (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-3 shadow-sm">
            <OAuthButtons
              redirectTo={authCallbackUrl()}
              onError={(m) => setError(m || null)}
            />

            <div className="relative my-1">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full h-px bg-slate-200 dark:bg-slate-800" />
              </div>
              <div className="relative flex justify-center">
                <span className="px-2 bg-white dark:bg-slate-900 text-[11px] text-slate-500 uppercase tracking-wider">
                  or
                </span>
              </div>
            </div>

            <EmailSignIn
              redirectTo={authCallbackUrl()}
              onSent={(address) => { setEmail(address); setSent(true); }}
            />

            {error && (
              <p
                role="alert"
                className="text-sm text-rose-700 dark:text-rose-400 text-center"
              >
                {error}
              </p>
            )}
          </div>
        )}

        <p className="text-center mt-6 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
          By continuing, you agree to our{" "}
          <Link href="/terms" className="text-[#6350ef] dark:text-[#b3a3ff] hover:underline">Terms</Link>{" "}
          and{" "}
          <Link href="/privacy" className="text-[#6350ef] dark:text-[#b3a3ff] hover:underline">Privacy Policy</Link>.
        </p>

        <p className="text-center mt-3 text-[11px] text-slate-500 dark:text-slate-500 leading-relaxed">
          Magic-link emails sent via Supabase Auth.
          <br />
          We never share your information.
        </p>
      </div>
    </div>
  );
}
