-- ============================================================
-- setlist_public_preview(p_setlist_id) — read-only data for the "Send
-- preview" link (/setlist/<id>) when the visitor is signed out.
--
-- Same pattern as invite_preview: callable by anon, SECURITY DEFINER, and
-- access is purely by the unguessable setlist UUID (no listing, no search).
-- Returns ONE row for a setlist, NO rows for anything else (unknown id, a
-- plain folder, null). It returns only:
--   • name         — the setlist name
--   • event_dates  — dates (no time, label, location or notes) of the
--                    setlist's Event entries in setlist_events, ascending,
--                    as calendar dates in Asia/Singapore (the app's display
--                    timezone); rehearsals are left out
--   • songs        — in setlist order: title, artist, key
-- Never returns lyrics, chords, song content, member info, user ids or
-- folder/group ids. Draft songs (owner-only in the app) are left out.
-- Modifies nothing. Additive: no table, policy or column changes.
-- ============================================================

create or replace function public.setlist_public_preview(p_setlist_id uuid)
returns table (
  name         text,
  event_dates  date[],
  songs        jsonb
)
language sql
security definer
stable
set search_path = public
as $$
  select
    f.name,
    coalesce((
      select array_agg(d order by d)
      from (
        select distinct (e.event_date at time zone 'Asia/Singapore')::date as d
        from public.setlist_events e
        where e.folder_id = f.id and e.event_type in ('event', 'service')
        limit 50
      ) ev
    ), '{}'::date[]),
    coalesce((
      select jsonb_agg(jsonb_build_object('title', s.title, 'artist', s.artist, 'key', s.key) order by fs.position, fs.id)
      from (
        select fs0.song_id, fs0.position, fs0.id
        from public.folder_songs fs0
        where fs0.folder_id = f.id
        order by fs0.position, fs0.id
        limit 200
      ) fs
      join public.songs s on s.id = fs.song_id and not coalesce(s.is_draft, false)
    ), '[]'::jsonb)
  from public.folders f
  where p_setlist_id is not null
    and f.id   = p_setlist_id
    and f.type = 'setlist'
  limit 1;
$$;

revoke all on function public.setlist_public_preview(uuid) from public;
grant execute on function public.setlist_public_preview(uuid) to anon, authenticated;
