"use client";

// ── TEMPORARY: swipe diagnostics, ON only with ?swipedebug=1 ─────────────────
// Shows, for the most recent gesture on the chart, why it did or didn't turn
// the page — so a tester can swipe on a real iPad and read the reason.
//
// Without the flag: <SwipeDebug> renders nothing, adds no listeners, and every
// swipeDbg.* call returns on its first line (`enabled` is false) — the swipe
// logic it observes is untouched either way.
//
// To strip: delete this file and every line in SongEditor.tsx that mentions
// `swipeDbg` or `SwipeDebug`.

import { useEffect, useState, useSyncExternalStore } from "react";

type Gesture = {
  t0: number;
  ptr: { down: number; move: number; up: number; cancel: number };
  touch: { start: number; move: number; end: number; cancel: number };
  types: string[];       // pointerType(s) seen
  fingers: number;       // max simultaneous touches / pointers
  x0: number | null; y0: number | null;
  dx: number; dy: number; ms: number;
  target: string;        // where the gesture started
  touchAction: string;   // computed touch-action there
  scale: number;         // visualViewport.scale at the start
  armed: boolean;        // the page-swipe tracker started following this gesture
  notes: string[];
  verdict: string | null;
  ended: boolean;
};

let enabled = false;
let markupOn = false;
let cur: Gesture | null = null;
let notify: (() => void) | null = null;
const ptrs = new Set<number>();
let touches = 0;

const push = () => notify?.();
const fresh = (): Gesture => ({
  t0: performance.now(),
  ptr: { down: 0, move: 0, up: 0, cancel: 0 },
  touch: { start: 0, move: 0, end: 0, cancel: 0 },
  types: [], fingers: 0, x0: null, y0: null, dx: 0, dy: 0, ms: 0,
  target: "", touchAction: "", scale: window.visualViewport?.scale ?? 1,
  armed: false, notes: [], verdict: null, ended: false,
});

// Called from SongEditor's existing swipe code. All no-ops unless enabled.
export const swipeDbg = {
  /** A guard stopped the swipe (first one wins). */
  skip(reason: string) {
    if (!enabled || !cur || cur.verdict) return;
    cur.verdict = `SKIPPED — ${reason}`;
    push();
  },
  note(text: string) {
    if (!enabled || !cur) return;
    if (cur.notes[cur.notes.length - 1] !== text) cur.notes.push(text);
    push();
  },
  armed() {
    if (!enabled || !cur) return;
    cur.armed = true;
    push();
  },
  turned(forward: boolean, page: number, count: number, presenting: boolean, setlist: boolean) {
    if (!enabled || !cur) return;
    const atEdge = forward ? page >= count - 1 : page <= 0;
    const edge = !atEdge ? "" : ` — already on the ${forward ? "last" : "first"} page: ${presenting || setlist ? `moves to the ${forward ? "next" : "previous"} song if there is one` : "nothing further to turn to"}`;
    cur.verdict = `PAGE TURNED ${forward ? "→ next" : "← prev"} (from page ${page + 1}/${count}${presenting ? ", fullscreen" : ""})${edge}`;
    push();
  },
  /** Release with no turn: say which threshold failed. Mirrors trackPageSwipe's constants. */
  noFlick(dx: number, dy: number, ms: number, k: { min: number; flickMin: number; flickSpeed: number; bias: number }) {
    if (!enabled || !cur || cur.verdict) return;
    const speed = Math.abs(dx) / Math.max(1, ms);
    if (!(Math.abs(dx) > Math.abs(dy) * k.bias)) {
      cur.verdict = `SKIPPED — not horizontal enough (|dx| ${Math.abs(Math.round(dx))} ≤ ${k.bias}×|dy| ${Math.abs(Math.round(dy))})`;
    } else if (Math.abs(dx) < k.flickMin) {
      cur.verdict = `SKIPPED — too short (|dx| ${Math.abs(Math.round(dx))} < ${k.flickMin}px flick / ${k.min}px swipe)`;
    } else {
      cur.verdict = `SKIPPED — too slow for a flick (${speed.toFixed(2)} < ${k.flickSpeed} px/ms) and < ${k.min}px`;
    }
    push();
  },
};

