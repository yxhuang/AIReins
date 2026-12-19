# M0：三家 CLI 协议 spike 与报文抓取

## CLI 子进程代理（2026-10-23）

AR 通过 `proxyEnvironment` 在启动时为 Claude stream-json、Codex app-server、Kimi ACP 及其探测进程注入本机偏好 `proxyUrl`（旧名 `codexProxyUrl` 为后备）。三种会话统一经过 `BaseDriver.spawnProcess`；Kimi 的 `terminal/create` 由 AR 代为 spawn，也在合并 ACP env 后应用同一偏好，避免终端里的网络命令遗漏代理。配置离线仍传入、不自动重放失败回合，不改变协议消息或原生会话身份。NO_PROXY 的合并规则和各 HTTP 库限制见 `server/README.md`「本机专用行为」。本节是环境注入契约，尚未在当前运行实例重启后做真实 CLI 联网验收。

## 运行中插话探针（2026-10-01，steering）

版本：Claude Code 2.1.285、Codex 0.159.3、Kimi 2.1.1。cwd 为 `/tmp/wb-steer-gxjL0R/{claude,codex,kimi}`，不触碰运行中的 AIReins；原始抓包未随仓库公开。NDJSON 的 `captureLine` 指向原始捕获行；思考内容、签名和凭证字段省略，Kimi 未完成的工具参数流省略。

| 家族 | 实测与证据（归档文件行号） | AIReins 行为 |
| --- | --- | --- |
| Claude / Haiku 4.5 | `claude.ndjson:18-33`：首个 Bash 的 `sleep 3` 期间发送 user，省略 priority；工具正常输出 ONE（27），最终 OK（32-33），只有一个 result。 | 默认 priority 路径已能在当前回合注入；保留现有 driver，不加 interrupt、不改 priority。 |
| Codex / gpt-6-luna，low | `codex.ndjson:24-77`：同一 turn 的首个 commandExecution 期间发 `turn/steer`（63）；返回原 turnId（64），工具 exitCode=0（66），同一 turn completed/OK（77），没有第二个 turn/started。 | 运行中用 `turn/steer{threadId,expectedTurnId,input}`，保留中断目标；空闲仍用 turn/start。 |
| Kimi / K2.7 Code Highspeed（K3 同样结果） | `kimi.ndjson:184-187`（Highspeed）、18-21（K3）：并发 session/prompt 返回 -32600 / `turn.agent_busy`；原任务继续，第二条未注入。initialize 仅提供 prompt/session 能力，没有 steering 扩展（165）。 | 运行中仅入 worker 的 FIFO 内存队列，当前 prompt 结束后才发下一个 session/prompt；UI 明示降级。 |

