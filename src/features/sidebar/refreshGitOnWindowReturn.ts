const FOCUS_SETTLE_MS = 300;

// A linked worktree or a repository above the project can change while the window is away.
export function refreshGitOnWindowReturn(refresh: () => Promise<void>): () => void {
  let wasAway = !document.hasFocus();
  let timer: number | undefined;
  const onBlur = () => {
    wasAway = true;
    window.clearTimeout(timer);
  };
  const onFocus = () => {
    if (!wasAway) return;
    wasAway = false;
    timer = window.setTimeout(() => void refresh(), FOCUS_SETTLE_MS);
  };
  window.addEventListener('blur', onBlur);
  window.addEventListener('focus', onFocus);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('focus', onFocus);
  };
}
