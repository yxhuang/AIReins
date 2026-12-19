import { promptLike } from "./question-form.js";
import { claudeMuseArgs, museMcpEnv } from "../muse-mcp-config.js";
import { proxyEnvironment } from "../proxy-env.js";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { closeSync, fstatSync, openSync, readFileSync, readSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import type {
  DriverConfigSchema,
  PermissionDecision,
  QuestionAnswers,
  SessionConfig,
  UnifiedCommand,
  UserMessageInput,
} from "../types.js";
import { BaseDriver, mentionFallbackNote, parseJsonLine, tryReadMentionText, userMessageText, withTimeout } from "./base.js";
import { readClaudeEffectiveSettings, setClaudeModelIds } from "../claude-settings.js";
import { loadPrefs } from "../prefs.js";
import type { RemoteControlState } from "../types.js";
import { supportsClaudeFastMode, type McpAction, type SideQuestionInput } from "../session-menu.js";

interface ClaudePermission {
  protocolRequestId: string;
  toolName: string;
  input: unknown;
}

interface PendingConfigRequest {
  mode: string;
  resolve(config: SessionConfig): void;
  reject(error: Error): void;
}

interface PendingCommandRequest {
  resolve(response: unknown): void;
  reject(error: Error): void;
}

/** Stream-json replays local input and also carries synthetic CLI/user records. */
function isHumanRemoteUser(message: Record<string, any>, text: string): boolean {
  const records = [message, message.message].filter(
    (value): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value),
  );
  for (const record of records) {
    if (typeof record.parent_tool_use_id === "string" && record.parent_tool_use_id.trim()) return false;
    if (["isSynthetic", "isMeta", "isCompactSummary", "isVisibleInTranscriptOnly", "isSidechain"]
      .some((key) => record[key] === true)) return false;
  }
  // 「[Request interrupted by user…]」是 CLI 打断后自己写回的标记，不是远程消息。
  return !/^(?:Base directory for this skill:|\[Request interrupted by user|<(?:command-(?:name|message|args)|local-command-(?:stdout|caveat)|system-reminder|skill(?:s_instructions|-instructions)?|task-notification|ide_(?:selection|opened_file))\b)/i
    .test(text.trimStart());
}

const CLAUDE_MODEL_FALLBACKS: Record<string, string> = {
  fable: "Fable（最新）",
  opus: "Opus（最新）",
  sonnet: "Sonnet（最新）",
  haiku: "Haiku（最新）",
};

/** Only the four selectable aliases are relabeled; protocol IDs remain unchanged. */
export function deriveClaudeModelLabels(models: unknown): Record<string, string> {
  if (!Array.isArray(models)) return {};
  const labels: Record<string, string> = {};
  let newestFable: number[] | undefined;
  const compareVersions = (a: number[], b: number[]) => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const difference = (a[i] ?? 0) - (b[i] ?? 0);
      if (difference !== 0) return difference;
    }
    return 0;
  };
  for (const model of models) {
    if (!model || typeof model !== "object") continue;
    const item = model as Record<string, unknown>;
    const value = item.value;
    if (value === "default") continue;
    const alias = value === "opus" || value === "sonnet" || value === "haiku"
      ? value
      : value === "fable" || (typeof value === "string" && value.startsWith("claude-fable-"))
        || (typeof item.displayName === "string" && /^Fable(?: \d+(?:\.\d+)*)?$/.test(item.displayName))
        || (typeof item.resolvedModel === "string" && item.resolvedModel.startsWith("claude-fable-"))
        ? "fable"
        : undefined;
    if (!alias) continue;
    const name = alias[0].toUpperCase() + alias.slice(1);
    const displayMatch = typeof item.displayName === "string"
      ? item.displayName.match(new RegExp(`^${name} (\\d+(?:\\.\\d+)*)$`))
      : null;
    const descriptionMatch = typeof item.description === "string"
      ? item.description.match(new RegExp(`^${name} (\\d+(?:\\.\\d+)*)\\s*(?:·|$)`))
      : null;
    const version = (displayMatch ?? descriptionMatch)?.[1];
    if (!version) continue;
    if (alias === "fable") {
      const parts = version.split(".").map(Number);
      if (newestFable && compareVersions(parts, newestFable) <= 0) continue;
      newestFable = parts;
    }
    labels[alias] = `${name} ${version}`;
  }
  return labels;
}

export function updateClaudeModelLabels(models: unknown): void {
  setClaudeModelIds(models);
  const labels = deriveClaudeModelLabels(models);
  const option = CLAUDE_CONFIG_SCHEMA.options.find((item) => item.id === "model");
  for (const entry of option?.values ?? []) {
    if (entry.value && Object.hasOwn(CLAUDE_MODEL_FALLBACKS, entry.value)) {
      entry.label = labels[entry.value] ?? CLAUDE_MODEL_FALLBACKS[entry.value];
    }
  }
}

