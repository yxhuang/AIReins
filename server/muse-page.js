// Executed inside the isolated Muse tab. The prompt is passed as JSON data, never as code.
(function pageAction(action, prompt = "", before = 0) {
  const origin = "https://muse.ai";
  if (location.origin !== origin) return { login: /(^|\.)(muse\.ai|meta\.com)$/u.test(location.hostname) };
  if (/^\/(access|login|signup|auth)(\/|$)/u.test(location.pathname)) return { login: true };
  const visible = (element) => element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === "visible";
  const labels = (element) => [
    element.getAttribute("aria-label"), element.getAttribute("placeholder"),
    element.getAttribute("data-placeholder"), element.getAttribute("title"),
  ].filter(Boolean);
  const label = (element) => labels(element).join(" ");
  const normalize = (text) => text.trim().replace(/\s+/gu, " ");
  const editors = [...document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]')]
    .filter(element => visible(element) && !element.hasAttribute("disabled") &&
      !/search|email|password|otp|verify|搜索|验证码/iu.test(label(element)) &&
      (element instanceof HTMLTextAreaElement || element.isContentEditable));
  const named = editors.filter(element => /message|ask|muse|prompt|发送消息|问点什么/iu.test(label(element)));
  const editor = named.length === 1 ? named[0] : editors.length === 1 ? editors[0] : undefined;
  const value = editor instanceof HTMLTextAreaElement ? editor.value : editor?.innerText ?? "";
  const messageCount = () => [...document.querySelectorAll('body p, [data-message-author-role="user"]')]
    .filter(element => !element.contains(editor ?? null) &&
      !element.closest('textarea, [contenteditable="true"], button, [role="button"]') &&
      normalize(element.textContent ?? "") === normalize(prompt) && visible(element)).length;
  if (action === "receipt") return { receipt: !value.trim() && messageCount() > before ? location.href : undefined };
  if (!editor) {
    const login = [...document.querySelectorAll("a, button, input")]
      .some(element => visible(element) && /^(log in|sign in|sign up|登录|注册)$/iu.test((element.innerText || label(element)).trim()));
    return { login };
  }
  if (action === "focus") {
    if (value.trim()) return {};
    editor.focus();
    return { ready: document.activeElement === editor || editor.contains(document.activeElement) };
  }
  if (action === "send") {
    if (normalize(value) !== normalize(prompt)) return {};
    const buttons = [...document.querySelectorAll('button, [role="button"]')].filter(button =>
      visible(button) && !button.disabled && button.getAttribute("aria-disabled") !== "true" &&
      [...labels(button), button.innerText].some(text => /^(send|send message|send prompt|submit|发送|发送消息)[.!]?$/iu.test(text.trim())));
    if (buttons.length !== 1) return {};
    const before = messageCount();
    buttons[0].click();
    return { clicked: true, before };
  }
  return { ready: true };
})
