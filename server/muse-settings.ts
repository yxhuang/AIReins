import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeProjectPath } from "../shared/project-path.js";
import { museProfilePath } from "./muse-browser.js";

interface MuseSettings {
  profileDir: string;
  autoProjects: string[];
}

export function loadMuseSettings(home: string): MuseSettings | undefined {
  const file = join(home, "muse.json");
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > 64 * 1024 || (info.mode & 0o077) !== 0) return;
    const json = JSON.parse(readFileSync(file, "utf8"));
    if (typeof json?.profileDir !== "string" || !museProfilePath(json.profileDir) ||
        !Array.isArray(json.autoProjects) || !json.autoProjects.every((path: unknown) =>
          typeof path === "string" && path.startsWith("/") && path === normalizeProjectPath(path))) return;
    return { profileDir: json.profileDir, autoProjects: json.autoProjects };
  } catch { return; }
}

export function saveMuseSettings(home: string, settings: MuseSettings, initial = false): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const target = join(home, "muse.json");
  const file = initial ? target : target + "." + randomBytes(8).toString("hex") + ".tmp";
  writeFileSync(file, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  if (!initial) renameSync(file, target);
}

export function museToolAuth(port: number) {
  const root = randomBytes(32);
  const token = (sessionId: string) => createHmac("sha256", root).update(sessionId).digest("hex");
  return {
    forSession: (sessionId: string) => JSON.stringify({ port, sessionId, token: token(sessionId) }),
    matches: (sessionId: unknown, header: string | undefined): sessionId is string =>
      typeof sessionId === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/u.test(sessionId)
      && /^Bearer [a-f0-9]{64}$/u.test(header ?? "")
      && timingSafeEqual(Buffer.from(header!.slice(7)), Buffer.from(token(sessionId))),
  };
}