/** Startup probe sends only initialize, with no user turn. Failure leaves static labels intact. */
export async function probeClaudeModelLabels(cwd: string): Promise<void> {
  await new Promise<void>((resolve) => {
    const env = proxyEnvironment();
    delete env.CLAUDE_CODE_ENTRYPOINT;
    const child = spawn("claude", [
      "-p", "--input-format", "stream-json", "--output-format", "stream-json",
      "--verbose", "--permission-prompt-tool", "stdio",
    ], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    child.stderr.resume();
    const requestId = randomUUID();
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill("SIGTERM");
      resolve();
    };
    const timer = setTimeout(finish, 8_000);
    child.on("error", finish);
    child.on("close", finish);
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = parseJsonLine(line);
      if (message?.type !== "control_response" || message.response?.request_id !== requestId) return;
      if (message.response?.subtype === "success") {
        updateClaudeModelLabels(message.response.response?.models);
      }
      finish();
    });
    child.stdin.on("error", finish);
    child.stdin.write(`${JSON.stringify({
      type: "control_request", request_id: requestId, request: { subtype: "initialize" },
    })}\n`);
  });
}

export const CLAUDE_CONFIG_SCHEMA: DriverConfigSchema = {
  source: "Claude Code CLI flags and stream-json control protocol",
  options: [
    {
      id: "model",
      name: "模型",
      values: [
        { value: null, label: "跟随 Claude 配置" },
        { value: "fable", label: "Fable（最新）" },
        { value: "opus", label: "Opus（最新）" },
        { value: "sonnet", label: "Sonnet（最新）" },
        { value: "haiku", label: "Haiku（最新）" },
      ],
      default: null,
      mutable: true,
      mutableVia: "control",
    },
    {
      id: "effort",
      name: "推理强度",
      values: [
        { value: null, label: "跟随 Claude 配置" },
        ...["low", "medium", "high", "xhigh", "max"].map((value) => ({ value, label: value })),
      ],
      default: null,
      mutable: true,
      mutableVia: "control",
    },
    {
      id: "permissionMode",
      name: "审批模式",
      values: [
        { value: "manual", label: "Manual" },
        { value: "acceptEdits", label: "Accept Edits" },
        { value: "auto", label: "Auto" },
        { value: "plan", label: "Plan" },
        { value: "dontAsk", label: "Don't Ask" },
        { value: "bypassPermissions", label: "Bypass Permissions" },
      ],
      default: "auto",
      mutable: true,
    },
  ],
};

export function claudeLaunchArgs(config: SessionConfig, resumeSessionId?: string): string[] {
  const args = [
    "--print",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--replay-user-messages",
    "--permission-mode", config.permissionMode ?? "auto",
    "--permission-prompt-tool", "stdio",
  ];
  if (resumeSessionId) args.push("--resume", resumeSessionId);
  if (config.model) args.push("--model", config.model);
  if (config.effort) args.push("--effort", config.effort);
  return args;
}

export class ClaudeDriver extends BaseDriver {
  readonly kind = "claude" as const;
  private readonly pendingPermissions = new Map<string, ClaudePermission>();
  private readonly pendingConfigRequests = new Map<string, PendingConfigRequest>();
  private readonly pendingCommandRequests = new Map<string, PendingCommandRequest>();
  private readonly toolBlocks = new Map<number, { id: string; name: string; partialInput: string }>();
  private commands: UnifiedCommand[] = [];
  private reportedNativeSessionId?: string;
  private refreshingCommands?: Promise<void>;
  private remoteControl: RemoteControlState = { status: "disconnected" };
  private remoteRequest?: { id: string; resolve: (state: RemoteControlState) => void; reject: (error: Error) => void };
  private readonly localUserEchoes: string[] = [];
  /** 回合进行中发出、CLI 尚未回显的插话。赶不上当前回合的工具间隙时，CLI 会在 result 之后另起一轮处理它。 */
  private readonly steersAwaitingEcho: string[] = [];
  private steerEchoedSinceResult = false;
  private steerCarried = false;
  private turnActive = false;
  /** 本轮已发过 interrupt：随后的 error_during_execution 是用户打断，不是会话出错。 */
  private interruptRequested = false;
  private menuModels: unknown;
  private menuReportedModel?: string;
  private readonly sideRequestIds = new Set<string>();
  private titleWatcher?: FSWatcher;
  private titleWatchTimeout?: NodeJS.Timeout;
  private titleReadDebounce?: NodeJS.Timeout;
  private foundNativeAiTitle = false;

