import { NextResponse } from "next/server";

// Public build id of THIS deploy, so an installed app that was resumed from the
// background (no page load) can tell a new deploy is live and install its
// service worker (see ServiceWorkerRegister). Returns only the commit sha —
// the same NEXT_PUBLIC_BUILD_ID that is already public in the client bundle.
export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json(
    { build: process.env.NEXT_PUBLIC_BUILD_ID || "" },
    { headers: { "Cache-Control": "no-store, max-age=0" } },
  );
}
