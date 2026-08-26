#!/usr/bin/env node
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";

const port = "39895";
const token = "test-token";
const url = new URL(`http://localhost:${port}/sse`);

console.log(`\n🔗 Testing bridge_chat via MCP...\n`);

const transport = new SSEClientTransport(url, {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
  eventSourceInit: {
    fetch: (input, init) => fetch(input, { ...init, headers: { ...init?.headers, Authorization: `Bearer ${token}` } }),
  },
});

const client = new Client({ name: "aipi-test2", version: "0.0.1" }, { capabilities: {} });
await client.connect(transport);

console.log("💬 Calling bridge_chat with query: 'What is your status?'\n");
const result = await client.callTool({
  name: "bridge_chat",
  arguments: { query: "What is your status?" }
});
console.log(JSON.stringify(result, null, 2));

await client.close();
