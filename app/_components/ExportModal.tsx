"use client";

import { useEffect, useState } from "react";
import { deliverFile, isIOS } from "@/lib/deliverFile";
import { docxChordLine, docxMonoFont } from "@/lib/docxChords";
import { displayColumn, type Chord, type Song } from "@/lib/song";
import { chordProSong, type ChordProExt } from "@/lib/chordPro";

/* ─── helpers ────────────────────────────────────────────────────────────── */

// Word fonts: see lib/docxChords (monospace per line; MS Gothic for CJK).

function buildChordLine(chords: Chord[], pxPerChar: number, lyric = ""): string {
  if (!chords.length) return "";
  const sorted = [...chords].sort((a, b) => a.pos - b.pos);
  let result = "";
  for (const c of sorted) {
    // A chord's `pos` is a CHARACTER index, but a CJK glyph occupies two
    // monospace columns — so on a Chinese line the chord row has to be padded
    // by display width, or every chord drifts further left across the line.
    // Latin is unaffected (width === length).
    const col = pxPerChar === 1 && lyric
      ? displayColumn(lyric, c.pos)
      : c.pos / pxPerChar;
    const target = Math.max(result.length + 1, Math.round(col));
    result = result.padEnd(target) + c.chord;
  }
  return result;
}

// Use the song title as the filename, stripping only the characters that are
// invalid in filenames (/ \ : * ? " < > |). Case and spaces are preserved.
function safeFilename(title: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, " ").trim();
  return cleaned || "Untitled Song";
}

// iOS: share sheet; elsewhere: download. Must run synchronously in the tap
// (see lib/deliverFile).
const download = deliverFile;

/* ─── export functions ───────────────────────────────────────────────────── */

function doText(song: Song) {
  const pxPerChar = 17 * 0.55;
  const lines: string[] = [];
  lines.push(`{title: ${song.title}}`);
  if (song.artist) lines.push(`{artist: ${song.artist}}`);
  lines.push(`{key: ${song.key}}`);
  if (song.capo != null) lines.push(`{capo: ${song.capo}}`);
  if (song.bpm != null) lines.push(`{bpm: ${song.bpm}}`);
  for (const section of song.sections) {
    lines.push("");
    lines.push(`{section: ${section.label}}`);
    for (const line of section.lines) {
      if (line.chords.length > 0) {
        lines.push(buildChordLine(line.chords, pxPerChar, line.lyric));
      }
      lines.push(line.lyric);
    }
  }
  download(
    new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }),
    `${safeFilename(song.title)}.txt`,
  );
}

// "Others": ChordPro content (lib/chordPro); only the file extension differs.
function doChordPro(song: Song, ext: ChordProExt = "chopro") {
  download(
    new Blob([chordProSong(song)], { type: "text/plain;charset=utf-8" }),
    `${safeFilename(song.title)}.${ext}`,
  );
}

function doWorshipPlus(song: Song) {
  const payload = JSON.stringify(
    { wpFormat: "worship-plus", version: 1, exportedAt: new Date().toISOString(), songs: [song] },
    null, 2,
  );
  download(new Blob([payload], { type: "application/json" }), `${safeFilename(song.title)}.worship`);
}

async function buildWord(song: Song): Promise<Blob> {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel } =
    await import("docx");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const children: any[] = [];

  children.push(new Paragraph({
    heading: HeadingLevel.HEADING_1,
    children: [new TextRun({ text: song.title, bold: true, size: 52 })],
  }));
  if (song.artist) {
    children.push(new Paragraph({
      children: [new TextRun({ text: song.artist, size: 24, color: "555555" })],
      spacing: { after: 40 },
    }));
  }

  const meta = [
    song.key && `Key: ${song.key}`,
    song.capo != null && `Capo: ${song.capo}`,
    song.bpm  != null && `BPM: ${song.bpm}`,
  ].filter(Boolean).join("   ");
  if (meta) {
    children.push(new Paragraph({
      children: [new TextRun({ text: meta, size: 20, color: "444444" })],
      spacing: { after: 120 },
    }));
  }

  for (const section of song.sections) {
    children.push(new Paragraph({
      children: [new TextRun({ text: section.label.toUpperCase(), bold: true, size: 18, color: "4338CA" })],
      spacing: { before: 280, after: 40 },
    }));
    for (const line of section.lines) {
      // Chord row + lyric share one monospace face and size, so each chord
      // sits over the word it belongs to (see lib/docxChords).
      const mono = docxMonoFont(line.lyric);
      if (line.chords.length > 0) {
        children.push(new Paragraph({
          children: [new TextRun({
            text: docxChordLine(line.chords, line.lyric),
            font: mono, bold: true, size: 20, color: "1D4ED8",
          })],
        }));
      }
      children.push(new Paragraph({
        children: [new TextRun({ text: line.lyric || " ", size: 20, font: mono })],
      }));
    }
  }

  const doc = new Document({ sections: [{ properties: {}, children }] });
  return Packer.toBlob(doc);
}

