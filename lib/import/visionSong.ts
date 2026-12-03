// Vision JSON (from /api/import-photo) → the app's Song structure.
//
// songFromVision is the mapping that used to live inline in app/app/page.tsx,
// moved here so it can be tested. Additions: a chord carrying a policing
// `review` keeps it (never saved — the DB save sends only named chord fields),
// and a chord placed PAST the last word is kept as a trailing chord (below).
// importSongFromVision runs the chord-policing pass first.

import { KEYS, makeNewSong, tokenizeWords, uid, wordStartOffset, type Chord, type Line, type Section, type Song } from "../song";
import { policeVisionData, type ChordReview, type PoliceReport } from "./chordPolice";

export function songFromVision(data: unknown, userId?: string): Song {
  const d = (data ?? {}) as { title?: unknown; key?: unknown; sections?: unknown };
  const rawSections = Array.isArray(d.sections) ? d.sections : [];
  const sections: Section[] = [];
  for (const s of rawSections) {
    const sec = (s ?? {}) as { label?: unknown; lines?: unknown };
    const label = typeof sec.label === "string" && sec.label.trim() ? sec.label.trim() : "Section";
    const rawLines = Array.isArray(sec.lines) ? sec.lines : [];
    const lines: Line[] = [];
    for (const l of rawLines) {
      const ln = (l ?? {}) as { lyrics?: unknown; chords?: unknown };
      const lyric = typeof ln.lyrics === "string" ? ln.lyrics : "";
      const rawChords = Array.isArray(ln.chords) ? ln.chords : [];
      const words = tokenizeWords(lyric);
      const chords: Chord[] = [];
      for (const c of rawChords) {
        const ch = (c ?? {}) as { chord?: unknown; wordIndex?: unknown; review?: ChordReview };
        const chord = typeof ch.chord === "string" ? ch.chord.trim() : "";
        if (!chord) continue;
        const wi = typeof ch.wordIndex === "number" && Number.isFinite(ch.wordIndex) ? Math.max(0, Math.floor(ch.wordIndex)) : 0;
        // A chord over the blank space after the last word (typically the line's
        // final chord) comes back with wordIndex >= the word count. The editor
        // and the save both discard such chords, so it used to vanish. Keep it
        // as a TRAILING chord on the last word: offset one past the word's end,
        // which the chart draws just after the word. In-range chords and
        // chord-only lines are untouched.
        if (words.length > 0 && wi >= words.length) {
          const last = words[words.length - 1];
          const offset = last.text.length + 1;
          const row: Chord = { id: uid(), chord, wordIndex: words.length - 1, offset, pos: last.start + offset };
          if (ch.review) row.review = ch.review;
          chords.push(row);
          continue;
        }
        const row: Chord = { id: uid(), chord, wordIndex: wi, offset: 0, pos: wordStartOffset(lyric, wi) };
        if (ch.review) row.review = ch.review;
        chords.push(row);
      }
      chords.sort((a, b) => a.pos - b.pos);
      lines.push({ id: uid(), lyric, chords });
    }
    if (lines.length) sections.push({ id: uid(), label, lines });
  }
  if (sections.length === 0) sections.push({ id: uid(), label: "Verse 1", lines: [{ id: uid(), lyric: "", chords: [] }] });
  const key = typeof d.key === "string" && KEYS.includes(d.key.trim()) ? d.key.trim() : "C";
  const title = typeof d.title === "string" && d.title.trim() ? d.title.trim() : "Imported Song";
  return { ...makeNewSong(), title, key, sections, userId, updatedAt: Date.now() };
}

/** Police the vision reply's chords, then map it to a Song. */
export function importSongFromVision(data: unknown, userId?: string): { song: Song; report: PoliceReport } {
  const { data: policed, report } = policeVisionData(data, KEYS);
  return { song: songFromVision(policed, userId), report };
}
