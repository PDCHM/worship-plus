-- ============================================================================
-- setlist_teams — share one setlist with several teams (multi-team sharing)
-- ============================================================================
-- Naming: setlists are public.folders rows with type = 'setlist'; teams are
-- public.groups. The legacy single-team link is folders.group_id.
--
-- What this does:
--   1. New join table setlist_teams(setlist_id → folders, team_id → groups,
--      created_at), unique per (setlist_id, team_id), indexed on both FKs.
--   2. Backfills one row per setlist that already has a group_id.
--   3. Every access path that used to check folders.group_id now checks
--      "any team linked to the setlist", with the SAME role per path as today:
--        read  (setlist row, songs list, schedule, song content, private
--               versions)            → member of any linked team
--        edit  (rename/date, add/remove/reorder songs, schedule,
--               share a version)     → leader/co-leader/editor of any linked team
--        delete a team setlist       → leader/co-leader of any linked team
--      Plus song exposure: a song may only be placed in a team setlist if it is
--      the caller's own, or already shared with EVERY linked team (stricter
--      than per-team, never broader).
--   4. folders.group_id is kept. It becomes the "primary" team and is kept in
--      sync both ways, so older app versions keep working:
--        • app sets folders.group_id        → matching link added/removed
--        • links added/removed in the table → group_id follows (first link)
--   5. RLS on setlist_teams: the setlist owner adds/removes links (only to
--      teams where they are a leader/co-leader/editor, same as today); owners
--      and members of any linked team can see the links.
--
-- Nothing is dropped. Safe to re-run.
-- ============================================================================

begin;

-- ── 1. Table ────────────────────────────────────────────────────────────────
create table if not exists public.setlist_teams (
  setlist_id uuid not null references public.folders(id) on delete cascade,
  team_id    uuid not null references public.groups(id)  on delete cascade,
  created_at timestamptz not null default now(),
  constraint setlist_teams_pkey primary key (setlist_id, team_id)  -- = unique(setlist_id, team_id)
);
create index if not exists setlist_teams_setlist_id_idx on public.setlist_teams(setlist_id);
create index if not exists setlist_teams_team_id_idx    on public.setlist_teams(team_id);

-- ── 2. Backfill (before the triggers below exist) ───────────────────────────
insert into public.setlist_teams (setlist_id, team_id, created_at)
select f.id, f.group_id, f.created_at
from public.folders f
where f.type = 'setlist' and f.group_id is not null
on conflict (setlist_id, team_id) do nothing;

-- ── 3. Helpers ──────────────────────────────────────────────────────────────
-- All teams a setlist is shared with (join table + legacy group_id).
-- Internal — called only from the SECURITY DEFINER helpers below.
create or replace function public.setlist_team_ids(p_folder uuid)
returns setof uuid
language sql
security definer
stable
set search_path = public
as $$
  select st.team_id
  from public.setlist_teams st
  join public.folders f on f.id = st.setlist_id and f.type = 'setlist'
  where st.setlist_id = p_folder
  union
  select f.group_id
  from public.folders f
  where f.id = p_folder and f.type = 'setlist' and f.group_id is not null;
$$;
revoke all on function public.setlist_team_ids(uuid) from public, anon, authenticated;

create or replace function public.setlist_has_team(p_folder uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.setlist_team_ids(p_folder));
$$;

create or replace function public.is_setlist_team_member(p_folder uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.setlist_team_ids(p_folder) t(team_id)
    where public.is_group_member(t.team_id)
  );
$$;

create or replace function public.can_edit_setlist_team(p_folder uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.setlist_team_ids(p_folder) t(team_id)
    where public.can_edit_group_content(t.team_id)
  );
$$;

create or replace function public.is_setlist_team_manager(p_folder uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.setlist_team_ids(p_folder) t(team_id)
    where public.is_group_manager(t.team_id)
  );
$$;

revoke all on function public.setlist_has_team(uuid)        from public;
revoke all on function public.is_setlist_team_member(uuid)  from public;
revoke all on function public.can_edit_setlist_team(uuid)   from public;
revoke all on function public.is_setlist_team_manager(uuid) from public;
grant execute on function public.setlist_has_team(uuid)        to authenticated;
grant execute on function public.is_setlist_team_member(uuid)  to authenticated;
grant execute on function public.can_edit_setlist_team(uuid)   to authenticated;
grant execute on function public.is_setlist_team_manager(uuid) to authenticated;

