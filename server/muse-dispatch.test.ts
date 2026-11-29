import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDispatch } from "./dispatches.js";
import { MuseDispatch, MuseError, museConversationUrl } from "./muse-dispatch.js";

assert.equal(museConversationUrl("https://muse.ai/?token=fixture"), "https://muse.ai/");
assert.equal(museConversationUrl("https://muse.ai.example.org/"), undefined);

const directory = await mkdtemp(join(tmpdir(), "aireins-muse-test-"));
try {
  let sends = 0;
  let fail = false;
  const browser = async (prompt: string) => {
    sends++;
    assert.equal(prompt, "print 1");
    if (fail) throw new MuseError("login");
    return "https://muse.ai/chat/task-1";
  };
  const service = new MuseDispatch(directory, browser);
  const parent = { id: "session-1", agent: "codex", cwd: "/test" };
  const request = { prompt: "print 1", key: "20261129-084600-2293269f-876a-41b6-9b77-fc79a0ae7b10" };
  const [first, repeated] = await Promise.all([service.submit(request, parent), service.submit(request, parent)]);
  assert.equal(first.runId, repeated.runId);
  assert.equal(sends, 1);
  await service.drain();
  const completed = await service.status(first.runId, parent.id);
  assert.equal(completed.state, "sent");
  const saved = await getDispatch(first.runId, directory);
  assert.equal(saved?.status, "DISPATCHED");
  assert.equal(saved?.parent?.sessionId, parent.id);
  assert.equal(saved?.externalUrl, "https://muse.ai/chat/task-1");
  const restarted = new MuseDispatch(directory, browser);
  assert.deepEqual(await restarted.submit(request, parent), completed);
  await assert.rejects(restarted.submit({ ...request, prompt: "different" }, parent), { code: "conflict" });
  await assert.rejects(restarted.status(first.runId, "unrelated-session"), { code: "missing" });
  await assert.rejects(restarted.submit({ ...request, attachments: ["/secrets"] }, parent), { code: "input" });
  assert.equal(sends, 1);

  fail = true;
  const blocked = await restarted.submit({ ...request, key: "20261129-084601-6105fd9c-a866-4111-8848-cd191e743e2f" }, parent);
  await restarted.drain();
  assert.equal((await restarted.status(blocked.runId, parent.id)).state, "login");
  const record = JSON.parse(await readFile(join(directory, blocked.runId, "run.json"), "utf8"));
  assert.equal(record.status, "TOOL_FAIL");
  assert.equal(record.externalUrl, undefined);
} finally {
  await rm(directory, { recursive: true, force: true });
}
console.log("Muse dispatch tests passed");
