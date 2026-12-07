-- ============================================================
-- Worship+ Supabase schema
-- Run this in the Supabase SQL editor.
-- Safe to re-run: all statements are idempotent.
-- ============================================================

create extension if not exists "pgcrypto";

-- ============================================================
-- Tables
-- ============================================================

create table if not exists public.songs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  title       text not null,
  artist      text,
  key         text,
  bpm         integer,
  capo        integer,
  favorite    boolean not null default false,
  -- Draft songs are owner-only: hidden from group members / shared setlists
  -- until the owner toggles them back to published. Enforced in can_read_song
  -- and the songs_group_read / songs_setlist_group_read policies below.
  is_draft    boolean not null default false,
  -- Time signature, e.g. '4/4'. NULL = unset, read as 4/4 by the app; the top
  -- number drives the visual metronome's beat count.
  time_signature text default '4/4',
  data        jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
-- Backfill the column on existing installs (create table above is a no-op when
-- the table already exists).
alter table public.songs add column if not exists is_draft boolean not null default false;

alter table public.songs add column if not exists capo integer;
alter table public.songs add column if not exists favorite boolean not null default false;
alter table public.songs add column if not exists data jsonb not null default '{}'::jsonb;

create index if not exists songs_favorite_idx on public.songs(user_id, favorite) where favorite;
create index if not exists songs_updated_at_idx on public.songs(user_id, updated_at desc);

create table if not exists public.sections (
  id          uuid primary key default gen_random_uuid(),
  song_id     uuid not null references public.songs(id) on delete cascade,
  label       text not null,
  type        text,
  position    integer not null default 0,
  created_at  timestamptz not null default now()
);

alter table public.sections add column if not exists type text;

create table if not exists public.lines (
  id          uuid primary key default gen_random_uuid(),
  section_id  uuid not null references public.sections(id) on delete cascade,
  lyric       text not null default '',
  position    integer not null default 0,
  created_at  timestamptz not null default now()
);

create table if not exists public.chords (
  id          uuid primary key default gen_random_uuid(),
  line_id     uuid not null references public.lines(id) on delete cascade,
  chord_name  text not null,
  position_px numeric not null default 0,
  -- Word the chord attaches to (word-block model). Nullable for rows written
  -- before this column existed; the client derives it from position_px on load
  -- and persists it on the next save. position_px is kept in sync for the
  -- print/export/serialize paths, which still render off character positions.
  word_index  integer,
  -- Character offset of the chord within its word (Stage A of position-anchored
  -- chords). 0 = at the word's first char; >0 lets multiple chords sit on one
  -- word / land in the trailing gap. Existing rows default to 0 (= word start),
  -- so behaviour is unchanged until the editor/renderer start using it.
  "offset"    integer not null default 0,
  created_at  timestamptz not null default now()
);
-- Backfill the column on existing installs (create table above is a no-op when
-- the table already exists).
alter table public.chords add column if not exists word_index integer;
alter table public.chords add column if not exists "offset" integer not null default 0;

create table if not exists public.folders (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  name        text not null,
  created_at  timestamptz not null default now()
);

-- App stores both plain folders and dated setlists in this table,
-- discriminated by type. group_id ties a setlist to a worship team so
-- members can read it via RLS; null for personal folders/setlists.
alter table public.folders add column if not exists type     text not null default 'folder'
  check (type in ('folder', 'setlist'));
alter table public.folders add column if not exists date     date;
alter table public.folders add column if not exists group_id uuid references public.groups(id) on delete set null;
create index if not exists folders_group_id_idx on public.folders(group_id);

create table if not exists public.folder_songs (
  id         uuid primary key default gen_random_uuid(),
  folder_id  uuid not null references public.folders(id) on delete cascade,
  song_id    uuid not null references public.songs(id) on delete cascade,
  unique (folder_id, song_id)
);

-- Setlist ordering. Defaulted to 0 so re-runs against populated tables
-- succeed without backfill; the client recomputes positions on insert/reorder.
alter table public.folder_songs add column if not exists position integer not null default 0;
create index if not exists folder_songs_position_idx on public.folder_songs(folder_id, position);

-- Ensure the (folder_id, song_id) uniqueness exists on installs whose
-- folder_songs table predates the inline constraint above (create-table is a
-- no-op there, so it never landed). Idempotent: drop-if-exists then add. Backs
-- the no-op in add_song_to_folder's "on conflict (folder_id, song_id) do nothing".
alter table public.folder_songs drop constraint if exists folder_songs_folder_id_song_id_key;
alter table public.folder_songs add constraint folder_songs_folder_id_song_id_key unique (folder_id, song_id);

create table if not exists public.groups (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  created_at  timestamptz not null default now()
);

-- invite_token: secret slug embedded in /join/[token] links. 9 random bytes
-- as URL-SAFE base64 (base64url, 12 chars: A-Z a-z 0-9 - _), so the token
-- never needs escaping in a URL path. Backfill existing rows before flipping
-- NOT NULL so re-runs on populated DBs succeed; tokens from the old plain-
-- base64 default that contain + / = are replaced
-- (migrations/20261202120000_url_safe_invite_tokens.sql).
alter table public.groups
  add column if not exists invite_token text default translate(encode(gen_random_bytes(9), 'base64'), '+/', '-_');
alter table public.groups
  alter column invite_token set default translate(encode(gen_random_bytes(9), 'base64'), '+/', '-_');
update public.groups
  set invite_token = translate(encode(gen_random_bytes(9), 'base64'), '+/', '-_')
  where invite_token is null or invite_token ~ '[+/=]';
alter table public.groups alter column invite_token set not null;
create unique index if not exists groups_invite_token_idx on public.groups(invite_token);

create table if not exists public.group_members (
  id        uuid primary key default gen_random_uuid(),
  group_id  uuid not null references public.groups(id) on delete cascade,
  user_id   uuid not null references auth.users(id) on delete cascade,
  role      text not null default 'member' check (role in ('leader', 'co_leader', 'editor', 'member')),
  unique (group_id, user_id)
);

-- A leader can pre-create a "pending slot" (display_name/instrument set,
-- user_id null) and share its UUID via /join/[token]?slot=<id>. The slot
-- gets claimed when the invitee opens the link, flipping user_id and
-- status. user_id must therefore be nullable, and the (group_id, user_id)
-- uniqueness has to be a partial index so multiple pending slots coexist.
alter table public.group_members alter column user_id drop not null;
alter table public.group_members add column if not exists display_name      text;
alter table public.group_members add column if not exists instrument        text;
alter table public.group_members add column if not exists instrument_detail text;
alter table public.group_members add column if not exists email             text;
alter table public.group_members add column if not exists status            text not null default 'pending'
  check (status in ('pending', 'joined'));

alter table public.group_members drop constraint if exists group_members_group_id_user_id_key;
create unique index if not exists group_members_group_user_key
  on public.group_members(group_id, user_id) where user_id is not null;

create table if not exists public.group_songs (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references public.groups(id) on delete cascade,
  song_id     uuid not null references public.songs(id) on delete cascade,
  updated_at  timestamptz not null default now(),
  unique (group_id, song_id)
);

-- Ensure the (group_id, song_id) uniqueness exists on installs whose group_songs
-- table predates the inline constraint above. Idempotent. Backs the no-op in
-- add_song_to_group's "on conflict (group_id, song_id) do nothing".
alter table public.group_songs drop constraint if exists group_songs_group_id_song_id_key;
alter table public.group_songs add constraint group_songs_group_id_song_id_key unique (group_id, song_id);

-- ============================================================
-- Profiles
-- ============================================================

create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text,
  full_name   text,
  avatar_url  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Per-user UI preferences. Maps SectionStyleKey -> { chordColor: hex, bold: bool }.
alter table public.profiles add column if not exists section_styles jsonb default '{}'::jsonb;

-- Stripe subscription / billing. Written by the Stripe webhook (service role,
-- bypasses RLS); read by the owner via profiles_self_read. Client code must
-- tolerate these columns not existing yet (defaults to the 'free' plan).
alter table public.profiles add column if not exists stripe_customer_id text;
alter table public.profiles add column if not exists plan text not null default 'free' check (plan in ('free','personal','team','church'));
alter table public.profiles add column if not exists plan_expires_at timestamptz;
alter table public.profiles add column if not exists trial_ends_at timestamptz;

alter table public.profiles enable row level security;

drop policy if exists profiles_self_read on public.profiles;
create policy profiles_self_read on public.profiles
  for select to authenticated
  using (id = (select auth.uid()));

drop policy if exists profiles_self_update on public.profiles;
create policy profiles_self_update on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(
      new.raw_user_meta_data->>'full_name',
      new.raw_user_meta_data->>'name'
    ),
    new.raw_user_meta_data->>'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================
-- Indexes
-- ============================================================

create index if not exists songs_user_id_idx          on public.songs(user_id);
create index if not exists sections_song_id_idx       on public.sections(song_id);
create index if not exists lines_section_id_idx       on public.lines(section_id);
create index if not exists chords_line_id_idx         on public.chords(line_id);
create index if not exists folders_user_id_idx        on public.folders(user_id);
create index if not exists folder_songs_folder_id_idx on public.folder_songs(folder_id);
create index if not exists folder_songs_song_id_idx   on public.folder_songs(song_id);
create index if not exists group_members_group_id_idx on public.group_members(group_id);
create index if not exists group_members_user_id_idx  on public.group_members(user_id);
create index if not exists group_songs_group_id_idx   on public.group_songs(group_id);
create index if not exists group_songs_song_id_idx    on public.group_songs(song_id);

-- ============================================================
-- updated_at triggers
-- ============================================================

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists songs_set_updated_at on public.songs;
create trigger songs_set_updated_at
  before update on public.songs
  for each row execute function public.set_updated_at();

drop trigger if exists group_songs_set_updated_at on public.group_songs;
create trigger group_songs_set_updated_at
  before update on public.group_songs
  for each row execute function public.set_updated_at();

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- ============================================================
-- Helper functions (security definer to avoid RLS recursion
-- when policies need to look up group membership)
-- ============================================================

create or replace function public.is_group_member(target_group uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.group_members
    where group_id = target_group and user_id = auth.uid()
  );
$$;

-- Full admin: manage members/roles, rename/delete the team. 'leader' is also
-- the billing anchor (effective_plan) and the auto-assigned creator role.
create or replace function public.is_group_leader(target_group uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.group_members
    where group_id = target_group
      and user_id = auth.uid()
      and role = 'leader'
  );
$$;

-- Content editing: shared songs, team setlists and their contents. Leaders and
-- editors both qualify; plain members are read-only on shared team content.
create or replace function public.can_edit_group_content(target_group uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.group_members
    where group_id = target_group
      and user_id = auth.uid()
      and role in ('leader', 'editor')
  );
$$;

