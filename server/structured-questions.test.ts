import assert from "node:assert/strict";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { AntigravityDriver } from "./drivers/antigravity.js";
import { ClaudeDriver } from "./drivers/claude.js";
import { CodexDriver } from "./drivers/codex.js";
import { KimiDriver } from "./drivers/kimi.js";
import type { DriverOptions } from "./types.js";

function harness<T extends AntigravityDriver | ClaudeDriver | CodexDriver | KimiDriver>(Driver: new (options: DriverOptions) => T) {
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const sent: any[] = [];
  const driver = new Driver({
    sessionId: "test", cwd: process.cwd(), config: {},
    callbacks: {
      emit(type, payload = {}) { events.push({ type, payload }); return undefined; },
      metadata() {}, commands() {}, status() {}, exited() {},
    },
  });
  driver.child = { stdin: { writable: true, write(line: string) { sent.push(JSON.parse(line)); } } } as unknown as ChildProcessWithoutNullStreams;
  const receive = (message: unknown) =>
    (driver as unknown as { handleStdoutLine(line: string): void }).handleStdoutLine(JSON.stringify(message));
  const exit = () =>
    (driver as unknown as { handleProcessExit(): void }).handleProcessExit();
  return { driver, events, sent, receive, exit };
}

{
  const h = harness(CodexDriver);
  h.receive({ jsonrpc: "2.0", id: 41, method: "item/tool/requestUserInput", params: {
    threadId: "t", turnId: "u", itemId: "i", isBlocking: true,
    questions: [
      { id: "food", question: "吃什么？", header: "午餐", isOther: true,
        options: [{ label: "面", description: "热" }, { label: "饭", description: "饱" }] },
      { id: "drink", question: "喝什么？", header: "饮料", isOther: true,
        options: [{ label: "水", description: "清淡" }] },
    ],
  } });
  const event = h.events.at(-1)!;
  assert.equal(event.type, "permission_request");
  assert.equal(event.payload.interactionType, "ask_user_question");
  assert.deepEqual((event.payload.questions as any[]).map((q) => q.question), ["吃什么？", "喝什么？"]);
  assert.deepEqual((event.payload.questions as any[]).map((q) => q.multiSelect), [false, false]);
  await h.driver.resolvePermission("codex:question:41", "allow", undefined, {
    "吃什么？": "面", "喝什么？": "自制饮料",
  });
  assert.deepEqual(h.sent.at(-1), { jsonrpc: "2.0", id: 41, result: {
    answers: { food: { answers: ["面"] }, drink: { answers: ["自制饮料"] } },
  } });
  h.receive({ jsonrpc: "2.0", id: 42, method: "item/tool/requestUserInput", params: {
    threadId: "t", turnId: "u", itemId: "i2", isBlocking: true,
    questions: [{ id: "x", question: "继续？", header: "确认", options: [{ label: "是", description: "继续" }] }],
  } });
  await assert.rejects(h.driver.resolvePermission("codex:question:42", "allow", undefined, { "继续？": "其他" }), /不接受自由文本/);
  await h.driver.resolvePermission("codex:question:42", "deny");
  assert.deepEqual(h.sent.at(-1).result, { answers: {} });
  h.receive({ jsonrpc: "2.0", id: 43, method: "item/tool/requestUserInput", params: {
    threadId: "t", turnId: "u", itemId: "i3", isBlocking: true,
    questions: [{ id: "y", question: "选项？", header: "确认", options: [{ label: "甲", description: "选甲" }] }],
  } });
  await h.driver.interrupt();
  assert.deepEqual(h.sent.at(-1), { jsonrpc: "2.0", id: 43, result: { answers: {} } });
  await assert.rejects(h.driver.resolvePermission("codex:question:43", "deny"), /不存在/);
  h.receive({ jsonrpc: "2.0", id: 44, method: "item/tool/requestUserInput", params: {
    threadId: "t", turnId: "u", itemId: "i4", isBlocking: true,
    questions: [{ id: "z", question: "已退出？", header: "状态", options: [{ label: "是", description: "退出" }] }],
  } });
  h.exit();
  await assert.rejects(h.driver.resolvePermission("codex:question:44", "deny"), /不存在/);
}

