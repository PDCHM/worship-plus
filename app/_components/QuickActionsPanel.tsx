"use client";

import { SELECTED, SWITCH_ON } from "@/lib/selectedStyle";
import { useEffect, useRef, useState } from "react";
import {
  CHART_FONT_FAMILY,
  CHART_FONT_OPTIONS,
  FONT_ZOOM_STEP,
  KEYS,
  playKey,
  type ChartFont,
  type Song,
  type Settings,
} from "@/lib/song";

type Props = {
  song: Song;
  settings: Settings;
  zoomOffset: number;
  // Bounds for the font stepper (in zoom-offset units), derived from the active
  // base size so the resulting px stays within [FONT_MIN_PX, FONT_MAX_PX].
  zoomMin: number;
  zoomMax: number;
  effectiveFontSize: number;
  chartFont: ChartFont;
  onChartFontChange: (font: ChartFont) => void;
  autoScrolling: boolean;
  scrollSpeed: number;
  // Performance layout toggle. Only meaningful in read-only mode; the control is
  // hidden in edit mode. "fit" swaps continuous scroll for fit-to-screen columns.
  readOnly?: boolean;
  playLayout?: "scroll" | "fit";
  onPlayLayoutChange?: (layout: "scroll" | "fit") => void;
  onTranspose: (key: string) => void;
  onCapoChange: (capo: number | null) => void;
  // Personal view transpose (Performance mode / a song the user can't edit):
  // the key / capo the viewer sees, when it's that layer the steppers drive.
  // onResetView is passed only while the view differs from the song.
  viewKey?: string;
  viewCapo?: number | null;
  onResetView?: () => void;
  onSettingsChange: (s: Settings) => void;
  onZoomChange: (offset: number) => void;
  // Column count (display preference, per orientation): Auto or a manual 1/2/3.
  // Shown whenever provided — it's a view setting, so the present-mode Lock
  // never hides it.
  columns?: "auto" | 1 | 2 | 3;
  columnsShowing?: number;          // what Auto currently resolves to
  columnsOrientation?: "portrait" | "landscape";
  allowThreeColumns?: boolean;
  onColumnsChange?: (c: "auto" | 1 | 2 | 3) => void;
  // Paged Fit: Auto-fit sizes text to fill each page (default on); off = the
  // reader's own font size. Shown only in Fit layout.
  fitAuto?: boolean;
  onFitAutoChange?: (on: boolean) => void;
  onScrollSpeedChange: (speed: number) => void;
  onToggleAutoScroll: () => void;
  onClose: () => void;
  // Entries that used to live in the separate ⋯ More menu / the 🔗 header
  // button. Each calls the SAME handler it did there; the panel only hosts it.
  tempoLabel?: string;              // e.g. "128 BPM" or "Tempo"
  onOpenTempo?: () => void;         // opens the existing tempo & metronome panel
  references?: React.ReactNode;     // the existing <SongReferences> list (omit = no row)
  referencesCount?: number;
  onePage?: boolean;                // "Fit whole song to one page" (read view only)
  onOnePageToggle?: () => void;
  onSectionStyles?: () => void;
  onExport?: () => void;
  onPrint?: () => void;
  onDeleteSong?: () => void;        // opens the existing Delete-song confirm (editors only)
  // Tools → Highlighter / markup: only passed while the fullscreen top bar is
  // too narrow to show its ✎ button (it folds in here). Same toggle as ✎.
  onToggleMarkup?: () => void;
  markupOn?: boolean;
  markupDisabled?: boolean;
};

