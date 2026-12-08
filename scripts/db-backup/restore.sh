#!/usr/bin/env bash
# Decrypt a Worship+ backup and restore it, then prove the restore matches.
#
#   BACKUP_PASSPHRASE=… scripts/db-backup/restore.sh <backup-dir> <target-db-url> [--plain-postgres]
#
#   <backup-dir>      folder holding db.dump.gz.gpg, auth.dump.gz.gpg,
#                     counts.tsv.gpg, MANIFEST.txt (the unzipped GitHub artifact)
#   <target-db-url>   an EMPTY database (no app tables, no users) to restore into
#   --plain-postgres  target is plain PostgreSQL 17 (local copy / CI check), not
#                     a Supabase project: installs stub-supabase.sql first and
#                     recreates auth.users / auth.identities from the backup.
#                     Without it the target is a Supabase project, whose auth
#                     tables exist already: only their rows are restored.
#
# Order — users first, so the app's foreign keys to auth.users(id) resolve:
#   1. auth.users + auth.identities   (rows; + table definitions on plain PG)
#   2. app schemas: definitions, then rows
#   3. check: every user id the app rows reference exists (0 orphans, or stop)
#   4. app indexes, constraints (incl. the FKs to auth.users), triggers, policies
#   5. the trigger on auth.users (on_auth_user_created), now that its function exists
#   6. re-count every table and object; compare with the counts recorded at
#      backup time (each must equal the before- OR after-dump value)
#
# Needs PostgreSQL 17 client tools and gpg. The plain dumps are never written
# to disk: each pass streams gpg → gunzip → pg_restore. Exit 0 only if all of it
# succeeds. SHOW_COUNTS=1 prints the per-table table (off by default because CI
# logs of this public repo are world-readable).
#
# Backups made before auth was added (no auth.dump.gz.gpg) still restore with
# --plain-postgres: the referenced user ids get placeholder rows instead.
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
has_auth=0; [[ -f "$dir/auth.dump.gz.gpg" ]] && has_auth=1

pgv="$(pg_restore --version)"
[[ "$pgv" =~ \)\ 17\. ]] || die "pg_restore must be version 17 (got: $pgv)"

# ── Integrity: the encrypted files are exactly what the backup wrote ────────
( cd "$dir" && sed -n 's/^  //p' MANIFEST.txt | grep -E '\.gpg$' | sha256sum --check --quiet ) \
  || die "sha256 mismatch — the artifact is corrupt or was altered"
if (( has_auth )); then
  grep -q ' auth.dump.gz.gpg$' "$dir/MANIFEST.txt" || die "auth.dump.gz.gpg is not listed in MANIFEST.txt"
fi
echo "sha256 OK"

export GNUPGHOME; GNUPGHOME="$(mktemp -d)"; chmod 700 "$GNUPGHOME"
work="$(mktemp -d)"
trap 'rm -rf "$GNUPGHOME" "$work"' EXIT

dec() {
  gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$dir/$1" 3<<<"$BACKUP_PASSPHRASE"
}
# Feed a decrypted dump to pg_restore. pg_restore may stop reading early
# (e.g. --list), so only ITS exit status counts; every stream is checked in
# full once up front with gzip -t.
from() {  # from <file.dump.gz.gpg> <pg_restore args…>
  local f="$1"; shift
  set +o pipefail; dec "$f" 2>/dev/null | gunzip 2>/dev/null | pg_restore "$@"
  local rc=${PIPESTATUS[2]}; set -o pipefail; return "$rc"
}

counts_file="$(dec counts.tsv.gpg)" || die "could not decrypt counts.tsv.gpg (wrong passphrase?)"
dec db.dump.gz.gpg | gzip -t || die "db.dump.gz.gpg does not decrypt to a complete gzip stream"
if (( has_auth )); then
  dec auth.dump.gz.gpg | gzip -t || die "auth.dump.gz.gpg does not decrypt to a complete gzip stream"
fi
echo "decrypt OK (full streams checked)"

schemas="$(sed -n 's/^schemas: *//p' "$dir/MANIFEST.txt")"
schemas_arr="{${schemas// /,}}"
echo "schemas in backup: $schemas$( (( has_auth )) && echo ' + auth.users, auth.identities')"

psqlt() { psql -X -q -v ON_ERROR_STOP=1 -d "$target" "$@"; }

# ── Target must be empty ─────────────────────────────────────────────────────
nonempty="$(psqlt -tA -c "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
                          where n.nspname = any ('$schemas_arr'::text[]) and c.relkind in ('r','p','v','m','S')")"