{
  // 表单形状取自 agy 1.6.1 真实抓包：题干在 title，message 只是概述，自由文本在 qN_other。
  const h = harness(AntigravityDriver);
  const other = { type: "string", title: "Other", description: "Optional free-form answer" };
  const form = (id: string, toolCallId: string) => ({ jsonrpc: "2.0", id, method: "elicitation/create", params: {
    sessionId: "s", toolCallId, mode: "form", message: "The agent has 3 questions.",
    requestedSchema: { type: "object", properties: {
      q1: { type: "string", title: "午餐吃什么？", oneOf: [{ const: "1", title: "面" }, { const: "2", title: "饭, 配汤" }] },
      q1_other: other,
      q2: { type: "array", title: "喝什么？", items: { anyOf: [
        { const: "1", title: "茶, 热" }, { const: "2", title: "咖啡" }, { const: "3", title: "水" },
      ] } },
      q2_other: other,
      q3: { type: "string", title: "第一行\n第二行？", oneOf: [{ const: "1", title: "是" }, { const: "2", title: "否" }] },
      q3_other: other,
    } },
  } });
  h.receive(form("1", "call_a"));
  const event = h.events.at(-1)!;
  assert.equal(event.type, "permission_request");
  assert.equal(event.payload.requestId, "antigravity:elicitation:call_a");
  assert.equal(event.payload.otherSupported, true);
  const questions = event.payload.questions as any[];
  assert.deepEqual(questions.map((q) => q.question), ["午餐吃什么？", "喝什么？", "第一行\n第二行？"]);
  assert.deepEqual(questions.map((q) => q.multiSelect), [false, true, false]);
  // 多选答案以逗号连接回传，选项内的逗号须换成全角才能拆回。
  assert.deepEqual(questions[1].options.map((o: any) => o.label), ["茶， 热", "咖啡", "水"]);
  await h.driver.resolvePermission("antigravity:elicitation:call_a", "allow", undefined, {
    "午餐吃什么？": "饭, 配汤", "喝什么？": "茶， 热,水", "第一行\n第二行？": "自己写的, 答案",
  });
  assert.deepEqual(h.sent.at(-1), { jsonrpc: "2.0", id: "1", result: {
    action: "accept", content: { q1: "2", q2: ["1", "3"], q3_other: "自己写的, 答案" },
  } });

  // CLI 重启后 JSON-RPC id 从头计数，requestId 不能与旧提问相同。
  h.receive(form("1", "call_b"));
  assert.equal(h.events.at(-1)!.payload.requestId, "antigravity:elicitation:call_b");
  await assert.rejects(h.driver.resolvePermission("antigravity:elicitation:call_b", "allow", undefined, {
    "午餐吃什么？": " ", "喝什么？": "水", "第一行\n第二行？": "是",
  }));
  await h.driver.resolvePermission("antigravity:elicitation:call_b", "allow", undefined, {
    "午餐吃什么？": "面", "喝什么？": "果汁, 加冰", "第一行\n第二行？": "是",
  });
  assert.deepEqual(h.sent.at(-1).result, { action: "accept", content: { q1: "1", q2_other: "果汁, 加冰", q3: "1" } });

  // 答案按题干和选项文本对应；重名须编号区分，不能整组取消。题数也不限于 4。
  const options = [{ const: "1", title: "北京,上海" }, { const: "2", title: "北京，上海" }];
  h.receive({ jsonrpc: "2.0", id: "9", method: "elicitation/create", params: { toolCallId: "call_dup", mode: "form",
    message: "The agent has 5 questions.", requestedSchema: { type: "object", properties: Object.fromEntries(
      [1, 2, 3, 4, 5].map((n) => [`q${n}`, { type: "array", title: "选哪个？", items: { anyOf: options } }])) } } });
  const dup = h.events.at(-1)!.payload.questions as any[];
  assert.deepEqual(dup.map((q) => q.question), ["选哪个？", "选哪个？ (2)", "选哪个？ (3)", "选哪个？ (4)", "选哪个？ (5)"]);
  assert.deepEqual(dup[0].options.map((o: any) => o.label), ["北京，上海", "北京，上海 (2)"]);
  await h.driver.resolvePermission("antigravity:elicitation:call_dup", "allow", undefined, {
    "选哪个？": "北京，上海", "选哪个？ (2)": "北京，上海 (2)", "选哪个？ (3)": "北京，上海,北京，上海 (2)",
    "选哪个？ (4)": "北京，上海", "选哪个？ (5)": "北京，上海 (2)",
  });
  assert.deepEqual(h.sent.at(-1).result.content, { q1: ["1"], q2: ["2"], q3: ["1", "2"], q4: ["1"], q5: ["2"] });

  h.receive(form("2", "call_c"));
  await h.driver.resolvePermission("antigravity:elicitation:call_c", "deny");
  assert.deepEqual(h.sent.at(-1).result, { action: "decline" });
  h.receive(form("3", "call_d"));
  await h.driver.interrupt();
  assert.ok(h.sent.some((m) => m.id === "3" && m.result?.action === "cancel"));
}

