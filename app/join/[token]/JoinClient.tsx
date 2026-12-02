"use client";
import { useEffect, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import OAuthButtons from "@/app/_components/OAuthButtons";
import EmailSignIn from "@/app/_components/EmailSignIn";
import { readToken, safeName, type InvitePreview } from "./invite";

// Module scope, not re-created per render (a fresh component identity each
// render remounts its subtree).
const Logo = () => (
  <div className="w-14 h-14 rounded-2xl bg-[#f3f0ff] flex items-center justify-center mx-auto mb-5">
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#6366f1" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>
      <path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>
    </svg>
  </div>
);

// Personalised greeting for a still-claimable slot (from invite_preview via the
// server wrapper). All values render as React text — never as HTML.
function InviteGreeting({ p }: { p: InvitePreview }) {
  return (
    <div data-invite-greeting>
      <h1 className="text-2xl font-bold mb-1 break-words">Hi {p.name} 👋</h1>
      <p className="text-sm text-slate-500 mb-3 break-words">
        {p.leaderName ? <>{p.leaderName} invited you</> : <>You&apos;ve been invited</>} to join the team as
      </p>
      {(p.roleLabel || p.instrumentLabel) && (
        <div className="flex flex-wrap items-center justify-center gap-2 mb-5">
          {p.roleLabel && (
            <span data-invite-role className="px-2.5 py-1 rounded-full bg-[#f3f0ff] text-[#6350ef] text-xs font-semibold">{p.roleLabel}</span>
          )}
          {p.instrumentLabel && (
            <span data-invite-instrument className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 text-xs font-medium">
              <span aria-hidden="true">{p.instrumentEmoji}</span> {p.instrumentLabel}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function InviteFooter({ p }: { p: InvitePreview }) {
  if (!p.teamName && !p.leaderName) return null;
  return (
    <p data-invite-footer className="text-xs text-slate-400 mt-4 break-words">
      {p.teamName}{p.teamName && p.leaderName && " · "}{p.leaderName && <>invited by {p.leaderName}</>}
    </p>
  );
}

export default function JoinClient({ preview = null }: { preview?: InvitePreview | null }) {
  const params = useParams();
  const searchParams = useSearchParams();
  // The real token (the segment may arrive percent-encoded, e.g. "+" as "%2B").
  const token = readToken(params.token as string);
  const slotId = searchParams.get("slot");
  const router = useRouter();
  const supabase = createClient();
  const [status, setStatus] = useState<"loading"|"signin"|"found"|"notfound"|"joined"|"already"|"error"|"incomplete">("loading");
  const [groupName, setGroupName] = useState("");
  const [slotName, setSlotName] = useState("");
  const [joining, setJoining] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  // Where every sign-in method returns to: this invite, so accepting it is the
  // first thing that happens after auth rather than a detour via /app.
  const joinCallbackUrl =
    `${typeof window !== "undefined" ? window.location.origin : ""}/auth/callback` +
    `?next=${encodeURIComponent(`/join/${encodeURIComponent(token)}${slotId ? `?slot=${slotId}` : ""}`)}`;

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        // Ask WHICH provider instead of firing straight at Google — an invitee on
        // an iPhone may only have an Apple ID. The sign-in card below carries the
        // same buttons as /login and returns here via ?next=.
        setStatus("signin");
        return;
      }
      const { data, error } = await supabase.rpc("lookup_invite", { p_token: token, p_slot: slotId });
      if (error) { setErrorMsg(error.message); setStatus("error"); return; }
      const row = Array.isArray(data) ? data[0] : data;
      if (!row || !row.group_id) { setStatus("notfound"); return; }
      // Never show an email-like team or slot name on the invite (see safeName).
      setGroupName(safeName(row.group_name, 200) ?? "the team");
      setSlotName(safeName(row.slot_display_name, 200) ?? "");
      if (row.is_member) { setStatus("already"); return; }
      if (slotId && (row.slot_user_id || row.slot_status === "joined")) { setStatus("already"); return; }
      // No slot param: only allow joining the group directly if the leader
      // hasn't set up any pending slots. Otherwise the invitee should be
      // using their personal slot link so they land in the right row.
      if (!slotId && row.has_pending_slots) { setStatus("incomplete"); return; }
      setStatus("found");
    })();
  }, [token, slotId, supabase, router]);

  const handleJoin = async () => {
    setJoining(true);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { router.replace("/login"); return; }
    const { error } = await supabase.rpc("accept_invite", { p_token: token, p_slot: slotId });
    if (error) { setErrorMsg(error.message); setStatus("error"); setJoining(false); return; }
    setStatus("joined");
    setTimeout(() => router.replace("/app"), 1500);
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4 pt-[calc(1rem+env(safe-area-inset-top,0px))] pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
      <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden">
        {status==="loading" && <div className="p-8 text-center"><Logo /><h1 className="text-xl font-bold mb-2">Loading…</h1><div className="w-6 h-6 rounded-full border-2 border-[#735fee] border-t-transparent animate-spin mx-auto mt-4" /></div>}
        {status==="signin" && (
          <div className="p-8 text-center">
            <Logo />
            {preview ? (
              <>
                <InviteGreeting p={preview} />
                <h2 className="text-base font-semibold mb-1">Sign in to join</h2>
              </>
            ) : (
              <h1 className="text-xl font-bold mb-1">Sign in to join</h1>
            )}
            <p className="text-sm text-slate-500 mb-6">You&apos;ll come straight back to this invite.</p>
            <div className="space-y-3 text-left">
              <OAuthButtons
                redirectTo={joinCallbackUrl}
                onError={(m) => { if (m) { setErrorMsg(m); setStatus("error"); } }}
              />
              {/* An invitee is whoever the leader emailed — they may have no
                  Google or Apple account at all, so the universal option has to
                  be here too. The link returns to THIS invite, not to /app. */}
              <div className="relative py-1">
                <div className="absolute inset-0 flex items-center"><div className="w-full h-px bg-slate-200" /></div>
                <div className="relative flex justify-center">
                  <span className="px-2 bg-white text-[11px] text-slate-500 uppercase tracking-wider">or</span>
                </div>
              </div>
              <EmailSignIn redirectTo={joinCallbackUrl} />
            </div>
            {preview && <InviteFooter p={preview} />}
          </div>
        )}
        {status==="notfound" && <div className="p-8 text-center"><Logo /><h1 className="text-xl font-bold mb-2">Link not found</h1><p className="text-sm text-slate-500 mb-6">This invite link is invalid or has expired.</p><button onClick={() => router.replace("/app")} className="w-full h-10 rounded-xl bg-[#735fee] text-white text-sm font-semibold">Go to Worship+</button></div>}
        {status==="found" && preview && (
          <div className="p-8 text-center">
            <Logo />
            <InviteGreeting p={preview} />
            <button onClick={handleJoin} disabled={joining} className="w-full h-10 rounded-xl bg-[#735fee] text-white text-sm font-semibold hover:bg-[#6650e6] disabled:opacity-60 mb-3">{joining?"Joining…":"Join the team →"}</button>
            <button onClick={() => router.replace("/app")} className="w-full text-sm text-slate-500 hover:text-slate-600">Cancel</button>
            <InviteFooter p={preview} />
          </div>
        )}
        {status==="found" && !preview && (
          <div className="p-8 text-center">
            <Logo />
            <h1 className="text-xl font-bold mb-1">Join {groupName}</h1>
            {slotName && <p className="text-sm text-slate-500 mb-1">You&apos;ve been invited as <strong>{slotName}</strong></p>}
            <p className="text-sm text-slate-500 mb-6">Worship+ Team</p>
            <button onClick={handleJoin} disabled={joining} className="w-full h-10 rounded-xl bg-[#735fee] text-white text-sm font-semibold hover:bg-[#6650e6] disabled:opacity-60 mb-3">{joining?"Joining…":"Join Team"}</button>
            <button onClick={() => router.replace("/app")} className="w-full text-sm text-slate-500 hover:text-slate-600">Cancel</button>
          </div>
        )}
        {status==="already" && <div className="p-8 text-center"><Logo /><h1 className="text-xl font-bold mb-2">Already joined</h1><p className="text-sm text-slate-500 mb-6">You&apos;re already in {groupName}.</p><button onClick={() => router.replace("/app")} className="w-full h-10 rounded-xl bg-[#735fee] text-white text-sm font-semibold">Open Worship+</button></div>}
        {status==="incomplete" && <div className="p-8 text-center"><Logo /><h1 className="text-xl font-bold mb-2">Invite link incomplete</h1><p className="text-sm text-slate-500 mb-6">Your invite link is incomplete. Ask your team leader to send you a personal invite link.</p><button onClick={() => router.replace("/app")} className="w-full h-10 rounded-xl bg-[#735fee] text-white text-sm font-semibold">Open Worship+</button></div>}
        {status==="joined" && <div className="p-8 text-center"><div className="w-10 h-10 rounded-full bg-emerald-50 flex items-center justify-center mx-auto mb-4"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#10b981" strokeWidth="2.5" strokeLinecap="round"><polyline points="20 6 9 17 4 12"/></svg></div><h1 className="text-xl font-bold mb-2">You&apos;ve joined!</h1><p className="text-sm text-slate-500">Welcome to {groupName}. Redirecting…</p></div>}
        {status==="error" && <div className="p-8 text-center"><Logo /><h1 className="text-xl font-bold mb-2">Something went wrong</h1><p className="text-sm text-slate-500 mb-6">{errorMsg || "Could not join. Try the link again."}</p><button onClick={() => router.replace("/app")} className="w-full h-10 rounded-xl bg-[#735fee] text-white text-sm font-semibold">Go to Worship+</button></div>}
        <p className="text-xs text-slate-300 text-center pb-4">Worship+</p>
      </div>
    </div>
  );
}
