// iPhone / iPad ONLY: build the print-out as a real PDF file, delivered through
// the share sheet (Save to Files, Print, AirDrop…).
//
// Why: on real iOS WebKit, window.print() from these screens silently does
// nothing even when it's called synchronously in the tap with the print DOM
// already rendered, while files delivered through the share sheet (Word, song
// list) work. So on iOS the "Print" / "PDF" actions hand over a PDF instead;
// the share sheet's own Print action still reaches a printer. Android and
// desktop never load this module — they keep window.print().
//
// The pages are drawn on a canvas (system fonts, so CJK lyrics render) using
// the same geometry and styling as the on-paper print layout (PrintLayout):
// A4 / Letter, orientation, 0.6in margins, 1–3 columns, chords over lyrics on
// one monospace grid, coloured section labels, each song on a new page. Each
// page is embedded as a JPEG in a minimal hand-written PDF.

import { readableColor } from "@/lib/contrast";
import { chordFlowUnits, pieceText } from "@/lib/chordFlow";
import {
  loadGuitarDb, loadTonal, guitarShapeFrom, pianoVoicingFrom, pitchClass, uniqueChordSymbols,
  type GuitarShape, type PianoVoicing,
} from "@/lib/chords/diagrams";
import {
  capoChord, capoChords, displayWidth, getEffectiveStyle, getSectionColorKey, getSectionStyleKey,
  playKey,
  type SectionStyles, type Settings, type Song,
} from "@/lib/song";

const FONT_CSS: Record<string, string> = {
  system: "ui-sans-serif, system-ui, -apple-system, sans-serif",
  mono:   "ui-monospace, Menlo, Consolas, 'Courier New', monospace",
  serif:  "ui-serif, Georgia, Cambria, 'Times New Roman', serif",
};
const MONO = "ui-monospace, Menlo, Consolas, 'Courier New', monospace";

// CSS px at 96dpi — the units the print layout is designed in.
const PAGE_PX: Record<"A4" | "Letter", { w: number; h: number }> = {
  A4:     { w: 793.7, h: 1122.5 },
  Letter: { w: 816,   h: 1056 },
};
const MARGIN = 57.6;            // 0.6in
const SCALE = 2;                // canvas pixels per CSS px (~192dpi)
const JPEG_QUALITY = 0.88;

type Ctx = CanvasRenderingContext2D;
type Op = (ctx: Ctx) => void;
type Block = { h: number; draw: (ctx: Ctx, x: number, y: number) => void };
type SectionUnit = { blocks: Block[] };

