/* eslint-disable @typescript-eslint/no-explicit-any -- test script over untyped JSON fixtures */
// Chord-policing tests (lib/import/chordPolice.ts). No test runner in the repo,
// so run with Node's TypeScript support:
//   node --import ./scripts/chord-police/register.mjs --experimental-strip-types scripts/chord-police/tests.mts [reply.json ...]
// Extra args: real /api/import-photo replies to golden-test (must come out byte-identical
// if clean, and the report shows what the pass did otherwise).
import { readFileSync } from 'node:fs';
const here = new URL('.', import.meta.url).pathname;
import { policeVisionData, isPoliceValid } from '../../lib/import/chordPolice';
import { songFromVision, importSongFromVision } from '../../lib/import/visionSong';
import { KEYS, isValidChord } from '../../lib/song';
let pass = 0, fail = 0; const ok = (c: boolean, m: string) => { if (c) pass++; else fail++; console.log(`${c ? '✓' : '✗ FAIL'} ${m}`); };
const line = (chords: string[], lyrics = '') => ({ title: 'T', key: 'A', sections: [{ label: 'V', lines: [{ lyrics, chords: chords.map((c, i) => ({ chord: c, wordIndex: i })) }] }] });
const run = (d: any) => policeVisionData(d, KEYS);
const chordsOf = (r: any) => (r.data as any).sections.flatMap((s: any) => s.lines.flatMap((l: any) => l.chords));
const names = (r: any) => chordsOf(r).map((c: any) => c.chord);

