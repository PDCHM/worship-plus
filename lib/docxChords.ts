// Chord-over-lyric rows for the Word (.docx) exports.
//
// Both rows are set in the same MONOSPACE face and size, and the chord row is
// padded with spaces so each chord starts at the character column where its
// target word begins (word start + the chord's sub-word offset). The old
// generators divided each chord's character position by a px-per-char factor,
// which collapsed every chord toward the left edge of the line.

import { containsCjk, displayColumn, displayWidth, tokenizeWords, wordStartOffset, type Chord } from "@/lib/song";

/** Column-aligned chord row for `lyric` (both rendered monospace). */
export function docxChordLine(chords: Chord[], lyric: string): string {
  const words = tokenizeWords(lyric);
  const body = lyric.trimEnd();
  const endCol = displayWidth(body) + 1;          // one column past the last word
  const placed = chords
    .filter((c) => c.chord.trim() !== "")
    .map((c) => {
      let col: number;
      if (words.length === 0) {
        col = Math.max(0, Math.round(c.pos));       // chord-only line: its own position
      } else if (c.wordIndex != null && c.wordIndex >= words.length) {
        col = endCol;                               // mapped past the last word → line end
      } else {
        // Mapped chord: its word's start (+ sub-word offset). Unmapped (older
        // data): its own character position — exactly as print / on-screen.
        const ch = c.wordIndex != null ? wordStartOffset(lyric, c.wordIndex) + (c.offset ?? 0) : Math.round(c.pos);
        col = ch >= body.length ? endCol : displayColumn(lyric, ch);
      }
      return { chord: c.chord.trim(), col };
    })
    .sort((a, b) => a.col - b.col);
  let row = "";
  for (const p of placed) {
    const w = displayWidth(row);
    // ≥1 space after the previous chord so neighbours never run together.
    const target = row ? Math.max(w + 1, p.col) : p.col;
    row += " ".repeat(Math.max(0, target - w)) + p.chord;
  }
  return row;
}

/** Monospace face for a chord/lyric pair: Courier New for Latin (present
 *  everywhere); MS Gothic when the line has CJK, whose ideographs are exactly
 *  two Latin columns wide, keeping the grid intact. */
export function docxMonoFont(lyric: string): string {
  return containsCjk(lyric) ? "MS Gothic" : "Courier New";
}
