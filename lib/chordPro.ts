// ChordPro text for the "Others" exports (SongBook Pro .sbp, ChordPro .chopro,
// OnSong .onsong — all read ChordPro; only the file extension differs).
// Shared by the single-song and setlist Export sheets.

import { effectiveWordIndex, getSectionColorKey, wordStartOffset, type Line, type Song } from "@/lib/song";

export type ChordProExt = "sbp" | "chopro" | "onsong";

// One ChordPro line: inline [Chord] markers spliced in at each chord's
// character position = its word's start + sub-word offset, so mid-word chords
// are preserved and round-trip with the importer.
export function chordProLine(line: Line): string {
  const hasWords = line.lyric.trim() !== "";
  const placed = line.chords
    .filter((c) => c.chord.trim() !== "")
    .map((c) => ({
      chord: c.chord.trim(),
      pos: hasWords ? wordStartOffset(line.lyric, effectiveWordIndex(c, line.lyric)) + (c.offset ?? 0) : c.pos,
    }))
    .sort((a, b) => b.pos - a.pos); // splice right-to-left so offsets stay valid
  let out = line.lyric;
  for (const c of placed) {
    const p = Math.max(0, Math.min(out.length, c.pos));
    out = out.slice(0, p) + `[${c.chord}]` + out.slice(p);
  }
  return out;
}

// Standard ChordPro: {title}/{artist}/{key}/{capo} directives, each section
// wrapped in {start_of_*}/{end_of_*}, lyrics with inline [Chord] markers.
export function chordProSong(song: Song): string {
  const out: string[] = [];
  out.push(`{title: ${song.title}}`);
  if (song.artist) out.push(`{artist: ${song.artist}}`);
  out.push(`{key: ${song.key}}`);
  if (song.capo != null) out.push(`{capo: ${song.capo}}`);
  for (const section of song.sections) {
    const type = getSectionColorKey(section.label); // verse|chorus|bridge|prechorus|tag|default
    const env = type === "verse" ? "verse" : type === "chorus" ? "chorus" : type === "bridge" ? "bridge" : null;
    out.push("");
    if (env) out.push(`{start_of_${env}: ${section.label}}`);
    else out.push(`{comment: ${section.label}}`);
    for (const line of section.lines) out.push(chordProLine(line));
    if (env) out.push(`{end_of_${env}}`);
  }
  return out.join("\n") + "\n";
}

// A whole setlist as ONE ChordPro file: the songs in order, separated by the
// standard {new_song} directive. One file reaches the iPhone share sheet
// reliably inside the tap (several files may not).
export function chordProSetlist(songs: Song[]): string {
  return songs.map(chordProSong).join("\n{new_song}\n\n");
}