  private nativeTitlePath(): string | undefined {
    const id = this.reportedNativeSessionId;
    if (!id || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return undefined;
    // 换目录续接时 Claude 继续写原项目目录下的文件。
    const cwd = this.nativeCwd ?? this.cwd;
    let slug = cwd.replace(/[^a-zA-Z0-9]/g, "-");
    if (slug.length > 200) {
      let hash = 0;
      for (let index = 0; index < cwd.length; index++) hash = (hash << 5) - hash + cwd.charCodeAt(index) | 0;
      slug = `${slug.slice(0, 200)}-${Math.abs(hash).toString(36)}`;
    }
    const root = process.env.WORKBENCH_CLAUDE_HISTORY_DIR
      || join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
    return join(root, slug, `${id}.jsonl`);
  }

  private readNativeTitle(): void {
    if (this.foundNativeAiTitle) return;
    const path = this.nativeTitlePath();
    if (!path) return;
    try {
      const fd = openSync(path, "r");
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) return;
        const start = Math.max(0, stat.size - 256 * 1024);
        const buffer = Buffer.alloc(stat.size - start);
        const count = readSync(fd, buffer, 0, buffer.length, start);
        const lines = buffer.subarray(0, count).toString("utf8").split("\n");
        if (start > 0) lines.shift();
        for (const line of lines.reverse()) {
          const record = parseJsonLine(line);
          if (record?.type !== "ai-title" || record.sessionId !== this.reportedNativeSessionId
            || typeof record.aiTitle !== "string" || !record.aiTitle.trim()) continue;
          this.foundNativeAiTitle = true;
          this.closeTitleWatcher();
          this.callbacks.metadata({ nativeTitle: record.aiTitle, nativeTranscriptPath: path });
          break;
        }
      } finally { closeSync(fd); }
    } catch { /* CLI may not have created or flushed its native record yet. */ }
  }

  private watchNativeTitle(): void {
    this.readNativeTitle();
    if (this.foundNativeAiTitle || this.titleWatcher) return;
    const path = this.nativeTitlePath();
    if (!path) return;
    try {
      this.titleWatcher = watch(path, { persistent: false }, () => {
        if (this.titleReadDebounce) clearTimeout(this.titleReadDebounce);
        this.titleReadDebounce = setTimeout(() => this.readNativeTitle(), 75);
        this.titleReadDebounce.unref();
      });
      this.titleWatcher.on("error", () => this.closeTitleWatcher());
      this.titleWatchTimeout = setTimeout(() => this.closeTitleWatcher(), 30_000);
      this.titleWatchTimeout.unref();
      this.readNativeTitle(); // Cover an append between the first read and watch registration.
      // macOS FSEvents starts listening asynchronously after watch() returns; re-read once to cover that gap.
      setTimeout(() => this.readNativeTitle(), 500).unref();
    } catch { /* Exact file absent: leave the next turn to retry, never scan other sessions. */ }
  }

  private closeTitleWatcher(): void {
    this.titleWatcher?.close();
    this.titleWatcher = undefined;
    if (this.titleWatchTimeout) clearTimeout(this.titleWatchTimeout);
    if (this.titleReadDebounce) clearTimeout(this.titleReadDebounce);
    this.titleWatchTimeout = this.titleReadDebounce = undefined;
  }

  protected handleProcessExit(): void { this.closeTitleWatcher(); }

  async stop(): Promise<void> {
    this.closeTitleWatcher();
    await super.stop();
  }

  async start(): Promise<void> {
    this.config = {
      thinkingLevel: this.config.thinkingLevel ?? "default_on",
      model: this.config.model ?? null,
      effort: this.config.effort ?? null,
      permissionMode: this.config.permissionMode ?? "auto",
    };
    this.validateConfig(this.config);
    const args = claudeLaunchArgs(this.config, this.resumeSessionId);
    if (this.museMcp) args.push(...claudeMuseArgs());
    const env = this.museMcp ? museMcpEnv(this.museMcp) : { ...process.env };
    delete env.CLAUDE_CODE_ENTRYPOINT;
    const entrypoint = loadPrefs().claudeCodeEntrypoint;
    if (entrypoint) env.CLAUDE_CODE_ENTRYPOINT = entrypoint;
    // Same tool set as the VSCode extension, so a session resumed on either side sees identical tools.
    env.CLAUDE_CODE_ENABLE_TASKS = "0";
    env.MCP_CONNECTION_NONBLOCKING = "true";
    // Inherited when AIReins is started from a VSCode terminal; AIReins is not an IDE host.
    delete env.CLAUDE_CODE_SSE_PORT;
    // Hooks can identify workers that reload native history before sending.
    delete env.CC_FORK_GUARD;
    env.WORKBENCH_WORKER = "1";
    this.spawnProcess("claude", args, { env });
    try {
      await this.refreshCommands();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.callbacks.emit("raw_event", {
        source: "claude",
        warning: `无法枚举 Claude 命令：${message}`,
      });
      if (this.resumeSessionId) throw new Error(`Claude 续接 worker 初始化失败：${message}`);
    }
    // CLI 会话续接不会恢复 control_request 的覆盖；每次 worker 初始化都重发。
    await this.setConfig({ thinkingLevel: this.config.thinkingLevel });
    this.callbacks.metadata({ config: { ...this.config } });
    this.callbacks.status("idle");
    if (readClaudeEffectiveSettings(this.cwd).remoteControlAtStartup) {
      void this.setRemoteControl(true).catch(() => undefined);
    }
  }

  async setRemoteControl(enabled: boolean): Promise<RemoteControlState> {
    if (this.remoteRequest) throw new Error("Remote Control 切换正在进行中");
    if (enabled && this.remoteControl.status === "connected") return this.remoteControl;
    if (!enabled && this.remoteControl.status === "disconnected") return this.remoteControl;
    this.updateRemoteControl({ status: enabled ? "connecting" : "disconnecting" });
    const id = randomUUID();
    const pending = new Promise<RemoteControlState>((resolve, reject) => {
      this.remoteRequest = { id, resolve, reject };
    });
    try {
      this.send({ type: "control_request", request_id: id, request: { subtype: "remote_control", enabled } });
      return await withTimeout(pending, 15_000, "Claude remote_control");
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.updateRemoteControl({ status: "error", reason });
      throw error;
    } finally {
      this.remoteRequest = undefined;
    }
  }

  private updateRemoteControl(state: RemoteControlState): void {
    this.remoteControl = state;
    this.callbacks.metadata({ remoteControl: state });
  }

  getConfigSchema(): DriverConfigSchema {
    return CLAUDE_CONFIG_SCHEMA;
  }

  async setConfig(config: SessionConfig): Promise<SessionConfig> {
    this.validateConfig({ ...this.config, ...config });
    const updated = { ...config };
    if (config.thinkingLevel !== undefined) {
      await this.requestControl({ subtype: "set_max_thinking_tokens", max_thinking_tokens: config.thinkingLevel === "off" ? 0 : 31999,
        ...(config.thinkingLevel === "default_on" ? { thinking_display: null } : {}) });
    }
    if (config.model !== undefined) {
      await this.requestControl({ subtype: "set_model", model: config.model });
      this.menuReportedModel = undefined;
    }
    if (config.effort !== undefined) {
      await this.requestControl({ subtype: "apply_flag_settings", settings: { effortLevel: config.effort } });
    }
    if (config.permissionMode !== undefined) {
      updated.permissionMode = (await this.setPermissionMode(config.permissionMode)).permissionMode;
    }
    this.config = { ...this.config, ...updated };
    return updated;
  }

  private async setPermissionMode(mode: SessionConfig["permissionMode"]): Promise<SessionConfig> {
    const config = { permissionMode: mode };
    if (!config.permissionMode) throw new Error("Claude set_config 缺少 permissionMode");
    const option = CLAUDE_CONFIG_SCHEMA.options.find((item) => item.id === "permissionMode");
    if (!option?.values.some((item) => item.value === config.permissionMode)) {
      throw new Error(`Claude permissionMode 不合法：${config.permissionMode}`);
    }
    const requestId = randomUUID();
    const result = new Promise<SessionConfig>((resolve, reject) => {
      this.pendingConfigRequests.set(requestId, {
        mode: config.permissionMode!,
        resolve,
        reject,
      });
      const protocolMode = config.permissionMode === "manual" ? "default" : config.permissionMode;
      this.send({
        type: "control_request",
        request_id: requestId,
        request: { subtype: "set_permission_mode", mode: protocolMode },
      });
    });
    try {
      return await withTimeout(result, 15_000, "Claude set_permission_mode");
    } finally {
      this.pendingConfigRequests.delete(requestId);
    }
  }

  async sendUserMessage(message: UserMessageInput): Promise<void> {
    const content: Record<string, unknown>[] = [];
    let text = userMessageText(message);
    const fallbackNotes: string[] = [];
    const attachments: Record<string, unknown>[] = [];
    for (const mention of message.mentions ?? []) {
      if (mention.type === "image") {
        attachments.push({
          type: "image",
          source: {
            type: "base64",
            media_type: mention.mimeType,
            data: readFileSync(mention.path).toString("base64"),
          },
        });
        continue;
      }
      const mentionText = tryReadMentionText(mention);
      if (mentionText === null) {
        fallbackNotes.push(mentionFallbackNote(mention.path));
        continue;
      }
      attachments.push({
        type: "document",
        source: {
          type: "text",
          media_type: "text/plain",
          data: mentionText,
        },
        title: mention.name ?? basename(mention.path),
      });
    }
    if (fallbackNotes.length > 0) {
      text = `${text ? `${text}\n` : ""}${fallbackNotes.join("\n")}`;
    }
    if (text) content.push({ type: "text", text });
    content.push(...attachments);
    if (this.turnActive && text) this.steersAwaitingEcho.push(text);
    if (!this.turnActive) this.interruptRequested = false;
    this.turnActive = true;
    this.callbacks.status("running");
    if (text) {
      this.localUserEchoes.push(text);
      if (this.localUserEchoes.length > 20) this.localUserEchoes.shift();
    }
    this.send({
      type: "user",
      message: { role: "user", content },
    });
  }

  async resolvePermission(
    requestId: string,
    decision: PermissionDecision,
    updatedInput?: unknown,
    questionAnswers?: QuestionAnswers,
  ): Promise<void> {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending) throw new Error(`Claude permission_request 不存在：${requestId}`);
    const allow = decision === "allow" || decision === "always";
    let resolvedInput = updatedInput ?? pending.input;
    if (questionAnswers !== undefined) {
      if (!allow) throw new Error("Claude questionAnswers 只能与 allow 或 always 一起发送");
      if (pending.toolName !== "AskUserQuestion") {
        throw new Error(`Claude ${pending.toolName} 不接受 questionAnswers`);
      }
      if (!pending.input || typeof pending.input !== "object" || Array.isArray(pending.input)) {
        throw new Error("Claude AskUserQuestion 入参不是 JSON 对象");
      }
      const input = pending.input as Record<string, unknown>;
      if (!Array.isArray(input.questions)) throw new Error("Claude AskUserQuestion 入参缺少 questions");
      const questionTexts = new Set(input.questions.flatMap((question): string[] => {
        if (!question || typeof question !== "object") return [];
        const text = (question as Record<string, unknown>).question;
        return typeof text === "string" ? [text] : [];
      }));
      for (const question of Object.keys(questionAnswers)) {
        if (!questionTexts.has(question)) {
          throw new Error(`questionAnswers 的 key 必须逐字匹配问题文本：${question}`);
        }
      }
      resolvedInput = { ...input, answers: questionAnswers };
    }
    const response: Record<string, unknown> = allow
      ? { behavior: "allow", updatedInput: resolvedInput }
      : { behavior: "deny", message: "用户拒绝了此操作" };
    this.send({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: pending.protocolRequestId,
        response,
      },
    });
    this.pendingPermissions.delete(requestId);
  }

  async interrupt(): Promise<void> {
    this.steersAwaitingEcho.length = 0;
    this.steerCarried = false;
    this.interruptRequested = true;
    this.send({
      type: "control_request",
      request_id: randomUUID(),
      request: { subtype: "interrupt" },
    });
  }

  protected handleStdoutLine(line: string): void {
    const message = parseJsonLine(line);
    if (!message) {
      this.callbacks.emit("raw_event", { source: "stdout", raw: line });
      return;
    }
    if (message.type === "system" && message.subtype === "session_title_changed"
      && this.reportedNativeSessionId && typeof message.session_id === "string"
      && message.session_id !== this.reportedNativeSessionId) return;
    if (message.type === "system" && message.subtype === "control_request_progress"
      && this.sideRequestIds.has(String(message.request_id))) return;
    if (typeof message.session_id === "string" && message.session_id !== this.reportedNativeSessionId) {
      this.closeTitleWatcher();
      this.foundNativeAiTitle = false;
      this.reportedNativeSessionId = message.session_id;
      this.callbacks.metadata({ nativeSessionId: message.session_id });
      this.readNativeTitle();
    }

    if (message.type === "system" && message.subtype === "init") {
      if (typeof message.model === "string") this.menuReportedModel = message.model;
      const effectiveConfig = {
        ...(typeof message.model === "string"
          ? { model: { value: message.model, source: "init" as const } }
          : {}),
        ...(typeof message.effort === "string"
          ? { effort: { value: message.effort, source: "init" as const } }
          : {}),
      };
      if (typeof message.permissionMode === "string") {
        this.config.permissionMode = message.permissionMode === "default" ? "manual" : message.permissionMode;
      }
      this.callbacks.metadata({
        nativeSessionId: typeof message.session_id === "string" ? message.session_id : undefined,
        config: { permissionMode: this.config.permissionMode },
        effectiveConfig,
      });
      if (Object.keys(effectiveConfig).length > 0) {
        this.callbacks.emit("config_updated", {
          effectiveFrom: "current_turn",
          reportedBy: "system/init",
        });
      }
      if (this.commands.length === 0 && Array.isArray(message.slash_commands)) {
        this.updateCommands(message.slash_commands.map((name: unknown) => ({ name })));
      }
      return;
    }

    if (message.type === "system" && message.subtype === "session_title_changed") {
      if (typeof message.title === "string" && message.title.trim()) {
        this.callbacks.metadata({ nativeTitle: message.title });
      }
      return;
    }

    if (message.type === "system" && message.subtype === "commands_changed") {
      void this.refreshCommands().catch((error) => this.callbacks.emit("raw_event", {
        source: "claude",
        warning: `Claude 命令表刷新失败：${error instanceof Error ? error.message : String(error)}`,
      }));
      return;
    }

    if (message.type === "system" && message.subtype === "background_tasks_changed") {
      const tasks: Array<Record<string, unknown>> = Array.isArray(message.tasks) ? message.tasks : [];
      this.callbacks.metadata({
        backgroundTasks: tasks.map((task) => ({
          id: String(task.task_id ?? ""),
          type: String(task.task_type ?? ""),
          description: String(task.description ?? ""),
        })),
      });
      return;
    }

    if (message.type === "system" && message.subtype === "bridge_state") {
      const state = String(message.state ?? "unknown");
      if (state === "failed" && ["connecting", "connected", "reconnecting"].includes(this.remoteControl.status)) {
        const reason = String(message.error ?? "Remote Control bridge 连接失败");
        this.remoteRequest?.reject(new Error(reason));
        this.remoteRequest = undefined;
        this.updateRemoteControl({ status: "error", reason });
      } else if (state === "connected") {
        if (this.remoteControl.sessionUrl) this.updateRemoteControl({ status: "connected", sessionUrl: this.remoteControl.sessionUrl });
      } else if (this.remoteControl.status === "connected" || this.remoteControl.status === "reconnecting") {
        this.updateRemoteControl({ status: "reconnecting", reason: `bridge_state: ${state}`, sessionUrl: this.remoteControl.sessionUrl });
      } else if (state !== "ready" && this.remoteControl.status === "connecting") {
        this.updateRemoteControl({ status: "connecting", reason: `bridge_state: ${state}` });
      }
      return;
    }

    if (message.type === "control_response") {
      const requestId = String(message.response?.request_id ?? "");
      if (this.remoteRequest?.id === requestId) {
        const pending = this.remoteRequest;
        this.remoteRequest = undefined;
        if (message.response?.subtype !== "success") {
          pending.reject(new Error(String(message.response?.error ?? "Claude remote_control 失败")));
        } else {
          const url = message.response?.response?.session_url;
          const state: RemoteControlState = url
            ? { status: "connected", sessionUrl: String(url) }
            : { status: "disconnected" };
          if (this.remoteControl.status === "connecting" && !url) {
            pending.reject(new Error("Remote Control 已开启但未返回 session_url"));
          } else {
            this.updateRemoteControl(state);
            pending.resolve(state);
          }
        }
        return;
      }
      const pending = this.pendingConfigRequests.get(requestId);
      if (pending) {
        this.pendingConfigRequests.delete(requestId);
        if (message.response?.subtype === "success") {
          const responseMode = String(message.response?.response?.mode ?? pending.mode);
          this.config.permissionMode = responseMode === "default" ? "manual" : responseMode;
          const current = { permissionMode: this.config.permissionMode };
          this.callbacks.metadata({ config: current });
          pending.resolve(current);
        } else {
          pending.reject(new Error(message.response?.error ?? "Claude set_permission_mode 失败"));
        }
        return;
      }
      const pendingCommands = this.pendingCommandRequests.get(requestId);
      if (pendingCommands) {
        this.pendingCommandRequests.delete(requestId);
        if (message.response?.subtype === "success") {
          pendingCommands.resolve(message.response?.response);
        } else {
          pendingCommands.reject(new Error(message.response?.error ?? "Claude control_request 失败"));
        }
        return;
      }
    }

    if (message.type === "control_request" && message.request?.subtype === "can_use_tool") {
      const requestId = String(message.request_id);
      this.pendingPermissions.set(requestId, {
        protocolRequestId: requestId,
        toolName: String(message.request.tool_name ?? ""),
        input: message.request.input,
      });
      const isUserQuestion = message.request.tool_name === "AskUserQuestion"
        && message.request.input
        && typeof message.request.input === "object"
        && Array.isArray(message.request.input.questions);
      this.callbacks.emit("permission_request", {
        requestId,
        gate: "control_request",
        toolName: message.request.tool_name,
        displayName: message.request.display_name,
        description: message.request.description,
        toolCallId: message.request.tool_use_id,
        input: message.request.input,
        permissionSuggestions: message.request.permission_suggestions ?? [],
        ...(isUserQuestion ? {
          interactionType: "ask_user_question",
          questionProtocol: "claude_updated_input_answers_v1",
          questions: message.request.input.questions,
        } : {}),
      });
      return;
    }

    if (message.type === "control_cancel_request") {
      // 停止回合或在别处作答后 CLI 撤回请求；不收尾则会话会一直被这张卡片挡住。
      const requestId = String(message.request_id);
      if (this.pendingPermissions.delete(requestId)) this.callbacks.emit("permission_resolved", { requestId, decision: "deny" });
      return;
    }

    if (message.type === "control_request") {
      this.send({ type: "control_response", response: {
        subtype: "error", request_id: message.request_id,
        error: `不支持的 Claude control_request: ${String(message.request?.subtype ?? "unknown")}`,
      } });
      this.callbacks.emit("raw_event", { source: "claude", raw: message, unsupportedPrompt: String(message.request?.subtype ?? "unknown") });
      return;
    }

    if (message.type === "stream_event") {
      this.handleStreamEvent(message.event ?? {});
      return;
    }

    if (message.type === "user" && Array.isArray(message.message?.content)) {
      const userText = message.message.content.filter((item: Record<string, unknown>) => item?.type === "text" && typeof item.text === "string")
        .map((item: Record<string, unknown>) => item.text as string).join("\n");
      if (userText && isHumanRemoteUser(message, userText)) {
        const index = this.localUserEchoes.indexOf(userText);
        if (index >= 0) {
          this.localUserEchoes.splice(index, 1);
          const steer = this.steersAwaitingEcho.indexOf(userText);
          if (steer >= 0) {
            this.steersAwaitingEcho.splice(steer, 1);
            this.steerEchoedSinceResult = true;
          }
        } else if (["connected", "reconnecting", "connecting"].includes(this.remoteControl.status)) {
          this.callbacks.emit("user_message", { text: userText, source: "remote_control" });
          this.turnActive = true;
          this.callbacks.status("running");
        }
      }
      for (const content of message.message.content) {
        if (content?.type === "tool_result") {
          this.callbacks.emit("tool_call_completed", {
            toolCallId: content.tool_use_id,
            result: content.content,
            isError: Boolean(content.is_error),
          });
        }
      }
      return;
    }

    if (message.type === "result") {
      this.watchNativeTitle();
      if (message.usage || message.modelUsage) {
        this.callbacks.emit("usage_updated", {
          usage: message.usage ?? {},
          modelUsage: message.modelUsage ?? {},
          costUsd: message.total_cost_usd,
        });
      }
      const interrupted = this.interruptRequested && message.subtype !== "success";
      this.interruptRequested = false;
      this.callbacks.emit("turn_completed", {
        subtype: message.subtype,
        result: message.result,
        isError: Boolean(message.is_error),
        stopReason: message.stop_reason,
        ...(typeof message.duration_ms === "number" && Number.isFinite(message.duration_ms) && message.duration_ms >= 0
          ? { durationMs: Math.round(message.duration_ms) } : {}),
        ...(typeof message.duration_api_ms === "number" && Number.isFinite(message.duration_api_ms) && message.duration_api_ms >= 0
          ? { apiDurationMs: Math.round(message.duration_api_ms) } : {}),
        ...(interrupted ? { interrupted: true } : {}),
      });
      // 未回显的插话会由 CLI 紧接着另起一轮跑，保持 running：误判 idle 时下一次发送会走
      // refreshBeforeSend，把 CLI 自己排队写入的消息当成别处续聊而重启 worker。
      // 连续一整轮都没有插话被回显，视为回显不会来了（如被 CLI 改写的命令），放弃等待。
      if (this.steersAwaitingEcho.length > 0 && (!this.steerCarried || this.steerEchoedSinceResult)) {
        this.steerCarried = true;
        this.steerEchoedSinceResult = false;
        this.callbacks.status("running");
        return;
      }
      this.steersAwaitingEcho.length = 0;
      this.steerCarried = false;
      this.steerEchoedSinceResult = false;
      this.turnActive = false;
      this.callbacks.status(message.is_error && !interrupted ? "error" : "idle");
      return;
    }

    const known = new Set(["system", "assistant", "rate_limit_event", "control_response"]);
    if (!known.has(String(message.type))) {
      this.callbacks.emit("raw_event", { source: "claude", raw: message, ...promptLike(message.type) });
    }
  }

  private handleStreamEvent(event: Record<string, any>): void {
    const index = Number(event.index ?? -1);
    if (event.type === "content_block_start") {
      const block = event.content_block ?? {};
      if (block.type === "tool_use") {
        this.toolBlocks.set(index, { id: block.id, name: block.name, partialInput: "" });
        this.callbacks.emit("tool_call_started", {
          toolCallId: block.id,
          toolName: block.name,
          input: block.input ?? {},
        });
      }
      return;
    }
    if (event.type === "content_block_delta") {
      const delta = event.delta ?? {};
      if (delta.type === "text_delta") {
        this.callbacks.emit("agent_text_delta", { text: delta.text ?? "" });
      } else if (delta.type === "thinking_delta") {
        this.callbacks.emit("thought_delta", { text: delta.thinking ?? "" });
      } else if (delta.type === "input_json_delta") {
        const tool = this.toolBlocks.get(index);
        if (tool) {
          tool.partialInput += delta.partial_json ?? "";
          // SessionManager 对 Claude 的纯 partialInput 更新节流，并仅通过 WS 临时广播。
          this.callbacks.emit("tool_call_updated", {
            toolCallId: tool.id,
            partialInput: tool.partialInput,
          });
        }
      }
      return;
    }
    if (event.type === "content_block_stop") {
      const tool = this.toolBlocks.get(index);
      if (tool) {
        let input: unknown = tool.partialInput;
        try { input = JSON.parse(tool.partialInput); } catch { /* partial input remains readable text */ }
        this.callbacks.emit("tool_call_updated", { toolCallId: tool.id, input, inputComplete: true });
        this.toolBlocks.delete(index);
      }
    }
  }

  private validateConfig(config: SessionConfig): void {
    for (const [id, value] of Object.entries(config)) {
      if (value === undefined) continue;
      if (id === "thinkingLevel" && (value === "off" || value === "default_on")) continue;
      const option = CLAUDE_CONFIG_SCHEMA.options.find((item) => item.id === id);
      if (!option?.values.some((item) => item.value === value)) {
        throw new Error(`Claude ${id} 不合法：${value}`);
      }
    }
  }

  /** 「/」菜单的只读查看：与 VSCode 扩展同一批 control_request（2.1.285 实测，见 PROTOCOL-NOTES §10）。 */
  async queryInfo(subtype: string): Promise<unknown> {
    if (subtype === "menu_capabilities") return { supportsFastMode: supportsClaudeFastMode(this.menuModels,
      this.config.model ?? this.menuReportedModel ?? readClaudeEffectiveSettings(this.cwd).model) };
    return this.requestControl({ subtype });
  }

  private async requestControl(request: { subtype: string; [key: string]: unknown }, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw new Error("请求已取消");
    const { subtype } = request;
    const requestId = randomUUID();
    if (subtype === "side_question") {
      this.sideRequestIds.add(requestId);
      if (this.sideRequestIds.size > 32) this.sideRequestIds.delete(this.sideRequestIds.values().next().value!);
    }
    let abort: (() => void) | undefined;
    const result = new Promise<unknown>((resolve, reject) => {
      this.pendingCommandRequests.set(requestId, { resolve, reject });
      this.send({ type: "control_request", request_id: requestId, request });
      abort = () => {
        reject(new Error("请求已取消"));
        this.cancelControl(requestId);
      };
      signal?.addEventListener("abort", abort, { once: true });
    });
    try {
      return await withTimeout(result, subtype === "side_question" ? 60_000 : ["reload_plugins", "mcp_reconnect", "mcp_toggle", "mcp_authenticate", "mcp_oauth_callback_url"].includes(subtype) ? 30_000 : 15_000, `Claude ${subtype}`);
    } catch (error) {
      if (subtype === "side_question" && !signal?.aborted) this.cancelControl(requestId);
      throw error;
    } finally {
      if (abort) signal?.removeEventListener("abort", abort);
      this.pendingCommandRequests.delete(requestId);
    }
  }

  /** worker 已退出时 stdin 关闭，send 会同步抛错；取消是尽力而为，不能让异常逃出 abort 监听器。 */
  private cancelControl(requestId: string): void {
    try { this.send({ type: "control_cancel_request", request_id: requestId }); } catch { /* worker 已不在，无需取消 */ }
  }

  async stopTask(taskId: string): Promise<void> {
    await this.requestControl({ subtype: "stop_task", task_id: taskId });
  }

  async askSideQuestion(input: SideQuestionInput, signal: AbortSignal): Promise<unknown> {
    return this.requestControl({ subtype: "side_question", question: input.question, ...(input.history ? { history: input.history } : {}) }, signal);
  }

  async manageMcp(action: McpAction): Promise<unknown> {
    const listing = await this.queryInfo("mcp_status") as { mcpServers?: { name: string }[] } | undefined;
    if (!listing?.mcpServers?.some(server => server.name === action.serverName)) throw new Error("MCP 服务器不在当前会话列表中");
    let auth: unknown;
    let actionError: string | undefined;
    try {
      if (action.action === "authenticate") auth = await this.requestControl({ subtype: "mcp_authenticate", serverName: action.serverName });
      else if (action.action === "oauth_callback") await this.requestControl({ subtype: "mcp_oauth_callback_url", serverName: action.serverName, callbackUrl: action.callbackUrl });
      else await this.requestControl(action.action === "toggle"
        ? { subtype: "mcp_toggle", serverName: action.serverName, enabled: action.enabled }
        : { subtype: "mcp_reconnect", serverName: action.serverName });
    } catch (error) {
      // CLI 启用时可先改变状态再报 needs-auth；错误不能跳过读回。
      actionError = error instanceof Error ? error.message : String(error);
    }
    const outcome = { ...(auth ? { auth } : {}), ...(actionError ? { actionError } : {}) };
    try {
      return { ...await this.queryInfo("mcp_status") as object, ...outcome };
    } catch (error) {
      return { ...listing, ...outcome, refreshError: error instanceof Error ? error.message : String(error) };
    }
  }

  async reloadPlugins(): Promise<void> {
    // 与 VSCode 扩展 reloadPluginsAfterFreshSettings 顺序一致：先清设置缓存。
    await this.queryInfo("get_settings");
    const response = await this.queryInfo("reload_plugins") as Record<string, unknown> | undefined;
    if (Array.isArray(response?.commands)) this.updateCommands(response.commands);
    if (response?.held === true) throw new Error("插件重载被暂缓，新会话或重新续接后生效");
    if (Number(response?.error_count) > 0) throw new Error(`插件重载报告 ${response!.error_count} 个错误`);
  }

  private async refreshCommands(): Promise<void> {
    if (this.refreshingCommands) return await this.refreshingCommands;
    this.refreshingCommands = (async () => {
      const requestId = randomUUID();
      const result = new Promise<unknown>((resolve, reject) => {
        this.pendingCommandRequests.set(requestId, { resolve, reject });
        this.send({
          type: "control_request",
          request_id: requestId,
          request: { subtype: "initialize" },
        });
      });
      try {
        const response = await withTimeout(result, 15_000, "Claude command initialize") as Record<string, unknown> | undefined;
        updateClaudeModelLabels(response?.models);
        this.menuModels = response?.models;
        this.updateCommands(response?.commands);
      } finally {
        this.pendingCommandRequests.delete(requestId);
      }
    })();
    try {
      await this.refreshingCommands;
    } finally {
      this.refreshingCommands = undefined;
    }
  }

  private normalizeCommands(value: unknown): UnifiedCommand[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((command): UnifiedCommand[] => {
      if (!command || typeof command !== "object") return [];
      const item = command as Record<string, unknown>;
      if (typeof item.name !== "string" || !item.name) return [];
      return [{
        name: item.name.replace(/^\/+/, ""),
        description: typeof item.description === "string" ? item.description : "",
        ...(typeof item.argumentHint === "string" && item.argumentHint
          ? { argHint: item.argumentHint }
          : {}),
        source: "claude",
      }];
    });
  }

  private updateCommands(value: unknown): void {
    const commands = this.normalizeCommands(value);
    this.commands = commands;
    this.callbacks.commands(commands);
  }
}
