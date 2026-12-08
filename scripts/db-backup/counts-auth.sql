-- Row counts of the two Supabase auth tables included in the backup
-- (auth.dump.gz.gpg). Same "<key>\t<count>" format as counts.sql.
set row_security = off;
select 'table:auth.identities' as k, count(*)::bigint as n from auth.identities
union all
select 'table:auth.users', count(*) from auth.users
order by 1;
