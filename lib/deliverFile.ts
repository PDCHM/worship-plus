// Hand a generated file (export) to the user, in a way that works on iPhone.
//
// iOS Safari — and especially the standalone Home-Screen app — often drops a
// programmatic <a download> of a blob: URL (nothing happens, or a preview with
// no way back). The iOS-safe route is the share sheet (navigator.share with a
// File → "Save to Files", AirDrop, Mail…), which works in a Safari tab and in
// the standalone app alike. It needs the tap's user gesture, so callers MUST
// call deliverFile SYNCHRONOUSLY inside the tap handler — build the file first
// (or ahead of time), never after an await.
//
// Everywhere else (Android, desktop) it's the original download, unchanged. As
// the iOS fallback it's a download whose blob URL is revoked after a delay:
// WebKit reads the blob asynchronously after the click, so an instant revoke
// can abort it.

/** iPhone / iPad (iPadOS reports itself as a Mac with a touch screen). */
export function isIOS(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

/** Running as an installed Home-Screen app (standalone display mode). */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(display-mode: standalone)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function downloadFile(blob: Blob, filename: string, revokeLater = false): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  // Android / desktop: revoke at once (the original behaviour). iOS fallback:
  // WebKit reads the blob asynchronously after the click, so wait.
  if (revokeLater) setTimeout(() => URL.revokeObjectURL(url), 60_000);
  else URL.revokeObjectURL(url);
}

/** Deliver a file: iOS share sheet when available, else a download.
 *  Call synchronously from the tap (see the note above). */
export function deliverFile(blob: Blob, filename: string): void {
  if (isIOS()) {
    const file = new File([blob], filename, { type: blob.type || "application/octet-stream" });
    const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
    if (typeof nav.share === "function" && nav.canShare?.({ files: [file] })) {
      nav.share({ files: [file] }).catch((e: unknown) => {
        if ((e as Error)?.name === "AbortError") return;   // user closed the sheet
        downloadFile(blob, filename, true);                 // share refused → try a download
      });
      return;
    }
    downloadFile(blob, filename, true);
    return;
  }
  downloadFile(blob, filename);
}