/** Build the PDF for one or more songs (each starting on a new page). */
export async function buildPrintPdf(songs: Song[], settings: Settings, sectionStyles: SectionStyles): Promise<Blob> {
  const layout = settings.printLayout === "Letter" ? "Letter" : "A4";
  const orientation = settings.printOrientation === "landscape" ? "landscape" : "portrait";
  const base = PAGE_PX[layout];
  const pageW = orientation === "landscape" ? base.h : base.w;
  const pageH = orientation === "landscape" ? base.w : base.h;
  const fs = settings.fontSize ?? 17;
  const cols = Math.max(1, Math.min(3, settings.printColumns ?? 1));
  const showChords = settings.showChords ?? true;
  const showDiagrams = showChords && (settings.printChordDiagrams ?? false);
  const instrument = sectionStyles.prefs?.chordDiagramInstrument ?? "guitar";
  const [guitarDb, tonal] = showDiagrams ? await Promise.all([loadGuitarDb(), loadTonal()]) : [null, null];
  const sans = FONT_CSS[settings.fontFamily ?? "system"] ?? FONT_CSS.system;
  const colorMap = settings.darkMode ? settings.sectionColorsDark : settings.sectionColorsLight;

  const contentW = pageW - MARGIN * 2;
  const gap = cols === 3 ? 24 : 32;
  const colW = (contentW - gap * (cols - 1)) / cols;

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(pageW * SCALE);
  canvas.height = Math.round(pageH * SCALE);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");

  // One monospace cell; lines wrap between words to fit the column.
  ctx.font = `${fs}px ${MONO}`;
  const cell = ctx.measureText("0").width || fs * 0.6;
  const maxCells = Math.max(4, Math.floor(colW / cell));

  const pages: Op[][] = [];
  let page: Op[] = [];
  const newPage = () => { page = []; pages.push(page); };

  const drawGrid = (c: Ctx, text: string, x: number, yMid: number) => {
    let col = 0;
    for (const ch of text) {
      if (ch !== " ") c.fillText(ch, x + col * cell, yMid);
      col += displayWidth(ch);
    }
  };

  const sectionUnits = (song: Song): SectionUnit[] => song.sections.map((section) => {
    const color = colorMap[getSectionColorKey(section.label)];
    const chordColor = readableColor(
      getEffectiveStyle(getSectionStyleKey(section.label), sectionStyles.styles).chordColor, "#ffffff");
    // Word-anchored chords (lib/chordFlow, same model as the print DOM): a
    // line wraps between words, each chord travelling with its word.
    const lineBlocks: Block[] = section.lines.map((line) => {
      const hasChords = showChords && line.chords.length > 0;
      const units = chordFlowUnits(hasChords ? capoChords(line.chords, song.key, song.capo) : [], line.lyric);
      type Item = { x: number; text: string; chord: string | null };
      const vls: { chordRow: boolean; items: Item[] }[] = [{ chordRow: false, items: [] }];
      let x = 0;
      for (const u of units) {
        const uw = u.pieces.reduce((n, pc) => n + Math.max(displayWidth(pc.text), pc.chord ? displayWidth(pc.chord) + 1 : 0), 0);
        const sw = displayWidth(u.sep);
        let vl = vls[vls.length - 1];
        if (vl.items.length && x + sw + uw > maxCells) { vl = { chordRow: false, items: [] }; vls.push(vl); x = 0; }
        else x += sw;
        for (const [pi, pc] of u.pieces.entries()) {
          vl.items.push({ x, text: pieceText(u.pieces, pi), chord: pc.chord });
          if (pc.chord) vl.chordRow = true;
          x += Math.max(displayWidth(pc.text), pc.chord ? displayWidth(pc.chord) + 1 : 0);
        }
      }
      const h = vls.reduce((n, vl) => n + (vl.chordRow ? fs * 1.3 : 0) + fs * 1.4, 0) + fs * 0.05;
      return {
        h,
        draw: (c, x0, y) => {
          let yy = y;
          for (const vl of vls) {
            if (vl.chordRow) {
              c.fillStyle = chordColor;
              c.font = `700 ${fs}px ${MONO}`;
              for (const it of vl.items) if (it.chord) drawGrid(c, it.chord, x0 + it.x * cell, yy + fs * 0.65);
              yy += fs * 1.3;
            }
            c.fillStyle = "#000";
            c.font = `${fs}px ${MONO}`;
            for (const it of vl.items) drawGrid(c, it.text, x0 + it.x * cell, yy + fs * 0.7);
            yy += fs * 1.4;
          }
        },
      };
    });
    // Label badge, kept with the first line.
    const lfs = fs * 0.68;
    const badgeH = lfs * 1.5 + lfs * 0.24;
    const labelH = Math.max(badgeH, fs * 1.2) + lfs * 0.35;
    const label = section.label.toUpperCase();
    const first = lineBlocks[0];
    const head: Block = {
      h: labelH + (first?.h ?? 0),
      draw: (c, x, y) => {
        c.font = `700 ${lfs}px ${sans}`;
        const spacing = lfs * 0.07;
        let tw = 0;
        for (const ch of label) tw += c.measureText(ch).width + spacing;
        const bw = tw - spacing + lfs * 0.9;
        c.fillStyle = color.bg;
        roundRect(c, x, y, bw, badgeH, 3);
        c.fill();
        c.fillStyle = color.fg;
        let lx = x + lfs * 0.45;
        for (const ch of label) { c.fillText(ch, lx, y + badgeH / 2); lx += c.measureText(ch).width + spacing; }
        first?.draw(c, x, y + labelH);
      },
    };
    return { blocks: [head, ...lineBlocks.slice(1)] };
  });

  const sectionGap = fs * 1.1;

  // Lay sections into `cols` columns of height colH from (si, bi). Returns the
  // placements and where it stopped. Short sections stay whole (moved to the
  // next column if they don't fit); a section taller than a column breaks
  // between lines. Mirrors the print layout's column flow.
  type Placement = { block: Block; col: number; y: number };
  const flow = (units: SectionUnit[], si0: number, bi0: number, colH: number) => {
    const out: Placement[] = [];
    let si = si0, bi = bi0;
    for (let col = 0; col < cols && si < units.length; col++) {
      let y = 0;
      while (si < units.length) {
        const rest = units[si].blocks.slice(bi);
        const restH = rest.reduce((n, b) => n + b.h, 0);
        if (y + restH <= colH) {
          for (const b of rest) { out.push({ block: b, col, y }); y += b.h; }
          y += sectionGap; si++; bi = 0;
          continue;
        }
        if (bi === 0 && y > 0 && restH <= colH) break;           // whole section → next column
        let placed = 0;
        for (const b of rest) {
          if (y + b.h > colH && !(y === 0 && placed === 0)) break;  // (an over-tall block still goes somewhere)
          out.push({ block: b, col, y }); y += b.h; placed++;
        }
        bi += placed;
        if (bi >= units[si].blocks.length) { si++; bi = 0; y += sectionGap; continue; }
        break;
      }
    }
    return { out, si, bi };
  };

  for (const song of songs) {
    newPage();
    // ── Header ──
    const titleFs = fs * 1.6, metaFs = fs * 0.8;
    const meta: [string, string][] = [];
    if (song.key) meta.push(["Key:", song.key]);
    if (song.capo != null) meta.push(["Capo:", String(song.capo)]);
    if ((song.capo ?? 0) > 0) meta.push(["Play:", playKey(song.key, song.capo)]);
    if (song.bpm != null) meta.push(["BPM:", String(song.bpm)]);
    ctx.font = `${metaFs}px ${sans}`;
    const metaW = meta.reduce((w, [k, v]) => Math.max(w, ctx.measureText(`${k} ${v}`).width + 4), 0);
    ctx.font = `700 ${titleFs}px ${sans}`;
    const titleLines = wrapWords(ctx, song.title || "Untitled Song", contentW - metaW - fs);
    const leftH = titleLines.length * titleFs * 1.2 + (song.artist ? fs * 0.15 + fs * 0.85 * 1.5 : 0);
    const rightH = meta.length * metaFs * 2;
    const headerBodyH = Math.max(leftH, rightH);
    page.push((c) => {
      c.fillStyle = "#000";
      c.font = `700 ${titleFs}px ${sans}`;
      titleLines.forEach((t, i) => c.fillText(t, MARGIN, MARGIN + i * titleFs * 1.2 + titleFs * 0.6));
      if (song.artist) {
        c.fillStyle = "#555";
        c.font = `${fs * 0.85}px ${sans}`;
        c.fillText(song.artist, MARGIN, MARGIN + titleLines.length * titleFs * 1.2 + fs * 0.15 + fs * 0.85 * 0.75);
      }
      meta.forEach(([k, v], i) => {
        const yMid = MARGIN + i * metaFs * 2 + metaFs;
        c.font = `${metaFs}px ${sans}`;
        const vw = c.measureText(" " + v).width;
        c.fillStyle = "#444";
        c.fillText(" " + v, MARGIN + contentW - vw, yMid);
        c.font = `700 ${metaFs}px ${sans}`;
        c.fillText(k, MARGIN + contentW - vw - c.measureText(k).width, yMid);
      });
      c.fillStyle = "#000";
      c.fillRect(MARGIN, MARGIN + headerBodyH + fs * 0.5, contentW, 2);
    });
    let top = MARGIN + headerBodyH + fs * 0.5 + 2 + fs;

    // ── Chord diagrams (Diagrams toggle) — full width above the sections,
    //    exactly like the print layout's ChordDiagramSheet. ──
    if (showDiagrams) {
      const symbols = uniqueChordSymbols(song.sections.flatMap((sec) =>
        sec.lines.flatMap((ln) => ln.chords.map((ch) => capoChord(ch.chord, song.key, song.capo)))));
      const cards = symbols.flatMap((sym) => {
        const g = instrument === "guitar" && guitarDb ? guitarShapeFrom(guitarDb, sym) : null;
        const p = instrument === "piano" && tonal ? pianoVoicingFrom(tonal, sym) : null;
        return g || p ? [{ sym, g, p }] : [];
      });
      if (cards.length) {
        const headFs = fs * 0.8, nameFs = fs * 0.78;
        const dw = instrument === "guitar" ? 46 : 62, dh = instrument === "guitar" ? 56 : 40;
        const nameH = nameFs * 1.1;
        const cardH = nameH + dh;
        ctx.font = `700 ${nameFs}px ${sans}`;
        const sized = cards.map((cd) => ({ ...cd, w: Math.max(dw, ctx.measureText(cd.sym).width) }));
        const headH = headFs * 1.5 + headFs * 0.25;
        const placed: { cd: (typeof sized)[number]; x: number; y: number }[] = [];
        let cx = 0, cy = headH;
        for (const cd of sized) {
          if (cx > 0 && cx + cd.w > contentW) { cx = 0; cy += cardH + 4; }
          placed.push({ cd, x: cx, y: cy });
          cx += cd.w + 8;
        }
        const y0 = top;
        const label = `Chords · ${instrument === "guitar" ? "Guitar" : "Keyboard"}`;
        page.push((c) => {
          c.fillStyle = "#444";
          c.font = `700 ${headFs}px ${sans}`;
          c.fillText(label, MARGIN, y0 + headFs * 0.75);
          for (const { cd, x, y } of placed) {
            const cxm = MARGIN + x + cd.w / 2;
            c.fillStyle = "#000";
            c.font = `700 ${nameFs}px ${sans}`;
            c.textAlign = "center";
            c.fillText(cd.sym, cxm, y0 + y + nameH / 2);
            c.textAlign = "left";
            if (cd.g) drawGuitar(c, cd.g, cxm - dw / 2, y0 + y + nameH);
            else if (cd.p) drawPiano(c, cd.p, cxm - dw / 2, y0 + y + nameH);
          }
        });
        top += cy + cardH + 12;
      }
    }

    // ── Sections, page by page ──
    const units = sectionUnits(song);
    let si = 0, bi = 0;
    while (si < units.length) {
      const avail = pageH - MARGIN - top;
      const full = flow(units, si, bi, avail);
      let used = full;
      if (full.si >= units.length) {
        // Last page of the song: balance the columns (shortest height that fits).
        let lo = 0, hi = avail;
        for (let i = 0; i < 18; i++) {
          const mid = (lo + hi) / 2;
          if (flow(units, si, bi, mid).si >= units.length) hi = mid; else lo = mid;
        }
        used = flow(units, si, bi, hi);
      } else if (full.si === si && full.bi === bi) {
        break;   // nothing fits at all (cannot happen: an over-tall block is always placed)
      }
      const y0 = top;
      for (const p of used.out) {
        const x = MARGIN + p.col * (colW + gap);
        page.push((c) => p.block.draw(c, x, y0 + p.y));
      }
      si = used.si; bi = used.bi;
      if (si < units.length) { newPage(); top = MARGIN; }
    }
  }

  // ── Render pages → JPEG → PDF ──
  const jpegs: Uint8Array[] = [];
  for (const ops of pages) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    ctx.textBaseline = "middle";
    for (const op of ops) op(ctx);
    jpegs.push(dataUrlBytes(canvas.toDataURL("image/jpeg", JPEG_QUALITY)));
    await new Promise((r) => setTimeout(r, 0));   // keep the UI responsive
  }
  canvas.width = canvas.height = 0;                // release the bitmap (iOS canvas memory)
  return pdfFromJpegs(jpegs, Math.round(pageW * SCALE), Math.round(pageH * SCALE), pageW * 0.75, pageH * 0.75);
}

