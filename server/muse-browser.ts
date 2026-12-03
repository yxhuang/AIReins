import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { WebSocket } from "ws";
import { findWindowsChrome } from "./app-window.js";
import { MUSE_ORIGIN as ORIGIN, museConversationUrl } from "../shared/muse-dispatch.js";
import { MuseError } from "./muse-dispatch.js";

type Json = Record<string, any>;

interface MusePageState {
  ready?: boolean;
  login?: boolean;
  clicked?: boolean;
  before?: number;
  receipt?: string;
}

const pageAction = readFileSync(new URL("./muse-page.js", import.meta.url), "utf8");

export function museProfilePath(path: string): boolean {
  return /^\/mnt\/c\/Users\/(?!\.{1,2}\/)[^/\\\x00-\x1f]+\/AppData\/Local\/AIReins-Muse$/u.test(path);
}

export function museBrowserEndpoint(contents: string): string | undefined {
  const [port, path] = contents.trimEnd().split(/\r?\n/u);
  if (!port || !/^\d{1,5}$/u.test(port) || +port < 1 || +port > 65535 ||
      !path || !/^\/devtools\/browser\/[a-z0-9-]+$/iu.test(path)) return;
  return `ws://127.0.0.1:${port}${path}`;
}

export function museTabId(targets: readonly { type?: unknown; url?: unknown; targetId?: unknown }[]): string | undefined {
  const pages = targets.filter(target => target.type === "page" && typeof target.targetId === "string" &&
    typeof target.url === "string" && (target.url === ORIGIN || target.url.startsWith(ORIGIN + "/")));
  return (pages.find(target => target.url === ORIGIN || target.url === ORIGIN + "/") ?? pages[0])?.targetId as string | undefined;
}

class Browser {
  private id = 0;
  private readonly pending = new Map<number, { resolve: (value: Json) => void; reject: () => void }>();

  constructor(private readonly ws: WebSocket) {
    ws.on("message", (text) => {
      try {
        const { id, result, error } = JSON.parse(text.toString());
        const request = this.pending.get(id);
        if (error) request?.reject();
        else request?.resolve(result ?? {});
      } catch { /* Ignore unsolicited or malformed frames. */ }
    });
    ws.on("close", () => { for (const request of this.pending.values()) request.reject(); });
    ws.on("error", () => this.close());
  }

  call(method: string, params: Json = {}, sessionId?: string): Promise<Json> {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const finish = (result?: Json) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (result) resolve(result);
        else reject(new Error("Muse browser did not respond"));
      };
      const timer = setTimeout(finish, 4_000);
      this.pending.set(id, { resolve: finish, reject: finish });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }), (error) => { if (error) finish(); });
    });
  }

  close(): void { this.ws.terminate(); }

  async closeProfile(): Promise<void> {
    const closed = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new MuseError("unavailable")), 5_000);
      this.ws.once("close", () => { clearTimeout(timer); resolve(); });
    });
    void this.call("Browser.close").catch(() => {});
    await closed;
  }

  async museTarget(): Promise<string | undefined> {
    const targets = await this.call("Target.getTargets");
    return museTabId(Array.isArray(targets.targetInfos) ? targets.targetInfos : []);
  }

  async attach(targetId: string): Promise<string> {
    const result = await this.call("Target.attachToTarget", { targetId, flatten: true });
    if (typeof result.sessionId !== "string") throw Error("Muse browser did not attach");
    return result.sessionId;
  }

  async evaluate(sessionId: string, action: "inspect" | "focus" | "send" | "receipt", prompt = "", before = 0): Promise<MusePageState> {
    const expression = `${pageAction.trim()}(${JSON.stringify(action)}, ${JSON.stringify(prompt)}, ${before})`;
    const result = await this.call("Runtime.evaluate", { expression, returnByValue: true }, sessionId);
    if (result.exceptionDetails || !result.result) throw Error("Muse page script failed");
    return result.result.value as MusePageState;
  }
}

async function connect(profile: string): Promise<Browser | undefined> {
  let endpoint: string | undefined;
  try {
    if (await realpath(profile) !== profile) return;
    const portFile = join(profile, "DevToolsActivePort");
    const info = await lstat(portFile);
    if (!info.isFile() || info.size > 512) return;
    endpoint = museBrowserEndpoint(await readFile(portFile, "utf8"));
  } catch { return; }
  if (!endpoint) return;
  return new Promise(resolve => {
    const ws = new WebSocket(endpoint, { handshakeTimeout: 1_000, maxPayload: 1024 * 1024 });
    ws.once("open", () => resolve(new Browser(ws)));
    ws.once("error", () => resolve(undefined));
  });
}

