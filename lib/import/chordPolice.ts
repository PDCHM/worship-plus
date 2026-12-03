// Photo-import chord "policing": a deterministic pass over every chord string the
// vision model returns, run BEFORE they become chord rows (see visionSong.ts).
//
// SAFETY RULE — a chord token that already passes the grammar below is returned
// UNCHANGED and UNFLAGGED. Only tokens that fail it are touched, so a clean chart
// (which yields only valid chords) comes out byte-identical.
//
// For a failing token, in order:
//   1. split compound tokens on spaces and bar lines ("||2/4 C#m7" → "2/4", "C#m7")
//   2. remove structural marks: bar lines, beat dashes, carets, time signatures,
//      arrows and everything after them, dotted annotations, repeat marks,
//      header metadata ("Key:", "BPM:" and their value)
//   3. rejoin split slash chords ("A", "/E" → "A/E")
//   4. autocorrect OCR glyphs inside the chord only —
//        HIGH confidence (silent):  mai→maj, 5→s inside "sus"
//        LOW confidence (flagged):  H after the root→#, 0/o/O→dim, l/I→1, S→5
//   5. validate against the grammar; anything still invalid is rejected
// Line guard: when most pieces in a row are plain words, the row is misread
// lyrics — all its chords are dropped and reported.
// Lines with no chords whose text is header metadata or a direction ("→ repeat
// chorus") are removed and reported; a "Key: X" header can supply the key.
//
// Pure and side-effect free (no React, no network) so it is fully testable.

import { normalizeChordName } from "../song";

export type ChordReview = { read: string; suggestion: string; reason: string };

export type PoliceReport = {
  removed: string[];                         // structural marks / metadata taken out (silent)
  fixed: { from: string; to: string }[];     // high-confidence autocorrects (silent)
  flagged: { read: string; suggestion: string; reason: string }[]; // low-confidence → user checks
  unreadable: string[];                      // chord pieces that couldn't be made valid (removed)
  droppedLines: string[];                    // whole lines removed (directions / metadata / misread lyric rows)
  keyFromHeader: string | null;              // key taken from a "Key: X" header, when the reply had none
};

type VisionChord = { chord?: unknown; wordIndex?: unknown; [k: string]: unknown };
type VisionLine = { lyrics?: unknown; chords?: unknown; [k: string]: unknown };
type VisionSection = { label?: unknown; lines?: unknown; [k: string]: unknown };
type VisionData = { title?: unknown; key?: unknown; sections?: unknown; [k: string]: unknown };

// ── Grammar ────────────────────────────────────────────────────────────────
// root A–G (+#/b) · qualities m/min/maj/M/dim/aug/sus/add/+ · extensions
// 2 4 5 6 7 9 11 13 (optionally altered b/#) · 6/9 · optional /bass.
// Stricter than lib/song.ts isValidChord on numbers (rejects C0, C3, C8 …).
// Quality spellings real charts use: maj/Maj/ma, min/mi/m, M, dim, aug, sus,
// add, alt, no3/no5, +.
const EXT = "(?:13|11|9|7|6|5|4|2)";
const QUAL = "(?:maj|Maj|ma|min|mi|m|M|dim|aug|sus|add|alt|no[35]|\\+)";
const BODY = `(?:${QUAL}|6\\/9|${EXT}|[#b]${EXT})*`;
const CHORD_RE = new RegExp(`^[A-G][#b]?${BODY}(?:\\((?:${QUAL}|${EXT}|[#b]${EXT})+\\))?(?:\\/[A-G][#b]?)?$`);
const NO_CHORD = /^\(?N\.?\s?C\.?\)?$/i;

function forGrammar(s: string): string {
  return normalizeChordName(s).replace(/Δ/g, "maj").replace(/ø/g, "m7b5");
}

/** Does this token pass the policing grammar as-is? (valid chords, "(A)", "N.C.") */
export function isPoliceValid(token: string): boolean {
  const t = token.trim();
  if (!t) return false;
  if (NO_CHORD.test(t)) return true;
  const n = forGrammar(t);
  if (CHORD_RE.test(n)) return true;
  const paren = /^\((.+)\)$/.exec(n); // an optional chord written "(A)"
  return !!paren && CHORD_RE.test(paren[1]);
}

