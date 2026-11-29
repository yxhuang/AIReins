import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MUSE_PROMPT_LIMIT, type MuseReceipt } from "../shared/muse-dispatch.js";

const KEY = /^(\d{8}-\d{6})-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const RUN_ID = /^\d{8}-\d{6}-muse-ar-[0-9a-f]{32}$/;
const MAX_PENDING = 8;
type BrowserFailure = "login" | "unavailable" | "unverified";

export class MuseError extends Error {
  constructor(readonly code: BrowserFailure | "input" | "missing" | "conflict" | "busy" | "disabled") { super(code); }
}

interface Parent {
  id: string;
  agent: string;
  cwd: string;
}

interface RunRecord {
  schema: 1;
  name: string;
  startedAt: string;
  endedAt?: string;
  pid: number;
  cwd?: string;
  parent?: { sessionId: string; agent: string; entrypoint: string };
  status: "running" | "DISPATCHED" | "TOOL_FAIL";
  externalUrl?: string;
  museState: MuseReceipt["state"];
  promptHash: string;
}

export function museConversationUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.origin !== "https://muse.ai" || url.username || url.password) return;
    return url.origin + url.pathname;
  } catch { /* Only use a verified first-party conversation link. */ }
}

export class MuseDispatch {
  private queue = Promise.resolve();
  private readonly pending = new Set<string>();

  constructor(private readonly root: string, private readonly send: (prompt: string) => Promise<string>) {}

  private load(runId: string): RunRecord | undefined {
    try {
      const directory = join(this.root, runId);
      const file = join(directory, "run.json");
      if (!lstatSync(directory).isDirectory() || !lstatSync(file).isFile()) throw Error("invalid Muse dispatch record");
      return JSON.parse(readFileSync(file, "utf8")) as RunRecord;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  private write(runId: string, record: RunRecord) {
    const directory = join(this.root, runId);
    const temporary = join(directory, "run.json.tmp");
    writeFileSync(temporary, JSON.stringify(record) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temporary, join(directory, "run.json"));
  }

  private receipt(runId: string, record: RunRecord): MuseReceipt {
    if (record.status === "running" && !this.pending.has(runId)) {
      // The server may have stopped after pressing Send. Never replay this request.
      return { runId, state: "unverified" };
    }
    return { runId, state: record.museState, ...(record.externalUrl ? { url: record.externalUrl } : {}) };
  }

  async status(runId: unknown, parentId?: string): Promise<MuseReceipt> {
    if (typeof runId !== "string" || !RUN_ID.test(runId)) throw new MuseError("missing");
    const record = this.load(runId);
    if (!record || (parentId !== undefined && record.parent?.sessionId !== parentId)) throw new MuseError("missing");
    return this.receipt(runId, record);
  }

  async submit(input: unknown, parent?: Parent): Promise<MuseReceipt> {
    const body = input as { key?: unknown; prompt?: unknown } | null;
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => key !== "key" && key !== "prompt")) throw new MuseError("input");
    const key = typeof body.key === "string" ? KEY.exec(body.key) : null;
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!key || !prompt || prompt.length > MUSE_PROMPT_LIMIT || prompt.includes("\0")) throw new MuseError("input");
    const runId = `${key[1]}-muse-ar-${key[2]!.replaceAll("-", "")}`;
    const promptHash = createHash("sha256").update(prompt).digest("hex");
    const existing = this.load(runId);
    if (existing) {
      if (existing.promptHash !== promptHash || existing.parent?.sessionId !== parent?.id) throw new MuseError("conflict");
      return this.receipt(runId, existing);
    }
    if (this.pending.size >= MAX_PENDING) throw new MuseError("busy");
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const directory = join(this.root, runId);
    // A directory created by an interrupted writer claims the key as well.
    try { mkdirSync(directory, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new MuseError("conflict");
      throw error;
    }
    const record: RunRecord = {
      schema: 1, name: "Muse", startedAt: new Date().toISOString(), status: "running",
      pid: process.pid, museState: "running", promptHash,
      ...(parent ? { cwd: parent.cwd, parent: { sessionId: parent.id, agent: parent.agent, entrypoint: "aireins" } } : {}),
    };
    writeFileSync(join(directory, "prompt.txt"), prompt, { mode: 0o600, flag: "wx" });
    this.write(runId, record);
    this.pending.add(runId);
    this.queue = this.queue.then(async () => {
      try {
        try {
          record.externalUrl = museConversationUrl(await this.send(prompt));
          if (!record.externalUrl) throw new MuseError("unverified");
          record.status = "DISPATCHED";
          record.museState = "sent";
        } catch (error) {
          record.status = "TOOL_FAIL";
          const code = error instanceof MuseError ? error.code : "unverified";
          record.museState = code === "login" || code === "unavailable" ? code : "unverified";
        }
        record.endedAt = new Date().toISOString();
        this.write(runId, record);
      } finally { this.pending.delete(runId); }
    }).catch(() => { /* A failed final write leaves the receipt unverified. */ });
    return { runId, state: "running" };
  }

  drain(): Promise<void> { return this.queue; }
}
