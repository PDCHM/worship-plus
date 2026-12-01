// /join/[token] — thin server wrapper around the client join page.
//
// It reads the invite's slot (?slot=) through the read-only invite_preview RPC
// so the page and the link preview (Open Graph, fetched signed-out by
// WhatsApp / iMessage) can greet the invitee by name. The join itself is
// unchanged: JoinClient still runs lookup_invite / accept_invite as before.
//
// Graceful fallback: no slot, a claimed or unknown slot, a slot without a
// name, any RPC error — including the function not existing yet because the
// migration hasn't been applied — all give preview = null, i.e. the generic
// Worship+ metadata from the root layout and the generic join page.
import type { Metadata } from "next";
import { cache } from "react";
import { createClient } from "@supabase/supabase-js";
import JoinClient from "./JoinClient";
import { inviteOgText, toPreview, type InvitePreview } from "./invite";

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readSlot(sp: { [key: string]: string | string[] | undefined }): string | null {
  const v = sp.slot;
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" && UUID.test(s) ? s : null;
}

// Next hands this segment to generateMetadata decoded but to the page still
// percent-encoded ("+" arrives as "%2B"). Tokens are base64 (A-Z a-z 0-9 + / =)
// and never contain "%", so decoding once gives both the same, real token.
function readToken(raw: string): string {
  try { return decodeURIComponent(raw); } catch { return raw; }
}

// Shared by generateMetadata and the page in the same request.
const getPreview = cache(async (token: string, slot: string | null): Promise<InvitePreview | null> => {
  if (!slot || !token || token.length > 128) return null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  try {
    // Anon, no session: the preview must look the same to a crawler as to anyone.
    const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const { data, error } = await sb
      .rpc("invite_preview", { p_token: token, p_slot: slot })
      .abortSignal(AbortSignal.timeout(3000));
    if (error) return null;
    const row = Array.isArray(data) ? data[0] : data;
    return toPreview(row);
  } catch {
    return null;
  }
});

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const preview = await getPreview(readToken(token), readSlot(sp));
  if (!preview) return {}; // generic Worship+ title / description / image from the root layout
  const { title, description } = inviteOgText(preview);
  const image = { url: "/og-image.png", width: 1200, height: 630, alt: "Worship+ — chord charts & setlists for your whole worship team" };
  return {
    title: { absolute: title },
    description,
    // A personal invite names a person — keep it out of search indexes.
    robots: { index: false, follow: false },
    openGraph: { title, description, siteName: "Worship+ life", type: "website", images: [image] },
    twitter: { card: "summary_large_image", title, description, images: ["/og-image.png"] },
  };
}

export default async function JoinPage({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const preview = await getPreview(readToken(token), readSlot(sp));
  return <JoinClient preview={preview} />;
}
