"use client";

import { readableColor } from "@/lib/contrast";
import { ChordDiagramSheet } from "@/app/_components/ChordDiagrams";
import ChordLyricFlow from "@/app/_components/ChordLyricFlow";
import { uniqueChordSymbols } from "@/lib/chords/diagrams";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { capoChord, capoChords, chunkSectionsForColumns, playKey, getEffectiveStyle, getSectionColorKey, getSectionStyleKey, type SectionStyles, type Song, type Settings } from "@/lib/song";

const FONT_CSS: Record<string, string> = {
  system: "ui-sans-serif, system-ui, -apple-system, sans-serif",
  mono:   "ui-monospace, Menlo, Consolas, 'Courier New', monospace",
  serif:  "ui-serif, Georgia, Cambria, 'Times New Roman', serif",
};


type Props = { song: Song; settings: Settings; sectionStyles: SectionStyles };

// Shared root styling for the off-screen print container. The font context set
// here is inherited by every SongSheet rendered inside it.
export function printRootStyle(settings: Settings): React.CSSProperties {
  return {
    fontFamily: FONT_CSS[settings.fontFamily ?? "system"],
    fontSize: `${settings.fontSize ?? 17}px`,
    lineHeight: 1.5,
    color: "#000",
    background: "#fff",
    WebkitPrintColorAdjust: "exact",
    printColorAdjust: "exact",
  } as React.CSSProperties;
}

// One song's printable sheet (header + sections). No portal / no #wp-print-root
// of its own — the caller wraps it so this can be reused for single-song print
// (PrintLayout) and whole-setlist print (SetlistPrintLayout).
export function SongSheet({ song, settings, sectionStyles }: Props) {
  const fontSize   = settings.fontSize ?? 17;
  const showChords = settings.showChords ?? true;
  const cols       = settings.printColumns ?? 1;
  // The blocks the column flow lays out. A multi-column flow can only break
  // BETWEEN unbreakable blocks, so a song with fewer sections than columns (e.g.
  // an import whose source had no section markers → one section for the whole
  // chart) would print everything in column 1 with the rest blank. Sections are
  // pre-split in JS instead of relying on the engine to fragment inside one —
  // see chunkSectionsForColumns.
  const blocks = chunkSectionsForColumns(song.sections, cols);
  const colorMap   = settings.darkMode
    ? settings.sectionColorsDark
    : settings.sectionColorsLight;

  return (
    <>
      {/* ── Header ── */}
      <div style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "flex-start",
        borderBottom: "2px solid #000",
        paddingBottom: "0.5em",
        marginBottom: "1em",
      }}>
        <div>
          <div style={{ fontSize: `${fontSize * 1.6}px`, fontWeight: 700, lineHeight: 1.2 }}>
            {song.title}
          </div>
          {song.artist && (
            <div style={{ fontSize: `${fontSize * 0.85}px`, color: "#555", marginTop: "0.15em" }}>
              {song.artist}
            </div>
          )}
        </div>
        <div style={{
          fontSize: `${fontSize * 0.8}px`,
          color: "#444",
          textAlign: "right",
          lineHeight: 2,
          flexShrink: 0,
          paddingLeft: "1em",
        }}>
          {song.key  && <div><strong>Key:</strong> {song.key}</div>}
          {song.capo != null && <div><strong>Capo:</strong> {song.capo}</div>}
          {(song.capo ?? 0) > 0 && <div><strong>Play:</strong> {playKey(song.key, song.capo)}</div>}
          {song.bpm  != null && <div><strong>BPM:</strong>  {song.bpm}</div>}
        </div>
      </div>

      {/* ── Chord diagrams — opt-in via the print preview's Diagrams toggle.
          Sits ABOVE the section flow (outside the column container, so it spans
          the full width rather than being cut into a column). Symbols come from
          capoChord(), the same feed as the on-screen strip, so printed shapes
          match what's actually played. ── */}
      {showChords && (settings.printChordDiagrams ?? false) && (
        <ChordDiagramSheet
          symbols={uniqueChordSymbols(song.sections.flatMap((sec) => sec.lines.flatMap((ln) => ln.chords.map((ch) => capoChord(ch.chord, song.key, song.capo)))))}
          instrument={sectionStyles.prefs.chordDiagramInstrument ?? "guitar"}
          fontSize={fontSize}
        />
      )}

      {/* ── Sections — multi-column flow so sections pack continuously down each
          column (no per-row gaps); each section avoids breaking across columns. ── */}
      <div style={cols > 1 ? ({
        columnCount: cols,
        WebkitColumnCount: cols,
        columnGap: cols === 3 ? "1.5rem" : "2rem",
        WebkitColumnGap: cols === 3 ? "1.5rem" : "2rem",
        columnFill: "balance",
        WebkitColumnFill: "balance",
      } as React.CSSProperties) : {}}>
        {blocks.map((block) => {
          const section  = block.section;
          const colorKey = getSectionColorKey(section.label);
          const color    = colorMap[colorKey];
          const chordColor = readableColor(
            getEffectiveStyle(getSectionStyleKey(section.label), sectionStyles.styles).chordColor, "#ffffff"); // paper

          return (
            <div
              key={block.key}
              style={{
                breakInside: "avoid",
                // Legacy alias — still the only form older Blink/WebKit honour.
                WebkitColumnBreakInside: "avoid",
                pageBreakInside: "avoid",
                // Only the LAST chunk of a section carries the gap, so chunks that
                // land in the same column stack as the one section they came from.
                marginBottom: block.last ? "1.1em" : 0,
                overflow: "hidden",
                minWidth: 0,
                wordBreak: "break-word",
              } as React.CSSProperties}
            >
              {/* Label badge — first chunk only */}
              {block.first && (
              <div style={{
                display: "inline-block",
                background: color.bg,
                color: color.fg,
                fontSize: `${fontSize * 0.68}px`,
                fontWeight: 700,
                textTransform: "uppercase",
                letterSpacing: "0.07em",
                padding: "0.12em 0.45em",
                borderRadius: "3px",
                marginBottom: "0.35em",
              }}>
                {section.label}
              </div>
              )}

              {/* Lines */}
              {block.lines.map((line) => (
                // Chords ride on their words (ChordLyricFlow): a line too long
                // for its column wraps BETWEEN words, each chord moving with
                // its word — none clipped, none left over the wrong word.
                <div key={line.id} style={{ marginBottom: "0.05em", width: "100%", breakInside: "avoid", pageBreakInside: "avoid" }}>
                  <ChordLyricFlow
                    chords={showChords && line.chords.length > 0 ? capoChords(line.chords, song.key, song.capo) : null}
                    lyric={line.lyric}
                    chordColor={chordColor}
                    chordFontSize={`${fontSize}px`}
                    lyricFontSize={`${fontSize}px`}
                    minLyricHeight={`${fontSize * 1.4}px`}
                  />
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </>
  );
}

export default function PrintLayout({ song, settings, sectionStyles }: Props) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  if (!mounted) return null;

  return createPortal(
    <div id="wp-print-root" style={printRootStyle(settings)}>
      <SongSheet song={song} settings={settings} sectionStyles={sectionStyles} />
    </div>,
    document.body,
  );
}