-- ── 4. Song access through team setlists ────────────────────────────────────
-- Same as before, plus teams linked through setlist_teams.
create or replace function public.song_access_groups(p_song uuid)
returns setof uuid
language sql
security definer
stable
set search_path = public
as $$
  select g.group_id
  from (
    select gs.group_id from public.group_songs gs where gs.song_id = p_song
    union
    select f.group_id
    from public.folder_songs fs
    join public.folders f on f.id = fs.folder_id
    where fs.song_id = p_song and f.type = 'setlist' and f.group_id is not null
    union
    select st.team_id
    from public.folder_songs fs
    join public.folders f on f.id = fs.folder_id and f.type = 'setlist'
    join public.setlist_teams st on st.setlist_id = f.id
    where fs.song_id = p_song
  ) g
  join public.songs s on s.id = p_song
  where exists (
    select 1 from public.group_members om
    where om.group_id = g.group_id and om.user_id = s.user_id and om.status = 'joined'
  );
$$;
revoke all on function public.song_access_groups(uuid) from public, anon, authenticated;

-- Team setlist: own song, or a published song already shared with EVERY team
-- the setlist is linked to. Personal folder/setlist: any song you can read.
create or replace function public.can_place_song(p_folder uuid, p_song uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    when f.type = 'setlist' and public.setlist_has_team(f.id) then
      exists (select 1 from public.songs s where s.id = p_song and s.user_id = auth.uid())
      or (
        not coalesce((select s.is_draft from public.songs s where s.id = p_song), false)
        and not exists (
          select 1 from public.setlist_team_ids(f.id) t(team_id)
          where not exists (
            select 1 from public.song_access_groups(p_song) g(group_id)
            where g.group_id = t.team_id
          )
        )
      )
    else public.can_read_song(p_song)
  end
  from public.folders f
  where f.id = p_folder;
$$;
revoke all on function public.can_place_song(uuid, uuid) from public;
grant execute on function public.can_place_song(uuid, uuid) to authenticated;

create or replace function public.add_song_to_folder(p_folder_id uuid, p_song_id uuid, p_position integer)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare new_row record;
begin
  if not exists (
    select 1 from public.folders f
    where f.id = p_folder_id
      and (
        f.user_id = auth.uid()
        or (f.type = 'setlist' and public.can_edit_setlist_team(f.id))
      )
  ) then
    raise exception 'access denied: you cannot add songs to this setlist' using errcode = '42501';
  end if;
  if not coalesce(public.can_place_song(p_folder_id, p_song_id), false) then
    raise exception 'access denied: song not available for this setlist' using errcode = '42501';
  end if;
  insert into public.folder_songs(folder_id, song_id, position)
  values (p_folder_id, p_song_id, p_position)
  on conflict (folder_id, song_id) do nothing
  returning * into new_row;
  return row_to_json(new_row);
end;
$$;
revoke all on function public.add_song_to_folder(uuid, uuid, integer) from public;
grant execute on function public.add_song_to_folder(uuid, uuid, integer) to authenticated;

create or replace function public.share_setlist_version(p_folder_id uuid, p_original_song_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare v_version uuid;
begin
  if not exists (
    select 1 from public.folders f
    where f.id = p_folder_id
      and f.type = 'setlist'
      and (
        f.user_id = auth.uid()
        or public.can_edit_setlist_team(f.id)
      )
  ) then
    raise exception 'access denied: only the setlist owner or a team leader/editor can share' using errcode = '42501';
  end if;

  select o.override_song_id into v_version
  from public.setlist_song_overrides o
  join public.songs s on s.id = o.override_song_id and s.user_id = auth.uid()
  where o.folder_id = p_folder_id
    and o.original_song_id = p_original_song_id
    and o.user_id = auth.uid();
  if v_version is null then
    raise exception 'no private version of this song in this setlist' using errcode = 'P0002';
  end if;

  if not exists (
    select 1 from public.folder_songs
    where folder_id = p_folder_id and song_id = p_original_song_id
  ) then
    raise exception 'that song is no longer in this setlist' using errcode = 'P0002';
  end if;

  update public.songs set setlist_scope = null, is_draft = false where id = v_version;

  update public.folder_songs
     set song_id = v_version
   where folder_id = p_folder_id and song_id = p_original_song_id;

  delete from public.setlist_song_overrides
   where folder_id = p_folder_id and original_song_id = p_original_song_id and user_id = auth.uid();

  update public.setlist_song_overrides
     set original_song_id = v_version
   where folder_id = p_folder_id and original_song_id = p_original_song_id;

  return v_version;
end;
$$;
revoke all on function public.share_setlist_version(uuid, uuid) from public;
grant execute on function public.share_setlist_version(uuid, uuid) to authenticated;

-- ── 5. Policies: same roles as today, across every linked team ──────────────
drop policy if exists folders_setlist_group_read on public.folders;
create policy folders_setlist_group_read on public.folders
  for select to authenticated
  using (type = 'setlist' and public.is_setlist_team_member(id));

-- WITH CHECK keeps "a team setlist can't be made personal by a non-owner"
-- (group_id must stay set); changing group_id is still checked by folders_guard.
drop policy if exists folders_setlist_group_write on public.folders;
create policy folders_setlist_group_write on public.folders
  for all to authenticated
  using (type = 'setlist' and public.can_edit_setlist_team(id))
  with check (
    type = 'setlist'
    and group_id is not null
    and (public.can_edit_group_content(group_id) or public.can_edit_setlist_team(id))
  );

drop policy if exists folders_team_setlist_delete_managers on public.folders;
create policy folders_team_setlist_delete_managers on public.folders
  as restrictive
  for delete to authenticated
  using (
    type <> 'setlist'
    or not public.setlist_has_team(id)
    or public.is_setlist_team_manager(id)
  );

drop policy if exists folder_songs_setlist_group_read on public.folder_songs;
create policy folder_songs_setlist_group_read on public.folder_songs
  for select to authenticated
  using (public.is_setlist_team_member(folder_songs.folder_id));

drop policy if exists folder_songs_setlist_group_write on public.folder_songs;
create policy folder_songs_setlist_group_write on public.folder_songs
  for all to authenticated
  using (public.can_edit_setlist_team(folder_songs.folder_id))
  with check (public.can_edit_setlist_team(folder_songs.folder_id));

drop policy if exists setlist_events_group_read on public.setlist_events;
create policy setlist_events_group_read on public.setlist_events
  for select to authenticated
  using (public.is_setlist_team_member(setlist_events.folder_id));

drop policy if exists setlist_events_group_write on public.setlist_events;
create policy setlist_events_group_write on public.setlist_events
  for all to authenticated
  using (public.can_edit_setlist_team(setlist_events.folder_id))
  with check (public.can_edit_setlist_team(setlist_events.folder_id));

drop policy if exists setlist_song_overrides_insert on public.setlist_song_overrides;
create policy setlist_song_overrides_insert on public.setlist_song_overrides
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.songs s
      where s.id = override_song_id and s.user_id = (select auth.uid())
    )
    and exists (
      select 1 from public.folders f
      where f.id = folder_id
        and f.type = 'setlist'
        and (f.user_id = (select auth.uid()) or public.is_setlist_team_member(f.id))
    )
  );

