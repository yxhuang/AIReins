import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { directoryIndex, directoryPathKey, isExcluded } from "./dir-index.js";

test("directory index merges live used directories with cached scans", async t => {
  const home = await mkdtemp(join(tmpdir(), "aireins-dir-index-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, "root");
  for (const path of ["a/b/c", ".hidden/child", "node_modules/pkg", "secret/sub", "secret-other"]) {
    await mkdir(join(root, path), { recursive: true });
  }
  const used = [join(home, "used"), join(root, "a"), join(root, "secret/sub"), join(home, "missing")];
  await mkdir(used[0]);
  await symlink(join(root, "a"), join(root, "symlink"));
  const prefs = { roots: [{ path: root, depth: 2 }], exclude: [join(root, "secret")] };
  const result = await directoryIndex(used, prefs);
  assert.equal(result.used, 2);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.dirs.slice(0, 2), used.slice(0, 2));
  assert.deepEqual(new Set(result.dirs.slice(2)), new Set([root, join(root, "a/b"), join(root, "secret-other")]));
  assert.deepEqual((await directoryIndex([used[1]], prefs)).dirs.slice(0, 1), [used[1]]);
  const changed = await directoryIndex(used, { ...prefs, exclude: [] });
  assert.equal(changed.used, 3);
  assert.ok(changed.dirs.includes(join(root, "secret")));
  await rm(used[1], { recursive: true });
  const removed = await directoryIndex(used, { ...prefs, exclude: [] });
  assert.equal(removed.used, 2);
  assert.ok(!removed.dirs.includes(used[1]));
  assert.deepEqual(await directoryIndex(used.slice(0, 1)), { dirs: [used[0]], used: 1, truncated: false });
});

test("directory comparison is lexical and folds case on Windows mounts", () => {
  assert.equal(directoryPathKey("/mnt/c/Users/A"), directoryPathKey("/mnt/c/Users/a"));
  assert.notEqual(directoryPathKey("/srv/A"), directoryPathKey("/srv/a"));
  const prefs = { roots: [], exclude: ["/a/b/", "/mnt/c/Users/A"] };
  for (const path of ["/a/b", "/a/b/c", "/mnt/c/users/a/Child"]) assert.equal(isExcluded(path, prefs), true);
  for (const path of ["/a/bc", "/a/B", "/mnt/cc/users/a"]) assert.equal(isExcluded(path, prefs), false);
});

test("directory index caps the scan and keeps every used directory", async t => {
  const home = await mkdtemp(join(tmpdir(), "aireins-dir-cap-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, "scan");
  await mkdir(root);
  const used = Array.from({ length: 3001 }, (_, i) => join(root, String(i)));
  await Promise.all(used.map(path => mkdir(path)));
  const prefs = { roots: [{ path: root, depth: 1 }] };
  const capped = await directoryIndex([used[0]], prefs);
  assert.equal(capped.truncated, true);
  assert.equal(capped.dirs.length, 3000);
  assert.equal(capped.dirs[0], used[0]);
  assert.deepEqual(await directoryIndex(used, prefs), { dirs: used, used: used.length, truncated: true });
});

test("directory index HTTP reads live preferences and keeps cleaned projects", async t => {
  const listener = createServer();
  await new Promise<void>((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = listener.address();
  assert(address && typeof address !== "string");
  await new Promise<void>(resolve => listener.close(() => resolve()));
  const home = await mkdtemp(join(tmpdir(), "aireins-dir-http-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const used = join(home, "used");
  const root = join(home, "scan");
  const bin = join(home, "bin");
  for (const path of [used, root, bin]) await mkdir(path);
  for (const cli of ["claude", "agy", "codex"]) {
    await writeFile(join(bin, cli), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  }
  const kimiLog = join(home, "kimi-starts");
  await writeFile(join(bin, "kimi"), `#!/bin/sh
if [ "\${PWD##*/}" = dir-suggest ]; then
  printf 'suggest\\n' >> "$AIREINS_TEST_KIMI_LOG"
  printf 'private path and message\\n' >&2
fi
exit 1
`, { mode: 0o700 });
  await writeFile(join(home, "project-order.json"), JSON.stringify([used]));
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: { ...process.env, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
      KIMI_CODE_HOME: join(home, ".kimi-code"), XDG_CONFIG_HOME: join(home, "config"), AIREINS_TEST_KIMI_LOG: kimiLog,
      WORKBENCH_HOME: home, WORKBENCH_PORT: String(address.port), WORKBENCH_NO_APP_WINDOW: "1", PATH: `${bin}:/usr/bin:/bin` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  try {
    await new Promise<void>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error("Test server did not start")), 15_000);
      child.once("error", reject);
      child.once("exit", code => reject(new Error(`Test server exited: ${code}`)));
      child.stderr.resume();
      child.stdout.on("data", chunk => {
        output += chunk.toString();
        if (output.includes('"message":"workbench server started"')) {
          clearTimeout(timer);
          resolve();
        }
      });
      void exited.then(() => clearTimeout(timer), () => clearTimeout(timer));
    });
    const base = `http://127.0.0.1:${address.port}`;
    const get = async (path: string) => {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 200);
      return (await response.json()).data;
    };
    const suggest = async (body: unknown, status: number, code: number) => {
      const response = await fetch(`${base}/api/fs/suggest-directory`, { method: "POST", body: JSON.stringify(body) });
      assert.equal(response.status, status);
      const result = await response.json();
      assert.equal(result.code, code);
      return result;
    };
    assert.deepEqual(await get("/api/fs/dir-index"), { dirs: [used], used: 1, truncated: false });
    assert.equal((await get("/api/meta")).directorySuggest, false);
    const request = { text: "Find the project", current: used };
    await suggest(request, 404, 40438);
    await suggest({ ...request, current: "relative" }, 400, 40038);
    await writeFile(join(home, "prefs.json"), JSON.stringify({ directorySuggest: { roots: [] } }));
    assert.equal((await get("/api/meta")).directorySuggest, true);
    await writeFile(join(home, "prefs.json"), JSON.stringify({ directorySuggest: { roots: [{ path: root, depth: 1 }] } }));
    assert.deepEqual(await get("/api/fs/dir-index"), { dirs: [used, root], used: 1, truncated: false });
    await writeFile(join(home, "prefs.json"), JSON.stringify({ directorySuggest: { roots: [], exclude: [used] } }));
    assert.deepEqual((await suggest(request, 200, 0)).data, { paths: [] });
    await assert.rejects(readFile(kimiLog), { code: "ENOENT" });
    const failed = await suggest({ ...request, current: root }, 502, 50238);
    assert.equal(failed.i18n.msg.key, "server.directory_suggest.failed");
    assert.doesNotMatch(JSON.stringify(failed), /private path|Find the project/);
    assert.equal(await readFile(kimiLog, "utf8"), "suggest\n");
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
});
