-- ============================================================
-- invite_preview(p_token, p_slot) — read-only data for a personalised
-- invite: the /join page and its link preview (Open Graph).
--
-- Callable by anon so the server-rendered link preview (WhatsApp / iMessage
-- fetch it signed out) and a signed-out invitee can see who the invite is
-- for. It returns ONE row only while the slot is still claimable — the slot
-- belongs to the team with that invite token, status 'pending', no user yet.
-- A wrong token, wrong slot, slot of another team, or claimed slot returns
-- NO rows. Never returns email or user_id, and modifies nothing.
--
-- "Invited by" is the team Owner (role 'leader'); slots don't record which
-- manager created them. A name that looks like an email address is withheld
-- (returned as null) so a preview never exposes one.
--
-- Additive: no table or column changes; accept_invite, lookup_invite, the
-- invite token and the group_members guard trigger are untouched.
-- ============================================================

create or replace function public.invite_preview(p_token text, p_slot uuid)
returns table (
  display_name       text,
  role               text,
  instrument         text,
  instrument_detail  text,
  group_name         text,
  leader_name        text
)
language sql
security definer
stable
set search_path = public
as $$
  select
    case when gm.display_name ~ '@' then null else nullif(btrim(gm.display_name), '') end,
    gm.role,
    gm.instrument,
    nullif(btrim(gm.instrument_detail), ''),
    g.name,
    (
      select case when n ~ '@' then null else n end
      from (
        select coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(lm.display_name), '')) as n
        from public.group_members lm
        left join public.profiles p on p.id = lm.user_id
        where lm.group_id = g.id and lm.role = 'leader' and lm.user_id is not null
        order by lm.id
        limit 1
      ) l
    )
  from public.groups g
  join public.group_members gm on gm.group_id = g.id
  where p_token is not null
    and p_slot  is not null
    and g.invite_token = p_token
    and gm.id          = p_slot
    and gm.status      = 'pending'
    and gm.user_id     is null
  limit 1;
$$;

revoke all on function public.invite_preview(text, uuid) from public;
grant execute on function public.invite_preview(text, uuid) to anon, authenticated;