-- ── 6. RLS on setlist_teams ─────────────────────────────────────────────────
alter table public.setlist_teams enable row level security;

drop policy if exists setlist_teams_read on public.setlist_teams;
create policy setlist_teams_read on public.setlist_teams
  for select to authenticated
  using (
    exists (select 1 from public.folders f where f.id = setlist_teams.setlist_id and f.user_id = (select auth.uid()))
    or public.is_setlist_team_member(setlist_teams.setlist_id)
  );

-- Owner only, and only to a team where they lead/co-lead/edit (same rule as
-- setting folders.group_id today). No UPDATE policy: links are add/remove.
drop policy if exists setlist_teams_owner_insert on public.setlist_teams;
create policy setlist_teams_owner_insert on public.setlist_teams
  for insert to authenticated
  with check (
    exists (select 1 from public.folders f where f.id = setlist_teams.setlist_id and f.user_id = (select auth.uid()) and f.type = 'setlist')
    and public.can_edit_group_content(setlist_teams.team_id)
  );

drop policy if exists setlist_teams_owner_delete on public.setlist_teams;
create policy setlist_teams_owner_delete on public.setlist_teams
  for delete to authenticated
  using (
    exists (select 1 from public.folders f where f.id = setlist_teams.setlist_id and f.user_id = (select auth.uid()))
  );

grant select, insert, delete on public.setlist_teams to authenticated;

-- ── 7. Guards and two-way sync with folders.group_id ────────────────────────
-- The sync triggers mark themselves with a transaction-local flag so the
-- other side doesn't echo back. A guard is only skipped when that flag is set
-- AND the write comes from inside a trigger (pg_trigger_depth() > 1), so a
-- client can never skip it.

-- Adding a team link: same checks as attaching a setlist to a team today.
create or replace function public.setlist_teams_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_setting('wp.setlist_teams_sync', true) = 'on' and pg_trigger_depth() > 1 then
    return new;
  end if;
  if not exists (select 1 from public.folders f where f.id = new.setlist_id and f.type = 'setlist') then
    raise exception 'only setlists can be shared with a team' using errcode = '42501';
  end if;
  if not public.is_end_user_request() then
    return new;
  end if;
  if not public.can_edit_group_content(new.team_id) then
    raise exception 'You can only share a setlist with a team where you are a leader or editor.' using errcode = '42501';
  end if;
  if exists (
    select 1
    from public.folder_songs fs
    join public.songs s on s.id = fs.song_id
    where fs.folder_id = new.setlist_id
      and s.user_id is distinct from auth.uid()
      and not exists (
        select 1 from public.song_access_groups(fs.song_id) g(group_id) where g.group_id = new.team_id
      )
  ) then
    raise exception 'This setlist has songs that are not yours and are not shared with that team.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists setlist_teams_guard on public.setlist_teams;
