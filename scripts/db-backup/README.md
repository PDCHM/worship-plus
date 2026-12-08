# Database backups: how they work and how to restore

Supabase's Free plan has no managed backups, so `.github/workflows/db-backup.yml`
makes our own every night and keeps them on GitHub, off Supabase.

| | |
|---|---|
| **When** | Daily at 19:17 UTC (03:17 Singapore). It can also be run on demand: Actions → *Database backup* → *Run workflow*. |
| **What** | The app's own schemas, `public`, `wp_private` and `wp_audit`: every table, row, function, policy, trigger and grant. Also **the users**: `auth.users` and `auth.identities` (emails, password hashes, Google sign-ins). |
| **Not included** | Supabase's other `auth` tables (sessions, refresh tokens, MFA; after a rebuild everyone simply signs in again), plus `storage`, `realtime` and `extensions`. |
| **Where** | A GitHub Actions artifact named `worship-plus-db-YYYY-MM-DD-HHMM`, kept for **30 days**. |
| **Format** | `pg_dump -Fc` (PostgreSQL 17) → gzip → gpg symmetric encryption (AES-256). |
| **Proof** | Every run's *verify* job downloads the artifact and decrypts it. It restores the backup, users first, into an empty PostgreSQL 17. It requires zero orphaned user ids. It checks every table's row count, the object counts, and a fingerprint of every grant against the live database. A green run is a backup that has been shown to restore. |

An artifact unzips to a folder holding four files:

```
auth.dump.gz.gpg   encrypted users: auth.users + auth.identities   (restored FIRST)
db.dump.gz.gpg     encrypted app schemas: public, wp_private, wp_audit
counts.tsv.gpg     encrypted counts at backup time (used by the restore check)
MANIFEST.txt       plain text: date, versions, schemas, sha256 checksums (no data)
```

> **The passphrase is everything.** The backups can only be decrypted with the
> `DB_BACKUP_PASSPHRASE` secret, and GitHub never shows a secret again after it's
> saved. Keep a copy in a password manager. Without it, every backup is useless.

The repository is public, so anyone signed in to GitHub can download the
artifacts. That's why the files are encrypted: they contain emails and password
hashes. Never upload or commit a decrypted dump anywhere.

---

## What you need

- **Docker.** The commands below use the official `postgres:17` image, which
  includes PostgreSQL 17 tools and gpg, so nothing else needs installing.
  Without Docker, you need PostgreSQL 17 client tools (`pg_restore` 17; an older
  version can't read the dumps), plus `gpg`, `gzip`, `awk` and `perl`.
- **The passphrase** from the password manager.
- **This repository** checked out, for the scripts in `scripts/db-backup/`.

## 1. Download a backup

GitHub → **Actions** → **Database backup** → pick a run with a green tick →
**Artifacts** → `worship-plus-db-…` → download, then unzip:

```bash
mkdir -p ~/wp-restore && cd ~/wp-restore
unzip ~/Downloads/worship-plus-db-2026-12-09-1917.zip -d backup
cat backup/MANIFEST.txt          # date, schemas, checksums
```

## 2a. Restore to a local copy (to look at data or recover rows)

This is the usual case, for example when songs were deleted by mistake. The
live project is untouched.

```bash
cd /path/to/worship-plus                       # the repo checkout
read -rs BACKUP_PASSPHRASE && export BACKUP_PASSPHRASE   # paste passphrase, Enter

# An empty, throwaway PostgreSQL 17 on localhost:5433
docker run -d --name wp-restore -e POSTGRES_PASSWORD=restore -p 5433:5432 postgres:17
sleep 5

# Decrypt + restore (users first) + verify (prints PASSED/FAILED at the end)
docker run --rm --network host -v "$PWD":/repo -v ~/wp-restore:/data -w /repo \
  -e BACKUP_PASSPHRASE -e SHOW_COUNTS=1 postgres:17 \
  bash scripts/db-backup/restore.sh /data/backup \
       "postgresql://postgres:restore@127.0.0.1:5433/postgres" --plain-postgres
```

On a Mac, replace `--network host` and `127.0.0.1` with
`host.docker.internal`.

`--plain-postgres` installs a small stand-in for Supabase's own objects (roles,
`auth.uid()`), then recreates `auth.users` and `auth.identities` from the
backup.

Then look around with `psql "postgresql://postgres:restore@127.0.0.1:5433/postgres"`.
To put rows back into the live project, copy them out as SQL inserts and run
them in the Supabase SQL editor. For example, to bring back one song together
with its sections, lines and chords:

```bash
docker exec wp-restore pg_dump -U postgres --data-only --inserts \
  -t public.songs -t public.sections -t public.lines -t public.chords postgres > rows.sql
# edit rows.sql down to just the rows you need, review it, then run it in the SQL editor
```

Delete everything when you're done:

```bash
docker rm -f wp-restore
rm -f rows.sql
```

## 2b. Rebuild into a new Supabase project (the original is lost)

