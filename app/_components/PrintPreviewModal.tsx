"use client";

import { readableColor } from "@/lib/contrast";
import { useEffect, useMemo, useState } from "react";
import { deliverFile, isIOS } from "@/lib/deliverFile";
import { ChordDiagramSheet, preloadChordData } from "@/app/_components/ChordDiagrams";
import { uniqueChordSymbols } from "@/lib/chords/diagrams";
import { setPrintDiagramInstrument, usePrintDiagramInstrument, withPrintInstrument } from "@/lib/diagramInstrument";
import { CHORD_FONT_CLAMP, LYRIC_FONT_CLAMP, buildChordLine, capoChord, capoChords, chunkSectionsForColumns, playKey, getEffectiveStyle, getSectionColorKey, getSectionStyleKey, type SectionStyles, type Song, type Settings } from "@/lib/song";

const FONT_CSS: Record<string, string> = {
  system: "ui-sans-serif, system-ui, -apple-system, sans-serif",
  mono:   "ui-monospace, Menlo, Consolas, 'Courier New', monospace",
  serif:  "ui-serif, Georgia, Cambria, 'Times New Roman', serif",
};

const MONO_FAMILY = "ui-monospace, Menlo, Consolas, 'Courier New', monospace";

type Props = {
  /** Single-song preview (song editor ⚙ → Print). */
  song?: Song;
  /** Multi-song preview (setlist Export → Print / Save PDF): each song on its own page. */
  songs?: Song[];
  /** Small header line for the multi-song preview, e.g. "Sunday AM · 5 songs". */
  subtitle?: string;
  /** PDF file name (without .pdf) for the iPhone share sheet. */
  fileName?: string;
  settings: Settings;
  sectionStyles: SectionStyles;
  /** Editor split view — auto-matches columns on open (single song only). */
  viewMode?: "standard" | "split-2" | "split-3";
  onSettingsChange: (s: Settings) => void;
  /** Chords override (setlist keeps its own remembered Chords choice). */
  chords?: boolean;
  onChordsChange?: (on: boolean) => void;
  /** Android / desktop: open the browser print dialog (called after close). */
  onPrint: () => void;
  onClose: () => void;
};

