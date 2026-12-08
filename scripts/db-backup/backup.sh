#!/usr/bin/env bash
# Encrypted logical backup of the Worship+ database (app schemas only).
#
#   DATABASE_URL=… BACKUP_PASSPHRASE=… scripts/db-backup/backup.sh <out-dir>
#
# Must run with PostgreSQL 17 client tools (the workflow runs it inside the
# postgres:17 image). Writes three files to <out-dir>, and NOTHING unencrypted:
#
#   db.dump.gz.gpg     pg_dump custom format (-Fc, uncompressed) → gzip -9 → gpg
#                      symmetric AES-256. Streamed straight through a pipe, so the
#                      plain dump never touches disk.
#   auth.dump.gz.gpg   the same, for the Supabase-managed auth.users and
#                      auth.identities (ids, emails, password hashes, Google
#                      identities). Restored FIRST, data only, so the app's
#                      foreign keys to auth.users(id) resolve on a new project.
#                      The two tables' definitions ride along so a plain
#                      PostgreSQL restore (the CI check) can recreate them.
#                      Dumped AFTER the app schemas, so every user id the app
#                      data references already exists.
#   counts.tsv.gpg     exact row counts per table (app + the two auth tables) and
#                      object counts, taken right
#                      before and right after the dump (same encryption). The
#                      restore check compares against these.
#   MANIFEST.txt       plain text, no user data: time, versions, schemas, sha256s.
#
# Read-only against the live DB: pg_dump plus SELECT count(*) queries.
set -euo pipefail

out="${1:?usage: backup.sh <out-dir>}"
: "${DATABASE_URL:?DATABASE_URL is not set}"
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is not set}"
here="$(cd "$(dirname "$0")" && pwd)"
WANT_SCHEMAS=(public wp_private wp_audit)

die() { echo "::error::$*" >&2; exit 1; }

# ── Tool versions: pg_dump must be 17.x (server is Postgres 17) ─────────────
pgv="$(pg_dump --version)"
echo "client: $pgv"
[[ "$pgv" =~ \)\ 17\. ]] || die "pg_dump must be version 17 (got: $pgv)"

psqlq() { psql -X -q -v ON_ERROR_STOP=1 -d "$DATABASE_URL" "$@"; }

server_num="$(psqlq -tA -c 'show server_version_num')"
server_ver="$(psqlq -tA -c 'show server_version')"
echo "server: PostgreSQL $server_ver"
(( server_num >= 170000 && server_num < 180000 )) \
  || die "server is PostgreSQL $server_ver; this backup is pinned to pg_dump 17 — update the workflow image"

# ── Which of the wanted schemas exist (wp_audit appears with the lockdown) ──
present="$(psqlq -tA -c "select string_agg(nspname, ' ' order by nspname) from pg_namespace
                          where nspname = any ('{$(IFS=,; echo "${WANT_SCHEMAS[*]}")}'::text[])")"
read -r -a SCHEMAS <<<"$present"
[[ " ${SCHEMAS[*]} " == *" public "* ]] || die "schema public not found — wrong database?"
for s in "${WANT_SCHEMAS[@]}"; do
  [[ " ${SCHEMAS[*]} " == *" $s "* ]] || echo "::notice::schema $s does not exist yet — skipped"
done
schemas_arr="{$(IFS=,; echo "${SCHEMAS[*]}")}"
echo "schemas: ${SCHEMAS[*]}"

counts() {
  psqlq -tA -F $'\t' -v schemas="$schemas_arr" -f "$here/counts.sql"
  psqlq -tA -F $'\t' -f "$here/counts-auth.sql"
}

# ── gpg: throwaway keyring; passphrase passed on fd 3 (never in argv/env of gpg)
export GNUPGHOME; GNUPGHOME="$(mktemp -d)"; chmod 700 "$GNUPGHOME"
trap 'rm -rf "$GNUPGHOME"' EXIT
# --rfc4880: plain OpenPGP (CFB+MDC), so GnuPG 2.2 as well as 2.4 can decrypt it.
encrypt() {
  gpg --batch --quiet --yes --pinentry-mode loopback --passphrase-fd 3 \
      --symmetric --rfc4880 --cipher-algo AES256 --compress-algo none \
      --output "$1" 3<<<"$BACKUP_PASSPHRASE"
}