function describe(el: EventTarget | null): string {
  if (!(el instanceof Element)) return "?";
  const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
  const data = [...el.attributes].map((a) => a.name).filter((n) => n.startsWith("data-")).slice(0, 2).join(",");
  return `${el.tagName.toLowerCase()}${cls ? "." + cls : ""}${data ? ` [${data}]` : ""}`;
}

function begin(target: EventTarget | null, x: number, y: number) {
  const now = performance.now();
  // One touch fires both touchstart and pointerdown — keep them in one gesture.
  if (cur && !cur.ended && now - cur.t0 < 80) return;
  cur = fresh();
  cur.x0 = x; cur.y0 = y;
  cur.target = describe(target);
  if (target instanceof Element) cur.touchAction = getComputedStyle(target).touchAction;
}
function track(x: number, y: number) {
  if (!cur || cur.x0 == null || cur.y0 == null) return;
  cur.dx = x - cur.x0; cur.dy = y - cur.y0; cur.ms = performance.now() - cur.t0;
}
function finishSoon() {
  // After the app's own end handlers (registered later on window) have run.
  setTimeout(() => {
    if (!cur || cur.ended || ptrs.size > 0 || touches > 0) return;
    cur.ended = true;
    if (!cur.verdict) {
      cur.verdict = cur.armed
        ? "SKIPPED — gesture ended with no decision"
        : markupOn
          ? "SKIPPED — markup is on (the drawing layer took the touch)"
          : "SKIPPED — swipe tracker never started (pointerdown didn't reach the chart's swipe handler)";
    }
    push();
  }, 0);
}

const noSub = () => () => {};
const readFlag = () => new URLSearchParams(window.location.search).get("swipedebug") === "1";

export default function SwipeDebug(props: { page: number; pageCount: number; paged: boolean; markup: boolean; presenting: boolean }) {
  const on = useSyncExternalStore(noSub, readFlag, () => false);
  if (!on) return null;
  return <SwipeDebugPanel {...props} />;
}

