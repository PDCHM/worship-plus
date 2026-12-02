-- ============================================================
-- Display-name sync (2026-12-02).
--
-- When a user saves "Your name" in Settings the app updates their own
-- profiles.full_name AND calls sync_my_display_name(), which copies the name
-- to the caller's OWN group_members rows (every team they've joined), so
-- Teams lists, the Owner's row, the setlist team sheet, comment authors and
-- invites all show the same name.
--
--   1. sync_my_display_name(p_name) — SECURITY DEFINER. Cleans and validates
--      the name exactly like lib/safeText validateDisplayName (strip control /
--      invisible / bidi characters, collapse spaces, trim, 1–60 chars, no
--      "@" / "＠" / "﹫"); updates ONLY display_name, ONLY on rows where
--      user_id = auth.uid(). Returns the number of rows changed.
--   2. group_members_guard_update: identical to 20261125120000 plus ONE
--      exemption — inside sync_my_display_name (transaction flag), a change to
--      the caller's own row where ONLY display_name differs is allowed. Every
--      other rule (team / user / status / claim / role / owner / co-leader /
--      sort-only) is unchanged.
--   3. One-time backfill: membership rows whose display_name is email-like
--      get the linked user's profiles.full_name — only when that full_name is
--      non-empty and not itself email-like. Proper names and users with no
--      full_name are not touched.
--
-- No table or column changes. Re-runnable.
-- ============================================================


-- 1. The sync function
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


-- 2. Guard trigger: 20261125120000 + the scoped self-rename exemption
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


-- 3. One-time backfill: email-like membership names → the user's profile name
update public.group_members gm
   set display_name = btrim(p.full_name)
  from public.profiles p
 where p.id = gm.user_id
   and gm.display_name ~ '[@\uff20\ufe6b]'
   and nullif(btrim(p.full_name), '') is not null
   and btrim(p.full_name) !~ '[@\uff20\ufe6b]';
