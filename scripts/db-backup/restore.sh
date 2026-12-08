#!/usr/bin/env bash
# Decrypt a Worship+ backup and restore it, then prove the restore matches.
#
#   BACKUP_PASSPHRASE=… scripts/db-backup/restore.sh <backup-dir> <target-db-url> [--plain-postgres]
#
#   <backup-dir>      folder holding db.dump.gz.gpg, counts.tsv.gpg, MANIFEST.txt
#                     (the unzipped GitHub artifact)
#   <target-db-url>   an EMPTY database to restore into
#   --plain-postgres  target is plain PostgreSQL 17 (local copy / CI check), not
#                     a Supabase project: first installs stub-supabase.sql, and
#                     adds placeholder auth.users rows (id only) for every user id
#                     the data references, so the foreign keys can be created.
#
# Needs PostgreSQL 17 client tools and gpg. The plain dump is never written to
# disk: each pass streams gpg → gunzip → pg_restore.
#
# Afterwards it re-counts every table and object and compares with the counts
# recorded at backup time (each must equal the before- OR after-dump value).
# Exit 0 only if everything matches. SHOW_COUNTS=1 prints the per-table table
# (off by default because CI logs of this public repo are world-readable).
set -euo pipefail

dir="${1:?usage: restore.sh <backup-dir> <target-db-url> [--plain-postgres]}"
target="${2:?usage: restore.sh <backup-dir> <target-db-url> [--plain-postgres]}"
plain=0; [[ "${3:-}" == "--plain-postgres" ]] && plain=1
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is not set}"
here="$(cd "$(dirname "$0")" && pwd)"

die() { echo "::error::$*" >&2; exit 1; }
for f in db.dump.gz.gpg counts.tsv.gpg MANIFEST.txt; do
  [[ -f "$dir/$f" ]] || die "$dir/$f is missing"
done

pgv="$(pg_restore --version)"
[[ "$pgv" =~ \)\ 17\. ]] || die "pg_restore must be version 17 (got: $pgv)"

# ── Integrity: the encrypted files are exactly what the backup wrote ────────
( cd "$dir" && sed -n 's/^  //p' MANIFEST.txt | grep -E '\.gpg$' | sha256sum --check --quiet ) \
  || die "sha256 mismatch — the artifact is corrupt or was altered"
echo "sha256 OK"

export GNUPGHOME; GNUPGHOME="$(mktemp -d)"; chmod 700 "$GNUPGHOME"
work="$(mktemp -d)"
trap 'rm -rf "$GNUPGHOME" "$work"' EXIT

dec() {
  gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$dir/$1" 3<<<"$BACKUP_PASSPHRASE"
}
dump() { dec db.dump.gz.gpg | gunzip; }
# Feed the decrypted dump to pg_restore. pg_restore may stop reading early
# (e.g. --list), so only ITS exit status counts; the full stream is checked
# once up front with gzip -t.
from_dump() { set +o pipefail; dump 2>/dev/null | pg_restore "$@"; local rc=${PIPESTATUS[1]}; set -o pipefail; return "$rc"; }

counts_file="$(dec counts.tsv.gpg)" || die "could not decrypt counts.tsv.gpg (wrong passphrase?)"
dec db.dump.gz.gpg | gzip -t || die "db.dump.gz.gpg does not decrypt to a complete gzip stream"
echo "decrypt OK (full stream checked)"

schemas="$(sed -n 's/^schemas: *//p' "$dir/MANIFEST.txt")"
schemas_arr="{${schemas// /,}}"
echo "schemas in backup: $schemas"

psqlt() { psql -X -q -v ON_ERROR_STOP=1 -d "$target" "$@"; }

# ── Target must be empty for the app schemas ─────────────────────────────────
nonempty="$(psqlt -tA -c "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
                          where n.nspname = any ('$schemas_arr'::text[]) and c.relkind in ('r','p','v','m','S')")"
(( nonempty == 0 )) || die "target already has $nonempty tables/views/sequences in $schemas — restore into an empty database"

if (( plain )); then
  PGOPTIONS="-c client_min_messages=error" psqlt -f "$here/stub-supabase.sql" >/dev/null
  echo "stub Supabase objects installed (plain PostgreSQL target)"
