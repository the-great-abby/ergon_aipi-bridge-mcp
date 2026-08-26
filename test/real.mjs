#!/usr/bin/env node
// Test AIPI Bridge MCP against real Bot Army system
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";

const port = process.env.PORT ?? "39895";
const token = process.env.TOKEN ?? "test-token";
const authHeader = { Authorization: `Bearer ${token}` };
const url = new URL(`http://localhost:${port}/sse`);

console.log(`\n🔗 Connecting to AIPI Bridge MCP at ${url}\n`);

const transport = new SSEClientTransport(url, {
  requestInit: { headers: authHeader },
  eventSourceInit: {
    fetch: (input, init) => fetch(input, { ...init, headers: { ...init?.headers, ...authHeader } }),
  },
});

const client = new Client({ name: "aipi-test", version: "0.0.1" }, { capabilities: {} });
await client.connect(transport);

// Test 1: List tasks
console.log("═══════════════════════════════════════");
console.log("📋 Calling: gtd_task_list");
console.log("═══════════════════════════════════════");
const taskList = await client.callTool({ name: "gtd_task_list" });
console.log(JSON.stringify(taskList, null, 2));

// Test 2: Ask Bot Army a question
console.log("\n═══════════════════════════════════════");
console.log("💬 Calling: bridge_chat");
console.log('Query: "What bots are running on the system?"');
console.log("═══════════════════════════════════════");
const chat = await client.callTool({
  name: "bridge_chat",
  arguments: { query: "What bots are running on the system?" }
});
console.log(JSON.stringify(chat, null, 2));

// Test 3: Search tasks
console.log("\n═══════════════════════════════════════");
console.log("🔍 Calling: gtd_task_search");
console.log('Search: "AIPI"');
console.log("═══════════════════════════════════════");
const search = await client.callTool({
  name: "gtd_task_search",
  arguments: { text: "AIPI" }
});
console.log(JSON.stringify(search, null, 2));

await client.close();
console.log("\n✓ Test complete!\n");
