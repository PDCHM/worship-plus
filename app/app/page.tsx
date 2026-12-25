"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import * as Sentry from "@sentry/nextjs";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import {
  cacheEnsureUser, clearCache, cacheGetAll, cacheReplace, cacheGetMeta, cacheSetMeta,
  cacheGetContent, cachePutContent, cacheGetIdentity, cacheSetIdentity,
} from "@/lib/offline/cache";
import { useOnlineStatus } from "@/lib/offline/useOnlineStatus";
import OfflineBadge from "@/app/_components/OfflineBadge";
import Avatar from "@/app/_components/Avatar";
import AddSongSheet from "@/app/_components/AddSongSheet";
import PhotoImportModal from "@/app/_components/PhotoImportModal";
import { importSongFromVision } from "@/lib/import/visionSong";
import { reportHasItems, type PoliceReport } from "@/lib/import/chordPolice";
import MultiSongImportModal from "@/app/_components/MultiSongImportModal";
import { backdropDismiss } from "@/lib/backdropDismiss";
import SbpSetlistModal, { type SbpSetlistChoice } from "@/app/_components/SbpSetlistModal";
import HelpModal from "@/app/_components/HelpModal";
import { prepareImageFile, fileToBase64 } from "@/lib/image/prepare";
import SongSearchSheet, { type SongSearchResult } from "@/app/_components/SongSearchSheet";
import UpgradeModal from "@/app/_components/UpgradeModal";
import SupportModal from "@/app/_components/SupportModal";
import { InstallHeaderButton } from "@/app/_components/InstallApp";
import UpdateAppButton from "@/app/_components/UpdateAppButton";
import { touchLastSeen } from "@/lib/lastSeen";
import { isPaidPlan, PLANS, type Plan } from "@/lib/plans";
import { FREE_MODEL } from "@/lib/flags";
import { usePlan } from "@/lib/usePlan";
import ExportModal from "@/app/_components/ExportModal";
import Library from "@/app/_components/Library";
import PasteSongModal from "@/app/_components/PasteSongModal";
import SettingsView from "@/app/_components/SettingsView";
import SongEditor from "@/app/_components/SongEditor";
import ErrorBoundary from "@/app/_components/ErrorBoundary";
import { type SongLink } from "@/app/_components/SongReferences";
import FoldersView, { AddSongsModal, setlistShareUrl, type Folder, type FolderSong, type SetlistEvent } from "@/app/_components/FoldersView";
import SetlistShareSheet, { SetlistTeamPickerSheet } from "@/app/_components/SetlistShareSheet";
import GroupsView, { TeamMembersSheet, type Group, type GroupMember, type GroupSong, type MemberRole } from "@/app/_components/GroupsView";
import { deliverFile, isIOS } from "@/lib/deliverFile";
import { docxChordLine, docxMonoFont } from "@/lib/docxChords";
import PrintLayout from "@/app/_components/PrintLayout";
import SetlistPrintLayout from "@/app/_components/SetlistPrintLayout";
import SetlistExportModal from "@/app/_components/SetlistExportModal";
import PrintPreviewModal from "@/app/_components/PrintPreviewModal";
import { usePrintDiagramInstrument, withPrintInstrument } from "@/lib/diagramInstrument";
import { chordProSetlist, type ChordProExt } from "@/lib/chordPro";
import * as PV from "@/lib/privateVersions";
import { folderTeamIds } from "@/lib/setlistTeams";
import type { SetlistOverride } from "@/lib/privateVersions";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SECTION_COLORS_DARK,
  DEFAULT_SECTION_COLORS_LIGHT,
  DEFAULT_SECTION_STYLES,
  cloneSection,
  containsCjk,
  findNearestWordIndex,
  getSectionColorKey,
  makeNewSong,
  tokenizeWords,
  wordStartOffset,
  mergeSectionStyles,
  parseSongText,
  parseSbp,
  splitMultiSongText,
  songSignature,
  markSongOpened,
  uid,
  type SbpFolder,
  type SectionStyles,
  type EditorPrefs,
  type Settings,
  type Song,
} from "@/lib/song";

// "In setlist folderId, show MY overrideSongId in place of originalSongId."

// A parsed .sbp import paused on the "where does its setlist go?" question.
// Songs are resolved (deduped against the library) but NOT yet added/saved.
type SbpPending = {
  toCreate: Song[];
  resolved: { sbpId: string | null; id: string; title: string; created: boolean }[];
  idMap: Map<string, string>;
  folders: SbpFolder[];
  setOrders: { name: string; ids: string[] }[];
  linkTarget: string | null;
  baseName: string;
};

const dedupeIds = (ids: string[]) => {
  const seen = new Set<string>();
  return ids.filter((id) => (seen.has(id) ? false : (seen.add(id), true)));
};

type View =
  | { kind: "library"; filter: "all" | "favorites" | "recent" }
  // fromTeamId: the setlist was opened from that Team's page, so Back from the
  // setlist (and from a song opened inside it) returns to the Team.
  // returnTo: the song was added via a folder/setlist's "+ Add Songs" — Back (and
  // the unsaved-changes prompt, which follows Back) returns to that folder/setlist.
  | { kind: "editor"; songId: string; setlistId?: string; fromTeamId?: string; returnTo?: { kind: "folders"; subview: string; tab?: "folders" | "setlists"; fromTeamId?: string } }
  | { kind: "settings" }
  // `tab` splits the overview (subview === "all") between the Folders bottom-nav
  // tab (type='folder') and the Setlists tab (type='setlist'); undefined shows both
  // (legacy / cross-navigation). It's carried through subview navigation so Back
  // returns to the originating tab.
  | { kind: "folders"; subview: "all" | string; tab?: "folders" | "setlists"; fromTeamId?: string }
  | { kind: "groups"; teamId?: string; teamTab?: "members" | "setlists" | "songs" };

const SETTINGS_KEY = "wp-settings-v1";
const SETLIST_CHORDS_KEY = "wp-setlist-export-chords-v1";
// Editor prefs + section styles (incl. prefs.chartFont, the single source of
// truth for the chart font shared by Settings and Quick Actions). Cached locally
// — mirroring SETTINGS_KEY — so it hydrates synchronously on reload instead of
// flashing the default while the authoritative DB copy is fetched.
const SECTION_STYLES_KEY = "wp-section-styles-v1";
const LIBRARY_VIEW_KEY = "wp-library-view-v1";

// On-demand loading: startup fetches only these metadata columns for the
// library list — never sections/lines/chords. Full content is loaded per song
// when opened (hydrateSong) so the library scales to 500+ songs without a
// nested-join timeout. rowToSong maps a metadata row to a Song with sections: [].
// Columns that predate every pending migration — the guaranteed-safe floor
// that every fallback bottoms out at.
const SONG_META_BASE = "id, user_id, title, artist, key, bpm, capo, favorite, created_at, updated_at";
// Preferred metadata set. `time_signature` may not exist yet (migration
// pending), so every select using this retries with SONG_META_BASE on a
// missing-column error rather than leaving the library empty.
const SONG_META_COLUMNS = SONG_META_BASE + ", time_signature";
// Drafts are owner-only (never shared to groups/setlists), so only the
// own-songs load pulls is_draft. It falls back to SONG_META_COLUMNS if the
// column hasn't been added to the DB yet (schema migration not applied), so a
// missing column can never empty the library.
const SONG_META_COLUMNS_OWN = SONG_META_COLUMNS + ", is_draft";
// + setlist_scope (private setlist versions). Top tier of the own-songs load;
// falls back to SONG_META_COLUMNS_OWN while that migration is pending, in which
// case no private versions can exist yet.
const SONG_META_COLUMNS_OWN_SCOPED = SONG_META_COLUMNS_OWN + ", setlist_scope";

// A Postgres "column does not exist" (42703) from a not-yet-applied migration,
// as opposed to a real query failure.
const isMissingColumn = (msg?: string | null) => /column|42703/i.test(msg || "");

// Strip filename-invalid characters (/ \ : * ? " < > |); keep case and spaces.
function safeFilename(title: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, " ").trim();
  return cleaned || "Setlist";
}

// Exports go through deliverFile (iOS: share sheet; elsewhere: download).
// Call it synchronously inside the tap — see lib/deliverFile.
const downloadBlob = deliverFile;

type LibraryView = "grid" | "list";

type Profile = {
  id: string;
  email: string | null;
  full_name: string | null;
  avatar_url: string | null;
  section_styles?: unknown;
  plan?: Plan;
  stripe_customer_id?: string | null;
};

// Full profile columns incl. billing; falls back to base if the billing
// migration hasn't been applied yet (so a missing column never blanks the
// profile — see the manual-migration note in AGENTS/memory).
const PROFILE_COLS = "id, email, full_name, avatar_url, section_styles, plan, stripe_customer_id, plan_expires_at, trial_ends_at";
const PROFILE_COLS_BASE = "id, email, full_name, avatar_url, section_styles";

type SongRow = {
  id: string;
  user_id: string;
  title: string;
  artist: string | null;
  key: string;
  bpm: number | null;
  capo: number | null;
  favorite: boolean;
  is_draft?: boolean | null;
  setlist_scope?: string | null;
  // Absent when the migration hasn't run yet, or when a fallback select
  // dropped it — treated as unset (= 4/4).
  time_signature?: string | null;
  created_at: string;
  updated_at: string;
  sections?: Array<{
    id: string;
    label: string;
    position: number;
    lines?: Array<{
      id: string;
      lyric: string;
      position: number;
      chords?: Array<{
        id: string;
        chord_name: string;
        position_px: number;
        word_index?: number | null;
        offset?: number | null;
      }> | null;
    }> | null;
  }> | null;
};

type SectionRow = NonNullable<SongRow["sections"]>[number];

// Maps raw section rows (with nested lines → chords) into the Song.sections
// shape, sorting each level by its stored position. Shared by rowToSong and
// the on-open hydration path so both produce identical content.
function sectionRowsToSections(rows: SectionRow[]): Song["sections"] {
  return rows
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((s) => ({
      id: s.id,
      label: s.label,
      lines: (s.lines ?? [])
        .slice()
        .sort((a, b) => a.position - b.position)
        .map((l) => {
          // CJK lines are re-anchored from position_px, which the schema keeps
          // as the authoritative character column. Chinese/Japanese lyrics used
          // to tokenize as ONE word per line; now every ideograph is its own
          // word, so a stored word_index written under the old rule would point
          // at the wrong character. Re-deriving from the column it was actually
          // saved at keeps those chords exactly where the user put them.
          //
          // Latin lines keep their stored word_index untouched — re-deriving
          // there would round-trip wrong for a chord parked in a word's
          // trailing gap (findNearestWordIndex would snap it to the NEXT word).
          const cjkLine = containsCjk(l.lyric);
          return {
            id: l.id,
            lyric: l.lyric,
            chords: (l.chords ?? [])
              .slice()
              .sort((a, b) => a.position_px - b.position_px)
              .map((c) => {
                if (!cjkLine) {
                  return {
                    id: c.id,
                    pos: c.position_px,
                    chord: c.chord_name,
                    wordIndex: c.word_index ?? null,
                    offset: c.offset ?? 0,
                  };
                }
                const wi = findNearestWordIndex(c.position_px, l.lyric);
                return {
                  id: c.id,
                  pos: c.position_px,
                  chord: c.chord_name,
                  wordIndex: wi,
                  offset: Math.max(0, c.position_px - wordStartOffset(l.lyric, wi)),
                };
              }),
          };
        }),
    }));
}

function rowToSong(row: SongRow): Song {
  const sections = sectionRowsToSections(row.sections ?? []);
  return {
    id: row.id,
    title: row.title,
    artist: row.artist ?? "",
    key: row.key,
    bpm: row.bpm,
    capo: row.capo,
    favorite: !!row.favorite,
    isDraft: !!row.is_draft,
    setlistScope: row.setlist_scope ?? null,
    timeSignature: row.time_signature ?? null,
    sections,
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
    userId: row.user_id,
  };
}

function logErr(label: string, err: { message?: string; details?: string; hint?: string } | null) {
  if (!err) return;
  console.error(label, err.message, err.details, err.hint);
  // Also report to Sentry (no-op unless initialized). Tag with the label so
  // related Supabase errors group sensibly.
  Sentry.captureException(err instanceof Error ? err : new Error(err.message ?? label), {
    tags: { source: "logErr" },
    extra: { label, details: err.details, hint: err.hint },
  });
}

type SaveResult = { ok: true } | { ok: false; message: string };

// ── Offline-tolerant auth ───────────────────────────────────────────────────
// Who is signed in, WITHOUT ever requiring the network to answer.
//
// supabase.auth.getUser() validates the access token against /auth/v1/user — a
// live request. With no WiFi it fails and returns {user: null}, which the boot
// path used to read as "not signed in" and answer with a redirect to /login.
// Google OAuth then needs internet, so a musician on a stage with no signal was
// locked out of a library that was sitting complete in IndexedDB on the device.
//
// The ladder below, cheapest and most local first:
//   1. Offline (or auth unreachable) → never ask the server at all.
//   2. getSession() — reads the session Supabase persisted in its cookie (400-day
//      max-age, so it survives closing the app). No network while the access
//      token is unexpired.
//   3. The cached identity — for an expired access token that cannot be
//      refreshed because there is no network. The cached library still opens;
//      writes will fail until the session refreshes itself when signal returns.
// A redirect to /login is reserved for the one case we're SURE of: the server
// was reachable and said there is no session, or nobody has ever signed in here.
type ResolvedAuth = { user: User | null; offline: boolean };

// An auth failure that means "couldn't reach the server", not "you're signed
// out". supabase-js surfaces these as AuthRetryableFetchError / status 0.
function isAuthNetworkError(err: { name?: string; status?: number; message?: string } | null): boolean {
  if (!err) return false;
  if (err.name === "AuthRetryableFetchError") return true;
  if (err.status === 0 || err.status == null) return true;
  return /fetch|network|timeout|failed to fetch|load failed/i.test(err.message ?? "");
}

// ── Folders / setlists / events / links ─────────────────────────────────────
// One fetch for the folder-related tables, returning parsed rows plus a
// per-table error. Pure (no React state): the caller decides what to apply, so
// a failed request never replaces cached data with an empty list.
type FolderBundle = {
  folders: Folder[]; folderSongs: FolderSong[]; events: SetlistEvent[]; links: SongLink[];
  // setlist_teams exists (multi-team sharing migration applied). False before
  // the migration — every setlist then has at most its one group_id team.
  setlistTeamsReady: boolean;
  errors: { folders: string | null; folderSongs: string | null; events: string | null; links: string | null };
};
async function fetchFolderBundle(supabase: SupabaseClient): Promise<FolderBundle> {
  const msg = (e: { message?: string } | null) => (e ? e.message || "request failed" : null);
  try {
    const [
      { data: folderRows, error: foldersError },
      { data: folderSongRows, error: folderSongsError },
      { data: eventRows, error: eventsError },
      { data: linkRows, error: linksError },
      { data: teamLinkRows, error: teamLinksError },
    ] = await Promise.all([
      supabase.from("folders").select("id, name, type, created_at, date, group_id, user_id").order("created_at"),
      supabase.from("folder_songs").select("id, folder_id, song_id, position").order("position", { ascending: true }),
      supabase.from("setlist_events").select("id, folder_id, label, event_date, event_type").order("event_date", { ascending: true }),
      supabase.from("song_links").select("id, song_id, user_id, url, title, position").order("position", { ascending: true }),
      supabase.from("setlist_teams").select("setlist_id, team_id, created_at").order("created_at", { ascending: true }),
    ]);
    // Teams per setlist, in the order they were linked. Any error (most often:
    // the table doesn't exist yet) → single-team mode on folders.group_id.
    const setlistTeamsReady = !teamLinksError && Array.isArray(teamLinkRows);
    const teamIdsBySetlist = new Map<string, string[]>();
    if (setlistTeamsReady) {
      for (const r of teamLinkRows as { setlist_id: string; team_id: string }[]) {
        const ids = teamIdsBySetlist.get(r.setlist_id) ?? [];
        if (!ids.includes(r.team_id)) ids.push(r.team_id);
        teamIdsBySetlist.set(r.setlist_id, ids);
      }
    }
    return {
      setlistTeamsReady,
      folders: (folderRows ?? []).map((r: { id: string; name: string; type: string | null; created_at: string; date?: string | null; group_id?: string | null; user_id?: string | null }) => ({
        id: r.id,
        name: r.name,
        type: (r.type === "setlist" ? "setlist" : "folder") as "folder" | "setlist",
        createdAt: new Date(r.created_at).getTime(),
        date: r.date ?? undefined,
        groupId: r.group_id ?? null,
        teamIds: setlistTeamsReady
          ? (teamIdsBySetlist.get(r.id) ?? (r.group_id ? [r.group_id] : []))
          : (r.group_id ? [r.group_id] : []),
        ownerId: r.user_id ?? undefined,
      })),
      folderSongs: (folderSongRows ?? []).map((r: { id: string; folder_id: string; song_id: string; position: number | null }) => ({
        id: r.id, folderId: r.folder_id, songId: r.song_id, position: r.position ?? 0,
      })),
      events: (eventRows ?? []).map((r: { id: string; folder_id: string; label: string; event_date: string; event_type: string }) => ({
        id: r.id, folderId: r.folder_id, label: r.label, eventDate: r.event_date,
        eventType: (r.event_type === "rehearsal" ? "rehearsal" : "event") as "rehearsal" | "event",
      })),
      links: (linkRows ?? []).map((r: { id: string; song_id: string; user_id: string | null; url: string; title: string | null; position: number | null }) => ({
        id: r.id, songId: r.song_id, userId: r.user_id ?? null, url: r.url, title: r.title ?? null, position: r.position ?? 0,
      })),
      errors: { folders: msg(foldersError), folderSongs: msg(folderSongsError), events: msg(eventsError), links: msg(linksError) },
    };
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return { folders: [], folderSongs: [], events: [], links: [], setlistTeamsReady: false,
      errors: { folders: m, folderSongs: m, events: m, links: m } };
  }
}

// Resolve to `fallback` if `p` hasn't settled within `ms`. Boot must never wait
// forever on a request (supabase-js auth can stall behind its storage lock or a
// half-dead network; IndexedDB can stall behind a blocked open) — a stalled
// launch left the installed app stuck on the splash.
function withTimeout<T, F>(p: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
  });
}
const TIMED_OUT = Symbol("timed-out");

async function resolveUser(supabase: SupabaseClient): Promise<ResolvedAuth> {
  const online = typeof navigator === "undefined" ? true : navigator.onLine;

  if (online) {
    const res = await withTimeout(supabase.auth.getUser(), 4000, TIMED_OUT);
    if (res !== TIMED_OUT) {
      const { data, error } = res;
      if (data?.user) return { user: data.user, offline: false };
      // A definite "no session" answer from a reachable server → sign-in needed.
      if (!isAuthNetworkError(error)) return { user: null, offline: false };
    }
    // Otherwise the browser claimed to be online but the request never landed
    // (or never answered) — fall through to the local session / cached identity.
  }

  // ── No usable network from here on ──
  const sessionRes = await withTimeout(supabase.auth.getSession(), 2000, TIMED_OUT);
  const sessionUser = sessionRes === TIMED_OUT ? null : sessionRes.data?.session?.user ?? null;
  if (sessionUser) return { user: sessionUser, offline: true };

  const cached = await withTimeout(cacheGetIdentity(), 2000, undefined);
  if (!cached) return { user: null, offline: true };
  // Minimal stand-in built from the cached identity. Only id / email /
  // user_metadata are ever read from this object; it authorises nothing on its
  // own — every server read still goes through the real session and RLS.
  const offlineUser = {
    id: cached.id,
    email: cached.email ?? undefined,
    user_metadata: cached.meta ?? {},
    app_metadata: {},
    aud: "authenticated",
    created_at: "",
  } as unknown as User;
  return { user: offlineUser, offline: true };
}

// Serialize saves per song id. The write does delete-then-reinsert, which is
// not atomic across the section/line/chord inserts — if two saves of the same
// song overlap, one save's `delete from sections` can wipe the other save's
// just-inserted sections before its lines are inserted, causing
// lines_section_id_fkey violations (and previously sections_pkey collisions).
// Chaining same-song saves makes each run start only after the prior finishes.
const saveChain = new Map<string, Promise<unknown>>();

async function saveSongToDb(supabase: SupabaseClient, song: Song, userId: string): Promise<SaveResult> {
  const key = song.id;
  const prior = saveChain.get(key) ?? Promise.resolve();
  // Run after the prior save settles (success or failure).
  const task: Promise<SaveResult> = prior.then(
    () => writeSongToDb(supabase, song, userId),
    () => writeSongToDb(supabase, song, userId),
  );
  saveChain.set(key, task);
  try {
    return await task;
  } finally {
    // Only clear if no newer save was queued after this one.
    if (saveChain.get(key) === task) saveChain.delete(key);
  }
}

async function writeSongToDb(supabase: SupabaseClient, song: Song, userId: string): Promise<SaveResult> {
  const songRow = {
    id: song.id,
    user_id: song.userId ?? userId,
    title: song.title,
    artist: song.artist || null,
    key: song.key,
    bpm: song.bpm,
    capo: song.capo,
    favorite: song.favorite,
    updated_at: new Date(song.updatedAt).toISOString(),
  };
  // Writes omit .select() — returning every inserted row adds latency/payload
  // and isn't needed (errors come back regardless), which was contributing to
  // save timeouts on large songs.
  // Optional columns are peeled off one migration at a time, so a save never
  // hard-fails on a column that hasn't been added yet. Order matters: drop the
  // newest (time_signature) first, then is_draft, then the guaranteed floor.
  const withDraft = { ...songRow, is_draft: song.isDraft ?? false };
  // setlist_scope is sent ONLY when set (creating a private version). An
  // upsert leaves omitted columns untouched, so ordinary saves can never clear
  // it — and never reference the column before its migration exists.
  const withAll = {
    ...withDraft,
    time_signature: song.timeSignature ?? null,
    ...(song.setlistScope ? { setlist_scope: song.setlistScope } : {}),
  };
  let { error: songError } = await supabase.from("songs").upsert(withAll);
  // Never let the column fallbacks below drop setlist_scope: a private version
  // saved without it would silently land in the library. Fail visibly instead.
  if (songError && song.setlistScope) { logErr("save private version failed", songError); return { ok: false, message: songError.message }; }
  if (songError && /time_signature|column|42703/i.test(songError.message || "")) {
    ({ error: songError } = await supabase.from("songs").upsert(withDraft));
  }
  if (songError && /is_draft|column|42703/i.test(songError.message || "")) {
    ({ error: songError } = await supabase.from("songs").upsert(songRow));
  }
  if (songError) { logErr("save song failed", songError); return { ok: false, message: songError.message }; }

  // Build the nested payload (stable in-memory ids, FK references denormalized)
  // for the atomic save RPC. save_song_content replaces the song's
  // sections/lines/chords in ONE transaction, eliminating the slow client-side
  // delete + 3 inserts and the FK race between those separate round trips.
  const payload = song.sections.map((section, sIdx) => ({
    id: section.id,
    label: section.label,
    type: getSectionColorKey(section.label),
    position: sIdx,
    lines: section.lines.map((line, lIdx) => {
      const wordCount = tokenizeWords(line.lyric).length;
      const lineHasWords = wordCount > 0;
      const chords = line.chords.flatMap((chord) => {
        // Persist the word the chord attaches to; resync position_px to that
        // word's char offset for print/export. Drop chords whose word index is
        // past the actual words (chord misalignment).
        const wordIndex = chord.wordIndex ?? findNearestWordIndex(chord.pos, line.lyric);
        if (lineHasWords && wordIndex >= wordCount) return [];
        const offset = chord.offset ?? 0;
        return [{
          id: chord.id,
          line_id: line.id,
          chord_name: chord.chord,
          position_px: lineHasWords ? wordStartOffset(line.lyric, wordIndex) + offset : chord.pos,
          word_index: wordIndex,
          offset,
        }];
      });
      return { id: line.id, section_id: section.id, lyric: line.lyric, position: lIdx, chords };
    }),
  }));

  // Primary path: atomic SECURITY DEFINER RPC. p_sections is a jsonb param, so
  // pass the array object directly — supabase-js serializes it as a JSON array
  // that jsonb_array_elements can iterate. (Do NOT JSON.stringify it: that would
  // arrive as a jsonb *string* scalar and break jsonb_array_elements.)
  const { error: contentError } = await supabase.rpc("save_song_content", {
    p_song_id: song.id,
    p_sections: payload,
  });
  if (contentError) {
    // Fall back to the legacy client-side delete + insert when the RPC isn't
    // deployed yet (schema migration lag). PostgREST reports a missing function
    // as PGRST202 / "Could not find the function … in the schema cache".
    const notFound =
      contentError.code === "PGRST202" ||
      /could not find the function|does not exist|schema cache|not found|404/i.test(
        (contentError.message || "") + " " + (contentError.details || ""),
      );
    if (notFound) {
      console.warn(`[save] save_song_content RPC unavailable — using legacy delete+insert for song=${song.id}`);
      return writeSongContentLegacy(supabase, song.id, payload);
    }
    console.error(`[save] step=save_song_content song=${song.id} FAILED:`, contentError.message, contentError.details, contentError.hint);
    return { ok: false, message: contentError.message };
  }
  return { ok: true };
}

// Legacy save path (pre-RPC): replace a song's content with a client-side delete
// of its sections (lines/chords cascade) followed by flat batch inserts. Used
// only as a fallback when the save_song_content RPC isn't deployed.
async function writeSongContentLegacy(
  supabase: SupabaseClient,
  songId: string,
  payload: Array<{ id: string; label: string; type: string; position: number; lines: Array<{ id: string; section_id: string; lyric: string; position: number; chords: Array<{ id: string; line_id: string; chord_name: string; position_px: number; word_index: number; offset: number }> }> }>,
): Promise<SaveResult> {
  const { error: delError } = await supabase.from("sections").delete().eq("song_id", songId);
  if (delError) { logErr("legacy save: delete sections", delError); return { ok: false, message: delError.message }; }

  const sectionsFlat = payload.map((s) => ({ id: s.id, song_id: songId, label: s.label, type: s.type, position: s.position }));
  if (sectionsFlat.length) {
    const { error } = await supabase.from("sections").insert(sectionsFlat);
    if (error) { logErr("legacy save: insert sections", error); return { ok: false, message: error.message }; }
  }
  const linesFlat = payload.flatMap((s) => s.lines.map((l) => ({ id: l.id, section_id: l.section_id, lyric: l.lyric, position: l.position })));
  if (linesFlat.length) {
    const { error } = await supabase.from("lines").insert(linesFlat);
    if (error) { logErr("legacy save: insert lines", error); return { ok: false, message: error.message }; }
  }
  const chordsFlat = payload.flatMap((s) => s.lines.flatMap((l) => l.chords));
  if (chordsFlat.length) {
    const { error } = await supabase.from("chords").insert(chordsFlat);
    if (error) { logErr("legacy save: insert chords", error); return { ok: false, message: error.message }; }
  }
  return { ok: true };
}