const launching = new Map<string, Promise<Browser>>();

async function openBrowser(profile: string, visible = false): Promise<Browser> {
  if (!museProfilePath(profile)) throw new MuseError("unavailable");
  try {
    if (await realpath(profile) !== profile) throw new MuseError("unavailable");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new MuseError("unavailable");
    const parent = join(profile, "..");
    if (await realpath(parent).catch(() => "") !== parent) throw new MuseError("unavailable");
  }
  const current = await connect(profile);
  if (current) {
    if (!visible) return current;
    try {
      const version = await current.call("Browser.getVersion");
      if (!/HeadlessChrome/u.test(`${version.product} ${version.userAgent}`)) return current;
      await current.closeProfile();
    } catch {
      current.close();
      throw new MuseError("unavailable");
    }
    await pause(1_000);
  }
  // Share Chrome startup while each caller owns its CDP connection.
  const pending = launching.get(profile);
  if (pending) {
    await pending;
    const started = await connect(profile);
    if (!started) throw new MuseError("unavailable");
    return started;
  }
  const startup = launchBrowser(profile, visible);
  launching.set(profile, startup);
  try { return await startup; }
  finally { launching.delete(profile); }
}

async function launchBrowser(profile: string, visible: boolean): Promise<Browser> {
  const chrome = findWindowsChrome();
  if (!chrome) throw new MuseError("unavailable");
  const windowsProfile = `C:\\${profile.slice("/mnt/c/".length).replaceAll("/", "\\")}`;
  await new Promise<void>((resolve, reject) => {
    const child = spawn(chrome, [
      `--user-data-dir=${windowsProfile}`, "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
      "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-extensions",
      "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-features=CalculateNativeWinOcclusion",
      ...(visible ? [] : ["--headless"]), ORIGIN,
    ], { cwd: "/mnt/c", stdio: "ignore" });
    child.once("spawn", () => { child.unref(); resolve(); });
    child.once("error", () => reject(new MuseError("unavailable")));
  });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    await pause(300);
    const started = await connect(profile);
    if (started) return started;
  }
  throw new MuseError("unavailable");
}

/** Open only the dedicated window for a user to sign in. */
export async function openMuseLogin(profile: string): Promise<void> {
  const browser = await openBrowser(profile, true);
  try {
    const existing = await browser.museTarget();
    if (existing) await browser.call("Target.activateTarget", { targetId: existing });
    else await browser.call("Target.createTarget", { url: ORIGIN });
  } finally { browser.close(); }
}

export async function sendMusePrompt(profile: string, prompt: string,
  open: (profile: string) => Promise<Pick<Browser, "call" | "attach" | "evaluate" | "close">> = openBrowser): Promise<string> {
  const browser = await open(profile);
  let attempted = false;
  let targetId: string | undefined;
  try {
    const target = (await browser.call("Target.createTarget", { url: ORIGIN, background: true })).targetId;
    if (typeof target !== "string") throw new MuseError("unavailable");
    targetId = target;
    const tab = await browser.attach(targetId);
    let focused = false;
    const readyBy = Date.now() + 15_000;
    while (!focused && Date.now() < readyBy) {
      const page = await browser.evaluate(tab, "inspect").catch(() => ({} as MusePageState));
      if (page.login) throw new MuseError("login");
      if (page.ready) focused = (await browser.evaluate(tab, "focus", prompt).catch(() => ({} as MusePageState))).ready === true;
      if (!focused) await pause(350);
    }
    if (!focused) throw new MuseError("unavailable");
    await browser.call("Input.insertText", { text: prompt }, tab);
    attempted = true;
    const clicked = await browser.evaluate(tab, "send", prompt);
    if (!clicked.clicked) { attempted = false; throw new MuseError("unavailable"); }

    const receiptBy = Date.now() + 18_000;
    while (Date.now() < receiptBy) {
      const page = await browser.evaluate(tab, "receipt", prompt, clicked.before).catch(() => ({} as MusePageState));
      const url = page.receipt && museConversationUrl(page.receipt);
      if (url) return url;
      await pause(450);
    }
    throw new MuseError("unverified");
  } catch (error) {
    if (error instanceof MuseError) throw error;
    throw new MuseError(attempted ? "unverified" : "unavailable");
  } finally {
    if (targetId) await browser.call("Target.closeTarget", { targetId }).catch(() => {});
    browser.close();
  }
}