const deliverWord = (song: Song, blob: Blob) => download(blob, `${safeFilename(song.title)}.docx`);

/* ─── format catalog ─────────────────────────────────────────────────────── */

type Format = "pdf" | "word" | "worship" | "text";

type FormatDef = { id: Format; label: string; ext?: string; desc: string; color: string; icon: React.ReactNode };

// Clean document icon used as a base for several formats.
const fileBase = (
  <>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
  </>
);

const FORMATS: Record<Format, FormatDef> = {
  pdf: {
    // Same row as the setlist sheet's: opens the print preview, whose Print
    // opens the print dialog (Android / desktop) or the share sheet (iPhone).
    id: "pdf", label: "Print / Save PDF",
    desc: "Chord chart — print or save as PDF",
    color: "bg-orange-50 dark:bg-orange-950/50 text-orange-600 dark:text-orange-400",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="6 9 6 2 18 2 18 9"/>
        <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>
        <rect x="6" y="14" width="12" height="8"/>
      </svg>
    ),
  },
  word: {
    id: "word", label: "Word", ext: ".docx",
    desc: "Edit in Microsoft Word",
    color: "bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {fileBase}
        <path d="M8 13l1.2 4 1.3-3 1.3 3 1.2-4" />
      </svg>
    ),
  },
  worship: {
    id: "worship", label: "Worship+ Song", ext: ".worship",
    desc: "Anyone with Worship+ can open instantly",
    color: "bg-violet-50 dark:bg-violet-950/50 text-violet-600 dark:text-violet-400",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 17V5l12-2v12" />
        <circle cx="6" cy="18" r="3" /><circle cx="18" cy="15" r="3" />
      </svg>
    ),
  },
  text: {
    id: "text", label: "Plain text", ext: ".txt",
    desc: "Opens in any app, anywhere",
    color: "bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {fileBase}
        <line x1="8" y1="13" x2="16" y2="13" /><line x1="8" y1="17" x2="14" y2="17" />
      </svg>
    ),
  },
};

const GROUPS: { label: string; ids: Format[] }[] = [
  { label: "Share with musicians", ids: ["worship"] },
  { label: "Print & document", ids: ["pdf", "word"] },
  { label: "Backup", ids: ["text"] },
];

// "Share with other apps" — an expandable group. All three sub-formats export
// ChordPro content (see doChordPro); only the file extension differs.
const OTHERS_COLOR = "bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400";
const OTHERS_ICON = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" />
    <line x1="8.6" y1="10.5" x2="15.4" y2="6.5" /><line x1="8.6" y1="13.5" x2="15.4" y2="17.5" />
  </svg>
);
const OTHER_FORMATS: { ext: ChordProExt; label: string }[] = [
  { ext: "sbp",    label: "SongBook Pro" },
  { ext: "chopro", label: "ChordPro" },
  { ext: "onsong", label: "OnSong" },
];

/* ─── Modal ──────────────────────────────────────────────────────────────── */

type Props = {
  song: Song;
  /** Print / Save PDF: open the song's print preview (called after close). */
  onPrint: () => void;
  onClose: () => void;
};

