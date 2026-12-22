// Optional Ko-fi tip jar ("Support Worship+"). Single source for the link, used by
// the in-app SupportModal and the landing page footer. Always opened in a new tab
// with rel="noopener noreferrer". Donations unlock nothing — the app is free.
export const KOFI_URL = "https://ko-fi.com/worshipplus";
export const KOFI_ENABLED = false;  // set true to restore the Ko-fi tip jar everywhere; PayNow is unaffected

// PayNow QR (Singapore bank transfer, no fees) — the primary option in the
// Support popup. The card only appears if this image exists and loads.
export const PAYNOW_QR_SRC = "/paynow-qr.png";
