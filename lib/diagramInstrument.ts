// Print / PDF chord-diagram type (Guitar or Keyboard), remembered PER DEVICE.
//
// Chosen with the Guitar / Keyboard switch in the print previews' diagram
// section. Stored in localStorage (not the synced profile prefs), so a
// keyboard player's tablet and a guitarist's phone can differ. Until a device
// has chosen, it follows the profile's on-screen diagram instrument.

import { useSyncExternalStore } from "react";
import type { SectionStyles } from "@/lib/song";

export type PrintDiagramInstrument = "guitar" | "piano";

const KEY = "wp-print-diagram-instrument-v1";
const listeners = new Set<() => void>();

function read(): PrintDiagramInstrument | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === "guitar" || v === "piano" ? v : null;
  } catch { return null; }
}

export function setPrintDiagramInstrument(v: PrintDiagramInstrument): void {
  try { localStorage.setItem(KEY, v); } catch { /* storage unavailable */ }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => { if (e.key === KEY) l(); };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(l); window.removeEventListener("storage", onStorage); };
}

/** This device's choice, or null when it hasn't chosen yet. */
export function usePrintDiagramInstrument(): PrintDiagramInstrument | null {
  return useSyncExternalStore(subscribe, read, () => null);
}

/** sectionStyles with the device's diagram choice applied (for print / PDF). */
export function withPrintInstrument(ss: SectionStyles, inst: PrintDiagramInstrument | null): SectionStyles {
  if (!inst || ss.prefs.chordDiagramInstrument === inst) return ss;
  return { ...ss, prefs: { ...ss.prefs, chordDiagramInstrument: inst } };
}
