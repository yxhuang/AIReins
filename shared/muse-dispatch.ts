export const MUSE_PROMPT_LIMIT = 8_000;

export interface MuseReceipt {
  runId: string;
  state: "running" | "sent" | "login" | "unavailable" | "unverified";
  url?: string;
}

export function museRequestKey(): string {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  return `${stamp}-${crypto.randomUUID()}`;
}
