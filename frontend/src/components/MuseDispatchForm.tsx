import { useEffect, useRef, useState, type FormEvent } from "react";
import { MUSE_PROMPT_LIMIT, museRequestKey, type MuseReceipt } from "../../../shared/muse-dispatch.js";
import { fetchMuseReceipt, fetchMuseSettings, setMuseAuto, submitMuseDispatch } from "../api";
import { browserDispatchPolling, startDispatchPolling } from "../dispatch-polling";
import { t } from "../i18n";

const statusKey: Record<MuseReceipt["state"], string> = {
  running: "ui.MuseDispatch.running",
  sent: "ui.MuseDispatch.sent",
  login: "ui.MuseDispatch.login",
  unavailable: "ui.MuseDispatch.unavailable",
  unverified: "ui.MuseDispatch.unverified",
};

export function museStatusLabel(state: MuseReceipt["state"]): string { return t(statusKey[state]); }

export function MuseDispatchForm({ sessionId, floating = false }: { sessionId?: string; floating?: boolean }) {
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [receipt, setReceipt] = useState<MuseReceipt>();
  const [sending, setSending] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settings, setSettings] = useState<{ auto: boolean; canAuto: boolean }>();
  const [error, setError] = useState("");
  const attempt = useRef<string | undefined>(undefined);
  const runningId = receipt?.state === "running" ? receipt.runId : undefined;
  const submitDisabled = !prompt.trim() || sending || Boolean(runningId) || receipt?.state === "unverified";

  useEffect(() => {
    if (floating || !open || !sessionId) return;
    const controller = new AbortController();
    void fetchMuseSettings(sessionId, controller.signal).then(value => {
      if (!controller.signal.aborted) setSettings(value);
    }).catch(() => {});
    return () => controller.abort();
  }, [floating, open, sessionId]);

  useEffect(() => {
    if (!runningId) return;
    return startDispatchPolling(browserDispatchPolling, signal => fetchMuseReceipt(runningId, signal), result => {
      setReceipt(result);
      if (result.state === "sent") setPrompt("");
    }, () => {});
  }, [runningId]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitDisabled) return;
    const key = attempt.current ?? museRequestKey();
    attempt.current = key;
    setSending(true);
    setError("");
    try {
      const result = await submitMuseDispatch(sessionId, key, prompt);
      attempt.current = undefined;
      setReceipt(result);
      if (result.state === "sent") setPrompt("");
    } catch {
      setError(t("ui.MuseDispatch.request_error"));
    } finally { setSending(false); }
  };

  const toggleAuto = async (enabled: boolean) => {
    if (!sessionId || settingsBusy) return;
    setSettingsBusy(true);
    setError("");
    try { setSettings(await setMuseAuto(sessionId, enabled)); }
    catch { setError(t("ui.MuseDispatch.settings_error")); }
    finally { setSettingsBusy(false); }
  };

  const form = <form className="muse-compose" onSubmit={event => void submit(event)}>
    <label>
      <span>{t("ui.MuseDispatch.prompt")}</span>
      <textarea placeholder={t("ui.MuseDispatch.done_when")} rows={3} maxLength={MUSE_PROMPT_LIMIT} value={prompt} disabled={sending || Boolean(runningId)}
        onKeyDown={floating ? event => {
          if (event.key !== "Enter" || !event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          if (!event.repeat && !submitDisabled) event.currentTarget.form?.requestSubmit();
        } : undefined}
        onChange={event => { setPrompt(event.target.value); attempt.current = undefined; setReceipt(undefined); setError(""); }} />
    </label>
    <div className="dispatch-muse-actions">
      <button className="btn" type="submit" disabled={submitDisabled} aria-keyshortcuts={floating ? "Control+Enter" : undefined}>
        {t("ui.MuseDispatch.send")}
      </button>
      {receipt?.url && <a className="btn" href={receipt.url} target="_blank" rel="noopener noreferrer">{t("ui.DispatchDetail.open_in_cloud")}</a>}
    </div>
    {receipt && <p className="dispatch-note" role="status">{museStatusLabel(receipt.state)}</p>}
    {settings?.canAuto && <label className="dispatch-muse-auto">
      <input type="checkbox" checked={settings.auto} disabled={settingsBusy} onChange={event => void toggleAuto(event.target.checked)} />
      <span>{t("ui.MuseDispatch.allow_auto")}</span>
    </label>}
    {error && <p className="dispatch-error" role="alert">{error}</p>}
  </form>;
  return floating ? form : <details className="dispatch-panel dispatch-muse" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t("ui.MuseDispatch.title")}</summary>
    {open && form}
  </details>;
}