console.log('── Table tests ──');
const REQUIRED = ['Emaj7','C#m7','F#m','A/E','A/C#','D/A','Asus','Cadd9','F#m7b5','Bsus2','Dmaj7'];
for (const c of REQUIRED) { const d = line([c]); const r = run(d); ok(r.data === d && isPoliceValid(c) && r.report.flagged.length === 0 && r.report.fixed.length === 0, `required chord ${c}: accepted unchanged (same object, no flag)`); }
let r = run(line(['||2/4 C#m7'])); ok(JSON.stringify(names(r)) === '["C#m7"]' && r.report.removed.includes('2/4') && r.report.flagged.length === 0, `||2/4 C#m7 → ${JSON.stringify(names(r))} (removed ${JSON.stringify(r.report.removed)})`);
r = run(line(['||4/4 B'])); ok(JSON.stringify(names(r)) === '["B"]', `||4/4 B → ${JSON.stringify(names(r))}`);
r = run(line(['A /E'])); ok(JSON.stringify(names(r)) === '["A/E"]' && r.report.flagged.length === 0, `"A /E" (one token) → ${JSON.stringify(names(r))}`);
r = run(line(['A', '/E', 'D'])); ok(JSON.stringify(names(r)) === '["A/E","D"]', `"A", "/E" (two tokens) → ${JSON.stringify(names(r))}`);
r = run(line(['A /C#'])); ok(JSON.stringify(names(r)) === '["A/C#"]', `"A /C#" → ${JSON.stringify(names(r))}`);
r = run(line(['Emai7'])); ok(JSON.stringify(names(r)) === '["Emaj7"]' && r.report.flagged.length === 0 && r.report.fixed.some(f => f.to === 'Emaj7') && !chordsOf(r)[0].review, `Emai7 → Emaj7, silent (fixed, not flagged)`);
r = run(line(['A5us4'])); ok(JSON.stringify(names(r)) === '["Asus4"]' && r.report.flagged.length === 0, `A5us4 → Asus4, silent`);
r = run(line(['CHm7'])); const ch = chordsOf(r)[0]; ok(ch?.chord === 'C#m7' && ch.review?.read === 'CHm7' && ch.review?.suggestion === 'C#m7' && r.report.flagged.length === 1, `CHm7 → C#m7 FLAGGED (read ${ch?.review?.read}, "${ch?.review?.reason}")`);
r = run(line(['H'])); ok(names(r).length === 0 && r.report.flagged.length === 0 && r.report.unreadable.includes('H'), 'bare H left alone (not changed to #; reported unreadable)');
r = run(line(['Co7'])); ok(chordsOf(r)[0]?.chord === 'Cdim7' && !!chordsOf(r)[0]?.review, `Co7 → Cdim7 flagged`);
r = run(line(['Al1'])); ok(chordsOf(r)[0]?.chord === 'A11' && !!chordsOf(r)[0]?.review, `Al1 → A11 flagged`);
r = run(line(['CS'])); ok(chordsOf(r)[0]?.chord === 'C5' && !!chordsOf(r)[0]?.review, `CS → C5 flagged`);
r = run(line(['C0'])); ok(!isPoliceValid('C0') && isValidChord('C0'), 'C0 rejected by the new grammar (isValidChord unchanged still accepts it)');
r = run(line(['A', '→ repeat chorus'])); ok(JSON.stringify(names(r)) === '["A"]' && r.report.removed.some(x => x.includes('→')), `chord row "→ repeat chorus" removed → ${JSON.stringify(names(r))}`);
r = run(line(['E', '→', 'Turnaround'])); ok(JSON.stringify(names(r)) === '["E"]' && r.report.removed.includes('Turnaround') && r.report.unreadable.length === 0, `"→" then "Turnaround" as separate tokens → ${JSON.stringify(names(r))}, Turnaround removed as a direction`);
r = run(line(['→ To', 'D', 'A'])); ok(JSON.stringify(names(r)) === '["D","A"]', `real chords after an arrow are kept → ${JSON.stringify(names(r))}`);
r = run({ title: 'T', key: 'A', sections: [{ label: 'V', lines: [{ lyrics: '→ repeat chorus', chords: [] }, { lyrics: 'Real lyric', chords: [] }] }] });
ok((r.data as any).sections[0].lines.length === 1 && r.report.droppedLines.includes('→ repeat chorus'), 'direction line "→ repeat chorus" dropped + listed');
r = run(line(['D', 'Last line....'])); ok(JSON.stringify(names(r)) === '["D"]' && r.report.removed.some(x => x.endsWith('....')), `"Last line...." removed → ${JSON.stringify(names(r))}`);
r = run(line(['|', 'G', '-', '-', '-', '|', 'D', '/\\', '\\', '||'])); ok(JSON.stringify(names(r)) === '["G","D"]', `bar lines, beat dashes, carets removed → ${JSON.stringify(names(r))}`);
r = run({ title: 'T', key: null, sections: [{ label: 'Intro', lines: [{ lyrics: 'Key: E   BPM: 72', chords: [] }, { lyrics: '', chords: [{ chord: 'E', wordIndex: 0 }] }] }] });
ok((r.data as any).key === 'E' && r.report.keyFromHeader === 'E' && (r.data as any).sections[0].lines.length === 1, `"Key: E" header → key ${(r.data as any).key}, header line dropped`);
r = run({ title: 'T', key: 'A', sections: [{ label: 'I', lines: [{ lyrics: 'Album Key: Bb', chords: [] }, { lyrics: '', chords: [{ chord: 'A', wordIndex: 0 }] }] }] });
ok((r.data as any).key === 'A' && r.report.keyFromHeader === null && r.report.droppedLines.includes('Album Key: Bb'), 'model key kept when present; "Album Key:" line still dropped');
r = run(line(['Key:', 'E', 'G'])); ok(JSON.stringify(names(r)) === '["G"]', `"Key:" token and its value removed from a chord row → ${JSON.stringify(names(r))}`);
r = run(line(['Lord'])); ok(names(r).length === 0 && r.report.unreadable.includes('Lord'), 'Lord rejected');
r = run(line(['Lord', 'I', 'lift', 'Your', 'A'], 'Lord I lift Your name')); ok(names(r).length === 0 && r.report.droppedLines.length === 1, `misread lyric row (mostly words) → all chords dropped incl. "A" (${JSON.stringify(r.report.droppedLines)})`);
r = run(line(['A', 'E', 'Tbe'])); ok(JSON.stringify(names(r)) === '["A","E"]' && r.report.unreadable.includes('Tbe'), 'mostly-chord row: real chords kept, one junk token rejected');
r = run(line(['G', 'x2'])); ok(JSON.stringify(names(r)) === '["G"]', 'repeat mark x2 removed');
r = run({ title: 'T', key: 'A', sections: [{ label: 'I', lines: [{ lyrics: '|  |  |', chords: [{ chord: 'A', wordIndex: 0 }, { chord: 'D', wordIndex: 1 }] }] }] });
ok((r.data as any).sections[0].lines[0].lyrics === '' && JSON.stringify(names(r)) === '["A","D"]', 'bar-line-only lyric on a chord row → chord-only line');
ok(isPoliceValid('C♯m7') && isPoliceValid('B♭maj7') && isPoliceValid('C°7') && isPoliceValid('(A)') && isPoliceValid('N.C.') && isPoliceValid('C6/9') && isPoliceValid('Cm(maj7)') && isPoliceValid('CMaj7') && isPoliceValid('C7alt'), 'also accepted unchanged: C♯m7 B♭maj7 C°7 (A) N.C. C6/9 Cm(maj7) CMaj7 C7alt');