-- Backwards-compatible alias: management policies (member mgmt, group rename)
-- still reference is_group_admin, which now means leader-only.
create or replace function public.is_group_admin(target_group uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select public.is_group_leader(target_group);
$$;

revoke all on function public.is_group_member(uuid)        from public;
revoke all on function public.is_group_leader(uuid)        from public;
revoke all on function public.can_edit_group_content(uuid) from public;
revoke all on function public.is_group_admin(uuid)         from public;
grant execute on function public.is_group_member(uuid)        to authenticated;
grant execute on function public.is_group_leader(uuid)        to authenticated;
grant execute on function public.can_edit_group_content(uuid) to authenticated;
grant execute on function public.is_group_admin(uuid)         to authenticated;

-- effective_plan: the caller's billing tier, widened by any team they've
-- joined. profiles_self_read lets a user read ONLY their own profile, so a
-- member can't see their team owner's plan directly. This SECURITY DEFINER
-- function returns the highest-ranked plan among (a) the caller's own profile
-- and (b) the owners of every team the caller has joined. That's how invited
-- musicians "ride" the owner's plan for free — the client gates features on
-- this value rather than profiles.plan alone. Read-only (stable).
create or replace function public.effective_plan()
returns text
language sql
security definer
stable
set search_path = public
as $$
  select coalesce(
    (
      select pl.plan
      from (
        select pr.plan from public.profiles pr where pr.id = auth.uid()
        union all
        select owner_pr.plan
        from public.group_members me
        join public.group_members owner_gm
          on owner_gm.group_id = me.group_id and owner_gm.role = 'leader'
        join public.profiles owner_pr on owner_pr.id = owner_gm.user_id
        where me.user_id = auth.uid() and me.status = 'joined'
      ) pl
      order by case pl.plan
        when 'church' then 3 when 'team' then 2 when 'personal' then 1 else 0 end desc
      limit 1
    ),
    'free'
  );
$$;

revoke all on function public.effective_plan() from public;
grant execute on function public.effective_plan() to authenticated;

-- True if the calling user can read the song: as owner, or because it's
-- shared via group_songs, or because it sits in a setlist (folder with
-- type='setlist') shared with one of their groups. Used by the SELECT
-- policies on sections / lines / chords so non-owner team members can
-- view a shared song's content.
create or replace function public.can_read_song(p_song uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    -- Owner: always, including their own drafts.
    select 1 from public.songs s
    where s.id = p_song and s.user_id = auth.uid()
  )
  or (
    -- Non-owners: only published (non-draft) songs are visible.
    not coalesce((select s.is_draft from public.songs s where s.id = p_song), false)
    and (
      exists (
        select 1 from public.group_songs gs
        where gs.song_id = p_song and public.is_group_member(gs.group_id)
      )
      or exists (
        select 1
        from public.folder_songs fs
        join public.folders f on f.id = fs.folder_id
        where fs.song_id = p_song
          and f.type = 'setlist'
          and f.group_id is not null
          and public.is_group_member(f.group_id)
      )
    )
  );
$$;

revoke all on function public.can_read_song(uuid) from public;
grant execute on function public.can_read_song(uuid) to authenticated;

-- can_write_song: same auth surface as can_read_song. Used by the
-- songs_group_write UPDATE policy so group members can edit shared
-- songs in place, not just read them.
create or replace function public.can_write_song(p_song uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    -- Song owner can always edit their own song, regardless of team role.
    select 1 from public.songs s
    where s.id = p_song and s.user_id = auth.uid()
  )
  or exists (
    -- Shared via group_songs: editor/leader only (members are read-only).
    select 1 from public.group_songs gs
    where gs.song_id = p_song and public.can_edit_group_content(gs.group_id)
  )
  or exists (
    -- Reachable via a team setlist: editor/leader only.
    select 1
    from public.folder_songs fs
    join public.folders f on f.id = fs.folder_id
    where fs.song_id = p_song
      and f.type = 'setlist'
      and f.group_id is not null
      and public.can_edit_group_content(f.group_id)
  );
$$;

revoke all on function public.can_write_song(uuid) from public;
grant execute on function public.can_write_song(uuid) to authenticated;

-- Auto-add the creator as 'leader' when a group is inserted.
create or replace function public.handle_new_group()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email     text;
  v_full_name text;
begin
  select email, full_name into v_email, v_full_name
    from public.profiles where id = auth.uid();
  insert into public.group_members (group_id, user_id, role, status, display_name, email)
  values (
    new.id, auth.uid(), 'leader', 'joined',
    coalesce(v_full_name, v_email), v_email
  );
  return new;
end;
$$;

-- ============================================================
-- Invite RPCs
--
-- RLS cannot inspect URL parameters, so the join flow cannot be
-- expressed as direct SELECT/UPDATE/INSERT on groups & group_members
-- without either (a) letting any authenticated user enumerate every
-- group's invite_token and every pending slot UUID, or (b) routing
-- the lookup through SECURITY DEFINER functions that gate access on
-- the token itself. These RPCs do (b).
-- ============================================================

-- Look up just enough info to render /join/[token] without exposing
-- the rest of groups / group_members. Includes is_member so the page
-- can short-circuit to "already joined" without a second round-trip.
-- Return type changed (added is_member) so we drop the old signature
-- before recreating; keeps the schema re-runnable.
drop function if exists public.lookup_invite(text, uuid);
create or replace function public.lookup_invite(p_token text, p_slot uuid default null)
returns table (
  group_id           uuid,
  group_name         text,
  slot_display_name  text,
  slot_status        text,
  slot_user_id       uuid,
  is_member          boolean,
  has_pending_slots  boolean
)
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_group public.groups;
begin
  select * into v_group from public.groups where invite_token = p_token;
  if not found then
    return;
  end if;
  group_id          := v_group.id;
  group_name        := v_group.name;
  is_member         := exists (
    select 1 from public.group_members
    where group_members.group_id = v_group.id
      and group_members.user_id  = auth.uid()
  );
  has_pending_slots := exists (
    select 1 from public.group_members
    where group_members.group_id = v_group.id
      and group_members.user_id  is null
      and group_members.status   = 'pending'
  );
  if p_slot is not null then
    select gm.display_name, gm.status, gm.user_id
      into slot_display_name, slot_status, slot_user_id
      from public.group_members gm
      where gm.id = p_slot and gm.group_id = v_group.id;
  end if;
  return next;
end;
$$;

-- Claim a pending slot, or self-insert a new 'member' row, scoped to
-- the group named by the invite token.
create or replace function public.accept_invite(p_token text, p_slot uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group_id  uuid;
  v_user      uuid := auth.uid();
  v_email     text;
  v_full_name text;
  v_member_id uuid;
  v_slot_id   uuid;
begin
  if v_user is null then
    raise exception 'not authenticated';
  end if;

  select id into v_group_id from public.groups where invite_token = p_token;
  if v_group_id is null then
    raise exception 'invalid invite token';
  end if;

  select email, full_name into v_email, v_full_name
    from public.profiles where id = v_user;

  if p_slot is not null then
    -- Idempotent: if the user already has a row in this group (claimed
    -- a different slot, or joined via a token-only link earlier), return
    -- the existing membership without touching the requested slot.
    -- Avoids the (group_id, user_id) partial unique conflict and keeps
    -- the slot available for the intended invitee.
    select id into v_member_id from public.group_members
      where group_id = v_group_id and user_id = v_user;
    if v_member_id is not null then
      return v_member_id;
    end if;
    update public.group_members
       set user_id = v_user,
           status  = 'joined',
           email   = coalesce(email, v_email)
     where id = p_slot
       and group_id = v_group_id
       and user_id is null
     returning id into v_member_id;
    if v_member_id is null then
      raise exception 'slot already claimed or not found';
    end if;
  else
    select id into v_member_id from public.group_members
      where group_id = v_group_id and user_id = v_user;
    if v_member_id is null then
      -- Smart matching: if the leader pre-created a pending slot whose
      -- display_name matches the joining user's name (case-insensitive),
      -- claim that slot instead of inserting a duplicate row. Common
      -- case: leader sets up "John Tan" as a pending slot, but John
      -- joins via the team token rather than the slot link.
      select id into v_slot_id from public.group_members
        where group_id = v_group_id
          and user_id is null
          and status = 'pending'
          and lower(display_name) = lower(coalesce(v_full_name, v_email))
        limit 1;
      if v_slot_id is not null then
        update public.group_members
           set user_id = v_user,
               status  = 'joined',
               email   = coalesce(email, v_email)
         where id = v_slot_id
           and user_id is null
         returning id into v_member_id;
      end if;
      -- No matching slot, or a concurrent claim won the race -- fall
      -- back to inserting a fresh member row.
      if v_member_id is null then
        insert into public.group_members
          (group_id, user_id, role, status, display_name, email)
        values
          (v_group_id, v_user, 'member', 'joined',
           coalesce(v_full_name, v_email), v_email)
        returning id into v_member_id;
      end if;
    end if;
  end if;
  return v_member_id;
end;
$$;

revoke all on function public.lookup_invite(text, uuid) from public;
revoke all on function public.accept_invite(text, uuid) from public;
grant execute on function public.lookup_invite(text, uuid) to authenticated;
grant execute on function public.accept_invite(text, uuid) to authenticated;

-- invite_preview: read-only data for the personalised /join page + link
-- preview. Anon-callable; one row only while the slot is claimable. See
-- migrations/20261201120000_invite_preview.sql.
create or replace function public.invite_preview(p_token text, p_slot uuid)
returns table (
  display_name       text,
  role               text,
  instrument         text,
  instrument_detail  text,
  group_name         text,
  leader_name        text
)
language sql
security definer
stable
set search_path = public
as $$
  select
    case when gm.display_name ~ '@' then null else nullif(btrim(gm.display_name), '') end,
    gm.role,
    gm.instrument,
    nullif(btrim(gm.instrument_detail), ''),
    g.name,
    (
      select case when n ~ '@' then null else n end
      from (
        select coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(lm.display_name), '')) as n
        from public.group_members lm
        left join public.profiles p on p.id = lm.user_id
        where lm.group_id = g.id and lm.role = 'leader' and lm.user_id is not null
        order by lm.id
        limit 1
      ) l
    )
  from public.groups g
  join public.group_members gm on gm.group_id = g.id
  where p_token is not null
    and p_slot  is not null
    and g.invite_token = p_token
    and gm.id          = p_slot
    and gm.status      = 'pending'
    and gm.user_id     is null
  limit 1;
$$;

revoke all on function public.invite_preview(text, uuid) from public;
grant execute on function public.invite_preview(text, uuid) to anon, authenticated;

drop trigger if exists groups_after_insert_owner on public.groups;
create trigger groups_after_insert_owner
  after insert on public.groups
  for each row execute function public.handle_new_group();

-- ============================================================
-- Group / folder management RPCs (SECURITY DEFINER)
--
-- These mirror the functions running in the live DB; the client calls them
-- (app/app/page.tsx) for group creation, member slots, and song sharing.
-- Captured here so a rebuild from this file produces a working app — they were
-- previously manual-only (see docs/db-drift-report.md).
-- ============================================================

