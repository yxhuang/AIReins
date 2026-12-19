import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const home = await mkdtemp(join(tmpdir(), "aireins-dir-suggest-"));
process.env.WORKBENCH_HOME = home;
const { SUGGEST_CWD, buildSuggestPrompt, parseSuggestIds, suggestDirectories } = await import("./dir-suggest.js");
const bin = join(home, "bin");
const log = join(home, "rpc.jsonl");
const current = join(home, "current");
const target = join(home, "target");
const missing = join(home, "missing");
const index = { dirs: [current, target, missing], used: 1, truncated: false };
const input = { current, text: "Find the working directory" };
const methods = {
  initialize: "initialize", create: "session/new", config: "session/set_config_option",
  prompt: "session/prompt", cancel: "session/cancel", delete: "session/delete",
};
const initial = [methods.initialize, methods.create, methods.config, methods.config];
const normal = [...initial, methods.prompt, methods.delete, "exit"];
const sessionId = "session_fake_suggest";

await Promise.all([bin, current, target].map(path => mkdir(path)));
await writeFile(join(bin, "kimi"), `#!${process.execPath}
const { appendFileSync, createReadStream, writeSync } = require("node:fs");
const { createInterface } = require("node:readline");
const behavior = JSON.parse(process.env.AIREINS_TEST_KIMI_BEHAVIOR);
const log = message => appendFileSync(process.env.AIREINS_TEST_KIMI_LOG, JSON.stringify(message) + "\\n");
const send = value => writeSync(1, JSON.stringify({ jsonrpc: "2.0", ...value }) + "\\n");
const sid = ${JSON.stringify(sessionId)};
if (process.argv[2] !== "acp") process.exit(2);
process.on("exit", () => log({ method: "exit" }));
createInterface({ input: createReadStream(null, { fd: 0, autoClose: false }) }).on("line", line => {
  const message = JSON.parse(line);
  log(message);
  const { id, method, params } = message;
  const reply = result => send({ id, result });
  const error = () => send({ id, error: { code: -32000, message: "private CLI error and path" } });
  const update = fields => send({ method: "session/update", params: { sessionId: sid, update: fields } });
  switch (method) {
    case "initialize":
      if (behavior.exit) process.exit(1);
      reply({ protocolVersion: 1 });
      break;
    case "session/new":
      setTimeout(() => reply({ sessionId: sid }), behavior.newDelay ?? 0);
      break;
    case "session/set_config_option":
      if (behavior.error === params.configId) error();
      else reply({ configOptions: [{ id: params.configId, currentValue: behavior.unsafe ? "yolo" : params.value }] });
      break;
    case "session/prompt":
      if (behavior.hang) break;
      if (behavior.reverse) send({ id: behavior.reverseId, method: behavior.reverse, params: { sessionId: sid } });
      if (behavior.tool) update({ sessionUpdate: behavior.tool, toolCallId: "tool" });
      for (const text of ["preface {", '"ids":' + JSON.stringify(behavior.ids ?? [1, 2, 1]) + "}", " suffix"]) {
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      }
      reply({ stopReason: "end_turn" });
      break;
    case "session/delete":
      if (behavior.deleteDelay) setTimeout(() => reply({}), behavior.deleteDelay);
      else reply({});
      break;
  }
});
`, { mode: 0o700 });
process.env.PATH = bin + delimiter + process.env.PATH;
process.env.AIREINS_TEST_KIMI_LOG = log;

