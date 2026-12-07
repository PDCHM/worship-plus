-- ============================================================================
-- Security hardening: RPC auth guards + anon lockdown (2026-12-08).
--
-- Packaged as ONE top-level `do $migration$ … $migration$;` statement, so it
-- is atomic even in the Supabase SQL editor (which commits multi-statement
-- scripts in chunks): any error — including the self-check at the end —
-- rolls back everything. No begin/commit, no temp tables; cross-step state
-- lives in PL/pgSQL variables and in the persistent wp_audit table.
--
-- PART A  remove_group_member(p_member_id) had no auth check and was callable
--         by anon. It now requires a signed-in caller who may remove that row,
--         with exactly the rules of the group_members_admin_delete policy:
--           • Owner (leader)  → any row except an Owner row;
--           • Co-leader       → Editor and Member rows only;
--           • anyone else     → 42501.
--         Return type: void. It is DROPPED and re-created so this applies
--         whatever its live return type is (the app never calls it).
--
-- PART B  create_worship_group(text) [1-arg]: 42501 when auth.uid() is null.
--         (The 4-arg overload and join_team_slot were already wrapped with
--         guards by 20261209120000; their wrappers live in public and their
--         originals in wp_private, which this migration does not touch.)
--         Audited, already guarded, unchanged: accept_invite, add_group_member,
--         add_song_to_group, add_song_to_folder, save_song_content,
--         share_setlist_version, transfer_team_ownership, reorder_team_members,
--         sync_my_display_name.
--
-- PART C  anon lockdown.
--   Tables / views / sequences in public: anon loses every privilege, except
--   INSERT on support_messages (kept as requested; the contact form itself
--   inserts with the service role via /api/support).
--   SECURITY DEFINER functions in public: anon (and PUBLIC) lose EXECUTE,
--   except the three signed-out flows:
--     • setlist_public_preview(uuid) — /setlist/<id> "Send preview" link
--     • invite_preview(text, uuid)   — /join/<token> greeting + link preview
--     • keepalive()                  — daily GitHub Action, called with the
--                                      anon key (.github/workflows/keep-alive.yml)
--   Whoever had EXECUTE through PUBLIC (authenticated, service_role) gets it
--   explicitly first, so their access is exactly what it was before.
--   Default privileges for future objects created by postgres in public no
--   longer grant anything to anon.
--
-- PART D  set_updated_at(): pin search_path = public.
--
-- Reversal: the privileges anon had before are recorded in
-- wp_audit.anon_privileges_20261208 (a schema the API does not expose). The
-- DOWN block at the end of this file restores them from that table.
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
-- DOWN (reversal) — run manually only if this migration has to be undone.
-- Also a single DO block. Restores anon's previous privileges from wp_audit,
-- the default privileges, create_worship_group(text) without the guard, and
-- set_updated_at's search_path. remove_group_member KEEPS its guard:
-- restoring the unguarded version would reopen the hole (its old body was
-- "delete from group_members where id = p_member_id"; restore that by hand
-- only if you really must).
-- ----------------------------------------------------------------------------
-- do $down$
-- declare r record;
-- begin
--   for r in select * from wp_audit.anon_privileges_20261208 loop
--     if r.kind = 'table' and to_regclass(r.object) is not null then
--       execute format('grant %s on %s to anon', r.privilege, r.object);
--     elsif r.kind = 'sequence' and to_regclass(r.object) is not null then
--       execute format('grant %s on sequence %s to anon', r.privilege, r.object);
--     elsif r.kind = 'function' and to_regprocedure(r.object) is not null
--           and r.object <> 'public.remove_group_member(uuid)' then
--       execute format('grant execute on function %s to anon', r.object);
--     end if;
--   end loop;
--   alter default privileges for role postgres in schema public grant all on tables    to anon;
--   alter default privileges for role postgres in schema public grant all on sequences to anon;
--   alter default privileges for role postgres in schema public grant all on functions to anon;
--   create or replace function public.create_worship_group(group_name text)
--   returns json language plpgsql security definer set search_path = public as $fn$
--   declare new_group record;
--   begin
--     insert into public.groups(name) values(group_name) returning * into new_group;
--     insert into public.group_members(group_id, user_id, role, display_name, status)
--     values(new_group.id, auth.uid(), 'leader',
--       (select full_name from public.profiles where id = auth.uid()), 'joined')
--     on conflict do nothing;
--     return row_to_json(new_group);
--   end;
--   $fn$;
--   alter function public.set_updated_at() reset search_path;
-- end
-- $down$;
-- -- Optional cleanup once you no longer need the record:
-- -- drop schema wp_audit cascade;
-- ============================================================================