export default function Home() {
  const router = useRouter();
  const supabaseRef = useRef<SupabaseClient | null>(null);
  if (!supabaseRef.current) supabaseRef.current = createClient();
  const supabase = supabaseRef.current;

  // Offline (Phase 2): reactive connectivity for cache mirroring + the badge.
  const online = useOnlineStatus();
  // Offline-readiness: how many of the user's songs have full content cached
  // (cached/total), driving the "Saving for offline… / Offline ready" indicator.
  const [offlineCache, setOfflineCache] = useState<{ cached: number; total: number } | null>(null);
  // Song ids with cached content → per-setlist "available offline" badge.
  const [cachedSongIds, setCachedSongIds] = useState<Set<string>>(new Set());
  // Background content-cache loop machinery (decoupled from `songs` identity so
  // it isn't restarted on every setSongs; reads the latest list via songsRef).
  const songsRef = useRef<Song[]>([]);
  const bgRunningRef = useRef(false);
  const bgRerunRef = useRef(false);

  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [songs, setSongs] = useState<Song[]>([]);
  // The user's LIBRARY: every song except private setlist versions (those
  // carry setlistScope and live only inside their setlist). Use this — not
  // `songs` — anywhere that means "my library": library views, counts,
  // search, import dedupe, pickers.
  const librarySongs = useMemo(() => songs.filter((s) => !s.setlistScope), [songs]);
  const [songsLoaded, setSongsLoaded] = useState(false);
  // Launch splash: held over the app until the first library query resolves
  // (capped so a hung request can't trap it), then faded out over ~200ms.
  // (getSession queues behind a hung getUser on supabase-js's storage lock, so
  // resolveUser's worst case is the sum of its timeouts: ~8s.)
  const [splash, setSplash] = useState<"on" | "fading" | "off">("on");
  // Boot failsafes. bootError: start-up threw. bootStalled: auth still hasn't
  // finished after BOOT_FAILSAFE_MS (every auth await is time-boxed, so this is
  // a last line of defence). libraryStalled: the splash timed out before the
  // first library query resolved — the library shows a retry instead of an
  // endless "Loading library…".
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootStalled, setBootStalled] = useState(false);
  const [libraryStalled, setLibraryStalled] = useState(false);
  // `appMounted` = auth done and user known; the 8s library timer only starts
  // then. While auth is still running the
  // splash is held by the auth-phase return, bounded by resolveUser's timeouts
  // and the 15s boot failsafe — starting the 8s timer at page mount let it fire
  // mid-auth and drop the launch colours under a still-visible splash (white).
  const [appMounted, setAppMounted] = useState(false);
  useEffect(() => {
    if (splash !== "on" || !appMounted) return;
    // Small delay once loaded so the song list has painted under the splash.
    // The 8s cap always fires (a failed / hung query must never trap the user).
    const t = setTimeout(() => {
      if (!songsLoaded) setLibraryStalled(true);
      setSplash("fading");
    }, songsLoaded ? 60 : 8000);
    return () => clearTimeout(t);
  }, [songsLoaded, splash, appMounted]);
  useEffect(() => {
    if (splash !== "fading") return;
    const t = setTimeout(() => {
      setSplash("off");
      document.documentElement.classList.remove("wp-launch");
      // Back to the in-app brand purple status bar (see themeScript in layout.tsx).
      document.getElementById("wp-launch-theme")?.remove();
    }, 220);
    return () => clearTimeout(t);
  }, [splash]);
  // Last-resort boot failsafe: if auth still hasn't finished after 15s, swap the
  // splash for a retry screen. (Every auth await is time-boxed well under this.)
  useEffect(() => {
    if (authChecked) return;
    const t = setTimeout(() => setBootStalled(true), 15000);
    return () => clearTimeout(t);
  }, [authChecked]);
  // Leaving /app (e.g. signed-out redirect) must not keep the launch colours.
  useEffect(() => () => {
    document.documentElement.classList.remove("wp-launch");
    document.getElementById("wp-launch-theme")?.remove();
  }, []);
  // True once the team-shared songs load has SUCCEEDED. Lets the setlist view
  // tell "song hidden (owner's draft)" apart from "still loading / failed".
  const [sharedSongsReady, setSharedSongsReady] = useState(false);
  // True once the folders/folder_songs/setlist_events have loaded FROM THE
  // NETWORK — gates the offline-cache mirror so a transient pre-load empty state
  // can never overwrite a populated cache.
  const [foldersLoaded, setFoldersLoaded] = useState(false);
  // Set when the folders/setlists request fails. The cached folders stay on
  // screen (never replaced with an empty list); Folders/Setlists show a
  // "Couldn't refresh — Retry" notice instead of "No folders yet".
  const [foldersLoadError, setFoldersLoadError] = useState<string | null>(null);
  const [foldersRetrying, setFoldersRetrying] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folderSongs, setFolderSongs] = useState<FolderSong[]>([]);
  // Private setlist versions: this user's "in setlist F, show my version V in
  // place of song O" rows (RLS returns only the caller's own).
  // `privateVersionsReady` = the migration exists (table readable), which also
  // guarantees songs.setlist_scope — the feature's UI is hidden until then.
  const [overrides, setOverrides] = useState<SetlistOverride[]>([]);
  const [privateVersionsReady, setPrivateVersionsReady] = useState(false);
  // The presenter toggle's column exists (migration 20261004…); toggle hidden until then.
  const [presenterToggleReady, setPresenterToggleReady] = useState(false);
  const [deleteVersionsPrompt, setDeleteVersionsPrompt] = useState<{ folderId: string; name: string; versions: Song[] } | null>(null);
  const [setlistEvents, setSetlistEvents] = useState<SetlistEvent[]>([]);
  const [songLinks, setSongLinks] = useState<SongLink[]>([]);
  const [songLinksLoaded, setSongLinksLoaded] = useState(false);
  // Setlist export modal target (folder id) + the hydrated songs queued for a
  // whole-setlist print run.
  const [exportSetlistId, setExportSetlistId] = useState<string | null>(null);
  // Setlist "Share" sheet (preview link / .worship copy / share with teams).
  const [shareSetlistId, setShareSetlistId] = useState<string | null>(null);
  // Multi-team picker opened from the setlist's team chip / row menu.
  const [teamPickerSetlistId, setTeamPickerSetlistId] = useState<string | null>(null);
  // public.setlist_teams exists → a setlist can be shared with several teams.
  const [setlistTeamsReady, setSetlistTeamsReady] = useState(false);
  // Whole-setlist print. The charts are loaded and mounted (hidden) as soon as
  // the Export sheet opens, so the Print tap can call window.print()
  // SYNCHRONOUSLY — iOS Safari / WebKit silently drops print() that runs after
  // an await or a timer (outside the tap's user gesture).
  const [printSongs, setPrintSongs] = useState<Song[] | null>(null);
  const [printSongsFor, setPrintSongsFor] = useState<string | null>(null);
  // The open setlist whose charts failed to load (offline / network error):
  // its print rows offer a retry instead of staying on "Preparing…".
  const [printLoadFailed, setPrintLoadFailed] = useState<string | null>(null);
  const [printLoadTry, setPrintLoadTry] = useState(0);
  // iOS only: the setlist's .docx, built when the Export sheet opens so the
  // Word tap can hand it to the share sheet synchronously.
  const [stagedWord, setStagedWord] = useState<{ folderId: string; blob: Blob } | null>(null);
  // Setlist print preview (Export sheet → Print / Save PDF): every song of the
  // setlist, each on its own page. On iPhone its Print builds a PDF for the
  // share sheet; on Android / desktop it opens the print dialog.
  const [setlistPreview, setSetlistPreview] = useState<{ name: string; songs: Song[] } | null>(null);
  // Setlist print preview's Chords toggle (default on, remembered): whether the
  // printed / PDF charts include chords. Word always includes chords.
  const [setlistChords, setSetlistChordsState] = useState<boolean>(() => {
    try { return typeof window === "undefined" || localStorage.getItem(SETLIST_CHORDS_KEY) !== "0"; } catch { return true; }
  });
  const setSetlistChords = (on: boolean) => {
    setSetlistChordsState(on);
    try { localStorage.setItem(SETLIST_CHORDS_KEY, on ? "1" : "0"); } catch { /* storage unavailable */ }
  };
  const printTitleRef = useRef<string>("Setlist");
  // Android / desktop setlist print: the original flow — load the songs on tap,
  // mount them, then print (the effect below). Kept separate from the iOS
  // staging above so non-iOS print behaves exactly as it did before.
  const [deferredPrintSongs, setDeferredPrintSongs] = useState<Song[] | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupMembers, setGroupMembers] = useState<GroupMember[]>([]);
  // Team whose members sheet is open over the current screen (setlist → team
  // shortcut). Not part of `view`, so it never changes the page underneath.
  const [teamSheetId, setTeamSheetId] = useState<string | null>(null);
  const closeTeamSheet = useCallback(() => setTeamSheetId(null), []);
  const [groupSongs, setGroupSongs] = useState<GroupSong[]>([]);
  const [groupsLoaded, setGroupsLoaded] = useState(false);
  const [sectionStyles, setSectionStyles] = useState<SectionStyles>(DEFAULT_SECTION_STYLES);
  // Print / PDF: this device's Guitar / Keyboard diagram choice (set in the
  // print previews) applied over the profile's diagram instrument.
  const printDiagramInstrument = usePrintDiagramInstrument();
  const printSectionStyles = useMemo(() => withPrintInstrument(sectionStyles, printDiagramInstrument), [sectionStyles, printDiagramInstrument]);
  // Set once the user changes section styles (e.g. the chart font) this session,
  // so the async startup profile fetch can't land late and clobber their choice
  // back to the value the DB held at app-start.
  const sectionStylesTouched = useRef(false);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [view, setView] = useState<View>(() => {
    if (typeof window === "undefined") return { kind: "library", filter: "all" };
    try {
      const saved = localStorage.getItem("wp-view");
      if (saved) {
        const v = JSON.parse(saved);
        if (v.kind && v.kind !== "editor") return v;
      }
    } catch {}
    return { kind: "library", filter: "all" };
  });
  const [loaded, setLoaded] = useState(false);
  const [toast, setToast] = useState<{ message: string; action?: { label: string; onClick: () => void } } | null>(null);
  const [isDark, setIsDark] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  // Paste modal opened from "AI Chords": after the lyrics-only song is created,
  // auto-open the Generate Chords sheet on it (tracked by id).
  const [pasteAiIntent, setPasteAiIntent] = useState(false);
  const [aiGenerateSongId, setAiGenerateSongId] = useState<string | null>(null);
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  // When the Add-Song flow is launched from a folder/setlist's "+ Add Songs",
  // this holds that target's id. Any song created/imported/searched while it's
  // set is auto-linked to that folder once it saves. Set only by the folder
  // opener; every other opener (library tabs, sidebar, editor) resets it to null.
  const [addTargetFolderId, setAddTargetFolderId] = useState<string | null>(null);
  // "Choose from library" picker launched from the folder Add-Song sheet.
  const [libraryPickerFolderId, setLibraryPickerFolderId] = useState<string | null>(null);
  // Build New saves later (in the editor), not immediately — so we can't link on
  // creation. Record songId → target folder and link once saveSong succeeds.
  const pendingFolderLinkRef = useRef<Map<string, string>>(new Map());
  const [searchOpen, setSearchOpen] = useState(false);
  const [upgradeModal, setUpgradeModal] = useState<{ reason?: string } | null>(null);
  // Effective plan = own plan widened by any paid team the user has joined
  // (invited musicians ride the owner's plan). Computed by the effective_plan()
  // RPC; falls back to the user's own profile.plan if that RPC isn't deployed
  // yet (migrations are applied manually — see AGENTS.md). All feature gating
  // reads `gate`, never profiles.plan directly.
  const [effectivePlan, setEffectivePlan] = useState<Plan>("free");
  const gate = usePlan(effectivePlan);

  // Resolve the effective plan once we know the user. The RPC accounts for team
  // membership; if it's missing (not yet migrated) or errors, we degrade to the
  // user's own plan so gating still works — musicians just won't ride the
  // owner's plan until the migration is applied.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void (async () => {
      const { data, error } = await supabase.rpc("effective_plan");
      if (cancelled) return;
      if (!error && typeof data === "string") setEffectivePlan(data as Plan);
      else setEffectivePlan((profile?.plan as Plan) ?? "free");
    })();
    return () => { cancelled = true; };
  }, [supabase, user, profile?.plan]);
  const [exportOpen, setExportOpen] = useState(false);
  // Single-song print preview opened from the Export sheet's Print / Save PDF.
  const [songPrintPreview, setSongPrintPreview] = useState(false);
  // Sidebar follows the iPadOS pattern (Mail / Notes / Files):
  //  • < 1024px (phone + portrait tablet): `sidebarOpen` — the panel slides OVER
  //    the content with a scrim; closes on selection / scrim / ☰.
  //  • ≥ 1024px (landscape tablet + desktop): `navCollapsed` — an in-flow column
  //    that pushes the content; ☰ removes it and the content fills the width.
  // The user's choice is persisted per width class (tablet / wide); the phone
  // overlay always starts closed.
  const [sidebarOpen, setSidebarOpen] = useState(() => loadSidebarPref().tablet && widthClass() === "tablet");
  // Auto-collapsed when a song is opened in read-only performance mode so the
  // chart plays full-width; restored to the prior value on leaving.
  const [navCollapsed, setNavCollapsed] = useState(() => loadSidebarPref().wideCollapsed);
  const toggleSidebar = () => {
    if (widthClass() === "wide") {
      setNavCollapsed((c) => { saveSidebarPref({ wideCollapsed: !c }); return !c; });
    } else {
      setSidebarOpen((o) => { if (widthClass() === "tablet") saveSidebarPref({ tablet: !o }); return !o; });
    }
  };
  // Rotating / resizing across a width class re-applies that class's saved
  // choice: into portrait tablet → its last overlay state; into phone → closed.
  useEffect(() => {
    const mqs = [window.matchMedia("(min-width: 768px)"), window.matchMedia("(min-width: 1024px)")];
    const onChange = () => {
      const wc = widthClass();
      if (wc === "phone") setSidebarOpen(false);
      else if (wc === "tablet") setSidebarOpen(loadSidebarPref().tablet);
    };
    mqs.forEach((m) => m.addEventListener("change", onChange));
    return () => mqs.forEach((m) => m.removeEventListener("change", onChange));
  }, []);
  const closeOverlaySidebar = () => {
    setSidebarOpen(false);
    if (widthClass() === "tablet") saveSidebarPref({ tablet: false });
  };
  // The active editor's read-only (performance/view) state, reported up by SongEditor.
  const [editorReadOnly, setEditorReadOnly] = useState(false);
  const [editorMarkup, setEditorMarkup] = useState(false);
  // Fullscreen present mode is lifted here (not owned by SongEditor). Crossing to
  // another setlist song must NOT tear down the present overlay / real-fullscreen
  // session, so during present mode we PIN the editor's React key to the song it
  // was entered on (presentKeyRef): subsequent song changes then swap the `song`
  // prop IN PLACE on the same mounted instance instead of remounting.
  const [presentActive, setPresentActive] = useState(false);
  const presentKeyRef = useRef<string | null>(null);
  const handlePresentChange = (p: boolean) => {
    if (p) {
      if (presentKeyRef.current == null && view.kind === "editor") presentKeyRef.current = view.songId;
      // Entering presenter on a setlist slot I've ticked "Play my version":
      // swap to my version in place (the pinned key keeps the session alive,
      // exactly like presenter crossing to the next setlist song).
      if (view.kind === "editor" && view.setlistId) {
        const target = presenterSongId(view.setlistId, view.songId);
        if (target !== view.songId) setView({ ...view, songId: target });
      }
    } else {
      presentKeyRef.current = null;
    }
    setPresentActive(p);
  };
  // Auto-collapse the nav ONLY on entering performance mode, and restore the
  // prior state on leaving — so we never fight a user who re-opens the nav while
  // playing. wasInPerfRef tracks the edge; navBeforePerfRef remembers the state.
  const wasInPerfRef = useRef(false);
  const navBeforePerfRef = useRef(false);
  const inPerformanceMode = view.kind === "editor" && editorReadOnly;
  useEffect(() => {
    if (inPerformanceMode && !wasInPerfRef.current) {
      navBeforePerfRef.current = navCollapsed;
      setNavCollapsed(true);
      wasInPerfRef.current = true;
    } else if (!inPerformanceMode && wasInPerfRef.current) {
      setNavCollapsed(navBeforePerfRef.current);
      wasInPerfRef.current = false;
    }
    // Only react to mode transitions; navCollapsed is read intentionally fresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inPerformanceMode]);
  // Clear the reported read-only flag when no song is open, so a stale value
  // can't momentarily trip performance mode when the next editor view mounts.
  useEffect(() => {
    if (view.kind !== "editor") { setEditorReadOnly(false); setEditorMarkup(false); setPresentActive(false); presentKeyRef.current = null; }
  }, [view.kind]);
  const [libraryView, setLibraryView] = useState<LibraryView>("grid");
  const [dirtyIds, setDirtyIds] = useState<Set<string>>(new Set());
  const lastSavedRef = useRef<Map<string, Song>>(new Map());
  const newSongIdsRef = useRef<Set<string>>(new Set());
  // Songs whose full content (sections/lines/chords) is already in memory —
  // either fetched on open, created locally, or restored from a backup. Used
  // to make reopening instant and to avoid clobbering unsaved local content.
  const hydratedIdsRef = useRef<Set<string>>(new Set());
  const [hydratingId, setHydratingId] = useState<string | null>(null);
  const [unsavedModal, setUnsavedModal] = useState<{ pendingView: View } | null>(null);
  // "Save as…" title prompt launched from the unsaved-changes modal; after
  // saving the copy we navigate to `after` (where the user was headed).
  const [saveAsPrompt, setSaveAsPrompt] = useState<{ song: Song; title: string; after: View } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Import-from-photo (Claude vision). Separate hidden input (images only) + a
  // busy flag for the full-screen "reading photo" overlay.
  const [photoModalOpen, setPhotoModalOpen] = useState(false);
  // .sbp import waiting on "where should its setlist go?" (SbpSetlistModal).
  // Nothing from the file is saved until the user answers.
  const [sbpChoices, setSbpChoices] = useState<SbpPending[]>([]);
  const sbpChoice = sbpChoices[0] ?? null;
  // Multi-song files (a songbook PDF) awaiting review before save. A queue so a
  // batch import of several such files reviews them one at a time.
  const [pendingSplits, setPendingSplits] = useState<
    { fileName: string; songs: Song[]; wholeText: string; linkTarget: string | null }[]
  >([]);
  // Help / icon legend — display only, opened from the user menu.
  const [helpOpen, setHelpOpen] = useState(false);
  const [importingPhoto, setImportingPhoto] = useState(false);
  // Inline message in the photo-import sheet (rate limit, unreadable chart,
  // sign-in). Toasts sit behind the sheet (z-50 vs z-60), so while the sheet is
  // open its errors go here; with the sheet closed they stay toasts.
  const [photoImportNotice, setPhotoImportNotice] = useState<string | null>(null);
  const photoModalOpenRef = useRef(false);
  useEffect(() => { photoModalOpenRef.current = photoModalOpen; }, [photoModalOpen]);
  const [importCount, setImportCount] = useState(1); // #pages, for the overlay text

  const isFirstRender = useRef(true);
  useEffect(() => {
    if (isFirstRender.current) { isFirstRender.current = false; return; }
    if (view.kind !== "editor") {
      localStorage.setItem("wp-view", JSON.stringify(view));
    }
  }, [view]);

  // First-run landing: a brand-new / empty account should open on SONGS (the
  // welcoming "add your first song" empty state), NOT a stale restored tab. The
  // initial view restores the last-viewed screen from `wp-view`, so a user who
  // ever tapped Teams/Folders lands back there — which for an empty library is a
  // blank, discouraging screen. Once songs have loaded, if the library is empty
  // and we landed on the Teams or Folders tab, nudge to Songs. One-shot (a ref
  // guard) so it only affects the initial landing, never later navigation.
  const didFirstLandingRef = useRef(false);
  useEffect(() => {
    if (!songsLoaded || didFirstLandingRef.current) return;
    didFirstLandingRef.current = true;
    if (songs.length === 0 && (view.kind === "groups" || view.kind === "folders")) {
      setView({ kind: "library", filter: "all" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songsLoaded]);

  // Mobile edge-swipe to open / swipe-left to close the nav. Decision is made at
  // touchend (passive listeners, no preventDefault) so normal scrolling is never
  // disturbed. Desktop (≥768px) keeps the nav permanently open, so it's ignored.
  useEffect(() => {
    let startX = 0, startY = 0, tracking = false;
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      startX = t.clientX; startY = t.clientY; tracking = true;
    };
    const onEnd = (e: TouchEvent) => {
      if (!tracking) return;
      tracking = false;
      if (window.innerWidth >= 768) return;
      const t = e.changedTouches[0];
      if (!t) return;
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;
      if (Math.abs(dx) < 60 || Math.abs(dx) <= Math.abs(dy)) return; // not a horizontal swipe
      if (dx > 0 && startX < 28 && !sidebarOpen) setSidebarOpen(true);   // edge → open
      else if (dx < 0 && sidebarOpen) setSidebarOpen(false);             // left → close
    };
    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchend", onEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchend", onEnd);
    };
  }, [sidebarOpen]);

  // Reflect the Stripe Checkout return. The plan itself is written ONLY by the
  // Stripe webhook (service role) — users can no longer change profiles.plan /
  // stripe_customer_id (security hardening #2), so nothing from the URL is
  // trusted here. We just re-read the profile so a webhook update that already
  // landed shows up, and say thanks.
  useEffect(() => {
    if (!user) return;
    const params = new URLSearchParams(window.location.search);
    const sub = params.get("subscription");
    if (!sub) return;
    if (sub === "success") {
      const planParam = params.get("plan");
      if (planParam && isPaidPlan(planParam)) {
        const plan = planParam as Plan;
        void (async () => {
          let { data: fresh, error: readErr } = await supabase
            .from("profiles").select(PROFILE_COLS).eq("id", user.id).maybeSingle();
          if (readErr && /plan|stripe_customer_id|trial_ends_at|plan_expires_at|column|42703/i.test(readErr.message || "")) {
            ({ data: fresh } = await supabase.from("profiles").select(PROFILE_COLS_BASE).eq("id", user.id).maybeSingle());
          }
          const freshRow = fresh as Profile | null;
          if (freshRow) setProfile((prev) => ({ ...(prev ?? freshRow), ...freshRow }));
          showToast(`Thanks! Your Worship+ ${PLANS[plan].name} plan will be active in a moment.`);
        })();
      } else {
        showToast("Subscription started — welcome aboard!");
      }
    } else if (sub === "cancelled") {
      showToast("Checkout cancelled — no changes made.");
    }
    const url = new URL(window.location.href);
    url.searchParams.delete("subscription");
    url.searchParams.delete("plan");
    url.searchParams.delete("session_id");
    window.history.replaceState({}, "", url.toString());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // /app?setlist=<id> — "Open in Worship+" on the shared setlist page. Once
  // the setlists have loaded, open that setlist (RLS already decided whether
  // this user can see it), then drop the param so a refresh doesn't repeat it.
  const openedSetlistParamRef = useRef(false);
  useEffect(() => {
    if (!user || !foldersLoaded || openedSetlistParamRef.current) return;
    const id = new URLSearchParams(window.location.search).get("setlist");
    if (!id) return;
    openedSetlistParamRef.current = true;
    const url = new URL(window.location.href);
    url.searchParams.delete("setlist");
    window.history.replaceState({}, "", url.toString());
    if (folders.some((f) => f.id === id && f.type === "setlist")) setView({ kind: "folders", subview: id, tab: "setlists" });
    else showToast("That setlist isn't shared with you");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, foldersLoaded, folders]);

  // Resume a paid-plan checkout that began on the landing page before login.
  // The plan is carried through auth as /app?plan=<paid>; on arrival we start
  // Stripe Checkout immediately instead of stranding the user on /app.
  const resumedCheckoutRef = useRef(false);
  useEffect(() => {
    if (!user || resumedCheckoutRef.current) return;
    const params = new URLSearchParams(window.location.search);
    // The Stripe return (?subscription=...) is handled by the effect above.
    if (params.get("subscription")) return;
    const planParam = params.get("plan");
    // Free model: never auto-start a paid checkout (e.g. an old /login?plan= link).
    if (FREE_MODEL) return;
    if (!planParam || !isPaidPlan(planParam)) return;
    const plan = planParam as Plan;
    resumedCheckoutRef.current = true;

    // Strip the param so a refresh / back-navigation won't re-trigger checkout.
    const url = new URL(window.location.href);
    url.searchParams.delete("plan");
    window.history.replaceState({}, "", url.toString());

    void (async () => {
      try {
        const res = await fetch("/api/stripe/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ plan, userId: user.id, userEmail: user.email ?? profile?.email ?? undefined }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || typeof data?.url !== "string") {
          showToast(typeof data?.error === "string" ? data.error : "Could not start checkout. Try again.");
          return;
        }
        // Full-page navigation to Stripe-hosted checkout (anchor click avoids
        // directly assigning window.location).
        const a = document.createElement("a");
        a.href = data.url;
        document.body.appendChild(a);
        a.click();
        a.remove();
      } catch {
        showToast("Could not start checkout. Check your connection.");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // Apply a fetched folders bundle. Each part only replaces state when ITS
  // request succeeded, so a failed/flaky request keeps the cached data instead
  // of wiping it to an empty list.
  const applyFolderBundle = (r: FolderBundle) => {
    if (r.errors.folders) {
      console.error("load folders failed", r.errors.folders);
      setFoldersLoadError(r.errors.folders);
    } else {
      setFolders(r.folders);
      setFoldersLoadError(null);
    }
    if (r.errors.folderSongs) {
      console.error("load folder_songs failed", r.errors.folderSongs);
      setFoldersLoadError((e) => e ?? r.errors.folderSongs);
    } else {
      setFolderSongs(r.folderSongs);
    }
    if (r.errors.events) console.error("load setlist_events failed", r.errors.events);
    else setSetlistEvents(r.events);
    if (r.errors.links) console.error("load song_links failed", r.errors.links);
    else setSongLinks(r.links);
    setSongLinksLoaded(true);
    if (!r.errors.folders) setSetlistTeamsReady(r.setlistTeamsReady);
    // Mirror to the offline cache only after a clean load of folders + songs.
    if (!r.errors.folders && !r.errors.folderSongs) setFoldersLoaded(true);
  };
  const retryLoadFolders = async () => {
    if (foldersRetrying) return;
    setFoldersRetrying(true);
    try {
      applyFolderBundle(await fetchFolderBundle(supabase));
    } finally {
      setFoldersRetrying(false);
    }
  };

  // Load user, profile, songs, folders from Supabase.
  useEffect(() => {
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("error")) {
        url.searchParams.delete("error");
        url.searchParams.delete("error_code");
        url.searchParams.delete("error_description");
        window.history.replaceState({}, "", url.toString());
      }
    }
    let cancelled = false;
    const aborts: AbortController[] = [];
    (async () => {
      try {
        const { user: u, offline: authOffline } = await resolveUser(supabase);
        if (cancelled) return;
        if (!u) {
          setAuthChecked(true);
          router.replace("/login");
          return;
        }
        setUser(u);
        setAuthChecked(true);
        setAppMounted(true);
        // Refresh the offline identity on every successful ONLINE boot, so the
        // no-network path always has a current answer to "who is signed in".
        if (!authOffline) void cacheSetIdentity(u.id, u.email ?? null, u.user_metadata ?? {});
        // "Last active" for the admin dashboard: at most once an hour (also
        // throttled server-side). Fire-and-forget; never blocks or errors.
        if (!authOffline) touchLastSeen(supabase, u.id);

        // ── Offline cache seed (Phase 2) ──────────────────────────────────
        // Hydrate state from IndexedDB FIRST, so the library paints instantly
        // and works with no network. cacheEnsureUser() wipes the cache if it
        // belonged to a different account (privacy on shared devices) before any
        // cached row is read. When offline we stop here and rely on the cache;
        // when online the network loads below overwrite state (and the mirror
        // effects refresh the cache).
        // Bounded: a stalled IndexedDB must not hold up the network load below.
        // If the account check can't complete, the cache is NOT read (privacy).
        const cacheOk = await withTimeout(cacheEnsureUser(u.id).then(() => true), 3000, false);
        if (cancelled) return;
        const seed = !cacheOk ? null : await withTimeout(Promise.all([
          cacheGetAll<Song>("songs"),
          cacheGetAll<Folder>("folders"),
          cacheGetAll<FolderSong>("folderSongs"),
          cacheGetAll<SetlistEvent>("setlistEvents"),
          cacheGetAll<SongLink>("songLinks"),
          cacheGetAll<Group>("groups"),
          cacheGetAll<GroupMember>("groupMembers"),
          cacheGetAll<GroupSong>("groupSongs"),
          cacheGetMeta<Profile>("profile"),
          cacheGetMeta<SectionStyles>("sectionStyles"),
        ]), 3000, null);
        if (cancelled) return;
        const [cSongs, cFolders, cFolderSongs, cEvents, cLinks, cGroups, cMembers, cGroupSongs, cProfile, cStyles] =
          seed ?? [[], [], [], [], [], [], [], [], undefined, undefined];
        if (cSongs.length) { setSongs(cSongs); for (const s of cSongs) lastSavedRef.current.set(s.id, s); }
        if (cFolders.length) setFolders(cFolders);
        if (cFolderSongs.length) setFolderSongs(cFolderSongs);
        if (cEvents.length) setSetlistEvents(cEvents);
        if (cLinks.length) setSongLinks(cLinks);
        if (cGroups.length) setGroups(cGroups);
        if (cMembers.length) setGroupMembers(cMembers);
        if (cGroupSongs.length) setGroupSongs(cGroupSongs);
        if (cProfile) setProfile(cProfile);
        if (cStyles && !sectionStylesTouched.current) setSectionStyles(cStyles);
        if (!navigator.onLine || authOffline) {
          // Offline: the seed above is all we have. Mark loaders done so the UI
          // renders the cached library instead of a perpetual spinner.
          // authOffline covers the case navigator.onLine lies about (venue WiFi
          // that associates but routes nowhere): auth couldn't be reached, so
          // the data reads behind it would only hang too.
          setSongsLoaded(true);
          setGroupsLoaded(true);
          return;
        }

        void (async () => {
          let { data: profileRow, error: profErr } = await supabase
            .from("profiles").select(PROFILE_COLS).eq("id", u.id).maybeSingle();
          // Billing columns not migrated yet → retry with the base columns.
          if (profErr && /plan|stripe_customer_id|trial_ends_at|plan_expires_at|column|42703/i.test(profErr.message || "")) {
            ({ data: profileRow } = await supabase.from("profiles").select(PROFILE_COLS_BASE).eq("id", u.id).maybeSingle());
          }
          if (cancelled) return;
          if (profileRow) {
            const p = profileRow as Profile;
            const withPlan = { ...p, plan: (p.plan as Plan | undefined) ?? "free" };
            setProfile(withPlan);
            void cacheSetMeta("profile", withPlan); // offline copy
            // Authoritative cross-device copy — but don't overwrite a change the
            // user already made this session while this fetch was in flight.
            if (!sectionStylesTouched.current) setSectionStyles(mergeSectionStyles(p.section_styles));
          } else {
            setProfile({
              id: u.id,
              email: u.email ?? null,
              full_name: (u.user_metadata?.full_name as string | undefined) ?? (u.user_metadata?.name as string | undefined) ?? null,
              avatar_url: (u.user_metadata?.avatar_url as string | undefined) ?? null,
              plan: "free",
            });
          }
        })();

        // Metadata-only startup. Two phases so the heavier shared-song RLS
        // path (group_songs + setlist folder_songs) doesn't block the library
        // on first paint. Each phase has its own AbortController with a 15s
        // timeout — if shared songs hang, owned songs still load. Neither phase
        // selects sections/lines/chords; full content is loaded per song on open.
        const restoreBackups = (batch: Song[]) => {
          for (const song of batch) {
            lastSavedRef.current.set(song.id, song);
            try {
              const raw = localStorage.getItem("wp-backup-" + song.id);
              if (raw) {
                const bs = JSON.parse(raw) as Song;
                if (bs.updatedAt > song.updatedAt) {
                  // Backup holds the full unsaved song — treat as hydrated so
                  // opening it doesn't overwrite the local edits with DB content.
                  hydratedIdsRef.current.add(song.id);
                  setSongs(prev => prev.map(s => s.id === song.id ? bs : s));
                  setDirtyIds(prev => new Set(prev).add(song.id));
                }
              }
            } catch {}
          }
        };

        // Phase 1: own songs. Fast path — songs_owner_all RLS matches via
        // the songs_user_id_idx index. Library renders as soon as this returns.
        const ownAbort = new AbortController();
        const ownTimeoutId = setTimeout(() => ownAbort.abort(), 15000);
        // Column tiers, richest first. Each step drops exactly ONE pending
        // migration's column, so a missing `time_signature` no longer costs us
        // `is_draft` too (which would silently un-draft every draft).
        const OWN_TIERS = [SONG_META_COLUMNS_OWN_SCOPED, SONG_META_COLUMNS_OWN, SONG_META_COLUMNS, SONG_META_BASE];
        const loadOwnSongs = (tier: number) => {
          void supabase
            .from("songs")
            .select(OWN_TIERS[tier])
            .eq("user_id", u.id)
            .order("created_at", { ascending: false })
            .abortSignal(ownAbort.signal)
            .then(
              ({ data: songRows, error: songsError }) => {
                if (cancelled) return;
                if (songsError) {
                  // A column may not exist yet (schema migration not applied).
                  // Step down one tier at a time so the library still loads.
                  if (tier + 1 < OWN_TIERS.length && isMissingColumn(songsError.message)) {
                    console.warn(`own songs: column missing, retrying at tier ${tier + 1} —`, songsError.message);
                    loadOwnSongs(tier + 1);
                    return;
                  }
                  clearTimeout(ownTimeoutId);
                  console.error("load own songs failed", songsError.message);
                  showToast("Songs error: " + songsError.message);
                  setSongsLoaded(true);
                  return;
                }
                clearTimeout(ownTimeoutId);
                const own = (songRows ?? []).map((r) => rowToSong(r as unknown as SongRow));
                setSongs(own);
                setSongsLoaded(true);
                restoreBackups(own);
              },
              (err: unknown) => {
                clearTimeout(ownTimeoutId);
                if (cancelled) return;
                const e = err as { message?: string; name?: string };
                const msg = e?.message ?? String(err);
                console.error("load own songs aborted/failed", msg);
                if (e?.name !== "AbortError") showToast("Songs unavailable: " + msg);
                setSongsLoaded(true);
              },
            );
        };
        loadOwnSongs(0);

        // Phase 2: shared songs (owned by other users, visible via group_songs
        // or shared setlist). This hits the heavier RLS path; if it times out
        // setlist rows referencing shared songs will appear empty until reload.
        const sharedAbort = new AbortController();
        const sharedTimeoutId = setTimeout(() => sharedAbort.abort(), 15000);
        const loadSharedSongs = (cols: string, isFallback: boolean) => {
        void supabase
          .from("songs")
          .select(cols)
          .neq("user_id", u.id)
          .order("created_at", { ascending: false })
          .abortSignal(sharedAbort.signal)
          .then(
            ({ data: songRows, error: songsError }) => {
              clearTimeout(sharedTimeoutId);
              if (cancelled) return;
              if (songsError) {
                // time_signature may not exist yet — retry on the safe floor
                // so shared songs don't silently vanish from the library.
                if (!isFallback && isMissingColumn(songsError.message)) {
                  console.warn("shared songs: column missing, retrying without time_signature —", songsError.message);
                  loadSharedSongs(SONG_META_BASE, true);
                  return;
                }
                console.error("load shared songs failed", songsError.message);
                return;
              }
              // `as unknown as` because the column list is now a variable, so
              // PostgREST can't infer the row shape (same as the own-songs load).
              const shared = (songRows ?? []).map((r) => rowToSong(r as unknown as SongRow));
              setSharedSongsReady(true);
              setSongs(prev => {
                const have = new Set(prev.map(s => s.id));
                const newOnes = shared.filter(s => !have.has(s.id));
                return newOnes.length === 0 ? prev : [...prev, ...newOnes];
              });
              restoreBackups(shared);
            },
            (err: unknown) => {
              clearTimeout(sharedTimeoutId);
              if (cancelled) return;
              const e = err as { message?: string };
              console.error("load shared songs aborted/failed", e?.message ?? String(err));
              // No user-facing toast — shared songs are best-effort.
            },
          );
        };
        loadSharedSongs(SONG_META_COLUMNS, false);

        aborts.push(ownAbort, sharedAbort);

        void fetchFolderBundle(supabase).then((r) => {
          if (cancelled) return;
          applyFolderBundle(r);
        });

        // group_members.sort_index (team Custom order) comes from a later
        // migration: if the column is missing, load without it (Custom then
        // falls back to role order) instead of failing the whole Teams load.
        const MEMBER_COLS = "id,group_id,user_id,role,display_name,status,instrument,instrument_detail,email";
        const loadMembers = async () => {
          const r = await supabase.from("group_members").select(MEMBER_COLS + ",sort_index");
          if (r.error && /sort_index|42703/i.test(r.error.message || "")) return supabase.from("group_members").select(MEMBER_COLS);
          return r;
        };
        /* eslint-disable @typescript-eslint/no-explicit-any */
        void Promise.all([
          supabase.from("groups").select("id,name,invite_token,created_at"),
          loadMembers(),
          supabase.from("group_songs").select("id,group_id,song_id"),
        ]).then(([{ data: gRows, error: gErr }, { data: mRows, error: mErr }, { data: gsRows, error: gsErr }]) => {
          if (cancelled) return;
          if (mErr) showToast("Members error: " + mErr.message);
          // A failed request must never wipe the cached teams (that showed an
          // empty Teams screen on a flaky connection) — only replace on success.
          if (gErr || mErr || gsErr) { setGroupsLoaded(true); return; }
          setGroups((gRows??[]).map((r:any)=>({id:r.id,name:r.name,inviteToken:r.invite_token??"",createdAt:new Date(r.created_at).getTime()})));
          setGroupMembers((mRows??[]).map((r:any)=>({
            id:r.id, groupId:r.group_id, userId:r.user_id??null, role:r.role,
            displayName:r.display_name??null, status:r.status??"pending",
            instrument:r.instrument??null, instrumentDetail:r.instrument_detail??null,
            email:r.email??null, sortIndex:r.sort_index??null
          })));
          setGroupSongs((gsRows??[]).map((r:any)=>({id:r.id,groupId:r.group_id,songId:r.song_id})));
          setGroupsLoaded(true);
        });
        /* eslint-enable @typescript-eslint/no-explicit-any */

        // Private setlist versions. Kept OUT of the Promise.all above so a
        // not-yet-applied migration (missing table) never toasts or blocks
        // folders. The last good list is mirrored to localStorage so a musician
        // offline on stage still sees their own versions.
        const ovKey = "wp-overrides-" + u.id;
        // use_in_presenter comes from a later migration: if it's missing, retry
        // without it (toggle hidden, every slot plays the original).
        const loadOverrides = (withToggle: boolean) => void supabase
          .from("setlist_song_overrides")
          .select(withToggle ? "folder_id, original_song_id, override_song_id, use_in_presenter" : "folder_id, original_song_id, override_song_id")
          .then(({ data: ovRows, error: ovErr }) => {
            if (cancelled) return;
            if (ovErr && withToggle && /use_in_presenter|column|42703/i.test(ovErr.message || "") && !/setlist_song_overrides.*(does not exist|schema cache)|42P01/i.test(ovErr.message || "")) {
              loadOverrides(false);
              return;
            }
            if (ovErr) {
              // Missing table = migration pending → feature stays hidden.
              if (/setlist_song_overrides|42P01|does not exist|schema cache/i.test(ovErr.message || "")) return;
              try {
                const cached = JSON.parse(localStorage.getItem(ovKey) || "null");
                if (Array.isArray(cached)) {
                  setOverrides(cached.map((o: SetlistOverride) => ({ ...o, usePresenter: !!o.usePresenter })));
                  setPrivateVersionsReady(true);
                  setPresenterToggleReady(cached.some((o: Partial<SetlistOverride>) => "usePresenter" in o));
                }
              } catch { /* no cache */ }
              return;
            }
            const list: SetlistOverride[] = ((ovRows ?? []) as unknown as { folder_id: string; original_song_id: string; override_song_id: string; use_in_presenter?: boolean | null }[]).map((r) => ({
              folderId: r.folder_id, originalSongId: r.original_song_id, overrideSongId: r.override_song_id,
              usePresenter: !!r.use_in_presenter,
            }));
            setOverrides(list);
            setPrivateVersionsReady(true);
            setPresenterToggleReady(withToggle);
            try { localStorage.setItem(ovKey, JSON.stringify(list)); } catch { /* quota */ }
          });
        loadOverrides(true);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } catch (err: any) {
        showToast("Init error: " + err.message);
        // Never strand the user on the splash: if auth itself blew up, show the
        // retry screen; if it got past auth, let the library render what it has.
        setBootError(err?.message || "Couldn't start Worship+");
        setSongsLoaded(true);
        setGroupsLoaded(true);
      }
    })();

    const { data: subscription } = supabase.auth.onAuthStateChange((event) => {
      // Only act on a sign-out we can trust. Offline, a failed token refresh can
      // surface as SIGNED_OUT — and wiping the cache then would destroy the
      // offline library at the worst possible moment (mid-service, no signal)
      // and bounce the user to a login page they cannot complete. Offline we
      // keep both the cache and the session; the next online boot re-checks.
      if (event !== "SIGNED_OUT") return;
      if (typeof navigator !== "undefined" && !navigator.onLine) return;
      void clearCache();
      router.replace("/login");
    });

    return () => {
      cancelled = true;
      for (const a of aborts) a.abort();
      subscription.subscription.unsubscribe();
    };
  }, [supabase, router]);

  // ── Offline cache mirrors (Phase 2) ─────────────────────────────────────────
  // Mirror the in-memory library arrays into IndexedDB while ONLINE, so the cache
  // tracks server truth (last write wins). Each is gated on its network-load flag
  // so a transient pre-load empty array can never wipe a populated cache. Song
  // rows are stored metadata-only (sections live in the songContent store, filled
  // by the background loop / on open).
  useEffect(() => {
    if (!online || !songsLoaded) return;
    const snapshot = songs.map((s) => ({ ...s, sections: [] as Song["sections"] }));
    const t = window.setTimeout(() => { void cacheReplace("songs", snapshot); }, 600);
    return () => window.clearTimeout(t);
  }, [songs, online, songsLoaded]);

  useEffect(() => {
    if (!online || !foldersLoaded) return;
    void cacheReplace("folders", folders);
    void cacheReplace("folderSongs", folderSongs);
    void cacheReplace("setlistEvents", setlistEvents);
  }, [folders, folderSongs, setlistEvents, online, foldersLoaded]);

  useEffect(() => {
    if (!online || !songLinksLoaded) return;
    void cacheReplace("songLinks", songLinks);
  }, [songLinks, online, songLinksLoaded]);

  useEffect(() => {
    if (!online || !groupsLoaded) return;
    void cacheReplace("groups", groups);
    void cacheReplace("groupMembers", groupMembers);
    void cacheReplace("groupSongs", groupSongs);
  }, [groups, groupMembers, groupSongs, online, groupsLoaded]);

  useEffect(() => {
    if (!online || !user) return;
    void cacheSetMeta("sectionStyles", sectionStyles);
  }, [sectionStyles, online, user]);

  // Song-view display prefs (layout / text size / columns): ONE per user, for
  // every song. Applied at once (state + both device caches, so the next open is
  // instant and works offline), then saved to the account in one batched,
  // silent write ~1s after the last change (A+ A+ A+ → one write). Offline: kept
  // pending and written when the connection returns.
  const sectionStylesRef = useRef(sectionStyles);
  useEffect(() => { sectionStylesRef.current = sectionStyles; }, [sectionStyles]);
  const viewPrefsTimer = useRef<number | null>(null);
  const viewPrefsPending = useRef(false);
  const flushViewPrefs = async () => {
    viewPrefsTimer.current = null;
    if (!user || !navigator.onLine) return; // stays pending
    viewPrefsPending.current = false;
    const { error } = await supabase.from("profiles").update({ section_styles: sectionStylesRef.current }).eq("id", user.id);
    if (error) { logErr("save view prefs", error); viewPrefsPending.current = true; }
  };
  const updateViewPrefs = (patch: Partial<EditorPrefs>) => {
    sectionStylesTouched.current = true;
    const next: SectionStyles = { ...sectionStylesRef.current, prefs: { ...sectionStylesRef.current.prefs, ...patch } };
    sectionStylesRef.current = next;
    setSectionStyles(next);
    void cacheSetMeta("sectionStyles", next);
    viewPrefsPending.current = true;
    if (viewPrefsTimer.current) window.clearTimeout(viewPrefsTimer.current);
    viewPrefsTimer.current = window.setTimeout(() => { void flushViewPrefs(); }, 1000);
  };
  useEffect(() => {
    if (online && viewPrefsPending.current && !viewPrefsTimer.current) void flushViewPrefs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  // Keep songsRef current without making it a dep of the cache loop (so the loop
  // isn't torn down/restarted on every setSongs — favorite, open, etc.).
  useEffect(() => { songsRef.current = songs; }, [songs]);

  // Background full-library content cache. Caches sections for every song whose
  // cached content is missing/older than the server copy, ≤4 at a time, so the
  // WHOLE library (not just opened songs) is openable offline.
  //  • Per-song FAIL-SAFE: each fetch is isolated (Promise.allSettled) — one
  //    network blip can never abort the loop; a failed song is logged, skipped,
  //    and retried on the next run.
  //  • DECOUPLED from `songs` identity (reads songsRef) and guarded by an
  //    in-flight ref, so initial-load settling and unrelated setSongs don't
  //    restart it; a trigger during a run sets a rerun flag handled at the end.
  const runBgCache = useCallback(async () => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    if (bgRunningRef.current) { bgRerunRef.current = true; return; }
    bgRunningRef.current = true;
    try {
      do {
        bgRerunRef.current = false;
        const list = songsRef.current.filter((s) => s.userId);
        if (!list.length) { setOfflineCache(null); break; }
        // Scan: split into already-cached (fresh) vs stale/missing.
        const ready = new Set<string>();
        const stale: Song[] = [];
        for (const s of list) {
          const c = await cacheGetContent(s.id);
          if (c && c.updatedAt >= s.updatedAt) ready.add(s.id);
          else stale.push(s);
        }
        setCachedSongIds(new Set(ready));
        setOfflineCache({ cached: ready.size, total: list.length });
        for (let i = 0; i < stale.length && navigator.onLine; i += 4) {
          const batch = stale.slice(i, i + 4);
          const results = await Promise.allSettled(batch.map(async (s) => {
            const { data, error } = await supabase.rpc("get_song_content", { p_song: s.id });
            if (error) throw new Error(error.message);
            const content = (data as unknown as { sections?: SectionRow[] } | null) ?? {};
            const sections = sectionRowsToSections(content.sections ?? []);
            await cachePutContent(s.id, sections, s.updatedAt);
          }));
          // Cached songs join `ready`; a failed one is simply left out → stays
          // stale and is retried on the next run (focus/online/size change).
          results.forEach((r, idx) => { if (r.status === "fulfilled") ready.add(batch[idx].id); });
          setCachedSongIds(new Set(ready));
          setOfflineCache({ cached: ready.size, total: list.length });
        }
      } while (bgRerunRef.current && navigator.onLine);
    } finally {
      bgRunningRef.current = false;
    }
  }, [supabase]);

  // Trigger: once signed in + online + songs loaded, and whenever the library
  // SIZE changes (new songs). Debounced so own→shared load settling fires once.
  // Reads songs via ref, so this doesn't churn on favorite/open/edit.
  useEffect(() => {
    if (!online || !songsLoaded || !user) return;
    const t = window.setTimeout(() => { void runBgCache(); }, 1500);
    return () => window.clearTimeout(t);
  }, [online, songsLoaded, user, songs.length, runBgCache]);

  // Resume: a backgrounded/locked Android tablet suspends timers/fetches; pick
  // back up on regaining focus, visibility, or connectivity (retries failures too).
  useEffect(() => {
    const resume = () => { if (typeof navigator === "undefined" || navigator.onLine) void runBgCache(); };
    const onVis = () => { if (document.visibilityState === "visible") resume(); };
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [runBgCache]);

  // Show "Offline ready ✓" briefly once the whole library is cached, then fade.
  const [offlineReadyFlash, setOfflineReadyFlash] = useState(false);
  useEffect(() => {
    if (offlineCache && offlineCache.total > 0 && offlineCache.cached >= offlineCache.total) {
      setOfflineReadyFlash(true);
      const t = window.setTimeout(() => setOfflineReadyFlash(false), 5000);
      return () => window.clearTimeout(t);
    }
    setOfflineReadyFlash(false);
  }, [offlineCache]);

  // Load settings + library view from localStorage.
  useEffect(() => {
    let sawSettings = false;
    try {
      const savedSettings = localStorage.getItem(SETTINGS_KEY);
      if (savedSettings) {
        sawSettings = true;
        const parsed = JSON.parse(savedSettings);
        if (typeof parsed.darkMode === "string") {
          const sysDark = typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
          parsed.darkMode = parsed.darkMode === "dark" || (parsed.darkMode === "system" && sysDark);
        }
        setSettings({
          ...DEFAULT_SETTINGS,
          ...parsed,
          sectionColorsLight: { ...DEFAULT_SECTION_COLORS_LIGHT, ...(parsed.sectionColorsLight ?? {}) },
          sectionColorsDark: { ...DEFAULT_SECTION_COLORS_DARK, ...(parsed.sectionColorsDark ?? {}) },
        });
      }
      const savedStyles = localStorage.getItem(SECTION_STYLES_KEY);
      if (savedStyles) setSectionStyles(mergeSectionStyles(JSON.parse(savedStyles)));
      const savedView = localStorage.getItem(LIBRARY_VIEW_KEY);
      if (savedView === "grid" || savedView === "list") setLibraryView(savedView);
    } catch {}
    if (!sawSettings && typeof window !== "undefined") {
      const sysDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      setSettings((prev) => ({ ...prev, darkMode: sysDark }));
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
  }, [settings, loaded]);

  // Keep the local cache of section styles fresh on every change (font picker,
  // section colors, …). The DB write in onSectionStylesSave remains the
  // cross-device source of truth; this just guarantees an instant, correct
  // hydration on the next reload so the two font pickers never diverge.
  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem(SECTION_STYLES_KEY, JSON.stringify(sectionStyles)); } catch {}
  }, [sectionStyles, loaded]);

  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem(LIBRARY_VIEW_KEY, libraryView); } catch {}
  }, [libraryView, loaded]);

  useEffect(() => {
    setIsDark(settings.darkMode);
    document.documentElement.classList.toggle("dark", settings.darkMode);
  }, [settings.darkMode]);

  const toastTimer = useRef<number | null>(null);
  const undoTimer = useRef<number | null>(null);
  const undoCommit = useRef<null | (() => void | Promise<void>)>(null);

  const clearToastTimer = () => {
    if (toastTimer.current !== null) { window.clearTimeout(toastTimer.current); toastTimer.current = null; }
  };
  // If an Undo is still pending when something else happens, commit it now so we
  // never silently drop the deferred delete.
  const flushPendingUndo = () => {
    if (undoTimer.current !== null) { window.clearTimeout(undoTimer.current); undoTimer.current = null; }
    const commit = undoCommit.current;
    undoCommit.current = null;
    if (commit) void commit();
  };

  const showToast = (msg: string) => {
    flushPendingUndo();
    clearToastTimer();
    setToast({ message: msg });
    toastTimer.current = window.setTimeout(() => setToast(null), 2400);
  };

  // Phase 2 is VIEW-ONLY offline: every create/edit/delete/import/share calls
  // this first. Offline → show one clear message and bail (no optimistic change,
  // no silent queue). Uses live navigator.onLine (most current at click time).
  const guardOnline = (): boolean => {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      showToast("You're offline — changes need a connection");
      return false;
    }
    return true;
  };

  // Optimistic-remove + Undo toast for lighter destructive actions. `restore`
  // puts local state back; `commit` performs the actual DB write. The commit is
  // deferred until the toast expires, so Undo just cancels it — no re-insert.
  const showUndoToast = (message: string, restore: () => void, commit: () => void | Promise<void>) => {
    flushPendingUndo();
    clearToastTimer();
    undoCommit.current = commit;
    setToast({
      message,
      action: {
        label: "Undo",
        onClick: () => {
          if (undoTimer.current !== null) { window.clearTimeout(undoTimer.current); undoTimer.current = null; }
          undoCommit.current = null;
          restore();
          setToast(null);
        },
      },
    });
    undoTimer.current = window.setTimeout(() => {
      undoTimer.current = null;
      const c = undoCommit.current;
      undoCommit.current = null;
      if (c) void c();
      setToast(null);
    }, 5000);
  };

  const upsertSong = (updated: Song) => {
    setSongs(prev => {
      const idx = prev.findIndex(s => s.id === updated.id);
      if (idx === -1) return [updated, ...prev];
      const next = [...prev]; next[idx] = updated; return next;
    });
    setDirtyIds(prev => new Set(prev).add(updated.id));
    hydratedIdsRef.current.add(updated.id);
    try { localStorage.setItem("wp-backup-" + updated.id, JSON.stringify(updated)); } catch {}
  };

  // Photo-import review reports per unsaved draft (song id → what the chord-
  // policing pass removed / flagged). Cleared on save or dismiss.
  const [importReports, setImportReports] = useState<Record<string, PoliceReport>>({});
  const clearImportReview = (songId: string) => {
    setImportReports((prev) => { if (!(songId in prev)) return prev; const n = { ...prev }; delete n[songId]; return n; });
  };

  const saveSong = async (song: Song) => {
    if (!user) return;
    if (!guardOnline()) return;
    const result = await saveSongToDb(supabase, song, user.id);
    if (!result.ok) {
      const m = result.message || "";
      if (/row-level security|violates.*policy|permission denied|insufficient.privilege/i.test(m)) {
        showToast("Cannot save — song owner needs to share editing access.");
      } else {
        showToast("Save failed: " + m);
      }
      return;
    }
    lastSavedRef.current.set(song.id, song);
    setDirtyIds(prev => { const n = new Set(prev); n.delete(song.id); return n; });
    newSongIdsRef.current.delete(song.id);
    try { localStorage.removeItem("wp-backup-" + song.id); } catch {}
    // Saved → the photo-import review is over: drop the banner and any
    // unchecked "needs review" marks (they were never stored in the DB).
    if (importReports[song.id] || song.sections.some((sec) => sec.lines.some((ln) => ln.chords.some((c) => c.review)))) {
      clearImportReview(song.id);
      const strip = (x: Song): Song => ({ ...x, sections: x.sections.map((sec) => ({ ...sec, lines: sec.lines.map((ln) => ln.chords.some((c) => c.review) ? { ...ln, chords: ln.chords.map((c) => { if (!c.review) return c; const { review: _r, ...rest } = c; void _r; return rest; }) } : ln) })) });
      setSongs((prev) => prev.map((x) => (x.id === song.id ? strip(x) : x)));
      lastSavedRef.current.set(song.id, strip(song));
    }
    showToast("Saved");
    // Build New launched from a folder's "+ Add Songs": now that the song exists
    // in the DB, link it to the target folder (once).
    const pendingFolder = pendingFolderLinkRef.current.get(song.id);
    if (pendingFolder) {
      pendingFolderLinkRef.current.delete(song.id);
      await linkSongsToTarget(pendingFolder, [song.id]);
    }
  };

  // Load full content (sections/lines/chords) for one song on demand and merge
  // it into the in-memory list. Cached via hydratedIdsRef so reopening is
  // instant. New/dirty/backed-up songs already hold their content locally and
  // are skipped so we never overwrite unsaved edits with stale DB rows.
  const hydrateSong = async (songId: string) => {
    if (hydratedIdsRef.current.has(songId)) return;
    if (newSongIdsRef.current.has(songId) || dirtyIds.has(songId)) {
      hydratedIdsRef.current.add(songId);
      return;
    }
    setHydratingId(songId);

    // Merge resolved content into the in-memory metadata row + clear the spinner.
    const applySections = (sections: Song["sections"]) => {
      hydratedIdsRef.current.add(songId);
      setSongs((prev) =>
        prev.map((s) => {
          if (s.id !== songId) return s;
          const merged = { ...s, sections };
          lastSavedRef.current.set(songId, merged);
          return merged;
        }),
      );
      setHydratingId((cur) => (cur === songId ? null : cur));
    };

    // Offline (or a failed fetch) → read this song's sections from the cache. If
    // the background loop reached it, it opens fully; if not, show a clean
    // "not available offline yet" message instead of a perpetual spinner.
    const fromCache = async (msgIfMissing: string) => {
      const cached = await cacheGetContent(songId);
      if (cached) { applySections(cached.sections as Song["sections"]); return; }
      showToast(msgIfMissing);
      setHydratingId((cur) => (cur === songId ? null : cur));
    };

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      await fromCache("This song isn’t available offline yet");
      return;
    }

    // SECURITY DEFINER RPC builds the full sections → lines → chords tree in
    // one round trip, past a single can_read_song() gate — avoids PostgREST
    // re-evaluating per-row RLS on every section/line/chord.
    const { data, error } = await supabase.rpc("get_song_content", { p_song: songId });
    if (error) {
      console.error("hydrate song failed", error.message);
      // Network/RLS error while "online" — try the cache before surfacing it.
      await fromCache("Could not load song: " + error.message);
      return;
    }
    const content = (data as unknown as { sections?: SectionRow[] } | null) ?? {};
    const sections = sectionRowsToSections(content.sections ?? []);
    void cachePutContent(songId, sections, songs.find((s) => s.id === songId)?.updatedAt ?? Date.now()); // refresh offline copy
    applySections(sections);
  };

  // Fetch one setlist's songs directly via folder_songs ⋈ songs (ordered by
  // position). Surfaces shared songs the metadata phases may not have returned
  // and refreshes this folder's ordering authoritatively — without ever
  // loading section content. Mirrors the on-demand model for setlists.
  const loadSetlistSongs = async (folderId: string) => {
    const fetchAt = (cols: string) =>
      supabase
        .from("folder_songs")
        .select("id, position, song_id, songs(" + cols + ")")
        .eq("folder_id", folderId)
        .order("position", { ascending: true });
    let { data, error } = await fetchAt(SONG_META_COLUMNS);
    // time_signature may not exist yet — retry on the safe floor so setlists
    // don't come back empty before the migration is applied.
    if (error && isMissingColumn(error.message)) {
      console.warn("setlist songs: column missing, retrying without time_signature —", error.message);
      ({ data, error } = await fetchAt(SONG_META_BASE));
    }
    if (error) {
      console.error("load setlist songs failed", error.message);
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = (data ?? []) as any[];
    const fetched: Song[] = [];
    for (const r of rows) {
      const sr = Array.isArray(r.songs) ? r.songs[0] : r.songs;
      if (sr) fetched.push(rowToSong(sr as SongRow));
    }
    if (fetched.length) {
      setSongs((prev) => {
        const have = new Set(prev.map((s) => s.id));
        const missing = fetched.filter((s) => !have.has(s.id));
        return missing.length ? [...prev, ...missing] : prev;
      });
    }
    setFolderSongs((prev) => {
      const others = prev.filter((fs) => fs.folderId !== folderId);
      const mine = rows.map((r) => ({ id: r.id, folderId, songId: r.song_id, position: r.position ?? 0 }));
      return [...others, ...mine];
    });
  };

  // ── Private setlist versions: slot resolution ──
  // The setlist slot ALWAYS shows/opens the ORIGINAL shared song (team-synced);
  // my private versions are listed separately ("My Versions"). The only place a
  // slot resolves to my version is PRESENTER mode, and only for slots I've
  // ticked "Play my version in presenter mode".
  const overrideFor = (folderId: string, originalSongId: string) => PV.overrideFor(overrides, songs, folderId, originalSongId);
  const myVersionsFor = (folderId: string) => PV.myVersionsFor(overrides, songs, folderSongs, folderId, user?.id);
  const presenterSongId = (folderId: string, songId: string) => PV.presenterSongId(overrides, songs, folderId, songId);
  const originalSlotId = (folderId: string, songId: string) => PV.originalSlotId(overrides, folderId, songId);

  // Ordered songs of a setlist (metadata-only entries are fine for listing) —
  // the ORIGINALS, so print/PDF/export match the team-synced setlist.
  const orderedFolderSongs = (folderId: string): Song[] =>
    folderSongs
      .filter((fs) => fs.folderId === folderId)
      .sort((a, b) => a.position - b.position)
      .map((fs) => songs.find((s) => s.id === fs.songId))
      .filter((s): s is Song => Boolean(s));

  // Hydrate every song in a setlist (library songs are metadata-only until
  // opened — load each one's sections via get_song_content). Returns null on
  // the first load error so callers can abort.
  const hydrateSetlistSongs = async (folderId: string): Promise<Song[] | null> => {
    const ordered = orderedFolderSongs(folderId);
    const hydrated: Song[] = [];
    for (const s of ordered) {
      if (s.sections.length > 0) { hydrated.push(s); continue; }
      const { data, error } = await supabase.rpc("get_song_content", { p_song: s.id });
      if (error) {
        logErr("setlist export: load song content", error);
        showToast("Could not load \"" + s.title + "\": " + error.message);
        return null;
      }
      const content = (data as unknown as { sections?: SectionRow[] } | null) ?? {};
      hydrated.push({ ...s, sections: sectionRowsToSections(content.sections ?? []) });
    }
    return hydrated;
  };

  // The open setlist's songs, staged with full content when its Export sheet
  // opened (see the staging effect below) — null until ready. Exports build
  // from these SYNCHRONOUSLY so the file is delivered inside the tap (iOS).
  const stagedSetlistSongs = (folderId: string): Song[] | null => {
    if (printSongsFor !== folderId || !printSongs) { showToast("Preparing songs…"); return null; }
    if (printSongs.length === 0) { showToast("No songs to export"); return null; }
    return printSongs;
  };

  // iOS: the setlist's songs were staged when the Export sheet opened, so the
  // file is delivered synchronously inside the tap. Android / desktop: loaded
  // on tap, as before (downloads there don't need the tap's gesture).
  const setlistSongsFor = (folderId: string, run: (songs: Song[]) => boolean | Promise<boolean>): boolean | Promise<boolean> => {
    if (isIOS()) {
      const staged = stagedSetlistSongs(folderId);
      return staged ? run(staged) : false;
    }
    return hydrateSetlistSongs(folderId).then((hydrated) => {
      if (!hydrated) return false;
      if (hydrated.length === 0) { showToast("No songs to export"); return false; }
      return run(hydrated);
    });
  };

  // Others: every song of the setlist as ONE ChordPro file ({new_song}
  // between songs); .sbp / .chopro / .onsong differ only in extension.
  const exportSetlistChordPro = (folderId: string, ext: ChordProExt): boolean | Promise<boolean> => {
    const folder = folders.find((f) => f.id === folderId);
    if (!folder) return false;
    return setlistSongsFor(folderId, (hydrated) => {
      downloadBlob(new Blob([chordProSetlist(hydrated)], { type: "text/plain;charset=utf-8" }), safeFilename(folder.name) + "." + ext);
      showToast("Exported " + hydrated.length + (hydrated.length === 1 ? " song" : " songs"));
      return true;
    });
  };

  // Export a whole setlist as a single .worship bundle.
  const exportSetlistBundle = (folderId: string): boolean | Promise<boolean> => {
    const folder = folders.find((f) => f.id === folderId);
    if (!folder) return false;
    return setlistSongsFor(folderId, (hydrated) => {
    const payload = JSON.stringify(
      {
        type: "worship-setlist-bundle",
        version: 1,
        setlist: { name: folder.name, date: folder.date ?? null },
        songs: hydrated,
      },
      null, 2,
    );
    downloadBlob(new Blob([payload], { type: "application/json" }), safeFilename(folder.name) + ".worship");
    showToast("Exported " + hydrated.length + (hydrated.length === 1 ? " song" : " songs"));
    return true;
    });
  };

  // Export a plain-text song list (titles, artists, keys) — no song content,
  // so no hydration needed.
  const exportSetlistSongList = (folderId: string): boolean => {
    const folder = folders.find((f) => f.id === folderId);
    if (!folder) return false;
    const ordered = orderedFolderSongs(folderId);
    if (ordered.length === 0) { showToast("No songs to export"); return false; }
    const lines: string[] = [folder.name];
    if (folder.date) {
      lines.push(new Date(folder.date + "T00:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
    }
    lines.push("");
    ordered.forEach((s, i) => {
      lines.push(`${i + 1}. ${s.title}` + (s.artist ? ` — ${s.artist}` : "") + (s.key ? `  (${s.key})` : ""));
    });
    lines.push("");
    lines.push("Worship+ · https://worshipplus.life");
    downloadBlob(new Blob([lines.join("\n") + "\n"], { type: "text/plain;charset=utf-8" }), safeFilename(folder.name) + " — songs.txt");
    showToast("Exported song list");
    return true;
  };

  // Export the whole setlist as one .docx — songs in order, each starting on a
  // new page with its title, key/capo/bpm, and full chord chart.
  // Builds the .docx (async: lazy-loads docx and packs the file).
  // `chords` false = lyrics only (the Export sheet's Chords toggle).
  const buildSetlistWord = async (folder: Folder, hydrated: Song[], chords = true): Promise<Blob> => {
    const { Document, Packer, Paragraph, TextRun, HeadingLevel } = await import("docx");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const children: any[] = [];

    // Setlist title page header.
    children.push(new Paragraph({
      children: [new TextRun({ text: folder.name, bold: true, size: 40, color: "4338CA" })],
      spacing: { after: folder.date ? 20 : 200 },
    }));
    if (folder.date) {
      children.push(new Paragraph({
        children: [new TextRun({ text: new Date(folder.date + "T00:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }), size: 22, color: "555555" })],
        spacing: { after: 200 },
      }));
    }

    hydrated.forEach((song, idx) => {
      children.push(new Paragraph({
        heading: HeadingLevel.HEADING_1,
        pageBreakBefore: idx > 0,
        children: [new TextRun({ text: `${idx + 1}. ${song.title}`, bold: true, size: 48 })],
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
          // Chords on: chord row + lyric share one monospace face and size so
          // each chord sits over its word. Lyrics only: the lyric as before.
          const mono = docxMonoFont(line.lyric);
          if (chords && line.chords.length > 0) {
            children.push(new Paragraph({
              children: [new TextRun({
                text: docxChordLine(line.chords, line.lyric),
                font: mono, bold: true, size: 20, color: "1D4ED8",
              })],
            }));
          }
          children.push(new Paragraph({
            children: [new TextRun(chords
              ? { text: line.lyric || " ", size: 20, font: mono }
              : { text: line.lyric || " ", size: 22 })],
          }));
        }
      }
    });

    const doc = new Document({ sections: [{ properties: {}, children }] });
    return Packer.toBlob(doc);
  };

  // Export the setlist as Word. On iOS the .docx was built when the sheet
  // opened (stagedWord) so it's delivered synchronously inside the tap; on
  // Android / desktop it's built now and downloaded (no gesture needed there).
  const exportSetlistWord = (folderId: string): boolean | Promise<boolean> => {
    const folder = folders.find((f) => f.id === folderId);
    if (!folder) return false;
    return setlistSongsFor(folderId, (hydrated) => {
      const done = (blob: Blob) => {
        downloadBlob(blob, safeFilename(folder.name) + ".docx");
        showToast("Exported " + hydrated.length + (hydrated.length === 1 ? " song" : " songs"));
        return true;
      };
      if (isIOS()) {
        if (stagedWord?.folderId === folderId) return done(stagedWord.blob);
        showToast("Preparing Word file…");
        return false;
      }
      return buildSetlistWord(folder, hydrated).then(done, (e) => { logErr("setlist export: word", e as Error); showToast("Could not build the Word file"); return false; });
    });
  };

  // iOS: stage a setlist's songs when its Export sheet opens — hydrate every
  // song, then pre-build the Word file and the print PDF — so each action can
  // deliver synchronously inside its tap.
  // Readiness is keyed to the open setlist, so stale files from an earlier
  // setlist are never delivered.
  // The Share sheet's "Send a copy" (.worship) is staged the same way.
  const stageSetlistId = exportSetlistId ?? shareSetlistId;
  useEffect(() => {
    if (!stageSetlistId || !isIOS()) return;
    let cancelled = false;
    void hydrateSetlistSongs(stageSetlistId).then((hydrated) => {
      if (cancelled) return;
      if (!hydrated) { setPrintLoadFailed(stageSetlistId); return; }
      setPrintLoadFailed(null);
      setPrintSongs(hydrated);
      setPrintSongsFor(stageSetlistId);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageSetlistId, printLoadTry]);

  // iOS: build the Word file (always with chords) for the staged songs, keyed
  // to the setlist. The print PDF is built by the print preview itself.
  useEffect(() => {
    if (!exportSetlistId || !isIOS() || printSongsFor !== exportSetlistId || !printSongs?.length) return;
    const folder = folders.find((f) => f.id === exportSetlistId);
    if (!folder) return;
    let cancelled = false;
    const folderId = exportSetlistId, songs = printSongs;
    void buildSetlistWord(folder, songs).then(
      (blob) => { if (!cancelled) setStagedWord({ folderId, blob }); },
      (e) => logErr("setlist export: prebuild word", e as Error),
    );
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportSetlistId, printSongsFor, printSongs]);

  const closeSetlistShare = () => {
    setShareSetlistId(null);
    setPrintLoadFailed(null);
    setPrintSongs(null);
    setPrintSongsFor(null);
  };

  const closeSetlistExport = () => {
    setExportSetlistId(null);
    setPrintLoadFailed(null);
    setStagedWord(null);
    setPrintSongs(null);
    setPrintSongsFor(null);
  };

  // Print all charts in a setlist: open the setlist print preview with every
  // song (staged ones on iOS, loaded now otherwise). The preview's Print does
  // the output — print dialog on Android / desktop, PDF share sheet on iOS.
  const printSetlist = (folderId: string): boolean | Promise<boolean> => {
    const name = folders.find((f) => f.id === folderId)?.name || "Setlist";
    const open = (songs: Song[]) => {
      if (songs.length === 0) { showToast("No songs to print"); return false; }
      setSetlistPreview({ name, songs });
      return true;
    };
    if (isIOS() && printSongsFor === folderId && printSongs) return open(printSongs);
    if (printLoadFailed === folderId) { setPrintLoadFailed(null); if (isIOS()) setPrintLoadTry((n) => n + 1); }
    return hydrateSetlistSongs(folderId).then((hydrated) => (hydrated ? open(hydrated) : false));
  };

  // Android / desktop: once the setlist's charts have mounted, open the print
  // dialog; clear them when it's dismissed (afterprint), with a fallback.
  useEffect(() => {
    if (!deferredPrintSongs) return;
    const start = window.setTimeout(() => triggerPrint(printTitleRef.current), 120);
    const clear = () => setDeferredPrintSongs(null);
    window.addEventListener("afterprint", clear);
    const fallback = window.setTimeout(clear, 60000);
    return () => {
      window.clearTimeout(start);
      window.clearTimeout(fallback);
      window.removeEventListener("afterprint", clear);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deferredPrintSongs]);

  // Hydrate the song under the editor; load a setlist's songs when it opens.
  useEffect(() => {
    if (view.kind === "editor") void hydrateSong(view.songId);
    else if (view.kind === "folders" && view.subview !== "all") void loadSetlistSongs(view.subview);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const toggleFavorite = async (songId: string) => {
    if (!guardOnline()) return;
    const current = songs.find((s) => s.id === songId);
    if (!current) return;
    const newFav = !current.favorite;
    const now = Date.now();
    setSongs((prev) => prev.map((s) => s.id !== songId ? s : { ...s, favorite: newFav, updatedAt: now }));
    if (!user) return;
    const { error } = await supabase.from("songs").update({ favorite: newFav, updated_at: new Date(now).toISOString() }).eq("id", songId);
    if (error) logErr("toggle favorite failed", error);
  };

  const deleteSong = async (songId: string) => {
    if (!guardOnline()) return;
    setSongs((prev) => prev.filter((s) => s.id !== songId));
    setView((prev) => {
      if (prev.kind === "editor" && prev.songId === songId) return { kind: "library", filter: "all" };
      return prev;
    });
    setDirtyIds(prev => { const n = new Set(prev); n.delete(songId); return n; });
    try { localStorage.removeItem("wp-backup-" + songId); } catch {}
    if (user) {
      const { error } = await supabase.from("songs").delete().eq("id", songId);
      if (error) console.error("delete song failed", error);
    }
    showToast("Song deleted");
  };

  // Bulk delete — one DB round trip (.in), local state pruned, backups cleared.
  // Toast is shown by the caller (Library) so it can say "[N] songs deleted".
  const bulkDeleteSongs = async (ids: string[]) => {
    if (!ids.length) return;
    if (!guardOnline()) return;
    const idSet = new Set(ids);
    setSongs((prev) => prev.filter((s) => !idSet.has(s.id)));
    setFolderSongs((prev) => prev.filter((fs) => !idSet.has(fs.songId)));
    setDirtyIds((prev) => { const n = new Set(prev); ids.forEach((id) => n.delete(id)); return n; });
    setView((prev) => (prev.kind === "editor" && idSet.has(prev.songId) ? { kind: "library", filter: "all" } : prev));
    ids.forEach((id) => { try { localStorage.removeItem("wp-backup-" + id); } catch {} });
    if (user) {
      const { error } = await supabase.from("songs").delete().in("id", ids);
      if (error) logErr("bulk delete songs", error);
    }
  };

  // Bulk add to a setlist, in order, with explicit positions (the per-song
  // addSongToFolder derives position from stale state, so it can't be looped).
  // Songs already in the setlist are skipped. Toast shown by the caller.
  const bulkAddSongsToSetlist = async (songIds: string[], folderId: string) => {
    if (!guardOnline()) return;
    const inFolder = folderSongs.filter((fs) => fs.folderId === folderId);
    const have = new Set(inFolder.map((fs) => fs.songId));
    let position = inFolder.length ? Math.max(...inFolder.map((fs) => fs.position)) + 1 : 0;
    const newRows: FolderSong[] = [];
    for (const songId of songIds) {
      if (have.has(songId)) continue;
      const { data, error } = await supabase.rpc("add_song_to_folder", { p_folder_id: folderId, p_song_id: songId, p_position: position });
      if (error) { logErr("bulk add to setlist", error); continue; }
      // Null = already in the folder ("on conflict do nothing"); skip without
      // consuming a position slot. (Caller shows the summary toast.)
      if (!data) { have.add(songId); continue; }
      const r = data as { id: string; folder_id: string; song_id: string; position: number };
      newRows.push({ id: r.id, folderId: r.folder_id, songId: r.song_id, position: r.position });
      have.add(songId);
      position++;
    }
    if (newRows.length) setFolderSongs((prev) => [...prev, ...newRows]);
  };

  // Auto-link songs created/imported via a folder/setlist's "+ Add Songs" flow to
  // that target once they're saved. Reuses bulkAddSongsToSetlist so positions and
  // the already-in dedupe match the manual picker. No-op when no target is set.
  // Songs must already be persisted (RPC has an FK on song_id).
  const linkSongsToTarget = async (folderId: string | null, songIds: string[]) => {
    const ids = songIds.filter(Boolean);
    if (!folderId || !ids.length) return;
    await bulkAddSongsToSetlist(ids, folderId);
    const f = folders.find((x) => x.id === folderId);
    showToast(`Added to "${f?.name ?? "folder"}"`);
  };

  // Where an Add-Song flow launched from a folder/setlist's "+ Add Songs" returns
  // to: that folder/setlist (keeping the current folder view's tab + team origin
  // when we're on it). Empty when there's no target — those flows land on All
  // Songs as before. Navigation only; linking is linkSongsToTarget's job.
  const folderOrigin = (folderId: string | null | undefined): { returnTo?: { kind: "folders"; subview: string; tab?: "folders" | "setlists"; fromTeamId?: string } } => {
    if (!folderId) return {};
    const f = folders.find((x) => x.id === folderId);
    if (!f) return {};
    const here = view.kind === "folders" && view.subview === folderId ? view : null;
    return { returnTo: { kind: "folders", subview: folderId, tab: here?.tab ?? (f.type === "setlist" ? "setlists" : "folders"), ...(here?.fromTeamId ? { fromTeamId: here.fromTeamId } : {}) } };
  };

  const newSong = () => {
    if (!guardOnline()) return;
    // Songs are ungated on every plan — no count limit.
    // Stamp ownership (userId) so it shows in All Songs immediately — the list
    // filters on userId === user.id.
    const song = { ...makeNewSong(), userId: user?.id };
    setSongs(prev => [song, ...prev]);
    setDirtyIds(prev => new Set(prev).add(song.id));
    lastSavedRef.current.set(song.id, song);
    newSongIdsRef.current.add(song.id);
    hydratedIdsRef.current.add(song.id);
    // Folder flow: a blank song isn't in the DB yet, so defer the folder link
    // until its first successful save (handled in saveSong).
    const origin = folderOrigin(addTargetFolderId);
    if (addTargetFolderId) {
      pendingFolderLinkRef.current.set(song.id, addTargetFolderId);
      setAddTargetFolderId(null);
    }
    navigateTo({ kind: "editor", songId: song.id, ...origin });
  };

  // Team creation requires Team+ — lower plans get the upgrade prompt instead.
  const gatedCreateTeam = async (name: string): Promise<Group | null> => {
    if (!gate.canUse("create_team")) {
      setUpgradeModal({ reason: "Creating a team" });
      return null;
    }
    return createGroup(name);
  };

  // AI song search requires Personal+. Gate at the entry point so Free users
  // see the upgrade prompt before the search sheet opens.
  const gatedSearchOnline = () => {
    if (!gate.canUse("ai_search")) {
      setUpgradeModal({ reason: "AI song search" });
      return;
    }
    setSearchOpen(true);
  };

  // ── Import a song from a photo of a chord chart (Claude vision) ──────────────
  // Gated like the other AI features; opens the image picker (camera or library).
  const gatedImportPhoto = () => {
    if (!gate.canUse("ai_chords")) {
      setUpgradeModal({ reason: "Photo import" });
      return;
    }
    if (!guardOnline()) return;
    setPhotoModalOpen(true);
  };

  // Encode a picked image for the vision route. The staging sheet has already
  // run prepareImageFile() on everything it holds (HEIC → JPEG, oversized →
  // downscaled), but this re-runs it so the route is still safe for any caller
  // handing over a raw file — an already-prepared file falls through with just
  // one decode and no re-encode.
  const imageFileToJpeg = async (file: File): Promise<{ b64: string; mediaType: string }> => {
    const ready = await prepareImageFile(file);
    return { b64: await fileToBase64(ready), mediaType: ready.type || "image/jpeg" };
  };

  // Vision JSON → Song now lives in lib/import/visionSong.ts (same mapping),
  // preceded by the chord-policing pass (lib/import/chordPolice.ts).

  // Send the image to the vision route, map the result to a Song, and open it in
  // the editor as an UNSAVED draft (the review screen) — the user corrects
  // misreads and taps Save to commit, exactly like Build New. Nothing is written
  // to the DB until they Save.
  // One OR several images (multi-page song). Each is normalised to JPEG, sent
  // TOGETHER to the vision route (which merges them into one song in order), then
  // opened in the editor as an unsaved draft for review. Single-image is just the
  // n=1 case, so nothing about Stage 1's behaviour changes.
  // Photo-import error: inline in the sheet when it's open, a toast otherwise.
  const photoImportError = (msg: string) => {
    if (photoModalOpenRef.current) setPhotoImportNotice(msg);
    else showToast(msg);
  };
  const importFromPhotos = async (files: File[]) => {
    if (!files.length) return;
    if (!guardOnline()) return;
    setImportCount(files.length);
    setPhotoImportNotice(null);
    setImportingPhoto(true); // modal stays open showing its busy state; closes on success
    const target = addTargetFolderId;
    setAddTargetFolderId(null);
    try {
      const images: { image: string; mediaType: string }[] = [];
      for (const f of files) {
        // Skip an image that won't decode rather than failing the whole
        // multi-page import — the readable pages still come through.
        try {
          const { b64, mediaType } = await imageFileToJpeg(f);
          if (b64) images.push({ image: b64, mediaType });
        } catch { /* skipped — reported by the empty check below */ }
      }
      if (!images.length) {
        photoImportError("Couldn't read these clearly — try clearer photos or add manually.");
        return;
      }
      const res = await fetch("/api/import-photo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ images }),
      });
      let json: { error?: string; sections?: unknown } | null = null;
      try { json = await res.json(); } catch { /* handled below */ }
      if (res.status === 401) { photoImportError("Please sign in again."); return; }
      if (res.status === 403 || json?.error === "upgrade_required") { setUpgradeModal({ reason: "Photo import" }); return; }
      // Server-side rate limit (10/hour, 30/day). The sheet stays open with the
      // photos staged and shows the message inline (a toast would sit behind it).
      if (res.status === 429) {
        photoImportError(typeof json?.error === "string" && json.error ? json.error : "You've hit the photo-import limit — try again later.");
        return;
      }
      if (!res.ok || !json || json.error === "unreadable" || !Array.isArray(json.sections)) {
        photoImportError(
          json?.error && json.error !== "unreadable" && json.error !== "upgrade_required"
            ? json.error
            : "Couldn't read this clearly — try a clearer photo or add manually.",
        );
        return;
      }
      const { song, report } = importSongFromVision(json, user?.id);
      if (reportHasItems(report)) setImportReports((prev) => ({ ...prev, [song.id]: report }));
      // Add as an unsaved draft (dirty + new) and open the editor for review.
      setSongs((prev) => [song, ...prev]);
      setDirtyIds((prev) => new Set(prev).add(song.id));
      lastSavedRef.current.set(song.id, song);
      newSongIdsRef.current.add(song.id);
      hydratedIdsRef.current.add(song.id);
      if (target) pendingFolderLinkRef.current.set(song.id, target);
      setPhotoModalOpen(false); // success → close the staging sheet, open the editor
      navigateTo({ kind: "editor", songId: song.id, ...folderOrigin(target) });
      const toCheck = report.flagged.length;
      const detail = [files.length > 1 ? `${files.length} pages` : "", toCheck ? `${toCheck} chord${toCheck === 1 ? "" : "s"} to check` : ""].filter(Boolean).join(", ");
      showToast(detail ? `Review the imported song (${detail}), then Save` : "Review the imported song, then Save");
    } catch {
      photoImportError("Couldn't read this clearly — try a clearer photo or add manually.");
    } finally {
      setImportingPhoto(false);
    }
  };

  // Adding team members is capped by the team's plan (15 on Team, unlimited on
  // Church). Enforced here before the add_group_member RPC; the cap uses the
  // caller's effective plan, which for a team owner/admin already reflects that
  // team's tier.
  const gatedAddMember = async (
    groupId: string, displayName: string, role: string, instrument: string, instrumentDetail: string,
  ): Promise<void> => {
    if (gate.memberCap !== null) {
      const count = groupMembers.filter((m) => m.groupId === groupId).length;
      if (count >= gate.memberCap) {
        setUpgradeModal({ reason: `Your team is at the ${gate.memberCap}-member limit` });
        return;
      }
    }
    return addGroupMember(groupId, displayName, role, instrument, instrumentDetail);
  };

  // "Save as copy" from a library card. Library songs are metadata-only until
  // opened, so load full content first (else the copy would be empty), then
  // create an owned copy titled "… (copy)" and open it.
  const librarySaveAsCopy = async (songId: string, title?: string) => {
    if (!guardOnline()) return;
    const source = songs.find(s => s.id === songId);
    if (!source || !user) return;
    let sections = source.sections;
    if (!sections.length) {
      const { data, error } = await supabase.rpc("get_song_content", { p_song: songId });
      if (error) { logErr("save as copy: load content", error); showToast("Could not copy song: " + error.message); return; }
      const content = (data as unknown as { sections?: SectionRow[] } | null) ?? {};
      sections = sectionRowsToSections(content.sections ?? []);
    }
    const copy: Song = {
      ...source,
      id: uid(),
      userId: user.id,
      title: title?.trim() || (source.title.trim() || "Untitled Song") + " (copy)",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      sections: sections.map(s => cloneSection(s)),
    };
    setSongs(prev => [copy, ...prev]);
    lastSavedRef.current.set(copy.id, copy);
    hydratedIdsRef.current.add(copy.id);
    // New song → the editor opens it editable on touch (SongEditor isNewSong).
    // Cleared once the save lands; kept (as an unsaved draft) if it fails.
    newSongIdsRef.current.add(copy.id);
    // Open the copy immediately so the user lands on it regardless of save speed.
    setView({ kind: "editor", songId: copy.id });
    const result = await saveSongToDb(supabase, copy, user.id);
    if (result.ok) newSongIdsRef.current.delete(copy.id);
    if (!result.ok) {
      newSongIdsRef.current.add(copy.id);
      setDirtyIds(prev => new Set(prev).add(copy.id));
      showToast("Copy opened but not saved — " + result.message);
      return;
    }
    showToast("Saved as copy");
  };

  // Save the current (possibly unsaved) editor state as a brand-new song, owned
  // by the current user, leaving the original untouched. Used by the editor's
  // "Save as copy" — e.g. keep the original and save an AI-chorded version.
  const saveAsCopy = async (song: Song, title?: string, afterView?: View) => {
    if (!user) return;
    if (!guardOnline()) return;
    const copy: Song = {
      ...song,
      id: uid(),
      userId: user.id,
      title: title?.trim() || (song.title.trim() || "Untitled Song") + " (copy)",
      // A copy always lands in the library — even when made from a private
      // setlist version (which carries setlistScope).
      setlistScope: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      sections: song.sections.map((s) => cloneSection(s)),
    };
    setSongs((prev) => [copy, ...prev]);
    lastSavedRef.current.set(copy.id, copy);
    hydratedIdsRef.current.add(copy.id);
    // New song → the editor opens it editable on touch (SongEditor isNewSong).
    // Cleared once the save lands; kept (as an unsaved draft) if it fails.
    newSongIdsRef.current.add(copy.id);
    // Switch view IMMEDIATELY (before the DB round trip): to the pending
    // destination when invoked from the unsaved-changes prompt, otherwise open
    // the copy itself. setView (not navigateTo) so the dirty original doesn't
    // re-trigger the unsaved prompt.
    setView(afterView ?? { kind: "editor", songId: copy.id });
    const result = await saveSongToDb(supabase, copy, user.id);
    if (result.ok) newSongIdsRef.current.delete(copy.id);
    if (!result.ok) {
      // Keep the copy open as an unsaved draft so the user can retry Save —
      // don't yank them back to the original.
      newSongIdsRef.current.add(copy.id);
      setDirtyIds((prev) => new Set(prev).add(copy.id));
      showToast("Copy opened but not saved — " + result.message);
      return;
    }
    showToast("Saved as copy");
  };

  // ── Private setlist versions: actions ──
  const persistOverrides = (list: SetlistOverride[]) => {
    setOverrides(list);
    if (user) { try { localStorage.setItem("wp-overrides-" + user.id, JSON.stringify(list)); } catch { /* quota */ } }
  };

  // The Team a setlist was opened from, while we're still inside that setlist
  // (its page, or a song opened from it) — carried so Back returns there.
  const teamOriginFor = (setlistId: string | undefined): string | undefined => {
    if (!setlistId) return undefined;
    if (view.kind === "folders" && view.subview === setlistId) return view.fromTeamId;
    if (view.kind === "editor" && view.setlistId === setlistId) return view.fromTeamId;
    return undefined;
  };

  // "Make my own version" of a setlist song. Reuses the Save-as-copy clone
  // (fresh ids for every section/line/chord, owned by me) but tags it with
  // setlistScope instead of adding it to the library, then records the
  // override so only I see it in this setlist's slot. Built from the editor's
  // live song, so any unsaved edits go INTO my version and the shared original
  // is reverted to its last saved state (never modified by this).
  const makePrivateVersion = async (folderId: string, live: Song) => {
    if (!user || !privateVersionsReady) return;
    if (!guardOnline()) return;
    const originalId = originalSlotId(folderId, live.id);
    if (overrideFor(folderId, originalId)) { showToast("You already have your own version of this song here"); return; }
    const now = Date.now();
    const version: Song = {
      ...live,
      id: uid(),
      userId: user.id,
      favorite: false,
      isDraft: false,
      setlistScope: folderId,
      createdAt: now,
      updatedAt: now,
      sections: live.sections.map((sec) => cloneSection(sec)),
    };
    const saved = await saveSongToDb(supabase, version, user.id);
    if (!saved.ok) { showToast("Couldn't create your version — " + saved.message); return; }
    const { error } = await supabase.from("setlist_song_overrides").insert({
      folder_id: folderId, original_song_id: originalId, user_id: user.id, override_song_id: version.id,
    });
    if (error) {
      // Don't leave an orphaned hidden song behind.
      await supabase.from("songs").delete().eq("id", version.id);
      logErr("create private version: override insert", error);
      showToast("Couldn't create your version — " + error.message);
      return;
    }
    // Revert any unsaved in-memory edits on the shared original.
    const last = lastSavedRef.current.get(originalId);
    setSongs((prev) => [version, ...prev.map((x) => (x.id === originalId && last ? last : x))]);
    setDirtyIds((prev) => { const n = new Set(prev); n.delete(originalId); return n; });
    lastSavedRef.current.set(version.id, version);
    hydratedIdsRef.current.add(version.id);
    persistOverrides([...overrides, { folderId, originalSongId: originalId, overrideSongId: version.id, usePresenter: false }]);
    setView({ kind: "editor", songId: version.id, setlistId: folderId, fromTeamId: teamOriginFor(folderId) });
    showToast("Your version is in My Versions — only you can see it");
  };

  // "Share with team": promote my version to the shared slot (server does it
  // atomically — see share_setlist_version). Original song untouched; other
  // members' private versions of this slot are re-pointed by the server.
  const sharePrivateVersion = async (folderId: string, versionId: string) => {
    if (!user) return;
    if (!guardOnline()) return;
    if (dirtyIds.has(versionId)) { showToast("Save your changes first, then share"); return; }
    const originalId = originalSlotId(folderId, versionId);
    const { error } = await supabase.rpc("share_setlist_version", { p_folder_id: folderId, p_original_song_id: originalId });
    if (error) { logErr("share private version", error); showToast("Couldn't share — " + error.message); return; }
    setFolderSongs((prev) => prev.map((fs) => (fs.folderId === folderId && fs.songId === originalId ? { ...fs, songId: versionId } : fs)));
    setSongs((prev) => prev.map((x) => (x.id === versionId ? { ...x, setlistScope: null, isDraft: false } : x)));
    persistOverrides(overrides.filter((o) => !(o.folderId === folderId && o.originalSongId === originalId)));
    const f = folders.find((x) => x.id === folderId);
    showToast(`Shared — everyone in "${f?.name ?? "this setlist"}" now sees your version`);
  };

  // "Play my version in presenter mode" for one slot (per user, synced).
  const setPresenterToggle = async (folderId: string, originalSongId: string, value: boolean) => {
    if (!user) return;
    if (!guardOnline()) return;
    const prev = overrides;
    persistOverrides(overrides.map((o) => (o.folderId === folderId && o.originalSongId === originalSongId ? { ...o, usePresenter: value } : o)));
    const { error } = await supabase.from("setlist_song_overrides").update({ use_in_presenter: value })
      .eq("folder_id", folderId).eq("original_song_id", originalSongId).eq("user_id", user.id);
    if (error) { logErr("presenter toggle", error); persistOverrides(prev); showToast("Couldn't change that — " + error.message); }
  };

  // Keep my version AND put it in my library (it stays my version here).
  const savePrivateVersionToLibrary = async (versionId: string) => {
    if (!user) return;
    if (!guardOnline()) return;
    const { error } = await supabase.from("songs").update({ setlist_scope: null }).eq("id", versionId).eq("user_id", user.id);
    if (error) { logErr("save private version to library", error); showToast("Couldn't save to library — " + error.message); return; }
    setSongs((prev) => prev.map((x) => (x.id === versionId ? { ...x, setlistScope: null } : x)));
    showToast("Saved to your library — still your version in this setlist");
  };

  // Back to the shared song: drop my override; delete the version too unless
  // it has been saved to my library.
  const discardPrivateVersion = async (folderId: string, versionId: string, stayOnSetlist = false) => {
    if (!user) return;
    if (!guardOnline()) return;
    const originalId = originalSlotId(folderId, versionId);
    const version = songs.find((x) => x.id === versionId);
    const { error } = await supabase.from("setlist_song_overrides").delete()
      .eq("folder_id", folderId).eq("original_song_id", originalId).eq("user_id", user.id);
    if (error) { logErr("discard private version", error); showToast("Couldn't discard — " + error.message); return; }
    if (version?.setlistScope) {
      await supabase.from("songs").delete().eq("id", versionId).eq("user_id", user.id);
      setSongs((prev) => prev.filter((x) => x.id !== versionId));
      setDirtyIds((prev) => { const n = new Set(prev); n.delete(versionId); return n; });
      try { localStorage.removeItem("wp-backup-" + versionId); } catch { /* ignore */ }
    }
    persistOverrides(overrides.filter((o) => !(o.folderId === folderId && o.overrideSongId === versionId)));
    if (!stayOnSetlist) setView({ kind: "editor", songId: originalId, setlistId: folderId, fromTeamId: teamOriginFor(folderId) });
    showToast(version?.setlistScope ? "Back to the shared song — your version was discarded" : "Back to the shared song — your version is still in your library");
  };

  const navigateTo = (newView: View) => {
    if (view.kind === "editor") {
      const songId = (view as { kind: "editor"; songId: string }).songId;
      if (dirtyIds.has(songId)) {
        setUnsavedModal({ pendingView: newView });
        return;
      }
    }
    setView(newView);
  };

  // opts.folderId: opened from a folder's song list → Back returns to that
  // folder (returnTo, same as the "+ Add Songs" flows; falls back to All Songs
  // if the folder is gone). Setlist opens are unchanged.
  const openSong = (id: string, opts?: { setlistId?: string; folderId?: string }) => { markSongOpened(id); navigateTo(songOpenView(id, opts)); };
  const songOpenView = (id: string, opts?: { setlistId?: string; folderId?: string }): Extract<View, { kind: "editor" }> =>
    ({ kind: "editor", songId: id, setlistId: opts?.setlistId, fromTeamId: teamOriginFor(opts?.setlistId), ...(opts?.folderId && !opts?.setlistId ? folderOrigin(opts.folderId) : {}) });

  // Touch: a song TAPPED open (library, folder/setlist list, team, search) lands
  // straight in the full-screen Performance view — the same state the ▶ button
  // sets — once per open. Mirrors handlePresentChange(true): the editor key is
  // pinned to the opened slot, and a setlist slot with "Play my version" ticked
  // opens my version. The editor mounts already presenting (initialPresenting),
  // exactly like crossing to the next setlist song in Performance. Exiting
  // Performance returns to the normal song view as today. Not for a brand-new
  // song (opens normally so it can be filled in), not on desktop, and not for
  // the normal view's setlist Prev/Next (openSong), which are not new opens.
  const openTappedSong = (target: Extract<View, { kind: "editor" }>) => {
    const touch = typeof navigator !== "undefined" && (navigator.maxTouchPoints ?? 0) > 0;
    if (!touch || view.kind === "editor" || newSongIdsRef.current.has(target.songId)) {
      navigateTo(target);
      return;
    }
    presentKeyRef.current = target.songId;
    const songId = target.setlistId ? presenterSongId(target.setlistId, target.songId) : target.songId;
    setPresentActive(true);
    setView({ ...target, songId });
  };
  const openSongTapped = (id: string, opts?: { setlistId?: string; folderId?: string }) => { markSongOpened(id); openTappedSong(songOpenView(id, opts)); };

  const handleImportPasted = (song: Song, aiIntent = false) => {
    if (!guardOnline()) return;
    // Stamp ownership so the song passes the All Songs filter (which keys on
    // userId === user.id) and appears immediately — no refresh needed. Preserve
    // any userId already set (e.g. the AI-chords path stamps it upstream).
    if (user && !song.userId) song = { ...song, userId: user.id };
    setSongs((prev) => [song, ...prev]);
    hydratedIdsRef.current.add(song.id);
    // New song → the editor opens it editable on touch (see SongEditor
    // isNewSong). Cleared once the save below lands, as saveSong does.
    newSongIdsRef.current.add(song.id);
    // AI Chords flow: mark this song so the editor auto-opens Generate Chords.
    if (aiIntent) setAiGenerateSongId(song.id);
    navigateTo({ kind: "editor", songId: song.id, ...folderOrigin(addTargetFolderId) });
    setPasteOpen(false);
    setPasteAiIntent(false);
    showToast(`Imported "${song.title}"`);
    // Folder flow: persist, then link to the target it was launched from.
    const target = addTargetFolderId;
    setAddTargetFolderId(null);
    if (user) {
      void (async () => {
        const r = await saveSongToDb(supabase, song, user.id);
        if (r.ok) newSongIdsRef.current.delete(song.id);
        if (r.ok) await linkSongsToTarget(target, [song.id]);
      })();
    }
  };

  // AI song search: find a library song whose title matches (case/space
  // insensitive), so the search result can offer "Open in library".
  const findSongInLibrary = (title: string): string | null => {
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
    const t = norm(title);
    if (!t) return null;
    const hit = librarySongs.find((s) => norm(s.title) === t);
    return hit ? hit.id : null;
  };

  // "Create with AI Chords" from a search result: build a song from the
  // identified lyrics + metadata, then route through the paste flow so the
  // editor opens and auto-launches Generate Chords.
  const handleSearchCreate = (result: SongSearchResult) => {
    const base = result.lyrics.trim() ? parseSongText(result.lyrics) : makeNewSong();
    const song: Song = {
      ...base,
      id: uid(),
      userId: user?.id,
      title: result.title || base.title,
      artist: result.artist || "",
      key: result.key || base.key || "C",
      capo: base.capo ?? null,
      favorite: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    setSearchOpen(false);
    handleImportPasted(song, true);
  };

  const handleImport = async (inputFile: File, linkTargetOverride?: string | null) => {
    if (!guardOnline()) return;
    // Folder flow: link newly-saved songs to the folder/setlist "+ Add Songs" was
    // launched from. When importing multiple files at once the caller passes the
    // target explicitly (it captures + clears it once for the whole batch); for a
    // single import we capture-and-clear here so a later unrelated import can't
    // reuse it.
    let linkTarget: string | null;
    if (linkTargetOverride !== undefined) {
      linkTarget = linkTargetOverride;
    } else {
      linkTarget = addTargetFolderId;
      setAddTargetFolderId(null);
    }
    // Defense-in-depth for the mobile "could not read file" bug: detach the bytes
    // from the <input>-backed File synchronously, before any await. On iOS Safari /
    // Android WebView, clearing the input's value can revoke the original File's
    // backing store mid-upload; a freshly-constructed File is independent of the
    // input element, so it stays readable for the fetch upload / file.text() reads.
    const file = new File([inputFile], inputFile.name, { type: inputFile.type, lastModified: inputFile.lastModified });
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (ext === "worship") {
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        // Setlist bundle: import every song into the library, then rebuild the
        // setlist (folder + ordered folder_songs) those songs belonged to.
        if (data.type === "worship-setlist-bundle" && Array.isArray(data.songs)) {
          const setlistName = (typeof data.setlist?.name === "string" && data.setlist.name.trim()) || "Imported setlist";
          const imported: Song[] = data.songs.map((s: Song) => ({
            ...s,
            id: uid(),
            userId: user?.id,
            sections: (s.sections ?? []).map(sec => cloneSection(sec)),
            favorite: false,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }));
          for (const s of imported) hydratedIdsRef.current.add(s.id);
          setSongs(prev => [...imported, ...prev]);
          if (!user) {
            showToast("Imported " + imported.length + " songs from " + setlistName);
            navigateTo({ kind: "library", filter: "all" });
            return;
          }
          let failed = 0;
          for (const s of imported) {
            try { const r = await saveSongToDb(supabase, s, user.id); if (!r.ok) failed++; } catch { failed++; }
          }
          await linkSongsToTarget(linkTarget, imported.map((s) => s.id));
          const folder = await createFolder(setlistName, "setlist", null);
          if (folder) {
            // Insert with explicit positions so the saved order matches the
            // bundle — addSongToFolder derives position from (stale) state, which
            // would collide when looping over a freshly-created empty folder.
            const newRows: FolderSong[] = [];
            for (let i = 0; i < imported.length; i++) {
              const { data: r, error } = await supabase.rpc("add_song_to_folder", { p_folder_id: folder.id, p_song_id: imported[i].id, p_position: i });
              if (error) { logErr("import bundle: add song to folder", error); continue; }
              const row = r as { id: string; folder_id: string; song_id: string; position: number };
              newRows.push({ id: row.id, folderId: row.folder_id, songId: row.song_id, position: row.position });
            }
            if (newRows.length) setFolderSongs(prev => [...prev, ...newRows]);
            // New setlists start undated — restore the bundle's service date, if any.
            const bundleDate = typeof data.setlist?.date === "string" ? data.setlist.date : null;
            if (bundleDate) await updateFolderDate(folder.id, bundleDate);
          }
          showToast("Imported " + imported.length + " songs from " + setlistName);
          if (folder) navigateTo({ kind: "folders", subview: folder.id });
          else navigateTo({ kind: "library", filter: "all" });
          if (failed) showToast(failed + " of " + imported.length + " songs failed to save");
          return;
        }
        if (data.wpFormat === "worship-plus" && Array.isArray(data.songs)) {
          const imported: Song[] = data.songs.map((s: Song) => ({
            ...s,
            id: uid(),
            userId: user?.id,
            sections: s.sections.map(sec => cloneSection(sec)),
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }));
          for (const s of imported) hydratedIdsRef.current.add(s.id);
          setSongs(prev => [...imported, ...prev]);
          showToast("Imported " + imported.length + " songs");
          navigateTo({ kind: "library", filter: "all" });
          if (user) {
            let failed = 0;
            for (const s of imported) {
              try { const r = await saveSongToDb(supabase, s, user.id); if (!r.ok) failed++; } catch { failed++; }
            }
            await linkSongsToTarget(linkTarget, imported.map((s) => s.id));
            if (failed) showToast(failed + " of " + imported.length + " failed to save");
          }
        } else {
          showToast("Unrecognized .worship file format");
        }
      } catch { showToast("Could not read .worship file"); }
      return;
    }
    // Plain-text formats read on the client; binary/zip/pdf formats are sent to
    // /api/extract-text for server-side text extraction. Both then run through
    // the same chord-chart parser.
    // Text formats parse on the client; ChordPro/OnSong are text + inline
    // [chords] and route straight through parseSongText (which handles ChordPro
    // directives, [Section] headers, and word-anchored inline chords).
    const TEXT_EXTS = ["txt", "chopro", "cho", "onsong"];
    const EXTRACT_EXTS = ["docx", "pdf", "pptx", "sbp", "sbpbackup", "rtf"];
    let text: string;
    let pdfPages: string[] | undefined;
    try {
      if (TEXT_EXTS.includes(ext)) {
        text = await file.text();
      } else if (EXTRACT_EXTS.includes(ext)) {
        const fd = new FormData();
        fd.append("file", file);
        const res = await fetch("/api/extract-text", { method: "POST", body: fd });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showToast(typeof data?.error === "string" ? data.error : `Could not read .${ext} file`);
          return;
        }
        text = String(data.text ?? "");
        if (Array.isArray(data.pages)) pdfPages = data.pages.map((p: unknown) => String(p ?? ""));
      } else {
        showToast(`.${ext} import isn't supported`);
        return;
      }
    } catch {
      showToast("Could not read file");
      return;
    }
    // .sbp / .sbpbackup arrive as the unzipped dataFile.txt (version line + JSON).
    // A SongBook Pro export holds 1..N songs + sets (setlists) + folders, so we
    // import ALL of them and recreate each set/folder — not just the first song.
    if (ext === "sbp" || ext === "sbpbackup") {
      let bundle: ReturnType<typeof parseSbp>;
      try { bundle = parseSbp(text); } catch { showToast("Could not parse file"); return; }
      const parsedSongs = bundle.songs;
      if (!parsedSongs.length) { showToast("No songs found in file"); return; }

      // Dedup by name + normalized content against the existing library so a
      // re-import doesn't double-add. The signature ignores ids/timestamps and
      // keys on title + each line's lyric + chord names.
      const sig = songSignature;
      const existingBySig = new Map<string, string>();
      for (const s of librarySongs) existingBySig.set(sig(s), s.id);

      // Map SongBook Pro Id → the resolved W+ song id (reused or newly created).
      const idMap = new Map<string, string>();
      const toCreate: Song[] = [];
      const resolved: { sbpId: string | null; id: string; title: string; created: boolean }[] = [];
      for (const { sbpId, song } of parsedSongs) {
        const stamped: Song = { ...song, userId: user?.id, favorite: false, createdAt: Date.now(), updatedAt: Date.now() };
        const s = sig(stamped);
        const existingId = existingBySig.get(s);
        if (existingId) {
          resolved.push({ sbpId, id: existingId, title: song.title, created: false });
          if (sbpId) idMap.set(sbpId, existingId);
        } else {
          const fresh: Song = { ...stamped, id: uid() };
          toCreate.push(fresh);
          existingBySig.set(s, fresh.id); // also dedup within this same import
          resolved.push({ sbpId, id: fresh.id, title: song.title, created: true });
          if (sbpId) idMap.set(sbpId, fresh.id);
        }
      }

      const hasSetlists = bundle.setlists.some((sl) => sl.items.length > 0);
      const hasFolders = bundle.folders.some((f) => f.sbpIds.length > 0);

      // Each SBP set → its song ids in set order (deduped); empty sets dropped so
      // they can never become empty setlists.
      const setOrders = bundle.setlists
        .map((sl) => ({
          name: sl.name?.trim() || "",
          ids: dedupeIds(sl.items.map((it) => (it.sbpId ? idMap.get(it.sbpId) : undefined)).filter((v): v is string => !!v)),
        }))
        .filter((sl) => sl.ids.length > 0);
      const pending: SbpPending = {
        toCreate, resolved, idMap, folders: bundle.folders, setOrders, linkTarget,
        baseName: file.name.replace(/\.[^.]+$/, ""),
      };

      // Single song, no sets/folders → preserve the old single-import UX.
      if (parsedSongs.length === 1 && !hasSetlists && !hasFolders) {
        for (const s of toCreate) hydratedIdsRef.current.add(s.id);
        if (toCreate.length) setSongs((prev) => [...toCreate, ...prev]);
        const r0 = resolved[0];
        navigateTo({ kind: "editor", songId: r0.id, ...folderOrigin(linkTarget) });
        showToast(r0.created ? `Imported "${r0.title}"` : `"${r0.title}" is already in your library`);
        // Folder flow: a reused song is already persisted; a freshly-created one
        // must finish saving before the link RPC (FK on song_id), so await it.
        if (r0.created && user) {
          const c = toCreate[0];
          if (c) { await saveSongToDb(supabase, c, user.id); }
        }
        await linkSongsToTarget(linkTarget, [r0.id]);
        return;
      }

      // WHERE do the file's set(s) go? Decided BEFORE anything is saved, so the
      // user never gets a surprise second setlist:
      //  • launched from a setlist's "+ Add Songs" → straight into THAT setlist
      //    (no prompt — the user already picked it);
      //  • no sets in the file → nothing to decide;
      //  • otherwise → ask (existing setlist / new setlist / library only), with
      //    the setlist currently open preselected when there is one.
      const targetFolder = linkTarget ? folders.find((f) => f.id === linkTarget) : undefined;
      if (!setOrders.length) { await finishSbpImport(pending, { kind: "library" }); return; }
      if (targetFolder?.type === "setlist") { await finishSbpImport(pending, { kind: "existing", folderId: targetFolder.id }); return; }
      setSbpChoices((prev) => [...prev, pending]);
      return;
    }

    // Multi-song PDF (a songbook / setlist printout): split on song boundaries
    // recovered from the page text, then let the user review before saving.
    // One detected song → the cleaned chunk falls through to the normal path.
    if (ext === "pdf" && pdfPages) {
      const chunks = splitMultiSongText(pdfPages);
      if (chunks.length > 1) {
        const parsedSongs = chunks.map((c) => parseSongText(c));
        setPendingSplits((prev) => [...prev, { fileName: file.name, songs: parsedSongs, wholeText: text, linkTarget }]);
        return;
      }
      if (chunks.length === 1) text = chunks[0];
    }

    try {
      const parsed = { ...parseSongText(text), userId: user?.id };
      hydratedIdsRef.current.add(parsed.id);
      setSongs((prev) => [parsed, ...prev]);
      navigateTo({ kind: "editor", songId: parsed.id, ...folderOrigin(linkTarget) });
      // PDF/Word go through best-effort text extraction (chords/sections can need
      // touch-up); set that expectation in the success toast. .txt/ChordPro are
      // faithful, so they get the plain confirmation.
      const bestEffort = ext === "pdf" || ext === "docx";
      showToast(
        bestEffort
          ? `Imported "${parsed.title}" — PDF/Word import is best-effort; chords & sections may need touch-up`
          : `Imported "${parsed.title}"`,
      );
      // Folder flow: persist, then link to the target (FK on song_id needs the
      // save committed first, so await it).
      if (user) {
        await saveSongToDb(supabase, parsed, user.id);
        await linkSongsToTarget(linkTarget, [parsed.id]);
      }
    } catch {
      showToast("Could not parse file");
    }
  };

  // Second half of the .sbp import, once we know where its set(s) go (see the
  // decision in handleImport). Adds + saves the new songs, links them to the
  // folder the import was launched from, places the set(s) per `choice`, and
  // recreates the file's plain folders. Setlists are only ever created for
  // `choice.kind === "new"`, and never empty.
  const finishSbpImport = async (p: SbpPending, choice: SbpSetlistChoice) => {
    const { toCreate, resolved, idMap } = p;
    for (const s of toCreate) hydratedIdsRef.current.add(s.id);
    if (toCreate.length) setSongs((prev) => [...toCreate, ...prev]);
    if (!user) {
      showToast(`Imported ${toCreate.length} song${toCreate.length === 1 ? "" : "s"}`);
      navigateTo({ kind: "library", filter: "all" });
      return;
    }

    // Persist the new songs (the folder_songs RPC has an FK on song_id).
    let failed = 0;
    for (const s of toCreate) {
      try { const r = await saveSongToDb(supabase, s, user.id); if (!r.ok) failed++; } catch { failed++; }
    }

    // Set songs first (in set order), then any other songs from the file.
    const allIds = resolved.map((r) => r.id);
    const setFirst = dedupeIds([...p.setOrders.flatMap((sl) => sl.ids), ...allIds]);

    // Launched from a plain folder's "+ Add Songs": every song goes in there,
    // as before. (A setlist target is handled by choice "existing" below, so
    // songs are never linked twice.)
    const target = p.linkTarget ? folders.find((f) => f.id === p.linkTarget) : undefined;
    if (p.linkTarget && target?.type !== "setlist") await linkSongsToTarget(p.linkTarget, allIds);

    // NOTE: folder_songs has no per-entry key/capo column (unique per (folder,
    // song)), so SongBook Pro's keyOfset/Capo per entry can't be persisted —
    // songs go in at base key.
    const addInOrder = async (folderId: string, ids: string[]) => {
      const rows: FolderSong[] = [];
      for (let i = 0; i < ids.length; i++) {
        const { data: r, error } = await supabase.rpc("add_song_to_folder", { p_folder_id: folderId, p_song_id: ids[i], p_position: i });
        if (error) { logErr("import .sbp: add song to folder", error); continue; }
        if (!r) continue;
        const row = r as { id: string; folder_id: string; song_id: string; position: number };
        rows.push({ id: row.id, folderId: row.folder_id, songId: row.song_id, position: row.position });
      }
      if (rows.length) setFolderSongs((prev) => [...prev, ...rows]);
    };

    let where = "";
    let landOn: string | null = null;
    if (choice.kind === "existing") {
      // Append after what's already in the setlist (bulkAdd skips duplicates).
      await bulkAddSongsToSetlist(setFirst, choice.folderId);
      const f = folders.find((x) => x.id === choice.folderId);
      where = ` into "${f?.name ?? "setlist"}"`;
      landOn = choice.folderId;
    } else if (choice.kind === "new") {
      const made: string[] = [];
      for (let i = 0; i < p.setOrders.length; i++) {
        const sl = p.setOrders[i];
        const name = (choice.names[i] ?? "").trim() || sl.name || p.baseName || "Imported setlist";
        const folder = await createFolder(name, "setlist", null);
        if (!folder) continue;
        await addInOrder(folder.id, sl.ids);
        landOn ??= folder.id;
        made.push(`"${name}"`);
      }
      if (made.length) where = ` into new setlist${made.length === 1 ? "" : "s"} ${made.join(", ")}`;
    }

    let foldersMade = 0;
    for (const f of p.folders) {
      const ids = dedupeIds(f.sbpIds.map((id) => idMap.get(id)).filter((v): v is string => !!v));
      if (!ids.length) continue;
      const folder = await createFolder(f.name?.trim() || "Imported folder", "folder", null);
      if (!folder) continue;
      await addInOrder(folder.id, ids);
      foldersMade++;
    }

    const reused = resolved.filter((r) => !r.created).length;
    showToast(
      `Imported ${toCreate.length} song${toCreate.length === 1 ? "" : "s"}${where}` +
        (foldersMade ? ` and ${foldersMade} folder${foldersMade === 1 ? "" : "s"}` : "") +
        (reused ? ` (${reused} already in library)` : ""),
    );
    if (failed) showToast(`${failed} of ${toCreate.length} songs failed to save`);
    navigateTo(landOn ? { kind: "folders", subview: landOn } : (folderOrigin(p.linkTarget).returnTo ?? { kind: "library", filter: "all" }));
  };

  // Confirm handler for the multi-song review sheet. Mirrors the .sbp multi-song
  // path: dedup against the library by content signature, add the new songs,
  // persist, then link every resolved song to the folder/setlist the import
  // was launched from (in order).
  const importReviewedSongs = async (
    pending: { linkTarget: string | null },
    chosen: Song[],
  ) => {
    setPendingSplits((prev) => prev.slice(1));
    const existingBySig = new Map<string, string>();
    for (const s of librarySongs) existingBySig.set(songSignature(s), s.id);
    const toCreate: Song[] = [];
    const resolvedIds: string[] = [];
    for (const song of chosen) {
      const now = Date.now();
      const stamped: Song = { ...song, userId: user?.id, favorite: false, createdAt: now, updatedAt: now };
      const sig = songSignature(stamped);
      const existingId = existingBySig.get(sig);
      if (existingId) { resolvedIds.push(existingId); continue; }
      const fresh: Song = { ...stamped, id: uid() };
      toCreate.push(fresh);
      existingBySig.set(sig, fresh.id);
      resolvedIds.push(fresh.id);
    }
    for (const s of toCreate) hydratedIdsRef.current.add(s.id);
    if (toCreate.length) setSongs((prev) => [...toCreate, ...prev]);

    let failed = 0;
    if (user) {
      for (const s of toCreate) {
        try { const r = await saveSongToDb(supabase, s, user.id); if (!r.ok) failed++; } catch { failed++; }
      }
      await linkSongsToTarget(pending.linkTarget, resolvedIds);
    }
    const reused = resolvedIds.length - toCreate.length;
    showToast(
      `Imported ${toCreate.length} song${toCreate.length === 1 ? "" : "s"}` +
        (reused ? ` (${reused} already in library)` : "") +
        " — PDF import is best-effort; chords & sections may need touch-up",
    );
    if (failed) showToast(`${failed} of ${toCreate.length} songs failed to save`);
    if (resolvedIds.length === 1) navigateTo({ kind: "editor", songId: resolvedIds[0], ...folderOrigin(pending.linkTarget) });
    else navigateTo(folderOrigin(pending.linkTarget).returnTo ?? { kind: "library", filter: "all" });
  };

  // "Import as one song instead" — the pre-split behaviour, for when the split
  // guessed wrong.
  const importSplitAsOne = async (pending: { wholeText: string; linkTarget: string | null }) => {
    setPendingSplits((prev) => prev.slice(1));
    const parsed = { ...parseSongText(pending.wholeText), userId: user?.id };
    hydratedIdsRef.current.add(parsed.id);
    setSongs((prev) => [parsed, ...prev]);
    navigateTo({ kind: "editor", songId: parsed.id, ...folderOrigin(pending.linkTarget) });
    showToast(`Imported "${parsed.title}"`);
    if (user) {
      await saveSongToDb(supabase, parsed, user.id);
      await linkSongsToTarget(pending.linkTarget, [parsed.id]);
    }
  };

  const handleSignOut = async () => {
    // Wipe the offline library cache so it's never readable on this (possibly
    // shared) device after logout. The next different login also re-checks via
    // cacheEnsureUser(), so this is belt-and-suspenders.
    await clearCache();
    await supabase.auth.signOut();
    router.replace("/login");
  };

  // Shared print trigger: applies the @page size from settings, swaps the doc
  // title (browsers seed the "Save as PDF" filename from it), prints, then
  // restores the title. Used for single-song and whole-setlist print alike.
  const triggerPrint = (docTitle: string) => {
    const existing = document.getElementById("wp-print-page-size");
    if (existing) existing.remove();
    const style = document.createElement("style");
    style.id = "wp-print-page-size";
    style.textContent = "@page { size: " + (settings.printLayout === "A4" ? "A4" : "letter") + " " + (settings.printOrientation ?? "portrait") + "; margin: 0.6in; }";
    document.head.appendChild(style);
    const prevTitle = document.title;
    document.title = docTitle || "Worship+";
    const restore = () => { document.title = prevTitle; window.removeEventListener("afterprint", restore); };
    window.addEventListener("afterprint", restore);
    // On iOS this is called synchronously from the Print tap (see printSetlist /
    // the preview's Print button): iOS Safari only honours print() inside a
    // user gesture.
    window.print();
    // Fallback restore for browsers that don't reliably fire afterprint. On iOS
    // print() returns while its print sheet is still open, so wait long enough
    // to keep the song / setlist name for "Save to Files".
    setTimeout(restore, isIOS() ? 60000 : 1000);
  };

  const handlePrint = () => {
    if (!activeSong) return;
    triggerPrint(activeSong.title.trim() || "Untitled Song");
  };

  // ─── Folder / Setlist CRUD ────────────────────────────────────────────────

  const createFolder = async (name: string, type: "folder" | "setlist", groupId: string | null = null): Promise<Folder | null> => {
    if (!guardOnline()) return null;
    // Setlists are Personal+; plain folders are ungated. Single chokepoint for
    // every setlist-creation path (sidebar, FoldersView, bundle import).
    if (type === "setlist" && !gate.canUse("setlists")) {
      setUpgradeModal({ reason: "Setlists" });
      return null;
    }
    showToast("Creating...");
    if (!user) return null;
    try {
      const insertData: Record<string, unknown> = { user_id: user.id, name, type };
      // New setlists start with NO service date ("Set date") — the owner picks it.
      if (type === "setlist" && groupId) insertData.group_id = groupId;
      const { data, error } = await supabase
        .from("folders")
        .insert(insertData)
        .select()
        .single();
      if (error) { showToast("Insert error: " + error.message + " code:" + error.code); return null; }
      const f: Folder = {
        id: data.id,
        name: data.name,
        type: data.type ?? "folder",
        createdAt: new Date(data.created_at).getTime(),
        date: data.date ?? undefined,
        groupId: data.group_id ?? null,
        ownerId: data.user_id ?? user.id,
      };
      setFolders((prev) => [...prev, f]);
      return f;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (e: any) {
      showToast("Catch: " + e.message);
      return null;
    }
  };

  const updateFolderDate = async (id: string, date: string | null): Promise<void> => {
    if (!guardOnline()) return;
    setFolders(prev => prev.map(f => f.id === id ? { ...f, date: date ?? undefined } : f));
    const { error } = await supabase.from("folders").update({ date }).eq("id", id);
    if (error) logErr("update folder date", error);
  };

  // Reassign a setlist's team (folders.group_id). null = back to Personal.
  // Optimistic: the same `folders` state drives the personal Overview (!groupId)
  // and the team view (groupId === team), so the row moves between views at once.
  // With multi-team sharing (setlist_teams), the chip swaps only the primary
  // team; "Personal" removes every team link.
  const assignSetlistToTeam = (setlistId: string, newGroupId: string | null): void => {
    if (!guardOnline()) return;
    const prev = folders;
    const cur = folders.find((f) => f.id === setlistId);
    const oldIds = folderTeamIds(cur);
    const nextIds = newGroupId ? [newGroupId, ...oldIds.filter((id) => id !== cur?.groupId && id !== newGroupId)] : [];
    setFolders((p) => p.map((f) => f.id === setlistId ? { ...f, groupId: newGroupId, teamIds: nextIds } : f));
    void (async () => {
      if (!newGroupId && setlistTeamsReady && oldIds.length) {
        const { error: unlinkErr } = await supabase.from("setlist_teams").delete().eq("setlist_id", setlistId);
        if (unlinkErr) {
          logErr("unshare setlist from teams", unlinkErr);
          showToast("Couldn't stop sharing: " + unlinkErr.message);
          setFolders(prev);
          return;
        }
      }
      const { error } = await supabase.from("folders").update({ group_id: newGroupId }).eq("id", setlistId);
      if (error) {
        logErr("share setlist with team", error);
        showToast("Couldn't share setlist: " + error.message);
        setFolders(prev);
        return;
      }
      if (newGroupId) {
        const teamName = groups.find((g) => g.id === newGroupId)?.name ?? "team";
        const count = groupMembers.filter((m) => m.groupId === newGroupId).length;
        showToast(`Shared with ${teamName} · ${count} ${count === 1 ? "member" : "members"} can now see it`);
      } else {
        showToast("Stopped sharing — Personal only");
      }
    })();
  };

  // Share a setlist with exactly these teams (Share sheet → team picker).
  // After the migration: add/remove setlist_teams rows (the server keeps
  // folders.group_id on one of them). Before it: at most one team, through
  // folders.group_id as today. Resolves true when saved.
  const setSetlistTeams = async (setlistId: string, teamIds: string[]): Promise<boolean> => {
    if (!guardOnline()) return false;
    const cur = folders.find((f) => f.id === setlistId);
    if (!cur) return false;
    const oldIds = folderTeamIds(cur);
    const want = [...new Set(teamIds)];
    if (!setlistTeamsReady) {
      if (want.length > 1) return false;
      if ((want[0] ?? null) !== (cur.groupId ?? null)) assignSetlistToTeam(setlistId, want[0] ?? null);
      return true;
    }
    const add = want.filter((id) => !oldIds.includes(id));
    const remove = oldIds.filter((id) => !want.includes(id));
    if (!add.length && !remove.length) return true;
    const prev = folders;
    const nextIds = [...oldIds.filter((id) => want.includes(id)), ...add];
    const primary = cur.groupId && nextIds.includes(cur.groupId) ? cur.groupId : (nextIds[0] ?? null);
    setFolders((p) => p.map((f) => f.id === setlistId ? { ...f, groupId: primary, teamIds: nextIds } : f));
    // Add first, then remove: the setlist never passes through "no team".
    if (add.length) {
      const { error } = await supabase.from("setlist_teams").insert(add.map((team_id) => ({ setlist_id: setlistId, team_id })));
      if (error) {
        logErr("share setlist with teams", error);
        showToast("Couldn't share setlist: " + error.message);
        setFolders(prev);
        return false;
      }
    }
    if (remove.length) {
      const { error } = await supabase.from("setlist_teams").delete().eq("setlist_id", setlistId).in("team_id", remove);
      if (error) {
        logErr("unshare setlist from teams", error);
        showToast("Couldn't remove a team: " + error.message);
        const { data } = await supabase.from("setlist_teams").select("team_id, created_at").eq("setlist_id", setlistId).order("created_at", { ascending: true });
        const ids = (data ?? []).map((r: { team_id: string }) => r.team_id);
        setFolders((p) => p.map((f) => f.id === setlistId ? { ...f, teamIds: ids, groupId: f.groupId && ids.includes(f.groupId) ? f.groupId : (ids[0] ?? null) } : f));
        return false;
      }
    }
    // The server picks the primary team (folders.group_id); mirror it.
    const { data: row } = await supabase.from("folders").select("group_id").eq("id", setlistId).maybeSingle();
    if (row) setFolders((p) => p.map((f) => f.id === setlistId ? { ...f, groupId: (row as { group_id: string | null }).group_id ?? null } : f));
    if (want.length) {
      const members = new Set(groupMembers.filter((m) => want.includes(m.groupId) && m.userId).map((m) => m.userId));
      const teamWord = want.length === 1 ? (groups.find((g) => g.id === want[0])?.name ?? "1 team") : `${want.length} teams`;
      showToast(`Shared with ${teamWord} · ${members.size} ${members.size === 1 ? "person" : "people"} see it live`);
    } else {
      showToast("Stopped sharing — Personal only");
    }
    return true;
  };

  const addSetlistEvent = async (folderId: string, ev: { label: string; eventDate: string; eventType: "rehearsal" | "event" }): Promise<void> => {
    if (!guardOnline()) return;
    const { data, error } = await supabase
      .from("setlist_events")
      .insert({ folder_id: folderId, label: ev.label, event_date: ev.eventDate, event_type: ev.eventType })
      .select()
      .single();
    if (error) { logErr("add setlist event", error); showToast("Couldn't add event: " + error.message); return; }
    const r = data as { id: string; folder_id: string; label: string; event_date: string; event_type: string };
    setSetlistEvents((prev) => [...prev, {
      id: r.id, folderId: r.folder_id, label: r.label, eventDate: r.event_date,
      eventType: (r.event_type === "rehearsal" ? "rehearsal" : "event") as "rehearsal" | "event",
    }]);
  };

  const updateSetlistEvent = async (id: string, ev: { label: string; eventDate: string; eventType: "rehearsal" | "event" }): Promise<void> => {
    if (!guardOnline()) return;
    const { error } = await supabase
      .from("setlist_events")
      .update({ label: ev.label, event_date: ev.eventDate, event_type: ev.eventType })
      .eq("id", id);
    if (error) { logErr("update setlist event", error); showToast("Couldn't update event: " + error.message); return; }
    setSetlistEvents((prev) => prev.map((e) => (e.id === id
      ? { ...e, label: ev.label, eventDate: ev.eventDate, eventType: ev.eventType }
      : e)));
  };

  const deleteSetlistEvent = (id: string): void => {
    if (!guardOnline()) return;
    const prev = setlistEvents;
    const ev = setlistEvents.find((e) => e.id === id);
    setSetlistEvents((p) => p.filter((e) => e.id !== id));
    showUndoToast(
      ev ? `Removed "${ev.label}"` : "Event removed",
      () => setSetlistEvents(prev),
      async () => {
        const { error } = await supabase.from("setlist_events").delete().eq("id", id);
        if (error) { logErr("delete setlist event", error); showToast("Couldn't remove event: " + error.message); setSetlistEvents(prev); }
      },
    );
  };

  // ── Song reference links ────────────────────────────────────────────────────
  const addSongLink = async (songId: string, url: string, title: string): Promise<void> => {
    if (!guardOnline()) return;
    if (!user) return;
    const maxPos = songLinks.filter((l) => l.songId === songId).reduce((m, l) => Math.max(m, l.position), -1);
    const { data, error } = await supabase
      .from("song_links")
      .insert({ song_id: songId, user_id: user.id, url, title: title || null, position: maxPos + 1 })
      .select()
      .single();
    if (error) { logErr("add song link", error); showToast("Couldn't add link: " + error.message); return; }
    const r = data as { id: string; song_id: string; user_id: string | null; url: string; title: string | null; position: number | null };
    setSongLinks((prev) => [...prev, { id: r.id, songId: r.song_id, userId: r.user_id ?? null, url: r.url, title: r.title ?? null, position: r.position ?? 0 }]);
  };

  const updateSongLink = async (id: string, patch: { url?: string; title?: string }): Promise<void> => {
    if (!guardOnline()) return;
    const prev = songLinks;
    const dbPatch: Record<string, unknown> = {};
    if (patch.url !== undefined) dbPatch.url = patch.url;
    if (patch.title !== undefined) dbPatch.title = patch.title || null;
    setSongLinks((p) => p.map((l) => l.id === id
      ? { ...l, ...(patch.url !== undefined ? { url: patch.url } : {}), ...(patch.title !== undefined ? { title: patch.title || null } : {}) }
      : l));
    const { error } = await supabase.from("song_links").update(dbPatch).eq("id", id);
    if (error) { logErr("update song link", error); showToast("Couldn't save link: " + error.message); setSongLinks(prev); }
  };

  const deleteSongLink = (id: string): void => {
    if (!guardOnline()) return;
    const prev = songLinks;
    const link = songLinks.find((l) => l.id === id);
    setSongLinks((p) => p.filter((l) => l.id !== id));
    showUndoToast(
      link ? `Removed "${link.title?.trim() || "link"}"` : "Link removed",
      () => setSongLinks(prev),
      async () => {
        const { error } = await supabase.from("song_links").delete().eq("id", id);
        if (error) { logErr("delete song link", error); showToast("Couldn't remove link: " + error.message); setSongLinks(prev); }
      },
    );
  };

  const reorderSongLinks = async (songId: string, orderedIds: string[]): Promise<void> => {
    if (!guardOnline()) return;
    const prev = songLinks;
    const posById = new Map(orderedIds.map((id, i) => [id, i] as const));
    setSongLinks((p) => p.map((l) => (l.songId === songId && posById.has(l.id)) ? { ...l, position: posById.get(l.id)! } : l));
    const results = await Promise.all(orderedIds.map((id, i) => supabase.from("song_links").update({ position: i }).eq("id", id)));
    const failed = results.find((r) => r.error);
    if (failed?.error) { logErr("reorder song links", failed.error); showToast("Couldn't save order: " + failed.error.message); setSongLinks(prev); }
  };

  const createGroup=async(name:string):Promise<Group|null>=>{
    if(!user)return null;
    if(!guardOnline())return null;
    const{data,error}=await supabase.rpc("create_worship_group",{group_name:name});
    if(error){logErr("create group",error);showToast("Error: "+error.message);return null;}
    const r=data as{id:string;name:string;invite_token:string;created_at:string};
    const g:Group={id:r.id,name:r.name,inviteToken:r.invite_token??"",createdAt:new Date(r.created_at).getTime()};
    setGroups(p=>[...p,g]);
    setGroupMembers(p=>[...p,{id:uid(),groupId:g.id,userId:user.id,role:"leader",displayName:profile?.full_name??null,instrument:null,instrumentDetail:null,status:"joined",email:profile?.email??null}]);
    return g;
  };
  const updateGroupName = async (groupId: string, name: string): Promise<void> => {
    if (!guardOnline()) return;
    setGroups(p => p.map(g => g.id === groupId ? { ...g, name } : g));
    const { error } = await supabase.from("groups").update({ name }).eq("id", groupId);
    if (error) { logErr("update group name", error); showToast("Couldn't rename team: " + error.message); }
  };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const addGroupMember=async(groupId:string,displayName:string,role:string,instrument:string,instrumentDetail:string):Promise<void>=>{
    if(!guardOnline())return;
    const{data,error}=await supabase.rpc("add_group_member",{p_group_id:groupId,p_display_name:displayName,p_role:role,p_instrument:instrument,p_instrument_detail:instrumentDetail});
    if(error){showToast("Error: "+error.message);return;}
    const r=data as any;
    setGroupMembers(prev=>[...prev,{id:r.id,groupId:r.group_id,userId:r.user_id??null,role:r.role,displayName:r.display_name??null,instrument:r.instrument??null,instrumentDetail:r.instrument_detail??null,status:r.status??"pending",email:null,sortIndex:r.sort_index??null}]);
  };
  /* eslint-enable @typescript-eslint/no-explicit-any */
  const shareGroupSong=async(groupId:string,songId:string):Promise<void>=>{
    if(!guardOnline())return;
    const{data,error}=await supabase.rpc("add_song_to_group",{p_group_id:groupId,p_song_id:songId});
    if(error){logErr("share song",error);showToast("Error: "+error.message);return;}
    // add_song_to_group returns null when the (group_id, song_id) row already
    // exists ("on conflict do nothing") — treat as a no-op, not a row to deref.
    if(!data){showToast("Already in this group");return;}
    const r=data as{id:string;group_id:string;song_id:string};
    setGroupSongs(prev=>[...prev,{id:r.id,groupId:r.group_id,songId:r.song_id}]);
  };
  // Remove a song from a team: optimistic, with an Undo toast — the delete is
  // only sent when the toast expires (Undo just restores the row).
  const unshareGroupSong=async(groupId:string,songId:string):Promise<void>=>{
    if(!guardOnline())return;
    const prev=groupSongs;
    const title=songs.find(s=>s.id===songId)?.title;
    setGroupSongs(p=>p.filter(gs=>!(gs.groupId===groupId&&gs.songId===songId)));
    showUndoToast(
      title?`Removed "${title}" from team`:"Removed from team",
      ()=>setGroupSongs(prev),
      async()=>{
        const{error}=await supabase.from("group_songs").delete().eq("group_id",groupId).eq("song_id",songId);
        if(error){logErr("unshare group song",error);showToast("Couldn't unshare song: "+error.message);setGroupSongs(prev);}
      },
    );
  };
  const deleteGroup=async(groupId:string):Promise<boolean>=>{
    if(!guardOnline())return false;
    const snapshot={groups,groupMembers,groupSongs,folders};
    setGroups(p=>p.filter(g=>g.id!==groupId));
    setGroupMembers(p=>p.filter(m=>m.groupId!==groupId));
    setGroupSongs(p=>p.filter(gs=>gs.groupId!==groupId));
    setFolders(p=>p.map(f=>{ const ids=folderTeamIds(f).filter(x=>x!==groupId); return f.groupId===groupId||(f.teamIds??[]).includes(groupId)?{...f,groupId:f.groupId===groupId?(ids[0]??null):f.groupId,teamIds:ids}:f; }));
    const{error}=await supabase.from("groups").delete().eq("id",groupId);
    if(error){
      logErr("delete group",error);
      setGroups(snapshot.groups);
      setGroupMembers(snapshot.groupMembers);
      setGroupSongs(snapshot.groupSongs);
      setFolders(snapshot.folders);
      showToast("Could not delete: "+error.message);
      return false;
    }
    return true;
  };
  const removeGroupMember=async(memberId:string):Promise<boolean>=>{
    if(!guardOnline())return false;
    const snapshot=groupMembers;
    setGroupMembers(p=>p.filter(m=>m.id!==memberId));
    const{error}=await supabase.from("group_members").delete().eq("id",memberId);
    if(error){
      logErr("remove member",error);
      setGroupMembers(snapshot);
      showToast("Could not remove: "+error.message);
      return false;
    }
    return true;
  };
  // Role change by the Owner or a Co-leader. The DB is the real gate
  // (group_members_admin_update + group_members_guard_update): Co-leaders may
  // only move people between Editor and Member, only the Owner touches
  // Co-leaders, nobody sets 'leader'. Optimistic with rollback on error.
  const setMemberRole = async (memberId: string, role: MemberRole): Promise<void> => {
    if (!guardOnline()) return;
    const snapshot = groupMembers;
    setGroupMembers(p => p.map(m => m.id === memberId ? { ...m, role } : m));
    const { error } = await supabase.from("group_members").update({ role }).eq("id", memberId);
    if (error) { logErr("set member role", error); showToast("Couldn't change role: " + error.message); setGroupMembers(snapshot); }
  };

  // Change a member's instrument (Owner / Co-leader). Writes ONLY instrument +
  // instrument_detail. The DB is the gate (group_members_admin_update + the
  // guard trigger: same rule as role changes). A rejected RLS update returns 0
  // rows rather than an error, so ask for the row back to detect it.
  const setMemberInstrument = async (memberId: string, instrument: string, detail: string | null): Promise<boolean> => {
    if (!guardOnline()) return false;
    const snapshot = groupMembers;
    setGroupMembers(p => p.map(m => m.id === memberId ? { ...m, instrument, instrumentDetail: detail } : m));
    const { data, error } = await supabase.from("group_members").update({ instrument, instrument_detail: detail }).eq("id", memberId).select("id");
    if (error || !data?.length) {
      if (error) logErr("set member instrument", error);
      showToast("Couldn't change instrument" + (error ? ": " + error.message : " — you don't have permission"));
      setGroupMembers(snapshot);
      return false;
    }
    return true;
  };

  // Save the team's Custom member order (Owner / Co-leader). The DB function
  // reorder_team_members() is the gate — Editors / Members are rejected there.
  // Optimistic: sort_index 1..n in the given order, rolled back on error.
  const reorderTeamMembers = async (groupId: string, memberIds: string[]): Promise<void> => {
    if (!guardOnline()) return;
    const snapshot = groupMembers;
    const pos = new Map(memberIds.map((id, i) => [id, i + 1]));
    setGroupMembers(p => p.map(m => m.groupId === groupId && pos.has(m.id) ? { ...m, sortIndex: pos.get(m.id)! } : m));
    const { error } = await supabase.rpc("reorder_team_members", { p_group_id: groupId, p_member_ids: memberIds });
    if (error) { logErr("reorder team members", error); showToast("Couldn't save the order: " + error.message); setGroupMembers(snapshot); }
  };

  // Settings "Your name": the user's OWN profiles.full_name. RLS
  // (profiles_self_update: id = auth.uid()) limits the write to the caller's
  // row; the value arrives validated by validateDisplayName (lib/safeText),
  // and sync_my_display_name() re-validates it the same way server-side.
  const saveDisplayName = async (name: string): Promise<string | null> => {
    if (!user) return "You're signed out.";
    if (typeof navigator !== "undefined" && !navigator.onLine) return "You're offline — try again when you're connected.";
    const { data, error } = await supabase.from("profiles").update({ full_name: name }).eq("id", user.id).select("id");
    if (error) { logErr("save display name", error); return "Couldn't save your name: " + error.message; }
    if (!data || data.length !== 1) return "Couldn't save your name. Try again.";
    setProfile((p) => (p ? { ...p, full_name: name } : p));
    // Also copy it to this user's OWN team memberships (group_members.display_name),
    // so Teams lists, the Owner row, team sheets and comment authors match.
    // sync_my_display_name() touches only the caller's rows, display_name only.
    // Best-effort: the profile is already saved, so a missing function (migration
    // not applied yet) or any other failure just skips the sync.
    const { error: syncErr } = await supabase.rpc("sync_my_display_name", { p_name: name });
    if (syncErr) {
      const missing = syncErr.code === "PGRST202" || syncErr.code === "42883";
      if (!missing) logErr("sync display name to teams", syncErr);
    } else {
      setGroupMembers((prev) => prev.map((m) => (m.userId === user.id ? { ...m, displayName: name } : m)));
    }
    return null;
  };

  // Owner-only: hand the team to a joined member; the caller becomes a
  // Co-leader. Enforced by the transfer_team_ownership() DB function.
  const transferTeamOwnership = async (groupId: string, memberId: string): Promise<boolean> => {
    if (!guardOnline()) return false;
    const { error } = await supabase.rpc("transfer_team_ownership", { p_group_id: groupId, p_member_id: memberId });
    if (error) { logErr("transfer team ownership", error); showToast("Couldn't transfer ownership: " + error.message); return false; }
    setGroupMembers(p => p.map(m => m.groupId !== groupId ? m
      : m.id === memberId ? { ...m, role: "leader" as const }
      : m.userId === user?.id ? { ...m, role: "co_leader" as const } : m));
    return true;
  };

  const renameFolder = async (id: string, name: string): Promise<void> => {
    if (!guardOnline()) return;
    setFolders((prev) => prev.map((f) => f.id === id ? { ...f, name } : f));
    const { error } = await supabase.from("folders").update({ name }).eq("id", id);
    if (error) logErr("rename folder", error);
  };

  // Deleting a setlist that holds MY private versions asks first (Save to
  // library / Delete anyway / Cancel). Only versions still tied to this
  // setlist count — incl. ones whose song was since removed from it; versions
  // already saved to my library are never lost, so they don't prompt.
  // Other members' versions are moved into THEIR libraries by the database
  // (songs.setlist_scope ON DELETE SET NULL) — never destroyed.
  const deleteFolder = async (id: string): Promise<void> => {
    if (!guardOnline()) return;
    const mine = songs.filter((s) => s.setlistScope === id && s.userId === user?.id);
    if (mine.length) {
      const f = folders.find((x) => x.id === id);
      setDeleteVersionsPrompt({ folderId: id, name: f?.name ?? "this setlist", versions: mine });
      return;
    }
    await deleteFolderNow(id);
  };
  const resolveDeleteVersionsPrompt = async (choice: "save" | "delete" | "cancel") => {
    const p = deleteVersionsPrompt;
    setDeleteVersionsPrompt(null);
    if (!p || choice === "cancel") return;
    const ids = p.versions.map((v) => v.id);
    if (choice === "delete") {
      const { error } = await supabase.from("songs").delete().in("id", ids).eq("user_id", user?.id ?? "");
      if (error) { logErr("delete private versions", error); showToast("Couldn't delete your versions — setlist kept"); return; }
      setSongs((prev) => prev.filter((s) => !ids.includes(s.id)));
    }
    const ok = await deleteFolderNow(p.folderId);
    // "Save": the database already moved them to the library (ON DELETE SET
    // NULL); mirror that locally so they show up there immediately.
    if (ok && choice === "save") {
      setSongs((prev) => prev.map((s) => (ids.includes(s.id) ? { ...s, setlistScope: null } : s)));
      showToast(`Setlist deleted — ${ids.length} of your version${ids.length === 1 ? "" : "s"} saved to your library`);
    }
  };
  const deleteFolderNow = async (id: string): Promise<boolean> => {
    // Snapshot for rollback if the DB delete fails.
    const prevFolders = folders;
    const prevFolderSongs = folderSongs;
    setFolders((prev) => prev.filter((f) => f.id !== id));
    setFolderSongs((prev) => prev.filter((fs) => fs.folderId !== id));
    // Must await: the Supabase query builder is a lazy thenable — it only
    // sends the request when awaited/.then()'d. Fire-and-forget (`void …`)
    // never executed the DELETE, so it silently didn't persist and the setlist
    // reappeared on refresh. Child rows (folder_songs, setlist_events) are
    // removed by ON DELETE CASCADE. RLS: the owner may delete, except a TEAM
    // setlist, which only the team's Leader / Co-leader may delete
    // (folders_team_setlist_delete_managers). An RLS-filtered DELETE returns
    // no error, just no rows — so ask for the deleted id back to tell.
    const { data, error } = await supabase.from("folders").delete().eq("id", id).select("id");
    if (error || !data?.length) {
      if (error) logErr("delete folder", error);
      const wasTeam = !!prevFolders.find((f) => f.id === id)?.groupId;
      showToast(error ? "Couldn't delete setlist: " + error.message
        : wasTeam ? "Couldn't delete — only the team's Leader or Co-leader can delete a team setlist"
        : "Couldn't delete — it may already have been removed");
      // Restore so the UI reflects what's actually in the DB.
      setFolders(prevFolders);
      setFolderSongs(prevFolderSongs);
      return false;
    }
    // Overrides for this setlist were removed by ON DELETE CASCADE.
    persistOverrides(overrides.filter((o) => o.folderId !== id));
    return true;
  };

  const addSongToFolder=async(folderId:string,songId:string):Promise<void>=>{
    if(!guardOnline())return;
    const existing=folderSongs.filter(fs=>fs.folderId===folderId);
    const position=existing.length>0?Math.max(...existing.map(fs=>fs.position))+1:0;
    const{data,error}=await supabase.rpc("add_song_to_folder",{p_folder_id:folderId,p_song_id:songId,p_position:position});
    if(error){logErr("add song to folder",error);showToast("Error: "+error.message);return;}
    // Null = song already in this folder ("on conflict do nothing"); no-op.
    if(!data){showToast("Already in this setlist");return;}
    const r=data as{id:string;folder_id:string;song_id:string;position:number};
    setFolderSongs(prev=>[...prev,{id:r.id,folderId:r.folder_id,songId:r.song_id,position:r.position}]);
  };

  const removeSongFromFolder = (folderId: string, songId: string): void => {
    if (!guardOnline()) return;
    const prev = folderSongs;
    const title = songs.find((s) => s.id === songId)?.title;
    setFolderSongs((p) => p.filter((fs) => !(fs.folderId === folderId && fs.songId === songId)));
    showUndoToast(
      title ? `Removed "${title}"` : "Song removed",
      () => setFolderSongs(prev),
      async () => {
        const { error } = await supabase.from("folder_songs").delete().eq("folder_id", folderId).eq("song_id", songId);
        if (error) { logErr("remove song from folder", error); showToast("Couldn't remove song: " + error.message); setFolderSongs(prev); }
      },
    );
  };

  const commitSetlistOrder = async (folderId: string, orderedSongIds: string[]): Promise<void> => {
    if (!guardOnline()) return;
    const inFolder = folderSongs.filter((fs) => fs.folderId === folderId);
    const updates = inFolder
      .map((fs) => ({ id: fs.id, position: orderedSongIds.indexOf(fs.songId) }))
      .filter((u) => u.position !== -1);
    setFolderSongs((prev) =>
      prev.map((fs) => {
        if (fs.folderId !== folderId) return fs;
        const u = updates.find((x) => x.id === fs.id);
        return u ? { ...fs, position: u.position } : fs;
      })
    );
    await Promise.all(
      updates.map((u) => supabase.from("folder_songs").update({ position: u.position }).eq("id", u.id))
    );
  };

  // ─────────────────────────────────────────────────────────────────────────

  // Display names for bubble authors. group_members is the only cross-user
  // name source (profiles RLS is self-only), plus the current user from profile.
  const bubbleAuthors = useMemo(() => {
    const m: Record<string, string> = {};
    for (const gm of groupMembers) {
      if (gm.userId && gm.displayName) m[gm.userId] = gm.displayName;
    }
    if (user) m[user.id] = profile?.full_name || profile?.email?.split("@")[0] || m[user.id] || "You";
    return m;
  }, [groupMembers, user, profile]);

  const activeSong = view.kind === "editor" ? songs.find((s) => s.id === view.songId) : null;
  // Brand-new (not yet user-saved) song → SongEditor opens it editable on
  // touch. Read during render on purpose: SongEditor only uses it once, at
  // mount, and every create path adds the id before it navigates.
  // eslint-disable-next-line react-hooks/refs
  const activeIsNewSong = activeSong ? newSongIdsRef.current.has(activeSong.id) : false;

  const setlistNav = (() => {
    if (view.kind !== "editor" || !view.setlistId) return null;
    const folder = folders.find((f) => f.id === view.setlistId);
    if (!folder) return null;
    const setlistId = view.setlistId;
    // Slots are the ORIGINAL songs. Prev/Next open the original — except in
    // presenter mode, where a slot I've ticked opens my version. A private
    // version that's open (from "My Versions") sits at its original's slot.
    const { orderedIds, currentIndex } = PV.setlistSequence(overrides, songs, folderSongs, setlistId, view.songId, presentActive);
    if (currentIndex === -1) return null;
    return { folder, orderedIds, currentIndex };
  })();
  const setlistContext = setlistNav
    ? {
        setlistId: setlistNav.folder.id,
        setlistName: setlistNav.folder.name,
        total: setlistNav.orderedIds.length,
        currentIndex: setlistNav.currentIndex,
        onPrev: setlistNav.currentIndex > 0
          ? () => openSong(setlistNav.orderedIds[setlistNav.currentIndex - 1], { setlistId: setlistNav.folder.id })
          : null,
        onNext: setlistNav.currentIndex < setlistNav.orderedIds.length - 1
          ? () => openSong(setlistNav.orderedIds[setlistNav.currentIndex + 1], { setlistId: setlistNav.folder.id })
          : null,
      }
    : null;

  // In present mode, prefetch the adjacent setlist songs' content (cache-first
  // when offline) so crossing to them is INSTANT — the in-place swap never hits
  // the hydration spinner or a blank-chart flash mid-performance.
  const presentSongId = view.kind === "editor" ? view.songId : null;
  useEffect(() => {
    if (!presentActive || !setlistNav) return;
    const { orderedIds, currentIndex } = setlistNav;
    [orderedIds[currentIndex - 1], orderedIds[currentIndex + 1]].forEach((id) => { if (id) void hydrateSong(id); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presentActive, presentSongId]);

  if (!user && (bootError || (bootStalled && !authChecked))) {
    return <>{<BootFailScreen message={bootError} />}{null}</>;
  }
  if (!authChecked || !user) return <>{<LaunchSplash />}{null}</>;
  const authedUser = user;

  // The caller's role in a team (null if not a member). Mirrors the RLS role
  // gate so UI can hide controls a plain member can't use (DB still enforces).
  const myGroupRole = (groupId: string | null | undefined): MemberRole | null =>
    groupId ? (groupMembers.find((m) => m.groupId === groupId && m.userId === authedUser.id)?.role ?? null) : null;
  // The user's teams as picker rows (Share sheet + team picker).
  const shareTeamOptions = () => groups.flatMap((g) => {
    const me = groupMembers.find((m) => m.groupId === g.id && m.userId === authedUser.id);
    return me ? [{
      id: g.id, name: g.name,
      memberCount: groupMembers.filter((m) => m.groupId === g.id).length,
      canShare: me.role === "leader" || me.role === "co_leader" || me.role === "editor",
    }] : [];
  });
  const canEditGroupContent = (groupId: string | null | undefined): boolean => {
    const r = myGroupRole(groupId);
    return r === "leader" || r === "co_leader" || r === "editor";
  };
  // A song is editable if the user owns it, or it's shared to a team (directly or
  // via a team setlist) where they're a leader/editor. Members are view-only.
  // Client mirror of the can_write_song() RLS function.
  const canEditSong = (song: Song): boolean => {
    if (song.userId === authedUser.id) return true;
    if (groupSongs.some((gs) => gs.songId === song.id && canEditGroupContent(gs.groupId))) return true;
    const setlistFolderIds = new Set(folderSongs.filter((fs) => fs.songId === song.id).map((fs) => fs.folderId));
    return folders.some((f) => setlistFolderIds.has(f.id) && f.type === "setlist" && folderTeamIds(f).some(canEditGroupContent));
  };
  // A setlist is editable if the user owns it, or it's a team setlist they can
  // edit (leader/editor). Passed to FoldersView to gate mutating controls.
  const canEditFolder = (folder: Folder): boolean =>
    folder.ownerId === authedUser.id || (folder.type === "setlist" && folderTeamIds(folder).some(canEditGroupContent));
  // Delete: a TEAM setlist only by the team's Leader or Co-leader (not editors,
  // members, or its creator unless they hold one of those roles). Personal
  // setlists and folders: their owner. Mirrors the restrictive RLS policy
  // folders_team_setlist_delete_managers (migration 20261126120000).
  const canDeleteFolder = (folder: Folder): boolean => {
    // Shared with several teams: a Leader / Co-leader of ANY of them (same as RLS).
    if (folder.type === "setlist" && folderTeamIds(folder).length) {
      return folderTeamIds(folder).some((gid) => { const r = myGroupRole(gid); return r === "leader" || r === "co_leader"; });
    }
    return folder.ownerId === authedUser.id;
  };

  // Private-version controls for the open setlist slot (hidden until the
  // migration exists). Sharing = changing the setlist → owner/leader/editor.
  const pvFolderId = setlistNav?.folder.id ?? "";
  const pvSongId = activeSong?.id ?? "";
  const privateVersionCtx = setlistNav && privateVersionsReady && activeSong
    ? {
        isMine: overrides.some((o) => o.folderId === pvFolderId && o.overrideSongId === pvSongId),
        inLibrary: !activeSong.setlistScope,
        canShare: canEditFolder(setlistNav.folder),
      }
    : undefined;
  const editorSetlistContext = setlistContext ? { ...setlistContext, privateVersion: privateVersionCtx } : null;

  return (
    // Fragment children: [splash, app]. Same slot as the auth-phase return
    // below the hooks, so the splash element is NOT remounted when the app
    // mounts — the icon never re-decodes, re-sizes or blinks on the handoff.
    <>
    {splash !== "off" ? <LaunchSplash fading={splash === "fading"} /> : null}
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]">

      <OfflineBadge />
      {/* Offline-readiness indicator — so a leader knows the library is fully
          cached before a service. Downloading progress while caching; a brief
          "Offline ready" confirmation when the whole library is saved. Hidden
          while offline (the Offline badge covers that state). z-45: above the
          bottom nav (z-30), BELOW sheets/modals (z-50) — it used to float over
          a sheet's Done bar. */}
      {online && offlineCache && offlineCache.total > 0 && (
        offlineCache.cached < offlineCache.total ? (
          <div className="fixed left-3 z-[45] flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-900/85 dark:bg-slate-800/90 text-white text-xs font-medium shadow-lg print:hidden"
            style={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 4.75rem)" }}>
            <span className="w-3 h-3 rounded-full border-2 border-white/40 border-t-white animate-spin" aria-hidden />
            Saving for offline… {offlineCache.cached}/{offlineCache.total}
          </div>
        ) : offlineReadyFlash ? (
          <div className="fixed left-3 z-[45] flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-700 text-white text-xs font-semibold shadow-lg print:hidden"
            style={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 4.75rem)" }} role="status">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden><polyline points="20 6 9 17 4 12" /></svg>
            Offline ready
          </div>
        ) : null
      )}
      <input
        ref={fileInputRef}
        type="file"
        // iOS matches `accept` by UTI/MIME and greys out custom extensions it can't
        // map (.sbp/.sbpbackup have no registered UTI → dimmed, unselectable). So we
        // pair the explicit extensions with the generic MIME types iOS DOES know —
        // crucially application/octet-stream and the zip types (.sbp/.sbpbackup are
        // ZIPs) — which makes those files selectable on iPad/iPhone. Selection is
        // still validated and routed by extension afterward, so the broader accept
        // only widens what's pickable; unsupported types get a clear error.
        accept=".txt,.worship,.chopro,.cho,.onsong,.sbp,.sbpbackup,.docx,.pdf,.pptx,.rtf,application/zip,application/x-zip-compressed,application/octet-stream,application/pdf,text/plain,application/rtf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation"
        multiple
        className="hidden"
        onChange={async (e) => {
          // Capture the input element before any await: clearing its value mid-read
          // revokes the selected File's backing store on iOS Safari / Android
          // WebView, which made .sbp/.pdf uploads fail ("could not read file"). Reset
          // only AFTER every import has fully consumed its file (finally), and keep
          // the node reference so it survives the awaits.
          const el = e.target;
          const files = el.files ? Array.from(el.files) : [];
          // Capture + clear the folder target once for the whole batch, then link
          // every imported file to it (each handleImport clears it otherwise, so
          // only the first file would link). Imports run sequentially.
          const target = addTargetFolderId;
          setAddTargetFolderId(null);
          try { for (const f of files) await handleImport(f, target); }
          finally { el.value = ""; }
        }}
      />

      {/* Help / icon legend — opened from the user menu. Display only. */}
      {helpOpen && <HelpModal onClose={() => setHelpOpen(false)} />}

      {/* Photo import — staging sheet (add one or several pages), then vision. */}
      {photoModalOpen && (
        <PhotoImportModal onClose={() => { setPhotoModalOpen(false); setPhotoImportNotice(null); }} onImport={importFromPhotos} busy={importingPhoto} notice={photoImportNotice} />
      )}

      {/* Deleting a setlist that holds my private versions. */}
      {deleteVersionsPrompt && (
        <DeleteVersionsPrompt
          name={deleteVersionsPrompt.name}
          titles={deleteVersionsPrompt.versions.map((v) => v.title)}
          onChoose={(c) => void resolveDeleteVersionsPrompt(c)}
        />
      )}

      {/* .sbp with a setlist — choose where it goes before anything is saved. */}
      {sbpChoice && (
        <SbpSetlistModal
          key={sbpChoice.baseName + sbpChoice.resolved[0]?.id}
          sets={sbpChoice.setOrders.map((sl) => ({ name: sl.name || sbpChoice.baseName, count: sl.ids.length }))}
          songCount={sbpChoice.resolved.length}
          // Only setlists the user may add to (own, or team setlists they lead/
          // edit) — add_song_to_folder rejects the rest, so a plain team member
          // is never offered a target that would fail.
          setlists={folders.filter((f) => f.type === "setlist" && canEditFolder(f))}
          // Preselect the setlist the user has open, if any (and editable).
          openSetlistId={(() => {
            const openId = view.kind === "folders" && view.subview !== "all" ? view.subview
              : view.kind === "editor" && view.setlistId ? view.setlistId : null;
            const f = openId ? folders.find((x) => x.id === openId) : undefined;
            return f && f.type === "setlist" && canEditFolder(f) ? f.id : null;
          })()}
          onConfirm={(choice) => { const p = sbpChoice; setSbpChoices((prev) => prev.slice(1)); void finishSbpImport(p, choice); }}
          onCancel={() => { setSbpChoices((prev) => prev.slice(1)); showToast("Import cancelled — nothing was added"); }}
        />
      )}

      {/* Multi-song file import — review the detected songs before saving. */}
      {pendingSplits[0] && (
        <MultiSongImportModal
          key={pendingSplits[0].fileName + pendingSplits[0].songs[0]?.id}
          fileName={pendingSplits[0].fileName}
          songs={pendingSplits[0].songs}
          onImport={(chosen) => void importReviewedSongs(pendingSplits[0], chosen)}
          onImportAsOne={() => void importSplitAsOne(pendingSplits[0])}
          onClose={() => setPendingSplits((prev) => prev.slice(1))}
        />
      )}

      {/* Full-screen "reading photo" overlay — only when the staging sheet isn't
          up (the sheet shows its own busy state; avoids a double spinner). */}
      {importingPhoto && !photoModalOpen && (
        <div className="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-3 bg-slate-950/70 backdrop-blur-sm print:hidden">
          <div className="w-8 h-8 rounded-full border-2 border-white/40 border-t-white animate-spin" />
          <p className="text-white text-sm font-medium">{importCount > 1 ? `Reading ${importCount} pages…` : "Reading the chord chart…"}</p>
        </div>
      )}

      <TopNav
        onHome={() => navigateTo({ kind: "library", filter: "all" })}
        profile={profile}
        onOpenSettings={() => navigateTo({ kind: "settings" })}
        sidebarOpen={sidebarOpen}
        navCollapsed={navCollapsed}
        onToggleSidebar={toggleSidebar}
        view={view}
      />

      <div className="flex-1 min-h-0">
        <div onClick={closeOverlaySidebar} aria-hidden="true" className={"fixed inset-x-0 bottom-0 top-[var(--wp-header-bottom,calc(3.5rem+env(safe-area-inset-top,0px)))] z-30 bg-black/40 transition-opacity duration-200 print:hidden lg:hidden " + (sidebarOpen ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none")} />
        <Sidebar
          view={view}
          onNavigate={navigateTo}
          folders={folders}
          groups={groups}
          currentUserId={user.id}
          songsCount={librarySongs.filter((s) => s.userId === user.id).length}
          sidebarOpen={sidebarOpen}
          desktopCollapsed={navCollapsed}
          onClose={closeOverlaySidebar}
          onAddSong={() => { setAddTargetFolderId(null); setAddSheetOpen(true); }}
          onCreateFolder={(name) => createFolder(name, "folder", null)}
          onCreateSetlist={(name) => createFolder(name, "setlist", null)}
          onCreateTeam={gatedCreateTeam}
        />
        <main className={"w-full overflow-x-hidden pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:pb-0 transition-[padding] duration-200 " + (navCollapsed ? "lg:pl-0" : "lg:pl-[240px]")}>
          {view.kind === "library" && !songsLoaded && (
            <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-12 text-sm text-slate-500 dark:text-slate-500">
              {libraryStalled ? (
                <div className="flex flex-col items-start gap-3">
                  <p>Your library is taking longer than usual to load. Check your connection, then try again.</p>
                  <button type="button" onClick={() => window.location.reload()}
                    className="px-4 py-2 rounded-lg bg-[#6350ef] text-white text-sm font-semibold hover:bg-[#5b3be0]">
                    Retry
                  </button>
                </div>
              ) : "Loading library…"}
            </div>
          )}
          {view.kind === "library" && songsLoaded && (
            <Library
              songs={librarySongs.filter(s => s.userId === user.id)}
              onOpen={openSongTapped}
              onToggleFavorite={toggleFavorite}
              onDelete={deleteSong}
              onSaveAsCopy={librarySaveAsCopy}
              onNewSong={() => { setAddTargetFolderId(null); newSong(); }}
              onPasteChart={() => { setAddTargetFolderId(null); setPasteAiIntent(false); setPasteOpen(true); }}
              onAiChords={() => { setAddTargetFolderId(null); setPasteAiIntent(true); setPasteOpen(true); }}
              onImportFile={() => { setAddTargetFolderId(null); fileInputRef.current?.click(); }}
              onImportPhoto={() => { setAddTargetFolderId(null); gatedImportPhoto(); }}
              onSearchOnline={() => { setAddTargetFolderId(null); gatedSearchOnline(); }}
              canUseAiChords={gate.canUse("ai_chords")}
              onRequireUpgrade={() => setUpgradeModal({ reason: "AI chord generation" })}
              showToast={showToast}
              filter={view.filter}
              libraryView={libraryView}
              onLibraryViewChange={setLibraryView}
              setlists={folders.filter((f) => f.type === "setlist" && (!f.groupId || f.ownerId === user.id)).map((f) => ({ id: f.id, name: f.name }))}
              folders={folders.filter((f) => f.type === "folder" && !f.groupId).map((f) => ({ id: f.id, name: f.name }))}
              onBulkDelete={bulkDeleteSongs}
              onBulkAddToSetlist={bulkAddSongsToSetlist}
            />
          )}
          {view.kind === "editor" && activeSong && hydratingId === view.songId && activeSong.sections.length === 0 && !presentActive && (
            <div className="flex items-center justify-center py-24">
              <div className="w-6 h-6 rounded-full border-2 border-[#735fee] border-t-transparent animate-spin" />
            </div>
          )}
          {view.kind === "editor" && activeSong && (presentActive || !(hydratingId === view.songId && activeSong.sections.length === 0)) && (
            <ErrorBoundary label="Song editor" key={activeSong.id}>
            <SongEditor
              key={presentActive && presentKeyRef.current ? presentKeyRef.current : activeSong.id}
              song={activeSong}
              isNewSong={activeIsNewSong}
              onChange={upsertSong}
              settings={settings}
              onSettingsChange={setSettings}
              isDark={isDark}
              onPrint={handlePrint}
              onExport={() => setExportOpen(true)}
              onPasteSong={() => { setAddTargetFolderId(null); setPasteOpen(true); }}
              isDirty={view.kind === "editor" && dirtyIds.has((view as { kind: "editor"; songId: string }).songId)}
              onSave={() => { const s = songs.find(x => view.kind === "editor" && x.id === (view as { kind: "editor"; songId: string }).songId); if (s) void saveSong(s); }}
              onSaveAsCopy={(title, liveSong) => { void saveAsCopy(liveSong, title); }}
              onDelete={() => { void deleteSong(activeSong.id); }}
              canEdit={canEditSong(activeSong)}
              offlineIndicatorActive={!online || (!!offlineCache && offlineCache.total > 0 && (offlineCache.cached < offlineCache.total || offlineReadyFlash))}
              songLinks={songLinks.filter((l) => l.songId === activeSong.id)}
              onAddLink={addSongLink}
              onUpdateLink={updateSongLink}
              onDeleteLink={deleteSongLink}
              onReorderLinks={reorderSongLinks}
              autoGenerateChords={aiGenerateSongId === activeSong.id}
              onAutoGenerateConsumed={() => setAiGenerateSongId(null)}
              canUseAiChords={gate.canUse("ai_chords")}
              onRequireUpgrade={() => setUpgradeModal({ reason: "AI chord generation" })}
              currentUserId={user.id}
              setlistContext={editorSetlistContext}
              onPrivateVersion={(action, live) => {
                if (action === "make") void makePrivateVersion(pvFolderId, live);
                else if (action === "share") void sharePrivateVersion(pvFolderId, pvSongId);
                else if (action === "library") void savePrivateVersionToLibrary(pvSongId);
                else void discardPrivateVersion(pvFolderId, pvSongId);
              }}
              onBack={() => navigateTo(view.kind === "editor" && view.setlistId
                ? { kind: "folders", subview: view.setlistId, tab: "setlists", fromTeamId: view.fromTeamId }
                // Added via a folder/setlist's "+ Add Songs" → back to it (if it still exists).
                : view.kind === "editor" && view.returnTo && folders.some((f) => f.id === view.returnTo!.subview)
                  ? view.returnTo
                // A team song opened from the Team page → back to that Team, on
                // its Song Bank tab (if the Team still exists for me).
                : view.kind === "editor" && view.fromTeamId && groups.some((g) => g.id === view.fromTeamId)
                  ? { kind: "groups", teamId: view.fromTeamId, teamTab: "songs" }
                  : { kind: "library", filter: "all" })}
              onReadOnlyChange={setEditorReadOnly}
              onMarkupModeChange={setEditorMarkup}
              importReport={importReports[activeSong.id] ?? null}
              onDismissImportReport={() => clearImportReview(activeSong.id)}
              initialPresenting={presentActive}
              onPresentChange={handlePresentChange}
              bubbleAuthors={bubbleAuthors}
              sectionStyles={sectionStyles}
              onSectionStylesChange={(next) => { sectionStylesTouched.current = true; setSectionStyles(next); }}
              onViewPrefsChange={updateViewPrefs}
              onSectionStylesSave={async (next) => {
                if (!user) return;
                if (!guardOnline()) return;
                sectionStylesTouched.current = true;
                setSectionStyles(next);
                const { error } = await supabase.from("profiles").update({ section_styles: next }).eq("id", user.id);
                if (error) { logErr("save section styles", error); showToast("Could not save styles: " + error.message); }
                else showToast("Styles saved");
              }}
              showToast={showToast}
              onUndoableDelete={(message, restore) => showUndoToast(message, restore, () => {})}
            />
            </ErrorBoundary>
          )}
          {view.kind === "editor" && !activeSong && (
            <EmptyState
              message="Song not found"
              cta="Back to library"
              onAction={() => navigateTo({ kind: "library", filter: "all" })}
            />
          )}
          {view.kind === "settings" && (
            <SettingsView
              settings={settings}
              onChange={setSettings}
              isDark={isDark}
              plan={(profile?.plan as Plan) ?? "free"}
              onUpgrade={() => setUpgradeModal({ reason: "Subscription" })}
              fullName={profile?.full_name ?? null}
              onSaveName={saveDisplayName}
              email={profile?.email ?? null}
              avatarUrl={profile?.avatar_url ?? null}
              onOpenHelp={() => setHelpOpen(true)}
              onSignOut={handleSignOut}
            />
          )}
          {/* Team members sheet, opened from a setlist's team chip. It overlays
              the setlist (FoldersView stays mounted underneath), so closing it
              returns to the same setlist at the same scroll position. */}
          {teamSheetId && (
            <TeamMembersSheet groupId={teamSheetId} onClose={closeTeamSheet} userId={user.id} onReorderMembers={reorderTeamMembers} onSetMemberInstrument={setMemberInstrument}
              groups={groups} groupMembers={groupMembers} onAddMember={gatedAddMember}
              onSetMemberRole={setMemberRole} onRemoveMember={removeGroupMember} showToast={showToast} />
          )}
          {view.kind === "folders" && (
            <FoldersView
              loadError={foldersLoadError}
              onRetryLoad={() => void retryLoadFolders()}
              retryingLoad={foldersRetrying}
              subview={view.subview}
              tab={view.kind === "folders" ? view.tab : undefined}
              folders={folders}
              folderSongs={folderSongs}
              songs={songs}
              cachedSongIds={cachedSongIds}
              teams={groups.flatMap(g => { const me = groupMembers.find(m => m.groupId === g.id && m.userId === user.id); return me ? [{ id: g.id, name: g.name, canPost: me.role === "leader" || me.role === "co_leader" || me.role === "editor" }] : []; })}
              currentUserId={user.id}
              onMoveToTeam={assignSetlistToTeam}
              onOpenTeam={setTeamSheetId}
              onNavigate={(to) => {
                if (view.kind !== "folders") return;
                // Back out of a setlist opened from a Team → that Team (if it
                // still exists for me); otherwise the overview, on the tab that
                // matches what was open (a setlist → Setlists, a folder → Folders).
                if (to === "all" && view.fromTeamId && groups.some((g) => g.id === view.fromTeamId)) {
                  navigateTo({ kind: "groups", teamId: view.fromTeamId, teamTab: "setlists" });
                  return;
                }
                const open = view.subview !== "all" ? folders.find((f) => f.id === view.subview) : undefined;
                const tab = open ? (open.type === "setlist" ? "setlists" : "folders") : view.tab;
                navigateTo({ kind: "folders", subview: to, tab });
              }}
              onCreate={createFolder}
              onRename={renameFolder}
              onDelete={deleteFolder}
              onAddSong={addSongToFolder}
              onAddSongs={(folderId) => { setAddTargetFolderId(folderId); setAddSheetOpen(true); }}
              onRemoveSong={removeSongFromFolder}
              onToggleFavorite={toggleFavorite}
              onCommitOrder={commitSetlistOrder}
              onOpenSong={openSongTapped}
              libraryView={libraryView}
              onLibraryViewChange={setLibraryView}
              onUpdateDate={updateFolderDate}
              onExportSetlist={setExportSetlistId}
              onShareSetlist={setShareSetlistId}
              onPickSetlistTeams={setTeamPickerSetlistId}
              canEditFolder={canEditFolder}
              canDeleteFolder={canDeleteFolder}
              songLinks={songLinks}
              onAddLink={addSongLink}
              onUpdateLink={updateSongLink}
              onDeleteLink={deleteSongLink}
              onReorderLinks={reorderSongLinks}
              canEditSong={canEditSong}
              sharedSongsReady={sharedSongsReady}
              privateVersionFor={privateVersionsReady ? overrideFor : undefined}
              myVersionsFor={privateVersionsReady ? myVersionsFor : undefined}
              presenterToggleReady={presenterToggleReady}
              onMyVersion={(folderId, action, it, value) => {
                if (action === "toggle" && it.originalId) void setPresenterToggle(folderId, it.originalId, !!value);
                else if (action === "share") void sharePrivateVersion(folderId, it.version.id);
                else if (action === "library") void savePrivateVersionToLibrary(it.version.id);
                else if (action === "discard") void discardPrivateVersion(folderId, it.version.id, true);
              }}
              online={online}
              setlistEvents={setlistEvents}
              onAddEvent={addSetlistEvent}
              onUpdateEvent={updateSetlistEvent}
              onDeleteEvent={deleteSetlistEvent}
              canUseCalendar={gate.canUse("google_calendar")}
              canUseSetlists={gate.canUse("setlists")}
              onRequireUpgrade={() => setUpgradeModal({ reason: "Google Calendar sync" })}
              showToast={showToast}
            />
          )}
          {view.kind === "groups" && !groupsLoaded && (
            <div className="flex items-center justify-center py-24">
              <div className="w-6 h-6 rounded-full border-2 border-[#735fee] border-t-transparent animate-spin" />
            </div>
          )}
          {view.kind === "groups" && groupsLoaded && (
            <GroupsView userId={user.id} groups={groups} groupMembers={groupMembers} groupSongs={groupSongs} songs={librarySongs} folders={folders} onCreateGroup={gatedCreateTeam} onUpdateGroup={updateGroupName} onAddMember={gatedAddMember} onSetMemberRole={setMemberRole} onRemoveMember={removeGroupMember} onTransferOwnership={transferTeamOwnership} onReorderMembers={reorderTeamMembers} onSetMemberInstrument={setMemberInstrument} onShareSong={shareGroupSong} onUnshareSong={unshareGroupSong} onDeleteGroup={deleteGroup} onOpenSong={(id, teamId) => { markSongOpened(id); openTappedSong({ kind: "editor", songId: id, fromTeamId: teamId }); }} initialTeamTab={view.kind === "groups" ? view.teamTab : undefined} onOpenSetlist={(id, teamId) => navigateTo({ kind: "folders", subview: id, tab: "setlists", fromTeamId: teamId })} showToast={showToast} selectedTeamId={view.kind === "groups" ? (view.teamId ?? null) : null} onSelectTeam={(id) => navigateTo({ kind: "groups", teamId: id ?? undefined })}/>
          )}
        </main>
      </div>

      {!editorMarkup && <BottomTabs view={view} onNavigate={navigateTo} onAdd={() => { setAddTargetFolderId(null); setAddSheetOpen(true); }} />}

      {activeSong && <PrintLayout song={activeSong} settings={settings} sectionStyles={printSectionStyles} />}
      {deferredPrintSongs && <SetlistPrintLayout songs={deferredPrintSongs} settings={{ ...settings, showChords: setlistChords }} sectionStyles={printSectionStyles} />}

      {exportSetlistId && (() => {
        const folder = folders.find((f) => f.id === exportSetlistId);
        if (!folder) return null;
        const count = folderSongs.filter((fs) => fs.folderId === exportSetlistId).length;
        return (
          <SetlistExportModal
            setlistName={folder.name}
            songCount={count}
            onExportBundle={() => exportSetlistBundle(exportSetlistId)}
            onRetryLoad={() => printSetlist(exportSetlistId)}
            wordReady={!isIOS() || (printSongsFor === exportSetlistId && printSongs != null && stagedWord?.folderId === exportSetlistId)}
            printLoadFailed={printLoadFailed === exportSetlistId}
            onExportPdf={() => printSetlist(exportSetlistId)}
            onExportWord={() => exportSetlistWord(exportSetlistId)}
            onExportSongList={() => exportSetlistSongList(exportSetlistId)}
            onExportOther={(ext) => exportSetlistChordPro(exportSetlistId, ext)}
            onClose={closeSetlistExport}
          />
        );
      })()}

      {shareSetlistId && (() => {
        const folder = folders.find((f) => f.id === shareSetlistId);
        if (!folder) return null;
        const count = folderSongs.filter((fs) => fs.folderId === shareSetlistId).length;
        const myTeams = shareTeamOptions();
        return (
          <SetlistShareSheet
            setlistName={folder.name}
            songCount={count}
            previewUrl={setlistShareUrl(folder.id)}
            isOwner={folder.ownerId === user.id}
            teams={myTeams}
            sharedTeamIds={folderTeamIds(folder)}
            teamName={(id) => groups.find((g) => g.id === id)?.name ?? null}
            multiTeam={setlistTeamsReady}
            onSendCopy={() => exportSetlistBundle(shareSetlistId)}
            copyReady={!isIOS() || (printSongsFor === shareSetlistId && printSongs != null)}
            copyLoadFailed={printLoadFailed === shareSetlistId}
            onRetryCopy={() => setPrintLoadTry((n) => n + 1)}
            onSaveTeams={(ids) => setSetlistTeams(shareSetlistId, ids)}
            showToast={showToast}
            onClose={closeSetlistShare}
          />
        );
      })()}

      {teamPickerSetlistId && (() => {
        const folder = folders.find((f) => f.id === teamPickerSetlistId);
        if (!folder) return null;
        return (
          <SetlistTeamPickerSheet
            teams={shareTeamOptions()}
            sharedTeamIds={folderTeamIds(folder)}
            multiTeam={setlistTeamsReady}
            onSaveTeams={(ids) => setSetlistTeams(teamPickerSetlistId, ids)}
            onClose={() => setTeamPickerSetlistId(null)}
          />
        );
      })()}

      {setlistPreview && (
        <PrintPreviewModal
          songs={setlistPreview.songs}
          subtitle={`${setlistPreview.name} · ${setlistPreview.songs.length} ${setlistPreview.songs.length === 1 ? "song" : "songs"}`}
          fileName={setlistPreview.name}
          settings={settings}
          sectionStyles={sectionStyles}
          onSettingsChange={setSettings}
          chords={setlistChords}
          onChordsChange={setSetlistChords}
          onPrint={() => { printTitleRef.current = setlistPreview.name; setDeferredPrintSongs(setlistPreview.songs); }}
          onClose={() => setSetlistPreview(null)}
        />
      )}

      <PasteSongModal
        open={pasteOpen}
        aiIntent={pasteAiIntent}
        onClose={() => { setPasteOpen(false); setPasteAiIntent(false); setAddTargetFolderId(null); }}
        onImport={handleImportPasted}
      />

      {addSheetOpen && (
        <AddSongSheet
          onBuildNew={newSong}
          onPasteChart={() => { setPasteAiIntent(false); setPasteOpen(true); }}
          onAiChords={() => { setPasteAiIntent(true); setPasteOpen(true); }}
          onImportFile={() => fileInputRef.current?.click()}
          onImportPhoto={gatedImportPhoto}
          onSearchOnline={gatedSearchOnline}
          // Only in the folder/setlist flow (target set) — opens the existing
          // library picker to add songs you already have to that target.
          onChooseFromLibrary={addTargetFolderId ? () => { setLibraryPickerFolderId(addTargetFolderId); } : undefined}
          onClose={() => setAddSheetOpen(false)}
        />
      )}

      {libraryPickerFolderId && (
        <AddSongsModal
          allSongs={librarySongs}
          alreadyIn={new Set(folderSongs.filter((fs) => fs.folderId === libraryPickerFolderId).map((fs) => fs.songId))}
          folderId={libraryPickerFolderId}
          onAdd={async (fid, ids) => {
            await bulkAddSongsToSetlist(ids, fid);
            const f = folders.find((x) => x.id === fid);
            showToast(`Added ${ids.length} song${ids.length === 1 ? "" : "s"} to "${f?.name ?? "folder"}"`);
          }}
          onClose={() => { setLibraryPickerFolderId(null); setAddTargetFolderId(null); }}
        />
      )}

      {searchOpen && (
        <SongSearchSheet
          findInLibrary={findSongInLibrary}
          onOpenExisting={(songId) => { setSearchOpen(false); setAddTargetFolderId(null); openTappedSong({ kind: "editor", songId }); }}
          onCreateWithAi={handleSearchCreate}
          onRequireUpgrade={() => setUpgradeModal({ reason: "AI song search" })}
          // Dead end in online search → straight into the reliable path,
          // keeping any folder/setlist target the flow was launched with.
          onTryPhotoImport={() => { setSearchOpen(false); gatedImportPhoto(); }}
          onClose={() => { setSearchOpen(false); setAddTargetFolderId(null); }}
        />
      )}

      {/* Free model: no upgrade prompt is ever shown (gates are all open, so
          this is only a safety net for stale server responses). */}
      {!FREE_MODEL && upgradeModal && (
        <UpgradeModal
          currentPlan={(profile?.plan as Plan) ?? "free"}
          userId={user.id}
          userEmail={profile?.email ?? user.email ?? null}
          reason={upgradeModal.reason}
          onClose={() => setUpgradeModal(null)}
        />
      )}

      {exportOpen && activeSong && (
        <ExportModal
          song={activeSong}
          onPrint={() => setSongPrintPreview(true)}
          onClose={() => setExportOpen(false)}
        />
      )}

      {/* Export → Print / Save PDF: the song's print preview (same as ⚙ → Print). */}
      {songPrintPreview && activeSong && (
        <PrintPreviewModal
          song={activeSong}
          settings={settings}
          sectionStyles={sectionStyles}
          onSettingsChange={setSettings}
          onPrint={handlePrint}
          onClose={() => setSongPrintPreview(false)}
        />
      )}

      {unsavedModal && (
        <UnsavedModal
          onSave={() => {
            const s = songs.find(x => view.kind === "editor" && x.id === (view as { kind: "editor"; songId: string }).songId);
            if (s) void saveSong(s);
            setView(unsavedModal.pendingView);
            setUnsavedModal(null);
          }}
          onDiscard={() => {
            if (view.kind === "editor") {
              const songId = (view as { kind: "editor"; songId: string }).songId;
              if (newSongIdsRef.current.has(songId)) {
                setSongs(prev => prev.filter(s => s.id !== songId));
                newSongIdsRef.current.delete(songId);
                setDirtyIds(prev => { const n = new Set(prev); n.delete(songId); return n; });
                setView(unsavedModal.pendingView); setUnsavedModal(null); return;
              }
              const last = lastSavedRef.current.get(songId);
              if (last) setSongs(prev => prev.map(s => s.id === songId ? last : s));
              setDirtyIds(prev => { const n = new Set(prev); n.delete(songId); return n; });
              try { localStorage.removeItem("wp-backup-" + songId); } catch {}
            }
            setView(unsavedModal.pendingView);
            setUnsavedModal(null);
          }}
          onSaveAs={() => {
            const s = songs.find(x => view.kind === "editor" && x.id === (view as { kind: "editor"; songId: string }).songId);
            const pending = unsavedModal.pendingView;
            setUnsavedModal(null);
            if (s) setSaveAsPrompt({ song: s, title: (s.title.trim() || "Untitled Song") + " (copy)", after: pending });
          }}
          onCancel={() => setUnsavedModal(null)}
        />
      )}

      {saveAsPrompt && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onMouseDown={() => setSaveAsPrompt(null)}>
          <div className="w-full sm:max-w-sm bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden"
            onMouseDown={(e) => e.stopPropagation()}>
            <div className="p-5">
              <h3 className="text-lg font-bold tracking-tight mb-3">Save as</h3>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500 mb-1.5">New song title</label>
              <input
                autoFocus
                value={saveAsPrompt.title}
                onChange={(e) => setSaveAsPrompt((p) => (p ? { ...p, title: e.target.value } : p))}
                onFocus={(e) => e.target.select()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && saveAsPrompt.title.trim()) { void saveAsCopy(saveAsPrompt.song, saveAsPrompt.title.trim(), saveAsPrompt.after); setSaveAsPrompt(null); }
                  else if (e.key === "Escape") setSaveAsPrompt(null);
                }}
                className="w-full h-10 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 outline-none focus:border-[#9d8bff] dark:focus:border-[#6350ef] focus:ring-2 focus:ring-[#735fee]/20 transition-colors text-base sm:text-sm"
              />
            </div>
            <div className="px-5 pb-5 pt-1 flex items-center justify-end gap-2">
              <button type="button" onClick={() => setSaveAsPrompt(null)}
                className="h-10 px-4 rounded-lg text-sm font-medium bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 transition-colors">
                Cancel
              </button>
              <button type="button" disabled={!saveAsPrompt.title.trim()}
                onClick={() => { void saveAsCopy(saveAsPrompt.song, saveAsPrompt.title.trim(), saveAsPrompt.after); setSaveAsPrompt(null); }}
                className="h-10 px-4 rounded-lg text-sm font-semibold bg-[#735fee] hover:bg-[#6650e6] disabled:bg-slate-200 dark:disabled:bg-slate-700 disabled:text-slate-400 dark:disabled:text-slate-500 disabled:cursor-not-allowed text-white transition-colors shadow-sm shadow-violet-500/20">
                Save as
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-[calc(6rem+env(safe-area-inset-bottom,0px))] md:bottom-6 left-1/2 -translate-x-1/2 flex items-center gap-3 px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-sm font-medium shadow-2xl shadow-slate-900/30 z-50 print:hidden max-w-[90vw]">
          <span className="truncate">{toast.message}</span>
          {toast.action && (
            <button
              type="button"
              onClick={toast.action.onClick}
              className="shrink-0 -mr-1 px-2 py-1 rounded-lg text-[#c9bdfb] dark:text-[#6350ef] font-semibold hover:text-[#e0d6fb] dark:hover:text-[#5a46dc] hover:bg-white/10 dark:hover:bg-slate-900/10 transition-colors"
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
    </>
  );
}

function UnsavedModal({ onSave, onSaveAs, onDiscard, onCancel }: { onSave: () => void; onSaveAs: () => void; onDiscard: () => void; onCancel: () => void }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full sm:max-w-sm bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl p-6">
        <div className="w-10 h-10 rounded-full bg-amber-50 dark:bg-amber-950/60 flex items-center justify-center mb-4">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="text-amber-500"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
        </div>
        <h2 className="font-bold text-lg mb-1">Unsaved changes</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">Save your changes before leaving, or discard them.</p>
        <div className="flex flex-col gap-2">
          <button type="button" onClick={onSave} className="w-full h-10 rounded-xl bg-[#735fee] text-white text-sm font-semibold hover:bg-[#6650e6] transition-colors">Save changes</button>
          <button type="button" onClick={onSaveAs} className="w-full h-10 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-medium hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors">Save as…</button>
          <button type="button" onClick={onDiscard} className="w-full h-10 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-medium hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors">Discard changes</button>
          <button type="button" onClick={onCancel} className="w-full h-10 text-slate-500 dark:text-slate-500 text-sm hover:text-slate-600 dark:hover:text-slate-300 transition-colors">Cancel — keep editing</button>
        </div>
      </div>
    </div>
  );
}

// Full-screen launch splash on the app's dark background (.wp-splash in
// globals.css; #020617 = manifest background_color). Draws the real icon-512
// asset — unmasked, unmodified — at one fixed size: 160px on phones, 224px from
// md up (close to the ~236px Samsung's OS splash shows on a tablet). The 512px
// source is ≥2× every displayed size, so it stays crisp on retina screens, and
// the size is never animated: the splash just holds, then fades (opacity only).
// The same element is shown from the auth phase (and the server-rendered first
// paint) through to the fade. It is the ONLY place the logo is drawn: the iOS
// startup images (public/splash/*, scripts/gen-ios-splash.py) are plain
// #020617, so iOS goes dark launch image → this splash, logo shown once.
function LaunchSplash({ fading = false }: { fading?: boolean }) {
  return (
    <div role="status" aria-label="Loading Worship+" aria-hidden={fading || undefined}
      className={"wp-splash fixed inset-0 z-[90] flex items-center justify-center transition-opacity duration-200 ease-out print:hidden " + (fading ? "opacity-0 pointer-events-none" : "opacity-100")}>
      <Image src="/icon-512.png" alt="" width={512} height={512} priority unoptimized draggable={false}
        className="w-40 h-40 md:w-56 md:h-56 select-none" />
    </div>
  );
}

// Shown instead of the splash when start-up failed or stalled, so the app can
// never sit on an endless splash. Same dark background + static icon.
function BootFailScreen({ message }: { message: string | null }) {
  useEffect(() => {
    document.documentElement.classList.remove("wp-launch");
    document.getElementById("wp-launch-theme")?.remove();
  }, []);
  return (
    <div className="fixed inset-0 z-[90] flex flex-col items-center justify-center gap-6 px-6 text-center bg-[#020617] print:hidden">
      <Image src="/icon-512.png" alt="Worship+" width={512} height={512} priority unoptimized draggable={false}
        className="w-24 h-24 select-none" />
      <div className="max-w-sm space-y-2">
        <p className="text-base font-semibold text-white">Worship+ is having trouble starting</p>
        <p className="text-sm text-slate-400">{message ? message : "It couldn't reach the server. Check your connection and try again."}</p>
      </div>
      <div className="flex gap-3">
        <button type="button" onClick={() => window.location.reload()}
          className="px-5 py-2.5 rounded-xl bg-[#6350ef] text-white text-sm font-semibold hover:bg-[#5b3be0]">
          Retry
        </button>
        <a href="/login" className="px-5 py-2.5 rounded-xl ring-1 ring-white/20 text-white text-sm font-semibold hover:bg-white/10">
          Sign in again
        </a>
      </div>
    </div>
  );
}

function TopNav({
  onHome, profile, onOpenSettings, sidebarOpen, onToggleSidebar, navCollapsed, view,
}: {
  onHome: () => void;
  profile: Profile | null; onOpenSettings: () => void;
  sidebarOpen: boolean; onToggleSidebar: () => void;
  navCollapsed: boolean;
  view: View;
}) {
  const [supportOpen, setSupportOpen] = useState(false);


  return (
    <header data-app-header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 print:hidden pt-[env(safe-area-inset-top,0px)]">
      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {/* ☰ — one toggle at every width. Below lg (phone / portrait tablet)
              it opens the overlay panel; at lg+ it collapses the in-flow column. */}
          <button type="button" onClick={onToggleSidebar}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            aria-label="Toggle sidebar"
            aria-expanded={sidebarOpen}
            data-wide-expanded={!navCollapsed}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
          </button>
          <button type="button" onClick={onHome} aria-label="Worship+ home" className="flex items-center shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/worship-plus-wordmark.png" alt="Worship+" className="h-9 w-auto" draggable={false} />
          </button>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {/* Add to Home Screen — hidden when installed / standalone. */}
          <InstallHeaderButton />
          {/* Update app — red dot when a newer deploy is live; tap to update
              now (or check, when already current). */}
          <UpdateAppButton />
          {/* Support Worship+ — optional Ko-fi tip jar. Plain purple icon (no
              circle or ring); the 36px button keeps a comfortable tap target.
              Opens SupportModal. */}
          <button type="button" onClick={() => setSupportOpen(true)}
            aria-label="Support Worship+" title="Support Worship+"
            className="w-9 h-9 shrink-0 flex items-center justify-center text-[#6350ef] dark:text-[#b3a3ff] hover:text-[#5b3be0] dark:hover:text-violet-200 transition-colors">
            {/* Lucide "coffee" (ISC) */}
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M10 2v2" /><path d="M14 2v2" /><path d="M6 2v2" />
              <path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1" />
            </svg>
          </button>
          {/* Avatar → the Settings page, which now holds everything the old
              dropdown did (Help & icon guide, Sign out, Terms · Privacy). */}
          <button type="button" onClick={onOpenSettings}
            aria-current={view.kind === "settings" ? "page" : undefined} aria-label="Account and settings"
            className="w-9 h-9 rounded-full shadow-sm hover:ring-2 hover:ring-[#c9bdfb] dark:hover:ring-[#5a46dc] transition-all">
            <Avatar url={profile?.avatar_url} name={profile?.full_name} email={profile?.email} className="w-full h-full text-sm" />
          </button>
        </div>
      </div>

      {supportOpen && <SupportModal onClose={() => setSupportOpen(false)} />}
    </header>
  );
}

const NAV_COLLAPSE_KEY = "wp-nav-collapsed-v1";
// ☰ sidebar preference, persisted per width class. `wideCollapsed` is the
// ≥1024px in-flow column (default shown); `tablet` is whether the 768–1023px
// overlay was left open (default hidden). Phones always start closed.
const SIDEBAR_PREF_KEY = "wp-sidebar-v1";
type SidebarPref = { wideCollapsed: boolean; tablet: boolean };
function widthClass(): "phone" | "tablet" | "wide" {
  if (typeof window === "undefined") return "wide";
  if (window.matchMedia("(min-width: 1024px)").matches) return "wide";
  if (window.matchMedia("(min-width: 768px)").matches) return "tablet";
  return "phone";
}
function loadSidebarPref(): SidebarPref {
  try {
    const raw = localStorage.getItem(SIDEBAR_PREF_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<SidebarPref>;
      return { wideCollapsed: p.wideCollapsed === true, tablet: p.tablet === true };
    }
  } catch {}
  return { wideCollapsed: false, tablet: false };
}
function saveSidebarPref(patch: Partial<SidebarPref>) {
  try { localStorage.setItem(SIDEBAR_PREF_KEY, JSON.stringify({ ...loadSidebarPref(), ...patch })); } catch {}
}

function loadNavCollapsed(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(NAV_COLLAPSE_KEY);
    if (raw) return JSON.parse(raw) as Record<string, boolean>;
  } catch {}
  return {};
}

const TEAM_ICON = <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>;
const SETLIST_ICON = <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>;
const FOLDER_ICON = <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>;

// The app header is in normal flow (not sticky), so it scrolls away. The
// fixed sidebar and its overlay scrim track its bottom edge via this CSS
// variable: under the header at the top of the page, rising to the top of the
// screen as it scrolls off, so no strip of page shows above them. Updated
// synchronously in the scroll handler (same frame, no lag). Falls back to the
// header's fixed height (3.5rem + safe area) before this runs.
function useHeaderBottomVar() {
  useEffect(() => {
    const root = document.documentElement;
    let last = -1;
    const update = () => {
      const header = document.querySelector<HTMLElement>("[data-app-header]");
      if (!header) return;
      const bottom = Math.max(0, Math.round(header.getBoundingClientRect().bottom));
      if (bottom === last) return;
      last = bottom;
      root.style.setProperty("--wp-header-bottom", bottom + "px");
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    const header = document.querySelector<HTMLElement>("[data-app-header]");
    if (ro && header) ro.observe(header);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      ro?.disconnect();
      root.style.removeProperty("--wp-header-bottom");
    };
  }, []);
}

function Sidebar({
  view, onNavigate, folders, groups, songsCount, sidebarOpen, desktopCollapsed, onClose,
  onAddSong, onCreateFolder, onCreateSetlist, onCreateTeam, currentUserId,
}: {
  currentUserId: string;
  view: View;
  onNavigate: (v: View) => void;
  folders: Folder[];
  groups: Group[];
  songsCount: number;
  sidebarOpen: boolean;
  desktopCollapsed: boolean;
  onClose: () => void;
  onAddSong: () => void;
  onCreateFolder: (name: string) => void | Promise<unknown>;
  onCreateSetlist: (name: string) => void | Promise<unknown>;
  onCreateTeam: (name: string) => void | Promise<unknown>;
}) {
  useHeaderBottomVar();
  const isLibrary = (filter: "all" | "favorites" | "recent") =>
    view.kind === "library" && view.filter === filter;
  const isFolderActive = (id: string) =>
    view.kind === "folders" && view.subview === id;
  const isTeamActive = (id: string) =>
    view.kind === "groups" && view.teamId === id;

  // Navigate + auto-hide the panel. onClose closes it on mobile; on desktop the
  // panel is permanently visible (md:translate-x-0) so this is a no-op there.
  const go = (v: View) => { onNavigate(v); onClose(); };

  const folderList = folders.filter((f) => f.type === "folder");
  // My setlists, including ones I've shared with a team (sharing ≠ moving).
  const setlistList = folders.filter((f) => f.type === "setlist" && (!f.groupId || f.ownerId === currentUserId));

  // Collapsed-section state, persisted to localStorage so it survives reloads.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => loadNavCollapsed());
  const toggle = (k: string) =>
    setCollapsed((c) => {
      const next = { ...c, [k]: !c[k] };
      try { localStorage.setItem(NAV_COLLAPSE_KEY, JSON.stringify(next)); } catch {}
      return next;
    });

  // Inline quick-create: which section's text input is showing.
  const [creating, setCreating] = useState<null | "folder" | "setlist" | "team">(null);
  const [createValue, setCreateValue] = useState("");
  const beginCreate = (w: "folder" | "setlist" | "team") => {
    const key = w === "folder" ? "folders" : w === "setlist" ? "setlists" : "teams";
    setCollapsed((c) => (c[key] ? { ...c, [key]: false } : c)); // expand so the input is visible
    setCreateValue("");
    setCreating(w);
  };
  const submitCreate = () => {
    const name = createValue.trim();
    if (name) {
      if (creating === "folder") void onCreateFolder(name);
      else if (creating === "setlist") void onCreateSetlist(name);
      else if (creating === "team") void onCreateTeam(name);
    }
    setCreating(null);
    setCreateValue("");
  };
  const cancelCreate = () => { setCreating(null); setCreateValue(""); };

  return (
    <aside className={
      "fixed top-[var(--wp-header-bottom,calc(3.5rem+env(safe-area-inset-top,0px)))] bottom-0 left-0 z-40 w-[240px] flex flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2 py-3 gap-0.5 overflow-y-auto transition-transform duration-200 ease-in-out print:hidden lg:shadow-none " +
      // Below lg (phone / portrait tablet) the panel is an overlay driven by
      // sidebarOpen; at lg+ it is an in-flow column (main is padded by 240px)
      // that ☰ or performance mode slides off-screen.
      (sidebarOpen ? "translate-x-0 shadow-xl " : "-translate-x-full ") +
      (desktopCollapsed ? "lg:-translate-x-full" : "lg:translate-x-0")
    }>
      {/* ── Library ── */}
      <NavSection label="Library" count={songsCount} collapsed={!!collapsed.library}
        onToggle={() => toggle("library")} onAdd={onAddSong} addLabel="Add song" />
      {!collapsed.library && (
        <>
          <SidebarItem active={isLibrary("all")} onClick={() => go({ kind: "library", filter: "all" })}
            icon={<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 17V5l12-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="15" r="3"/></svg>}>
            All Songs
          </SidebarItem>
          <SidebarItem active={isLibrary("favorites")} onClick={() => go({ kind: "library", filter: "favorites" })}
            icon={<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><polygon points="12 2 15 9 22 9.5 17 14.5 18.5 22 12 18 5.5 22 7 14.5 2 9.5 9 9 12 2"/></svg>}>
            Favourites
          </SidebarItem>
          <SidebarItem active={isLibrary("recent")} onClick={() => go({ kind: "library", filter: "recent" })}
            icon={<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>}>
            Recent
          </SidebarItem>
        </>
      )}

      {/* ── Folders ── */}
      <NavSection label="Folders" count={folderList.length} collapsed={!!collapsed.folders}
        onToggle={() => toggle("folders")} onAdd={() => beginCreate("folder")} addLabel="New folder" />
      {!collapsed.folders && (
        <>
          {creating === "folder" && (
            <NavCreateInput placeholder="Folder name" value={createValue} onChange={setCreateValue} onSubmit={submitCreate} onCancel={cancelCreate} />
          )}
          <SidebarItem active={view.kind === "folders" && view.subview === "all" && view.tab === "folders"}
            onClick={() => go({ kind: "folders", subview: "all", tab: "folders" })}
            icon={<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>}>
            All Folders
          </SidebarItem>
          {folderList.map((f) => (
            <SidebarItem key={f.id} active={isFolderActive(f.id)}
              onClick={() => go({ kind: "folders", subview: f.id })}
              icon={FOLDER_ICON}>
              {f.name}
            </SidebarItem>
          ))}
        </>
      )}

      {/* ── Setlists ── */}
      <NavSection label="Setlists" count={setlistList.length} collapsed={!!collapsed.setlists}
        onToggle={() => toggle("setlists")} onAdd={() => beginCreate("setlist")} addLabel="New setlist" />
      {!collapsed.setlists && (
        <>
          {creating === "setlist" && (
            <NavCreateInput placeholder="Setlist name" value={createValue} onChange={setCreateValue} onSubmit={submitCreate} onCancel={cancelCreate} />
          )}
          <SidebarItem active={view.kind === "folders" && view.subview === "all" && view.tab === "setlists"}
            onClick={() => go({ kind: "folders", subview: "all", tab: "setlists" })}
            icon={<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="8" y2="9"/></svg>}>
            All Setlists
          </SidebarItem>
          {setlistList.length === 0 && creating !== "setlist" && <NavEmpty>No setlists yet</NavEmpty>}
          {setlistList.map((f) => (
            <SidebarItem key={f.id} active={isFolderActive(f.id)}
              onClick={() => go({ kind: "folders", subview: f.id })}
              icon={SETLIST_ICON}>
              {f.name}
            </SidebarItem>
          ))}
        </>
      )}

      {/* ── Teams ── */}
      <NavSection label="Teams" count={groups.length} collapsed={!!collapsed.teams}
        onToggle={() => toggle("teams")} onAdd={() => beginCreate("team")} addLabel="New team" />
      {!collapsed.teams && (
        <>
          {creating === "team" && (
            <NavCreateInput placeholder="Team name" value={createValue} onChange={setCreateValue} onSubmit={submitCreate} onCancel={cancelCreate} />
          )}
          {groups.length === 0 && creating !== "team" && (
            <SidebarItem active={view.kind === "groups"} onClick={() => go({ kind: "groups" })} icon={TEAM_ICON}>
              Worship Team
            </SidebarItem>
          )}
          {groups.map((g) => (
            <SidebarItem key={g.id} active={isTeamActive(g.id)}
              onClick={() => go({ kind: "groups", teamId: g.id })} icon={TEAM_ICON}>
              {g.name}
            </SidebarItem>
          ))}
        </>
      )}

      <div className="mt-auto pt-3">
        <SidebarItem active={view.kind === "settings"} onClick={() => go({ kind: "settings" })}
          icon={<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>}>
          Settings
        </SidebarItem>
      </div>
    </aside>
  );
}

// Collapsible section header on a lavender band (inset, rounded): purple
// chevron + bold uppercase label + count, and a filled purple + circle on the
// right (same look as the floating-nav +).
function NavSection({ label, count, collapsed, onToggle, onAdd, addLabel }: {
  label: string; count: number; collapsed: boolean; onToggle: () => void; onAdd: () => void; addLabel: string;
}) {
  return (
    <div className="flex items-center gap-1 mx-1 mt-3 mb-1 first:mt-0 pl-0.5 pr-1.5 py-1 rounded-[11px] bg-[#f2eefe] dark:bg-[#231d38]">
      <button type="button" onClick={onToggle} aria-expanded={!collapsed}
        className="flex-1 min-w-0 flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-bold uppercase tracking-[0.07em] text-[#8574f0] dark:text-[#b3a3ff] hover:text-[#6350ef] dark:hover:text-[#d9d0ff] transition-colors">
        <svg className={"shrink-0 transition-transform duration-200 " + (collapsed ? "-rotate-90" : "")} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
        <span className="truncate">{label} ({count})</span>
      </button>
      <button type="button" onClick={onAdd} aria-label={addLabel} title={addLabel}
        className="w-[26px] h-[26px] shrink-0 rounded-full flex items-center justify-center bg-[#8574f0] text-white shadow-sm shadow-violet-500/30 hover:bg-[#735fee] transition-colors">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
      </button>
    </div>
  );
}

function NavCreateInput({ placeholder, value, onChange, onSubmit, onCancel }: {
  placeholder: string; value: string; onChange: (v: string) => void; onSubmit: () => void; onCancel: () => void;
}) {
  return (
    <input
      autoFocus
      type="text"
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => { if (e.key === "Enter") onSubmit(); else if (e.key === "Escape") onCancel(); }}
      onBlur={onCancel}
      className="w-full h-9 px-2.5 mb-0.5 rounded-lg text-base sm:text-sm bg-slate-50 dark:bg-slate-800 border border-[#9d8bff] dark:border-[#6350ef] outline-none focus:ring-2 focus:ring-[#735fee]/20"
    />
  );
}

function NavEmpty({ children }: { children: React.ReactNode }) {
  return <div className="px-2.5 py-1.5 text-xs text-slate-500 dark:text-slate-600">{children}</div>;
}

function SidebarItem({ active, onClick, icon, children }: {
  active: boolean; onClick: () => void; icon: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick}
      className={`w-full text-left h-9 px-2.5 rounded-lg text-sm flex items-center gap-2.5 transition-colors ${
        active
          ? "bg-[#efe9fe] dark:bg-[#2a2440]/70 text-[#6350ef] dark:text-[#d9d0ff] font-medium ring-1 ring-inset ring-[#e0d6fb]/70 dark:ring-[#2f2852]"
          : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70"
      }`}>
      <span className={`shrink-0 ${active ? "text-[#735fee] dark:text-[#b3a3ff]" : "text-slate-500 dark:text-slate-500"}`}>
        {icon}
      </span>
      <span className="truncate">{children}</span>
    </button>
  );
}

function BottomTabs({ view, onNavigate, onAdd }: { view: View; onNavigate: (v: View) => void; onAdd: () => void }) {
  const isSongsTab = view.kind === "library" || view.kind === "editor";
  return (
    // Floating bar: inset 12px from the sides and 8px from the bottom, 56px tall,
    // so its top edge sits at 64px — exactly where the old edge-to-edge bar's
    // did. Everything positioned against it (main pb-20, toasts, bulk-action
    // pill) keeps clearing it unchanged. Barely-there lavender + soft violet shadow.
    <nav data-bottom-nav className="md:hidden fixed bottom-[calc(0.5rem+env(safe-area-inset-bottom,0px))] left-3 right-3 z-30 h-14 px-2 rounded-full bg-[#f3f0ff] dark:bg-[#1d1832] ring-1 ring-violet-200/80 dark:ring-violet-900/60 shadow-lg shadow-violet-900/10 dark:shadow-black/40 flex items-stretch print:hidden">
      <BottomTab active={isSongsTab} onClick={() => onNavigate({ kind: "library", filter: "all" })} label="Songs"
        icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 17V5l12-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="15" r="3"/></svg>} />
      <BottomTab active={view.kind === "folders" && view.tab === "folders"} onClick={() => onNavigate({ kind: "folders", subview: "all", tab: "folders" })} label="Folders"
        icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>} />
      <BottomTab active={view.kind === "folders" && view.tab !== "folders"} onClick={() => onNavigate({ kind: "folders", subview: "all", tab: "setlists" })} label="Setlists"
        icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="8" y2="9"/></svg>} />
      <BottomTab active={view.kind === "groups"} onClick={() => onNavigate({ kind: "groups" })} label="Teams"
        icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>} />
      <div className="flex-1 flex items-center justify-center">
        <button type="button" onClick={onAdd} aria-label="Add song"
          className="w-10 h-10 rounded-full bg-[#735fee] text-white shadow-md shadow-violet-500/30 hover:bg-[#6650e6] flex items-center justify-center transition-colors">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>
      </div>
    </nav>
  );
}

function BottomTab({ active, onClick, label, icon }: {
  active: boolean; onClick: () => void; label: string; icon: React.ReactNode;
}) {
  return (
    // flex-1 so all five tabs + the [+] share the width evenly. Labels kept tight
    // (text-[10px], leading-none) so they never truncate on a ~320px phone. The tap
    // target is the full 56px-tall cell (above the 44px min); the visible pill
    // hugs icon + label. Inactive = soft purple-grey; active = brand purple on a
    // slightly deeper lavender pill.
    <button type="button" onClick={onClick} aria-current={active ? "page" : undefined}
      className={`group flex-1 min-w-0 h-full flex items-center justify-center px-0.5 transition-colors ${
        active ? "text-[#6a4cf0] dark:text-violet-300" : "text-[#7364a3] dark:text-[#ada3d3] hover:text-[#5d4f8f] dark:hover:text-violet-200"
      }`}>
      <span className={`flex flex-col items-center gap-0.5 px-3 py-1 rounded-full transition-colors ${
        active ? "bg-[#dbd9ea] dark:bg-violet-500/20" : ""
      }`}>
        {icon}
        <span className={`text-[10px] leading-none ${active ? "font-semibold" : "font-medium"}`}>{label}</span>
      </span>
    </button>
  );
}

function Placeholder({ icon, title, body }: { icon: "folder" | "users"; title: string; body: string }) {
  return (
    <div className="max-w-3xl w-full mx-auto px-4 sm:px-6 py-12 md:py-16">
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-10 md:p-14 text-center">
        <div className="inline-flex w-14 h-14 rounded-2xl bg-[#efe9fe] dark:bg-[#2a2440] items-center justify-center text-[#735fee] dark:text-[#b3a3ff] mb-4">
          {icon === "folder" ? (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
          ) : (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
          )}
        </div>
        <h2 className="text-xl font-bold mb-1">{title}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{body}</p>
      </div>
    </div>
  );
}

function EmptyState({ message, cta, onAction }: { message: string; cta: string; onAction: () => void }) {
  return (
    <div className="max-w-md w-full mx-auto px-4 sm:px-6 py-16 text-center">
      <p className="text-slate-500 dark:text-slate-400 mb-4">{message}</p>
      <button type="button" onClick={onAction}
        className="h-10 px-4 rounded-lg text-sm font-medium bg-[#735fee] hover:bg-[#6650e6] text-white transition-colors">
        {cta}
      </button>
    </div>
  );
}

// Asked before deleting a setlist that holds the user's private versions.
function DeleteVersionsPrompt({ name, titles, onChoose }: {
  name: string;
  titles: string[];
  onChoose: (choice: "save" | "delete" | "cancel") => void;
}) {
  const n = titles.length;
  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-0 sm:p-4"
      {...backdropDismiss(() => onChoose("cancel"))}>
      <div role="dialog" aria-modal="true" aria-labelledby="del-versions-title"
        className="w-full sm:max-w-sm bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl p-5 space-y-4">
        <div>
          <h2 id="del-versions-title" className="font-semibold text-sm">Save your edited versions first?</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
            &ldquo;{name}&rdquo; has {n} private version{n === 1 ? "" : "s"} you made
            ({titles.slice(0, 3).join(", ")}{n > 3 ? ", …" : ""}).
            Save {n === 1 ? "it" : "them"} to your library before deleting the setlist?
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <button type="button" onClick={() => onChoose("save")}
            className="h-10 rounded-xl bg-[#735fee] hover:bg-[#6650e6] text-white text-sm font-semibold">Save to library &amp; delete setlist</button>
          <button type="button" onClick={() => onChoose("delete")}
            className="h-10 rounded-xl text-sm font-medium text-rose-700 dark:text-rose-400 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-950/60">Delete anyway</button>
          <button type="button" onClick={() => onChoose("cancel")}
            className="h-10 rounded-xl text-sm font-medium bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700">Cancel</button>
        </div>
      </div>
    </div>
  );
}