// ── Structural marks ───────────────────────────────────────────────────────
const BAR = /[|‖¦]+/;
const IS_DASH = /^[-–—_]+$/;
const IS_CARET = /^[\\/^]+$/;            // "\", "/\", "^"
const IS_TIME_SIG = /^\d{1,2}\/\d{1,2}$/;  // 2/4 3/4 4/4 6/8 12/8
const TIME_SIG_PREFIX = /^(\d{1,2}\/\d{1,2})([A-G].*)$/;
const IS_DOTTED = /(?:\.{2,}|…)$/;
const IS_REPEAT = /^\(?(?:x\s?\d+|\d+\s?x)\)?$/i;
const IS_ARROW = /→|->|⇒/;
const META_LABEL = /^(?:album\s*key|key|bpm|tempo|time(?:\s*sig(?:nature)?)?|ccli|capo)\s*[:=]/i;
const META_LABEL_TOKEN = /^(?:key|bpm|tempo|time|ccli|capo)[:=]$/i;
const SLASH_BASS = /^\/([A-G][#b]?)$/;
const WORDLIKE = /^[A-Za-z'’]{2,}[.,!?;:]?$/;

type Piece = { text: string; wordIndex: number; original: string; review?: ChordReview };

// ── Autocorrect ────────────────────────────────────────────────────────────
function splitRoot(t: string): [string, string] | null {
  const m = /^([A-G][#b]?)(.*)$/.exec(t);
  return m ? [m[1], m[2]] : null;
}

function highConfidence(t: string): string | null {
  const parts = splitRoot(t);
  if (!parts) return null;
  const [root, rest] = parts;
  const fixed = rest
    .replace(/mai(?=\d|$|\/|\()/g, "maj")
    .replace(/5us|su5/g, "sus");
  const out = root + fixed;
  return out !== t && isPoliceValid(out) ? out : null;
}

function lowConfidence(t: string): { suggestion: string; reason: string } | null {
  const tries: { fix: (s: string) => string; reason: string }[] = [
    { fix: (s) => s.replace(/^([A-G])H/, "$1#"), reason: "H read as #" },
    { fix: (s) => { const p = splitRoot(s); return p ? p[0] + p[1].replace(/^[oO0°](?=\d|$|\/)/, "dim") : s; }, reason: "o / 0 read as dim" },
    { fix: (s) => { const p = splitRoot(s); return p ? p[0] + p[1].replace(/O/g, "0").replace(/[lI]/g, "1") : s; }, reason: "l / I read as 1" },
    { fix: (s) => { const p = splitRoot(s); return p ? p[0] + p[1].replace(/S/g, "5") : s; }, reason: "S read as 5" },
  ];
  const highFirst = (s: string) => highConfidence(s) ?? s;
  // Single rules, then all of them together.
  for (const { fix, reason } of tries) {
    const out = highFirst(fix(t));
    if (out !== t && isPoliceValid(out)) return { suggestion: out, reason };
  }
  let all = t;
  for (const { fix } of tries) all = fix(all);
  all = highFirst(all);
  if (all !== t && isPoliceValid(all)) return { suggestion: all, reason: "letters read as chord symbols" };
  return null;
}

// ── One line ───────────────────────────────────────────────────────────────
type LineOut = { chords: { chord: string; wordIndex: number; review?: ChordReview }[]; lyrics: string; dropLine: string | null };

function policeLine(lyrics: string, rawChords: VisionChord[], report: PoliceReport): LineOut | null {
  // SAFETY RULE: every chord already valid → the line is returned untouched (null).
  const allValid = rawChords.every((c) => typeof c?.chord !== "string" || !c.chord.trim() || isPoliceValid(c.chord));
  const lyricIsStructural = lyrics.trim() !== "" && lyrics.trim().split(/\s+/).every((w) => /^[|‖¦]+$/.test(w) || IS_DASH.test(w) || IS_TIME_SIG.test(w));
  if (allValid && !lyricIsStructural) return null;

  const pieces: Piece[] = [];
  // Line-wide state: after an arrow (→ repeat chorus / → Turnaround) the
  // following non-chord words are directions too; after a "Key:" / "BPM:"
  // label the next piece is its value. Both carry across the model's separate
  // chord entries. A real chord after an arrow is still kept.
  let cut = false;
  let skipNext = false;
  for (const c of rawChords) {
    if (typeof c?.chord !== "string" || !c.chord.trim()) continue;
    const wi = typeof c.wordIndex === "number" && Number.isFinite(c.wordIndex) ? c.wordIndex : 0;
    const raw = c.chord.trim();
    if (skipNext && isPoliceValid(raw)) { skipNext = false; report.removed.push(raw); continue; }
    if (isPoliceValid(raw)) { pieces.push({ text: raw, wordIndex: wi, original: raw }); continue; }
    // 1. split on whitespace and bar lines
    for (const sp of raw.split(/\s+/)) {
      for (let part of sp.split(BAR)) {
        if (!part) { continue; }
        if (skipNext) { skipNext = false; report.removed.push(part); continue; }
        // 2. structural marks
        if (IS_ARROW.test(part)) { cut = true; report.removed.push(part); continue; }
        if (cut && !isPoliceValid(part)) { report.removed.push(part); continue; }
        if (META_LABEL_TOKEN.test(part)) { skipNext = true; report.removed.push(part); continue; }
        const tsPrefix = TIME_SIG_PREFIX.exec(part);
        if (tsPrefix) { report.removed.push(tsPrefix[1]); part = tsPrefix[2]; }
        if (IS_DASH.test(part) || IS_CARET.test(part) || IS_TIME_SIG.test(part) || IS_DOTTED.test(part) || IS_REPEAT.test(part)) {
          report.removed.push(part); continue;
        }
        pieces.push({ text: part, wordIndex: wi, original: part });
      }
    }
    const bars = raw.match(new RegExp(BAR.source, "g"));
    if (bars) report.removed.push(...bars);
  }

  // 3. rejoin split slash chords onto the chord before them
  const joined: Piece[] = [];
  for (const p of pieces) {
    const bass = SLASH_BASS.exec(normalizeChordName(p.text));
    const prev = joined[joined.length - 1];
    if (bass && prev && !prev.text.includes("/") && isPoliceValid(prev.text + "/" + bass[1])) {
      prev.text = prev.text + "/" + bass[1];
      prev.original = prev.original + " /" + bass[1];
      continue;
    }
    joined.push(p);
  }

  // 4 + 5. autocorrect and validate
  const kept: Piece[] = [];
  const bad: Piece[] = [];
  for (const p of joined) {
    if (isPoliceValid(p.text)) { kept.push(p); if (p.original !== p.text) report.fixed.push({ from: p.original, to: p.text }); continue; }
    const hi = highConfidence(p.text);
    if (hi) { report.fixed.push({ from: p.original, to: hi }); kept.push({ ...p, text: hi }); continue; }
    const lo = lowConfidence(p.text);
    if (lo) { kept.push({ ...p, text: lo.suggestion, review: { read: p.original, suggestion: lo.suggestion, reason: lo.reason } }); continue; }
    bad.push(p);
  }

  // Line guard: mostly plain words → misread lyrics, not a chord row.
  const total = kept.length + bad.length;
  const wordy = bad.filter((p) => WORDLIKE.test(p.text)).length;
  if (total >= 2 && wordy * 2 > total) {
    report.droppedLines.push(joined.map((p) => p.original).join(" "));
    return { chords: [], lyrics, dropLine: null };
  }
  for (const p of bad) report.unreadable.push(p.original);
  for (const p of kept) if (p.review) report.flagged.push({ read: p.review.read, suggestion: p.review.suggestion, reason: p.review.reason });

  return {
    chords: kept.map((p) => (p.review ? { chord: p.text, wordIndex: p.wordIndex, review: p.review } : { chord: p.text, wordIndex: p.wordIndex })),
    // A chord row whose "lyric" is only bar lines / dashes / time signatures
    // is a chord-only line.
    lyrics: lyricIsStructural ? "" : lyrics,
    dropLine: null,
  };
}

// ── Whole reply ────────────────────────────────────────────────────────────
function keyFrom(text: string): string | null {
  const m = /key\s*[:=]\s*([A-G][#b♯♭]?)/i.exec(text);
  return m ? normalizeChordName(m[1].toUpperCase().replace(/^([A-G])B$/, "$1b")) : null;
}

/**
 * Police a vision reply. Returns the SAME object when nothing needed changing
 * (so clean imports are untouched), otherwise a cleaned copy, plus a report.
 */
export function policeVisionData(data: unknown, validKeys: readonly string[] = []): { data: unknown; report: PoliceReport } {
  const report: PoliceReport = { removed: [], fixed: [], flagged: [], unreadable: [], droppedLines: [], keyFromHeader: null };
  const d = (data ?? {}) as VisionData;
  if (!Array.isArray(d.sections)) return { data, report };
  let changed = false;
  let headerKey: string | null = null;
  const sections = (d.sections as unknown[]).map((s) => {
    const sec = (s ?? {}) as VisionSection;
    if (!Array.isArray(sec.lines)) return s;
    let secChanged = false;
    const lines: unknown[] = [];
    for (const l of sec.lines as unknown[]) {
      const ln = (l ?? {}) as VisionLine;
      const lyrics = typeof ln.lyrics === "string" ? ln.lyrics : "";
      const chords = Array.isArray(ln.chords) ? (ln.chords as VisionChord[]) : [];
      const hasChord = chords.some((c) => typeof c?.chord === "string" && c.chord.trim());
      // Chordless header metadata / direction lines.
      if (!hasChord && lyrics.trim()) {
        const t = lyrics.trim();
        if (META_LABEL.test(t)) {
          const k = keyFrom(t); if (k && !headerKey) headerKey = k;
          report.droppedLines.push(t); secChanged = true; continue;
        }
        if (/^(?:→|->|⇒)/.test(t)) { report.droppedLines.push(t); secChanged = true; continue; }
      }
      const out = policeLine(lyrics, chords, report);
      if (!out) { lines.push(l); continue; }
      secChanged = true;
      lines.push({ ...ln, lyrics: out.lyrics, chords: out.chords });
    }
    if (!secChanged) return s;
    changed = true;
    return { ...sec, lines };
  });
  const modelKey = typeof d.key === "string" ? d.key.trim() : "";
  const keyOk = modelKey !== "" && (validKeys.length === 0 || validKeys.includes(modelKey));
  if (headerKey && !keyOk && (validKeys.length === 0 || validKeys.includes(headerKey))) {
    report.keyFromHeader = headerKey;
    changed = true;
  }
  if (!changed) return { data, report };
  return { data: { ...d, sections, ...(report.keyFromHeader ? { key: report.keyFromHeader } : {}) }, report };
}

export function reportHasItems(r: PoliceReport | null | undefined): boolean {
  return !!r && (r.removed.length + r.fixed.length + r.flagged.length + r.unreadable.length + r.droppedLines.length > 0 || !!r.keyFromHeader);
}
