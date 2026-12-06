// Multi-team setlist sharing (migration 20261206120000_setlist_teams.sql).
//
// A setlist can be linked to several teams through public.setlist_teams.
// folders.group_id is kept as the "primary" team (the server keeps it in sync),
// so before the migration — or on an older cached copy — a setlist simply has
// the one team in groupId. Everything that asks "which teams see this setlist?"
// goes through here so both shapes give the same answer.
export function folderTeamIds(f: { groupId?: string | null; teamIds?: string[] } | null | undefined): string[] {
  if (!f) return [];
  if (f.teamIds && f.teamIds.length) return f.teamIds;
  return f.groupId ? [f.groupId] : [];
}
