import { t, formatNumber } from "../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { dispatchExternalUrl } from "../../../shared/dispatch-url";
import { fetchDispatchDetail, fetchDispatchLog, fetchDispatchMessages } from "../api";
import { dispatchName, dispatchModelName, dispatchSeconds, dispatchStatus, dispatchTime, dispatcherLabel, dispatcherTitle } from "../dispatch-flow";
import type { DispatchSessionTitle } from "../dispatch-flow";
import type { AgentKind, DispatchDetail as Detail, HistoryMessage } from "../types";
import { store } from "../store";
import { HistoryTimeline } from "./HistoryTimeline";
import { PanelBackButton } from "./SidePanelResize";
import { MarkdownMessage } from "./MarkdownMessage";
import { museConversationUrl } from "../../../shared/muse-dispatch";
import { handleMuseLinkClick } from "../muse-window";

const museStatusKeys: Record<NonNullable<Detail["museState"]>, string> = {
  running: "ui.MuseDispatch.running",
  sent: "ui.MuseDispatch.sent",
  login: "ui.MuseDispatch.login",
  unavailable: "ui.MuseDispatch.unavailable",
  unverified: "ui.MuseDispatch.unverified",
};

/** Show only the current dispatch's process after its last matching prompt; keep delta indices intact. */
export function dispatchProcessMessages(messages: HistoryMessage[], prompt: string | null | undefined): HistoryMessage[] {
  const original = prompt?.trim();
  if (!original) return messages;
  const prefix = Array.from(original).slice(0, 200).join("");
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role !== "user") continue;
    const text = message.text.trim();
    if (text === original || text.startsWith(prefix)) return messages.slice(index + 1);
  }
  return messages;
}