// Canvas twins of ChordDiagrams' GuitarDiagram / PianoDiagram (light theme).
function drawGuitar(c: Ctx, shape: GuitarShape, ox: number, oy: number) {
  const STRINGS = 6, FRETS = 4, W = 46, H = 56, padX = 5, padTop = 12;
  const stepX = (W - padX * 2) / (STRINGS - 1);
  const stepY = (H - padTop - 6) / FRETS;
  const x = (s: number) => ox + padX + s * stepX;
  const y = (f: number) => oy + padTop + f * stepY;
  if (shape.baseFret === 1) {
    c.fillStyle = "#64748b";
    roundRect(c, ox + padX, oy + padTop - 2, W - padX * 2, 2.4, 1); c.fill();
  } else {
    c.fillStyle = "#94a3b8";
    c.font = `7px ui-sans-serif, system-ui, sans-serif`;
    c.textAlign = "right";
    c.fillText(String(shape.baseFret), ox + padX - 3, oy + padTop + stepY * 0.72 - 2.5);
    c.textAlign = "left";
  }
  c.strokeStyle = "#cbd5e1"; c.lineWidth = 0.7;
  c.beginPath();
  for (let f = 0; f <= FRETS; f++) { c.moveTo(ox + padX, y(f)); c.lineTo(ox + W - padX, y(f)); }
  for (let s = 0; s < STRINGS; s++) { c.moveTo(x(s), oy + padTop); c.lineTo(x(s), y(FRETS)); }
  c.stroke();
  c.fillStyle = "#b7a7ff";
  for (const rel of shape.barres ?? []) {
    if (rel < 1 || rel > FRETS) continue;
    const held = shape.frets.map((fr, i) => ({ fr, i })).filter((o) => o.fr === rel).map((o) => o.i);
    if (held.length < 2) continue;
    const from = Math.min(...held), to = Math.max(...held);
    roundRect(c, x(from), y(rel - 1) + stepY / 2 - 2.6, x(to) - x(from), 5.2, 2.6); c.fill();
  }
  shape.frets.forEach((fr, s) => {
    if (fr === -1) {
      c.strokeStyle = "#94a3b8"; c.lineWidth = 1.1;
      c.beginPath();
      c.moveTo(x(s) - 2.2, oy + padTop - 8); c.lineTo(x(s) + 2.2, oy + padTop - 3.6);
      c.moveTo(x(s) + 2.2, oy + padTop - 8); c.lineTo(x(s) - 2.2, oy + padTop - 3.6);
      c.stroke();
    } else if (fr === 0) {
      c.strokeStyle = "#94a3b8"; c.lineWidth = 1.1;
      c.beginPath(); c.arc(x(s), oy + padTop - 5.6, 2, 0, Math.PI * 2); c.stroke();
    } else if (fr >= 1 && fr <= FRETS) {
      c.fillStyle = "#b7a7ff";
      c.beginPath(); c.arc(x(s), y(fr - 1) + stepY / 2, 3.1, 0, Math.PI * 2); c.fill();
    }
  });
}

