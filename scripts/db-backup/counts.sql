-- Row and object counts for the backed-up schemas. Used three ways:
--   • before and after pg_dump on the live DB (read-only: SELECTs only), and
--   • on a restored copy, to prove the restore matches.
-- Output: one "<key>\t<count>" line per item, sorted by key.
--   table:<schema>.<table>   exact row count (count(*), not an estimate)
--   objects:<kind>           number of functions / policies / triggers / …
-- Objects that belong to an extension are excluded (pg_dump -n does not dump
-- them). Run with: psql -X -tA -F $'\t' -v schemas='{public,wp_private,wp_audit}'
--
-- row_security = off: if the role could NOT bypass RLS this errors instead of
-- silently under-counting (pg_dump does the same).
set row_security = off;

select coalesce(string_agg(
         format('select %L as k, count(*)::text as n from %I.%I',
                'table:' || n.nspname || '.' || c.relname, n.nspname, c.relname),
         ' union all ' order by n.nspname, c.relname), 'select null::text as k, null::text as n where false')
       || replace($q$
union all select 'objects:tables', count(*)::text from pg_class c
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
    and c.relkind in ('r','p') and not c.relispartition
    and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
union all select 'objects:views', count(*)::text from pg_class c
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
    and c.relkind in ('v','m')
    and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
union all select 'objects:sequences', count(*)::text from pg_class c
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
    and c.relkind = 'S'
    and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
union all select 'objects:indexes', count(*)::text from pg_class c
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
    and c.relkind in ('i','I')
    and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
union all select 'objects:functions', count(*)::text from pg_proc p
  where p.pronamespace = any (select oid from pg_namespace where nspname = any (@S@))
    and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
union all select 'objects:policies', count(*)::text from pg_policy pol join pg_class c on c.oid = pol.polrelid
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
union all select 'objects:triggers', count(*)::text from pg_trigger t join pg_class c on c.oid = t.tgrelid
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
    and not t.tgisinternal
union all select 'objects:constraints', count(*)::text from pg_constraint k join pg_class c on c.oid = k.conrelid
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
union all select 'objects:grants_md5', md5(coalesce(string_agg(g, ',' order by g), '')) from (
  -- Fingerprint of every grant on the app's tables, views, sequences and
  -- functions (who may do what), ignoring the owner's own implicit rights so a
  -- different owning role doesn't count as a difference.
  select format('%I.%I|%s|%s', n.nspname, c.relname,
                case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end, a.privilege_type) as g
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  cross join lateral aclexplode(coalesce(c.relacl, acldefault(case when c.relkind = 'S' then 's'::"char" else 'r'::"char" end, c.relowner))) a
  where n.nspname = any (@S@) and c.relkind in ('r','p','v','m','S') and a.grantee <> c.relowner
    and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
  union all
  select format('%I.%I(%s)|%s|%s', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid),
                case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end, a.privilege_type)
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  cross join lateral aclexplode(coalesce(p.proacl, acldefault('f'::"char", p.proowner))) a
  where n.nspname = any (@S@) and a.grantee <> p.proowner
    and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
) grants
union all select 'objects:rls_enabled_tables', count(*)::text from pg_class c
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
    and c.relkind in ('r','p') and c.relrowsecurity
order by 1
$q$, '@S@', quote_literal(:'schemas') || '::text[]')
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = any (:'schemas'::text[])
  and c.relkind in ('r','p') and not c.relispartition
  and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
\gexec
