-- ============================================================
-- URL-safe team invite tokens.
--
-- groups.invite_token was encode(gen_random_bytes(9), 'base64'): 12 chars
-- from A-Z a-z 0-9 + /. About a third of tokens contain "+" or "/", which
-- break /join/<token> links ("+" arrives percent-encoded, "/" splits the
-- path). From now on tokens are base64url — the same 9 random bytes (72
-- bits), the same 12-char length, with "+" -> "-" and "/" -> "_" (9 bytes
-- never produce "=" padding).
--
-- 1. New teams: the column default generates URL-safe tokens.
-- 2. Existing teams: ONLY tokens containing "+", "/" or "=" are replaced with
--    a fresh URL-safe token. Tokens that are already URL-safe are untouched,
--    so their links keep working. A replaced token invalidates that team's
--    previously sent invite links — its leader must re-copy and re-send them
--    (pending slots are untouched; only the link changes).
--
-- No other change: accept_invite, lookup_invite, invite_preview and the
-- group_members guard trigger are untouched. Re-runnable.
-- ============================================================

alter table public.groups
  alter column invite_token
  set default translate(encode(gen_random_bytes(9), 'base64'), '+/', '-_');

update public.groups
   set invite_token = translate(encode(gen_random_bytes(9), 'base64'), '+/', '-_')
 where invite_token ~ '[+/=]';
