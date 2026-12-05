"use client";

import { readableColor } from "@/lib/contrast";
import { useEffect, useMemo, useState } from "react";
import { deliverFile, isIOS } from "@/lib/deliverFile";
import { ChordDiagramSheet, preloadChordData } from "@/app/_components/ChordDiagrams";
import { uniqueChordSymbols } from "@/lib/chords/diagrams";
import { CHORD_FONT_CLAMP, LYRIC_FONT_CLAMP, buildChordLine, capoChord, capoChords, chunkSectionsForColumns, playKey, getEffectiveStyle, getSectionColorKey, getSectionStyleKey, type SectionStyles, type Song, type Settings } from "@/lib/song";

const FONT_CSS: Record<string, string> = {
  system: "ui-sans-serif, system-ui, -apple-system, sans-serif",
  mono:   "ui-monospace, Menlo, Consolas, 'Courier New', monospace",
  serif:  "ui-serif, Georgia, Cambria, 'Times New Roman', serif",
};

const MONO_FAMILY = "ui-monospace, Menlo, Consolas, 'Courier New', monospace";

type Props = {
  song: Song;
  settings: Settings;
  sectionStyles: SectionStyles;
  viewMode: "standard" | "split-2" | "split-3";
  onSettingsChange: (s: Settings) => void;
  onPrint: () => void;
  onClose: () => void;
};

export default function PrintPreviewModal({
  song, settings, sectionStyles, viewMode, onSettingsChange, onPrint, onClose,
}: Props) {
  const update = (patch: Partial<Settings>) => onSettingsChange({ ...settings, ...patch });

  const largeFont = sectionStyles.prefs.lyricFontSize !== "small";
  const maxCols: 1 | 2 | 3 = largeFont ? 2 : 3;

  // Auto-match columns to the editor split view on first open, capped at maxCols.
  useEffect(() => {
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

  // iOS: window.print() doesn't fire on real WebKit, so Print hands over a PDF
  // file through the share sheet (its Print action reaches a printer). The PDF
  // is built ahead of time — whenever the preview opens or its options change
  // — so the tap can deliver it synchronously. Android / desktop never build it.
  const ios = isIOS();
  // A fresh token whenever the song or any print option changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const pdfFor = useMemo(() => ({}), [song, settings, sectionStyles]);
  const [pdf, setPdf] = useState<{ for: object; blob: Blob } | null>(null);
  useEffect(() => {
    if (!ios) return;
    let cancelled = false;
    void import("@/lib/iosPrintPdf")
      .then((m) => m.buildPrintPdf([song], settings, sectionStyles))
      .then((blob) => { if (!cancelled) setPdf({ for: pdfFor, blob }); }, () => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ios, pdfFor]);
  const pdfReady = !ios || pdf?.for === pdfFor;

  const showChords = settings.showChords ?? true;
  const printDiagrams = settings.printChordDiagrams ?? false;
  // Same capo/transpose-applied symbols the on-screen strip uses.
  const diagramSymbols = uniqueChordSymbols(
    song.sections.flatMap((sec) => sec.lines.flatMap((ln) => ln.chords.map((ch) => capoChord(ch.chord, song.key, song.capo)))),
  );

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/60 backdrop-blur-sm">

      {/* ── Header: title (top left) · close (top right) ── */}
      <div className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 py-2.5 flex items-center justify-between gap-3">
        <span className="font-semibold text-sm">Print Preview</span>
        <button type="button" onClick={onClose} aria-label="Close print preview"
          className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>

      {/* ── Scrollable paper preview (fills most of the screen) ── */}
      <div className="flex-1 min-h-0 overflow-auto bg-slate-300 dark:bg-slate-800 p-4 sm:p-10 flex justify-center items-start">
        <PaperContent
          song={song}
          settings={settings}
          sectionStyles={sectionStyles}
          cols={cols}
          paperW={paperW}
          paperH={paperH}
        />
      </div>

      {/* ── Bottom bar: compact controls (left) · Print Now (bottom right, always visible) ── */}
      <div className="shrink-0 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] flex items-center gap-3">
        <div className="flex-1 min-w-0 flex items-center gap-x-4 gap-y-2 flex-wrap">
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
              label={(v) => v === "portrait" ? "↕ Port" : "↔ Land"} />
          </Field>
          <Field label="Page">
            <SegBtn options={["A4","Letter"] as const} active={settings.printLayout ?? "A4"}
              onSelect={(v) => update({ printLayout: v })}
              label={(v) => v} />
          </Field>
          <Field label="Chords">
            <button type="button"
              onClick={() => update({ showChords: !showChords })}
              className={`relative w-10 h-6 rounded-full transition-colors ${showChords ? "bg-[#9d8bff] dark:bg-[#7d6cf5]" : "bg-slate-200 dark:bg-slate-600"}`}>
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${showChords ? "translate-x-4" : "translate-x-0"}`} />
            </button>
          </Field>
          {/* Diagrams — only offered when the song actually has chords AND
              they're being printed; a diagram sheet over a lyrics-only sheet
              would make no sense. Flipping it on warms the dataset cache so the
              print path can render synchronously. */}
          {showChords && diagramSymbols.length > 0 && (
            <Field label="Diagrams">
              <button type="button" aria-pressed={printDiagrams}
                onClick={() => { if (!printDiagrams) void preloadChordData(); update({ printChordDiagrams: !printDiagrams }); }}
                className={`relative w-10 h-6 rounded-full transition-colors ${printDiagrams ? "bg-[#9d8bff] dark:bg-[#7d6cf5]" : "bg-slate-200 dark:bg-slate-600"}`}>
                <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${printDiagrams ? "translate-x-4" : "translate-x-0"}`} />
              </button>
            </Field>
          )}
        </div>
        <button type="button"
          onClick={() => {
            if (ios) {
              // iOS: deliver the pre-built PDF synchronously, inside this tap.
              if (!pdf || pdf.for !== pdfFor) return;
              deliverFile(pdf.blob, `${(song.title.trim() || "Untitled Song").replace(/[\\/:*?"<>|]+/g, "-")}.pdf`);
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
          className="shrink-0 h-10 px-4 rounded-lg text-sm font-semibold bg-[#735fee] text-white hover:bg-[#6650e6] flex items-center justify-center gap-2 transition-colors shadow-sm shadow-violet-500/20">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="6 9 6 2 18 2 18 9"/>
            <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>
            <rect x="6" y="14" width="12" height="8"/>
          </svg>
          {pdfReady ? "Print Now" : "Preparing…"}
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

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500">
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
            className={`h-7 px-3 min-w-[2.25rem] text-center whitespace-nowrap font-medium transition-colors ${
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