(( nonempty == 0 )) || die "target already has $nonempty tables/views/sequences in $schemas — restore into an empty database"
users_tbl="$(psqlt -tA -c "select to_regclass('auth.users') is not null")"
if [[ "$users_tbl" == t ]]; then
  (( plain )) && die "target already has an auth.users table — --plain-postgres needs an empty database"
  existing="$(psqlt -tA -c 'select count(*) from auth.users')"
  (( existing == 0 )) || die "target's auth.users is not empty — restore into a NEW project with no sign-ups yet"
elif (( ! plain )); then
  die "target has no auth.users — is it a Supabase project? (use --plain-postgres for plain PostgreSQL)"
fi

if (( plain )); then
  PGOPTIONS="-c client_min_messages=error" psqlt -f "$here/stub-supabase.sql" >/dev/null
  echo "stub Supabase objects installed (plain PostgreSQL target)"
fi

# ── 1. Users first ───────────────────────────────────────────────────────────
if (( has_auth )); then
  from auth.dump.gz.gpg --list > "$work/auth.list"
  # Triggers on auth.users call app functions that don't exist yet → step 5.
  grep -E '^[0-9]+; [0-9]+ [0-9]+ TRIGGER auth ' "$work/auth.list" > "$work/auth.triggers" || true
  grep -vE '^[0-9]+; [0-9]+ [0-9]+ TRIGGER auth ' "$work/auth.list" > "$work/auth.use"
  if (( plain )); then
    for sec in pre-data data post-data; do
      from auth.dump.gz.gpg --section="$sec" --use-list="$work/auth.use" \
           --no-owner --no-privileges --exit-on-error --dbname="$target"
    done
  else
    # Supabase already has the tables: rows only, users before identities.
    # One pass per table: a piped archive can only be read front to back.
    for t in users identities; do
      grep -E " TABLE DATA auth $t " "$work/auth.list" > "$work/auth.data.$t"
      from auth.dump.gz.gpg --data-only --use-list="$work/auth.data.$t" \
           --exit-on-error --dbname="$target"
    done
  fi
  echo "auth restored first (auth.users, auth.identities)"
else
  echo "::warning::this backup has no auth.dump.gz.gpg (made before users were backed up)"
  (( plain )) || die "a Supabase rebuild needs the users — use a backup that has auth.dump.gz.gpg"
  psqlt -c 'create table auth.users (id uuid primary key, email text, created_at timestamptz default now())' >/dev/null
fi

# ── 2. App schemas: definitions, then rows ───────────────────────────────────
# Drop "CREATE SCHEMA public" from the TOC (every database already has it).
from db.dump.gz.gpg --list > "$work/toc.list"
grep -vE '^[0-9]+; [0-9]+ [0-9]+ SCHEMA - public ' "$work/toc.list" > "$work/toc.use"

me="$(psqlt -tA -c 'select current_user')"
if (( ! plain )); then
  # Default privileges for other roles (e.g. supabase_admin) are platform
  # settings the new project already has — and only a superuser could set them.
  awk -v me="$me" '!($0 ~ / DEFAULT ACL / && $NF != me)' "$work/toc.use" > "$work/toc.tmp" && mv "$work/toc.tmp" "$work/toc.use"

  # A new Supabase project's default privileges grant anon/authenticated/
  # service_role on every new object in public. pg_dump records grants relative
  # to PostgreSQL's built-in defaults, so restored objects would silently pick
  # those up — undoing the anon lockdown. Clear the restoring role's default
  # privileges for the app schemas (the dump restores live's own at the end)
  # and globally (put back afterwards), so every object gets exactly live's grants.
  psqlt -tA -c "
    select format('alter default privileges for role %I grant %s on %s to %s;', '$me', a.privilege_type,
                  case d.defaclobjtype when 'r' then 'tables' when 'S' then 'sequences' when 'f' then 'functions'
                                       when 'T' then 'types' when 'n' then 'schemas' end,
                  case when a.grantee = 0 then 'public' else quote_ident(a.grantee::regrole::text) end)
    from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
    where d.defaclrole = '$me'::regrole and d.defaclnamespace = 0 and a.grantee <> d.defaclrole" > "$work/global_defaults.sql"
  psqlt -c "
    do \$d\$
    declare r record;
    begin
      for r in
        select d.defaclnamespace, d.defaclobjtype, a.grantee
        from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
        where d.defaclrole = '$me'::regrole and a.grantee <> d.defaclrole
          and (d.defaclnamespace = 0 or d.defaclnamespace::regnamespace::text = any ('$schemas_arr'::text[]))
      loop
        execute format('alter default privileges for role %I %s revoke all on %s from %s', '$me',
          case when r.defaclnamespace = 0 then '' else 'in schema ' || quote_ident(r.defaclnamespace::regnamespace::text) end,
          case r.defaclobjtype when 'r' then 'tables' when 'S' then 'sequences' when 'f' then 'functions'
                               when 'T' then 'types' when 'n' then 'schemas' end,
          case when r.grantee = 0 then 'public' else quote_ident(r.grantee::regrole::text) end);
      end loop;
    end \$d\$" >/dev/null
  echo "target's default privileges for $me set aside (restored objects get exactly live's grants)"
