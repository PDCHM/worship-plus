# Database backups: how they work and how to restore

Supabase's Free plan has no managed backups, so `.github/workflows/db-backup.yml`
makes our own every night and keeps them on GitHub, off Supabase.

| | |
|---|---|
| **When** | Daily at 19:17 UTC (03:17 Singapore). It can also be run on demand: Actions → *Database backup* → *Run workflow*. |
| **What** | The app's own schemas: `public`, `wp_private`, `wp_audit`. This covers all tables, rows, functions, policies, triggers and grants. |
| **Not included** | Schemas that Supabase manages: `auth` (users, logins, sessions), `storage`, `realtime`, `extensions`. See [Users / auth](#users--auth). |
| **Where** | A GitHub Actions artifact named `worship-plus-db-YYYY-MM-DD-HHMM`, kept for **30 days**. |
| **Format** | `pg_dump -Fc` (PostgreSQL 17) → gzip → gpg symmetric encryption (AES-256). |
| **Proof** | Every run's *verify* job downloads the artifact, decrypts it, restores it into an empty PostgreSQL 17, and checks every table's row count against the live database. A green run is a backup that has been shown to restore. |

An artifact unzips to a folder holding three files:

```
db.dump.gz.gpg   the encrypted database dump
counts.tsv.gpg   encrypted row counts at backup time (used by the restore check)
MANIFEST.txt     plain text: date, versions, schemas, sha256 checksums (no data)
```

> **The passphrase is everything.** The backups can only be decrypted with the
> `DB_BACKUP_PASSPHRASE` secret, and GitHub never shows a secret again after it's
> saved. Keep a copy in a password manager. Without it, every backup is useless.

The repository is public, so anyone signed in to GitHub can download the
artifacts. That's why the files are encrypted. Never upload or commit a
decrypted dump anywhere.

---

## What you need

- **Docker.** The commands below use the official `postgres:17` image, which
  includes PostgreSQL 17 tools and gpg, so nothing else needs installing.
  Without Docker, you need PostgreSQL 17 client tools (`pg_restore` 17; an older
  version can't read the dump), plus `gpg`, `gzip` and `awk`.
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

# Decrypt + restore + verify counts (prints PASSED/FAILED at the end)
docker run --rm --network host -v "$PWD":/repo -v ~/wp-restore:/data -w /repo \
  -e BACKUP_PASSPHRASE -e SHOW_COUNTS=1 postgres:17 \
  bash scripts/db-backup/restore.sh /data/backup \
       "postgresql://postgres:restore@127.0.0.1:5433/postgres" --plain-postgres
```

On a Mac, replace `--network host` and `127.0.0.1` with
`host.docker.internal`.

`--plain-postgres` installs a small stand-in for Supabase's own objects (roles,
`auth.uid()`, an `auth.users` table holding only the ids the data refers to),
so the app schemas restore on plain Postgres.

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
   possible. Copy its **Session pooler** connection string (see
   [Connection string](#connection-string)).
2. **Restore the users first.** The backup doesn't contain them; see
   [Users / auth](#users--auth). The restore stops with a clear error if
   referenced users are missing.
3. **Restore the app schemas.** Same command as 2a, but point it at the new
   project and **leave out `--plain-postgres`**:
   ```bash
   docker run --rm -v "$PWD":/repo -v ~/wp-restore:/data -w /repo \
     -e BACKUP_PASSPHRASE -e PGSSLMODE=require postgres:17 \
     bash scripts/db-backup/restore.sh /data/backup "<new session pooler URL>"
   ```
4. **Recreate the trigger that lives in the `auth` schema** (not part of the
   backup). Run this in the SQL editor:
   ```sql
   create trigger on_auth_user_created
     after insert on auth.users
     for each row execute function public.handle_new_user();
   ```
5. **Point everything at the new project:**
   - Vercel env vars `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`
     and `SUPABASE_SERVICE_ROLE_KEY`, then redeploy;
   - the GitHub secrets `SUPABASE_URL` and `SUPABASE_ANON_KEY` (keep-alive) and
     `SUPABASE_DB_URL` (this backup);
   - Auth settings: Site URL, Redirect URLs, Google provider;
   - leaked-password protection.
6. Run **Database backup** by hand once and check that it goes green.

## Decrypting by hand (no scripts)

```bash
gpg --decrypt backup/db.dump.gz.gpg | gunzip > db.dump      # asks for the passphrase
pg_restore --list db.dump | less                            # needs pg_restore 17
```

`db.dump` is then **unencrypted user data**. Keep it off shared drives and
delete it when you're done.

## Users / auth

`auth.users` (emails, password hashes, Google identities) belongs to Supabase
and isn't in this backup. Ten app tables (`songs`, `folders`, `profiles`,
`group_members`, …) point at `auth.users(id)`:

- **Recovering rows into the live project (2a):** not a problem, because the
  users are still there.
- **Rebuilding after losing the project (2b):** the restored data belongs to
  user ids that don't exist in the new project. Without the old `auth.users`
  rows, people would have to sign up again and get new ids, and their songs,
  setlists and teams would be orphaned.

Covering 2b would mean also backing up `auth.users` and `auth.identities` as a
data-only dump (another encrypted file in the same artifact), restored before
the app schemas. That backup would contain password hashes, which is more
sensitive, so it hasn't been enabled.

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
