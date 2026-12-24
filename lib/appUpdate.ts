"use client";

import { useSyncExternalStore } from "react";

/**
 * "Is a newer deploy live?" — the one version check, shared by the automatic
 * service-worker updater (ServiceWorkerRegister) and the header's Update
 * button. It compares the live deploy's build id (/api/version) with the build
 * this page is running (NEXT_PUBLIC_BUILD_ID).
 *
 * Results are kept in a tiny store (useAppUpdate) and also announced as window
 * events: "wp:update-available" (detail: { build }) and "wp:update-current".
 */
export const RUNNING_BUILD = process.env.NEXT_PUBLIC_BUILD_ID || "";

export const usableBuild = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id.length <= 64 && id !== "dev" && /^[\w.-]+$/.test(id);

export const swUrlFor = (id: string) => "/sw.js" + (id ? "?v=" + encodeURIComponent(id) : "");

export type UpdateCheck =
  | { status: "available"; build: string }
  | { status: "current" }
  | { status: "unknown" }; // offline, endpoint missing, bad reply, or a dev build

type State = { available: boolean; latest: string | null };
let state: State = { available: false, latest: null };
const listeners = new Set<() => void>();
const setState = (next: State) => {
  if (next.available === state.available && next.latest === state.latest) return;
  state = next;
  listeners.forEach((l) => l());
};

/** Ask the server which build is live. Never throws. */
export async function checkForAppUpdate(): Promise<UpdateCheck> {
  try {
    if (typeof navigator !== "undefined" && navigator.onLine === false) return { status: "unknown" };
    if (!usableBuild(RUNNING_BUILD)) return { status: "unknown" };
    const res = await fetch("/api/version", { cache: "no-store" });
    if (!res.ok) return { status: "unknown" };
    const live = ((await res.json()) as { build?: unknown } | null)?.build;
    if (!usableBuild(live)) return { status: "unknown" };
    if (live === RUNNING_BUILD) {
      setState({ available: false, latest: live });
      try { window.dispatchEvent(new CustomEvent("wp:update-current")); } catch {}
      return { status: "current" };
    }
    setState({ available: true, latest: live });
    try { window.dispatchEvent(new CustomEvent("wp:update-available", { detail: { build: live } })); } catch {}
    return { status: "available", build: live };
  } catch {
    return { status: "unknown" };
  }
}

/**
 * User-initiated update: install the newest worker if possible (waiting at
 * most a few seconds), then reload. The reload always happens — online it
 * fetches the new deploy (navigations are network-first) even if the worker
 * step fails. `minVisibleMs` keeps an "Updating…" state on screen at least
 * that long, so the user sees something happen even when it is instant.
 */
export async function applyAppUpdate(build: string | null, minVisibleMs = 0): Promise<void> {
  const shown = new Promise<void>((r) => setTimeout(r, minVisibleMs));
  try {
    if (build && usableBuild(build) && process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.register(swUrlFor(build));
      const worker = reg.installing || reg.waiting;
      if (worker && worker.state !== "activated") {
        await new Promise<void>((resolve) => {
          const done = () => resolve();
          const t = setTimeout(done, 4000);
          worker.addEventListener("statechange", () => {
            if (worker.state === "activated" || worker.state === "redundant") { clearTimeout(t); done(); }
          });
        });
      }
    }
  } catch {
    // Registration failed — the plain reload below still loads the new code.
  }
  await shown;
  window.location.reload();
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const getSnapshot = () => state;
const serverSnapshot: State = { available: false, latest: null };
export const useAppUpdate = () => useSyncExternalStore(subscribe, getSnapshot, () => serverSnapshot);