function SwipeDebugPanel({ page, pageCount, paged, markup, presenting }: { page: number; pageCount: number; paged: boolean; markup: boolean; presenting: boolean }) {
  const [, setTick] = useState(0);
  useEffect(() => { markupOn = markup; }, [markup]);
  useEffect(() => {
    enabled = true;
    let raf = 0;
    notify = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; setTick((n) => n + 1); }); };
    const o = { capture: true, passive: true } as const;
    const pd = (e: PointerEvent) => {
      if (e.isPrimary) ptrs.clear();
      ptrs.add(e.pointerId);
      begin(e.target, e.clientX, e.clientY);
      if (!cur) return;
      cur.ptr.down++;
      if (!cur.types.includes(e.pointerType)) cur.types.push(e.pointerType);
      cur.fingers = Math.max(cur.fingers, ptrs.size, touches);
      push();
    };
    const pm = (e: PointerEvent) => { if (!cur || !ptrs.has(e.pointerId)) return; cur.ptr.move++; if (e.isPrimary) track(e.clientX, e.clientY); push(); };
    const pu = (e: PointerEvent) => { if (!cur) return; cur.ptr.up++; ptrs.delete(e.pointerId); if (e.isPrimary) track(e.clientX, e.clientY); push(); finishSoon(); };
    const pc = (e: PointerEvent) => { if (!cur) return; cur.ptr.cancel++; ptrs.delete(e.pointerId); push(); finishSoon(); };
    // move/end/cancel are counted on the touch's own target: they keep firing
    // there even when a page turn replaced that element (then they no longer
    // reach window).
    const watched = new Set<EventTarget>();
    const unwatch = () => {
      watched.forEach((el) => { el.removeEventListener("touchmove", tm as EventListener, o); el.removeEventListener("touchend", te as EventListener, o); el.removeEventListener("touchcancel", tc as EventListener, o); });
      watched.clear();
    };
    const ts = (e: TouchEvent) => {
      touches = e.touches.length;
      const t = e.changedTouches[0];
      if (t && e.touches.length === 1) { unwatch(); begin(e.target, t.clientX, t.clientY); }
      if (e.target && !watched.has(e.target)) {
        watched.add(e.target);
        e.target.addEventListener("touchmove", tm as EventListener, o);
        e.target.addEventListener("touchend", te as EventListener, o);
        e.target.addEventListener("touchcancel", tc as EventListener, o);
      }
      if (!cur) return;
      cur.touch.start++;
      cur.fingers = Math.max(cur.fingers, touches, ptrs.size);
      push();
    };
    const tm = (e: TouchEvent) => { if (!cur) return; cur.touch.move++; touches = e.touches.length; const t = e.touches[0]; if (t && touches === 1 && cur.ptr.cancel + cur.ptr.up > 0) track(t.clientX, t.clientY); push(); };
    const te = (e: TouchEvent) => { if (!cur) return; cur.touch.end++; touches = e.touches.length; const t = e.changedTouches[0]; if (t && touches === 0 && cur.ptr.move === 0) track(t.clientX, t.clientY); push(); finishSoon(); };
    const tc = (e: TouchEvent) => { if (!cur) return; cur.touch.cancel++; touches = e.touches.length; push(); finishSoon(); };
    window.addEventListener("pointerdown", pd, o);
    window.addEventListener("pointermove", pm, o);
    window.addEventListener("pointerup", pu, o);
    window.addEventListener("pointercancel", pc, o);
    window.addEventListener("touchstart", ts, o);
    return () => {
      unwatch();
      enabled = false;
      notify = null;
      cancelAnimationFrame(raf);
      window.removeEventListener("pointerdown", pd, o);
      window.removeEventListener("pointermove", pm, o);
      window.removeEventListener("pointerup", pu, o);
      window.removeEventListener("pointercancel", pc, o);
      window.removeEventListener("touchstart", ts, o);
    };
  }, []);

  const g = cur;
  const vv = typeof window !== "undefined" ? window.visualViewport : null;
  const v = g && g.ms > 0 ? Math.abs(g.dx) / g.ms : 0;
  const lines: string[] = [
    `swipedebug · ${typeof window !== "undefined" ? `${window.innerWidth}×${window.innerHeight}` : ""} · zoom ${(vv?.scale ?? 1).toFixed(2)} · ${presenting ? "fullscreen" : "normal"} · ${paged ? `page ${page + 1}/${pageCount}` : "not paged"} · markup ${markup ? "ON" : "off"}`,
  ];
  if (!g) lines.push("swipe on the chart…");
  else {
    lines.push(
      `pointer ${g.types.join("/") || "—"}: down ${g.ptr.down} move ${g.ptr.move} up ${g.ptr.up} cancel ${g.ptr.cancel}`,
      `touch: start ${g.touch.start} move ${g.touch.move} end ${g.touch.end} cancel ${g.touch.cancel}`,
      `fingers ${g.fingers} → ${g.fingers > 1 ? "PINCH" : "swipe"} · zoom at start ${g.scale.toFixed(2)}`,
      `dx ${Math.round(g.dx)} dy ${Math.round(g.dy)} · ${v.toFixed(2)} px/ms · ${Math.round(g.ms)}ms`,
      `on ${g.target} · touch-action ${g.touchAction || "?"}`,
      ...g.notes.map((n) => `· ${n}`),
      g.verdict ?? (g.ended ? "" : "…in progress"),
    );
  }
  const good = g?.verdict?.startsWith("PAGE TURNED");
  return (
    <div
      aria-hidden
      data-swipe-debug
      className="print:hidden"
      style={{
        position: "fixed", top: "calc(env(safe-area-inset-top, 0px) + 4px)", left: 4, zIndex: 2147483647,
        pointerEvents: "none", maxWidth: "min(92vw, 420px)", padding: "6px 8px", borderRadius: 8,
        background: "rgba(0,0,0,0.75)", color: "#fff", font: "11px/1.35 ui-monospace, Menlo, monospace",
        whiteSpace: "pre-wrap", wordBreak: "break-word",
      }}
    >
      {lines.map((l, i) => (
        <div key={i} style={i === lines.length - 1 && g?.verdict ? { fontWeight: 700, color: good ? "#7CFC9A" : "#FFB86B" } : undefined}>{l}</div>
      ))}
    </div>
  );
}