-- create_worship_group: create a team. The LEADER ROW IS INSERTED BY THE
-- groups_after_insert_owner trigger above (handle_new_group). This function's
-- own leader-insert is a DELIBERATE no-op guarded by "on conflict do nothing" —
-- it collides with the trigger's row on the partial unique
-- group_members(group_id, user_id). Keep the on-conflict clause: it is
-- load-bearing. Returns the new group row (the client reads invite_token from
-- it, populated by the groups.invite_token column default).
--
-- NOTE: a 4-arg overload (…, leader_instrument, leader_instrument_detail) exists
-- in the live DB but is intentionally NOT captured here. It has a silent bug:
-- the trigger inserts the owner first, so the 4-arg insert carrying the leader's
-- instrument is swallowed by the conflict and the instrument is lost. The app
-- only calls this 1-arg form — do not resurrect the 4-arg form as-is.
create or replace function public.create_worship_group(group_name text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare new_group record;
begin
  insert into public.groups(name) values(group_name) returning * into new_group;
  insert into public.group_members(group_id, user_id, role, display_name, status)
  values(new_group.id, auth.uid(), 'leader',
    (select full_name from public.profiles where id = auth.uid()),
    'joined')
  on conflict do nothing;   -- trigger already inserted the leader; this is a no-op
  return row_to_json(new_group);
end;
$$;

-- add_group_member: a leader pre-creates a pending slot (user_id null, status
-- 'pending') that an invitee later claims via accept_invite. Returns the new row.
create or replace function public.add_group_member(
  p_group_id uuid, p_display_name text, p_role text,
  p_instrument text, p_instrument_detail text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare new_row record;
begin
  -- SECURITY DEFINER bypasses RLS, so guard here: only a leader of the target
  -- group may create member slots, and only to a valid role.
  if not public.is_group_leader(p_group_id) then
    raise exception 'only a team leader can add members';
  end if;
  if p_role not in ('leader', 'editor', 'member') then
    raise exception 'invalid role: %', p_role;
  end if;
  insert into public.group_members(group_id, display_name, role, instrument, instrument_detail, status)
  values(p_group_id, p_display_name, p_role, p_instrument, p_instrument_detail, 'pending')
  returning * into new_row;
  return row_to_json(new_row);
end;
$$;

-- add_song_to_group: share a song with a team. "on conflict do nothing" makes a
-- repeat share a no-op now that group_songs has unique(group_id, song_id).
-- NOTE: on a conflict this returns NULL (no row inserted) — callers must treat a
-- null result as "already shared" rather than dereference it.
create or replace function public.add_song_to_group(p_group_id uuid, p_song_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare new_row record;
begin
  -- SECURITY DEFINER bypasses RLS, so guard here (mirrors
  -- group_songs_editor_insert): leader/editor of the team, readable song only.
  if not public.can_edit_group_content(p_group_id) then
    raise exception 'access denied: only team leaders/editors can share songs' using errcode = '42501';
  end if;
  if not public.can_read_song(p_song_id) then
    raise exception 'access denied: song not available' using errcode = '42501';
  end if;

  insert into public.group_songs(group_id, song_id)
  values(p_group_id, p_song_id)
  on conflict (group_id, song_id) do nothing
  returning * into new_row;
  return row_to_json(new_row);
end;
$$;

-- add_song_to_folder: add a song to a folder/setlist at p_position.
-- "on conflict do nothing" makes a repeat add a no-op now that folder_songs has
-- unique(folder_id, song_id). NOTE: returns NULL on conflict — see above.
create or replace function public.add_song_to_folder(p_folder_id uuid, p_song_id uuid, p_position integer)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare new_row record;
begin
  -- SECURITY DEFINER bypasses RLS, so guard here (mirrors folder_songs RLS):
  -- own folder, or a team setlist the caller leads/edits; and only a song the
  -- caller can already read (a team setlist would otherwise expose it).
  if not exists (
    select 1 from public.folders f
    where f.id = p_folder_id
      and (
        f.user_id = auth.uid()
        or (f.type = 'setlist' and f.group_id is not null and public.can_edit_group_content(f.group_id))
      )
  ) then
    raise exception 'access denied: you cannot add songs to this setlist' using errcode = '42501';
  end if;
  if not public.can_read_song(p_song_id) then
    raise exception 'access denied: song not available' using errcode = '42501';
  end if;

  insert into public.folder_songs(folder_id, song_id, position)
  values(p_folder_id, p_song_id, p_position)
  on conflict (folder_id, song_id) do nothing
  returning * into new_row;
  return row_to_json(new_row);
end;
$$;

revoke all on function public.create_worship_group(text)                     from public;
revoke all on function public.add_group_member(uuid, text, text, text, text) from public;
revoke all on function public.add_song_to_group(uuid, uuid)                  from public;
revoke all on function public.add_song_to_folder(uuid, uuid, integer)        from public;
grant execute on function public.create_worship_group(text)                     to authenticated;
grant execute on function public.add_group_member(uuid, text, text, text, text) to authenticated;
grant execute on function public.add_song_to_group(uuid, uuid)                  to authenticated;
grant execute on function public.add_song_to_folder(uuid, uuid, integer)        to authenticated;

-- ============================================================
-- Row Level Security
-- ============================================================

alter table public.songs         enable row level security;
alter table public.sections      enable row level security;
alter table public.lines         enable row level security;
alter table public.chords        enable row level security;
alter table public.folders       enable row level security;
alter table public.folder_songs  enable row level security;
alter table public.groups        enable row level security;
alter table public.group_members enable row level security;
alter table public.group_songs   enable row level security;

-- Songs: owner has full access; group members can read shared songs.
drop policy if exists songs_owner_all on public.songs;
create policy songs_owner_all on public.songs
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists songs_group_read on public.songs;
create policy songs_group_read on public.songs
  for select to authenticated
  using (
    not songs.is_draft
    and exists (
      select 1
      from public.group_songs gs
      where gs.song_id = songs.id
        and public.is_group_member(gs.group_id)
    )
  );

-- Songs reachable only via a setlist shared with the user's group.
drop policy if exists songs_setlist_group_read on public.songs;
create policy songs_setlist_group_read on public.songs
  for select to authenticated
  using (
    not songs.is_draft
    and exists (
      select 1
      from public.folder_songs fs
      join public.folders f on f.id = fs.folder_id
      where fs.song_id = songs.id
        and f.type = 'setlist'
        and f.group_id is not null
        and public.is_group_member(f.group_id)
    )
  );

-- Group members with read access can also UPDATE the song row in place.
-- Owner UPDATEs still go through songs_owner_all; this just widens UPDATE
-- to anyone can_write_song() returns true for.
drop policy if exists songs_group_write on public.songs;
create policy songs_group_write on public.songs
  for update to authenticated
  using (public.can_write_song(id))
  with check (public.can_write_song(id));

-- Sections / lines / chords inherit ownership from the parent song.
drop policy if exists sections_via_song on public.sections;
create policy sections_via_song on public.sections
  for all to authenticated
  using (
    exists (
      select 1 from public.songs s
      where s.id = sections.song_id and s.user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1 from public.songs s
      where s.id = sections.song_id and s.user_id = (select auth.uid())
    )
  );

-- SELECT-only widening: group members can read sections of any song
-- they can read via can_read_song (group_songs or shared setlist).
drop policy if exists sections_group_read on public.sections;
create policy sections_group_read on public.sections
  for select to authenticated
  using (public.can_read_song(sections.song_id));

-- Group writers can also INSERT/UPDATE/DELETE sections. Lets a group
-- member's saveSongToDb run the delete-then-reinsert flow on a song
-- owned by someone else.
drop policy if exists sections_group_write on public.sections;
create policy sections_group_write on public.sections
  for all to authenticated
  using (public.can_write_song(sections.song_id))
  with check (public.can_write_song(sections.song_id));

drop policy if exists lines_via_section on public.lines;
create policy lines_via_section on public.lines
  for all to authenticated
  using (
    exists (
      select 1
      from public.sections sec
      join public.songs s on s.id = sec.song_id
      where sec.id = lines.section_id and s.user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1
      from public.sections sec
      join public.songs s on s.id = sec.song_id
      where sec.id = lines.section_id and s.user_id = (select auth.uid())
    )
  );

drop policy if exists lines_group_read on public.lines;
create policy lines_group_read on public.lines
  for select to authenticated
  using (
    exists (
      select 1 from public.sections sec
      where sec.id = lines.section_id
        and public.can_read_song(sec.song_id)
    )
  );

drop policy if exists lines_group_write on public.lines;
create policy lines_group_write on public.lines
  for all to authenticated
  using (
    exists (
      select 1 from public.sections sec
      where sec.id = lines.section_id
        and public.can_write_song(sec.song_id)
    )
  )
  with check (
    exists (
      select 1 from public.sections sec
      where sec.id = lines.section_id
        and public.can_write_song(sec.song_id)
    )
  );

drop policy if exists chords_via_line on public.chords;
create policy chords_via_line on public.chords
  for all to authenticated
  using (
    exists (
      select 1
      from public.lines ln
      join public.sections sec on sec.id = ln.section_id
      join public.songs s on s.id = sec.song_id
      where ln.id = chords.line_id and s.user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1
      from public.lines ln
      join public.sections sec on sec.id = ln.section_id
      join public.songs s on s.id = sec.song_id
      where ln.id = chords.line_id and s.user_id = (select auth.uid())
    )
  );

drop policy if exists chords_group_read on public.chords;
create policy chords_group_read on public.chords
  for select to authenticated
  using (
    exists (
      select 1 from public.lines ln
      join public.sections sec on sec.id = ln.section_id
      where ln.id = chords.line_id
        and public.can_read_song(sec.song_id)
    )
  );

drop policy if exists chords_group_write on public.chords;
create policy chords_group_write on public.chords
  for all to authenticated
  using (
    exists (
      select 1 from public.lines ln
      join public.sections sec on sec.id = ln.section_id
      where ln.id = chords.line_id
        and public.can_write_song(sec.song_id)
    )
  )
  with check (
    exists (
      select 1 from public.lines ln
      join public.sections sec on sec.id = ln.section_id
      where ln.id = chords.line_id
        and public.can_write_song(sec.song_id)
    )
  );

-- Folders: owner has full access.
drop policy if exists folders_owner_all on public.folders;
create policy folders_owner_all on public.folders
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Setlists shared with a worship team: any group member can read.
drop policy if exists folders_setlist_group_read on public.folders;
create policy folders_setlist_group_read on public.folders
  for select to authenticated
  using (
    type = 'setlist'
    and group_id is not null
    and public.is_group_member(group_id)
  );

-- Team setlists: leaders/editors may edit the setlist row (rename, date, delete)
-- even when they aren't its personal creator. Members stay read-only above.
drop policy if exists folders_setlist_group_write on public.folders;
create policy folders_setlist_group_write on public.folders
  for all to authenticated
  using (
    type = 'setlist'
    and group_id is not null
    and public.can_edit_group_content(group_id)
  )
  with check (
    type = 'setlist'
    and group_id is not null
    and public.can_edit_group_content(group_id)
  );

drop policy if exists folder_songs_via_folder on public.folder_songs;
create policy folder_songs_via_folder on public.folder_songs
  for all to authenticated
  using (
    exists (
      select 1 from public.folders f
      where f.id = folder_songs.folder_id and f.user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1 from public.folders f
      where f.id = folder_songs.folder_id and f.user_id = (select auth.uid())
    )
  );

-- Read-only access to the song list of a setlist shared with the user's group.
drop policy if exists folder_songs_setlist_group_read on public.folder_songs;
create policy folder_songs_setlist_group_read on public.folder_songs
  for select to authenticated
  using (
    exists (
      select 1 from public.folders f
      where f.id = folder_songs.folder_id
        and f.type = 'setlist'
        and f.group_id is not null
        and public.is_group_member(f.group_id)
    )
  );

-- Team setlists: leaders/editors may add/remove/reorder songs. Members read-only.
drop policy if exists folder_songs_setlist_group_write on public.folder_songs;
create policy folder_songs_setlist_group_write on public.folder_songs
  for all to authenticated
  using (
    exists (
      select 1 from public.folders f
      where f.id = folder_songs.folder_id
        and f.type = 'setlist'
        and f.group_id is not null
        and public.can_edit_group_content(f.group_id)
    )
  )
  with check (
    exists (
      select 1 from public.folders f
      where f.id = folder_songs.folder_id
        and f.type = 'setlist'
        and f.group_id is not null
        and public.can_edit_group_content(f.group_id)
    )
  );

-- Groups: members read; admins update; owners delete; any authenticated user can create.
drop policy if exists groups_member_read on public.groups;
create policy groups_member_read on public.groups
  for select to authenticated
  using (public.is_group_member(id));

drop policy if exists groups_authenticated_insert on public.groups;
create policy groups_authenticated_insert on public.groups
  for insert to authenticated
  with check (true);

drop policy if exists groups_admin_update on public.groups;
create policy groups_admin_update on public.groups
  for update to authenticated
  using (public.is_group_admin(id))
  with check (public.is_group_admin(id));

drop policy if exists groups_owner_delete on public.groups;
drop policy if exists groups_leader_delete on public.groups;
create policy groups_leader_delete on public.groups
  for delete to authenticated
  using (public.is_group_leader(id));

-- group_members: a user sees their own row + rows of groups they belong to.
-- Writes are restricted to admins/owners (initial owner row is inserted by
-- handle_new_group trigger, which runs as security definer).
drop policy if exists group_members_self_or_group_read on public.group_members;
create policy group_members_self_or_group_read on public.group_members
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or public.is_group_member(group_id)
  );

drop policy if exists group_members_admin_insert on public.group_members;
create policy group_members_admin_insert on public.group_members
  for insert to authenticated
  with check (public.is_group_admin(group_id));

drop policy if exists group_members_admin_update on public.group_members;
create policy group_members_admin_update on public.group_members
  for update to authenticated
  using (public.is_group_admin(group_id))
  with check (public.is_group_admin(group_id));

drop policy if exists group_members_admin_delete on public.group_members;
create policy group_members_admin_delete on public.group_members
  for delete to authenticated
  using (public.is_group_admin(group_id));

-- group_songs: members read; admins write.
drop policy if exists group_songs_member_read on public.group_songs;
create policy group_songs_member_read on public.group_songs
  for select to authenticated
  using (public.is_group_member(group_id));

-- Sharing songs with a team is content editing: leaders and editors may write.
drop policy if exists group_songs_admin_insert on public.group_songs;
drop policy if exists group_songs_editor_insert on public.group_songs;
create policy group_songs_editor_insert on public.group_songs
  for insert to authenticated
  with check (public.can_edit_group_content(group_id));

drop policy if exists group_songs_admin_update on public.group_songs;
drop policy if exists group_songs_editor_update on public.group_songs;
create policy group_songs_editor_update on public.group_songs
  for update to authenticated
  using (public.can_edit_group_content(group_id))
  with check (public.can_edit_group_content(group_id));

drop policy if exists group_songs_admin_delete on public.group_songs;
drop policy if exists group_songs_editor_delete on public.group_songs;
create policy group_songs_editor_delete on public.group_songs
  for delete to authenticated
  using (public.can_edit_group_content(group_id));

-- ============================================================
-- Song Bubbles — collaborative, threaded annotations pinned to a
-- song. Root bubbles (parent_id null) carry a pos_x/pos_y (percent of
-- the editor container); replies share the root via parent_id. Anyone
-- who can_read_song may read and post; only the author may edit
-- (resolve / reposition) or delete their own bubble.
-- ============================================================

create table if not exists public.song_bubbles (
  id         uuid primary key default gen_random_uuid(),
  song_id    uuid not null references public.songs(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  message    text not null,
  pos_x      numeric not null default 50,
  pos_y      numeric not null default 50,
  resolved   boolean not null default false,
  parent_id  uuid references public.song_bubbles(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.song_bubbles enable row level security;

drop policy if exists bubbles_group_read on public.song_bubbles;
create policy bubbles_group_read on public.song_bubbles
  for select to authenticated
  using (public.can_read_song(song_id));

drop policy if exists bubbles_group_insert on public.song_bubbles;
create policy bubbles_group_insert on public.song_bubbles
  for insert to authenticated
  with check (public.can_read_song(song_id) and user_id = auth.uid());

-- Authors can resolve/reposition their own bubbles. Not in the original
-- spec, but the UI's resolve toggle and drag-to-save both UPDATE these
-- rows, which RLS would otherwise reject. Scoped owner-only to match the
-- delete policy below.
drop policy if exists bubbles_update on public.song_bubbles;
create policy bubbles_update on public.song_bubbles
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists bubbles_delete on public.song_bubbles;
create policy bubbles_delete on public.song_bubbles
  for delete to authenticated
  using (user_id = auth.uid());

create index if not exists song_bubbles_song_id_idx on public.song_bubbles(song_id);
create index if not exists song_bubbles_parent_id_idx on public.song_bubbles(parent_id);

-- Bubbles now anchor to a specific line (section_id + 0-based line_index) and
-- render inline below it, which is position-stable across devices. pos_x/pos_y
-- are kept for backwards compat but no longer written for new bubbles.
alter table public.song_bubbles add column if not exists section_id uuid references public.sections(id) on delete cascade;
alter table public.song_bubbles add column if not exists line_index integer not null default 0;
create index if not exists song_bubbles_section_id_idx on public.song_bubbles(section_id);

-- ============================================================
-- Song reference links (YouTube etc.) — multiple per song, ordered.
-- READ: anyone who can view the song (owner + team members via shared
-- songs / team setlists), via can_read_song().
-- WRITE (add/edit/delete/reorder): owner + editor/leader, via
-- can_write_song() — plain members are read-only.
-- ============================================================
create table if not exists public.song_links (
  id         uuid primary key default gen_random_uuid(),
  song_id    uuid not null references public.songs(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  url        text not null,
  title      text,
  position   integer not null default 0,
  created_at timestamptz not null default now()
);

alter table public.song_links enable row level security;

-- READ: same visibility as the song itself.
drop policy if exists song_links_read on public.song_links;
create policy song_links_read on public.song_links
  for select to authenticated
  using (public.can_read_song(song_id));

-- INSERT: writer of the song, and the row's owner column must be the caller.
drop policy if exists song_links_insert on public.song_links;
create policy song_links_insert on public.song_links
  for insert to authenticated
  with check (public.can_write_song(song_id) and user_id = auth.uid());

-- UPDATE (edit label/url + reorder): any writer of the song.
drop policy if exists song_links_update on public.song_links;
create policy song_links_update on public.song_links
  for update to authenticated
  using (public.can_write_song(song_id))
  with check (public.can_write_song(song_id));

-- DELETE: any writer of the song.
drop policy if exists song_links_delete on public.song_links;
create policy song_links_delete on public.song_links
  for delete to authenticated
  using (public.can_write_song(song_id));

create index if not exists song_links_song_id_idx on public.song_links(song_id);

-- ============================================================
-- get_song_content: returns a song's full content (sections → lines →
-- chords) as one JSON blob in a single round trip. SECURITY DEFINER so
-- the nested reads run once past a single can_read_song() gate, instead
-- of PostgREST re-evaluating per-row RLS on every section/line/chord —
-- much faster to open large or shared songs. Read-only (stable).
-- ============================================================
create or replace function public.get_song_content(p_song uuid)
returns jsonb language plpgsql security definer stable set search_path = public
as $$
begin
  if not public.can_read_song(p_song) then
    raise exception 'access denied';
  end if;
  return (
    select jsonb_build_object(
      'sections', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', sec.id, 'label', sec.label, 'type', sec.type, 'position', sec.position,
            'lines', coalesce((
              select jsonb_agg(
                jsonb_build_object(
                  'id', ln.id, 'lyric', ln.lyric, 'position', ln.position,
                  'chords', coalesce((
                    select jsonb_agg(jsonb_build_object('id', ch.id, 'chord_name', ch.chord_name, 'position_px', ch.position_px, 'word_index', ch.word_index, 'offset', ch."offset") order by ch.word_index, ch."offset")
                    from public.chords ch where ch.line_id = ln.id
                  ), '[]'::jsonb)
                ) order by ln.position
              ) from public.lines ln where ln.section_id = sec.id
            ), '[]'::jsonb)
          ) order by sec.position
        ) from public.sections sec where sec.song_id = p_song
      ), '[]'::jsonb)
    )
  );
end;
$$;
revoke all on function public.get_song_content(uuid) from public;
grant execute on function public.get_song_content(uuid) to authenticated;

-- ============================================================
-- save_song_content: atomically replace a song's content (sections → lines →
-- chords) in ONE transaction. Replaces the slow client-side delete + 3 inserts
-- (and the FK race between them) with a single round trip. SECURITY DEFINER, so
-- it MUST gate on can_write_song() — otherwise any authenticated user could
-- overwrite any song's content by passing its id (RLS is bypassed in DEFINER).
-- p_sections shape: [{id,label,type,position,lines:[{id,section_id,lyric,
-- position,chords:[{id,line_id,chord_name,position_px,word_index,offset}]}]}]
-- offset is optional in the payload; missing → 0 (backward-compatible).
-- ============================================================
create or replace function public.save_song_content(p_song_id uuid, p_sections jsonb)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not public.can_write_song(p_song_id) then
    raise exception 'access denied';
  end if;

  delete from public.sections where song_id = p_song_id;

  insert into public.sections (id, song_id, label, type, position)
  select (s->>'id')::uuid, p_song_id, s->>'label', s->>'type', (s->>'position')::int
  from jsonb_array_elements(p_sections) s;

  insert into public.lines (id, section_id, lyric, position)
  select (l->>'id')::uuid, (l->>'section_id')::uuid, l->>'lyric', (l->>'position')::int
  from jsonb_array_elements(p_sections) s, jsonb_array_elements(s->'lines') l;

  insert into public.chords (id, line_id, chord_name, position_px, word_index, "offset")
  select (c->>'id')::uuid, (c->>'line_id')::uuid, c->>'chord_name', (c->>'position_px')::numeric, (c->>'word_index')::int, coalesce((c->>'offset')::int, 0)
  from jsonb_array_elements(p_sections) s, jsonb_array_elements(s->'lines') l, jsonb_array_elements(l->'chords') c;
