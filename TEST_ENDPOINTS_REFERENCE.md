# AIPI Bridge MCP - Test Endpoints Reference

This document describes test endpoints that can be added to the AIPI Bridge MCP server to enable comprehensive testing.

## Overview

The test suite in `test/aipi-mcp.test.ts` can run in two modes:

1. **Without test endpoints**: Tests gracefully skip and only use `smoke-test` for verification
2. **With test endpoints**: Full automated test coverage with regression testing

## Test Endpoints to Implement

### 1. `/test-nats-para` (POST)

Tests PARA queries by sending them to NATS and returning results.

**Request:**
```json
{
  "subject": "para.fs.search",
  "query": "bot army",
  "searchContent": true
}
```

**Response:**
```json
{
  "ok": true,
  "data": {
    "matches": [
      {
        "path": "README.md",
        "match_type": "content",
        "excerpt": "## Making this searchable (Bot Army)"
      }
    ]
  }
}
```

**Implementation:**
```typescript
app.post('/test-nats-para', async (req, res) => {
  const { subject, query, searchContent } = req.body;
  
  try {
    // Use NATS connection to forward query
    const response = await natsConnection.request(
      subject,
      JSON.stringify({ query, search_content: searchContent }),
      { timeout: 5000 }
    );
    
    const data = JSON.parse(response.data);
    res.json({ ok: true, data });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});
```

### 2. `/test-list-tools` (GET)

Returns the list of available MCP tools.

**Response:**
```json
[
  {
    "name": "para_query",
    "description": "Search PARA filesystem",
    "inputSchema": {
      "type": "object",
      "properties": {
        "query": { "type": "string" },
        "search_content": { "type": "boolean" }
      }
    }
  }
]
```

**Implementation:**
```typescript
app.get('/test-list-tools', async (req, res) => {
  try {
    const tools = await client.listTools();
    res.json(tools.tools);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
```

### 3. `/test-nats-status` (GET)

Returns the current NATS connection status.

**Response:**
```json
{
  "connected": true,
  "subject": "system.health.para",
  "lastPing": "2026-08-25T01:27:00Z",
  "uptime_ms": 3600000
}
```

**Implementation:**
```typescript
app.get('/test-nats-status', async (req, res) => {
  try {
    const isConnected = natsConnection.isDraining() === false;
    const stats = natsConnection.stats();
    
    res.json({
      connected: isConnected,
      inMsgs: stats.inMsgs,
      inBytes: stats.inBytes,
      outMsgs: stats.outMsgs,
      outBytes: stats.outBytes
    });
  } catch (error) {
    res.status(500).json({ 
      connected: false, 
      error: error.message 
    });
  }
});
```

## Integration Steps

1. **Add endpoints to `src/index.ts`** (or appropriate server file)

   ```typescript
   // After other route definitions
   
   // Test endpoints (development only)
   if (process.env.NODE_ENV !== 'production') {
     app.post('/test-nats-para', testParaHandler);
     app.get('/test-list-tools', testListToolsHandler);
     app.get('/test-nats-status', testNatsStatusHandler);
   }
   ```

2. **Create handler functions** in `src/test-handlers.ts`:

   ```typescript
   export async function testParaHandler(req, res) {
     // Implementation from section 1 above
   }

   export async function testListToolsHandler(req, res) {
     // Implementation from section 2 above
   }

   export async function testNatsStatusHandler(req, res) {
     // Implementation from section 3 above
   }
   ```

3. **Install test dependencies**:

   ```bash
   npm install --save-dev vitest @vitest/ui
   ```

4. **Build and test**:

   ```bash
   npm run build
   npm start &
   npm test
   ```

## Running Tests with Endpoints

Once implemented, run:

```bash
# Full test suite
npm test

# Watch mode
npm test:watch

# With UI (if vitest/ui is installed)
npm test -- --ui

# Smoke test (always works, even without endpoints)
npm run test:smoke
```

## Security Considerations

These test endpoints should ONLY be available in development/testing:

```typescript
if (process.env.NODE_ENV !== 'production') {
  // ... register test endpoints
}
```

Or wrap them in a development-only middleware:

```typescript
const testMiddleware = (req, res, next) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({ error: 'Not available in production' });
  }
  next();
};

app.post('/test-nats-para', testMiddleware, testParaHandler);
```

## Troubleshooting Test Endpoints

### Endpoint returns 404
- Ensure endpoints are registered before `app.listen()`
- Check that test endpoints aren't wrapped in production-only guards
- Verify AIPI MCP server restarted after changes

### Tests timeout or show "endpoint not available"
- This is expected if endpoints aren't implemented
- Tests gracefully skip these endpoints
- Smoke test still provides basic validation

### NATS queries fail from endpoint
- Verify `natsConnection` is initialized and connected
- Check NATS server is running on the expected port
- Ensure para_bot is running: `ps aux | grep para_bot`

## Example: Full Implementation

Here's a complete handler file:

```typescript
// src/test-handlers.ts

import { NatsConnection } from "nats";
import { Server as MCPServer } from "@modelcontextprotocol/sdk/server/index.js";

export async function testParaHandler(
  nats: NatsConnection,
  req: any,
  res: any
) {
  const { subject, query, searchContent } = req.body;

  if (!subject || !query) {
    return res.status(400).json({
      ok: false,
      error: "Missing subject or query",
    });
  }

  try {
    const timeout = 5000;
    const response = await nats.request(
      subject,
      JSON.stringify({
        query,
        search_content: searchContent || false,
      }),
      { timeout }
    );

    const data = JSON.parse(new TextDecoder().decode(response.data));
    res.json({ ok: true, data });
  } catch (error: any) {
    res.status(500).json({
      ok: false,
      error: error.message,
    });
  }
}

export async function testListToolsHandler(
  mcp: MCPServer,
  req: any,
  res: any
) {
  try {
    // Get tools from MCP server
    // Implementation depends on your MCP setup
    res.json([
      {
        name: "para_query",
        description: "Search PARA filesystem",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Search query" },
            search_content: {
              type: "boolean",
              description: "Search file contents",
            },
          },
        },
      },
    ]);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
}

export async function testNatsStatusHandler(
  nats: NatsConnection,
  req: any,
  res: any
) {
  try {
    const stats = nats.stats();
    res.json({
      connected: !nats.isDraining(),
      inMsgs: stats.inMsgs,
      inBytes: stats.inBytes,
      outMsgs: stats.outMsgs,
      outBytes: stats.outBytes,
    });
  } catch (error: any) {
    res.status(500).json({
      connected: false,
      error: error.message,
    });
  }
}
```

## Next Steps

1. Implement test endpoints in AIPI MCP server
2. Run full test suite: `npm test`
3. Verify all tests pass: `npm test -- --reporter=verbose`
4. Add test results to CI/CD pipeline
5. Set up GitHub Actions to run tests on PRs
