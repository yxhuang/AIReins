export const MUSE_PROMPT_LIMIT = 8_000;

export interface MuseReceipt {
  runId: string;
  state: "running" | "sent" | "login" | "unavailable" | "unverified";
  url?: string;
}

export const MUSE_ORIGIN = "https://muse.ai";

export function museConversationUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.origin !== MUSE_ORIGIN || url.username || url.password) return;
    return url.origin + url.pathname;
  } catch { /* Only use a verified first-party conversation link. */ }
}