end;
$$;
revoke all on function public.save_song_content(uuid, jsonb) from public;
grant execute on function public.save_song_content(uuid, jsonb) to authenticated;

-- ============================================================
-- Setlist events — scheduled rehearsals / services attached to a
-- setlist (folder). Owner manages; group members of a shared setlist
-- can read.
-- ============================================================
create table if not exists public.setlist_events (
  id uuid primary key default gen_random_uuid(),
  folder_id uuid not null references public.folders(id) on delete cascade,
  label text not null,
  event_date timestamptz not null,
  event_type text not null default 'rehearsal' check (event_type in ('rehearsal', 'service', 'event')),
  created_at timestamptz not null default now()
);

-- Widen the type check to allow 'event' (the renamed 'service') without
-- breaking any existing 'service' rows. Idempotent for existing databases.
alter table public.setlist_events drop constraint if exists setlist_events_event_type_check;
alter table public.setlist_events add constraint setlist_events_event_type_check
  check (event_type in ('rehearsal', 'service', 'event'));

alter table public.setlist_events enable row level security;

drop policy if exists setlist_events_owner_all on public.setlist_events;
create policy setlist_events_owner_all on public.setlist_events
  for all to authenticated
  using (exists (select 1 from public.folders f where f.id = setlist_events.folder_id and f.user_id = auth.uid()))
  with check (exists (select 1 from public.folders f where f.id = setlist_events.folder_id and f.user_id = auth.uid()));

drop policy if exists setlist_events_group_read on public.setlist_events;
create policy setlist_events_group_read on public.setlist_events
  for select to authenticated
  using (exists (select 1 from public.folders f where f.id = setlist_events.folder_id and f.group_id is not null and public.is_group_member(f.group_id)));

-- Team setlists: leaders/editors may add/edit/delete schedule events. Members read-only.
drop policy if exists setlist_events_group_write on public.setlist_events;
create policy setlist_events_group_write on public.setlist_events
  for all to authenticated
  using (exists (select 1 from public.folders f where f.id = setlist_events.folder_id and f.type = 'setlist' and f.group_id is not null and public.can_edit_group_content(f.group_id)))
  with check (exists (select 1 from public.folders f where f.id = setlist_events.folder_id and f.type = 'setlist' and f.group_id is not null and public.can_edit_group_content(f.group_id)));

create index if not exists setlist_events_folder_id_idx on public.setlist_events(folder_id);

-- ============================================================
-- Support / contact messages — bug reports, feedback, and help
-- requests submitted from Settings or the landing page. Anyone may
-- INSERT (anon, for logged-out landing visitors, and authenticated);
-- there is NO public SELECT policy, so messages are readable only with
-- the service role (the Supabase dashboard). Email notifications can be
-- layered on later. user_id is a nullable FK set null on account delete
-- so deletions never fail and the message is retained.
-- ============================================================
create table if not exists public.support_messages (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references auth.users(id) on delete set null,
  email      text,
  type       text not null default 'help',
  message    text not null,
  created_at timestamptz not null default now()
);

alter table public.support_messages enable row level security;

drop policy if exists support_messages_insert on public.support_messages;
create policy support_messages_insert on public.support_messages
  for insert to anon, authenticated
  with check (true);

create index if not exists support_messages_created_at_idx on public.support_messages(created_at desc);

-- Help & Support v2 (idempotent — safe to re-run on an existing database):
--   • categories: bug / feature / feedback / help / other
--   • user-chosen device type + model, and auto-collected technical context
--     (lib/deviceInfo.ts) stored as structured, filterable columns.
-- Until this runs, /api/support falls back to the original columns and appends
-- the same details to the message text, so no submission is lost.
alter table public.support_messages drop constraint if exists support_messages_type_check;
alter table public.support_messages add constraint support_messages_type_check
  check (type in ('bug', 'feature', 'feedback', 'help', 'other'));
alter table public.support_messages
  add column if not exists device_type      text,
  add column if not exists device_model     text,
  add column if not exists user_agent       text,
  add column if not exists os               text,
  add column if not exists browser          text,
  add column if not exists viewport         text,
  add column if not exists screen_size      text,
  add column if not exists app_version      text,
  add column if not exists client_timestamp timestamptz,
  add column if not exists standalone       boolean;

-- ============================================================
-- Keep-alive (free-tier anti-pause)
-- A tiny RPC the daily GitHub Actions workflow calls so Postgres
-- sees real activity (Free tier pauses after 7 idle days). It runs
-- a genuine query — select now() — and returns a live timestamp, so
-- the response can't be a cached/empty no-op. Callable with the anon
-- key; touches no table data.
-- ============================================================
create or replace function public.keepalive()
returns timestamptz
language sql
security definer
volatile
set search_path = public
as $$
  select now();
$$;

revoke all on function public.keepalive() from public;
grant execute on function public.keepalive() to anon, authenticated;

-- ============================================================
-- song_annotations — anchored chart markup (Phase 2a foundation).
-- One annotation set per user per song; strokes/notes stored as jsonb.
-- Personal-only: RLS scopes every row to its owner. Canonical DDL mirrors
-- docs/markup-spec.md §3 and is applied manually in the Supabase SQL editor.
-- ============================================================
create table song_annotations (
  id          uuid primary key default gen_random_uuid(),
  song_id     uuid not null references songs(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  strokes     jsonb not null default '[]',
  notes       jsonb not null default '[]',  -- typed sticky notes (phase 2b)
  updated_at  timestamptz not null default now(),
  unique (song_id, user_id)
);

alter table song_annotations enable row level security;

create policy "own annotations - select" on song_annotations
  for select using (auth.uid() = user_id);
create policy "own annotations - insert" on song_annotations
  for insert with check (auth.uid() = user_id);
create policy "own annotations - update" on song_annotations
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own annotations - delete" on song_annotations
  for delete using (auth.uid() = user_id);

create index song_annotations_song_user on song_annotations (song_id, user_id);

-- ============================================================
-- Private per-musician setlist song versions
-- (migration 20261003120000_setlist_private_versions.sql)
-- ============================================================
-- ── 1. songs.setlist_scope ─────────────────────────────────────────────────
-- NULL (every existing song) = normal library song, unchanged.
-- Set = private version belonging to that setlist, hidden from the library.
-- ON DELETE SET NULL: if the setlist is deleted, the version is NOT destroyed —
-- it simply becomes a normal song in its owner's library.
alter table public.songs
  add column if not exists setlist_scope uuid references public.folders(id) on delete set null;
create index if not exists songs_setlist_scope_idx
  on public.songs(setlist_scope) where setlist_scope is not null;

-- ── 2. setlist_song_overrides ──────────────────────────────────────────────
create table if not exists public.setlist_song_overrides (
  id               uuid primary key default gen_random_uuid(),
  folder_id        uuid not null references public.folders(id) on delete cascade,
  original_song_id uuid not null references public.songs(id)   on delete cascade,
  user_id          uuid not null references auth.users(id)     on delete cascade,
  override_song_id uuid not null references public.songs(id)   on delete cascade,
  created_at       timestamptz not null default now(),
  unique (folder_id, original_song_id, user_id)
);
create index if not exists setlist_song_overrides_user_idx     on public.setlist_song_overrides(user_id);
create index if not exists setlist_song_overrides_override_idx on public.setlist_song_overrides(override_song_id);

alter table public.setlist_song_overrides enable row level security;

-- Own rows only, for every operation. Writes additionally require that the
-- version song is the caller's own and that the caller can see the setlist
-- (its owner, or a member of its team). Members MAY make private versions —
-- "read-only" applies to the shared setlist, not to their own copy.
drop policy if exists setlist_song_overrides_select on public.setlist_song_overrides;
create policy setlist_song_overrides_select on public.setlist_song_overrides
  for select to authenticated
  using (user_id = (select auth.uid()));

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
        and (f.user_id = (select auth.uid()) or (f.group_id is not null and public.is_group_member(f.group_id)))
    )
  );

drop policy if exists setlist_song_overrides_update on public.setlist_song_overrides;
create policy setlist_song_overrides_update on public.setlist_song_overrides
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.songs s
      where s.id = override_song_id and s.user_id = (select auth.uid())
    )
  );