fi

restore() {  # restore one section of the app dump, stop at the first error
  from db.dump.gz.gpg --section="$1" --use-list="$work/toc.use" \
       --no-owner --exit-on-error --dbname="$target"
}

restore pre-data;  echo "app pre-data restored (tables, functions, types)"
restore data;      echo "app data restored"

# ── 3. Every user id the app rows reference must exist ──────────────────────
from db.dump.gz.gpg --section=post-data --use-list="$work/toc.use" --file=- \
  | perl -0ne 'while (/ALTER TABLE ONLY (\S+)\s+ADD CONSTRAINT \S+ FOREIGN KEY \((\w+)\) REFERENCES auth\.users\(id\)/g) { print "$1\t$2\n" }' \
  > "$work/auth_fks.tsv"
refs=""
while IFS=$'\t' read -r tbl col; do
  [[ -z "$refs" ]] || refs+=" union "
  refs+="select $col as id from $tbl where $col is not null"
done < "$work/auth_fks.tsv"
fk_count="$(wc -l < "$work/auth_fks.tsv")"

if (( fk_count > 0 )); then
  absent="from ($refs) r where not exists (select 1 from auth.users u where u.id = r.id)"
  if (( ! has_auth )); then
    psqlt -c "insert into auth.users (id) select distinct r.id $absent" >/dev/null
    echo "placeholder auth.users rows added for referenced ids (legacy backup)"
  fi
  missing="$(psqlt -tA -c "select count(distinct r.id) $absent")"
  (( missing == 0 )) || die "$missing user id(s) referenced by app rows are not in auth.users — not restoring the foreign keys"
  echo "orphaned user ids: 0 (all $fk_count foreign-key columns to auth.users resolve)"
fi

# ── 4. App indexes, constraints, triggers, policies ─────────────────────────
restore post-data; echo "app post-data restored (indexes, constraints, $fk_count FKs to auth.users, triggers, policies)"
if (( ! plain )) && [[ -s "$work/global_defaults.sql" ]]; then
  psqlt -f "$work/global_defaults.sql" >/dev/null
  echo "target's global default privileges for $me put back"
fi

# ── 5. Triggers on auth.users (e.g. on_auth_user_created) ───────────────────
if (( has_auth )) && [[ -s "$work/auth.triggers" ]]; then
  : > "$work/auth.trg.use"
  while read -r line; do
    name="$(awk '{print $7}' <<<"$line")"; tbl="$(awk '{print $6}' <<<"$line")"
    have="$(psqlt -tA -c "select count(*) from pg_trigger where tgrelid = to_regclass('auth.$tbl') and tgname = '$name'")"
    if (( have == 0 )); then echo "$line" >> "$work/auth.trg.use"; else echo "trigger auth.$tbl.$name already exists — kept"; fi
  done < "$work/auth.triggers"
  if [[ -s "$work/auth.trg.use" ]]; then
    from auth.dump.gz.gpg --use-list="$work/auth.trg.use" --no-owner --exit-on-error --dbname="$target"
  fi
  echo "auth.users trigger(s) restored: $(awk '{printf "%s%s", (NR>1?", ":""), $7}' "$work/auth.triggers")"
fi

# ── 6. Verify: counts must match what the backup recorded ──────────────────────
after="$(psql -X -q -v ON_ERROR_STOP=1 -d "$target" -tA -F $'\t' -v schemas="$schemas_arr" -f "$here/counts.sql"
         if (( has_auth )); then psql -X -q -v ON_ERROR_STOP=1 -d "$target" -tA -F $'\t' -f "$here/counts-auth.sql"; fi)"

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
      if (!(k in want) && k !~ /^table:/) continue   # not recorded by an older backup format
      if (k in got && k in want) { m = split(want[k], e, "/"); for (j = 1; j <= m; j++) if (e[j] == got[k]) ok = 1 }
      if (k ~ /^table:/) { tables++; rows += got[k] } else objs++
      if (show) printf "%-45s %12s %10s%s\n", k, (k in want ? want[k] : "-"), (k in got ? got[k] : "-"), (ok ? "" : "  <-- MISMATCH")
      if (!ok) bad = bad (nbad++ ? ", " : "") k
    }
    if (nbad) { print "RESTORE CHECK FAILED: " nbad " item(s) differ: " bad; exit 1 }
    printf "RESTORE CHECK PASSED: %d tables (%d rows in total) and %d object counts match the live database at backup time\n", tables, rows, objs
  }' "$work/recorded.tsv" "$work/restored.tsv"