mkdir -p "$out"
started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

pre="$(counts)"

dump_args=(--format=custom --compress=0 --no-sync)
for s in "${SCHEMAS[@]}"; do dump_args+=(--schema="$s"); done
# pipefail makes a pg_dump failure fail the whole pipeline.
pg_dump "${dump_args[@]}" --dbname="$DATABASE_URL" | gzip -9 | encrypt "$out/db.dump.gz.gpg"

# auth.users + auth.identities — after the app dump (see header). Table data is
# what gets restored into Supabase; the table definitions are only used for a
# plain-PostgreSQL restore. Triggers on auth.users (on_auth_user_created) come
# along and are put back by restore.sh after the app schemas exist.
pg_dump --format=custom --compress=0 --no-sync \
        --table=auth.users --table=auth.identities \
        --dbname="$DATABASE_URL" | gzip -9 | encrypt "$out/auth.dump.gz.gpg"

post="$(counts)"
finished="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

{ printf '# counts before pg_dump (%s)\n' "$started"
  printf 'pre\t%s\n' "${pre//$'\n'/$'\npre\t'}"
  printf '# counts after pg_dump (%s)\n' "$finished"
  printf 'post\t%s\n' "${post//$'\n'/$'\npost\t'}"
} | encrypt "$out/counts.tsv.gpg"

tables="$(grep '^table:' <<<"$pre" | grep -vc '^table:auth\.' || true)"   # app tables only
moved="$(diff <(echo "$pre") <(echo "$post") | grep -c '^>' || true)"

# A backup that can't be decrypted is worthless: round-trip both files now.
# gzip -t reads the whole decrypted stream (catches truncation/corruption);
# pg_restore --list proves it is a readable pg_dump archive. --list stops after
# the table of contents, so only its own exit status counts there.
check_dump() {  # <file> <what must be in it>
  gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$out/$1" 3<<<"$BACKUP_PASSPHRASE" \
    | gzip -t || die "decrypt/gzip check of $1 failed"
  local toc
  toc="$(set +o pipefail
         gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$out/$1" 3<<<"$BACKUP_PASSPHRASE" 2>/dev/null \
           | gunzip 2>/dev/null | pg_restore --list)" || die "$1 is not a readable pg_dump archive"
  grep -qE "$2" <<<"$toc" || die "$1 is missing: $2"
}
check_dump db.dump.gz.gpg   ' TABLE DATA public '
check_dump auth.dump.gz.gpg ' TABLE DATA auth users '
check_dump auth.dump.gz.gpg ' TABLE DATA auth identities '
gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$out/counts.tsv.gpg" 3<<<"$BACKUP_PASSPHRASE" \
  >/dev/null || die "decrypt check of counts.tsv.gpg failed"

( cd "$out"
  { echo "Worship+ database backup"
    echo "started:   $started"
    echo "finished:  $finished"
    echo "server:    PostgreSQL $server_ver"
    echo "pg_dump:   $pgv"
    echo "schemas:   ${SCHEMAS[*]}"
    echo "tables:    $tables"
    echo "auth:      auth.users, auth.identities (auth.dump.gz.gpg — restore FIRST, data only)"
    echo "not included: other auth.* tables (sessions, refresh tokens, MFA), storage.*, extensions"
    echo "format:    pg_dump -Fc --compress=0 | gzip -9 | gpg --symmetric --rfc4880 AES256"
    echo "restore:   see scripts/db-backup/README.md"
    echo "sha256:"
    sha256sum db.dump.gz.gpg auth.dump.gz.gpg counts.tsv.gpg | sed 's/^/  /'
  } > MANIFEST.txt )

# Logs are public (public repo): print sizes and totals only, never row counts.
echo "backup written: app $(du -h "$out/db.dump.gz.gpg" | cut -f1) + auth $(du -h "$out/auth.dump.gz.gpg" | cut -f1) encrypted; $tables app tables (${SCHEMAS[*]}) + auth.users, auth.identities"
if (( moved > 0 )); then
  echo "::notice::$moved count line(s) changed while the dump ran (live writes); the restore check accepts either side"
fi