function drawPiano(c: Ctx, voicing: PianoVoicing, ox: number, oy: number) {
  const W = 62, H = 40;
  const WHITE = [0, 2, 4, 5, 7, 9, 11];
  const BLACK = [{ pc: 1, after: 0 }, { pc: 3, after: 1 }, { pc: 6, after: 3 }, { pc: 8, after: 4 }, { pc: 10, after: 5 }];
  const on = new Set(voicing.notes.map(pitchClass).filter((n): n is number => n !== null));
  const bassPc = voicing.bass ? pitchClass(voicing.bass) : null;
  const ww = W / WHITE.length, bw = ww * 0.58, bh = H * 0.6;
  const fill = (pc: number, black: boolean) =>
    bassPc === pc ? "#4c36d6" : on.has(pc) ? "#b7a7ff" : black ? "#111111" : "#ffffff";
  WHITE.forEach((pc, i) => {
    const pressed = on.has(pc) && bassPc !== pc;
    roundRect(c, ox + i * ww, oy, ww - 0.6, H, 1.5);
    c.fillStyle = fill(pc, false); c.fill();
    c.strokeStyle = pressed ? "#6a55ec" : "#cbd5e1"; c.lineWidth = pressed ? 1 : 0.6; c.stroke();
  });
  for (const { pc, after } of BLACK) {
    roundRect(c, ox + (after + 1) * ww - bw / 2 - 0.3, oy, bw, bh, 1.2);
    c.fillStyle = fill(pc, true); c.fill();
  }
}