export default function PrintPreviewModal({
  song, songs: songsProp, subtitle, fileName, settings, sectionStyles: baseSectionStyles, viewMode,
  onSettingsChange, chords, onChordsChange, onPrint, onClose,
}: Props) {
  // Guitar / Keyboard diagrams: this device's choice (falls back to the profile's).
  const deviceInstrument = usePrintDiagramInstrument();
  const sectionStyles = useMemo(() => withPrintInstrument(baseSectionStyles, deviceInstrument), [baseSectionStyles, deviceInstrument]);
  const songs = useMemo(() => songsProp ?? (song ? [song] : []), [songsProp, song]);
  const update = (patch: Partial<Settings>) => onSettingsChange({ ...settings, ...patch });

  const largeFont = sectionStyles.prefs.lyricFontSize !== "small";
  const maxCols: 1 | 2 | 3 = largeFont ? 2 : 3;

  // Auto-match columns to the editor split view on first open, capped at maxCols.
  useEffect(() => {
    if (!viewMode) return;
    const auto = viewMode === "split-3" ? 3 : viewMode === "split-2" ? 2 : 1;
    const desired = Math.min(auto, maxCols) as 1 | 2 | 3;
    if (desired !== (settings.printColumns ?? 1)) {
      onSettingsChange({ ...settings, printColumns: desired });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // If the user previously saved 3 cols but font is now M/L, cap to 2.
  useEffect(() => {
    if ((settings.printColumns ?? 1) > maxCols) {
      onSettingsChange({ ...settings, printColumns: maxCols });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maxCols]);

  const cols        = Math.min((settings.printColumns ?? 1), maxCols) as 1 | 2 | 3;
  const orientation = (settings.printOrientation ?? "portrait") as "portrait" | "landscape";
  const isLandscape = orientation === "landscape";

  // Preview paper size (px)
  const paperW = isLandscape ? 700 : 500;
  const isA4   = settings.printLayout !== "Letter";
  const ratio  = isA4 ? 297 / 210 : 11 / 8.5;
  const paperH = isLandscape ? Math.round(paperW / ratio) : Math.round(paperW * ratio);

  // The settings the preview and the output are drawn with: the setlist's own
  // Chords choice (when given) overrides the global showChords.
  const showChords = chords ?? settings.showChords ?? true;
  const eff = useMemo(
    () => (chords === undefined ? settings : { ...settings, showChords: chords }),
    [settings, chords],
  );
  const printDiagrams = settings.printChordDiagrams ?? false;
  const setChords = (on: boolean) => (onChordsChange ? onChordsChange(on) : update({ showChords: on }));

  // iOS: window.print() doesn't fire on real WebKit, so Print hands over a PDF
  // file through the share sheet (its Print action reaches a printer). The PDF
  // is built ahead of time — whenever the preview opens or its options change
  // — so the tap can deliver it synchronously. Android / desktop never build it.
  const ios = isIOS();
  // A fresh token whenever the songs or any print option changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const pdfFor = useMemo(() => ({}), [songs, eff, sectionStyles]);
  const [pdf, setPdf] = useState<{ for: object; blob: Blob } | null>(null);
  useEffect(() => {
    if (!ios || !songs.length) return;
    let cancelled = false;
    void import("@/lib/iosPrintPdf")
      .then((m) => m.buildPrintPdf(songs, eff, sectionStyles))
      .then((blob) => { if (!cancelled) setPdf({ for: pdfFor, blob }); }, () => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ios, pdfFor]);
  const pdfReady = !ios || pdf?.for === pdfFor;

  // Same capo/transpose-applied symbols the on-screen strip uses.
  const hasDiagramSymbols = songs.some((s) => uniqueChordSymbols(
    s.sections.flatMap((sec) => sec.lines.flatMap((ln) => ln.chords.map((ch) => capoChord(ch.chord, s.key, s.capo)))),
  ).length > 0);
  // Diagrams only make sense over a chord chart that has chords.
  const diagramsAvailable = showChords && hasDiagramSymbols;

  const pdfName = (fileName ?? song?.title ?? "").trim() || "Untitled Song";

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/60 backdrop-blur-sm">

      {/* ── Header: title (top left) · close (top right) ── */}
      <div className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 py-2.5 flex items-center justify-between gap-3">
        <div className="min-w-0 flex flex-col">
          <span className="font-semibold text-sm">Print Preview</span>
          {subtitle && (
            <span data-testid="print-preview-subtitle" className="text-xs text-slate-500 dark:text-slate-400 truncate">{subtitle}</span>
          )}
        </div>
        <button type="button" onClick={onClose} aria-label="Close print preview"
          className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>

      {/* ── Scrollable paper preview — one paper per song ── */}
      <div className="flex-1 min-h-0 overflow-auto bg-slate-300 dark:bg-slate-800 p-4 sm:p-10 flex flex-col items-center gap-6">
        {songs.map((s, i) => (
          <PaperContent
            key={`${s.id ?? "song"}-${i}`}
            song={s}
            settings={eff}
            sectionStyles={sectionStyles}
            cols={cols}
            paperW={paperW}
            paperH={paperH}
          />
        ))}
      </div>

      {/* ── Control bar: 3 lines ──
            1  Columns · Orientation
            2  Page · Chords · Diagrams
            3  Print (full width) */}
      <div className="shrink-0 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] flex flex-col gap-2.5">
        <div className="flex items-end sm:items-center justify-between sm:justify-start gap-x-3 sm:gap-x-6">
          <Field label="Columns">
            <SegBtn options={[1,2,3] as const} active={cols}
              onSelect={(v) => { if (v <= maxCols) update({ printColumns: v }); }}
              label={(v) => String(v)}
              disabled={(v) => v > maxCols}
              disabledTitle="Reduce font size for 3 columns" />
          </Field>
          <Field label="Orientation">
            <SegBtn options={["portrait","landscape"] as const} active={orientation}
              onSelect={(v) => update({ printOrientation: v })}
              label={(v) => v === "portrait" ? "Port" : "Land"} />
          </Field>
        </div>
        <div className="flex items-end sm:items-center justify-between sm:justify-start gap-x-3 sm:gap-x-6">
          <Field label="Page">
            <SegBtn options={["A4","Letter"] as const} active={settings.printLayout ?? "A4"}
              onSelect={(v) => update({ printLayout: v })}
              label={(v) => v} />
          </Field>
          <Field label="Chords">
            <Toggle on={showChords} label="Chords" onChange={setChords} />
          </Field>
          {/* Diagrams — needs chords on and a song with chords. Flipping it on
              warms the dataset cache so the print path renders synchronously. */}
          <Field label="Diagrams" dim={!diagramsAvailable}>
            <Toggle on={diagramsAvailable && printDiagrams} label="Diagrams" disabled={!diagramsAvailable}
              onChange={(on) => { if (on) void preloadChordData(); update({ printChordDiagrams: on }); }} />
          </Field>
        </div>
        <button type="button"
          onClick={() => {
            if (ios) {
              // iOS: deliver the pre-built PDF synchronously, inside this tap.
              if (!pdf || pdf.for !== pdfFor) return;
              deliverFile(pdf.blob, `${pdfName.replace(/[\\/:*?"<>|]+/g, "-")}.pdf`);
              onClose();
            } else {
              // Android / desktop: the original order — close the preview,
              // then open the browser's print dialog.
              onClose();
              setTimeout(onPrint, 80);
            }
          }}
          disabled={!pdfReady}
          style={pdfReady ? undefined : { opacity: 0.6 }}
          className="w-full h-11 rounded-lg text-sm font-semibold bg-[#735fee] text-white hover:bg-[#6650e6] flex items-center justify-center gap-2 transition-colors shadow-sm shadow-violet-500/20">
          {/* Printer: paper feed on top, body, paper output at the bottom. */}
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M7 8V3h10v5"/>
            <rect x="3" y="8" width="18" height="9" rx="2"/>
            <path d="M7 14h10v7H7z"/>
            <circle cx="17.5" cy="11" r="0.6" fill="currentColor"/>
          </svg>
          {pdfReady ? "Print" : "Preparing…"}
        </button>
      </div>
    </div>
  );
}

/* ─── Paper preview ──────────────────────────────────────────────────────── */

function PaperContent({ song, settings, sectionStyles, cols, paperW, paperH }: {
  song: Song; settings: Settings; sectionStyles: SectionStyles; cols: 1|2|3; paperW: number; paperH: number;
}) {
  const fontFamily  = FONT_CSS[settings.fontFamily ?? "system"];
  const fontSize    = settings.fontSize ?? 17;
  const showChords  = settings.showChords ?? true;
  const colorMap    = settings.darkMode ? settings.sectionColorsDark : settings.sectionColorsLight;
  // Mirrors SongSheet: with fewer sections than columns there's nothing for the
  // column flow to break between, so sections are pre-split into chunks.
  const blocks = chunkSectionsForColumns(song.sections, cols);

  return (
    <div style={{
      width: paperW,
      // Never exceed the viewport on mobile, so the left edge can't be
      // centered off-screen and clipped; falls back to fixed paperW on desktop.
      maxWidth: "100%",
      minHeight: paperH,
      // Never shrink below the content: in the setlist preview the papers are
      // flex items of a fixed-height scroll column, and with an explicit
      // minHeight they'd otherwise shrink to exactly one page and let a long
      // chart (chords / diagrams) spill over the next song's paper.
      flexShrink: 0,
      background: "#fff",
      boxShadow: "0 8px 40px rgba(0,0,0,0.25)",
      // ≥16px left/right padding on small screens, up to 48px on large.
      padding: "clamp(28px, 6vw, 56px) clamp(16px, 5vw, 48px) clamp(16px, 5vw, 48px)",
      fontFamily,
      fontSize,
      lineHeight: 1.5,
      color: "#000",
      ["--lyric-font-size" as string]: `${fontSize}px`,
    } as React.CSSProperties}>
      {/* Header */}
      <div style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "flex-start",
        borderBottom: "2px solid #000",
        paddingBottom: "0.5em",
        marginBottom: "1em",
      }}>
        <div>
          <div style={{ fontSize: `${fontSize * 1.5}px`, fontWeight: 700, lineHeight: 1.2 }}>
            {song.title}
          </div>
          {song.artist && (
            <div style={{ fontSize: `${fontSize * 0.85}px`, color: "#555", marginTop: "0.1em" }}>
              {song.artist}
            </div>
          )}
        </div>
        <div style={{ fontSize: `${fontSize * 0.78}px`, color: "#444", textAlign: "right", lineHeight: 2, paddingLeft: "1em", flexShrink: 0 }}>
          {song.key           && <div><strong>Key:</strong>  {song.key}</div>}
          {song.capo != null  && <div><strong>Capo:</strong> {song.capo}</div>}
          {(song.capo ?? 0) > 0 && <div><strong>Play:</strong> {playKey(song.key, song.capo)}</div>}
          {song.bpm  != null  && <div><strong>BPM:</strong>  {song.bpm}</div>}
        </div>
      </div>

      {/* Chord diagrams above the chart — same static sheet the real print DOM
          renders, so the preview is faithful. */}
      {showChords && (settings.printChordDiagrams ?? false) && (
        <ChordDiagramSheet
          symbols={uniqueChordSymbols(song.sections.flatMap((sec) => sec.lines.flatMap((ln) => ln.chords.map((ch) => capoChord(ch.chord, song.key, song.capo)))))}
          instrument={sectionStyles.prefs.chordDiagramInstrument ?? "guitar"}
          fontSize={fontSize}
          onInstrumentChange={setPrintDiagramInstrument}
        />
      )}

      {/* Sections — multi-column flow so they pack continuously down each
          column (no per-row gaps); each section avoids breaking across columns. */}
      <div style={cols > 1 ? ({
        columnCount: cols,
        WebkitColumnCount: cols,
        columnGap: cols === 3 ? "1.5rem" : "2rem",
        WebkitColumnGap: cols === 3 ? "1.5rem" : "2rem",
        columnFill: "balance",
        WebkitColumnFill: "balance",
      } as React.CSSProperties) : {}}>
        {blocks.map((block) => {
          const section = block.section;
          const color = colorMap[getSectionColorKey(section.label)];
          const chordColor = readableColor(
            getEffectiveStyle(getSectionStyleKey(section.label), sectionStyles.styles).chordColor, "#ffffff"); // paper
          return (
            <div key={block.key} style={{
              breakInside: "avoid",
              WebkitColumnBreakInside: "avoid",
              pageBreakInside: "avoid",
              marginBottom: block.last ? "1em" : 0,
              overflow: "hidden",
              minWidth: 0,
              wordBreak: "break-word",
            } as React.CSSProperties}>
              {block.first && (
              <div style={{
                display: "inline-block",
                background: color.bg, color: color.fg,
                fontSize: `${fontSize * 0.68}px`, fontWeight: 700,
                textTransform: "uppercase", letterSpacing: "0.07em",
                padding: "0.1em 0.4em", borderRadius: "3px", marginBottom: "0.3em",
              }}>
                {section.label}
              </div>
              )}
              {block.lines.map((line) => (
                <div key={line.id} style={{ marginBottom: "0.05em", overflow: "hidden", width: "100%", breakInside: "avoid", pageBreakInside: "avoid" }}>
                  {showChords && line.chords.length > 0 && (
                    <pre style={{
                      margin: 0, fontFamily: MONO_FAMILY,
                      fontSize: CHORD_FONT_CLAMP, fontWeight: 700,
                      color: chordColor, lineHeight: 1.3, whiteSpace: "pre", overflow: "hidden", width: "100%",
                    }}>
                      {buildChordLine(capoChords(line.chords, song.key, song.capo), line.lyric)}
                    </pre>
                  )}
                  <div style={{ fontSize: LYRIC_FONT_CLAMP, whiteSpace: "pre-wrap", wordBreak: "break-word", overflowWrap: "break-word", lineHeight: 1.4, minHeight: `${fontSize * 1.4}px`, overflow: "hidden", fontFamily: MONO_FAMILY, width: "100%" }}>
                    {line.lyric || " "}
                  </div>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ─── Small UI helpers ───────────────────────────────────────────────────── */

function Field({ label, children, dim }: { label: string; children: React.ReactNode; dim?: boolean }) {
  return (
    <div className={`flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-1.5 min-w-0 ${dim ? "opacity-50" : ""}`}>
      <span className="text-[10px] sm:text-[11px] leading-none sm:leading-normal font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500">
        {label}
      </span>
      {children}
    </div>
  );
}

function SegBtn<T extends string | number>({
  options, active, onSelect, label, disabled, disabledTitle,
}: {
  options: readonly T[];
  active: T;
  onSelect: (v: T) => void;
  label: (v: T) => string;
  disabled?: (v: T) => boolean;
  disabledTitle?: string;
}) {
  return (
    <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 divide-x divide-slate-200 dark:divide-slate-700 seg-group text-xs">
      {options.map((o) => {
        const isDisabled = disabled?.(o) ?? false;
        return (
          <button key={String(o)} type="button" onClick={() => onSelect(o)}
            disabled={isDisabled}
            title={isDisabled ? disabledTitle : undefined}
            className={`h-7 px-2.5 sm:px-3 min-w-[2rem] sm:min-w-[2.25rem] text-center whitespace-nowrap font-medium transition-colors ${
              isDisabled
                ? "bg-slate-50 dark:bg-slate-900 text-slate-300 dark:text-slate-600 cursor-not-allowed"
                : active === o
                  ? "bg-[#efe9fe] text-[#6350ef] ring-1 ring-inset ring-[#e0d6fb] dark:bg-[#2a2440] dark:text-[#b3a3ff] dark:ring-[#3a3358]"
                  : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            }`}>
            {label(o)}
          </button>
        );
      })}
    </div>
  );
}

function Toggle({ on, onChange, label, disabled }: {
  on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean;
}) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative shrink-0 w-10 h-6 rounded-full transition-colors ${disabled ? "cursor-not-allowed" : ""} ${on ? "bg-[#9d8bff] dark:bg-[#7d6cf5]" : "bg-slate-200 dark:bg-slate-600"}`}>
      <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${on ? "translate-x-4" : "translate-x-0"}`} />
    </button>
  );
}