export default function QuickActionsPanel({
  song, settings, zoomOffset, zoomMin, zoomMax, effectiveFontSize,
  chartFont, onChartFontChange,
  autoScrolling, scrollSpeed,
  readOnly = false, playLayout = "scroll", onPlayLayoutChange,
  onTranspose, onCapoChange, viewKey, viewCapo, onResetView, onSettingsChange, onZoomChange,
  columns, columnsShowing, columnsOrientation, allowThreeColumns = true, onColumnsChange,
  fitAuto, onFitAutoChange,
  onScrollSpeedChange, onToggleAutoScroll, onClose,
  tempoLabel, onOpenTempo, references, referencesCount = 0, onePage, onOnePageToggle,
  onSectionStyles, onExport, onPrint, onDeleteSong,
  onToggleMarkup, markupOn = false, markupDisabled = false,
}: Props) {
  const [refsOpen, setRefsOpen] = useState(false);
  const shownKey = viewKey ?? song.key;
  const keyIndex = KEYS.indexOf(shownKey);
  const prevKey = KEYS[(keyIndex - 1 + KEYS.length) % KEYS.length];
  const nextKey = KEYS[(keyIndex + 1) % KEYS.length];
  const capo = (viewCapo !== undefined ? viewCapo : song.capo) ?? 0;
  const showChords = settings.showChords ?? true;
  // Fit mode = read-only performance view with the fit-to-screen layout chosen.
  // In it there's nothing to continuously scroll, so the auto-scroll control is
  // hidden (mirrors the floating button being hidden in the editor).
  const fitMode = readOnly && playLayout === "fit";

  return (
    // Bottom-anchored, so it grows UPWARD: on a short landscape screen the
    // content is taller than the space above the anchor and the top (title,
    // Key/Capo) used to run off the top edge. The height is capped to the
    // space between the anchor and the top safe area (minus 12px); the header
    // (title + ✕) stays pinned and the rows scroll inside. Phones: spans the
    // width (12px gutters); wider screens: a 20rem card at the right.
    <div data-quick-actions className="fixed left-[calc(0.75rem+env(safe-area-inset-left,0px))] right-[calc(0.75rem+env(safe-area-inset-right,0px))] sm:left-auto sm:right-[calc(4rem+env(safe-area-inset-right,0px))] sm:w-80 bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] md:bottom-8 z-40 flex flex-col max-h-[calc(100dvh-5rem-env(safe-area-inset-bottom,0px)-env(safe-area-inset-top,0px)-12px)] md:max-h-[calc(100dvh-2rem-env(safe-area-inset-top,0px)-12px)] bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden print:hidden">
      <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-slate-100 dark:border-slate-800">
        <span className="font-semibold text-sm">Quick Actions</span>
        <button type="button" onClick={onClose} aria-label="Close Quick Actions" className="w-8 h-8 -mr-1 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-4 px-3.5 sm:px-4 divide-y divide-slate-100 dark:divide-slate-800 [&>section]:py-3 [&>section:first-child]:pt-0 [&>section:last-child]:pb-0">
        {/* ── MUSIC ── */}
        <QAGroup title="Music">
        {/* Key + Capo on ONE row (Key left); wraps on very narrow widths. */}
        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Key</span>
              <StepBtn onClick={() => onTranspose(prevKey)} label="Previous key">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>
              </StepBtn>
              <span className="w-7 text-center font-bold text-sm text-[#6350ef] dark:text-[#b3a3ff]">{shownKey}</span>
              <StepBtn onClick={() => onTranspose(nextKey)} label="Next key">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><polyline points="9 18 15 12 9 6"/></svg>
              </StepBtn>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Capo</span>
              <StepBtn onClick={() => onCapoChange(capo - 1 <= 0 ? null : capo - 1)} label="Capo down" disabled={capo <= 0}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>
              </StepBtn>
              {/* Tap the value to reset to 0 (no capo). */}
              <button type="button" onClick={() => onCapoChange(null)} disabled={capo === 0}
                title="Tap to reset capo" aria-label="Reset capo"
                className="w-5 text-center font-bold text-sm text-[#6350ef] dark:text-[#b3a3ff] enabled:hover:text-[#5a46dc] dark:enabled:hover:text-[#c9bdfb] transition-colors disabled:cursor-default">
                {capo}
              </button>
              <StepBtn onClick={() => onCapoChange(Math.min(11, capo + 1))} label="Capo up" disabled={capo >= 11}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
              </StepBtn>
            </div>
          </div>
          {/* Live play-key readout — updates instantly as the capo steps. */}
          <div className="text-right text-[11px] font-medium text-slate-500 dark:text-slate-500">
            {capo === 0 ? "Capo 0 · No capo" : `Capo ${capo} · Play ${playKey(shownKey, capo)}`}
          </div>
          {onResetView && (
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">Your view only · song is in {song.key}</span>
              <button type="button" onClick={onResetView} data-view-tx-reset
                className="h-7 px-2.5 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-[#6350ef] dark:text-[#b3a3ff] hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/60 transition-colors whitespace-nowrap">
                Reset to song key
              </button>
            </div>
          )}
        </div>
        {onOpenTempo && (
          <QARow label="Tempo & metronome">
            <button type="button" onClick={onOpenTempo}
              className="h-7 px-2.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 text-[#6350ef] dark:text-[#b3a3ff] hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/60 transition-colors whitespace-nowrap">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 13.8"/></svg>
              {tempoLabel || "Tempo"}
            </button>
          </QARow>
        )}
        <QARow label="Chords">
          <button type="button" onClick={() => onSettingsChange({ ...settings, showChords: !showChords })}
            aria-label="Show chords" aria-pressed={showChords}
            className={"relative w-10 h-6 rounded-full transition-colors " + (showChords ? SWITCH_ON : "bg-slate-200 dark:bg-slate-600")}>
            <span className={"absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform " + (showChords ? "translate-x-4" : "translate-x-0")} />
          </button>
        </QARow>
        </QAGroup>
        {/* ── REFERENCE ── (the former 🔗 header button: same list, same handlers) */}
        {references && (
          <QAGroup title="Reference">
            <button type="button" onClick={() => setRefsOpen((o) => !o)} aria-expanded={refsOpen}
              className="w-full flex items-center justify-between gap-2 text-left">
              <span className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-slate-500 dark:text-slate-400"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                Links / reference songs
                {referencesCount > 0 && (
                  <span className="min-w-[16px] h-4 px-1 rounded-full bg-[#735fee] text-white text-[10px] font-bold leading-none flex items-center justify-center">{referencesCount}</span>
                )}
              </span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className={"shrink-0 text-slate-400 transition-transform " + (refsOpen ? "rotate-180" : "")}><polyline points="6 9 12 15 18 9"/></svg>
            </button>
            {refsOpen && <div className="pt-2">{references}</div>}
          </QAGroup>
        )}
        {/* ── TEXT & LAYOUT ── */}
        <QAGroup title="Text & layout">
        <QARow label={"Font (" + effectiveFontSize + "px)"}>
          <div className="flex items-center gap-2">
            <StepBtn onClick={() => onZoomChange(Math.max(zoomOffset - FONT_ZOOM_STEP, zoomMin))} label="Smaller" disabled={zoomOffset <= zoomMin}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><circle cx="11" cy="11" r="7"/><line x1="5" y1="11" x2="17" y2="11"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </StepBtn>
            <button type="button" onClick={() => onZoomChange(0)} className="w-8 text-center text-xs text-slate-500 hover:text-[#6350ef] dark:hover:text-[#b3a3ff] transition-colors font-medium">Reset</button>
            <StepBtn onClick={() => onZoomChange(Math.min(zoomOffset + FONT_ZOOM_STEP, zoomMax))} label="Larger" disabled={zoomOffset >= zoomMax}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><circle cx="11" cy="11" r="7"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </StepBtn>
          </div>
        </QARow>
        <QARow label="Font face">
          <ChartFontPicker value={chartFont} onChange={onChartFontChange} />
        </QARow>
        {columns !== undefined && onColumnsChange && (
          <div className="space-y-1">
            <QARow label="Columns">
              <div className="flex rounded-lg border border-slate-200 dark:border-slate-700 seg-group" role="group" aria-label="Columns">
                {(["auto", 1, 2, 3] as const).filter(c => c !== 3 || allowThreeColumns).map(c => (
                  <button key={c} type="button" aria-pressed={columns === c} onClick={() => onColumnsChange(c)}
                    className={"h-7 px-2 text-xs font-semibold transition-colors " + (columns === c ? SELECTED : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800")}>
                    {c === "auto" ? "Auto" : c}
                  </button>
                ))}
              </div>
            </QARow>
            <div className="text-right text-[11px] font-medium text-slate-500 dark:text-slate-500">
              {columnsOrientation === "portrait" ? "Portrait" : "Landscape"}{columns === "auto" && columnsShowing ? ` · Auto showing ${columnsShowing}` : ""}
            </div>
          </div>
        )}
        {readOnly && onPlayLayoutChange && (
          <QARow label="Layout">
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 seg-group" role="group" aria-label="Play layout">
              <button type="button" onClick={() => onPlayLayoutChange("scroll")} aria-pressed={playLayout === "scroll"}
                title="Continuous scroll"
                className={"h-7 px-2.5 text-xs font-semibold flex items-center gap-1 transition-colors " + (playLayout === "scroll" ? SELECTED : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800")}>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="6 13 12 19 18 13"/></svg>
                Scroll
              </button>
              <button type="button" onClick={() => onPlayLayoutChange("fit")} aria-pressed={playLayout === "fit"}
                title="Fit — screen-sized pages (swipe to turn)"
                className={"h-7 px-2.5 text-xs font-semibold flex items-center gap-1 transition-colors " + (playLayout === "fit" ? SELECTED : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800")}>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="8" height="16" rx="1"/><rect x="13" y="4" width="8" height="16" rx="1"/></svg>
                Fit
              </button>
            </div>
          </QARow>
        )}
        {fitMode && fitAuto !== undefined && onFitAutoChange && (
          <QARow label="Auto-fit">
            <button type="button" role="switch" aria-checked={fitAuto} aria-label="Auto-fit text to each page"
              onClick={() => onFitAutoChange(!fitAuto)}
              className={"relative w-10 h-6 rounded-full transition-colors " + (fitAuto ? SWITCH_ON : "bg-slate-200 dark:bg-slate-600")}>
              <span className={"absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform " + (fitAuto ? "translate-x-4" : "translate-x-0")} />
            </button>
          </QARow>
        )}
        {readOnly && onOnePageToggle && (
          <QARow label="Whole song on one page">
            <button type="button" role="switch" aria-checked={!!onePage} aria-label="Fit whole song to one page"
              onClick={onOnePageToggle}
              className={"relative w-10 h-6 rounded-full transition-colors shrink-0 " + (onePage ? SWITCH_ON : "bg-slate-200 dark:bg-slate-600")}>
              <span className={"absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform " + (onePage ? "translate-x-4" : "translate-x-0")} />
            </button>
          </QARow>
        )}
        </QAGroup>
        {/* ── PLAYBACK ── (auto-scroll has nothing to drive in paged Fit) */}
        {!fitMode && (
          <QAGroup title="Playback">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Auto-scroll</span>
              <button type="button" onClick={onToggleAutoScroll}
                className={"h-7 px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors " + (autoScrolling ? SELECTED : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-[#f3f0ff] hover:text-[#6350ef]")}>
                {autoScrolling
                  ? <><svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>Pause</>
                  : <><svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>Play</>}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-500">Slow</span>
              <input type="range" min="1" max="10" value={scrollSpeed} onChange={e => onScrollSpeedChange(Number(e.target.value))} className="flex-1 accent-[#6350ef] h-1.5" />
              <span className="text-xs text-slate-500">Fast</span>
            </div>
          </div>
          </QAGroup>
        )}
        {/* ── ACTIONS ── (after all settings) */}
        {/* ── TOOLS ── (only when the fullscreen bar has folded ✎ in here) */}
        {onToggleMarkup && (
          <QAGroup title="Tools">
            <button type="button" onClick={onToggleMarkup} disabled={markupDisabled}
              aria-pressed={markupOn}
              aria-label={markupOn ? "Exit markup mode" : "Enter markup mode"}
              title={markupDisabled ? "Markup needs a connection" : undefined}
              data-qa-markup
              className="w-full min-h-[44px] px-2 rounded-lg flex items-center gap-3 text-sm text-slate-700 dark:text-slate-200 enabled:hover:bg-slate-100 dark:enabled:hover:bg-slate-800 disabled:opacity-40 transition-colors">
              <span className="shrink-0 w-5 flex justify-center text-slate-500 dark:text-slate-400">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m9 11-6 6v3h9l3-3" /><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" /></svg>
              </span>
              <span className="flex-1 text-left">Highlighter / markup</span>
              <span className={"text-[11px] font-semibold px-2 py-0.5 rounded-full " + (markupOn ? SELECTED : "bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400")}>{markupOn ? "On" : "Off"}</span>
            </button>
          </QAGroup>
        )}

        {(onSectionStyles || onExport || onPrint) && (
          <QAGroup title="Actions">
            <div className="-mx-2">
              {onSectionStyles && <QAAction label="Section styles" onClick={onSectionStyles} icon={<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>} />}
              {onExport && <QAAction label="Export / Share" onClick={onExport} icon={<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>} />}
              {onPrint && <QAAction label="Print" onClick={onPrint} icon={<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>} />}
            </div>
          </QAGroup>
        )}
        {/* Delete song — isolated at the very bottom, red. Opens the SAME
            confirm dialog as before (never a one-tap delete). */}
        {onDeleteSong && (
          <section>
            <div className="-mx-2">
              <button type="button" onClick={onDeleteSong}
                className="w-full min-h-[44px] px-2 rounded-lg flex items-center gap-3 text-sm font-medium text-[#d06a86] dark:text-rose-300 hover:bg-[#fbeef2] dark:hover:bg-rose-950/40 transition-colors">
                <span className="shrink-0 w-5 flex justify-center"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg></span>
                Delete song
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

// A labelled group; the panel draws a divider only BETWEEN groups.
function QAGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3" aria-label={title}>
      <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#8574f0] dark:text-[#b3a3ff]">{title}</div>
      {children}
    </section>
  );
}

// A tappable action row (Section styles, Export / Share, Print).
function QAAction({ label, onClick, icon }: { label: string; onClick: () => void; icon: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick}
      className="w-full min-h-[44px] px-2 rounded-lg flex items-center gap-3 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">
      <span className="shrink-0 w-5 flex justify-center text-slate-500 dark:text-slate-400">{icon}</span>
      {label}
    </button>
  );
}

function QARow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">{label}</span>
      {children}
    </div>
  );
}

// Monospace family picker for the chart body. A custom dropdown (not a native
// <select>) so each option renders in its own typeface — native option lists
// ignore font-family on most platforms. Each label is shown in the font it sets.
function ChartFontPicker({ value, onChange }: { value: ChartFont; onChange: (font: ChartFont) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = CHART_FONT_OPTIONS.find(o => o.value === value) ?? CHART_FONT_OPTIONS[0];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen(o => !o)} aria-haspopup="listbox" aria-expanded={open}
        className="h-7 w-36 px-2.5 rounded-lg flex items-center justify-between gap-1.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/60 hover:text-[#6350ef] dark:hover:text-[#b3a3ff] transition-colors">
        <span className="truncate text-xs" style={{ fontFamily: CHART_FONT_FAMILY[current.value] }}>{current.label}</span>
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><polyline points="6 9 12 15 18 9"/></svg>
      </button>
      {open && (
        <ul role="listbox" className="absolute right-0 z-50 mt-1 w-40 max-h-64 overflow-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl py-1">
          {CHART_FONT_OPTIONS.map(opt => (
            <li key={opt.value} role="option" aria-selected={opt.value === value}>
              <button type="button" onClick={() => { onChange(opt.value); setOpen(false); }}
                className={"w-full text-left px-3 py-1.5 text-sm transition-colors " + (opt.value === value ? "bg-[#efe9fe] dark:bg-[#2a2440] text-[#6350ef] dark:text-[#b3a3ff] font-semibold" : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800")}
                style={{ fontFamily: CHART_FONT_FAMILY[opt.value] }}>
                {opt.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function StepBtn({ onClick, label, children, disabled }: { onClick: () => void; label: string; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={label} className="w-7 h-7 rounded-lg flex items-center justify-center bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 enabled:hover:bg-[#f3f0ff] dark:enabled:hover:bg-[#2a2440]/60 enabled:hover:text-[#6350ef] dark:enabled:hover:text-[#b3a3ff] transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
      {children}
    </button>
  );
}
