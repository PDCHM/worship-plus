// Keep an open chord / add-chord field above the on-screen keyboard (edit mode).
//
// Android used to rely on Chrome's own "scroll the focused field into view",
// which works on some phones (Samsung) and not others (Xiaomi): some keyboards
// shrink the visual viewport (or the whole window), others draw OVER the page
// without the page ever being told. This runs on every platform while a chord
// field is open:
//   - the visible area comes from visualViewport (keyboard that shrinks it),
//     navigator.virtualKeyboard's geometry where Chrome reports one (its
//     overlaysContent is left OFF), or a window that got shorter;
//   - if no keyboard has shown up shortly after opening (an overlaying
//     keyboard that reports nothing), a touch device treats the bottom 45% of
//     the screen (60% in landscape) as covered;
//   - the sticky app header and the phone bottom nav count as covered too;
//   - when the field isn't inside the visible area, the window is scrolled
//     instantly so it sits in the upper-middle of it, with temporary room
//     added below the page when the chord is on one of the last lines.
// A field that's already visible is never moved. iOS's IosInputFix skips
// these fields (they carry data-kb-managed) so the two never both scroll.

const KEYBOARD_MIN_PX = 120;     // smaller shrinks are browser toolbars, not a keyboard
const EDGE_PX = 8;               // gap kept from the visible area's edges
const WATCH_MS = 1200;           // keep watching for late keyboard reports
const GUESS_AFTER_MS = 450;      // no keyboard reported by then → assume an overlay
// …covering the bottom 45% of the screen (60% in landscape, where keyboards
// take most of the height).
const guessCoveredFrac = () => (window.innerWidth > window.innerHeight ? 0.6 : 0.45);
const TARGET_FRAC = 1 / 3;       // put the chord a third of the way down the visible area
const SPACER_ATTR = "data-chord-kb-spacer";

type VKGeometry = { boundingRect?: DOMRect };
type VK = VKGeometry & EventTarget;

let spacerRemoveTimer: ReturnType<typeof setTimeout> | undefined;

function spacer(): HTMLElement {
  clearTimeout(spacerRemoveTimer);
  let el = document.querySelector<HTMLElement>(`[${SPACER_ATTR}]`);
  if (!el) {
    el = document.createElement("div");
    el.setAttribute(SPACER_ATTR, "");
    el.setAttribute("aria-hidden", "true");
    el.style.height = "0px";
    el.style.pointerEvents = "none";
    document.body.appendChild(el);
  }
  return el;
}

// Removed a moment after the editor closes, so tapping straight to the next
// chord doesn't make the page jump (the new editor reuses it).
function releaseSpacer() {
  clearTimeout(spacerRemoveTimer);
  spacerRemoveTimer = setTimeout(() => document.querySelector(`[${SPACER_ATTR}]`)?.remove(), 400);
}

// Inside a fixed overlay (presenter, sheets) the window isn't what scrolls — leave it.
function inFixedLayer(el: HTMLElement): boolean {
  for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) {
    if (getComputedStyle(n).position === "fixed") return true;
  }
  return false;
}

export function keepChordVisible(el: HTMLElement | null): () => void {
  if (!el || typeof window === "undefined" || inFixedLayer(el)) return () => {};
  const vv = window.visualViewport;
  const vk = (navigator as Navigator & { virtualKeyboard?: VK }).virtualKeyboard;
  const touch = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  const baseInnerH = window.innerHeight;
  const opened = performance.now();
  let keyboardSeen = false;
  let guessing = false;
  let corrections = 0;

  // Visible area in viewport (client) px, or null when it can't be judged yet.
  const visibleArea = (): { top: number; bottom: number } | null => {
    let top = 0;
    let bottom = window.innerHeight;
    if (vv) {
      top = vv.offsetTop;
      bottom = vv.offsetTop + vv.height;
      if (window.innerHeight - vv.height >= KEYBOARD_MIN_PX || Math.abs(vv.scale - 1) > 0.01) keyboardSeen = true;
    }
    if (baseInnerH - window.innerHeight >= KEYBOARD_MIN_PX) keyboardSeen = true;
    const kr = vk?.boundingRect;
    if (kr && kr.height > 0) { keyboardSeen = true; bottom = Math.min(bottom, kr.top); }
    if (!keyboardSeen) {
      if (!guessing) return null;
      bottom = Math.min(bottom, window.innerHeight * (1 - guessCoveredFrac()));
    }
    // The sticky app header and the phone bottom nav cover part of it too
    // (the nav rides up above a keyboard that shrinks the window).
    const header = document.querySelector<HTMLElement>("[data-app-header]");
    if (header && getComputedStyle(header).position !== "static") top = Math.max(top, header.getBoundingClientRect().bottom);
    const nav = document.querySelector<HTMLElement>("[data-bottom-nav]");
    const nr = nav?.getBoundingClientRect();
    if (nr && nr.height > 0 && nr.top < bottom) bottom = nr.top;
    return { top: top + EDGE_PX, bottom: bottom - EDGE_PX };
  };

  const check = () => {
    if (!el.isConnected || document.activeElement !== el) return;
    const area = visibleArea();
    if (!area || area.bottom - area.top < 40) return;
    const r = el.getBoundingClientRect();
    const room = Math.max(24, Math.round(r.height * 1.5)); // ~1.5 lines above the chord
    if (r.top >= area.top + room && r.bottom <= area.bottom) return; // already visible: leave it
    if (corrections >= 6) return;
    corrections++;
    const delta = Math.round(r.top - (area.top + (area.bottom - area.top) * TARGET_FRAC));
    if (delta > 0) {
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      const short = window.scrollY + delta - maxScroll;
      if (short > 0) { const s = spacer(); s.style.height = `${(parseFloat(s.style.height) || 0) + Math.ceil(short)}px`; }
    }
    window.scrollBy({ top: delta, left: 0, behavior: "instant" as ScrollBehavior });
  };

  let raf = 0;
  const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(check); };
  const onChange = () => { if (performance.now() - opened <= WATCH_MS) schedule(); };

  schedule();
  vv?.addEventListener("resize", onChange);
  vv?.addEventListener("scroll", onChange);
  window.addEventListener("resize", onChange);
  vk?.addEventListener("geometrychange", onChange);
  const guessTimer = setTimeout(() => { if (touch && !keyboardSeen) { guessing = true; check(); } }, GUESS_AFTER_MS);
  const lateTimer = setTimeout(schedule, WATCH_MS);

  return () => {
    cancelAnimationFrame(raf);
    clearTimeout(guessTimer);
    clearTimeout(lateTimer);
    vv?.removeEventListener("resize", onChange);
    vv?.removeEventListener("scroll", onChange);
    window.removeEventListener("resize", onChange);
    vk?.removeEventListener("geometrychange", onChange);
    if (document.querySelector(`[${SPACER_ATTR}]`)) releaseSpacer();
  };
}