create trigger setlist_teams_guard
  before insert or update on public.setlist_teams
  for each row execute function public.setlist_teams_guard();

-- folders_guard: unchanged, except it stands aside for the sync trigger's own
-- group_id update (which the setlist_teams policies/guard already checked).
create or replace function public.folders_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_end_user_request() then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id then
    raise exception 'access denied: a setlist''s owner cannot be changed' using errcode = '42501';
  end if;
  if current_setting('wp.setlist_teams_sync', true) = 'on' and pg_trigger_depth() > 1 then
    return new;
  end if;
  if new.group_id is not null
     and (tg_op = 'INSERT' or new.group_id is distinct from old.group_id or new.type is distinct from old.type) then
    if new.type <> 'setlist' then
      raise exception 'only setlists can be shared with a team' using errcode = '42501';
    end if;
    if not public.can_edit_group_content(new.group_id) then
      raise exception 'You can only share a setlist with a team where you are a leader or editor.' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and exists (
      select 1
      from public.folder_songs fs
      join public.songs s on s.id = fs.song_id
      where fs.folder_id = new.id
        and s.user_id is distinct from auth.uid()
        and not exists (
          select 1 from public.song_access_groups(fs.song_id) g(group_id) where g.group_id = new.group_id
        )
    ) then
      raise exception 'This setlist has songs that are not yours and are not shared with that team.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists folders_guard on public.folders;
create trigger folders_guard
  before insert or update on public.folders
  for each row execute function public.folders_guard();

-- folders.group_id → setlist_teams (older app versions / the team chip).
-- Changing the team swaps that one link; clearing it removes that link and
-- promotes another linked team (if any) to group_id.
create or replace function public.folders_sync_setlist_teams()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_next uuid;
begin
  if current_setting('wp.setlist_teams_sync', true) = 'on' then
    return null;
  end if;
  perform set_config('wp.setlist_teams_sync', 'on', true);

  if new.type <> 'setlist' then
    delete from public.setlist_teams where setlist_id = new.id;
  else
    if tg_op = 'UPDATE' and old.group_id is not null and old.group_id is distinct from new.group_id then
      delete from public.setlist_teams where setlist_id = new.id and team_id = old.group_id;
    end if;
    if new.group_id is not null then
      insert into public.setlist_teams (setlist_id, team_id)
      values (new.id, new.group_id)
      on conflict (setlist_id, team_id) do nothing;
    elsif tg_op = 'UPDATE' and old.group_id is not null then
      select st.team_id into v_next
      from public.setlist_teams st
      where st.setlist_id = new.id and st.team_id <> old.group_id
      order by st.created_at, st.team_id
      limit 1;
      if v_next is not null then
        update public.folders set group_id = v_next where id = new.id;
      end if;
    end if;
  end if;

  perform set_config('wp.setlist_teams_sync', 'off', true);
  return null;
end;
$$;
drop trigger if exists folders_sync_setlist_teams on public.folders;
create trigger folders_sync_setlist_teams
  after insert or update of group_id, type on public.folders
  for each row execute function public.folders_sync_setlist_teams();

-- setlist_teams → folders.group_id: group_id stays on a linked team (keeps
-- the current one while it's still linked, else the earliest link, else null).
create or replace function public.setlist_teams_sync_folder()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_folder uuid := coalesce(new.setlist_id, old.setlist_id);
  v_cur    uuid;
  v_next   uuid;
begin
  if current_setting('wp.setlist_teams_sync', true) = 'on' then
    return null;
  end if;
  select f.group_id into v_cur from public.folders f where f.id = v_folder and f.type = 'setlist';
  if not found then
    return null;  -- setlist itself is being deleted
  end if;
  if v_cur is not null and exists (
    select 1 from public.setlist_teams st where st.setlist_id = v_folder and st.team_id = v_cur
  ) then
    return null;
  end if;
  select st.team_id into v_next
  from public.setlist_teams st
  where st.setlist_id = v_folder
  order by st.created_at, st.team_id
  limit 1;
  if v_next is distinct from v_cur then
    perform set_config('wp.setlist_teams_sync', 'on', true);
    update public.folders set group_id = v_next where id = v_folder;
    perform set_config('wp.setlist_teams_sync', 'off', true);
  end if;
  return null;
end;
$$;
drop trigger if exists setlist_teams_sync_folder on public.setlist_teams;
create trigger setlist_teams_sync_folder
  after insert or delete on public.setlist_teams
  for each row execute function public.setlist_teams_sync_folder();

commit;
