-- Minimal stand-in for the Supabase platform objects that the app schemas
-- depend on, so a backup can be restored into a PLAIN PostgreSQL 17 (the
-- restore check, or a local copy for inspecting/recovering rows).
--
-- NOT for a real Supabase project: there all of this already exists.
-- Idempotent.

do $$
declare r text;
begin
  foreach r in array array['anon','authenticated','service_role','authenticator',
                           'supabase_admin','supabase_auth_admin','supabase_storage_admin',
                           'supabase_realtime_admin','supabase_replication_admin',
                           'dashboard_user','pgbouncer']
  loop
    if not exists (select 1 from pg_roles where rolname = r) then
      execute format('create role %I nologin', r);
    end if;
  end loop;
end $$;

create schema if not exists extensions;
create schema if not exists auth;
create extension if not exists pgcrypto    with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;

-- auth.users: only what the app's foreign keys need. The restore script fills
-- it with placeholder rows for every user id the backup references.
create table if not exists auth.users (
  id         uuid primary key,
  email      text,
  created_at timestamptz default now()
);

create or replace function auth.uid() returns uuid language sql stable as
  $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
create or replace function auth.role() returns text language sql stable as
  $f$ select nullif(current_setting('request.jwt.claim.role', true), '') $f$;
create or replace function auth.jwt() returns jsonb language sql stable as
  $f$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $f$;
create or replace function auth.email() returns text language sql stable as
  $f$ select auth.jwt() ->> 'email' $f$;

grant usage on schema auth, extensions to anon, authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;
