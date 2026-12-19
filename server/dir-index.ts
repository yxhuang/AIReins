import { lstat, opendir } from "node:fs/promises";
import { join } from "node:path";
import { normalizeProjectPath } from "../shared/project-path.js";
import type { DirectorySuggestPrefs } from "./prefs.js";

export interface DirectoryIndex { dirs: string[]; used: number; truncated: boolean }

const LIMIT = 3000;
const SCAN_TTL_MS = 60_000;
const SCAN_BUDGET_MS = 5_000;
type Scan = Omit<DirectoryIndex, "used">;

let cache: { key: string; refreshedAt: number; result?: Scan; pending?: Promise<Scan> } | undefined;

export function directoryPathKey(path: string): string {
  const normalized = normalizeProjectPath(path);
  return /^\/mnt\/[a-z](?:\/|$)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function isExcluded(path: string, prefs?: DirectorySuggestPrefs): boolean {
  const key = directoryPathKey(path);
  return prefs?.exclude?.some(path => {
    const excluded = directoryPathKey(path);
    return key === excluded || key.startsWith(excluded === "/" ? excluded : excluded + "/");
  }) ?? false;
}

async function scan(prefs: DirectorySuggestPrefs): Promise<Scan> {
  const dirs = new Map<string, string>();
  let truncated = false;
  async function visit(path: string, depth: number): Promise<void> {
    if (truncated || isExcluded(path, prefs)) return;
    const dir = await opendir(path).catch(() => null);
    if (!dir) return;
    try {
      if (truncated) return;
      const key = directoryPathKey(path);
      if (!dirs.has(key)) {
        if (dirs.size === LIMIT) {
          truncated = true;
          return;
        }
        dirs.set(key, path);
      }
      if (depth === 0) return;
      for (let entry; !truncated && (entry = await dir.read());) {
        if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") {
          await visit(join(path, entry.name), depth - 1);
        }
      }
    } catch { /* Skip directories that become unreadable during the scan. */ }
    finally { await dir.close().catch(() => {}); }
  }
  const walking = async () => {
    for (const root of prefs.roots) {
      if (truncated) break;
      if (await isDirectory(root.path)) await visit(root.path, root.depth);
    }
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([walking(), new Promise<void>(resolve => {
      timer = setTimeout(() => {
        truncated = true;
        resolve();
      }, SCAN_BUDGET_MS);
    })]);
  } finally {
    clearTimeout(timer);
  }
  return { dirs: [...dirs.values()], truncated };
}

async function isDirectory(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => null))?.isDirectory() === true;
}

async function cachedScan(prefs: DirectorySuggestPrefs): Promise<Scan> {
  const key = JSON.stringify([prefs.roots, prefs.exclude ?? []]);
  if (cache?.key !== key) cache = { key, refreshedAt: 0 };
  const entry = cache;
  if (!entry.pending && (!entry.result || Date.now() - entry.refreshedAt >= SCAN_TTL_MS)) {
    entry.pending = scan(prefs).then(result => {
      entry.result = result;
      entry.refreshedAt = Date.now();
      return result;
    }).finally(() => { entry.pending = undefined; });
  }
  return entry.result ?? entry.pending!;
}

export async function directoryIndex(used: readonly string[], prefs?: DirectorySuggestPrefs): Promise<DirectoryIndex> {
  const scanning = prefs ? cachedScan(prefs) : undefined;
  const existing = await Promise.all(used.map(path => !isExcluded(path, prefs) && isDirectory(path)));
  const dirs = new Map<string, string>();
  const removed = new Set<string>();
  for (const [i, path] of used.entries()) {
    const key = directoryPathKey(path);
    if (existing[i] && !dirs.has(key)) dirs.set(key, path);
    if (!existing[i]) removed.add(key);
  }
  const usedCount = dirs.size;
  const scanned = await scanning;
  let truncated = scanned?.truncated === true || usedCount > LIMIT;
  for (const path of scanned?.dirs ?? []) {
    const key = directoryPathKey(path);
    if (dirs.has(key) || removed.has(key)) continue;
    if (dirs.size >= LIMIT) {
      truncated = true;
      break;
    }
    dirs.set(key, path);
  }
  return { dirs: [...dirs.values()], used: usedCount, truncated };
}