function roundRect(c: Ctx, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function wrapWords(c: Ctx, text: string, maxW: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? cur + " " + w : w;
    if (cur && c.measureText(next).width > maxW) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [text];
}

function dataUrlBytes(url: string): Uint8Array {
  const bin = atob(url.slice(url.indexOf(",") + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Minimal PDF: one full-page JPEG image per page. */
export function pdfFromJpegs(jpegs: Uint8Array[], imgW: number, imgH: number, ptW: number, ptH: number): Blob {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (b: Uint8Array | string) => { const u = typeof b === "string" ? enc.encode(b) : b; parts.push(u); len += u.length; };
  const n = jpegs.length;
  // Objects: 1 catalog, 2 pages, then per page: page (3+3i), contents (4+3i), image (5+3i).
  const total = 2 + n * 3;
  push("%PDF-1.4\n%âãÏÓ\n");
  const obj = (id: number, body: () => void) => { offsets[id] = len; push(`${id} 0 obj\n`); body(); push("\nendobj\n"); };
  const W = ptW.toFixed(2), H = ptH.toFixed(2);
  obj(1, () => push("<< /Type /Catalog /Pages 2 0 R >>"));
  obj(2, () => push(`<< /Type /Pages /Count ${n} /Kids [${jpegs.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] >>`));
  jpegs.forEach((jpg, i) => {
    const p = 3 + i * 3, c = p + 1, im = p + 2;
    obj(p, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${im} 0 R >> >> /Contents ${c} 0 R >>`));
    const content = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    obj(c, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
    obj(im, () => {
      push(`<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`);
      push(jpg);
      push("\nendstream");
    });
  });
  const xref = len;
  let x = `xref\n0 ${total + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= total; id++) x += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  push(x);
  push(`trailer\n<< /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: "application/pdf" });
}
