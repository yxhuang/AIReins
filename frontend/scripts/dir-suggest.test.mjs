import assert from "node:assert/strict";
import { fetchDirectoryIndex } from "../src/api.ts";
import { isDirectoryPathInput, searchDirectories } from "../src/directory-path.ts";

for (const path of ["/mnt", "C:\\x", '"C:\\x"', "\\\\srv\\a", "  d:"]) {
  assert.equal(isDirectoryPathInput(path), true, path);
}
for (const name of ["职称", "APEC 2026", ""]) assert.equal(isDirectoryPathInput(name), false, name);

const index = {
  dirs: ["/apec 2026/old", "/long/APEC 2026", "/a/2026 Apec", "/APEC 2026", "/b/APEC 2026", "/APEC"],
  used: 3, truncated: false,
};
const ranked = ["/a/2026 Apec", "/long/APEC 2026", "/APEC 2026", "/b/APEC 2026", "/apec 2026/old"];
assert.deepEqual(searchDirectories(index, "  aPeC   2026 "), ranked);
assert.deepEqual(searchDirectories(index, "2026 APEC", 2), ranked.slice(0, 2));
assert.deepEqual(searchDirectories(index, "  "), []);
assert.deepEqual(searchDirectories(index, "APEC 2025"), []);
assert.deepEqual(searchDirectories({ dirs: ["/APEC/2026"], used: 0, truncated: false }, "apec 2026"), ["/APEC/2026"]);
assert.deepEqual(searchDirectories({ dirs: ["/APEC/2026/old", "/2026/APEC"], used: 1, truncated: false }, "apec 2026"), ["/2026/APEC", "/APEC/2026/old"]);

const originalFetch = globalThis.fetch;
const now = Date.now;
let clock = 1000;
let calls = 0;
try {
  Date.now = () => clock;
  globalThis.fetch = async path => {
    assert.equal(path, "/api/fs/dir-index");
    calls += 1;
    if (calls === 1) return new Response("Not found", { status: 404 });
    return Response.json({ code: 0, data: index });
  };
  await assert.rejects(fetchDirectoryIndex());
  assert.deepEqual(await fetchDirectoryIndex(), index);
  clock += 59_999;
  assert.deepEqual(await fetchDirectoryIndex(), index);
  assert.equal(calls, 2);
  clock += 1;
  assert.deepEqual(await fetchDirectoryIndex(), index);
  assert.equal(calls, 3);
} finally {
  globalThis.fetch = originalFetch;
  Date.now = now;
}
console.log("directory search tests passed");

const { applyAnswer, bindDirSuggest, lockDirSuggest, newDirSuggest, sameTask, shouldAsk,
  submitAction, suggestable, suggestionChoices } = await import("../src/dir-suggest.ts");

const original = "/work/original";
const picked = "/work/picked";
const base = bindDirSuggest(newDirSuggest(), original);
const text = "整理教研室二十周年工作记录和照片";
const rewritten = "准备国际贸易新课程的期末考核材料";
const time = 10_000;
const answer = (state, paths, message = text, hold = false) => applyAnswer(state, { text: message, paths }, { hold, now: time });
assert.equal(submitAction(base, text, time), "wait");
const unchanged = answer(base, []);
assert.equal(unchanged.cwd, original);
assert.equal(unchanged.original, original);
assert.equal(submitAction(unchanged, text, time), "send");
assert.equal(submitAction(unchanged, rewritten, time), "wait");
assert.equal(shouldAsk(unchanged, ""), false);
assert.equal(submitAction(unchanged, "", time), "send");
assert.equal(submitAction(unchanged, text.slice(0, 7) + "去年的照片" + text.slice(7), time), "send");
const long = "abcdefghij".repeat(2);
assert.equal(submitAction(answer(base, [], long), long.repeat(15), time), "wait");
for (const [a, b] of [["改2025年课件", "改2026年课件"],
  ["参照2025年课件改2026年课件", "参照2026年课件改2025年课件"],
  ["参考2025年和2025年课件", "参考2025年和去年课件"]]) {
  assert.equal(submitAction(answer(base, [], a), b, time), "wait");
}
assert.equal(sameTask("a", "a+a"), false);
assert.equal(sameTask("abcdXYZef", "abcd1234ef"), true);
assert.equal(sameTask("a😀", "a😁"), true);
assert.equal(sameTask("😀", "😁"), false);
for (const command of ["/review", "、help", "   /mcp list", "  五个字以内  "]) {
  assert.equal(suggestable(command), false);
  assert.equal(submitAction(base, command, time), "send");
}
assert.equal(suggestable("  六个字的消息  "), true);
const changed = answer(base, [picked]);
assert.equal(changed.cwd, picked);
assert.equal(submitAction(changed, text, time + 999), "look");
assert.equal(submitAction(changed, "", time + 999), "look", "换目录冷却优先于短消息");
assert.equal(submitAction(changed, text, time + 1000), "send");
assert.equal(answer(changed, [], rewritten).cwd, original);
const manual = lockDirSuggest(changed, "/work/manual", false);
assert.deepEqual(manual.picks, []);
assert.equal(manual.original, "");
assert.equal(answer(bindDirSuggest(newDirSuggest(), manual.cwd), []).cwd, manual.cwd);
const locked = lockDirSuggest(changed, picked, true);
assert.equal(shouldAsk(locked, rewritten), false);
assert.equal(submitAction(locked, rewritten, time), "send");
assert.equal(answer(locked, [original], rewritten), locked);
assert.equal(bindDirSuggest(locked, picked).locked, true);
assert.equal(bindDirSuggest(locked, original).locked, false);
assert.equal(bindDirSuggest(newDirSuggest(true), original).locked, true);
const failed = answer(base, null);
assert.equal(failed.failed, true);
assert.equal(submitAction(failed, text, time), "send");
assert.equal(submitAction(failed, rewritten, time), "wait");
const holding = answer(base, [picked], text, true);
assert.deepEqual(holding.picks, [picked]);
assert.equal(holding.cwd, original);
assert.equal(submitAction(holding, text, time), "wait");
assert.equal(submitAction(answer(base, [], text, true), text, time), "send");
assert.deepEqual(suggestionChoices(answer(base, ["/work/2025/课件", "/work/2026/课件", original, original])).map(choice => choice.label),
  ["2025/课件", "2026/课件", "work/original"]);
assert.deepEqual(suggestionChoices(answer(base, ["/teaching/2026/课件", "/archive/2026/课件"])).map(choice => choice.label),
  ["teaching/2026/课件", "archive/2026/课件", "work/original"]);
console.log("directory suggestion state tests passed");