{
  const h = harness(KimiDriver);
  const form = (id: number) => ({ jsonrpc: "2.0", id, method: "elicitation/create", params: {
    sessionId: "s", mode: "form", message: "吃什么？\n喝什么？",
    requestedSchema: { type: "object", required: ["q0", "q1"], properties: {
      q0: { type: "string", title: "午餐", oneOf: [
        { const: "面", title: "面", description: "热" }, { const: "饭", title: "饭", description: "饱" },
      ] },
      q1: { type: "array", title: "饮料", minItems: 1, items: { anyOf: [
        { const: "茶", title: "茶" }, { const: "水", title: "水" },
      ] } },
    } },
  } });
  h.receive(form(51));
  const event = h.events.at(-1)!;
  assert.equal(event.type, "permission_request");
  assert.equal(event.payload.interactionType, "ask_user_question");
  assert.equal(event.payload.otherSupported, false);
  assert.deepEqual((event.payload.questions as any[]).map((q) => q.multiSelect), [false, true]);
  await h.driver.resolvePermission("kimi:elicitation:51", "allow", undefined, {
    "吃什么？": "面", "喝什么？": "水,茶",
  });
  assert.deepEqual(h.sent.at(-1), { jsonrpc: "2.0", id: 51, result: {
    action: "accept", content: { q0: "面", q1: ["茶", "水"] },
  } });
  h.receive(form(52));
  await assert.rejects(h.driver.resolvePermission("kimi:elicitation:52", "allow", undefined, {
    "吃什么？": "自制饭", "喝什么？": "茶",
  }), /不支持「其他」/);
  await h.driver.resolvePermission("kimi:elicitation:52", "deny");
  assert.deepEqual(h.sent.at(-1).result, { action: "decline" });
  h.receive(form(53));
  await h.driver.interrupt();
  assert.deepEqual(h.sent.at(-1), { jsonrpc: "2.0", id: 53, result: { action: "cancel" } });
  h.receive(form(54));
  h.exit();
  await assert.rejects(h.driver.resolvePermission("kimi:elicitation:54", "deny"), /不存在/);

  // Form 能力不影响 CLI 原生审批；AIReins 仍转发它并回传拒绝。
  h.receive({ jsonrpc: "2.0", id: 55, method: "session/request_permission", params: {
    toolCall: { title: "Shell" }, options: [{ kind: "reject_once", optionId: "reject" }],
  } });
  assert.equal(h.events.at(-1)?.payload.gate, "session/request_permission");
  await h.driver.resolvePermission("kimi:session/request_permission:55", "deny");
  assert.equal(h.sent.at(-1).id, 55);
  assert.deepEqual(h.sent.at(-1).result, { outcome: { outcome: "selected", optionId: "reject" } });
}

