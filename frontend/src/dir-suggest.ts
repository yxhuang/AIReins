export interface DirSuggestState {
  cwd: string;
  locked: boolean;
  original: string;
  picks: string[];
  judged: string | null;
  failed: boolean;
  changedAt: number;
}

export function newDirSuggest(locked = false): DirSuggestState {
  return { cwd: "", locked, original: "", picks: [], judged: null, failed: false, changedAt: 0 };
}

export function bindDirSuggest(state: DirSuggestState, cwd: string): DirSuggestState {
  if (state.cwd === cwd) return state;
  return { ...(state.cwd ? newDirSuggest() : state), cwd };
}

export function lockDirSuggest(state: DirSuggestState, cwd: string, keepPicks: boolean): DirSuggestState {
  return { ...state, cwd, locked: true, ...(keepPicks ? {} : { original: "", picks: [] }) };
}

export function sameTask(a: string, b: string): boolean {
  if (a === b) return true;
  if ((a.match(/20\d\d/g) ?? []).join() !== (b.match(/20\d\d/g) ?? []).join()) return false;
  const left = Array.from(a);
  const right = Array.from(b);
  const shorter = Math.min(left.length, right.length);
  let prefix = 0;
  while (prefix < shorter && left[prefix] === right[prefix]) prefix++;
  let suffix = 0;
  while (prefix + suffix < shorter && left[left.length - suffix - 1] === right[right.length - suffix - 1]) suffix++;
  return (prefix + suffix) * 2 >= Math.max(left.length, right.length);
}

export function suggestable(text: string): boolean {
  const trimmed = text.trim();
  return !/^[\/、]/.test(trimmed) && Array.from(trimmed).length >= 6;
}

export function shouldAsk(state: DirSuggestState, text: string): boolean {
  return !state.locked && suggestable(text) && (state.judged === null || !sameTask(state.judged, text));
}

export function submitAction(state: DirSuggestState, text: string, now: number): "send" | "wait" | "look" {
  if (state.locked) return "send";
  if (state.changedAt && now - state.changedAt < 1_000) return "look";
  return shouldAsk(state, text) ? "wait" : "send";
}

export function suggestionNotice(state: DirSuggestState, text: string, now: number): "changed" | "failed" | null {
  if (state.locked) return null;
  if (submitAction(state, text, now) === "look") return "changed";
  if (state.judged === null || !sameTask(state.judged, text)) return null;
  return state.failed ? "failed" : state.changedAt ? "changed" : null;
}

export function applyAnswer(state: DirSuggestState, answer: { text: string; paths: string[] | null },
  view: { hold: boolean; now: number }): DirSuggestState {
  if (state.locked) return state;
  if (!answer.paths) return { ...state, judged: answer.text, failed: true };
  const original = state.original || state.cwd;
  const cwd = answer.paths[0] ?? original;
  const next = { ...state, original, picks: answer.paths, failed: false };
  if (view.hold && cwd !== state.cwd) return next;
  return { ...next, cwd, judged: answer.text, changedAt: cwd === state.cwd ? state.changedAt : view.now };
}

export function suggestionChoices(state: DirSuggestState): { path: string; label: string }[] {
  const paths = [...new Set([...state.picks, state.original].filter(Boolean))];
  const parts = paths.map(path => path.split("/").filter(Boolean));
  const labels = parts.map(levels => levels.slice(-2).join("/") || "/");
  return paths.map((path, i) => ({
    path,
    label: labels.indexOf(labels[i]!) === labels.lastIndexOf(labels[i]!) ? labels[i]!
      : parts[i]!.slice(-3).join("/") || "/",
  }));
}