console.log('── Golden: clean bar-grid reply ──');
const clean = JSON.parse(readFileSync(here + 'golden-clean-reply.json', 'utf8'));
const before = JSON.stringify(clean);
const pr = run(clean);
ok(pr.data === clean && JSON.stringify(pr.data) === before, 'policed reply is the SAME object and byte-identical JSON');
ok(Object.values(pr.report).every((v: any) => v === null || (Array.isArray(v) && v.length === 0)), 'empty report (nothing removed / fixed / flagged / unreadable)');
// Full Song: old mapping vs new mapping. uid() and Date.now() differ on every run (even old vs old), so stub them.
const realRandom = Math.random, realNow = Date.now, realUUID = globalThis.crypto?.randomUUID?.bind(globalThis.crypto);
const seed = () => { let n = 0; Math.random = () => ((n = (n * 9301 + 49297) % 233280) / 233280); Date.now = () => 1_800_000_000_000; let u = 0; if (globalThis.crypto) (globalThis.crypto as any).randomUUID = () => `00000000-0000-4000-8000-${String(++u).padStart(12, '0')}`; };
seed(); const songOld = JSON.stringify(songFromVision(clean, 'u1'));
seed(); const songNew = JSON.stringify(importSongFromVision(clean, 'u1').song);
Math.random = realRandom; Date.now = realNow; if (realUUID) (globalThis.crypto as any).randomUUID = realUUID;
ok(songOld === songNew, `Song before vs after the pass: BYTE-IDENTICAL (${songNew.length} bytes)`);
// …and the moved songFromVision matches the original inline page.tsx code (copied from git HEAD~ before the move)
console.log('── No-op proof ──');
// Chord vocabulary the app ships (chords-db + tonal) × all roots × bass notes: every chord the app's validator accepts passes untouched.
import { createRequire } from 'node:module'; const require = createRequire(here + '../../package.json');
const g = require('@tombatossals/chords-db/lib/guitar.json'); const T = require('tonal');
const suf = new Set<string>(); for (const k in g.chords) for (const e of g.chords[k]) suf.add(e.suffix === 'major' ? '' : e.suffix === 'minor' ? 'm' : e.suffix);
for (const a of T.ChordType.all().flatMap((t: any) => t.aliases)) suf.add(a);
const roots = ['C','C#','Db','D','D#','Eb','E','F','F#','Gb','G','G#','Ab','A','A#','Bb','B'];
let vocab = 0, vocabChanged = 0; const bad: string[] = [];
for (const s of suf) for (const rt of roots) for (const bass of ['', ...roots.map(b => '/' + b)]) {
  const c = rt + s + (s.startsWith('/') ? '' : bass); if (!isValidChord(c)) continue;
  const d = line([c]); const res = run(d); vocab++; if (res.data !== d || res.report.flagged.length || res.report.fixed.length) { vocabChanged++; if (bad.length < 10) bad.push(c); } }
ok(vocabChanged === 0 && vocab > 1000, `chord vocabulary: ${vocab} chords the app accepts (chords-db + tonal × 17 roots × 17 basses) → 0 changes, 0 flags ${bad.join(' ')}`);
console.log('── End-of-line chords (wordIndex past the last word) ──');
{
  // The editor and the save discard a chord whose wordIndex >= the word count; the mapping must keep it as a trailing chord.
  const L = (chords: string[]) => ({ lyrics: 'la la la la', chords: chords.map((c, i) => ({ chord: c, wordIndex: i === chords.length - 1 ? 4 : i })) });
  const reply = { title: 'T', key: 'C', sections: [{ label: 'A1', lines: [L(['C', 'G/B', 'Am', 'C/G']), L(['F', 'Dm7', 'G', 'F/G']), L(['C', 'G/B', 'Am', 'C/G']), L(['Dm7', 'G', 'C', 'A'])] },
    { label: 'A2', lines: [L(['D', 'A/C#', 'Bm', 'D/A']), L(['G', 'Em7', 'A', 'D/A']), L(['D', 'A/C#', 'Bm', 'D/A']), L(['Em7', 'A', 'D', '(A)'])] }] };
  const song = importSongFromVision(reply).song;
  const kept = (sec: any) => sec.lines.map((l: any) => l.chords.filter((c: any) => (c.wordIndex ?? 0) < 4).map((c: any) => c.chord).join(' ')).join(' | ');
  ok(kept(song.sections[0]) === 'C G/B Am C/G | F Dm7 G F/G | C G/B Am C/G | Dm7 G C A', `A1: ${kept(song.sections[0])}`);
  ok(kept(song.sections[1]) === 'D A/C# Bm D/A | G Em7 A D/A | D A/C# Bm D/A | Em7 A D (A)', `A2: ${kept(song.sections[1])}`);
  const tr = song.sections[0].lines[0].chords[3];
  ok(tr.wordIndex === 3 && tr.offset === 3, `trailing chord kept on the last word, just past it (wordIndex ${tr.wordIndex}, offset ${tr.offset})`);
}
for (const f of process.argv.slice(2)) {
  const reply = JSON.parse(readFileSync(f, 'utf8')); const res = run(reply);
  console.log(`── ${f}: ${res.data === reply ? 'UNCHANGED (byte-identical)' : 'changed'} ──`, JSON.stringify(res.report));
}
console.log(`\n${pass} passed, ${fail} failed`);