{
  // Kimi：多选选项含半角逗号、题干含换行时也要显示（前者取自 kimi 2.10.1 真实抓包）。
  const h = harness(KimiDriver);
  const q1 = { type: "array", title: "饮品", minItems: 1, items: { anyOf: [{ const: "茶, 热", title: "茶, 热" }, { const: "水", title: "水" }] } };
  const q0 = { type: "string", title: "午餐", oneOf: [{ const: "饭, 配汤", title: "饭, 配汤" }] };
  h.receive({ id: 0, method: "elicitation/create", params: { mode: "form", message: "吃什么？\n喝什么？",
    requestedSchema: { type: "object", properties: { q0, q1 } } } });
  await h.driver.resolvePermission("kimi:elicitation:0", "allow", undefined, { "吃什么？": "饭, 配汤", "喝什么？": "茶， 热,水" });
  assert.deepEqual(h.sent.at(-1).result, { action: "accept", content: { q0: "饭, 配汤", q1: ["茶, 热", "水"] } });
  h.receive({ id: 1, method: "elicitation/create", params: { mode: "form", message: "第一行\n吃什么？\n喝什么？",
    requestedSchema: { type: "object", properties: { q0, q1 } } } });
  const questions = h.events.at(-1)!.payload.questions as any[];
  assert.deepEqual(questions.map((q) => [q.question, q.header]), [["午餐", "第一行\n吃什么？\n喝什么？"], ["饮品", undefined]]);
  await h.driver.interrupt();
  assert.deepEqual(h.events.at(-1), { type: "permission_resolved", payload: { requestId: "kimi:elicitation:1", decision: "deny" } });
}

{
  // Claude：CLI 撤回请求后卡片必须收尾，否则会话无法继续发消息。
  const h = harness(ClaudeDriver);
  h.receive({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion",
    input: { questions: [{ question: "继续吗？", options: [{ label: "是" }] }] } } });
  h.receive({ type: "control_cancel_request", request_id: "r1" });
  assert.deepEqual(h.events.at(-1), { type: "permission_resolved", payload: { requestId: "r1", decision: "deny" } });
  const count = h.events.length;
  h.receive({ type: "control_cancel_request", request_id: "other" });
  assert.equal(h.events.length, count);
}

