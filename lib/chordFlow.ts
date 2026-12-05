// Word-anchored chord-over-lyric layout for print, the print preview and the
// iPhone PDF.
//
// The old layout drew a line's chords as ONE fixed monospace row over the
// lyric. In a narrow column (2–3 columns) the lyric wrapped but the chord row
// could not, so chords over later words were clipped or drifted off their
// word. Here every chord is attached to the word (or the part of a word) it
// belongs to, and each word is an unbreakable unit with its chords on top. A
// line wraps only BETWEEN units, so a chord always travels with its word.

import { displayWidth, tokenizeWords, type Chord } from "@/lib/song";

/** A run of lyric text, with the chord (if any) that starts over it. */
export type FlowPiece = { chord: string | null; text: string };

/** A word split by a chord wider than its part of the word ("gat|her" under
 *  Em7 D) is widened; show a hyphen in the gap so it still reads as one word. */
export function pieceText(pieces: FlowPiece[], i: number): string {
  const p = pieces[i];
  const next = pieces[i + 1];
  if (!p.chord || !p.text || !next?.text) return p.text;
  return displayWidth(p.chord) + 1 > displayWidth(p.text) ? p.text + "-" : p.text;
}
/** One unbreakable unit (a word, a CJK character, or trailing chords), and the
 *  lyric whitespace that precedes it ("" between adjacent CJK characters). */
export type FlowUnit = { sep: string; pieces: FlowPiece[] };

export function chordFlowUnits(chords: Chord[], lyric: string): FlowUnit[] {
  const words = tokenizeWords(lyric);
  const live = chords.filter((c) => (c.chord ?? "").trim() !== "");

  // Chord-only line (no words): the chords in order, one unit each.
  if (words.length === 0) {
    return [...live]
      .sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0))
      .map((c, i) => ({ sep: i ? " " : "", pieces: [{ chord: c.chord.trim(), text: "" }] }));
  }

  // Attach each chord to (word, offset inside the word), or to the line end.
  const perWord: { off: number; chord: string; order: number }[][] = words.map(() => []);
  const trailing: { idx: number; chord: string; order: number }[] = [];
  live.forEach((c, order) => {
    const chord = c.chord.trim();
    if (c.wordIndex != null) {
      if (c.wordIndex >= words.length) { trailing.push({ idx: Infinity, chord, order }); return; }
      const w = words[Math.max(0, c.wordIndex)];
      const off = Math.max(0, Math.round(c.offset ?? 0));
      if (w.start + off >= w.end && c.wordIndex === words.length - 1 && off > 0) {
        trailing.push({ idx: w.start + off, chord, order });   // past the last word
      } else {
        perWord[Math.max(0, c.wordIndex)].push({ off: Math.min(off, w.end - w.start - 1), chord, order });
      }
      return;
    }
    // Unmapped (older data): its character position → the word it falls in, or
    // the next word when it sits in the gap before one.
    const idx = Math.max(0, Math.round(c.pos ?? 0));
    const wi = words.findIndex((w) => idx < w.end);
    if (wi === -1) { trailing.push({ idx, chord, order }); return; }
    const w = words[wi];
    perWord[wi].push({ off: Math.max(0, idx - w.start), chord, order });
  });

  const units: FlowUnit[] = [];
  let prevEnd = 0;
  words.forEach((w, wi) => {
    const anchors = perWord[wi].sort((a, b) => a.off - b.off || a.order - b.order);
    const pieces: FlowPiece[] = [];
    let at = 0;
    if (anchors.length === 0 || anchors[0].off > 0) {
      at = anchors.length ? anchors[0].off : w.text.length;
      pieces.push({ chord: null, text: w.text.slice(0, at) });
    }
    anchors.forEach((a, k) => {
      const end = k + 1 < anchors.length ? anchors[k + 1].off : w.text.length;
      pieces.push({ chord: a.chord, text: w.text.slice(a.off, end) });
      at = end;
    });
    units.push({ sep: lyric.slice(prevEnd, w.start), pieces });
    prevEnd = w.end;
  });
  if (trailing.length) {
    trailing.sort((a, b) => a.idx - b.idx || a.order - b.order);
    units.push({ sep: " ", pieces: trailing.map((t) => ({ chord: t.chord, text: "" })) });
  }
  return units;
}
