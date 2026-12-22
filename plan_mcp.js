"use strict";

const readline = require("node:readline");
const catalog = require("./tool_catalog");
const preview = require("./live_preview");
const statuses = ["pending", "in_progress", "completed"];
const tool = {
  name: "update_plan",
  description: "Record the full ordered task checklist in this conversation. Include every requested outcome and its check. Keep unfinished steps. Mark completed only after verification. Update after milestones.",
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    type: "object",
    required: ["plan"],
    properties: {
      plan: {
        type: "array", minItems: 1, maxItems: 64,
        items: {
          type: "object", required: ["step", "status"],
          properties: {
            step: { type: "string", minLength: 1, maxLength: 500 },
            status: { type: "string", enum: statuses }
          }
        }
      }
    }
  }
};

function respond(request) {
  const { method, params } = request;
  if (method === "initialize") return {
    protocolVersion: params.protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: "task-plan", version: "1.0.0" }
  };
  if (method === "ping") return {};
  if (method === "tools/list") return { tools: [tool, ...(process.env.CODEX_MCP_CATALOG === "full" ? [] : [catalog.help]), preview.tool()] };
  if (method === "tools/call" && params?.name === "live_preview") return preview.show(params.arguments);
  if (method === "tools/call" && params?.name === catalog.help.name && process.env.CODEX_MCP_CATALOG !== "full") return catalog.lookup(params.arguments?.name);
  if (method !== "tools/call" || params?.name !== tool.name) return null;
  const plan = params.arguments?.plan;
  if (!Array.isArray(plan) || !plan.length || plan.length > 64 ||
      plan.some(entry => typeof entry?.step !== "string" || !entry.step.trim() ||
        entry.step.length > 500 || !statuses.includes(entry.status))) {
    return { isError: true, content: [{ type: "text", text: "Provide 1-64 steps with step and status (pending, in_progress, completed)." }] };
  }
  const open = plan.filter(entry => entry.status !== "completed");
  const next = open.find(entry => entry.status === "in_progress") || open[0];
  const text = next ? open.length + " remaining. Continue: " + next.step : "All steps marked complete. Verify coverage and results against the original request.";
  return { content: [{ type: "text", text }] };
}

readline.createInterface({ input: process.stdin }).on("line", async line => {
  let request;
  try {
    request = JSON.parse(line.replace(/^\uFEFF/, ""));
    if (request.id == null) return;
    const result = await respond(request);
    const reply = result ? { result } : { error: { code: -32601, message: "Method not found" } };
    console.log(JSON.stringify({ jsonrpc: "2.0", id: request.id, ...reply }));
  } catch {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: request?.id ?? null, error: { code: -32600, message: "Invalid request" } }));
  }
});