async function messages() {
  return (await readFile(log, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
}

async function until(method: string) {
  const deadline = Date.now() + 16_000;
  for (;;) {
    const seen = await messages();
    if (seen.some(message => message.method === method)) return seen;
    if (Date.now() >= deadline) throw new Error(`Fake Kimi did not receive ${method}`);
    await delay(20);
  }
}

async function start(behavior: Record<string, unknown> = {}) {
  process.env.AIREINS_TEST_KIMI_BEHAVIOR = JSON.stringify(behavior);
  await writeFile(log, "");
}

async function assertCleanup(expected: string[]) {
  const seen = await until("exit");
  assert.deepEqual(seen.map(message => message.method ?? "response"), expected);
  const deletes = seen.filter(message => message.method === methods.delete);
  assert.deepEqual(deletes.map(message => message.params), expected.includes(methods.delete) ? [{ sessionId }] : []);
  return seen;
}

try {
  const unicode = "🎯".repeat(1000) + "middle" + "文".repeat(500);
  const prompt = buildSuggestPrompt(unicode, current, index, "2026-12-19");
  assert.ok(prompt.includes(`今天是 2026-12-19。\n当前目录编号：0`));
  assert.ok(prompt.includes(`候选靠前的1个`));
  assert.ok(prompt.includes(`0\t${current}\n1\t${target}\n2\t${missing}`));
  assert.ok(prompt.includes(`<task>\n${"🎯".repeat(1000)}\n…\n${"文".repeat(500)}\n</task>`));
  assert.deepEqual(parseSuggestIds('preface {"ids":[-1,3,2,2,1.5,"0",1,0,4]} suffix', 4), [3, 2, 1]);
  assert.deepEqual(parseSuggestIds('{"ids":[]}', 3), []);
  for (const response of ["no JSON", '{"other":[]}', '{"ids":null}', '{"ids":[-1,99,"0"]}']) {
    assert.throws(() => parseSuggestIds(response, 3));
  }

  const suggest = (signal = new AbortController().signal) => suggestDirectories(input, index, signal);
  await start({ deleteDelay: 200 });
  assert.deepEqual(await suggest(), [target]);
  assert.equal((await messages()).some(message => message.method === "exit"), false);
  const ok = await assertCleanup(normal);
  assert.deepEqual(ok[0].params, { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "aireins", version: "0" } });
  assert.deepEqual(ok[1].params, { cwd: SUGGEST_CWD, mcpServers: [] });
  assert.deepEqual(ok[2].params, { sessionId, configId: "mode", value: "default" });
  assert.deepEqual(ok[3].params, { sessionId, configId: "thinking", value: "low" });
  assert.deepEqual(ok[4].params, { sessionId, prompt: [{ type: "text", text: buildSuggestPrompt(input.text, current, index, new Date().toLocaleDateString("sv-SE")) }] });

  for (const behavior of [{ error: "mode" }, { unsafe: true }]) {
    await start(behavior);
    await assert.rejects(suggest());
    await assertCleanup([...initial.slice(0, 3), methods.delete, "exit"]);
  }
  await start({ error: "thinking" });
  assert.deepEqual(await suggest(), [target]);
  await assertCleanup(normal);

  for (const reverse of ["session/request_permission", "terminal/create", "fs/read_text_file", "fs/write_text_file", "elicitation/create", "unknown/method"]) {
    const reverseId = reverse === "terminal/create" ? 1 : reverse === "unknown/method" ? null : "peer-tool";
    await start({ reverse, reverseId });
    await assert.rejects(suggest(), reverse);
    const seen = await assertCleanup([...initial, methods.prompt, "response", methods.cancel, methods.delete, "exit"]);
    assert.equal(seen[5].id, reverseId);
    assert.equal(seen[5].error.code, -32601);
    assert.deepEqual(seen[6].params, { sessionId });
  }
  for (const tool of ["tool_call", "tool_call_update"]) {
    await start({ tool });
    await assert.rejects(suggest());
    await assertCleanup([...initial, methods.prompt, methods.cancel, methods.delete, "exit"]);
  }

  for (const newDelay of [undefined, 150, 8000]) {
    await start({ newDelay, hang: !newDelay, deleteDelay: 200 });
    const controller = new AbortController();
    const aborted = assert.rejects(suggest(controller.signal));
    await until(newDelay ? methods.create : methods.prompt);
    controller.abort();
    await aborted;
    assert.equal((await messages()).some(message => message.method === "exit"), false, "reply must not wait for cleanup");
    await assertCleanup(newDelay ? [...initial.slice(0, 2), methods.delete, "exit"]
      : [...initial, methods.prompt, methods.cancel, methods.delete, "exit"]);
  }

  await start({ newDelay: 10_500 });
  await assert.rejects(suggest(), /timed out/);
  assert.equal((await messages()).some(message => message.method === methods.delete), false);
  await assertCleanup([...initial.slice(0, 2), methods.delete, "exit"]);

  await start({ exit: true });
  await assert.rejects(suggest());
  await assertCleanup([methods.initialize, "exit"]);

  for (const ids of [[-1, 3], [2]]) {
    await start({ ids });
    await assert.rejects(suggest());
    await assertCleanup(normal);
  }
  for (const ids of [[], [0, 1]]) {
    await start({ ids });
    assert.deepEqual(await suggest(), []);
    await assertCleanup(normal);
  }

  await start({ ids: [1] });
  assert.deepEqual(await suggestDirectories(input, { ...index, dirs: [target] }, new AbortController().signal), []);
  const addedCurrent = await assertCleanup(normal);
  assert.ok(addedCurrent[4].params.prompt[0].text.includes(`当前目录编号：1\n`));
  assert.ok(addedCurrent[4].params.prompt[0].text.includes(`1\t${current}\n`));

  console.log("directory suggestion tests passed");
} finally {
  await rm(home, { recursive: true, force: true });
}