{
  // Codex 0.179 真实抓包：异步提问是带 questions 的 agentMessage；MCP 弹框是 mcpServer/elicitation/request。
  const h = harness(CodexDriver);
  (h.driver as any).threadId = "t";
  const ask = (id: string, questions: unknown) => h.receive({ method: "item/completed", params: { threadId: "t", turnId: "u",
    item: { type: "agentMessage", id, text: "文字版", delivery: "async", questions } } });
  const answer = async (id: string, decision: "allow" | "deny", answers?: Record<string, string>) => {
    const done = h.driver.resolvePermission(id, decision, undefined, answers);
    await new Promise((resolve) => setImmediate(resolve));
    const request = h.sent.at(-1);
    h.receive({ id: request.id, result: { turn: { id: "u2" } } });
    await done;
    return request;
  };
  h.receive({ method: "turn/started", params: { threadId: "t", turn: { id: "u" } } });
  ask("call_1", [{ title: "吃什么？", options: ["面", "饭, 配汤"] }, { title: "还有要求吗？", options: null }]);
  const event = h.events.at(-1)!;
  assert.equal(event.payload.requestId, "codex:question:call_1");
  assert.equal(event.payload.otherSupported, true);
  let request = await answer("codex:question:call_1", "allow", { "吃什么？": "饭, 配汤", "还有要求吗？": "少盐" });
  assert.equal(request.method, "turn/steer");
  assert.equal(request.params.input[0].text, "吃什么？\n饭, 配汤\n\n还有要求吗？\n少盐");

  ask("call_2", [{ title: "继续？", options: ["是"] }]);
  assert.equal((await answer("codex:question:call_2", "deny")).method, "turn/steer");

  ask("call_3", [{ title: "继续？", options: ["是"] }]);
  h.receive({ method: "turn/completed", params: { threadId: "t", turn: { id: "u", status: "completed" } } });
  request = await answer("codex:question:call_3", "allow", { "继续？": "是" });
  assert.equal(request.method, "turn/start");

  // 空闲时连续回答两张卡片：只起一轮，第二张插话；题干里的 $name 不触发技能。
  h.receive({ method: "turn/completed", params: { threadId: "t", turn: { id: "u2", status: "completed" } } });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  ask("call_5", [{ title: "用 $lecture 吗？", options: ["否"] }]);
  ask("call_6", [{ title: "继续？", options: ["是"] }]);
  const before = h.sent.length;
  const first = h.driver.resolvePermission("codex:question:call_5", "allow", undefined, { "用 $lecture 吗？": "否" });
  const second = h.driver.resolvePermission("codex:question:call_6", "allow", undefined, { "继续？": "是" });
  await tick();
  assert.deepEqual(h.sent.slice(before).map((m) => m.method), ["turn/start"]);
  assert.equal(h.sent.at(-1).params.input.length, 1);
  h.receive({ id: h.sent.at(-1).id, result: { turn: { id: "u3" } } });
  await tick();
  assert.equal(h.sent.at(-1).method, "turn/steer");
  h.receive({ id: h.sent.at(-1).id, result: {} });
  await Promise.all([first, second]);

  // 答案发送途中停止：卡片收尾一次，插话被拒后不得重新挂起。
  ask("call_7", [{ title: "继续？", options: ["是"] }]);
  const racing = h.driver.resolvePermission("codex:question:call_7", "allow", undefined, { "继续？": "是" });
  await tick();
  const steerId = h.sent.at(-1).id;
  const stopping = h.driver.interrupt();
  assert.deepEqual(h.events.at(-1), { type: "permission_resolved", payload: { requestId: "codex:question:call_7", decision: "deny" } });
  h.receive({ id: h.sent.at(-1).id, result: {} });
  h.receive({ id: steerId, error: { message: "no active turn" } });
  await assert.rejects(racing, /no active turn/);
  await stopping;
  assert.equal((h.driver as any).forms.size, 0);

  // 等前一回合 ID 时停止：答案不再发出。
  h.receive({ method: "turn/completed", params: { threadId: "t", turn: { id: "u3", status: "completed" } } });
  ask("call_8", [{ title: "甲？", options: ["是"] }]);
  ask("call_9", [{ title: "乙？", options: ["是"] }]);
  const starting = h.driver.resolvePermission("codex:question:call_8", "allow", undefined, { "甲？": "是" });
  await tick();
  const startId = h.sent.at(-1).id;
  const waiting = h.driver.resolvePermission("codex:question:call_9", "allow", undefined, { "乙？": "是" });
  await tick();
  const sentBefore = h.sent.length;
  const stopped = h.driver.interrupt();
  h.receive({ id: startId, result: { turn: { id: "u4" } } });
  await Promise.all([assert.rejects(starting, /不存在/), assert.rejects(waiting, /不存在/), tick()]);
  assert.deepEqual(h.sent.slice(sentBefore).map((m) => [m.method, m.params.turnId]), [["turn/interrupt", "u4"]]);
  h.receive({ id: h.sent.at(-1).id, result: {} });
  await stopped;
  h.receive({ method: "turn/completed", params: { threadId: "t", turn: { id: "u4", status: "interrupted" } } });

  // 启动失败：卡片保留可重试；启动响应与完成通知同批到达时，不留下已结束的回合 ID。
  ask("call_10", [{ title: "丙？", options: ["是"] }]);
  const retry = () => h.driver.resolvePermission("codex:question:call_10", "allow", undefined, { "丙？": "是" });
  const failed = retry();
  await tick();
  h.receive({ id: h.sent.at(-1).id, error: { message: "start failed" } });
  await assert.rejects(failed, /未能开始新回合/);
  const retried = retry();
  await tick();
  assert.equal(h.sent.at(-1).method, "turn/start");
  h.receive({ id: h.sent.at(-1).id, result: { turn: { id: "u5" } } });
  h.receive({ method: "turn/completed", params: { threadId: "t", turn: { id: "u5", status: "completed" } } });
  await retried;
  assert.equal((h.driver as any).turnId, "");

  // 普通消息已 turn/started、启动响应未到时作答再停止：已取消的答案不得发出。
  await h.driver.sendUserMessage({ text: "普通消息" });
  const normalId = h.sent.at(-1).id;
  h.receive({ method: "turn/started", params: { threadId: "t", turn: { id: "u6" } } });
  ask("call_11", [{ title: "丁？", options: ["是"] }]);
  const cancelled = h.driver.resolvePermission("codex:question:call_11", "allow", undefined, { "丁？": "是" });
  const rejected = assert.rejects(cancelled, /不存在/);
  await tick();
  const stopped2 = h.driver.interrupt();
  const interruptId = h.sent.at(-1).id;
  h.receive({ id: normalId, result: { turn: { id: "u6" } } });
  await tick();
  assert.equal(h.sent.at(-1).method, "turn/interrupt");
  h.receive({ id: interruptId, result: {} });
  await Promise.all([rejected, stopped2]);

  ask("msg_1", null);
  assert.deepEqual(h.events.at(-1), { type: "agent_text_delta", payload: { text: "文字版", itemId: "msg_1" } });

  const mcp = (id: number, extra: object) => h.receive({ id, method: "mcpServer/elicitation/request", params: {
    threadId: "t", turnId: "u", serverName: "probe", mode: "form", message: "Pick", ...extra } });
  mcp(0, { _meta: { tool_name: "ask_color" }, requestedSchema: { type: "object", properties: {} } });
  assert.equal(h.events.at(-1)!.payload.toolName, "ask_color");
  await h.driver.resolvePermission("codex:mcp:u:0", "allow");
  assert.deepEqual(h.sent.at(-1), { jsonrpc: "2.0", id: 0, result: { action: "accept", content: {} } });
  mcp(1, { requestedSchema: { type: "object", required: ["color", "ok", "name"], properties: {
    color: { type: "string", title: "Color", enum: ["red", "blue"] }, ok: { type: "boolean" },
    name: { type: "string", title: "Name", minLength: 3, maxLength: 5 }, note: { type: "string" } } } });
  await assert.rejects(h.driver.resolvePermission("codex:mcp:u:1", "allow", undefined, { Color: "blue", ok: "false", Name: "A" }), /至少 3/);
  await assert.rejects(h.driver.resolvePermission("codex:mcp:u:1", "allow", undefined, { Color: "blue", ok: "false", Name: "Annabel" }), /最多 5/);
  await h.driver.resolvePermission("codex:mcp:u:1", "allow", undefined, { Color: "blue", ok: "false", Name: "Ann" });
  assert.deepEqual(h.sent.at(-1).result, { action: "accept", content: { color: "blue", ok: false, name: "Ann" } });
  mcp(2, { requestedSchema: { type: "object", properties: { n: { type: "number" } } } });
  assert.equal(h.sent.at(-1).result.action, "decline");
  mcp(3, { mode: "url", url: "https://example.com" });
  assert.equal(h.sent.at(-1).result.action, "decline");

  mcp(4, { requestedSchema: { type: "object", properties: {} } });
  h.receive({ method: "serverRequest/resolved", params: { threadId: "t", requestId: 4 } });
  assert.deepEqual(h.events.at(-1), { type: "permission_resolved", payload: { requestId: "codex:mcp:u:4", decision: "deny" } });
  h.receive({ id: 5, method: "unknown/request", params: {} });
  assert.equal(h.sent.at(-1).error.code, -32601);

  // 无法显示的提问要标记给前端；宿主请求和普通通知不标记。
  const flag = () => h.events.at(-1)!.payload.unsupportedPrompt;
  assert.equal(flag(), "unknown/request");
  h.receive({ id: 6, method: "item/tool/call", params: {} });
  assert.equal(flag(), undefined);
  h.receive({ method: "item/questionAsked", params: { threadId: "t" } });
  assert.equal(flag(), "item/questionAsked");
  h.receive({ method: "skills/changed", params: {} });
  assert.equal(flag(), undefined);
  mcp(7, { mode: "url", url: "https://example.com" });
  assert.equal(flag(), "mcpServer/elicitation/request");
  ask("call_12", [{ prompt: "新格式" }]);
  assert.equal(flag(), "agentMessage.questions");
  const claude = harness(ClaudeDriver);
  claude.receive({ type: "control_request", request_id: "x", request: { subtype: "new_dialog" } });
  assert.equal(claude.sent.at(-1).response.subtype, "error");
  assert.equal(claude.events.at(-1)!.payload.unsupportedPrompt, "new_dialog");
  const kimi = harness(KimiDriver);
  kimi.receive({ id: 1, method: "elicitation/create", params: { mode: "url" } });
  assert.equal(kimi.events.at(-1)!.payload.unsupportedPrompt, "elicitation/create");
  kimi.receive({ id: 2, method: "session/ask", params: {} });
  assert.equal(kimi.events.at(-1)!.payload.unsupportedPrompt, "session/ask");

  ask("call_4", [{ title: "继续？", options: ["是"] }]);
  (h.driver as any).turnId = "";
  await h.driver.interrupt();
  assert.deepEqual(h.events.at(-1), { type: "permission_resolved", payload: { requestId: "codex:question:call_4", decision: "deny" } });
}
