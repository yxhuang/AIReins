import { t } from "../i18n";
import { compactCwd } from "../session-ui";

export function DirectorySuggest({ cwd, choices, notice, recognizing, pendingSend, canFind, disabled, onFind, onPick, onUseCurrent }: {
  cwd: string;
  choices: { path: string; label: string }[];
  notice: "changed" | "failed" | null;
  recognizing: boolean;
  pendingSend: boolean;
  canFind: boolean;
  disabled: boolean;
  onFind: () => void;
  onPick: (path: string) => void;
  onUseCurrent: () => void;
}) {
  const label = choices.find(choice => choice.path === cwd)?.label ?? compactCwd(cwd);
  const status = recognizing ? t("ui.NewSessionForm.finding_directory")
    : notice === "changed" ? t("ui.NewSessionForm.directory_changed")
      : notice === "failed" ? t("ui.NewSessionForm.directory_failed") : "";
  // 正在写消息时点这一行不抢焦点，点完直接按 Enter 就是发送。
  return <div className="new-dir-suggest" onMouseDown={event => {
    if (document.activeElement?.tagName === "TEXTAREA") event.preventDefault();
  }}>
    <button type="button" className="cfg-pill" disabled={disabled || !cwd || !canFind} onClick={onFind}>{t("ui.NewSessionForm.find_directory")}</button>
    <div className="new-dir-results">
      <span aria-live="polite">{status}</span>
      {recognizing && pendingSend && <button type="button" className="cfg-pill" title={cwd} disabled={disabled}
        onClick={onUseCurrent}>{t("ui.NewSessionForm.send_in_directory", { p0: label })}</button>}
      {choices.length > 0 && <div className="new-dir-choices" role="group" aria-label={t("ui.NewSessionForm.directory_choices")}>
        {choices.map(({ path, label }) => <button key={path} type="button" className="cfg-pill" title={path}
          aria-pressed={path === cwd} disabled={disabled} onClick={() => onPick(path)}>{label}</button>)}
      </div>}
    </div>
  </div>;
}