export default function ExportModal({ song, onPrint, onClose }: Props) {
  const [loading, setLoading] = useState<string | null>(null);
  const [othersOpen, setOthersOpen] = useState(false);
  // iOS: the .docx is built as the sheet opens, so the Word tap hands it to
  // the share sheet synchronously (iOS only honours it inside the tap).
  const [wordBlob, setWordBlob] = useState<Blob | null>(null);
  const ios = isIOS();
  useEffect(() => {
    if (!ios) return;
    let cancelled = false;
    void buildWord(song).then((b) => { if (!cancelled) setWordBlob(b); }, () => {});
    return () => { cancelled = true; };
  }, [ios, song]);

  // On iOS every action runs SYNCHRONOUSLY in the tap — nothing awaited before
  // the file is delivered / print() is called (iOS Safari drops them otherwise).
  const handle = async (id: Format) => {
    if (loading) return;
    if (id === "text")    { doText(song);        onClose(); return; }
    if (id === "worship") { doWorshipPlus(song);  onClose(); return; }
    // Print / Save PDF: close the sheet and open the print preview (all
    // devices); the preview's Print does the output.
    if (id === "pdf") { onClose(); onPrint(); return; }
    if (id === "word") {
      if (wordBlob) { deliverWord(song, wordBlob); onClose(); return; }
      if (ios) return;   // still building (row shows a spinner)
      setLoading(id);
      try { deliverWord(song, await buildWord(song)); onClose(); } finally { setLoading(null); }
    }
  };

  const handleOther = (ext: ChordProExt) => {
    if (loading) return;
    doChordPro(song, ext);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full sm:max-w-sm bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden max-h-[90vh] overflow-y-auto pb-[env(safe-area-inset-bottom)]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="font-semibold text-sm">Export Song</h2>
            <p className="text-xs text-slate-500 dark:text-slate-500 mt-0.5 truncate max-w-[220px]">{song.title}</p>
          </div>
          <button type="button" onClick={onClose}
            className="w-7 h-7 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>

        <div className="py-2">
          {GROUPS.map((group) => (
            <div key={group.label}>
              <div className="px-5 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500">
                {group.label}
              </div>
              {group.ids.map((id) => {
                const f = FORMATS[id];
                const isLoading = loading === f.id || (ios && f.id === "word" && !wordBlob);
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => handle(f.id)}
                    disabled={!!loading}
                    className="w-full flex items-center gap-3.5 px-5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-left disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${f.color}`}>
                      {isLoading ? <div className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" /> : f.icon}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{f.label}</span>
                        {f.ext && <span className="text-[10px] font-mono text-slate-500 dark:text-slate-500 bg-slate-100 dark:bg-slate-800 px-1 rounded">{f.ext}</span>}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-500 mt-0.5 leading-snug truncate">{f.desc}</p>
                    </div>
                    <svg className="shrink-0 text-slate-300 dark:text-slate-600" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="7 10 12 15 17 10" />
                      <line x1="12" y1="15" x2="12" y2="3" />
                    </svg>
                  </button>
                );
              })}
            </div>
          ))}

          {/* Share with other apps — expandable; sub-formats are all ChordPro. */}
          <div>
            <div className="px-5 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500">
              Share with other apps
            </div>
            <button
              type="button"
              onClick={() => setOthersOpen((o) => !o)}
              disabled={!!loading}
              aria-expanded={othersOpen}
              className="w-full flex items-center gap-3.5 px-5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-left disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${OTHERS_COLOR}`}>
                {OTHERS_ICON}
              </div>
              <div className="min-w-0 flex-1">
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">Others</span>
                <p className="text-xs text-slate-500 dark:text-slate-500 mt-0.5 leading-snug truncate">ChordPro — opens in OnSong, SongBook Pro &amp; more</p>
              </div>
              <svg className={`shrink-0 text-slate-500 dark:text-slate-500 transition-transform duration-200 ${othersOpen ? "rotate-180" : ""}`} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>

            {othersOpen && OTHER_FORMATS.map((o) => (
              <button
                key={o.ext}
                type="button"
                onClick={() => handleOther(o.ext)}
                disabled={!!loading}
                className="w-full flex items-center gap-3.5 pl-12 pr-5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-left disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <div className="min-w-0 flex-1 flex items-center gap-1.5">
                  <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{o.label}</span>
                  <span className="text-[10px] font-mono text-slate-500 dark:text-slate-500 bg-slate-100 dark:bg-slate-800 px-1 rounded">.{o.ext}</span>
                </div>
                <svg className="shrink-0 text-slate-300 dark:text-slate-600" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </button>
            ))}
          </div>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-500 text-center px-5 py-3 border-t border-slate-100 dark:border-slate-800">
          {ios
            ? <>Print / Save PDF opens a preview — its Print opens the share sheet: choose <span className="font-medium">Print</span> or <span className="font-medium">Save to Files</span></>
            : <>Print / Save PDF opens a preview — its Print opens the print dialog: choose <span className="font-medium">Save as PDF</span> to export</>}
        </p>
      </div>
    </div>
  );
}
