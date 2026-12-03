import assert from "node:assert/strict";
import { museBrowserEndpoint, museProfilePath, museTabId, sendMusePrompt } from "./muse-browser.js";

assert.equal(museBrowserEndpoint("49251\r\n/devtools/browser/1ab-xyz\r\n"), "ws://127.0.0.1:49251/devtools/browser/1ab-xyz");
assert.equal(museBrowserEndpoint("0\n/devtools/browser/1ab-xyz"), undefined);
assert.equal(museBrowserEndpoint("49251\n//example.com/a"), undefined);
assert.equal(museBrowserEndpoint("49251\n/devtools/browser/id?secret=1"), undefined);
assert.equal(museProfilePath("/mnt/c/Users/test user/AppData/Local/AIReins-Muse"), true);
assert.equal(museProfilePath("/mnt/c/Users/test user/AppData/Local/Google/Chrome/User Data"), false);
assert.equal(museProfilePath("/mnt/c/Users/../AppData/Local/AIReins-Muse"), false);
assert.equal(museTabId([
  {type:"page", url:"https://muse.ai.example.org/", targetId:"spoof"},
  {type:"page", url:"https://muse.ai/access", targetId:"access"},
  {type:"page", url:"https://muse.ai/", targetId:"existing"},
]), "existing");
assert.equal(museTabId([{type:"page",url:"about:blank",targetId:"blank"}]), undefined);


const { readFileSync } = await import("node:fs");
const { runInNewContext } = await import("node:vm");
const expression = readFileSync(new URL("./muse-page.js", import.meta.url), "utf8").trim();
let clicks = 0;
class ElementFixture {
  constructor(private readonly fields: Record<string, string> = {}, readonly textContent = "") {}
  get innerText() { return this.textContent; }
  getAttribute(name: string) { return this.fields[name] ?? null; }
  getClientRects() { return [{}]; }
  hasAttribute() { return false; }
  contains(node: unknown) { return node === this; }
  closest() { return null; }
  click() { clicks++; }
}
class EditorFixture extends ElementFixture {
  value = "";
  focus() { documentFixture.activeElement = this; }
}
const editor = new EditorFixture({ "aria-label": "Message Muse" });
const send = new ElementFixture({ "aria-label": "Send message", title: "Send" });
const echoed = new ElementFixture({}, "test prompt");
const location = { origin: "https://muse.ai", hostname: "muse.ai", pathname: "/", href: "https://muse.ai/" };
let editors: ElementFixture[] = [editor];
let buttons: ElementFixture[] = [send];
let messages: ElementFixture[] = [];
const documentFixture = {
  activeElement: null as ElementFixture | null,
  querySelectorAll(selector: string) {
    if (selector.startsWith("textarea")) return editors;
    if (selector.startsWith("button")) return buttons;
    if (selector.startsWith("body p")) return messages;
    return [];
  },
};
const page = runInNewContext(expression, {
  location, document: documentFixture, HTMLTextAreaElement: EditorFixture, getComputedStyle: () => ({ visibility: "visible" }),
});
assert.equal(page("focus", "test prompt").ready, true);
assert.equal(page("send", "test prompt").clicked, undefined);
editor.value = "test prompt";
buttons = [send, send];
assert.equal(page("send", "test prompt").clicked, undefined);
assert.equal(clicks, 0);
buttons = [send];
assert.equal(page("send", "test prompt").clicked, true);
assert.equal(clicks, 1);
assert.equal(page("receipt", "test prompt").receipt, undefined);
editor.value = "";
messages = [echoed];
location.pathname = "/chat/fixture";
location.href += "chat/fixture";
assert.equal(page("receipt", "test prompt").receipt, location.href);
assert.equal(page("receipt", "test prompt", 1).receipt, undefined);
editors = [];
location.pathname = "/access";
assert.equal(page("inspect").login, true);
location.origin = "https://example.com";
location.hostname = "example.com";
assert.equal(page("focus", "test prompt").ready, undefined);

for (const login of [false, true]) {
  const calls: string[] = [];
  const open = async () => ({
    async call(method: string, params: Record<string, unknown>) {
      calls.push(method);
      if (method === "Target.createTarget") {
        assert.deepEqual(params, { url: "https://muse.ai", background: true });
        return { targetId: "dispatch-only" };
      }
      if (method === "Target.closeTarget") assert.deepEqual(params, { targetId: "dispatch-only" });
      return {};
    },
    async attach(id: string) { assert.equal(id, "dispatch-only"); return "dispatch-cdp"; },
    async evaluate(id: string, action: string) {
      assert.equal(id, "dispatch-cdp");
      if (login) return { login: true };
      if (action === "send") return { clicked: true, before: 0 };
      if (action === "receipt") return { receipt: "https://muse.ai/chat/test" };
      return { ready: true };
    },
    close() { calls.push("disconnect"); },
  });
  const result = sendMusePrompt("isolated-fixture", "test", open);
  if (login) await assert.rejects(result, { message: "login" });
  else assert.equal(await result, "https://muse.ai/chat/test");
  assert.deepEqual(calls, ["Target.createTarget", ...(login ? [] : ["Input.insertText"]), "Target.closeTarget", "disconnect"]);
}

console.log("Muse browser tests passed");
