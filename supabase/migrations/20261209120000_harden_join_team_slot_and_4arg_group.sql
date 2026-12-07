-- ============================================================================
-- Follow-up hardening (2026-12-09): join_team_slot + 4-arg create_worship_group.
-- Apply AFTER 20261208120000_security_hardening_anon_lockdown.sql.
--
-- Both functions exist only in the live database; their bodies are not in
-- source control. So instead of re-typing them (and risking a silent change),
-- each live function is MOVED UNCHANGED into the private schema wp_private
-- (not exposed by the API, no grants to anon/authenticated) and a guarded
-- wrapper with the IDENTICAL public signature, parameter names, defaults and
-- return type takes its place. The wrapper checks the caller, then calls the
-- original body. Nothing else about either function changes.
--
-- 1. public.join_team_slot(<slot id> uuid)
--    • auth.uid() null                           → 42501
--    • unknown slot id                           → P0002 'invite slot not found'
--    • slot open (user_id null, status pending)  → allowed, unless the caller
--      already has a row in that team             → 23505 (clear message; the
--      partial unique index on (group_id, user_id) would refuse it anyway)
--    • slot is the caller's own row              → allowed (idempotent re-join;
--      if it is already joined and the function returns void, the wrapper
--      returns without calling the original, whose no-op UPDATE would trip
--      the guard trigger's reorder rule)
--    • slot claimed by someone else, or a
--      non-pending unclaimed row                 → 42501
--    The slot row is locked (FOR UPDATE) while checking, so two people racing
--    for the same open slot can't both get it.
--    Normal invite acceptance in the app uses accept_invite (token-gated) and
--    is untouched; the app never calls join_team_slot.
--
-- 2. public.create_worship_group(text, text, text, text)  [4-arg overload]
--    • auth.uid() null → 42501, same guard as the 1-arg version.
--
-- Pre-flight: if a function is missing it is skipped (NOTICE). If it is not
-- SECURITY DEFINER the migration ABORTS, because the wrapper is definer and
-- would otherwise change how its body runs. Re-running is safe (an already
-- wrapped function is left as is).
-- Self-check at the end aborts (rolls back everything) on any mismatch.
--
-- DOWN block at the end of the file moves the originals back.
-- ============================================================================

begin;

-- Objects are printed schema-qualified only when public isn't on the path.
set local search_path = pg_catalog;

create schema if not exists wp_private;
revoke all on schema wp_private from public, anon, authenticated;

create temporary table _wrap (
  fn        text primary key,     -- public identity, e.g. public.join_team_slot(uuid)
  impl      text not null,        -- wp_private name
  auth_exec boolean not null,     -- authenticated could EXECUTE before
  svc_exec  boolean not null      -- service_role could EXECUTE before
) on commit drop;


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

commit;


-- ============================================================================
-- DOWN (reversal) — run manually only if this has to be undone. Drops the
-- wrappers and moves the untouched originals back under their public names.
-- ----------------------------------------------------------------------------
-- begin;
-- do $$
-- declare t record; v_impl oid;
-- begin
--   for t in select * from (values
--       ('join_team_slot_impl',            'join_team_slot'),
--       ('create_worship_group_4arg_impl', 'create_worship_group')) v(impl, name)
--   loop
--     v_impl := to_regproc('wp_private.' || t.impl)::oid;
--     continue when v_impl is null;
--     execute format('drop function if exists public.%I(%s)', t.name,
--                    pg_get_function_identity_arguments(v_impl));
--     execute format('alter function wp_private.%I(%s) rename to %I', t.impl,
--                    pg_get_function_identity_arguments(v_impl), t.name);
--     execute format('alter function wp_private.%I(%s) set schema public', t.name,
--                    pg_get_function_identity_arguments(v_impl));
--     execute format('grant execute on function public.%I(%s) to authenticated, service_role', t.name,
--                    pg_get_function_identity_arguments(v_impl));
--   end loop;
-- end $$;
-- commit;
-- ============================================================================
