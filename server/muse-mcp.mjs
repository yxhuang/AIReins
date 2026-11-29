import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { createInterface } from "node:readline";

const local = JSON.parse(process.env.AIREINS_MUSE_LOCAL ?? "null");
if (!local || !Number.isInteger(local.port) || !local.sessionId || !local.token) process.exit(1);

const tools = [
  {
    name: "submit",
    description: "Send a standalone public, non-sensitive task brief to the user's Muse agent within this project's authorization. State the deliverable and what counts as done. Do not include conversation history, private data, unpublished work, attachments, credentials, or ask Muse to take sensitive external actions. Returns a runId for status. Do not resubmit an unverified request.",
    inputSchema: { type: "object", properties: { prompt: { type: "string", maxLength: 8000 } }, required: ["prompt"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "status",
    description: "Check the submission receipt for a Muse run from this session. Sent means received by Muse. Open the included Muse link for the result.",
    inputSchema: { type: "object", properties: { runId: { type: "string" } }, required: ["runId"], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

function call(name, value) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ name, value, sessionId: local.sessionId });
    const req = request({
      host: "127.0.0.1", port: local.port, path: "/api/muse/tool", method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), Authorization: `Bearer ${local.token}` },
    }, response => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", chunk => {
        text += chunk;
        if (text.length > 16_384) req.destroy(new Error("Muse receipt too large"));
      });
      response.on("error", reject);
      response.on("end", () => {
        try {
          const result = JSON.parse(text);
          if (result.code !== 0) reject(new Error(result.msg || "Muse tool unavailable"));
          else resolve(result.data);
        } catch (error) { reject(error); }
      });
    });
    req.setTimeout(5_000, () => req.destroy(new Error("Muse service timeout")));
    req.on("error", reject);
    req.end(body);
  });
}

const requests = new Map();
const protocols = new Set(["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]);
async function handle(message) {
  if (message.method === "initialize") return {
    protocolVersion: protocols.has(message.params?.protocolVersion) ? message.params.protocolVersion : "2025-03-26",
    capabilities: { tools: {} }, serverInfo: { name: "aireins_muse", version: "1.0.0" },
  };
  if (message.method === "ping") return {};
  if (message.method === "tools/list") return { tools };
  if (message.method !== "tools/call") throw new Error("Method not found");
  try {
    const { name, arguments: args } = message.params ?? {};
    if (name !== "submit" && name !== "status") throw new Error("Unknown Muse tool");
    const inputKey = name === "submit" ? "prompt" : "runId";
    const value = args?.[inputKey];
    if (typeof value !== "string" || value.length > 8000 ||
        Object.keys(args).some(key => key !== inputKey && key !== "toolSummary") ||
        (args.toolSummary !== undefined && typeof args.toolSummary !== "string")) throw new Error("Invalid Muse tool arguments");
    let body = value;
    if (name === "submit") {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
      if (!requests.has(message.id)) {
        if (requests.size >= 100) requests.delete(requests.keys().next().value);
        requests.set(message.id, `${stamp}-${randomUUID()}`);
      }
      body = { key: requests.get(message.id), prompt: value };
    }
    const result = await call(name, body);
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: error.message }] };
  }
}

createInterface({ input: process.stdin }).on("line", async line => {
  if (line.length > 64 * 1024) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message?.jsonrpc !== "2.0" || !Object.hasOwn(message, "id")) return;
  try {
    const result = await handle(message);
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\n");
  } catch (error) {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: error.message } }) + "\n");
  }
});