export function DispatchDetailHeader({ detail, sessions, now }: { detail: Detail; sessions: DispatchSessionTitle[]; now: number }) {
  const parent = detail.parent;
  const dispatcher = parent?.agent === "claude" ? dispatcherTitle([detail], sessions)
    : parent ? t("ui.DispatchDetail.message", { p0: parent.agent, p1: parent.sessionId || parent.runId || t("ui.DispatchDetail.source_unknown_detail") }) : t("ui.DispatchDetail.dispatch_source_unknown");
  const status = dispatchStatus(detail.status);
  const statusLabel = detail.status === "running" ? t("ui.common.running") : detail.status === "DISPATCHED" ? status.label : detail.status;
  const acceptance = detail.acceptResult?.split("←")[0]?.trim();
  const externalUrl = dispatchExternalUrl(detail.externalUrl);
  const museUrl = externalUrl && museConversationUrl(externalUrl);
  return <header className="dispatch-detail-head" data-tool={detail.tool}>
    <p className="dispatch-detail-source">{dispatcher} → {dispatcherLabel(detail.tool)}</p>
    <h1>{dispatchName(detail)}</h1>
    <div className="dispatch-detail-meta">
      <span className="mono" title={detail.model ?? undefined}>{detail.model ? dispatchModelName(detail.model) : t("ui.common.model_unknown")} / {detail.effort || t("ui.DispatchDetail.inherit")}</span>
      <span className="mono" aria-label={t("ui.DispatchDetail.elapsed_time")}>{dispatchTime(dispatchSeconds(detail, now))}</span>
      <span className={`dispatch-badge ${detail.status === "running" ? "running" : status.className}`}>{t("ui.DispatchDetail.status_value", { status: statusLabel })}</span>
      {detail.status !== "running" && acceptance && <span title={detail.acceptResult || undefined} className={`dispatch-badge ${detail.status === "ACCEPT_FAIL" ? "failed" : ""}`}>{t("ui.DispatchDetail.acceptance_value", { result: acceptance })}</span>}
      {detail.credits !== null && <span className="dispatch-badge">{t("ui.DispatchDetail.credits_value", { credits: formatNumber(detail.credits, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}</span>}
      {museUrl ? <a className="btn" href={museUrl} target="_blank" rel="noopener noreferrer" onClick={event => {
        handleMuseLinkClick(event, museUrl);
      }}>{t("ui.DispatchDetail.open_in_muse")}</a> : externalUrl && <a className="btn" href={externalUrl} target="_blank" rel="noopener noreferrer">{t("ui.DispatchDetail.open_in_cloud")}</a>}
    </div>
    {detail.museState && <p className="dispatch-note">{t(museStatusKeys[detail.museState])}</p>}
    <p className="dispatch-detail-id mono">{detail.runId}</p>
  </header>;
}

export function DispatchDetail({ runId, sessions, terminalOpen }: { runId: string; sessions: DispatchSessionTitle[]; terminalOpen: boolean }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [messages, setMessages] = useState<HistoryMessage[]>([]);
  const [nativeAgent, setNativeAgent] = useState<AgentKind | null>(null);
  const [log, setLog] = useState("");
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(Date.now);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);
  useEffect(() => {
    let active = true;
    let request: AbortController | null = null;
    let cursor: string | null = null;
    let offset: number | undefined;
    let finished = false;
    const visible = () => document.visibilityState !== "hidden"
      && !(terminalOpen && window.matchMedia("(max-width: 720px)").matches);
    const poll = async () => {
      if (!active || request || !visible() || finished) return;
      const controller = new AbortController();
      request = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      try {
        const [run, flow] = await Promise.all([fetchDispatchDetail(runId, signal), fetchDispatchMessages(runId, cursor, signal)]);
        const part = flow.source === "stdout" ? await fetchDispatchLog(runId, offset, signal) : null;
        if (!active || request !== controller || !visible()) return;
        setDetail(run);
        setError("");
        setTruncated(flow.truncated);
        if (flow.source === "native" && flow.agent) {
          cursor = flow.cursor;
          setNativeAgent(flow.agent);
          setMessages((previous) => !flow.messages.length && flow.replaceFrom === previous.length
            ? previous : previous.slice(0, flow.replaceFrom).concat(flow.messages));
        } else if (part) {
          setNativeAgent(null);
          offset = part.nextOffset;
          setLog((previous) => ((part.reset ? "" : previous) + part.text).slice(-64 * 1024));
        }
        // Allow one final refresh for delayed transcript flushes after completion.
        if (run.status !== "running") {
          if (settled) finished = true;
          settled = true;
        } else settled = false;
      } catch (cause) {
        if (active && request === controller && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
      } finally { if (request === controller) request = null; }
    };
    let settled = false;
    let tick: number | undefined;
    const visibility = () => {
      if (tick !== undefined) window.clearInterval(tick);
      tick = undefined;
      if (!visible()) { request?.abort(); request = null; }
      else {
        setNow(Date.now());
        tick = window.setInterval(() => setNow(Date.now()), 1000);
        void poll();
      }
    };
    const mobile = window.matchMedia("(max-width: 720px)");
    document.addEventListener("visibilitychange", visibility);
    mobile.addEventListener("change", visibility);
    visibility();
    const timer = window.setInterval(() => void poll(), 3000);
    return () => {
      active = false;
      request?.abort();
      window.clearInterval(timer);
      if (tick !== undefined) window.clearInterval(tick);
      document.removeEventListener("visibilitychange", visibility);
      mobile.removeEventListener("change", visibility);
    };
  }, [runId, terminalOpen]);

  const copy = async () => {
    if (!detail?.resume) return;
    try {
      await navigator.clipboard.writeText(detail.resume);
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch { setError(t("ui.DispatchDetail.copy_failed_select_and_copy_the_resume")); }
  };
  const prompt = detail?.prompt ?? t("ui.DispatchDetail.dispatch_prompt_is_not_available_yet");
  const processMessages = useMemo(() => dispatchProcessMessages(messages, detail?.prompt), [messages, detail?.prompt]);
  return <section className={`dispatch-view dispatch-detail agent-${detail?.tool || "codex"}`} aria-label={t("ui.DispatchDetail.dispatch_details")}>
    <div className="dispatch-detail-nav"><PanelBackButton label={t("ui.DispatchDetail.back_to_dispatches")} onClick={() => store.navigateDispatches()} /><span>{t("ui.DispatchDetail.read_only_details")}</span></div>
    {error && <p className="dispatch-error" role="alert">{error}</p>}
    {!detail ? <p className="dispatch-empty">{t("ui.common.loading_dispatch")}</p> : <>
      <DispatchDetailHeader detail={detail} sessions={sessions} now={now} />
      <section className="dispatch-detail-section"><div className="dispatch-section-head"><h2>{t("ui.DispatchDetail.dispatch_prompt")}</h2>
        <button className="btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? t("ui.common.collapse") : t("ui.DispatchDetail.expand_full_text")}</button></div>
        <pre className={`dispatch-prompt${expanded ? "" : " collapsed"}`}>{expanded ? prompt : prompt.split("\n").slice(0, 5).join("\n")}</pre>
        {detail.promptTruncated && <p className="dispatch-note">{t("ui.DispatchDetail.the_prompt_exceeds_64_kib_only_the")}</p>}
      </section>
      <section className="dispatch-detail-section" aria-label={t("ui.DispatchDetail.execution")}><div className="dispatch-section-head"><h2>{t("ui.DispatchDetail.execution")}</h2><span>{nativeAgent ? t("ui.DispatchDetail.native_session") : t("ui.DispatchDetail.stdout_tail")}{detail.status === "running" ? t("ui.DispatchDetail.live_updates") : ""}</span></div>
        {truncated && <p className="dispatch-note">{t("ui.DispatchDetail.showing_the_latest_activity_older_messages_or")}</p>}
        {nativeAgent ? <HistoryTimeline messages={processMessages} agent={nativeAgent} cwd={detail.cwd || ""} />
          : <><p className="dispatch-note">{t("ui.DispatchDetail.the_native_session_is_temporarily_unavailable_showing")}</p><pre className="dispatch-log">{log || t("ui.DispatchDetail.no_output_yet")}</pre></>}
      </section>
      {detail.status !== "running" && <section className="dispatch-detail-section"><h2>{t("ui.DispatchDetail.delivery_summary")}</h2>
        {detail.summary ? <pre className="dispatch-summary">{detail.summary}</pre> : detail.final ? <MarkdownMessage text={detail.final} /> : <p className="dispatch-note">{t("ui.DispatchDetail.no_delivery_summary_yet")}</p>}
        {detail.resume && detail.resume !== "?" && <div className="dispatch-resume"><div className="dispatch-section-head"><h2>{t("ui.DispatchDetail.resume_command")}</h2><button className="btn" onClick={() => void copy()}>{copied ? t("ui.common.copied") : t("ui.common.copy")}</button></div><pre>{detail.resume}</pre></div>}
      </section>}
    </>}
  </section>;
}
