import { museConversationUrl } from "../../shared/muse-dispatch";

/** Check whether the URL is a first-party Muse link. */
export function isMuseUrl(url: string): boolean {
  return museConversationUrl(url) !== undefined;
}

/** Use a popup only on wide screens without a coarse primary pointer. */
export function shouldOpenMusePopup(win: Pick<Window, "matchMedia"> = window): boolean {
  return !win.matchMedia?.("(max-width: 720px)")?.matches && !win.matchMedia?.("(pointer: coarse)")?.matches;
}

const MUSE_NAV_POPUP_WIDTH = 784; // Exceeds Muse's 48rem (768px) left navigation breakpoint with 16px frame margin.

/** Place the popup against the right edge of the available screen. */
export function musePopupFeatures(win: Pick<Window, "screen"> = window): string {
  const { availLeft, availTop, availWidth, availHeight } = win.screen as Screen & {
    availLeft?: number;
    availTop?: number;
  };
  if (!Number.isFinite(availWidth) || availWidth <= 0 || !Number.isFinite(availHeight) || availHeight <= 0) {
    return `popup=yes,width=${MUSE_NAV_POPUP_WIDTH},height=800,left=0,top=0`;
  }
  const width = Math.min(MUSE_NAV_POPUP_WIDTH, Math.round(availWidth));
  const height = Math.max(500, Math.round(availHeight));
  const left = Math.round((availLeft ?? 0) + Math.max(0, availWidth - width));
  const top = Math.round(availTop ?? 0);
  return `popup=yes,width=${width},height=${height},left=${left},top=${top}`;
}

/** Open or reuse the named popup and report whether it opened. */
export function openMuseWindow(url: string, win: Pick<Window, "matchMedia" | "screen" | "open"> = window): boolean {
  const safe = museConversationUrl(url);
  if (!safe || !shouldOpenMusePopup(win)) return false;
  // The window handle is needed to distinguish success from popup blocking.
  const popup = win.open(safe, "aireins-muse", musePopupFeatures(win));
  if (!popup) return false;
  try { popup.opener = null; } catch {}
  try { popup.focus?.(); } catch {}
  return true;
}

/** Keep native link behavior unless an unmodified primary click opens the popup. */
export function handleMuseLinkClick(
  event: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "preventDefault">,
  url: string,
  win: Pick<Window, "matchMedia" | "screen" | "open"> = window,
): boolean {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const opened = openMuseWindow(url, win);
  if (opened) event.preventDefault();
  return opened;
}