fi

# ── TOC: drop "CREATE SCHEMA public" (every database already has it) ─────────
from_dump --list > "$work/toc.list"
grep -vE '^[0-9]+; [0-9]+ [0-9]+ SCHEMA - public ' "$work/toc.list" > "$work/toc.use"

restore() {  # restore one section, stop at the first error
  from_dump --section="$1" --use-list="$work/toc.use" \
            --no-owner --exit-on-error --dbname="$target"
}

restore pre-data;  echo "pre-data restored (tables, functions, types)"
restore data;      echo "data restored"

# ── Foreign keys to auth.users (Supabase-managed, not in the backup) ────────
# Find them in the post-data DDL, then make sure every referenced id exists.
from_dump --section=post-data --use-list="$work/toc.use" --file=- \
  | perl -0ne 'while (/ALTER TABLE ONLY (\S+)\s+ADD CONSTRAINT \S+ FOREIGN KEY \((\w+)\) REFERENCES auth\.users\(id\)/g) { print "$1\t$2\n" }' \
  > "$work/auth_fks.tsv"
refs=""   # every user id the restored data points at
while IFS=$'\t' read -r tbl col; do
  [[ -z "$refs" ]] || refs+=" union "
  refs+="select $col as id from $tbl where $col is not null"
done < "$work/auth_fks.tsv"
fk_count="$(wc -l < "$work/auth_fks.tsv")"

if (( fk_count > 0 )); then
  absent="from ($refs) r where not exists (select 1 from auth.users u where u.id = r.id)"
  if (( plain )); then
    psqlt -c "insert into auth.users (id) select distinct r.id $absent" >/dev/null
    echo "placeholder auth.users rows: $(psqlt -tA -c 'select count(*) from auth.users')"
  fi
  missing="$(psqlt -tA -c "select count(*) $absent")"
  (( missing == 0 )) || die "$missing user id(s) referenced by the backup are not in auth.users of the target. \
On a new Supabase project the users must be restored first — see scripts/db-backup/README.md."
fi

restore post-data; echo "post-data restored (indexes, constraints, $fk_count FKs to auth.users, triggers, policies)"

# ── Verify: counts must match what the backup recorded ──────────────────────
psqlt -c 'analyze' >/dev/null
after="$(psql -X -q -v ON_ERROR_STOP=1 -d "$target" -tA -F $'\t' -v schemas="$schemas_arr" -f "$here/counts.sql")"

printf '%s\n' "$counts_file" > "$work/recorded.tsv"
printf '%s\n' "$after"       > "$work/restored.tsv"
awk -F'\t' -v show="${SHOW_COUNTS:-0}" '
  FNR == NR { if ($0 == "" || $0 ~ /^#/) next
              if (!($2 in seen)) { seen[$2]; ks[++n] = $2 }
              v = ($2 in want && want[$2] != $3) ? want[$2] "/" $3 : $3; want[$2] = v; next }
  $0 != ""  { got[$1] = $2; if (!($1 in seen)) { seen[$1]; ks[++n] = $1 } }
  END {
    if (show) printf "%-45s %12s %10s\n", "item", "backup", "restored"
    nbad = 0; tables = 0; objs = 0; rows = 0
    for (i = 1; i <= n; i++) {
      k = ks[i]; ok = 0
      if (k in got && k in want) { m = split(want[k], e, "/"); for (j = 1; j <= m; j++) if (e[j] == got[k]) ok = 1 }
      if (k ~ /^table:/) { tables++; rows += got[k] } else objs++
      if (show) printf "%-45s %12s %10s%s\n", k, (k in want ? want[k] : "-"), (k in got ? got[k] : "-"), (ok ? "" : "  <-- MISMATCH")
      if (!ok) bad = bad (nbad++ ? ", " : "") k
    }
    if (nbad) { print "RESTORE CHECK FAILED: " nbad " item(s) differ: " bad; exit 1 }
    printf "RESTORE CHECK PASSED: %d tables (%d rows in total) and %d object counts match the live database at backup time\n", tables, rows, objs
  }' "$work/recorded.tsv" "$work/restored.tsv"
