-- ============================================================================
-- Admin dashboard (2026-12-25).
--
--   • public.app_admins — who may open /app/admin. RLS on, no policies, no
--     client grants. Seeded below with ONE account, looked up by email: set
--     c_admin_email before running (the block refuses to run otherwise).
--   • public.is_app_admin() → boolean — true only for the caller's own id in
--     app_admins. SECURITY DEFINER; the only way clients can ask.
--   • profiles.last_seen_at (timestamptz, nullable) + public.touch_last_seen()
--     — sets the caller's own last_seen_at to now(), at most once an hour
--     (older/NULL only), so a busy user writes about once an hour.
--   • public.admin_subscribers() — every profile (id, full_name, email,
--     created_at, last_seen_at) for the admin only; anyone else → 42501.
--   • public.tips — manually logged PayNow tips. RLS: only an app admin can
--     select / insert / delete (no update).
--   • public.admin_passcode_failures — wrong-passcode log for the lockout.
--     RLS on, no policies, no client grants: only the server (service role)
--     reads or writes it.
--
-- Packaged as ONE top-level DO block, so it is atomic in the Supabase SQL
-- editor. Re-runnable. Additive: the only change to an existing table is the
-- new nullable profiles.last_seen_at column; no existing policy, trigger or
-- function changes.
-- ============================================================================

do $migration$
declare
  -- ▼▼▼ Set this to the admin account's sign-in email before running. ▼▼▼
  c_admin_email constant text := 'REPLACE_WITH_ADMIN_EMAIL';
  v_admin_id uuid;
begin
  -- ── Admins ────────────────────────────────────────────────────────────────
  create table if not exists public.app_admins (
    user_id    uuid primary key references auth.users(id) on delete cascade,
    created_at timestamptz not null default now()
  );
  alter table public.app_admins enable row level security;
  revoke all on table public.app_admins from public, anon, authenticated;

  if c_admin_email = 'REPLACE_WITH_ADMIN_EMAIL' then
    raise exception 'Set c_admin_email at the top of this migration to the admin account email, then run it again.';
  end if;
  select u.id into v_admin_id from auth.users u where lower(u.email) = lower(c_admin_email);
  if v_admin_id is null then
    raise exception 'No account found with email %', c_admin_email;
  end if;
  insert into public.app_admins (user_id) values (v_admin_id) on conflict do nothing;

  create or replace function public.is_app_admin()
  returns boolean
  language sql
  stable
  security definer
  set search_path = public
  as $fn$
    select exists (select 1 from public.app_admins a where a.user_id = (select auth.uid()));
  $fn$;
  revoke all on function public.is_app_admin() from public, anon;
  grant execute on function public.is_app_admin() to authenticated;

  -- ── Last active ───────────────────────────────────────────────────────────
  alter table public.profiles add column if not exists last_seen_at timestamptz;

  create or replace function public.touch_last_seen()
  returns void
  language plpgsql
  volatile
  security definer
  set search_path = public
  as $fn$
  declare
    v_uid uuid := auth.uid();
  begin
    if v_uid is null then
      raise exception 'not authenticated' using errcode = '42501';
    end if;
    update public.profiles
       set last_seen_at = now()
     where id = v_uid
       and (last_seen_at is null or last_seen_at < now() - interval '1 hour');
  end;
  $fn$;
  revoke all on function public.touch_last_seen() from public, anon;
  grant execute on function public.touch_last_seen() to authenticated;

  -- ── Subscriber list (admin only) ──────────────────────────────────────────
  create or replace function public.admin_subscribers()
  returns table (id uuid, full_name text, email text, created_at timestamptz, last_seen_at timestamptz)
  language plpgsql
  stable
  security definer
  set search_path = public
  as $fn$
  begin
    if not public.is_app_admin() then
      raise exception 'access denied' using errcode = '42501';
    end if;
    return query
      select p.id, p.full_name, p.email, p.created_at, p.last_seen_at
        from public.profiles p
       order by p.created_at asc;
  end;
  $fn$;
  revoke all on function public.admin_subscribers() from public, anon;
  grant execute on function public.admin_subscribers() to authenticated;

  -- ── PayNow tips (manual log) ──────────────────────────────────────────────
  create table if not exists public.tips (
    id         uuid primary key default gen_random_uuid(),
    name       text,                                  -- NULL = anonymous
    amount     numeric(12,2) not null check (amount > 0),
    currency   text not null default 'SGD',
    tip_date   date not null default ((now() at time zone 'Asia/Singapore')::date),
    note       text,
    created_at timestamptz not null default now()
  );
  create index if not exists tips_tip_date_idx on public.tips (tip_date desc);

  alter table public.tips enable row level security;
  revoke all on table public.tips from public, anon, authenticated;
  grant select, insert, delete on table public.tips to authenticated;

  drop policy if exists tips_admin_select on public.tips;
  create policy tips_admin_select on public.tips
    for select to authenticated using ((select public.is_app_admin()));
  drop policy if exists tips_admin_insert on public.tips;
  create policy tips_admin_insert on public.tips
    for insert to authenticated with check ((select public.is_app_admin()));
  drop policy if exists tips_admin_delete on public.tips;
  create policy tips_admin_delete on public.tips
    for delete to authenticated using ((select public.is_app_admin()));

  -- ── Passcode lockout log (server only) ────────────────────────────────────
  create table if not exists public.admin_passcode_failures (
    id         uuid primary key default gen_random_uuid(),
    user_id    uuid not null references auth.users(id) on delete cascade,
    created_at timestamptz not null default now()
  );
  create index if not exists admin_passcode_failures_user_time_idx
    on public.admin_passcode_failures (user_id, created_at desc);
  alter table public.admin_passcode_failures enable row level security;
  revoke all on table public.admin_passcode_failures from public, anon, authenticated;
end
$migration$;