Codex schema 由本机 `codex app-server generate-json-schema` 导出：TurnSteerParams 必需 `threadId`、`expectedTurnId`、`input`，返回 `{turnId}`；不接受新回合 model/effort/sandbox 覆盖。与 [OpenAI app-server 文档](https://learn.chatgpt.com/docs/app-server)一致。ACP 的 [prompt-turn 契约](https://agentclientprotocol.com/protocol/v1/prompt-turn)以原 session/prompt 的响应结束回合，再发送下一条；Kimi 是否存在未声明的专用扩展仍未知，本次不假设支持。

预算与边界：5 次初始模型任务（Claude 2、Codex 1、Kimi 2）+ 2 次接受的插话，共 7 次接受模型输入，未超过 8。另有 2 次 Kimi busy 拒绝、Codex model/list 未提供 mini 的无推理预检、Kimi Highspeed 的 low 配置预检失败（切模型后的选项不再接受 low）；未产生模型输入。Claude 首次纯 sleep 任务被模型拒绝，第二次改为阶段文件的依赖验证才形成有效探针；按范围更正只验证默认 priority，不测试 now/later。Codex 采用可用的 Luna 低价档，Kimi 采用 Highspeed；未核实订阅额度的跨模型价格换算。

清理：Claude 用 `--no-session-persistence`；Codex 用隔离 CODEX_HOME + ephemeral thread，完成后 unsubscribe/退出；Kimi 三个探针会话均先 close 后 session/delete，成功回读见 `kimi.ndjson:146,163,297`（含没有推理的配置预检会话）。

契约：服务端按发送时状态决定插话；已接受的 user_message.payload 带 `steer:true`，Kimi 同时带 `queued:true`。待审批闸门期间统一拒绝发送/插话，拒绝不写 user_message、不调用 CLI。启动中拒绝发送。插话失败不改当前运行状态、不自动另开回合；可重发。Kimi 队列不跨 worker 重启，停止、退出或 RPC 失败会发出 `session_error {source:"steer_queue", cancelledPromptIds}`。queued 标记记录该消息发送时采用的降级路径。

## Claude Remote Control（2026-09-29）

已实测环境：Claude Code 2.1.281、无头 `--print --input-format stream-json --output-format stream-json --replay-user-messages`，`CLAUDE_CODE_ENTRYPOINT=claude-vscode`。此模式不会自行执行 `remoteControlAtStartup`，宿主需向 stdin 发 `{"type":"control_request","request_id":"<id>","request":{"subtype":"remote_control","enabled":true}}`；可选 `name`。成功的 `control_response.response.response` 含 `session_url`、`connect_url`、`environment_id`、`bridge_epoch`、`bridge_session_id`。stdout 先有 `system/bridge_state:ready`，开启后有 `connected`；关闭发同一请求且 `enabled:false`，实测 success。其他 bridge state 值尚无协议实测，AIReins 作为中间态或错误态容错。

2026-09-29 在隔离的 18790 实例上再次真机验证：空白 Claude 会话自动开启并得到 `https://claude.ai/code/session_...`；页面胶囊点关、点开均成功，关闭后 snapshot 为 `disconnected`，全程没有发送对话消息。CLI 返的 `session_url` 每次开启可能变化。收到 `remote_control_work_secret` 只属于旧 RC 会话重新挂接，本工单未实现；AIReins 会按未知控制请求回复 error，避免 CLI 悬挂。来自手机的普通 user 消息如何出现在 stdout 尚未真机验证，按 `--replay-user-messages` 与 driver 代码推演接入。

## P1-1：结构化提问协议复核（2026-09-26）

本次复核使用 `codex-cli 0.157.1` 的 `codex app-server generate-json-schema --out /tmp/codex-schema-0157` 产物，以及本机 `~/.kimi-code/bin/kimi` 2.1.1 ELF 内嵌的 ACP SDK 与 `interaction-bridge` 实现。以下为 schema/本机实现事实；尚未做真实模型触发提问的冒烟验证。

### Codex 0.157.1

`ServerRequest.json` 仍含 `item/tool/requestUserInput`。`ToolRequestUserInputParams.json` 要求 `threadId`、`turnId`、`itemId`、`isBlocking`、`questions`；每题要求 `id`、`header`、`question`，可有 `options: [{label,description}] | null`、`isOther`（默认 false）、`isSecret`（默认 false）。`autoResolutionMs` 已标废弃。`ToolRequestUserInputResponse.json` 要求 `{answers:{[questionId]:{answers:string[]}}}`。无原生 `multiSelect`，无 accept/decline/cancel 枚举；空 `answers` 对象是 AIReins 的跳过约定，需真机确认 agent 对跳过的呈现。

与 0.148.0 旧记录相比：请求/应答方法和按 id 回写仍成立；新增或明确了 blocking、secret、other、废弃的自动解决字段，AIReins driver 已接入。因现有前端只能渲染有选项的题，`options:null` 和 `isSecret:true` 会安全跳过。

### Kimi Code CLI 2.1.1

ACP initialize 的客户端能力字段为 `clientCapabilities: { elicitation: { form: {} } }`。本机实现只检查 `clientCapabilities.elicitation.form` 是否存在，再对 AskUserQuestion 调用 `elicitation/create`。form 请求含 `sessionId`、`toolCallId`、`mode:"form"`、`message`（问题文本逐行连接）及 `requestedSchema:{type:"object",properties,required}`。原生桥接把第 i 题映为 `q{i}`：单选 `{type:"string",oneOf:[{const,title,description}]}`，多选 `{type:"array",minItems:1,items:{anyOf:[{const,title,description}]}}`。ACP SDK 还允许普通 string、boolean、number、enum 等扁平属性类型；本工单只把有可选项的 string/array 映入现有 QuestionBlock。

回应为 `{action:"accept",content:{q0:"选项",q1:["选项A","选项B"]}}`，明确拒绝为 `{action:"decline"}`，关闭/取消为 `{action:"cancel"}`。Kimi 桥接对非 accept、无 content、无匹配选项均按「用户未回答」处理；对多选按原选项顺序拼成逗号加空格的工具答案。桥接源码明确说「其他」自由文本没有等价 form 字段；提交不在枚举里的内容会被过滤，所以 driver 必须拒绝并提示。

与 0.38.0 旧记录相比：老版结论中 form 客户端可拿到多题/多选依然成立；本次确认了 2.1.1 的精确 capability 字段、schema 映射和三种 action，AIReins 已声明 form 能力并接入。普通审批与最终执行闸门不变。

实测日期：2026-08-21；工作目录：`/home/user/projects/workbench`。

版本：Node `v22.23.1`、Claude Code `2.1.238`、Codex CLI `0.148.0`、Kimi Code CLI `0.38.0`。三份 capture 都采用同一 NDJSON 信封：

```json
{"dir":"in|out","t":1787301167715,"raw":{"原始协议对象":"凭证字段在落盘前打码"}}
```

`in` 表示 CLI → spike，`out` 表示 spike → CLI；无法解析为 JSON 的行在 `raw` 中保留为字符串。capture 采用追加写，既包含最终成功运行，也保留了协议探索中的失败运行，便于复盘分岔。

最终成功运行的定位示例（会话、线程、回合及请求 ID 已一致替换为合成值，含后文报文）：

| CLI | 会话/线程 ID | 原生会话落盘路径 |
| --- | --- | --- |
| Claude | `00000028-0000-4000-8000-000000000028` | `/home/user/.claude/projects/-home-user-projects-workbench/00000028-0000-4000-8000-000000000028.jsonl` |
| Codex | `01900014-0000-7000-8000-000000000014` | `/home/user/.codex/sessions/2026/08/21/rollout-2026-08-21T16-32-27-01900014-0000-7000-8000-000000000014.jsonl` |
| Kimi | `session_00000000-0000-4000-8000-000000000001` | `/home/user/.kimi-code/sessions/wd_workbench_0123456789ab/session_00000000-0000-4000-8000-000000000001/` |

## 1. Claude stream-json

### 启动命令与输入

脚本实际从复制出的子进程环境中执行 `delete env.CLAUDE_CODE_ENTRYPOINT`，等价命令为：

```bash
env -u CLAUDE_CODE_ENTRYPOINT claude --print \
  --input-format stream-json --output-format stream-json --verbose \
  --include-partial-messages --replay-user-messages \
  --permission-mode manual --permission-prompt-tool stdio \
  --model claude-haiku-4-5-20251001
```

发送一行一个对象：

```json
{"type":"user","message":{"role":"user","content":[{"type":"text","text":"只回复 OK"}]}}
```

第一轮结束后发送第二个同形 `user` 对象，要求只在 `spikes/sandbox/claude-approved.txt` 写入本次运行唯一内容。唯一内容是为了让重复执行时仍发生真实 Edit/Write，而不是模型发现旧文件已经满足要求后跳过工具。

### 事件全集

capture 中 CLI → client 的顶层类型：

- `system/init`、`system/status`、`system/hook_started`、`system/hook_response`、`system/thinking_tokens`、`system/permission_denied`
- `user`、`assistant`、`rate_limit_event`
- `stream_event/message_start`、`content_block_start`、`content_block_delta`、`content_block_stop`、`message_delta`、`message_stop`
- `control_request`、回放的 `control_response`、`result/success`

client → CLI：`user`、`control_response`。

最终一轮计数为 `turns=2`、`approvals=1`、`replayed=5`、`partials=83`。`--include-partial-messages` 使 `stream_event` 与最终完整 `assistant`/`result` 并存；`--replay-user-messages` 会把输入的 `user` 回显到 stdout，并且也会回显 client 发出的 `control_response`。driver 不能把这些回显当成新的用户输入或新的审批。

### control_request / control_response 的确切形状

这是一次首次创建文件时抓到的完整真实样本（capture 中仍保留）：

```json
{
  "type": "control_request",
  "request_id": "00000031-0000-4000-8000-000000000031",
  "request": {
    "subtype": "can_use_tool",
    "tool_name": "Write",
    "display_name": "Write",
    "input": {
      "file_path": "/home/user/projects/workbench/spikes/sandbox/claude-approved.txt",
      "content": "CLAUDE_APPROVED"
    },
    "description": "spikes/sandbox/claude-approved.txt",
    "permission_suggestions": [
      {"type":"setMode","mode":"acceptEdits","destination":"session"}
    ],
    "tool_use_id": "toolu_01JHZ8UsqzJtFcxhDd8McDDL"
  }
}
```

批准必须把外层 `request_id` 复制到 `response.request_id`，允许载荷位于第二层 `response.response`：

```json
{
  "type": "control_response",
  "response": {
    "subtype": "success",
    "request_id": "00000031-0000-4000-8000-000000000031",
    "response": {
      "behavior": "allow",
      "updatedInput": {
        "file_path": "/home/user/projects/workbench/spikes/sandbox/claude-approved.txt",
        "content": "CLAUDE_APPROVED"
      }
    }
  }
}
```

最终复跑因文件已存在而使用 `tool_name:"Edit"`，但信封完全相同；`request.input`/`updatedInput` 变为 `file_path`、`old_string`、`new_string`、`replace_all`。

关键启动参数结论：只用 `--permission-mode manual` 时没有发 `control_request`，工具最终进入 `system/permission_denied`；加入 **`--permission-prompt-tool stdio`** 后才把 `can_use_tool` 引到 stdout，以上批准闭环成功且文件真实落盘。`system/init.permissionMode` 将 `manual` 归一显示为 `default`。

### 会话身份：与 PROMPT.md §4.3 冲突，以实测为准

任务书预期删除 `CLAUDE_CODE_ENTRYPOINT` 可让会话按普通 CLI 身份落盘；实测否定了这个假设。最终 session jsonl 的早期记录为：

```json
{"type":"attachment","userType":"external","entrypoint":"sdk-cli","cwd":"/home/user/projects/workbench","sessionId":"00000028-0000-4000-8000-000000000028","version":"2.1.238"}
{"type":"user","permissionMode":"default","promptSource":"sdk","userType":"external","entrypoint":"sdk-cli","sessionId":"00000028-0000-4000-8000-000000000028"}
```

早期行没有 `source` 字段。主会话另做了两组独立对照：

- `env -u CLAUDE_CODE_ENTRYPOINT claude --print --model haiku "只回复 OK"`
- `CLAUDE_CODE_ENTRYPOINT=cli claude --print --model haiku "只回复 OK"`

两组均落盘为 `entrypoint:"sdk-cli"`、`userType:"external"`。因此结论是：**`--print` 模式硬编码为 sdk-cli 身份，与 `CLAUDE_CODE_ENTRYPOINT` 环境变量无关**；连裸 `--print` 都如此，不是 `stream-json` 参数造成。脚本仍按硬要求显式删除该变量，但 M1 不能依赖它改变会话身份。

**2026-09-27 补充（修正上述结论）**：Claude Code 2.1.281 的 `isHiddenFromSessionPicker` 会把首条 `entrypoint` 为 `sdk-cli / sdk-ts / sdk-py` 的会话从 `claude --resume` 与 VSCode 扩展历史列表隐藏。实测在 `-p` 下设置 `CLAUDE_CODE_ENTRYPOINT=claude-vscode` 后落盘身份原样保留，会话出现在 `claude --resume`；不设置时仍为 `sdk-cli`、不出现；设置 `cli` 则被 CLI 改回 `sdk-cli`。官方 VSCode 扩展也以 `claude-vscode` 身份和 stream-json 控制协议驱动 CLI。`claude -p --resume <id>` 沿用同一 ID 并追加同一 jsonl。旧结论对当时测试的未设置变量和 `cli` 两组成立，但“与环境变量无关”的推断不成立；AIReins worker 现在明确设置 `claude-vscode`。

### usage/token 样本

```json
{
  "type":"result",
  "session_id":"00000028-0000-4000-8000-000000000028",
  "usage":{
    "input_tokens":34,
    "cache_creation_input_tokens":1214,
    "cache_read_input_tokens":140603,
    "output_tokens":661,
    "output_tokens_details":{"thinking_tokens":345},
    "service_tier":"standard"
  },
  "modelUsage":{
    "claude-haiku-4-5-20251001":{
      "inputTokens":44,"outputTokens":906,"cacheReadInputTokens":175252,
      "cacheCreationInputTokens":1214,"costUSD":0.0245272,
      "contextWindow":200000,"maxOutputTokens":32000,
      "canonicalModel":"claude-haiku-4-5","provider":"firstParty"
    }
  }
}
```

## 2. Codex app-server

### 0.160.0 自动线程标题（2026-10-05 查证）

事实源为官方 tag `rust-v0.160.0`，下载于 `/tmp/wb-codex-title-source-0160`；本机 `codex-cli 0.160.0` 的 `codex app-server generate-json-schema --experimental --out /tmp/wb-codex-title-schema-0160` 成功。生成的 ClientRequest 方法全集没有 title generate/summarize 请求，配置 schema 没有标题生成开关；旧 `getConversationSummary` 仅读已有存储数据（[thread_processor.rs:5414-5453](https://github.com/openai/codex/blob/rust-v0.160.0/codex-rs/app-server/src/request_processors/thread_processor.rs#L5414-L5453)），不发模型请求。

- TUI 在无名的活动线程收到 `item/completed` 的 `userMessage`、非空文本时触发；按线程和目的去重，手动改名取消。[thread_routing.rs:2199-2230](https://github.com/openai/codex/blob/rust-v0.160.0/codex-rs/tui/src/app/thread_routing.rs#L2199-L2230)、[thread_title.rs:60-129](https://github.com/openai/codex/blob/rust-v0.160.0/codex-rs/tui/src/app/thread_title.rs#L60-L129)。AIReins 限定为新建线程的首条用户消息，一次失败后也不重试；续接不生成。
- 原 prompt 要求用户语言、祈使动词、尽量少于5词、最多36字符、保留工单编号、不答任务；输入和指令合计≤960 UTF-8 bytes，不切断 Unicode；输出 schema 为唯一 `title:string`，拒绝其他键。解析会压缩空白、去包裹引号和尾部 ASCII `.?!`，按 Unicode 字符截断36字。[thread_title.rs:29-31,263-304,412-436](https://github.com/openai/codex/blob/rust-v0.160.0/codex-rs/tui/src/app/thread_title.rs#L263-L304)。
- OpenAI provider + ChatGPT account + catalog 含 `gpt-5.6-luna` 时用该模型及 `low`；否则当前模型，effort 不额外覆盖。[thread_title.rs:88-113](https://github.com/openai/codex/blob/rust-v0.160.0/codex-rs/tui/src/app/thread_title.rs#L88-L113)。TUI catalog 请求 `model/list` 时为 `includeHidden:true`、不设 limit，取完整目录；AIReins 同样读取完整目录用于标题选择，主会话配置菜单仍过滤 hidden。[app_server_session.rs:599-609](https://github.com/openai/codex/blob/rust-v0.160.0/codex-rs/tui/src/app_server_session.rs#L599-L609)。
- 临时请求复用 `config/read` → `thread/start` → `turn/start(outputSchema)` → `thread/unsubscribe`。`ephemeral:true`、`approvalPolicy:"never"`，清空 runtime roots、environments、dynamicTools、capability roots；关闭工具相关 features、hooks/plugins/skills、web search，并按有效配置禁用全部 MCP。TUI 对内建权限用 `:read_only`/read-only，对自定义 profile 保留原 profile 并核验；AIReins 遵从本工单，始终要求返回 readOnly/never，不能满足则静默放弃。[temporary_structured_request.rs:47-208](https://github.com/openai/codex/blob/rust-v0.160.0/codex-rs/tui/src/temporary_structured_request.rs#L47-L208)。
- `ThreadSource::Feature("thread_title")` 实际序列化为 `threadSource:"thread_title"`，不是 `feature:thread_title`，也不是 `source`；`source` 仍是原客户端来源。标签使原生 title 请求排除 managed reasoning override，按请求级 effort 执行。[protocol.rs:2839-2895](https://github.com/openai/codex/blob/rust-v0.160.0/codex-rs/protocol/src/protocol.rs#L2839-L2895)、[session.rs:1668-1680](https://github.com/openai/codex/blob/rust-v0.160.0/codex-rs/core/src/session/session.rs#L1668-L1680)。隔离字段需要握手 `capabilities.experimentalApi:true`；本机 schema 与真实 fixture 验证通过。
- 原生 ephemeral 跳过 LiveThread 持久化和 state DB（`path:null`，不物化 sessions）；TUI 对启动和回合各设30秒上限，响应≤8KiB，取消时 interrupt，结束后 unsubscribe。AIReins 用全过程30秒、清理每步1秒。[session.rs:1007-1010,1111-1114](https://github.com/openai/codex/blob/rust-v0.160.0/codex-rs/core/src/session/session.rs#L1007-L1010)、[temporary_structured_request.rs:210-341](https://github.com/openai/codex/blob/rust-v0.160.0/codex-rs/tui/src/temporary_structured_request.rs#L210-L341)。unsubscribe 是脱订阅，原生按自身卸载生命周期回收内存，不是磁盘删除操作。
- 自动结果写回前 `thread/read(includeTurns:false)` 复核无名，再 `thread/name/set`，由 `thread/name/updated.threadName` 同步。[event_dispatch.rs:2702-2716](https://github.com/openai/codex/blob/rust-v0.160.0/codex-rs/tui/src/app/event_dispatch.rs#L2702-L2716)。同一 app-server 调用 thread manager 修改 metadata，不另起进程 resume 主线程，也不碰单写者锁文件；原生 writer 由 [writer_lock.rs:17-80](https://github.com/openai/codex/blob/rust-v0.160.0/codex-rs/rollout/src/writer_lock.rs#L17-L80) 管理。read/name-set 不是原子 compare-and-set；AIReins 手动标题在本进程取消待结果，显示优先级始终 customTitle 在先。

隔离验证：真实 app-server + `/tmp` 独立 CODEX_HOME + loopback 假 Responses 服务运行3次（没有账户/凭据/收费模型），第2、3次全通过；第1次已生成写回，仅测试误把省略 `tools` 判为应返回空数组。样例“修复登录超时”，模型 `gpt-5.6-luna/low` 为本地 fixture，3次实际额外额度/token均0。核对辅助请求无 tools、临时 path=null、不在原生 thread/list 或 sessions 文件、收到主线程 name/updated、已 unsubscribe 和退出本次进程。验证脚本未随仓库公开。这不是收费模型或生产页面实测。

### 启动、握手与回合

实际启动：

```bash
codex app-server --stdio
```

`--stdio` 等价于当前默认的 `--listen stdio://`。握手与主流程：

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"workbench-spike","title":"Workbench M0","version":"0.0.0"},"capabilities":null}}
{"jsonrpc":"2.0","method":"initialized","params":{}}
{"jsonrpc":"2.0","id":2,"method":"thread/start","params":{"cwd":"/home/user/projects/workbench","approvalPolicy":"untrusted","sandbox":"workspace-write","ephemeral":false}}
{"jsonrpc":"2.0","id":3,"method":"turn/start","params":{"threadId":"01900014-0000-7000-8000-000000000014","input":[{"type":"text","text":"…","text_elements":[]}],"approvalPolicy":"untrusted","sandboxPolicy":{"type":"workspaceWrite","writableRoots":[],"networkAccess":false,"excludeTmpdirEnvVar":false,"excludeSlashTmp":false}}}
```

当前服务接受 client 带 `jsonrpc:"2.0"` 的对象，但其返回/通知实际省略 `jsonrpc`；driver 应宽容两种信封。`initialize` 只能调用一次，随后发送无 id 的 `initialized` 通知。

### 实测方法/事件全量清单（收发双向）

client → app-server 请求/通知：

- `initialize`
- `initialized`
- `thread/start`
- `turn/start`
- `thread/resume`
- `thread/unsubscribe`
- 对 server request 的同 id response（无 `method`）

app-server → client 请求/通知：

- `remoteControl/status/changed`
- `thread/started`、`thread/status/changed`、`thread/tokenUsage/updated`、`thread/goal/cleared`
- `mcpServer/startupStatus/updated`
- `turn/started`、`turn/completed`
- `item/started`、`item/completed`、`item/agentMessage/delta`
- `item/commandExecution/requestApproval`
- `serverRequest/resolved`
- `account/rateLimits/updated`

此外，对每个带 id 的 client 请求均收到相同 id 的 result。PROMPT.md §4.1 使用的是旧 API 名；0.148.0 实际为 `thread/start` / `turn/start` 等，不是 `newConversation` / `newTurn` 一类旧名。

### 审批：旧名与当前真实报文

本次 shell 实际请求不是 `execCommandApproval`，而是：

```json
{
  "method":"item/commandExecution/requestApproval",
  "id":0,
  "params":{
    "threadId":"01900014-0000-7000-8000-000000000014",
    "turnId":"01900015-0000-7000-8000-000000000015",
    "itemId":"exec-00000033-0000-4000-8000-000000000033",
    "startedAtMs":1787301156726,
    "environmentId":"local",
    "command":"/bin/bash -lc \"printf 'CODEX_APPROVED\\\\n' > spikes/sandbox/codex-approved.txt\"",
    "cwd":"/home/user/projects/workbench",
    "commandActions":[{"type":"unknown","command":"printf 'CODEX_APPROVED\\n' > spikes/sandbox/codex-approved.txt"}],
    "proposedExecpolicyAmendment":["/bin/bash","-lc","printf 'CODEX_APPROVED\\n' > spikes/sandbox/codex-approved.txt"],
    "availableDecisions":[
      "accept",
      {"acceptWithExecpolicyAmendment":{"execpolicy_amendment":["/bin/bash","-lc","printf 'CODEX_APPROVED\\n' > spikes/sandbox/codex-approved.txt"]}},
      "cancel"
    ]
  }
}
```

应答复用 server request 的数值 `id`，格式是：

```json
{"jsonrpc":"2.0","id":0,"result":{"decision":"accept"}}
```

旧名映射：

| PROMPT.md 旧名 | 0.148.0 当前名 | 请求 id / 应答 |
| --- | --- | --- |
| `execCommandApproval` | `item/commandExecution/requestApproval` | server 给数值 id；同 id 返回 `{decision:"accept"}` |
| `applyPatchApproval` | `item/fileChange/requestApproval` | 同上；本 shell 用例未触发此请求 |

本机只读参考的已安装 `codex-acp` 还声明 `item/permissions/requestApproval`。`item/fileChange/requestApproval` 未在本次 capture 里人为凑样本；其当前方法名与 `{decision:"accept"}` 结果形状来自 0.148 协议客户端定义，已明确区别于实抓样本。

### 会话、续接与 source/originator

续接现有会话的真实请求：

```json
{"jsonrpc":"2.0","id":4,"method":"thread/resume","params":{"threadId":"01900014-0000-7000-8000-000000000014","cwd":"/home/user/projects/workbench"}}
```

完成后用：

```json
{"jsonrpc":"2.0","id":5,"method":"thread/unsubscribe","params":{"threadId":"01900014-0000-7000-8000-000000000014"}}
```

`thread/start` 返回的 `thread.path` 即 rollout 路径，并返回 `source:"vscode"`。rollout 首行实值：

```json
{"type":"session_meta","payload":{"id":"01900014-0000-7000-8000-000000000014","cwd":"/home/user/projects/workbench","originator":"workbench-spike","cli_version":"0.148.0","source":"vscode"}}
```

调查结论：`source:"vscode"` **不是从当前 VSCODE 环境变量继承，也不由 `initialize.clientInfo` 决定**。当前 `codex app-server` 这个 umbrella 子命令把 session source 固定成 `VSCode`；`codex app-server --help` 没有 `--session-source`，也没有可用的环境变量或 initialize 字段覆盖它。单独构建/安装的 `codex-app-server` 二进制入口有 `--session-source`，但本机 PATH 没有该独立命令，且不属于本项目要求的原生 `codex app-server` 调用面。

可控的标识是：

- `initialize.clientInfo.name:"workbench-spike"` → rollout `originator:"workbench-spike"`；
- `thread/start.serviceName` 可作为可选 metrics tag，但不改 `source`。

因此 M1 应用 `originator`（以及需要时的 `serviceName`）标记 workbench 会话，并接受 `source:"vscode"`。依据包括 [Codex App Server 官方文档](https://learn.chatgpt.com/docs/app-server)、[上游 source 问题与代码定位](https://github.com/openai/codex/issues/23442) 以及本机 0.148.0 help/rollout 对照。

### usage/token 样本

```json
{
  "method":"thread/tokenUsage/updated",
  "params":{
    "threadId":"01900014-0000-7000-8000-000000000014",
    "turnId":"01900015-0000-7000-8000-000000000015",
    "tokenUsage":{
      "total":{"totalTokens":52136,"inputTokens":51981,"cachedInputTokens":36352,"cacheWriteInputTokens":0,"outputTokens":155,"reasoningOutputTokens":77},
      "last":{"totalTokens":26099,"inputTokens":26094,"cachedInputTokens":25344,"cacheWriteInputTokens":0,"outputTokens":5,"reasoningOutputTokens":0},
      "modelContextWindow":258400
    }
  },
  "emittedAtMs":1787301157426
}
```

## 3. Kimi ACP

### 启动与 initialize 能力集

实际启动：

```bash
/home/user/.local/bin/kimi acp
```

握手请求：

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":true,"writeTextFile":true},"terminal":true},"clientInfo":{"name":"workbench-spike","title":"Workbench M0","version":"0.0.0"}}}
```

0.38.0 返回的关键能力集：

```json
{
  "protocolVersion":1,
  "agentCapabilities":{
    "loadSession":true,
    "promptCapabilities":{"image":true,"audio":false,"embeddedContext":true},
    "sessionCapabilities":{"list":{},"resume":{},"close":{},"delete":{},"fork":{},"additionalDirectories":{}},
    "mcpCapabilities":{"http":true,"sse":true},
    "auth":{"logout":{}}
  },
  "agentInfo":{"name":"Kimi Code CLI","version":"0.38.0"}
}
```

`session/new` 实发参数只有 `{"cwd":"/home/user/projects/workbench","mcpServers":[]}`，没有 permission/approval 字段。返回把模式放在 `configOptions[id=mode]` 和 `modes` 中：`default`（Manual approvals）、`plan`（Read-only）、`auto`（Auto-approve safe operations）、`yolo`（Auto-approve everything）。切换使用：

```json
{"jsonrpc":"2.0","id":30,"method":"session/set_mode","params":{"sessionId":"session_00000000-0000-4000-8000-000000000001","modeId":"default"}}
```

### 一次性目录识别（2026-12-19）

目录识别通过独立 `kimi acp` 子进程发起，`initialize` 的 `clientCapabilities` 为空对象。`session/new` 使用专用空目录和空 `mcpServers`。用 `session/set_config_option` 设置 `mode=default`，必须读回 `configOptions` 中的 `mode.currentValue` 才继续，随后尽力设置 `thinking=low`，最后通过 `session/prompt` 发送文字。答案取 `agent_message_chunk`，只接受候选编号。

反向请求按原 ID 回复 `-32601`。收到反向请求或工具调用通知立即发 `session/cancel`，放弃答案。识别限时 10 秒，收尾仍等待 `session/new` 原本的 15 秒 RPC 期限以取得 ID，再用 `{sessionId}` 调用 `session/delete`（另限 5 秒），最后关闭子进程。工作单依据中的实测已确认 `session/cancel` 后可以调用 `session/delete`。

### 实测方法/更新全量清单（收发双向）

client → Kimi 请求：

- `initialize`
- `session/list`
- `session/new`
- `session/set_mode`
- `session/prompt`
- `session/close`
- 对 Kimi 请求的同 id result/error

Kimi → client 请求/通知：

- `session/request_permission`
- `terminal/create`、`terminal/output`、`terminal/wait_for_exit`、`terminal/release`
- `fs/read_text_file`、`fs/write_text_file`
- `session/update`

实抓到的 `session/update.params.update.sessionUpdate` 全集：`available_commands_update`、`config_option_update`、`current_mode_update`、`session_info_update`、`agent_thought_chunk`、`agent_message_chunk`、`tool_call`、`tool_call_update`、`usage_update`。

initialize 宣告及 Kimi 0.38.0 内置 ACP v1 schema 给出的生命周期方法/参数形状如下（`_meta` 均可选）：

| 能力 | 实际方法 | params 形状 | 本 spike 状态 |
| --- | --- | --- | --- |
| `loadSession:true` | `session/load` | `{sessionId,cwd,mcpServers,additionalDirectories?}` | 方法/形状确认，未调用 |
| `sessionCapabilities.list` | `session/list` | `{cwd:string|null,cursor:string|null}` | 已调用并收到 `{sessions,nextCursor}` |
| `resume` | `session/resume` | `{sessionId,cwd,mcpServers?,additionalDirectories?}` | 方法/形状确认，未调用 |
| `close` | `session/close` | `{sessionId}` | 已调用成功 |
| `delete` | `session/delete` | `{sessionId}` | 未调用；删除铁律禁止 |
| `fork` | `session/fork` | `{sessionId,cwd,mcpServers?,additionalDirectories?}` | 0.38.0 标为 unstable；未额外创建会话 |

`session/load` 会把历史消息以 `session/update` 重放；`session/resume` 只续接而不返回旧消息，这是两者的语义差异。`fork` 成功结果至少含新 `sessionId`，并可带 `modes` / `models` / `configOptions`。标准方法与 schema 可交叉核对 [ACP v1 schema](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/schema/v1/schema.json)。

### 标准权限请求与 terminal/create 的真实闭环

显式 `session/set_mode(default)` 后，K3 对 Shell 先发：

```json
{
  "jsonrpc":"2.0",
  "id":0,
  "method":"session/request_permission",
  "params":{
    "sessionId":"session_00000000-0000-4000-8000-000000000001",
    "options":[
      {"optionId":"approve_once","name":"Approve once","kind":"allow_once"},
      {"optionId":"approve_always","name":"Approve for this session","kind":"allow_always"},
      {"optionId":"reject","name":"Reject","kind":"reject_once"}
    ],
    "toolCall":{
      "toolCallId":"0:tool_HohDJLevUcZbPwyko2Q6ZsJd",
      "title":"Bash",
      "content":[{"type":"content","content":{"type":"text","text":"Requesting approval to Running: printf 'KIMI_APPROVED\\n' > spikes/sandbox/kimi-app…"}}]
    }
  }
}
```

批准应答：

```json
{"jsonrpc":"2.0","id":0,"result":{"outcome":{"outcome":"selected","optionId":"approve_once"}}}
```

随后 Kimi 才向 client 请求真正执行命令：

```json
{
  "jsonrpc":"2.0",
  "id":1,
  "method":"terminal/create",
  "params":{
    "sessionId":"session_00000000-0000-4000-8000-000000000001",
    "command":"/bin/bash",
    "args":["-c","cd '/home/user/projects/workbench' && printf 'KIMI_APPROVED\\n' > spikes/sandbox/kimi-approved.txt"],
    "env":[
      {"name":"NO_COLOR","value":"1"},
      {"name":"TERM","value":"dumb"},
      {"name":"GIT_TERMINAL_PROMPT","value":"0"},
      {"name":"SHELL","value":"/bin/bash"}
    ],
    "cwd":"/home/user/projects/workbench",
    "outputByteLimit":4194304
  }
}
```

client 返回 `{"jsonrpc":"2.0","id":1,"result":{"terminalId":"m0-1787301167715"}}`，再处理同一 terminalId 的 `terminal/wait_for_exit` / `terminal/output` / `terminal/release`。spike 白名单明确接受这次抓到的真实包装：`command:"/bin/bash"`、`args:["-c","cd '<root>' && <命令>"]`；不能只接受 `-lc`。

### Kimi 0.38.0 到底何时发 session/request_permission

定向实验结论：

| client 能力 / mode | 标准权限请求 | 后续执行路径 | 结果 |
| --- | --- | --- | --- |
| 声明 fs、**不声明 terminal**，未显式 set_mode | 0 次 | Shell 先报 `ACP terminal capability is unavailable`，随后尝试 `fs/write_text_file` | 没有 shell 执行；该探索轮超时退出 |
| 声明 terminal，`session/new` 虽返回 currentModeId=default，但**不显式 set_mode** | 0 次 | 直接 `terminal/create` | 证明只看 new 返回的默认值不够 |
| 声明 terminal，显式 `session/set_mode(default)` | 1 次 | 批准后 `terminal/create` | 两次成功复现，最终文件落盘 |
| 声明 terminal，显式 `session/set_mode(auto)` | 0 次 | 直接 `terminal/create` | 成功，文件落盘 |
| 声明 terminal，显式 `session/set_mode(plan)` | 0 次 | 不执行 shell，读取 Kimi 自己的 plan 文件 | 当时 spike 尚未处理该 `fs/read_text_file`，180s 超时；此后补了安全只读处理，但遵守三轮上限未再跑 |

所以原先可能的结论“ACP 下 shell 根本不经 `session/request_permission`”过强。确切结论是：

1. **显式 default 模式会发标准 `session/request_permission`；auto 会绕过它直接请求 `terminal/create`。**
2. `session/new` 的 params 没有 permission/approval 字段；模式通过 `session/set_mode` 控制，而且 0.38.0 存在“返回 default 但未显式 set_mode 时仍直达 terminal/create”的实测差异。
3. **AIReins 的真正安全边界必须在 client 提供的 `terminal/create`（以及 `fs/write_text_file`）处再做一次审批/白名单拦截，绝不能只等待 `session/request_permission`。** 否则 auto、未显式激活 default 或 agent 的能力回退路径都会绕过 UI 审批。

### ⚠️ 病因补充（主会话 2026-08-21 事后查明）

上表「不显式 set_mode 就直奔 terminal/create」**不是 kimi 的怪癖，是本机配置**：
`~/.kimi-code/config.toml` 第 1 行 `default_permission_mode = "yolo"`。
ACP 会话继承该默认值，因此不显式 `session/set_mode` 就没有标准权限请求。

这让结论 3 的分量变得更重，而不是更轻：

- 在**这台机器上**，workbench 若不显式 set_mode 且不拦 `terminal/create`，
  开出来的 kimi 会话就是**全自动执行、UI 永远弹不出审批卡片**。
- 因此 M1 的 kimi driver 有两条硬性要求：
  1. 每个会话建好后**显式** `session/set_mode`，绝不读 `session/new` 的返回值就算数；
  2. `terminal/create` 与 `fs/write_text_file` 作为**不可绕过的最终闸门**再拦一道。


### usage/token 样本

```json
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session_00000000-0000-4000-8000-000000000001","update":{"sessionUpdate":"usage_update","used":25417,"size":1048576}}}
```

Kimi 这里不是 input/output 分项，而是上下文已用量 `used` 与总容量 `size`。

## 4. M1 driver 层必须注意的三件事

1. **审批路由按真实协议分层。** Claude 关联 `control_request.request_id`；Codex 关联 JSON-RPC server request 的 `id`；Kimi 既处理 `session/request_permission`，又必须把 `terminal/create`/`fs.write_text_file` 当成不可绕过的最终执行闸门。
2. **事件流必须幂等、宽容并按会话/回合关联。** Claude 会回放 user/control_response 且 partial 与最终消息并存；Codex 实际省略 `jsonrpc` 并混入无 turn 的状态事件；Kimi 的 prompt result 只表示 turn 收尾，细节全在多型 `session/update` 中。
3. **会话身份与续接不能套用任务书旧假设。** Claude `--print` 默认落盘 `sdk-cli`，但 2026-09-27 实测 `CLAUDE_CODE_ENTRYPOINT=claude-vscode` 可原样保留并进入 resume 列表（见上文补充）；Codex 当前 source 固定 `vscode`、应用标识应读写 `originator`；续接分别使用 Claude session id、Codex `thread/resume`、Kimi `session/load` 或 `session/resume`，两种 Kimi 续接语义不同。

## 5. 踩坑记录

- Claude：缺 `--permission-prompt-tool stdio` 时不会把审批请求交给协议 client；重复写相同内容时模型可能跳过工具，因此脚本使用每轮唯一内容。
- Claude：`--permission-mode manual` 在 init 中显示为 `default`；不要依显示值误判启动参数未生效。
- Codex：PROMPT.md §4.1 的方法名已经过时；approval 是 server → client 的 JSON-RPC request，不能当通知处理。
- Codex：`source:"vscode"` 看似来自当前 VS Code 环境，实际上是 umbrella app-server 入口固定值。
- Kimi：真实 shell 形状是 `/bin/bash -c "cd '<root>' && …"`，不是预想的 `-lc`。
- Kimi：是否声明 terminal 能力会改变 agent 的工具路径；声明 fs 可能触发 `fs/write_text_file` 回退。
- Kimi：`default` 需要显式 `session/set_mode` 才稳定出现标准权限请求；即便如此，执行端仍须二次拦截 terminal/fs 请求。
- 所有脚本都有 180 秒超时、stderr 独立收集和非零失败；探索性超时均留下诊断与完整 capture，没有挂死后台进程。

## 6. 验收自查

- [x] 1. `npm run spike:claude`（探针脚本已删除，见 git 历史）：最终退出码 0；两轮 prompt、83 个 partial、1 次审批、靶文件内容校验成功。
- [x] 1. `npm run spike:codex`（探针脚本已删除，见 git 历史）：最终退出码 0；initialize → thread/start → turn/start → command approval → completed → thread/resume → unsubscribe 全闭环。
- [x] 1. `npm run spike:kimi`（探针脚本已删除，见 git 历史）：最终退出码 0；initialize → list/new/set_mode/prompt → request_permission → terminal 全生命周期 → close 全闭环。
- [x] 2. 原始抓包 `claude.ndjson`（未随仓库公开）非空，含真实 `control_request` 与 `control_response`。
- [x] 2. 原始抓包 `codex.ndjson`（未随仓库公开）非空，含真实 `item/commandExecution/requestApproval` 与同 id `{decision:"accept"}`。
- [x] 2. 原始抓包 `kimi.ndjson`（未随仓库公开）非空，含真实 `session/request_permission` 与同 id selected outcome；另含 `terminal/create` 执行闸门及应答。
- [x] 3. 本文记录三家确切命令、握手、全量实测事件/方法、真实审批样本、会话 id/路径、续接、usage 和踩坑。
- [x] 4. Claude 的关键字段形状已在“control_request / control_response 的确切形状”中用完整真实样本钉死。
- [x] 5. 三家 usage/token 字段均贴出真实 capture 样本。
- [x] 通用实现：Node 22 + 仓库内 tsx/TypeScript；逐行解析、非 JSON 容错、双向逐行 capture、stderr 分离、180s 超时均已实现。
- [x] 安全范围：agent 文件写入只落在 `spikes/sandbox/`；未改 PROMPT.md，未改三个 CLI 配置/软链，未用 npm 全局安装、sudo、浏览器、Windows 程序或删除操作；capture 凭证字段在写入前打码。

## 7. kimi 2.1.1 工具调用字段（2026-09-28 抓包）

来源：`spikes/kimi-tools-capture.ts`（探针脚本未随仓库公开）→ 原始抓包 `kimi-tools.ndjson`（未随仓库公开）。七步工具任务（读/搜/列/改/写/跑命令/抓取），沙箱 cwd，权限一律自动批准。结论：**`kind` / `locations` / `rawInput` 确实存在**，但出现时机分阶段。

**初始 `tool_call`**：只有短名 title + kind + 空 content，**无 locations、无 rawInput**：

```json
{"sessionUpdate":"tool_call","toolCallId":"0:tool_HXOB…","title":"Read","kind":"read","status":"pending","content":[{"type":"content","content":{"type":"text","text":""}}]}
```

**`tool_call_update` 流式阶段**：`content` 的 text 是入参 JSON 的增量（如 `{"path":"`）；进入 `in_progress` 时有一条同时带人话 title、kind 和完整 `rawInput`：

```json
{"sessionUpdate":"tool_call_update","toolCallId":"0:tool_HXOB…","status":"in_progress","title":"Reading a.ts","kind":"read","rawInput":{"path":"a.ts"},"content":[{"type":"content","content":{"type":"text","text":"{\"path\":\"a.ts\"}"}}]}
```

**完成态**：`status` 为 `completed` / `failed`，`content` 文本换成结果，另带 `rawOutput`（Bash 例外，见下）。

实测 kind 值：`read`（Read/Grep/Glob）、`edit`（Edit/Write）、`execute`（Bash）、`other`（FetchURL）。search/fetch/think 等 ACP 枚举值未出现——搜索与列目录都归 `read`，抓取归 `other`。

| 工具 | 初始 title → 人话 title | kind | rawInput（实测一例） | locations |
|---|---|---|---|---|
| 读 Read | `Read` → `Reading a.ts` | read | `{"path":"a.ts"}` | 文件的绝对路径 |
| 搜索 Grep | `Grep` → `Searching for 'TODO' in <目录绝对路径>` | read | `{"pattern":"TODO","output_mode":"content"}` | 目录的绝对路径 |
| 列目录 Glob | `Glob` → `Searching **/*.ts` | read | `{"pattern":"**/*.ts"}` | 目录的绝对路径 |
| 编辑 Edit | `Edit` → `Editing a.ts` | edit | `{"path":"a.ts","old_string":"function foo() {}","new_string":"function bar() {}"}` | 文件的绝对路径 |
| 写入 Write | `Write` → `Writing b.txt` | edit | `{"path":"b.txt","content":"hello"}` | 文件的绝对路径 |
| 命令 Bash | `Bash` → `Running: ls -la && false` | execute | `{"command":"ls -la && false"}` | 全程无 locations |
| 抓取 FetchURL | `FetchURL` → `Fetching: https://example.com` | other | `{"url":"https://example.com"}` | 全程无 locations |

完成态 content / rawOutput 一例（截短）：

- Read：`rawOutput` 是带行号的内容 `"1\tfunction foo() {}\n2\t// TODO: fix"`，content 同文本。
- Grep：`"a.ts:2:// TODO: fix\nnotes.md:3:- TODO: 补上说明"`。
- Glob：`"a.ts\nsub/c.ts"`。
- Edit：`"Replaced 1 occurrence in a.ts"`（纯结论文本，无 diff）。
- Write：`"Wrote 5 bytes to b.txt"`。
- FetchURL：页面正文文本（开头带「引用此页」提示句）。

**terminal 类 content（Bash）**：完成态 content 只有终端引用，**没有输出文本、没有 rawOutput**；输出只能经 `terminal/output` 另取（早期联调已在此踩坑：误以为完成态会带回输出）。`status` 反映退出码：`ls -la && false` 完成态为 `"failed"`。

```json
{"sessionUpdate":"tool_call_update","toolCallId":"0:tool_9VNP…","status":"failed","content":[{"type":"terminal","terminalId":"tools-1790607026567-0"}]}
```

未出现：多条目 locations（每个工具至多一条）、edit 的 diff 型 content、`kind` 的其他取值。本次 7 类工具全部出现，无「未出现」项。

## 8. Claude 跨宿主续接：缓存、模型与分叉（CLI 2.1.284，2026-09-30）

对照工单为本地归档，未随仓库公开。审计工具：`node server/scripts/cache-audit.mjs <jsonl|id 前缀> [--ttl 3600] [--json]`，`--since 14d` 扫全部。

**系统提示快照让跨宿主续接不破缓存**。续接时 CLI 按 jsonl 里的 `prompt_snapshot` / `deferred_tools_record` 附件重放上次的系统提示和工具表，之后的变化只以 `deferred_tools_delta` / `agent_listing_delta` / `mcp_instructions_delta` 追加在对话尾部，所以 VSCode 与 AIReins 追加提示不同也不动前缀。VSCode 扩展在 initialize 里显式传 `systemPromptSnapshot: true` 并把「VSCode Extension Context」作为 `appendSystemPrompt`；AIReins 的 initialize 不带这两个字段，快照开关走默认值（开），同样生效。VSCode 独有工具（`FetchInboxMessage` / `ReadNotifications` / `SendUserFile`）也是 delta，不破缓存。
- 真实会话 00000205（VSCode ↔ AIReins 来回切）：4 轮 0 次意外失效，切换轮 read 57169 / write 737、read 57906 / write 649。
- scratch 实测（haiku，模拟 VSCode 宿主 = 扩展自带二进制 + 同参数同 env + 同 initialize，`/tmp/.../scratchpad/smoke/host.mjs`）：对照组 00000201 同宿主关→开两次，3 轮 0 失效（read 21894 → 45283 → 46450）；切换组 00000202「宿主 → AIReins 续接 → 宿主 → AIReins（走 replaceWorker）→ 宿主」5 轮 0 失效（read 21894 → 45108 → 46171 → 46540 → 46630）。
- 模拟宿主写入的用户条目 `turnOrigin` 是 `sdk`，真实 VSCode 面板是 `human`；来源字段不影响缓存，只影响防分叉 hook 提示里的「来源」文字。

**缓存按组织隔离**。另有约 21–22.5k 的全局静态 CC 前缀跨组织共享。00000206 #46（2026-09-23 23:31，read 21134 / write 162204，前一轮 read 176033）就是换账号后组织缓存全丢、只命中全局前缀，不是 AIReins 的问题。

**CLI 自带破缓存诊断**：开调试（env `DEBUG` / `DEBUG_SDK` 或 `--debug`）时，调试日志里会有 `[PROMPT CACHE]` 行和原因。日志路径取 `CLAUDE_CODE_DEBUG_LOGS_DIR`（按文件路径用），未设时写 `~/.claude/debug/<sessionId>.txt`。

**续接时的模型**：不带 `--model` 续接时，CLI 恢复该会话最后一条助手消息的模型；显式 `--model` / `ANTHROPIC_MODEL` 优先（`-p` stream-json 实测 00000203；模拟宿主 00000201 续接两次都不带 `--model`，仍是 haiku）。所以 AIReins 续接不传 `--model`，与原生「关掉再打开」一致；首个 `system/init` 到达之前，界面可能先显示配置默认值。

**AIReins worker 与 VSCode 对齐的 env**：`CLAUDE_CODE_ENTRYPOINT=claude-vscode`、`CLAUDE_CODE_ENABLE_TASKS=0`（与 VSCode 一样用 TodoWrite，不用 Task* 工具，AIReins 渲染已核对）、`MCP_CONNECTION_NONBLOCKING=true`，另删掉从 VSCode 终端继承来的 `CLAUDE_CODE_SSE_PORT`，并设 `CC_FORK_GUARD=0`（见下）。不对齐的两项：`CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING` 只打开 SDK 模式的文件备份（给 rewind 用，AIReins 没有这个功能）；`CLAUDE_CODE_SDK_READS_SESSION_STATE=1` 是 Agent SDK 自动补上的宿主标志。这两项都不进 prompt 和工具表，上面的切换组宿主设了、AIReins 没设，照样 0 失效。

**没有原生的「别的进程写过本会话」检测**。`~/.claude/sessions/<pid>.json` 活进程登记（pid、sessionId、procStart、kind、entrypoint、status）只被后台 agents 的「在别处打开」路径用。工单列的 `CLAUDE_CODE_RESUME_TOLERATES_CONTEXT_APPENDS`、`sessionMirror`、`CLAUDE_CODE_SDK_READS_SESSION_STATE` 都不做这件事。要防分叉只能靠用户自己的全局 hook（SessionStart / UserPromptSubmit / Stop），相关 hook 事实：
- hook 进程 env 有 `CLAUDE_PID`（发起 hook 的 claude 进程）和 `CLAUDE_CODE_SESSION_ID`；hook 的父进程是 `sh`。
- UserPromptSubmit 触发时，本条用户消息**还没写进** jsonl；它的 `prompt_id` 等于 jsonl 的 `promptId`。
- UserPromptSubmit 以 exit 2 退出时，stream-json 输出 `system/informational`（`prevent_continuation:true`，content 带 stderr），随后是 `num_turns:0` 的 result，不挂住。
- `turnOrigin` 实见取值：`human`（VSCode / 终端 / 手机）、`sdk`（AIReins、`claude -p`）、`task_notification`、`peer`、`system`，以及缺失（中断续接提示）。hook 只把 `human` / `sdk` 当成人类消息。
- 双进程实测（scratch，haiku）：A 空闲，B `--resume` 写一轮，A 再发被拦；A 重开后放行。`-p` 模式下排队消息逐条出队、各走一轮，不误拦。
- AIReins 自己在发送前会从磁盘刷新（`refreshBeforeSend`），worker 带 `WORKBENCH_WORKER=1`，这类防分叉 hook 可据此跳过 AIReins 发起的轮次。

**Remote Control 与缓存**。00000204（2026-09-29，CLI 2.1.281，opus）第 2、3 轮 read 都只有 22555（只命中全局前缀），各重写约 35k。当时 AIReins transcript 显示两轮之间 RC 被关掉又重开（04:49:27 disconnecting → 04:49:33 connected，bridge 会话从 `cse_01DE0…` 换成 `cse_01DE1…`，jsonl 第 30–32 行）。AIReins 在这期间只转发了 RC 开关，没有动 prompt；三轮都由同一个 worker 进程发出，所以这是 CLI 内部的行为，不是 AIReins 的问题。2.1.284 在 scratch 复现（00000207，haiku，临时 AIReins 18790）：
- RC 一直连着，手机隔 34 分钟发两轮（`turnOrigin:human`）：read 44502 / write 1257、read 45759 / write 81。RC 新增的 `FetchInboxMessage` / `ReadNotifications` / `SendUserFile` 和 claude.ai MCP 都以 `deferred_tools_delta` 追加在尾部。
- RC 关→开（bridge 换成新会话）后，AIReins 发两轮：read 45840 / write 81、read 45921 / write 81。
- 接着手机往新 bridge 发一轮：read 46002 / write 81。
- 全程 0 次意外失效，调试日志里没有 `[PROMPT CACHE]` 行。
结论：当前版本 RC 不破缓存，00000204 那次只在 2.1.281 上出现过（没有旧版本可复测，opus 与 haiku 的差别也没排除）。用户 2026-09-30 决定 RC 保持按 `remoteControlAtStartup` 自动开启；之后用 `cache-audit --since` 定期扫一遍。
- 同一进程收到的手机消息照样触发 UserPromptSubmit / Stop，并带 `prompt_id`（探针实测），所以防分叉 hook 不会误拦 RC 消息。

## 9. Codex turn/start 图片输入（0.159.2 schema 核对，2026-09-30）

来源：`codex app-server generate-json-schema --out /tmp/codex-schema-wb`（codex-cli 0.159.2）的 `v2/TurnStartParams.json` → `UserInput` oneOf。

`UserInput` 图片项的真实形状确认如下（与预期一致）：

```json
{"type":"localImage","path":"<绝对路径>","detail":null}
```

- `type` 枚举为 `localImage`，`path` 必填字符串；`detail` 可选，取值 `auto | low | high | original`（`ImageDetail`），缺省/null 均可。
- 另有 `{type:"image", url}` 与 `{type:"image", fileId}`（远程/已上传图片），以及 `localAudio`、`skill`、`mention`、`text` 变体。
- AIReins 只发 `localImage`（不带 `detail`）；文件引用仍走 `{type:"mention", name, path}` + `text_elements`，图片不占 `text_elements` 占位。
- Codex 本周期额度用尽，未做真机 turn 冒烟；以上仅为 schema 核对结论。

## 10. Claude 查看与插件重载 control_request（CLI 2.1.285，2026-10-01）

VSCode 扩展「/」菜单的 MCP servers / Hooks / Permissions / Context 数据来自以下 control_request（从扩展 `extension.js` 的 `mcpServerStatus / getHooksListing / listPermissionRules / getContextUsage` 找到，`-p --input-format stream-json` 下无需发消息、不耗模型额度）。请求均为 `{type:"control_request", request_id, request:{subtype}}`，成功回 `control_response.response.subtype:"success"`：

- `mcp_status` → `{mcpServers:[{name, status:"connected"|"pending"|"failed"|…, serverInfo?, config:{type:"http"|"stdio"|"claudeai-proxy", url? | command?+args?}, scope, source, tools?:[{name, annotations}]}]}`；刚起进程时 stdio 服务器可能还是 `pending`、没有 tools。
- `get_hooks_listing` → `{events:[{name, summary, supportsMatcher, hookCount}], hooks:[{event, matcher, source, sourceLabel, pluginName?, type, displayText, commandText, contentLabel, timeout, statusMessage?, editable?}], eventCatalog, policy}`。
- `list_permission_rules` → `{state:{rules:[{behavior:"allow"|"ask"|"deny", source, rule, description:{prefix, emphasis}, editability}], workspaceDirectories, originalCwd, managedOnly}}`。
- `get_context_usage` → `{categories:[{name, tokens, color, kind:"used"|"deferred"|"buffer"|"free", isDeferred?}], totalTokens, maxTokens, rawMaxTokens, percentage, gridRows, model, memoryFiles, mcpTools, agents, slashCommands, skills, autoCompactThreshold, isAutoCompactEnabled, messageBreakdown, apiUsage}`（约 50KB，大头是 gridRows 与 mcpTools）。

扩展还有 `mcp_toggle` / `mcp_reconnect` / `update_settings` 等写操作；AIReins 已接前两项（见 §11），未开放任意 `update_settings`。`get_settings` 的设置缓存刷新用途见下文。扩展「/」菜单全量 action（commandRegistry.registerAction，分组 Context / Model / Customize / Slash Commands / Settings / Support）可用 `webview/index.js` 里 grep `registerAction` 列出；Focus view 是扩展自己的前端开关（`focusViewEnabled`），不走 CLI。

### 插件启停后的刷新（2026-10-01 本机源码核对，未启动会话实测）

本机扩展 `/home/user/.vscode-server/extensions/anthropic.claude-code-2.1.285-linux-x64/` 含可靠的 `reload_plugins` 协议实现，不必要求用户重启正在使用的会话。以下 minified JS 偏移为从 0 开始的字符位置；`resources/native-binary/claude` 为 ELF，只定向提取其嵌入 JavaScript 的相关片段，所列为从 0 开始的字节位置。

- `extension.js` 的 `setPluginEnabled`（字符 2721647）用数组参数执行 `plugin enable|disable`，成功返回 `needsRestart:true`。这只是需要刷新组件的信号：`webview/index.js` 的 `A1`（字符 5349395）随后调用 `reloadPlugins()` 并刷新插件列表，再查询 MCP servers；不直接重启进程。重载失败才通过 `pluginReloadFailed` 提供后续重启入口。
- 宿主 `reloadPluginsInChannels`（`extension.js` 字符 2928661）对已有 channels / pending channels 调用 `reloadPluginsAfterFreshSettings`，先 `await query.getSettings()`，再 `await query.reloadPlugins()`，单通道等待上限 30000ms。宿主还向同扩展的 peers 广播刷新；AIReins 本次只对目标会话已有 worker 刷新，不扩大到其他会话，不为已结束/已释放会话启动 worker。
- 先发 `{type:"control_request",request_id,request:{subtype:"get_settings"}}`。CLI handler（binary 字节 221517192）调用 `jYn()`；`jYn`（字节 196723760）首先 `jo()`，而 `jo`（字节 195780271）执行 `da().invalidateAll()`，再读取 `effective` / `sources`。这是启停 CLI 改完磁盘设置后刷新运行进程设置缓存的必要前置，不能只沿用内存中的旧插件启用值。此请求在不支持的连接上返回 `get_settings is not available on this connection`；AIReins 的本地 stdio worker 使用已确认的请求通道。
- 再发 `{type:"control_request",request_id,request:{subtype:"reload_plugins"}}`。SDK 包装在 `extension.js` 字符 2510958；CLI schema 在 binary 字节 197801135，处理分支在字节 221496390。成功 payload（位于 `control_response.response.response`）为 `{commands,agents,plugins,mcpServers,error_count}`；`plugins` 项包含 `{name,path,source?,version?}`。CLI 的 `refreshActivePlugins`（字节 214942521）清插件缓存、刷新 commands / skills / agents / hooks / MCP / LSP；请求不耗模型轮次。宿主用返回的 `commands` 更新命令缓存、用 `error_count` 汇总组件错误；前端插件列表仍应重新执行 list 获取落盘后的状态。
- 可选 `hold_on_cache_impact:true` 会在影响工具列表的 prompt cache 时返回 `held:true` 和 `cache_impact:{mcp_servers_added,mcp_servers_removed,lsp_tool_change}`，保持当前进程插件不变；默认不传则无条件应用，与扩展默认行为一致。这里未实测在途模型轮次的切换效果；本机 handler 未给 `reload_plugins` 设置独立的 busy 拒绝条件。异常按现有 `control_response` error 回传；`error_count>0` 表示已返回成功但仍有组件错误，不能称为完全重载成功。部分 MCP diff / plugin load 异常会被 CLI 捕获并写日志（字节 221497650），因此成功回包也不能证明每个组件都正常。

AIReins 在 enable / disable 成功后只对当前已有 worker 顺序发送上述两次请求，并刷新菜单。无 worker 时显示「新会话或重新续接后生效」；请求失败或组件错误时应保留已保存的启停状态并显示刷新失败，不能把它误报成 CLI 写入失败。调查未运行真实 `plugin enable/disable`、未改用户插件状态、未启动 Claude 会话。

插件开关以 list 的 `enabled === true` 为准，不能与 `projectEnabled` 做 OR。CLI 字段构造（binary 约字节 231301800）以 `editableScopeOf(getPluginEditableScopes(),id)!==undefined` 生成 `enabled`；`getPluginEditableScopes`（字节 212617353）按 managed / user / project / local / flag 叠加 true 加入、false 删除。`projectEnabled:H_t(id)`（字节 212629696）仅检查项目文件显式 true；因此 `enabled:false,projectEnabled:true` 可能是被更高优先级 local 设置关闭，仍应显示关闭。扩展 webview（字符 5355079）也以 `plugin.enabled===true` 判断实际启用。

### Remote Control 默认开关的落盘语义

CLI `/config` 的 `Te(e)`（binary 字节 215603696）在选 `"false"` 时执行 `V("remoteControlAtStartup",false)`，只有选 `"default"` 才写 `undefined` 并删除旧全局键。`V` 的闭包（字节 215601200）调用 `S1`，`S1`（字节 199005860）写 `fn("userSettings",{[n]:i})`。因此 AIReins 二态开关关闭应显式保存 `remoteControlAtStartup:false`，与 CLI 关闭语义一致。扩展 `setRemoteControlAtStartup`（`webview/index.js` 字符 3480628）也保存 `{remoteControlAtStartup:<boolean>}`。AIReins 只改用户设置文件这一个键，保留软链接；新值仅供之后启动的 worker 读取，不向当前会话发送 RC 开关请求。


## 11. 扩展菜单补齐：MCP 管理与只读面板（2026-10-01）

> 本节提到的 `scratch/…`、`.work-orders/…` 是本地文件，2026-10-02 已清出工作区，归档在本地备份中，未随仓库公开。

调查源为 `~/.vscode-server/extensions/anthropic.claude-code-2.1.286-linux-x64/{webview/index.js,extension.js}`；本机 CLI `2.1.285`。`scratch/slash-ext/extension-actions.txt` 保存菜单注册片段，`extension-protocol.txt` / `extension-related.txt` 保存 SDK/宿主实现片段。完整条目判定表为本地归档。以下均走本地无头 stream-json，无新增 npm 依赖。

请求公共封套为 `{type:"control_request",request_id:"<uuid>",request:{subtype,…}}`。成功回应公共封套为 `{type:"control_response",response:{subtype:"success",request_id:"<uuid>",response?:<payload>}}`；MCP 开关/重连成功实测没有 `response` 字段，不能把空 payload 判为失败。

| subtype / 字段 | 成功 payload 与 AIReins 用途 |
| --- | --- |
| `mcp_toggle`, `serverName:"slash-smoke"`, `enabled:false/true` | 无 payload；随后 `mcp_status` 返回 disabled / connected。仅当前 worker 生效，不落盘 settings。 |
| `mcp_reconnect`, `serverName:"slash-smoke"` | 无 payload；随后 `mcp_status` 返回 connected（也可能先 connecting/pending，前端允许手动刷新）。 |
| `get_status` | `{sections:[{title,rows:[{label,value}]}]}`，版本/原生 ID/cwd/账户/模型/MCP/设置来源等。 |
| `get_usage` | `{session:{total_cost_usd,total_api_duration_ms,total_duration_ms,total_lines_added,total_lines_removed,model_usage},subscription_type,rate_limits_available,rate_limits,behaviors}`；前端显示会话费用与 `rate_limits.limits[{kind,percent,resets_at,…}]`。 |
| `get_memory_dialog` | `{files:[{kind,path,label,description,exists}],folders:[{kind,path,label,description}],memories,auto_memory:{enabled,toggleable,status},auto_dream:{shown,enabled,toggleable,status,detail?}}`；AIReins 生成 VSCode 文件/目录协议链接，不在服务端打开文件。 |
| `get_skills_dialog` | `{skills:[{name,display_name,description,source,tokens,state,advertised,handles,…}]}`；state 为 on / name-only / user-invocable-only / off。管理入口为 settings 文件编辑。 |
| `get_sandbox_dialog` | `{supported,locked,overrides_locked,enabled,enabled_in_settings,mode,auto_allow_available,no_sandbox_allowed,unsandboxed_fallback,dependencies:{errors,warnings},excluded_commands,restrictions}`；本机返回关闭，依赖错误 socat not installed；不安装依赖。 |
| `export_conversation` | `{text,default_filename}`；扩展也调用这一请求，随后 `open_export_document` 由 VSCode 打开 untitled 文档。AIReins 改为浏览器复制/下载 `.txt`，以 CLI 返回内容为准。 |
| `initialize` + `get_settings` | 前者 `available_output_styles` 给样式列表，后者 `effective.outputStyle` 给当前样式；只返回必要字段到浏览器。 |
| `rewind_files`, `user_message_id:"<uuid>"`, `dry_run:true` | AIReins 当前启动方式返回 `{canRewind:false,error:"File rewinding is not enabled."}`；本单不接 Rewind。 |

扩展 Rewind 的文件预览是 `rewindFiles(userMessageId,{dryRun:true})`，界面使用 `canRewind/filesChanged/insertions/deletions/skippedLinks` 再二次选择恢复代码/会话/两者；会话恢复走宿主 fork + resumeSessionAt。扩展启动 SDK 配置 `enableFileCheckpointing:true`，AIReins 没有这项且统一事件没有原生用户 UUID。不能仅凭 dry_run 字段存在就开放修改文件或截断会话。

Hooks 编辑在扩展实际通过 `claude edit-hook`（JSON stdin）后刷新 `get_hooks_listing`；权限/Memory/Sandbox/Skills 分别通过 `edit-permission-rules` / `edit-memory-settings` / `edit-sandbox-settings` / `edit-skill-overrides` 子命令，输出样式经宿主 apply_settings 转 `update_settings {source,settings}` 或 `apply_flag_settings {settings}`。AIReins 本单用 settings 文件协议链接提供编辑等价物，不新增配置写 API。可编辑配置源为 userSettings/projectSettings/localSettings；插件与 managed 来源按原样显示，不能假装能在用户配置中编辑其原件。

真机证据：`scratch/slash-ext/smoke-protocol.ndjson` 为隔离服务器 driver 实际 stdin/stdout（48 行、24 对请求回应）；`smoke-http.json` 为 HTTP 与链接点击记录。18791，Haiku 4.5，真实回复 SLASH_SMOKE_OK；MCP 停用/启用/重连 success，停用后 disabled、启用/重连后 connected；本地 mock MCP 仅提供 initialize/tools/list，不访问第三方服务。10 个新/增强面板及复制/下载均用 Playwright 真点，字体检查 >=16px。负例：非法 enabled、不存在服务器、缺失会话分别 40066/40066/40401。隔离实例按监听端口反查进程组并 trap 结束，18791 已释放；没有 aireins restart，没有修改 ~/.claude 设置，fixture 的配置原值保持不变。前期只读协议探针会因原有 SessionStart hooks 试写沙箱外路径而报 EROFS，独立冒烟 fixture 用 disableAllHooks 避免该旁支，模型与新功能均成功。


## 12. Codex 客户端命令与 skills（2026-10-01，0.159.3）

> 本节提到的 `scratch/…`、`.work-orders/…` 是本地文件，2026-10-02 已清出工作区，归档在本地备份中，未随仓库公开。

本机 `codex --version` = codex-cli 0.159.3。生成 JSON schema 于 `scratch/codex-commands/schema/`，关键依据为 v2/SkillsListParams、SkillsListResponse、TurnStartParams.definitions.UserInput、ThreadCompactStartParams、ReviewStartParams、ThreadReadParams、ListMcpServerStatusParams。官方 [app-server](https://learn.chatgpt.com/docs/app-server) 亦明确建议显式 skill input；只有 `$name` 文本也可触发模型查找，但可能增加延迟。本机 schema 不提供文档较新版本的 perCwdExtraUserRoots，本实现不发送该字段。

探针：`skills/list {cwds:["/home/user/projects/workbench"],forceReload:true}` → `{data:[{cwd,skills:[{name,description,path,enabled,scope,interface?,dependencies?,shortDescription?,pluginId?}],errors:[{path,message}]}]}`。本机隔离 CODEX_HOME（仅状态目录迁移，读取原配置/skills）发现 62 项、25 项 enabled、0 errors，路径落在 ~/.codex/skills、~/.agents/skills 和用户自己的共享 skills 源。结果留存 `scratch/codex-commands/skills-list.json`；不将禁用项暴露给 picker。

```json
{"id":30,"method":"skills/list","params":{"cwds":["/project"],"forceReload":true}}
{"id":31,"method":"turn/start","params":{"threadId":"thr","input":[{"type":"text","text":"$skill-name 请使用该 skill","text_elements":[]},{"type":"skill","name":"skill-name","path":"/absolute/skill/SKILL.md"}]}}
{"id":32,"method":"thread/compact/start","params":{"threadId":"thr"}}
{"id":33,"method":"review/start","params":{"threadId":"thr","delivery":"inline","target":{"type":"custom","instructions":"只读审查"}}}
{"id":34,"method":"review/start","params":{"threadId":"thr","delivery":"inline","target":{"type":"uncommittedChanges"}}}
{"id":35,"method":"thread/read","params":{"threadId":"thr","includeTurns":false}}
{"id":36,"method":"model/list","params":{"limit":100,"includeHidden":false}}
{"id":37,"method":"mcpServerStatus/list","params":{"threadId":"thr","limit":100}}
{"id":38,"method":"turn/interrupt","params":{"threadId":"thr","turnId":"turn"}}
```

以上为 schema 对齐的字段示例，非真机成功声明。skills input 的 name/path/type 均 required，无 byte-range 字段；text_elements 仍只用于已有文件 @mention。`compact` 返回 `{}`，进度为 turn/started、contextCompaction item/started/completed、turn/completed；review 返回 turn 与 reviewThreadId，通过当前线程事件流呈现。model/list 与 mcpServerStatus/list 的 data/nextCursor 按 cursor 读完；MCP 含 authStatus、tools、resources、resourceTemplates 及可选 runtimeStatus/toolsError。new 沿用新 AIReins session 的 thread/start，模型/effort 不添加新的默认覆盖。

实测脚本：`scratch/codex-commands/run-smoke.sh`；限 18794、setsid、端口反查 PGID、trap，仅终止自身启动的进程组。wrapper 只记录本单 RPC 与 turn/item 通知，不记录 config/read 或 account/auth。原 ~/.codex 状态库在沙箱只读启动失败，脚本以 scratch 下独立 CODEX_HOME（配置/auth 0600）运行。结果、真实 RPC 路径及截图验收状态以工单报告为准，失败不伪造成功。


## 13. Claude 模型与推理强度热切换（CLI 2.1.285，2026-10-01）

证据来自主会话提供的 stream-json 控制探针：`--print --input-format stream-json`，未发用户消息、未调用模型。本轮实现只以假 CLI 验收，未重新启动真实 Claude。

```json
{"type":"control_request","request_id":"effort-id","request":{"subtype":"apply_flag_settings","settings":{"effortLevel":"low"}}}
{"type":"control_request","request_id":"model-id","request":{"subtype":"set_model","model":"sonnet"}}
```

两者均收到对应 request_id 的 `control_response` / `response.subtype:"success"`。effort 约 9ms，之后 `get_settings.effective.effortLevel` 从 high 变成 low；model 约 0.92s，但 get_settings 的 model 仍为 settings 层 opus。`set_model` 修改运行时模型，不落 settings；不要用 get_settings.model 判断它是否成功。CLI 定义允许 model 为 null 或 "default"，回到会话默认模型；AIReins 使用 null。

AIReins schema 对 model/effort 标为 `mutableVia:"control"`。仅空闲且无待审批闸门时发送控制请求；success 后发 config_updated 并更新 config/effectiveModel/effectiveEffort。控制报错或 15 秒超时回落到原重启路径，释放后仅保存配置，下一次 worker 启动带入 flags。effort:null 尝试 apply_flag_settings 清除覆盖，CLI 不支持时回落到省略 --effort 的重启；这个 null 协议行为尚待真机验证。仍拒绝进行中的回合；不放宽审批或最终闸门。切换期间与发送、释放、移除互斥。成功事件 mutableVia=control、workerRestarted=false；回落成功为 restart、workerRestarted=true。


## 14. Claude 扩展菜单第二轮：Thinking、Fast、MCP busy、tasks、side_question（CLI 2.1.287，2026-10-02）

只读参照扩展 `anthropic.claude-code-2.1.286-linux-x64`；探针本机 `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --model haiku`，隔离 `CLAUDE_CONFIG_DIR=/tmp/wb-slash2-yLCQMt` 与 cwd，禁用 hooks、严格 MCP 配置，mock MCP 为本地 stdio Node，仅 initialize/tools/list。只复制认证凭据进临时配置目录，不打印凭据，不写用户配置。进程组由探针 finally SIGTERM 收掉，CLI exit 143。原始方向标记 wire 为 `/tmp/wb-slash2-yLCQMt/wire.ndjson`，摘要 `/tmp/wb-slash2-probe-result.txt`，临时文件未删除。

### 扩展依据（0 起点字符偏移）

- webview 字符 5430293：`toggle-thinking` 注册在 Model，`thinkingLevel !== "off"` 为开，`keepMenuOpen:true`，调用 `setThinkingLevel("off"|"default_on")`。字符 3421939 附近的计算属性优先 override，再读 connection.config.thinkingLevel；宿主 extension 字符 1445724 默认全局状态 `default_on`（不是 CLI 设置查询结果）。AIReins 使用会话配置，旧记录默认开启。
- extension 字符 2848213：默认预算 `yt=31999`，`gt("off")` disabled，否则 enabled/budgetTokens 31999。字符 2967836：开启调用 `setMaxThinkingTokens(budget, display ?? null)`，关闭调用 `setMaxThinkingTokens(0)`。AIReins 开启下发 31999 + display:null，保持现有思考流呈现；启动/重启/续接每次重发会话覆盖。
- webview 字符 5433783：Fast 只在 `currentModelSupportsFastMode` 时注册，在 Model 组，通过 send("/fast") 发用户命令。字符 3421939：能力取 currentModelInfo.supportsFastMode，按 models 的 value/resolvedModel 匹配，去除 `[1m]` 后缀，无字段为 false。AIReins 可拿到同一字段，因此接入。
- MCP webview 字符 5074000 附近 Disable/Reconnect 的 disabled 只看该服务器管理动作 pending，无模型 busy 禁用；宿主字符 2917731 的 setMcpServerEnabled/reconnectMcpServer 直接 withChannel 转控制请求。真实 busy 实测如下，AIReins 去掉 running 限制，保留启动/审批提示。
- extension 字符 2565898：stopTask 发送 `stop_task {task_id}`；字符 2586927：askSideQuestion 发送 `side_question {question,history?}`，回 payload.response/synthetic/refusal_fallback。webview 字符 3405858 的侧问用 AbortController，历史只取 answer；取消路径 extension request 字符 2588000 附近写 `control_cancel_request {request_id}`。AIReins 同样提供取消，答案仅保留在弹窗。

### 实测请求回应

公共请求为 `{type:"control_request",request_id,request}`；成功回应为 `{type:"control_response",response:{subtype:"success",request_id,response?}}`。以下 payload 是原样字段，省略公共封套。

```json
{"request_id":"probe-2","request":{"subtype":"set_max_thinking_tokens","max_thinking_tokens":0}}
{"subtype":"success","request_id":"probe-2"}
{"request_id":"probe-3","request":{"subtype":"set_max_thinking_tokens","max_thinking_tokens":31999,"thinking_display":null}}
{"subtype":"success","request_id":"probe-3"}
{"request_id":"probe-5","request":{"subtype":"mcp_toggle","serverName":"probe","enabled":false}}
{"subtype":"success","request_id":"probe-5"}
{"request_id":"probe-6","request":{"subtype":"mcp_toggle","serverName":"probe","enabled":true}}
{"subtype":"success","request_id":"probe-6"}
{"request_id":"probe-7","request":{"subtype":"mcp_reconnect","serverName":"probe"}}
{"subtype":"success","request_id":"probe-7"}
{"request_id":"probe-8","request":{"subtype":"side_question","question":"What is 2+2? Reply with one number."}}
{"subtype":"success","request_id":"probe-8","response":{"response":"4","synthetic":false}}
{"request_id":"probe-9","request":{"subtype":"stop_task","task_id":"nonexistent-probe"}}
{"subtype":"success","request_id":"probe-9","response":{}}
```

MCP 初始 `mcp_status` 为 connected。wire 的第 13（0 起点）项为 stream_event/message_start，14–20 项是三次 MCP 请求回应，60 项才是主回复 result，证明确在回复期间执行且主回复成功（Haiku，80 个整数，is_error:false，费用 USD 0.054562）。这是无正在执行 MCP 工具的 smoke，不声称覆盖所有工具中途停用行为。

`initialize.models` 的 default/opus 条目均有 `supportsFastMode:true`（resolvedModel `claude-opus-5-5`），Haiku 条目没有该字段；AIReins 不按模型名猜能力。没有发送 `/fast`，没有切换到 Opus，实际 Fast 收费/额度与切换由主会话在临时实例补验。

side_question 前主回复已完成，回包前另有 `system/control_request_progress {request_id:"probe-8",status:"started"}`，随后只回控制答案，没有 assistant/user/result 主线消息。AIReins 抑制侧问的控制进度、忽略迟到控制响应，HTTP 断开或超时取消请求。并发主回复侧问、实际取消效果尚未用真实模型探针覆盖，已做打桩回归，主会话补验。

不存在的 task ID 也返回 success/{}，所以 AIReins 必须先校验会话 backgroundTasks 名单，且不能根据 success 伪造任务已消失；真实后台任务停止需临时实例补验。


## 15. Claude MCP needs-auth 与 OAuth 控制（2026-10-16，CLI 2.1.300）

调查本机 ELF 中嵌入的 SDK JS（不是臆测请求名）：`mcpAuthenticate(serverName, redirectUri?)` 调用 `mcp_authenticate`；`mcpSubmitOAuthCallbackUrl(serverName, callbackUrl)` 调用 `mcp_oauth_callback_url`。本机 VSCode 扩展 2.1.290 的 `extension.js` 中同名 SDK 方法一致；没有另行安装 Agent SDK。CLI handler 给 `performMCPOAuthFlow` 指定 `skipBrowserOpen:true`，可先返回链接并在后台等待 OAuth；手动回调接受 code/error，验证 state，再等待 token 交换。以下**实发**结果来自临时 HOME / CLAUDE_CONFIG_DIR、本地 loopback 假 OAuth/MCP 服务，无真实登录、无模型请求、无浏览器、无 tencent-docs 请求。

| 请求 | 实际回应（公共封套同 §11） |
| --- | --- |
| `mcp_status`，临时用户配置中 `disabledMcpServers:["fixture"]` | success，`{mcpServers:[{name:"fixture",status:"disabled",config:{type:"http",url:"http://127.0.0.1:<port>/mcp"},scope:"user",source:"user"}]}` |
| `mcp_toggle {serverName:"fixture",enabled:false}` | success，无 payload |
| `mcp_toggle {serverName:"fixture",enabled:true}` | **error**，`error:"Server status: needs-auth"` |
| 紧接着 `mcp_status` | success，同一服务器已为 `status:"needs-auth"`；错误不代表状态未变 |
| `mcp_authenticate {serverName:"fixture"}` | success，`{authUrl:"http://127.0.0.1:<port>/authorize?…",requiresUserAction:true,callbackExpected:true,redirectScheme:"localhost",state:"<fixture-state>",callbackPort:<port>}`；假服务观察到 metadata discovery 与 client registration，无浏览器请求 |
| `mcp_oauth_callback_url {serverName:"fixture",callbackUrl:"http://localhost:<port>/callback?code=fixture-code&state=<fixture-state>"}` | success，无 payload；假服务观察到 token POST |

证据临时路径：`/tmp/aireins-mcp-probe-eY4x0B/wire.ndjson`、`/tmp/aireins-mcp-probe-zLvKkK/wire.ndjson`；摘要 `/tmp/aireins-mcp-probe2.log`、`/tmp/aireins-mcp-probe3.log`，只含假凭据。这些文件不随仓库提交。初次探针的配置放错路径，未发现服务器；改为 `CLAUDE_CONFIG_DIR/.claude.json` 后得到上述结果。

**验证界限**：没有复现用户真实 SessionStart hook 的首次打开时序；隔离配置的 disabled 初始状态正确。实际 CLI 的授权链接和手动回调已验证，后续重连未成功验证：假 MCP 夹具先误把 JSON-RPC `id:0` 当通知导致超时，修正后又把 HTTP GET 空 body 当 JSON 导致夹具退出；按连续失败限制停止该探针路径，未继续重试。已确认本次启动的 CLI PID 均已退出。当前会话重连后工具列表更新由独立 driver / HTTP / 前端夹具回归覆盖，不宣称 tencent-docs 实服授权或浏览器验收通过。

AIReins 仅开放上述白名单操作；错误与读回状态同时返回，旧 CLI 的 unsupported error 不隐藏，面板始终保留终端 `claude mcp login '<name>'` 兜底（同 cwd 授权后回到当前 worker 重连）。授权/回调响应不写 transcript 或全局配置；CLI 自己保存 OAuth 凭据。未使用 `mcp_clear_auth`，未提供任意控制协议转发。

## 跨目录续接实测（2026-11-05）

版本：Claude Code 2.1.317、Codex 0.166.0、Kimi 2.4.1。全部在隔离的 `CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `KIMI_CODE_HOME` 与临时 cwd 中进行，只复制认证凭据，探针结束即删除。

| CLI | 操作 | 结果 |
|---|---|---|
| Claude | 记录在目录 a，从 b 执行 `claude -p --resume <id>` | 成功，读到旧历史，模型报告 cwd 为 b；继续追加到 a 项目目录下的同一 jsonl，新行 `cwd` 为 b，旧行不变 |
| Claude | 把 jsonl 移到 b 的项目目录后从 b 续接 | 同样成功；AIReins 未采用，因为不需要写原生文件 |
| Codex | `thread/resume {threadId, cwd:b}` | 响应 `cwd` 与 `thread.cwd` 均为 b，shell `pwd` 为 b，`thread/read.cwd`、sqlite `threads.cwd` 更新为 b，新 `turn_context.cwd` 为 b；rollout 的 `session_meta.cwd` 保持 a |
| Kimi | `session/resume {sessionId, cwd:b}` | **返回成功但静默留在 a**：shell `pwd` 为 a，文件写进 a；`session/list` 仍为 a |
| Kimi | `session/fork {sessionId, cwd:b}` | 新会话的 `state.cwd` 与 shell 均为 a，同样不换目录 |
| Kimi | 改 `state.json` 的 `cwd` 为 b 后 `session/resume` | shell `pwd` 为 b，文件写进 b，`session/list` 显示 b；会话目录仍在 `wd_a_*`，`session_index.jsonl` 的 `workDir` 不变 |

未测：Kimi 自带 TUI 对改写后会话的展示；更旧 CLI 版本的跨目录续接。

## Antigravity CLI 1.5.9 ACP（2026-11-16）

官方入口 `agy acp`，逐行 JSON-RPC，`initialize.protocolVersion=1`。实测能力含 load/resume/list/close；`session/new` 返回 UUID、`configOptions` 和账号 tier。当前账号目录只返回其实际可用模型，不能从官方通用订阅表替代推断。

统一配置映射为 model/model、effort/thought_level、permissionMode/mode；审批选项为 default、accept-edits、auto、plan。`session/set_config_option` 的结果和 `config_option_update` 决定当前选项；不是把 `--model` 参数附在 ACP 启动命令上。所有修改仅会话级。

真实 Flash low 冒烟通过：首轮仅返回校验串，关闭 worker 后用同一 ID `session/resume`，第二轮仍能复述该串；`agent_message_chunk` 流式到达，`usage_update` 为 `{used,size}`，本机窗口 size=1048576。命令清单包含 compact 和来自共享 Skills 清单的技能。`user_message_chunk` 是 CLI 的输入回显，AIReins 不重复生成 user_message。

共享 ACP runtime 复用 Kimi 的 JSON-RPC、工具/权限/文件/终端闭环；两家单独映射配置 ID、来源标识和默认审批档位。Antigravity 运行中消息直接发送原生 `session/prompt`；2026-11-17 Flash low 实测两个请求都独立返回 `end_turn`，追加要求进入后续回复，因此不能假定第二次发送只有一个总应答。driver 计数所有在途请求，最后一个结束才 idle。Antigravity 与 Kimi 由 AIReins 为每次发送分配 `promptId`，写入发送、完成或失败事件，可在 ACP 响应倒序时独立结算耗时。Kimi 继续 FIFO。会话 `configSchema` 随启动、配置应答及配置通知传到前端，不再固定使用启动时全局候选。取消会回复未决标准审批为 cancelled，并清除对应 AIReins 闸门。

11-17 真实 Flash low 补验：文件工具写入成功；图片附件识别出 3 个红圆；原生 `/compact` 完成，随后仍能复述写入校验串；CLI 命令清单有 44 项、含共享 `refine-prompt`，未出现 OneSkill 旧备份命令。两次定向写入（工作区内及隔离目录外的指定测试文件）均未触发权限请求，因此真实审批卡仍待验；协议审批回归继续通过。真实浏览器/手机操作未执行，不把自动化映射检查当作真实页面验收。原生历史导入和原生单会话删除暂未接入，现有 native JSONL reader 明确跳过 Antigravity。

11-19 真实 1.5.12 委派 Codex 会话抓包观察：后台 `run_command`（如 `delegate codex`）在 `tool_call` 进入 `in_progress` 后，模型停止调工具等待完成时，`session/prompt` 会提前返回 `{stopReason:"end_turn", usage:{...}}`（此时该 `tool_call` 尚未 `completed`，且返回体无 `duration_ms` 字段）。后台命令完成后，CLI 在无新 `session/prompt` 下推送 `tool_call_update(status:"completed")`，并在数秒至二十余秒后自动唤醒（reactive wakeup）继续推送 `agent_thought_chunk` / `tool_call` / `agent_message_chunk`，每步结束均发送 `usage_update` 且不再返回新的 `turn_completed`。`invoke_subagent` 启动调用本身在 ~1–2 秒即返回 `completed` 且空 `content`，无独立子代理完成协议帧，子代理完成后经同一 reactive wakeup 路径唤醒主会话。AIReins 据此在 `AcpDriver`（仅 `antigravity`）维护在途工具、原生子代理有界保活（15 分钟上限）与「等待唤醒 / 已唤醒」两阶段收尾窗口并通过 `backgroundTasks` 保活，中断后建立失效边界屏蔽迟到通知，同时通过 `countActiveDispatchesBySession` 补充跨进程 `delegate` 运行态计数。

AIReins 按启动工具 ID 和各自到期时间记录原生子代理。子代理开始唤醒时固定要结算的条目，以免条目到期后误移除还在运行的子代理。ACP 唤醒帧没有子代理 ID，AIReins 在到期后再保留 15 分钟的归属记录，优先把无法归属的唤醒记入这些条目。待回报集合为空时仅保留归属记录，会话可以回到空闲。新 prompt 打断收尾计时器时，已收到迟到唤醒的过期条目当场结算。独立后台工具唤醒不消耗子代理条目。后台工具唤醒宽限跨并发 prompt 和等待期间新开的 prompt 保留原截止时刻，即使新 prompt 的 RPC 失败也继续等待。中断时 AIReins 为仍在途的工具补发 `tool_call_completed`，状态为 `cancelled`。工具进入终态后按工具 ID 过滤迟到通知及重复终态，直到 TTL 到期。

11-20 本机 CLI 日志中，`swarm` 的 `add` 成功结果包含 `status:"added"`、`name`、`model` 和 `conversation_id`，`kill` 成功结果包含 `status:"killed"` 和 `name`。二者都出现在带 `Completed At` 的 `GENERIC` 工具结果中。父会话的 `.system_generated/swarm/members.json` 按名称记录成员的角色、子会话 ID、`applied_model`、`phase` 和 `killed`。实际 Opus 5.5 High 的模型 ID 为 `claude-opus-5-5-high`。

12-19 真实 1.6.1 抓包：`ask_question` 发 `elicitation/create`（`mode:"form"`，带 `toolCallId`，`id` 为从 `"1"` 起的字符串）。`message` 为概述，如 `The agent has 3 questions.`；单选为 `qN:{type:"string",title:题干,oneOf:[{const:"1",title:选项}]}`，多选为 `{type:"array",title,items:{anyOf:[...]}}`，每题另有 `qN_other:{type:"string",title:"Other"}`，没有 `required`。回 `{action:"accept",content:{q1:"2",q2:["1","3"],q3_other:"自由文本"}}` 后，工具结果逐题返回选项原文或自由文本；回 `cancel` 时每题为 `User Skipped`。

12-19 同日复测其余三家的提问。Codex 0.179.0（gpt-6.3-astra）默认提供 `request_user_input_async`，工具立即返回 `{"accepted":true}`，问题只出现在 `item/completed` 的 `agentMessage`（`delivery:"async"`、`questions:[{title,options}]`，`id` 为 call ID），没有 delta；`send_message_to_user_async` 形状相同但 `questions` 为空。MCP 工具审批和 MCP server 自己的弹框都走 `mcpServer/elicitation/request`，前者 `_meta.codex_approval_kind="mcp_tool_call"` 且 `properties` 为空；`auto-review` 模式下审批自动通过，弹框仍需客户端回答。Kimi 2.10.1 在 `auto` 模式下禁止模型调用 AskUserQuestion，`default` 模式正常。Claude Code 2.1.353 中断时发 `control_cancel_request {request_id}` 撤回未答提问。

## AIReins 会话的 Muse 工具

Muse 接入启用时，Codex worker 用 `-c mcp_servers.aireins_muse.*` 传入本地 stdio 工具和审批范围。Claude worker 用 `--mcp-config` 和 `--allowedTools`。Antigravity 在 ACP `session/new` / `session/resume` 的 `mcpServers` 传入同一个 stdio 工具。Antigravity 1.5.19 的 ACP 仍会发 `session/request_permission`。客户端在用户已开启项目授权、ACP session ID 匹配、`toolCall.name` 精确对应 Muse 且 CLI 提供 `allow_once` 时，按该授权回应；规划模式不批准提交。两种工具只有 `submit` 和 `status`。AIReins 用本机回环接口校验会话身份与项目授权，浏览器连接由主进程持有。
