-- ============================================================================
-- Photo-import rate limit (2026-12-10).
--
-- Server-side, per signed-in user: at most 10 photo imports in any rolling
-- 60 minutes AND at most 30 per calendar day in Asia/Singapore (same day
-- boundary as setlist_public_preview). Both must pass.
--
--   • public.photo_import_events — one row per import that reached the vision
--     call. RLS on, no policies, no client grants: only the function below
--     (SECURITY DEFINER) reads or writes it. Rows cascade-delete with the
--     user; each claim also prunes that user's rows older than 2 days.
--   • public.claim_photo_import() → jsonb — called by /api/import-photo with
--     the caller's own session, right before the AI call. It takes a
--     per-user advisory lock (so parallel requests across serverless
--     instances can't both slip past the limit), counts, and either records
--     the import and returns {"allowed": true, …} or returns
--     {"allowed": false, "scope": "hour"|"day", "limit": n,
--      "retry_after_seconds": s} without recording anything.
--     The limits are constants inside the function, so a caller can't raise
--     them. No session → 42501.
--
-- Packaged as ONE top-level DO block, so it is atomic in the Supabase SQL
-- editor (which commits multi-statement scripts in chunks). Re-runnable.
-- Additive: no existing table, policy or function changes.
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


-- ============================================================================
-- DOWN (reversal) — run manually only if this has to be undone. The app keeps
-- working without it (the route fails open when the function is missing).
-- ----------------------------------------------------------------------------
-- do $down$
-- begin
--   drop function if exists public.claim_photo_import();
--   drop table if exists public.photo_import_events;
-- end
-- $down$;
-- ============================================================================
