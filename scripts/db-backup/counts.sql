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
         format('select %L as k, count(*)::bigint as n from %I.%I',
                'table:' || n.nspname || '.' || c.relname, n.nspname, c.relname),
         ' union all ' order by n.nspname, c.relname), 'select null::text as k, null::bigint as n where false')
       || replace($q$
union all select 'objects:tables', count(*) from pg_class c
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
    and c.relkind in ('r','p') and not c.relispartition
    and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
union all select 'objects:views', count(*) from pg_class c
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
    and c.relkind in ('v','m')
    and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
union all select 'objects:sequences', count(*) from pg_class c
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
    and c.relkind = 'S'
    and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
union all select 'objects:indexes', count(*) from pg_class c
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
    and c.relkind in ('i','I')
    and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
union all select 'objects:functions', count(*) from pg_proc p
  where p.pronamespace = any (select oid from pg_namespace where nspname = any (@S@))
    and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
union all select 'objects:policies', count(*) from pg_policy pol join pg_class c on c.oid = pol.polrelid
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
union all select 'objects:triggers', count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
    and not t.tgisinternal
union all select 'objects:constraints', count(*) from pg_constraint k join pg_class c on c.oid = k.conrelid
  where c.relnamespace = any (select oid from pg_namespace where nspname = any (@S@))
union all select 'objects:rls_enabled_tables', count(*) from pg_class c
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