1. **Create a new Supabase project on PostgreSQL 17**, in the same region if
   possible.
   - **Don't let anyone sign up yet.** The restore refuses a project whose
     `auth.users` isn't empty, because sign-ups would clash with the restored
     users.
   - Copy its **Session pooler** connection string (see
     [Connection string](#connection-string)).
2. **Restore.** Use the same command as 2a, but point it at the new project and
   **leave out `--plain-postgres`**:
   ```bash
   docker run --rm -v "$PWD":/repo -v ~/wp-restore:/data -w /repo \
     -e BACKUP_PASSPHRASE -e PGSSLMODE=require postgres:17 \
     bash scripts/db-backup/restore.sh /data/backup "<new session pooler URL>"
   ```
   The script does everything in the right order, stopping at the first
   problem:
   1. **Users first.** It restores the rows of `auth.users` and
      `auth.identities` into the project's own (empty) auth tables. Everyone
      keeps their id, email, password and Google sign-in.
   2. **App definitions and data**, from `public`, `wp_private` and `wp_audit`.
   3. **Orphan check.** Every user id that app rows point at must exist. It
      stops if even one is missing.
   4. **App indexes and policies:** indexes, constraints (including the 10
      foreign keys to `auth.users`), triggers, policies and grants.
   5. **The `on_auth_user_created` trigger** on `auth.users`, which creates a
      profile for each new sign-up.
   6. **The check:** counts and the grant fingerprint must match the backup.

   A new project grants `anon` on every new object by default. The script sets
   those defaults aside during the restore so that permissions come back
   exactly as they were on live, with the anon lockdown intact.
3. **Point everything at the new project:**
   - Vercel env vars `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`
     and `SUPABASE_SERVICE_ROLE_KEY`, then redeploy;
   - the GitHub secrets `SUPABASE_URL` and `SUPABASE_ANON_KEY` (keep-alive) and
     `SUPABASE_DB_URL` (this backup);
   - Auth settings: Site URL, Redirect URLs, the Google provider (same Google
     client id and secret);
   - leaked-password protection.
4. Run **Database backup** by hand once and check that it goes green.

Users are signed out by the move, since sessions aren't backed up. They sign
in again with the same password or Google account and find all their data.

## Decrypting by hand (no scripts)

```bash
gpg --decrypt backup/auth.dump.gz.gpg | gunzip > auth.dump  # asks for the passphrase
gpg --decrypt backup/db.dump.gz.gpg   | gunzip > db.dump
pg_restore --list db.dump | less                            # needs pg_restore 17
```

To restore by hand, the order matters:
1. `auth.dump` first, using `--data-only` on Supabase. Restore `auth.users`
   before `auth.identities`.
2. Then `db.dump`, leaving out its `CREATE SCHEMA public` line.
3. Then the `TRIGGER` entries from `auth.dump`.

`restore.sh` does exactly this. Both `.dump` files are **unencrypted user data,
including password hashes**. Keep them off shared drives and delete them when
you're done.

## Connection string

Supabase dashboard → the project → **Connect** (top bar), or **Project
Settings → Database → Connection string** → **Session pooler**. It looks like:

```
postgresql://postgres.<project-ref>:<db-password>@aws-0-<region>.pooler.supabase.com:5432/postgres
```

- **Use the Session pooler, port 5432.**
  - Not *Direct connection* (`db.<ref>.supabase.co`): it's IPv6-only, and
    GitHub's runners are IPv4-only.
  - Not *Transaction pooler* (port 6543): `pg_dump` can't work through it.
- Put the database password into the string where it says `[YOUR-PASSWORD]`.
  Percent-encode any special characters (`@` → `%40`, `#` → `%23`,
  `/` → `%2F`, `:` → `%3A`, `?` → `%3F`).
- The password is under **Project Settings → Database → Reset database
  password** if nobody has it. Resetting it breaks nothing in the app, which
  uses API keys rather than the database password.

## Things to know

- **GitHub turns off scheduled workflows in public repos after 60 days with no
  commits** and emails a warning first. If that happens, re-enable it under
  Actions → *Database backup* → *Enable workflow*. The keep-alive job is
  affected in the same way.
- **A failed run emails whoever last changed the workflow's schedule.**
- **Retention is 30 days.** For a longer-lived copy, for example before a risky
  migration, download that day's artifact and store it somewhere safe. It stays
  encrypted.
- **If Supabase moves the project to PostgreSQL 18,** the backup fails loudly,
  because it is pinned to `pg_dump` 17. Change `postgres:17` to `postgres:18` in
  the workflow and in the commands above.
- **Realtime publication membership isn't in the backup.** The app doesn't use
  Supabase Realtime. If it ever does, re-tick the tables under Database →
  Publications after a rebuild.
- **The users are dumped right after the app data.** Anyone who signs up in
  between is still included. Someone deleted in that second would leave
  orphaned rows, and the restore's orphan check would catch it. If that ever
  happens, use the previous day's backup.
