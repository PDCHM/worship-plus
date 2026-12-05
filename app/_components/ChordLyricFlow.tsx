"use client";

import { chordFlowUnits, pieceText } from "@/lib/chordFlow";
import type { Chord } from "@/lib/song";

const MONO_FAMILY = "ui-monospace, Menlo, Consolas, 'Courier New', monospace";

/* ChordLyricFlow — one chord-over-lyric line for print and the print preview.
   Each word is an unbreakable inline box with its chord(s) on top, so when the
   column is too narrow for the line, whole words — with their chords — move to
   the next visual line. No chord is ever clipped or left over the wrong word.
   (Monospace, same size for chords and lyrics, as before.) */
export default function ChordLyricFlow({ chords, lyric, chordColor, chordFontSize, lyricFontSize, minLyricHeight }: {
  chords: Chord[] | null;          // null / empty → lyrics only
  lyric: string;
  chordColor: string;
  chordFontSize: string;
  lyricFontSize: string;
  minLyricHeight: string;
}) {
  const lyricStyle: React.CSSProperties = {
    fontFamily: MONO_FAMILY, fontSize: lyricFontSize, lineHeight: 1.4, minHeight: minLyricHeight,
    whiteSpace: "pre-wrap", overflowWrap: "anywhere", width: "100%",
  };
  if (!chords || chords.length === 0) return <div style={lyricStyle}>{lyric || " "}</div>;

  const units = chordFlowUnits(chords, lyric);
  return (
    <div data-chord-flow="" style={{ ...lyricStyle, minHeight: undefined }}>
      {units.map((u, ui) => (
        <span key={ui}>
          {/* Break opportunity between units: the lyric's own space(s), or a
              zero-width space between adjacent CJK characters. */}
          {u.sep || (ui ? "​" : "")}
          <span data-unit="" style={{ display: "inline-block", whiteSpace: "nowrap", verticalAlign: "bottom" }}>
            {u.pieces.map((p, pi) => (
              <span key={pi} style={{ display: "inline-flex", flexDirection: "column", verticalAlign: "bottom" }}>
                {p.chord !== null && (
                  <span data-chord="" style={{
                    fontFamily: MONO_FAMILY, fontSize: chordFontSize, fontWeight: 700, color: chordColor,
                    lineHeight: 1.3, whiteSpace: "pre", paddingRight: "1ch",
                  }}>{p.chord}</span>
                )}
                {/* minHeight keeps a line-end chord (no text under it) on the chord row. */}
                <span style={{ whiteSpace: "pre", lineHeight: 1.4, minHeight: "1.4em" }}>{pieceText(u.pieces, pi)}</span>
              </span>
            ))}
          </span>
        </span>
      ))}
    </div>
  );
}
