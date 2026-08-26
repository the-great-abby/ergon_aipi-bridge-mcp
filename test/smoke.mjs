#!/usr/bin/env node
// Full-protocol smoke test against a running aipi-bridge-mcp instance:
// SSE handshake -> tools/list -> tools/call. Requires the server already
// running (`make start` or `make dev` in another terminal).
//
// Usage: PORT=39895 TOKEN=<token> node test/smoke.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";

const port = process.env.PORT ?? "39895";
const token = process.env.TOKEN ?? "";
const authHeader = token ? { Authorization: `Bearer ${token}` } : {};
const url = new URL(`http://localhost:${port}/sse`);

const transport = new SSEClientTransport(url, {
  requestInit: { headers: authHeader },
  eventSourceInit: {
    fetch: (input, init) => fetch(input, { ...init, headers: { ...init?.headers, ...authHeader } }),
  },
});

const client = new Client({ name: "smoke-test", version: "0.0.1" }, { capabilities: {} });
await client.connect(transport);

const tools = await client.listTools();
console.log("=== tools/list ===");
console.log(tools.tools.map((t) => t.name).join(", "));

const expected = [
  "bridge_chat",
  "gtd_task_list",
  "gtd_task_create",
  "gtd_task_complete",
  "gtd_task_search",
  "internal_docs_query",
  "random_roll",
];
const missing = expected.filter((name) => !tools.tools.some((t) => t.name === name));
if (missing.length > 0) {
  console.error(`\n✗ missing expected tools: ${missing.join(", ")}`);
  process.exit(1);
}
console.log("✓ all expected tools present");

console.log("\n=== tools/call random_roll (no bridge dependency beyond the responder) ===");
const roll = await client.callTool({ name: "random_roll", arguments: { notation: "2d6" } });
console.log(JSON.stringify(roll, null, 2).slice(0, 400));

await client.close();
console.log("\n✓ smoke test complete (SSE handshake, tools/list, tools/call all round-tripped)");
process.exit(0);