drop policy if exists setlist_song_overrides_delete on public.setlist_song_overrides;
create policy setlist_song_overrides_delete on public.setlist_song_overrides
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- ── 3. share_setlist_version ("Share with team") ───────────────────────────
-- Promotes the caller's private version of one setlist slot to the shared
-- slot, atomically:
--   • only the setlist owner or a team leader/editor may share (same rule as
--     adding songs — see add_song_to_folder);
--   • the slot (same position) now points at the version; the ORIGINAL song is
--     untouched (stays in its owner's library and any other setlists);
--   • the version becomes a normal, published song owned by the caller;
--   • other members' private versions of that slot are re-pointed at the new
--     shared song, so they keep seeing their own versions.
-- SECURITY DEFINER because it updates other users' override rows.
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
        or (f.group_id is not null and public.can_edit_group_content(f.group_id))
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

  -- The version becomes a normal, published song (a draft would be hidden
  -- from the very team it's being shared with).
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

-- ============================================================
-- Private setlist versions: presenter toggle
-- (migration 20261004120000_override_presenter_toggle.sql)
-- ============================================================
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'setlist_song_overrides'
      and column_name = 'use_in_presenter'
  ) then
    alter table public.setlist_song_overrides
      add column use_in_presenter boolean not null default false;
    update public.setlist_song_overrides set use_in_presenter = true;
  end if;
end $$;


-- ============================================================================
-- Mirrored from supabase/migrations/20261122120000_security_hardening.sql so a
-- rebuild from this file includes the hardening. Keep the two in sync.
-- ============================================================================
-- ── 0. Helpers ──────────────────────────────────────────────────────────────

-- True for requests made by app users (anon/authenticated JWT); false for the
-- service role and for direct SQL (no JWT). Guards below apply only to users.
create or replace function public.is_end_user_request()
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(auth.role(), '') in ('authenticated', 'anon');
$$;

-- The teams through which a song is legitimately shared: the song is in that
-- team's shared songs (group_songs) or in one of its team setlists, AND the
-- song's OWNER is a joined member of that team. Requiring the owner's
-- membership means nobody can expose someone else's song by placing it in a
-- team the owner never joined (#1). Internal helper — not callable by clients.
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
  ) g
  join public.songs s on s.id = p_song
  where exists (
    select 1 from public.group_members om
    where om.group_id = g.group_id and om.user_id = s.user_id and om.status = 'joined'
  );
$$;
revoke all on function public.song_access_groups(uuid) from public, anon, authenticated;


-- ── 1. #1 Cross-user song access ────────────────────────────────────────────

-- Read: the owner (drafts included), or — for published songs only — a member
-- of a team the song is legitimately shared with.
create or replace function public.can_read_song(p_song uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.songs s where s.id = p_song and s.user_id = auth.uid()
  )
  or (
    not coalesce((select s.is_draft from public.songs s where s.id = p_song), false)
    and exists (
      select 1 from public.song_access_groups(p_song) g(group_id)
      where public.is_group_member(g.group_id)
    )
  );
$$;
revoke all on function public.can_read_song(uuid) from public;
grant execute on function public.can_read_song(uuid) to authenticated;

-- Write: the owner, or — for published songs only (drafts stay owner-only) —
-- a leader/editor of a team the song is legitimately shared with.
create or replace function public.can_write_song(p_song uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.songs s where s.id = p_song and s.user_id = auth.uid()
  )
  or (
    not coalesce((select s.is_draft from public.songs s where s.id = p_song), false)
    and exists (
      select 1 from public.song_access_groups(p_song) g(group_id)
      where public.can_edit_group_content(g.group_id)
    )
  );
$$;
revoke all on function public.can_write_song(uuid) from public;
grant execute on function public.can_write_song(uuid) to authenticated;

-- May the caller place this song in this folder/setlist?
--   • team setlist: only their OWN song, or a published song that is already
--     legitimately shared with that same team (no carrying songs across teams);
--   • personal folder/setlist: any song they can read.
create or replace function public.can_place_song(p_folder uuid, p_song uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    when f.type = 'setlist' and f.group_id is not null then
      exists (select 1 from public.songs s where s.id = p_song and s.user_id = auth.uid())
      or (
        not coalesce((select s.is_draft from public.songs s where s.id = p_song), false)
        and exists (
          select 1 from public.song_access_groups(p_song) g(group_id)
          where g.group_id = f.group_id
        )
      )
    else public.can_read_song(p_song)
  end
  from public.folders f
  where f.id = p_folder;
$$;
revoke all on function public.can_place_song(uuid, uuid) from public;
grant execute on function public.can_place_song(uuid, uuid) to authenticated;

-- Songs: one read policy through can_read_song (replaces the two inline
-- policies, which granted read via ANY team setlist containing the song).
drop policy if exists songs_group_read on public.songs;
drop policy if exists songs_setlist_group_read on public.songs;
drop policy if exists songs_shared_read on public.songs;
create policy songs_shared_read on public.songs
  for select to authenticated
  using (public.can_read_song(id));

-- Sharing a song with a team: leader/editor of the team, and only your OWN song.
drop policy if exists group_songs_editor_insert on public.group_songs;
create policy group_songs_editor_insert on public.group_songs
  for insert to authenticated
  with check (
    public.can_edit_group_content(group_id)
    and exists (select 1 from public.songs s where s.id = song_id and s.user_id = (select auth.uid()))
  );

drop policy if exists group_songs_editor_update on public.group_songs;
create policy group_songs_editor_update on public.group_songs
  for update to authenticated
  using (public.can_edit_group_content(group_id))
  with check (
    public.can_edit_group_content(group_id)
    and exists (select 1 from public.songs s where s.id = song_id and s.user_id = (select auth.uid()))
  );

create or replace function public.add_song_to_group(p_group_id uuid, p_song_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare new_row record;
begin
  if not public.can_edit_group_content(p_group_id) then
    raise exception 'access denied: only team leaders/editors can share songs' using errcode = '42501';
  end if;
  if not exists (select 1 from public.songs s where s.id = p_song_id and s.user_id = auth.uid()) then
    raise exception 'access denied: you can only share your own songs' using errcode = '42501';
  end if;
  insert into public.group_songs(group_id, song_id)
  values (p_group_id, p_song_id)
  on conflict (group_id, song_id) do nothing
  returning * into new_row;
  return row_to_json(new_row);
end;
$$;
revoke all on function public.add_song_to_group(uuid, uuid) from public;
grant execute on function public.add_song_to_group(uuid, uuid) to authenticated;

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
        or (f.type = 'setlist' and f.group_id is not null and public.can_edit_group_content(f.group_id))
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

-- folder_songs: every insert, and every change of song/folder, must pass
-- can_place_song — whatever the path (direct insert, RPC, share_setlist_version).
-- Reordering (position-only updates) is unaffected.
create or replace function public.folder_songs_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.is_end_user_request()
     and (tg_op = 'INSERT' or new.song_id is distinct from old.song_id or new.folder_id is distinct from old.folder_id)
     and not coalesce(public.can_place_song(new.folder_id, new.song_id), false) then
    raise exception 'access denied: song not available for this setlist' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists folder_songs_guard on public.folder_songs;
create trigger folder_songs_guard
  before insert or update on public.folder_songs
  for each row execute function public.folder_songs_guard();


-- ── 2. #3 Song owner lock ───────────────────────────────────────────────────
-- Nobody can change a song's owner. Team editors (non-owners) also cannot
-- change its draft flag or private-version scope (either would hide the song
-- from its owner's library or from the team).
create or replace function public.songs_guard_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.is_end_user_request() then
    if new.user_id is distinct from old.user_id then
      raise exception 'access denied: a song''s owner cannot be changed' using errcode = '42501';
    end if;
    if old.user_id is distinct from auth.uid()
       and (new.is_draft is distinct from old.is_draft or new.setlist_scope is distinct from old.setlist_scope) then
      raise exception 'access denied: only the song''s owner can change that' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists songs_guard_update on public.songs;
create trigger songs_guard_update
  before update on public.songs
  for each row execute function public.songs_guard_update();


-- ── 3. #4 save_song_content: content must belong to the song ────────────────
-- Every line must point at a section in this payload, and every chord at a
-- line in this payload (all of which are re-created under p_song_id), so a
-- save can no longer write lines/chords into another song's sections.
create or replace function public.save_song_content(p_song_id uuid, p_sections jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.can_write_song(p_song_id) then
    raise exception 'access denied';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_sections) s, jsonb_array_elements(s->'lines') l
    where (l->>'section_id')::uuid is distinct from (s->>'id')::uuid
  ) then
    raise exception 'invalid content: a line does not belong to its section' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_sections) s, jsonb_array_elements(s->'lines') l, jsonb_array_elements(l->'chords') c
    where (c->>'line_id')::uuid is distinct from (l->>'id')::uuid
  ) then
    raise exception 'invalid content: a chord does not belong to its line' using errcode = '22023';
  end if;

  delete from public.sections where song_id = p_song_id;

  insert into public.sections (id, song_id, label, type, position)
  select (s->>'id')::uuid, p_song_id, s->>'label', s->>'type', (s->>'position')::int
  from jsonb_array_elements(p_sections) s;

  insert into public.lines (id, section_id, lyric, position)
  select (l->>'id')::uuid, (s->>'id')::uuid, l->>'lyric', (l->>'position')::int
  from jsonb_array_elements(p_sections) s, jsonb_array_elements(s->'lines') l;

  insert into public.chords (id, line_id, chord_name, position_px, word_index, "offset")
  select (c->>'id')::uuid, (l->>'id')::uuid, c->>'chord_name', (c->>'position_px')::numeric, (c->>'word_index')::int, coalesce((c->>'offset')::int, 0)
  from jsonb_array_elements(p_sections) s, jsonb_array_elements(s->'lines') l, jsonb_array_elements(l->'chords') c;
end;
$$;
revoke all on function public.save_song_content(uuid, jsonb) from public;
grant execute on function public.save_song_content(uuid, jsonb) to authenticated;


-- ── 4. #5 Attaching a setlist to a team ─────────────────────────────────────
-- Sharing a setlist with a team (insert or change of group_id) requires being
-- a leader/editor of that team, only setlists can be shared, and every song in
-- it must be the caller's own or already shared with that team. A setlist's
-- owner (user_id) can never be changed by users.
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


-- ── 5. #6 Team membership: no pre-granted access ────────────────────────────
-- Leaders may only create empty pending slots (no user attached). A slot is
-- attached to a person only when that person claims it themselves through
-- accept_invite. Leaders can still change roles and remove members.
drop policy if exists group_members_admin_insert on public.group_members;
create policy group_members_admin_insert on public.group_members
  for insert to authenticated
  with check (public.is_group_admin(group_id) and user_id is null and status = 'pending');

create or replace function public.group_members_guard_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_self_claim boolean := old.user_id is null and new.user_id = auth.uid() and new.status = 'joined';
begin
  if public.is_end_user_request() then
    if new.group_id is distinct from old.group_id then
      raise exception 'access denied: membership cannot move between teams' using errcode = '42501';
    end if;
    if new.user_id is distinct from old.user_id and not v_self_claim then
      raise exception 'access denied: only the invited person can claim a slot' using errcode = '42501';
    end if;
    if new.status is distinct from old.status and not v_self_claim then
      raise exception 'access denied: membership status changes only by claiming an invite' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists group_members_guard_update on public.group_members;
create trigger group_members_guard_update
  before update on public.group_members
  for each row execute function public.group_members_guard_update();


-- ── 6. #7 accept_invite: bind to the invited slot, never to a name ──────────
-- With a slot link, exactly that slot is claimed (and its role). With a plain
-- team link, the joiner always becomes a new 'member' — no more matching a
-- pending slot by display name, which anyone could rename themselves to.
create or replace function public.accept_invite(p_token text, p_slot uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group_id  uuid;
  v_user      uuid := auth.uid();
  v_email     text;
  v_full_name text;
  v_member_id uuid;
begin
  if v_user is null then
    raise exception 'not authenticated';
  end if;

  select id into v_group_id from public.groups where invite_token = p_token;
  if v_group_id is null then
    raise exception 'invalid invite token';
  end if;

  -- Already a member: idempotent, and the requested slot stays free.
  select id into v_member_id from public.group_members
    where group_id = v_group_id and user_id = v_user;
  if v_member_id is not null then
    return v_member_id;
  end if;

  select email, full_name into v_email, v_full_name
    from public.profiles where id = v_user;

  if p_slot is not null then
    update public.group_members
       set user_id = v_user,
           status  = 'joined',
           email   = coalesce(email, v_email)
     where id = p_slot
       and group_id = v_group_id
       and user_id is null
     returning id into v_member_id;
    if v_member_id is null then
      raise exception 'slot already claimed or not found';
    end if;
  else
    insert into public.group_members (group_id, user_id, role, status, display_name, email)
    values (v_group_id, v_user, 'member', 'joined', coalesce(v_full_name, v_email), v_email)
    returning id into v_member_id;
  end if;
  return v_member_id;
end;
$$;
revoke all on function public.accept_invite(text, uuid) from public;
grant execute on function public.accept_invite(text, uuid) to authenticated;


-- ── 7. #2 Profiles: billing columns are not user-writable ───────────────────
-- Users keep editing their own name/avatar/preferences. plan, plan_expires_at,
-- trial_ends_at and stripe_customer_id change only via the Stripe webhook
-- (service role) or the SQL editor.
create or replace function public.profiles_guard_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.is_end_user_request() and (
       new.id                 is distinct from old.id
    or new.plan               is distinct from old.plan
    or new.plan_expires_at    is distinct from old.plan_expires_at
    or new.trial_ends_at      is distinct from old.trial_ends_at
    or new.stripe_customer_id is distinct from old.stripe_customer_id
  ) then
    raise exception 'access denied: billing fields can only be changed by the billing system' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists profiles_guard_update on public.profiles;
create trigger profiles_guard_update
  before update on public.profiles
  for each row execute function public.profiles_guard_update();


-- ── 8. #8 Reference links: http/https only ──────────────────────────────────
-- NOT VALID: enforced for every new or edited link; existing rows are not
-- re-checked here (the app also refuses to open non-http(s) links).
alter table public.song_links drop constraint if exists song_links_url_http;
alter table public.song_links
  add constraint song_links_url_http check (url ~* '^https?://') not valid;


-- ════════════════════════════════════════════════════════════════════════════
-- Folded in from migrations/20261124120000_team_co_leader_role.sql
-- ════════════════════════════════════════════════════════════════════════════
-- ============================================================================
-- Team roles: add Co-leader (2026-11-24).
--
-- Role ladder:  leader (Owner) → co_leader → editor → member
--
--   leader     The team Owner (creator). Everything: manage all members and
--              roles (incl. Co-leaders), rename / delete the team, transfer
--              ownership, edit all content. Remains the billing anchor for
--              effective_plan().
--   co_leader  Add / remove Editors and Members, create / cancel their invite
--              slots, switch a member between Editor and Member, edit all team
--              content. Can NOT: delete or rename the team, transfer ownership,
--              touch the Owner's row, create / promote / demote / remove any
--              Co-leader.
--   editor     Edit team content (shared songs, team setlists). No member mgmt.
--   member     Read / use team content only.
--
-- Single Owner: from now on nobody can BECOME 'leader' except through
-- transfer_team_ownership() (Owner → a joined member; the old Owner becomes a
-- Co-leader). Existing data is NOT modified: a team that already has several
-- 'leader' rows (previously allowed) keeps them, and each still has owner
-- rights. Find such teams with:
--   select group_id, count(*) from public.group_members
--    where role = 'leader' group by group_id having count(*) > 1;
--
-- Enforcement is in the database (policies + triggers + SECURITY DEFINER
-- guards); the UI only mirrors it. Triggers apply to end-user requests only
-- (is_end_user_request(): JWT role authenticated/anon) — the service role
-- (account deletion, Stripe) and the SQL editor are unaffected, as before.
--
-- Idempotent: CREATE OR REPLACE / DROP … IF EXISTS throughout. No rows are
-- inserted, updated or deleted.
--
-- Contents
--   1. role CHECK constraint gains 'co_leader'
--   2. helpers: is_group_manager (new), can_edit_group_content (+co_leader)
--   3. group_members policies: insert / update / delete by role
--   4. group_members_guard_update: role-change rules (extends the 2026-11-22 trigger)
--   5. add_group_member: managers; co_leader slots Owner-only; never 'leader'
--   6. transfer_team_ownership (new, Owner-only)
--   (groups rename = is_group_admin, delete = is_group_leader: unchanged,
--    both remain Owner-only, so Co-leaders are rejected there.)
-- ============================================================================


-- ── 1. Role values ───────────────────────────────────────────────────────────
-- The original CHECK was declared inline, so look its name up rather than
-- assume it (it may differ on databases migrated from the old 'owner' role).
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.group_members'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%role%'
  loop
    execute format('alter table public.group_members drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.group_members
  add constraint group_members_role_check
  check (role in ('leader', 'co_leader', 'editor', 'member'));


-- ── 2. Helpers ───────────────────────────────────────────────────────────────
-- Member management: the Owner or a Co-leader of the team.
create or replace function public.is_group_manager(target_group uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.group_members
    where group_id = target_group
      and user_id = auth.uid()
      and role in ('leader', 'co_leader')
  );
$$;
revoke all on function public.is_group_manager(uuid) from public;
grant execute on function public.is_group_manager(uuid) to authenticated;

-- Team setlists: DELETE only by the team's Leader / Co-leader. Restrictive, so
-- it's ANDed with the two permissive policies above (which would otherwise let
-- the creator or an editor delete). See 20261126120000_team_setlist_delete_managers.
drop policy if exists folders_team_setlist_delete_managers on public.folders;
create policy folders_team_setlist_delete_managers on public.folders
  as restrictive
  for delete to authenticated
  using (
    type <> 'setlist'
    or group_id is null
    or public.is_group_manager(group_id)
  );

-- Content editing (shared songs, team setlists and their contents): every
-- content policy / guard already goes through this function, so adding
-- co_leader here covers all of them.
create or replace function public.can_edit_group_content(target_group uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.group_members
    where group_id = target_group
      and user_id = auth.uid()
      and role in ('leader', 'co_leader', 'editor')
  );
$$;
-- is_group_leader (= Owner) and is_group_admin (alias of it, used by the
-- groups rename policy) are intentionally unchanged.


-- ── 3. group_members policies ────────────────────────────────────────────────
-- Insert: only empty pending slots (unchanged rule from 2026-11-22). Managers
-- may create Editor / Member slots; only the Owner may create a Co-leader
-- slot; nobody may create a 'leader' slot.
drop policy if exists group_members_admin_insert on public.group_members;
create policy group_members_admin_insert on public.group_members
  for insert to authenticated
  with check (
    user_id is null and status = 'pending'
    and (
      (role in ('editor', 'member') and public.is_group_manager(group_id))
      or (role = 'co_leader' and public.is_group_leader(group_id))
    )
  );

-- Update: managers only; WHICH rows and roles is enforced row-by-row in the
-- guard trigger (section 4), which can see both the old and new role.
drop policy if exists group_members_admin_update on public.group_members;
create policy group_members_admin_update on public.group_members
  for update to authenticated
  using (public.is_group_manager(group_id))
  with check (public.is_group_manager(group_id));

-- Delete (remove a member / cancel an invite slot):
--   Owner      → any row except an Owner row;
--   Co-leader  → Editor and Member rows only.
-- Deleting the team still cascades to every row (RLS doesn't apply to cascades).
drop policy if exists group_members_admin_delete on public.group_members;
create policy group_members_admin_delete on public.group_members
  for delete to authenticated
  using (
    (role <> 'leader' and public.is_group_leader(group_id))
    or (role in ('editor', 'member') and public.is_group_manager(group_id))
  );


-- ── 4. Row-level role rules on update ────────────────────────────────────────
-- Keeps every check of the 2026-11-22 version (team / user / status locks,
-- self-claim) and adds role rules:
--   • a self-claim (accept_invite) can't change the slot's role;
--   • 'leader' can't be granted or taken away here — only by
--     transfer_team_ownership(), which flags the transaction;
--   • an Owner row can only be edited by an Owner;
--   • a Co-leader may only edit Editor/Member rows and only set Editor/Member.
create or replace function public.group_members_guard_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_self_claim boolean := old.user_id is null and new.user_id = auth.uid() and new.status = 'joined';
  v_transfer   boolean := coalesce(current_setting('app.team_ownership_transfer', true), '') = 'on';
begin
  if public.is_end_user_request() then
    if new.group_id is distinct from old.group_id then
      raise exception 'access denied: membership cannot move between teams' using errcode = '42501';
    end if;
    if new.user_id is distinct from old.user_id and not v_self_claim then
      raise exception 'access denied: only the invited person can claim a slot' using errcode = '42501';
    end if;
    if new.status is distinct from old.status and not v_self_claim then
      raise exception 'access denied: membership status changes only by claiming an invite' using errcode = '42501';
    end if;

    if v_self_claim then
      if new.role is distinct from old.role then
        raise exception 'access denied: claiming an invite cannot change its role' using errcode = '42501';
      end if;
    elsif not v_transfer then
      if new.role is distinct from old.role and (old.role = 'leader' or new.role = 'leader') then
        raise exception 'access denied: team ownership changes only by transferring it' using errcode = '42501';
      end if;
      if old.role = 'leader' and not public.is_group_leader(old.group_id) then
        raise exception 'access denied: only the team owner can edit the owner' using errcode = '42501';
      end if;
      if not public.is_group_leader(old.group_id) then
        -- Co-leader (the update policy already requires a manager).
        if old.role not in ('editor', 'member') or new.role not in ('editor', 'member') then
          raise exception 'access denied: co-leaders can only manage editors and members' using errcode = '42501';
        end if;
      end if;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists group_members_guard_update on public.group_members;
create trigger group_members_guard_update
  before update on public.group_members
  for each row execute function public.group_members_guard_update();


-- ── 5. add_group_member ──────────────────────────────────────────────────────
-- SECURITY DEFINER bypasses RLS, so it re-states the insert rules: managers
-- add Editor / Member slots, only the Owner adds a Co-leader slot, and no one
-- adds a second Owner.
create or replace function public.add_group_member(
  p_group_id uuid, p_display_name text, p_role text,
  p_instrument text, p_instrument_detail text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare new_row record;
begin
  if not public.is_group_manager(p_group_id) then
    raise exception 'only a team leader or co-leader can add members' using errcode = '42501';
  end if;
  if p_role not in ('co_leader', 'editor', 'member') then
    raise exception 'invalid role: %', p_role;
  end if;
  if p_role = 'co_leader' and not public.is_group_leader(p_group_id) then
    raise exception 'only the team owner can add a co-leader' using errcode = '42501';
  end if;
  insert into public.group_members(group_id, display_name, role, instrument, instrument_detail, status)
  values(p_group_id, p_display_name, p_role, p_instrument, p_instrument_detail, 'pending')
  returning * into new_row;
  return row_to_json(new_row);
end;
$$;
revoke all on function public.add_group_member(uuid, text, text, text, text) from public;
grant execute on function public.add_group_member(uuid, text, text, text, text) to authenticated;


-- ── 6. transfer_team_ownership ───────────────────────────────────────────────
-- Owner-only. The target must be a joined member of the same team; they
-- become the Owner and the caller becomes a Co-leader. The transaction-local
-- flag lets the guard trigger accept exactly these two role changes; clients
-- cannot set it (only functions in the API schema are callable).
create or replace function public.transfer_team_ownership(p_group_id uuid, p_member_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare v_target public.group_members%rowtype;
begin
  if not public.is_group_leader(p_group_id) then
    raise exception 'only the team owner can transfer ownership' using errcode = '42501';
  end if;
  select * into v_target from public.group_members
   where id = p_member_id and group_id = p_group_id;
  if v_target.id is null then
    raise exception 'member not found in this team';
  end if;
  if v_target.user_id is null or v_target.status <> 'joined' then
    raise exception 'ownership can only go to a member who has joined';
  end if;
  if v_target.user_id = auth.uid() then
    raise exception 'you already own this team';
  end if;

  perform set_config('app.team_ownership_transfer', 'on', true);
  update public.group_members set role = 'leader'
   where id = v_target.id;
  update public.group_members set role = 'co_leader'
   where group_id = p_group_id and user_id = auth.uid();
  perform set_config('app.team_ownership_transfer', '', true);
end;
$$;
revoke all on function public.transfer_team_ownership(uuid, uuid) from public;
grant execute on function public.transfer_team_ownership(uuid, uuid) to authenticated;


-- ════════════════════════════════════════════════════════════════════════════
-- Folded in from migrations/20261125120000_team_member_sort_index.sql
-- ════════════════════════════════════════════════════════════════════════════
-- ============================================================================
-- Team member list: shared "Custom" order (2026-11-25).
--
-- Adds group_members.sort_index — the team-wide manual order of the member
-- list (Members tab → Sort → Custom). Only the team Owner ('leader') and
-- Co-leaders may write it; everyone in the team reads it.
--
-- Requires 20261124120000_team_co_leader_role.sql (is_group_manager, the
-- co_leader-aware guard trigger).
--
-- Enforcement:
--   • reorder_team_members(group, ids[]) — SECURITY DEFINER, manager-only,
--     writes 1..n in the given order (the app's only write path);
--   • direct UPDATEs stay gated by group_members_admin_update (managers only),
--     so an Editor / Member update touches 0 rows;
--   • the guard trigger lets a manager change sort_index on ANY row of the
--     team (incl. the Owner / other Co-leaders) as long as nothing else on the
--     row changes — every role / status / claim rule still applies otherwise.
--
-- Idempotent. Adds a nullable column (existing rows stay NULL = "not placed
-- yet"; the app lists those after placed members, in role order). No rows are
-- modified by this migration.
-- ============================================================================

alter table public.group_members add column if not exists sort_index integer;


-- Guard trigger: identical to 20261124120000 plus the sort-only exemption.
create or replace function public.group_members_guard_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_self_claim boolean := old.user_id is null and new.user_id = auth.uid() and new.status = 'joined';
  v_transfer   boolean := coalesce(current_setting('app.team_ownership_transfer', true), '') = 'on';
  -- Only the shared display order changed (reorder by an Owner / Co-leader).
  v_sort_only  boolean := (to_jsonb(new) - 'sort_index') = (to_jsonb(old) - 'sort_index');
  -- A user renaming THEIR OWN membership row, only display_name changing, and
  -- only from inside sync_my_display_name() (which sets this transaction flag).
  v_self_name  boolean := coalesce(current_setting('app.self_display_name_sync', true), '') = 'on'
                          and old.user_id is not null and old.user_id = auth.uid()
                          and (to_jsonb(new) - 'display_name') = (to_jsonb(old) - 'display_name');
begin
  if public.is_end_user_request() then
    if v_self_name then
      return new;
    end if;
    if v_sort_only then
      if not public.is_group_manager(old.group_id) then
        raise exception 'access denied: only the team owner or a co-leader can reorder members' using errcode = '42501';
      end if;
      return new;
    end if;

    if new.group_id is distinct from old.group_id then
      raise exception 'access denied: membership cannot move between teams' using errcode = '42501';
    end if;
    if new.user_id is distinct from old.user_id and not v_self_claim then
      raise exception 'access denied: only the invited person can claim a slot' using errcode = '42501';
    end if;
    if new.status is distinct from old.status and not v_self_claim then
      raise exception 'access denied: membership status changes only by claiming an invite' using errcode = '42501';
    end if;

    if v_self_claim then
      if new.role is distinct from old.role then
        raise exception 'access denied: claiming an invite cannot change its role' using errcode = '42501';
      end if;
    elsif not v_transfer then
      if new.role is distinct from old.role and (old.role = 'leader' or new.role = 'leader') then
        raise exception 'access denied: team ownership changes only by transferring it' using errcode = '42501';
      end if;
      if old.role = 'leader' and not public.is_group_leader(old.group_id) then
        raise exception 'access denied: only the team owner can edit the owner' using errcode = '42501';
      end if;
      if not public.is_group_leader(old.group_id) then
        if old.role not in ('editor', 'member') or new.role not in ('editor', 'member') then
          raise exception 'access denied: co-leaders can only manage editors and members' using errcode = '42501';
        end if;
      end if;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists group_members_guard_update on public.group_members;
create trigger group_members_guard_update
  before update on public.group_members
  for each row execute function public.group_members_guard_update();

-- sync_my_display_name: copy the caller's own name to their group_members
-- rows (display_name only). See migrations/20261202130000_display_name_sync.sql
-- (which also holds the one-time email-name backfill).
create or replace function public.sync_my_display_name(p_name text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user  uuid := auth.uid();
  v_name  text;
  v_count integer;
begin
  if v_user is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  v_name := btrim(regexp_replace(
              regexp_replace(coalesce(p_name, ''), '[\u0001-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]', ' ', 'g'),
              '[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+', ' ', 'g'));
  if v_name = '' then
    raise exception 'name is required' using errcode = '22023';
  end if;
  if char_length(v_name) > 60 then
    raise exception 'name must be 60 characters or fewer' using errcode = '22023';
  end if;
  if v_name ~ '[@\uff20\ufe6b]' then
    raise exception 'name cannot be an email address' using errcode = '22023';
  end if;

  perform set_config('app.self_display_name_sync', 'on', true);
  update public.group_members
     set display_name = v_name
   where user_id = v_user
     and display_name is distinct from v_name;
  get diagnostics v_count = row_count;
  perform set_config('app.self_display_name_sync', 'off', true);
  return v_count;
end;
$$;
revoke all on function public.sync_my_display_name(text) from public;
grant execute on function public.sync_my_display_name(text) to authenticated;


-- Save the team's Custom order: p_member_ids lists membership ids top → bottom.
-- Every id must belong to the team; members not listed keep their sort_index.
create or replace function public.reorder_team_members(p_group_id uuid, p_member_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_group_manager(p_group_id) then
    raise exception 'only the team owner or a co-leader can reorder members' using errcode = '42501';
  end if;
  if exists (
    select 1 from unnest(p_member_ids) as x(id)
     where not exists (select 1 from public.group_members gm where gm.id = x.id and gm.group_id = p_group_id)
  ) then
    raise exception 'every member must belong to this team';
  end if;
  update public.group_members gm
     set sort_index = o.ord
    from unnest(p_member_ids) with ordinality as o(id, ord)
   where gm.id = o.id
     and gm.group_id = p_group_id
     and gm.sort_index is distinct from o.ord::int;
end;
$$;
revoke all on function public.reorder_team_members(uuid, uuid[]) from public;
grant execute on function public.reorder_team_members(uuid, uuid[]) to authenticated;


-- ============================================================================
-- Mirrored from supabase/migrations/20261206120000_setlist_teams.sql (multi-team
-- setlist sharing). Keep the two in sync.
-- ============================================================================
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



-- ============================================================================
-- Mirrored from supabase/migrations/20261207120000_setlist_public_preview.sql
-- (no-account "Send preview" page). Keep the two in sync.
-- ============================================================================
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


-- ============================================================================
-- Mirrored from supabase/migrations/20261208120000_security_hardening_anon_lockdown.sql
-- (remove_group_member guard, create_worship_group guard, anon lockdown,
-- set_updated_at search_path). Keep the two in sync — identical single
-- DO block, atomic even when the SQL editor commits in chunks. The migration
-- file also holds the DOWN block.
-- ============================================================================
do $migration$
declare
  r              record;
  v_bad          text;
  v_old_path     text := current_setting('search_path');
  -- Who could EXECUTE each SECURITY DEFINER function before (by oid).
  v_sd_before    oid[];
  v_auth_before  oid[];
  v_svc_before   oid[];
  v_rgm_old      oid;
  v_rgm_new      oid;
  v_keep_anon    oid[];
begin
  -- Names below print schema-qualified (public.x) only when public is not on
  -- the search_path. Transaction-local; restored at the end of the block.
  perform set_config('search_path', 'pg_catalog', true);

  -- ── 0. Record what anon could do before (for the DOWN block) ──────────────
  create schema if not exists wp_audit;
  revoke all on schema wp_audit from public, anon, authenticated;

  create table if not exists wp_audit.anon_privileges_20261208 (
    kind       text not null,          -- 'table' | 'sequence' | 'function'
    object     text not null,          -- schema-qualified regclass / regprocedure
    privilege  text not null,
    primary key (kind, object, privilege)
  );
  revoke all on wp_audit.anon_privileges_20261208 from public, anon, authenticated;

  insert into wp_audit.anon_privileges_20261208 (kind, object, privilege)
  select 'table', c.oid::regclass::text, p.priv
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p(priv)
  where n.nspname = 'public' and c.relkind in ('r','p','v','m','f')
    and has_table_privilege('anon', c.oid, p.priv)
  union all
  select 'sequence', c.oid::regclass::text, p.priv
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  cross join unnest(array['USAGE','SELECT','UPDATE']) p(priv)
  where n.nspname = 'public' and c.relkind = 'S'
    and has_sequence_privilege('anon', c.oid, p.priv)
  union all
  select 'function', p.oid::regprocedure::text, 'EXECUTE'
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef
    and has_function_privilege('anon', p.oid, 'EXECUTE')
  on conflict do nothing;

  -- Snapshot authenticated / service_role EXECUTE, to prove it is unchanged.
  select array_agg(p.oid),
         array_agg(p.oid) filter (where has_function_privilege('authenticated', p.oid, 'EXECUTE')),
         array_agg(p.oid) filter (where has_function_privilege('service_role',  p.oid, 'EXECUTE'))
    into v_sd_before, v_auth_before, v_svc_before
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef;


  -- ── PART A. remove_group_member ───────────────────────────────────────────
  v_rgm_old := to_regprocedure('public.remove_group_member(uuid)')::oid;
  drop function if exists public.remove_group_member(uuid);
  create function public.remove_group_member(p_member_id uuid)
  returns void
  language plpgsql
  security definer
  set search_path = public
  as $fn$
  declare
    v_group uuid;
    v_role  text;
    v_ok    boolean;
  begin
    if auth.uid() is null then
      raise exception 'not authenticated' using errcode = '42501';
    end if;

    select gm.group_id, gm.role into v_group, v_role
      from public.group_members gm
     where gm.id = p_member_id;

    -- Same rules as the group_members_admin_delete policy. Unknown id and
    -- "not allowed" give the same error, so ids can't be probed.
    v_ok := coalesce(
      v_group is not null and (
           (v_role is distinct from 'leader' and public.is_group_leader(v_group))
        or (v_role in ('editor', 'member') and public.is_group_manager(v_group))
      ), false);
    if not v_ok then
      raise exception 'access denied: only the team owner or a co-leader can remove this member'
        using errcode = '42501';
    end if;

    delete from public.group_members where id = p_member_id;
  end;
  $fn$;
  revoke all on function public.remove_group_member(uuid) from public, anon;
  grant execute on function public.remove_group_member(uuid) to authenticated, service_role;
  v_rgm_new := to_regprocedure('public.remove_group_member(uuid)')::oid;
  -- The new function replaces the old one in the snapshot: expected to be
  -- executable by authenticated and service_role.
  v_sd_before   := array_remove(v_sd_before,   v_rgm_old) || v_rgm_new;
  v_auth_before := array_remove(v_auth_before, v_rgm_old) || v_rgm_new;
  v_svc_before  := array_remove(v_svc_before,  v_rgm_old) || v_rgm_new;


  -- ── PART B. create_worship_group(text): require a signed-in caller ────────
  -- Body otherwise identical to the current one (schema.sql).
  create or replace function public.create_worship_group(group_name text)
  returns json
  language plpgsql
  security definer
  set search_path = public
  as $fn$
  declare new_group record;
  begin
    if auth.uid() is null then
      raise exception 'not authenticated' using errcode = '42501';
    end if;
    insert into public.groups(name) values(group_name) returning * into new_group;
    insert into public.group_members(group_id, user_id, role, display_name, status)
    values(new_group.id, auth.uid(), 'leader',
      (select full_name from public.profiles where id = auth.uid()),
      'joined')
    on conflict do nothing;   -- trigger already inserted the leader; this is a no-op
    return row_to_json(new_group);
  end;
  $fn$;


  -- ── PART C1. Tables, views, sequences: anon gets nothing ──────────────────
  for r in
    select c.oid::regclass as rel
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r','p','v','m','f','S')
  loop
    execute format('revoke all on %s from anon', r.rel);
  end loop;

  -- Contact form: the only anon table privilege kept.
  if to_regclass('public.support_messages') is not null then
    grant insert on public.support_messages to anon;
  end if;


  -- ── PART C2. SECURITY DEFINER functions: anon only on the public flows ────
  -- Missing ones (e.g. setlist_public_preview before its migration) are null
  -- and simply never match; that migration grants anon itself.
  v_keep_anon := array[
    to_regprocedure('public.setlist_public_preview(uuid)')::oid,
    to_regprocedure('public.invite_preview(text, uuid)')::oid,
    to_regprocedure('public.keepalive()')::oid
  ];

  for r in
    select p.oid, p.oid::regprocedure as fn
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
  loop
    -- Keep exactly the access authenticated / service_role have today, even
    -- where it came only through PUBLIC.
    if has_function_privilege('authenticated', r.oid, 'EXECUTE') then
      execute format('grant execute on function %s to authenticated', r.fn);
    end if;
    if has_function_privilege('service_role', r.oid, 'EXECUTE') then
      execute format('grant execute on function %s to service_role', r.fn);
    end if;

    execute format('revoke execute on function %s from public', r.fn);
    if r.oid = any (v_keep_anon) then
      execute format('grant execute on function %s to anon', r.fn);
    else
      execute format('revoke execute on function %s from anon', r.fn);
    end if;
  end loop;


  -- ── PART C3. Future objects created by postgres in public: nothing for anon
  alter default privileges for role postgres in schema public revoke all on tables    from anon;
  alter default privileges for role postgres in schema public revoke all on sequences from anon;
  alter default privileges for role postgres in schema public revoke all on functions from anon;


  -- ── PART D. set_updated_at: fixed search_path ─────────────────────────────
  alter function public.set_updated_at() set search_path = public;


  -- ── Self-check: raise (rolls back the whole block) unless exact ───────────
  -- anon: no table/view privilege except INSERT on support_messages.
  select string_agg(format('%s %s', p.priv, c.oid::regclass), ', ') into v_bad
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p(priv)
  where n.nspname = 'public' and c.relkind in ('r','p','v','m','f')
    and has_table_privilege('anon', c.oid, p.priv)
    and not (c.oid = to_regclass('public.support_messages') and p.priv = 'INSERT');
  if v_bad is not null then
    raise exception 'hardening self-check: anon still has table privileges: %', v_bad;
  end if;

  -- anon: no sequence privilege.
  select string_agg(c.oid::regclass::text, ', ') into v_bad
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'S'
    and (has_sequence_privilege('anon', c.oid, 'USAGE')
      or has_sequence_privilege('anon', c.oid, 'SELECT')
      or has_sequence_privilege('anon', c.oid, 'UPDATE'));
  if v_bad is not null then
    raise exception 'hardening self-check: anon still has sequence privileges: %', v_bad;
  end if;

  -- anon: EXECUTE on exactly the allow-listed SECURITY DEFINER functions.
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef
    and has_function_privilege('anon', p.oid, 'EXECUTE')
    and not (p.oid = any (v_keep_anon));
  if v_bad is not null then
    raise exception 'hardening self-check: anon can still execute: %', v_bad;
  end if;

  -- authenticated / service_role EXECUTE unchanged on every function that
  -- existed before (remove_group_member counted as its new version).
  select string_agg(format('%s %s', x.role, x.oid::regprocedure), ', ') into v_bad
  from (
    select o.oid, 'authenticated' as role, o.oid = any (coalesce(v_auth_before, '{}')) as can_exec
    from unnest(v_sd_before) o(oid)
    union all
    select o.oid, 'service_role', o.oid = any (coalesce(v_svc_before, '{}'))
    from unnest(v_sd_before) o(oid)
  ) x
  where exists (select 1 from pg_proc where oid = x.oid)
    and has_function_privilege(x.role, x.oid, 'EXECUTE') is distinct from x.can_exec;
  if v_bad is not null then
    raise exception 'hardening self-check: authenticated/service_role EXECUTE changed: %', v_bad;
  end if;

  -- remove_group_member is guarded and not anon-callable.
  if has_function_privilege('anon', v_rgm_new, 'EXECUTE')
     or not has_function_privilege('authenticated', v_rgm_new, 'EXECUTE') then
    raise exception 'hardening self-check: remove_group_member grants are wrong';
  end if;

  -- set_updated_at has a fixed search_path.
  if not exists (
    select 1 from pg_proc
     where oid = to_regprocedure('public.set_updated_at()')::oid
       and 'search_path=public' = any (proconfig)
  ) then
    raise exception 'hardening self-check: set_updated_at search_path not set';
  end if;

  -- wp_audit is not reachable by clients.
  if has_schema_privilege('anon', 'wp_audit', 'USAGE')
     or has_schema_privilege('authenticated', 'wp_audit', 'USAGE') then
    raise exception 'hardening self-check: wp_audit is reachable by clients';
  end if;

  perform set_config('search_path', v_old_path, true);
  raise notice 'security hardening applied: % SECURITY DEFINER functions checked', cardinality(v_sd_before);
end
$migration$;


-- ============================================================================
-- Mirrored from supabase/migrations/20261209120000_harden_join_team_slot_and_4arg_group.sql
-- (join_team_slot + 4-arg create_worship_group wrapped with auth guards; both
-- exist only in the live DB, so on a fresh build this section is a no-op).
-- Keep the two in sync; the migration also holds the DOWN block.
-- Differences here: no begin/commit, session search_path (reset below), and
-- a temp table dropped explicitly.
-- ============================================================================

-- Objects are printed schema-qualified only when public isn't on the path.
set search_path = pg_catalog;   -- reset at the end of this section

create schema if not exists wp_private;
revoke all on schema wp_private from public, anon, authenticated;

drop table if exists _wrap;
create temporary table _wrap (
  fn        text primary key,     -- public identity, e.g. public.join_team_slot(uuid)
  impl      text not null,        -- wp_private name
  auth_exec boolean not null,     -- authenticated could EXECUTE before
  svc_exec  boolean not null      -- service_role could EXECUTE before
);


-- ── Move each live function aside (unchanged) ───────────────────────────────
do $$
declare
  t record;
  v_oid oid;
begin
  for t in
    select * from (values
      ('public.join_team_slot(uuid)',                            'join_team_slot_impl'),
      ('public.create_worship_group(text, text, text, text)',    'create_worship_group_4arg_impl')
    ) v(fn, impl)
  loop
    v_oid := to_regprocedure(t.fn);

    -- Already wrapped by an earlier run: keep the wrapper and its original.
    if to_regproc('wp_private.' || t.impl) is not null then
      raise notice '% already wrapped — left as is', t.fn;
      continue;
    end if;
    if v_oid is null then
      raise notice '% does not exist — skipped', t.fn;
      continue;
    end if;
    if not (select prosecdef from pg_proc where oid = v_oid) then
      raise exception '% is not SECURITY DEFINER — review it before wrapping', t.fn;
    end if;

    insert into _wrap values (
      t.fn, t.impl,
      has_function_privilege('authenticated', v_oid, 'EXECUTE'),
      has_function_privilege('service_role',  v_oid, 'EXECUTE'));

    execute format('alter function %s set schema wp_private', t.fn);
    execute format('alter function wp_private.%s rename to %I',
                   substr(t.fn, length('public.') + 1), t.impl);
    execute format('revoke all on function wp_private.%I from public, anon, authenticated', t.impl);
  end loop;
end $$;


-- ── Create the wrappers (same signature / return type as the originals) ─────
do $$
declare
  w        record;
  v_impl   oid;
  v_name   text;
  v_args   text;
  v_call   text;
  v_guard  text;
  v_ret    text;
  v_body   text;
begin
  for w in select * from _wrap loop
    v_impl := to_regproc('wp_private.' || w.impl)::oid;
    v_name := split_part(substr(w.fn, length('public.') + 1), '(', 1);

    -- $1, $2, … — positional, so parameter names don't matter here.
    select string_agg('$' || i, ', ' order by i) into v_args
    from generate_series(1, (select pronargs from pg_proc where oid = v_impl)) i;
    v_call := format('wp_private.%I(%s)', w.impl, coalesce(v_args, ''));

    if v_name = 'join_team_slot' then
      v_guard := $g$
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  select gm.id, gm.group_id, gm.user_id, gm.status
    into v_slot
    from public.group_members gm
   where gm.id = $1
   for update;

  if v_slot.id is null then
    raise exception 'invite slot not found' using errcode = 'P0002';
  end if;

  if v_slot.user_id is null then
    if v_slot.status is distinct from 'pending' then
      raise exception 'this invite is no longer open' using errcode = '42501';
    end if;
    if exists (select 1 from public.group_members gm
                where gm.group_id = v_slot.group_id and gm.user_id = v_uid) then
      raise exception 'you are already a member of this team' using errcode = '23505';
    end if;
  elsif v_slot.user_id <> v_uid then
    raise exception 'this invite has already been claimed by someone else' using errcode = '42501';
  end if;
  -- else: the caller's own row — allowed.
$g$;
    else
      v_guard := $g$
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
$g$;
    end if;

    if (select proretset from pg_proc where oid = v_impl) then
      v_ret := format('return query select * from %s;%sreturn;', v_call, E'\n  ');
    elsif pg_get_function_result(v_impl) = 'void' then
      v_ret := format('perform %s;%sreturn;', v_call, E'\n  ');
      -- Re-joining your own, already-joined row: nothing to change. Skipping
      -- the original's no-op UPDATE avoids the guard trigger reading it as a
      -- reorder (managers only).
      if v_name = 'join_team_slot' then
        v_ret := E'if v_slot.user_id = v_uid and v_slot.status = \'joined\' then\n    return;\n  end if;\n  ' || v_ret;
      end if;
    else
      v_ret := format('return %s;', v_call);
    end if;

    v_body := E'\n#variable_conflict use_column\ndeclare\n  v_uid  uuid;\n  v_slot record;\nbegin'
              || v_guard || E'\n  ' || v_ret || E'\nend;\n';

    execute format(
      'create function public.%I(%s) returns %s language plpgsql security definer set search_path = public as %L',
      v_name, pg_get_function_arguments(v_impl), pg_get_function_result(v_impl), v_body);

    execute format('revoke all on function %s from public, anon', w.fn);
    if w.auth_exec then
      execute format('grant execute on function %s to authenticated', w.fn);
    end if;
    if w.svc_exec then
      execute format('grant execute on function %s to service_role', w.fn);
    end if;
  end loop;
end $$;


-- ── Self-check ──────────────────────────────────────────────────────────────
do $$
declare w record; v_pub oid; v_impl oid;
begin
  for w in select * from _wrap loop
    v_pub  := to_regprocedure(w.fn)::oid;
    v_impl := to_regproc('wp_private.' || w.impl)::oid;
    if v_pub is null or v_impl is null then
      raise exception 'self-check: % wrapper or original missing', w.fn;
    end if;
    if not (select prosecdef from pg_proc where oid = v_pub) then
      raise exception 'self-check: % wrapper is not SECURITY DEFINER', w.fn;
    end if;
    if pg_get_function_arguments(v_pub) <> pg_get_function_arguments(v_impl)
       or pg_get_function_result(v_pub) <> pg_get_function_result(v_impl) then
      raise exception 'self-check: % signature changed', w.fn;
    end if;
    if has_function_privilege('anon', v_pub, 'EXECUTE') then
      raise exception 'self-check: anon can execute %', w.fn;
    end if;
    if has_function_privilege('authenticated', v_pub, 'EXECUTE') is distinct from w.auth_exec
       or has_function_privilege('service_role', v_pub, 'EXECUTE') is distinct from w.svc_exec then
      raise exception 'self-check: authenticated/service_role EXECUTE on % changed', w.fn;
    end if;
    if has_function_privilege('anon', v_impl, 'EXECUTE')
       or has_function_privilege('authenticated', v_impl, 'EXECUTE') then
      raise exception 'self-check: original % is still callable by clients', w.impl;
    end if;
  end loop;
  if has_schema_privilege('anon', 'wp_private', 'USAGE')
     or has_schema_privilege('authenticated', 'wp_private', 'USAGE') then
    raise exception 'self-check: wp_private is reachable by clients';
  end if;
end $$;

drop table if exists _wrap;
reset search_path;


-- ============================================================================
-- Mirrored from supabase/migrations/20261210120000_photo_import_rate_limit.sql
-- (photo_import_events + claim_photo_import(): 10/hour rolling, 30/day in
-- Asia/Singapore, per user). Identical single DO block — keep in sync. The
-- migration file also holds the DOWN block.
-- ============================================================================
do $migration$
begin
  -- ── Table ─────────────────────────────────────────────────────────────────
  create table if not exists public.photo_import_events (
    id         uuid primary key default gen_random_uuid(),
    user_id    uuid not null references auth.users(id) on delete cascade,
    created_at timestamptz not null default now()
  );
  create index if not exists photo_import_events_user_time_idx
    on public.photo_import_events (user_id, created_at desc);

  alter table public.photo_import_events enable row level security;
  -- No policies: clients can neither read nor write it.
  revoke all on table public.photo_import_events from public, anon, authenticated;

  -- ── Claim function ────────────────────────────────────────────────────────
  create or replace function public.claim_photo_import()
  returns jsonb
  language plpgsql
  security definer
  volatile
  set search_path = public
  as $fn$
  declare
    c_hour_limit constant integer := 10;
    c_day_limit  constant integer := 30;
    v_uid        uuid := auth.uid();
    v_now        timestamptz := now();
    -- Start of "today" in Singapore, as an absolute instant.
    v_day_start  timestamptz := date_trunc('day', v_now at time zone 'Asia/Singapore')
                                  at time zone 'Asia/Singapore';
    v_hour_start timestamptz := v_now - interval '1 hour';
    v_hour_count integer;
    v_day_count  integer;
    v_oldest     timestamptz;
  begin
    if v_uid is null then
      raise exception 'not authenticated' using errcode = '42501';
    end if;

    -- One claim at a time per user (released at the end of this transaction).
    perform pg_advisory_xact_lock(hashtextextended('photo_import:' || v_uid::text, 0));

    delete from public.photo_import_events
     where user_id = v_uid and created_at < v_now - interval '2 days';

    select count(*) filter (where e.created_at >  v_hour_start),
           count(*) filter (where e.created_at >= v_day_start),
           min(e.created_at) filter (where e.created_at > v_hour_start)
      into v_hour_count, v_day_count, v_oldest
      from public.photo_import_events e
     where e.user_id = v_uid
       and e.created_at >= least(v_day_start, v_hour_start);

    if v_day_count >= c_day_limit then
      return jsonb_build_object(
        'allowed', false, 'scope', 'day', 'limit', c_day_limit,
        'retry_after_seconds',
        greatest(1, ceil(extract(epoch from (v_day_start + interval '1 day') - v_now)))::integer);
    end if;

    if v_hour_count >= c_hour_limit then
      return jsonb_build_object(
        'allowed', false, 'scope', 'hour', 'limit', c_hour_limit,
        'retry_after_seconds',
        greatest(1, ceil(extract(epoch from (v_oldest + interval '1 hour') - v_now)))::integer);
    end if;

    insert into public.photo_import_events (user_id, created_at) values (v_uid, v_now);

    return jsonb_build_object(
      'allowed', true,
      'hour_remaining', c_hour_limit - v_hour_count - 1,
      'day_remaining',  c_day_limit  - v_day_count  - 1);
  end;
  $fn$;

  revoke all on function public.claim_photo_import() from public, anon;
  grant execute on function public.claim_photo_import() to authenticated, service_role;

  -- ── Self-check ────────────────────────────────────────────────────────────
  if has_table_privilege('anon', 'public.photo_import_events', 'SELECT')
     or has_table_privilege('authenticated', 'public.photo_import_events', 'SELECT')
     or has_table_privilege('authenticated', 'public.photo_import_events', 'INSERT')
     or has_table_privilege('authenticated', 'public.photo_import_events', 'DELETE') then
    raise exception 'photo-import self-check: clients can touch photo_import_events directly';
  end if;
  if has_function_privilege('anon', 'public.claim_photo_import()', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.claim_photo_import()', 'EXECUTE') then
    raise exception 'photo-import self-check: claim_photo_import grants are wrong';
  end if;

  raise notice 'photo-import rate limit installed (10/hour rolling, 30/day Asia/Singapore)';
end
$migration$;
