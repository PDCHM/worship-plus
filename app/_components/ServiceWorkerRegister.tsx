"use client";

import { useEffect } from "react";
// Side effect: start listening for `beforeinstallprompt` as early as possible
// on every page (it can fire before any install button mounts).
import "@/lib/installPrompt";

/**
 * Registers the PWA service worker. Production-only so local dev (Turbopack) is
 * never served stale cached assets.
 *
 * Cache-busting on every deploy: the worker is registered with a per-build URL
 * (`/sw.js?v=<commit sha>`). When the sha changes, the browser sees a new script
 * URL, installs the new worker (which skipWaiting()s + clients.claim()s), and the
 * controllerchange handler below reloads the page ONCE so it runs the fresh code
 * — no manual refresh. The reload is guarded so it never fires on first install
 * (no prior controller) or loops.
 *
 * Resume without reload (iOS standalone apps come back from the background
 * WITHOUT a page load, so the load-time registration never runs): whenever the
 * app becomes visible or gains focus (at most every 30s, online only) it asks
 * /api/version for the live deploy's sha. If that differs from the build this
 * page runs, it registers `/sw.js?v=<new sha>` so the new worker installs.
 * registration.update() also runs, to catch a change to sw.js itself.
 *
 * Never mid-song: when the new worker takes over, the page reloads only at a
 * safe moment —
 *   • the page is hidden → reload now (the user can't see it);
 *   • visible, right after a genuine reopen (hidden > 60s) and before the user
 *     has touched anything → reload now;
 *   • otherwise → a pending reload, applied the next time the app is hidden or
 *     reopened.
 * Every API is feature-checked and every call is wrapped, so a missing API, the
 * endpoint being absent or being offline never throws or loops.
 */
const CHECK_EVERY_MS = 30_000; // update checks: at most this often
const REOPEN_AFTER_MS = 60_000; // hidden at least this long = a genuine reopen
const REOPEN_GRACE_MS = 15_000; // a takeover this soon after a reopen may reload
const RELOAD_GAP_MS = 60_000; // never auto-reload twice within this (no loops)
const RELOADED_AT_KEY = "wp-sw-reloaded-at";

const swUrlFor = (id: string) => "/sw.js" + (id ? "?v=" + encodeURIComponent(id) : "");
const usableBuild = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id.length <= 64 && id !== "dev" && /^[\w.-]+$/.test(id);

export default function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const sw = navigator.serviceWorker;

    const buildId = process.env.NEXT_PUBLIC_BUILD_ID || "";
    const swUrl = swUrlFor(buildId);

    let registration: ServiceWorkerRegistration | null = null;
    let registeredBuild = buildId; // the build whose worker we last registered

    // ── Safe-moment reload ────────────────────────────────────────────────
    let reloading = false;
    let pendingReload = false;
    // First-install guard: only an UPDATE (a worker already controlled this
    // page) reloads. Tracked live, so a page first controlled mid-session still
    // reloads on a later update.
    let controlled = !!sw.controller;
    let hiddenAt: number | null = document.visibilityState === "hidden" ? Date.now() : null;
    let reopenAt = 0; // when the app last came back after a genuine reopen
    let lastInputAt = 0; // last touch / click / key — the user is using the app

    const reloadedRecently = () => {
      try {
        const t = Number(sessionStorage.getItem(RELOADED_AT_KEY) || 0);
        return t > 0 && Date.now() - t < RELOAD_GAP_MS;
      } catch {
        return false;
      }
    };
    const reloadNow = () => {
      if (reloading) return;
      // No loops: at most one automatic reload per minute. Otherwise wait for
      // the next safe moment (the pending flag stays set).
      if (reloadedRecently()) { pendingReload = true; return; }
      reloading = true;
      pendingReload = false;
      try { sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now())); } catch {}
      window.location.reload();
    };
    const justReopened = () => reopenAt > 0 && Date.now() - reopenAt < REOPEN_GRACE_MS && lastInputAt < reopenAt;

    const onControllerChange = () => {
      const wasControlled = controlled;
      controlled = true;
      if (reloading || !wasControlled) return;
      if (document.visibilityState === "hidden" || justReopened()) reloadNow();
      else pendingReload = true; // visible and in use → wait for a safe moment
    };
    sw.addEventListener("controllerchange", onControllerChange);

    // ── Update checks on resume ───────────────────────────────────────────
    let lastCheckAt = 0;
    const checkForUpdate = async () => {
      try {
        if (!registration) return;
        if (typeof navigator.onLine === "boolean" && !navigator.onLine) return;
        const now = Date.now();
        if (now - lastCheckAt < CHECK_EVERY_MS) return;
        lastCheckAt = now;
        // A change to sw.js itself (same URL, new bytes).
        registration.update().catch(() => {});
        // A new deploy: sw.js bytes don't change between deploys (the version
        // is in its URL), so ask which build is live and register its worker.
        const res = await fetch("/api/version", { cache: "no-store" });
        if (!res.ok) return;
        const data: unknown = await res.json();
        const live = (data as { build?: unknown } | null)?.build;
        if (!usableBuild(live) || !usableBuild(buildId) || live === buildId || live === registeredBuild) return;
        registeredBuild = live;
        registration = await sw.register(swUrlFor(live));
      } catch {
        // Offline, endpoint missing, malformed reply, API unavailable: try
        // again on the next resume.
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        if (pendingReload) reloadNow(); // invisible to the user
        return;
      }
      if (document.visibilityState !== "visible") return;
      const away = hiddenAt != null ? Date.now() - hiddenAt : 0;
      hiddenAt = null;
      if (away >= REOPEN_AFTER_MS) {
        reopenAt = Date.now();
        if (pendingReload) { reloadNow(); return; } // a genuine reopen
      }
      void checkForUpdate();
    };
    const onFocus = () => { void checkForUpdate(); };
    const onInput = () => { lastInputAt = Date.now(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pointerdown", onInput, { capture: true, passive: true });
    window.addEventListener("keydown", onInput, { capture: true, passive: true });

    const register = () => {
      sw.register(swUrl)
        .then((reg) => { registration = reg; })
        .catch((err) => {
          console.error("Service worker registration failed:", err);
        });
    };

    if (document.readyState === "complete") register();
    else window.addEventListener("load", register);

    return () => {
      sw.removeEventListener("controllerchange", onControllerChange);
      window.removeEventListener("load", register);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pointerdown", onInput, { capture: true });
      window.removeEventListener("keydown", onInput, { capture: true });
    };
  }, []);

  return null;
}
