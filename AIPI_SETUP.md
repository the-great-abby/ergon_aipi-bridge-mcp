# AIPI Bridge MCP Setup Guide

This guide walks through configuring AIPI to use the Bot Army bridge via the AIPI Bridge MCP server.

## Overview

AIPI Bridge MCP is an SSE-transport MCP server that exposes a curated set of Bot Army tools to external clients (like AIPI's Custom MCP skill). It lets AIPI:

- **Ask questions** about your Bot Army system (via `bridge.chat`)
- **List, create, search, and complete GTD tasks**
- **Search internal documentation**
- **Roll dice** for gaming and entertainment
- **Save and restore context** across sessions

## Prerequisites

1. **Running Bot Army system** with NATS on prod (port 4222)
2. **ngrok tunnel** for AIPI Bridge MCP (port 39895)
3. **AIPI subscription** with Custom MCP skill enabled
4. **Bearer token** for authentication (set when starting the server)

## Step 1: Start the AIPI Bridge MCP Server

From the monorepo root:

```bash
make start-aipi-bridge-mcp TOKEN=your-secret-token
```

**Output:**
```
> aipi-bridge-mcp@0.2.0 start
> node dist/index.js

Server listening on port 39895
SSE endpoint: http://localhost:39895/sse
Message endpoint: http://localhost:39895/messages
Health endpoint: http://localhost:39895/health
```

**Important:** The `TOKEN` value must match what you configure in AIPI. Keep it secret and unique.

### Verify Server is Running

```bash
make aipi-bridge-mcp-health
```

Should print: `✓ AIPI Bridge MCP healthy on :39895`

### Run Smoke Test (Optional)

```bash
make aipi-bridge-mcp-smoke-test
```

Should show all 9 tools listed and SSE round-trip working.

## Step 2: Get Your ngrok Tunnel URL

The ngrok tunnel exposes your local MCP server to the internet so AIPI can reach it:

```bash
cat /var/log/bot_army/ngrok-url-aipi-bridge-mcp.txt
```

**Example output:**
```
https://abc123def456-us.ngrok-free.app
```

Keep this URL — you'll use it in AIPI's settings.

## Step 3: Configure AIPI's Custom MCP

In AIPI, open Settings → Skills → Custom MCP and add:

| Field | Value |
|-------|-------|
| **MCP Server Name** | `Bot Army` |
| **Transport** | `SSE` |
| **SSE URL** | `https://abc123def456-us.ngrok-free.app/sse` |
| **Auth Method** | `Bearer Token` |
| **Bearer Token** | `your-secret-token` (same as `TOKEN=` above) |

Then save and enable the skill.

## Available Tools

Once configured, AIPI can use these tools:

### Information & Planning

| Tool | Purpose |
|------|---------|
| **bridge_chat** | Ask Bot Army anything: tasks, bot status, system info. Uses LLM to synthesize answers. |
| **gtd_task_list** | Get your current GTD task list. |
| **gtd_task_search** | Search tasks by text, status (active/done/waiting), or context. |
| **internal_docs_query** | Semantic search over internal documentation (runbooks, patterns, reference). |
| **graph_query** | Query the Bot Army dependency graph (what services depend on what). |

### Task Management

| Tool | Purpose |
|------|---------|
| **gtd_task_create** | Create a new GTD task. Auto-adds a verification block if missing. |
| **gtd_task_complete** | Mark a task as done. |

### Utilities

| Tool | Purpose |
|------|---------|
| **random_roll** | Roll dice (e.g., "d20", "2d6+3"). Stateless, no data access. |
| **save_context** | Save the current conversation context for later restore. |
| **restore_context** | Load a previously saved context. |

## Example Conversations

### Ask About Your System

```
You: "What bots are running on air node?"

AIPI uses bridge_chat to ask Bot Army.
Bot Army responds with: GTD, LLM, Context Broker, Para, Inbox, and 6 others.

AIPI: "The air node is running 11 bots. The main ones are GTD bot 
(handles planning tasks), LLM bot (serves language models), and Context 
Broker (syncs state across bots). Others include Para (knowledge base), 
Inbox (notification aggregation), and specialized handlers for email, 
fitness tracking, advocacy, and more."
```

### Create a Task

```
You: "Create a task: Review AIPI integration before Sept 1"

AIPI uses gtd_task_create with text and deadline.
Bot Army creates the task, returns task_id: "abc-123"

AIPI: "✓ Created task: 'Review AIPI integration before Sept 1' 
Task ID: abc-123. You can mark it done or update it anytime."
```

### Search Tasks

```
You: "Show me waiting tasks"

AIPI uses gtd_task_search with status=waiting.
Bot Army returns: 3 tasks waiting on external input.

AIPI: "You have 3 waiting tasks:
1. Response from recruitment firm (waiting since Aug 15)
2. Feedback on proposal (waiting since Aug 18)
3. Contractor availability confirmation (waiting since Aug 20)"
```

## Troubleshooting

### "Connection refused" or "No responder"

**Cause:** Bot Army services aren't responding on prod NATS.

**Fix:**
1. Verify prod NATS is running: `nats server check -s nats://localhost:4222`
2. Verify GTD bot is running: `ps aux | grep gtd | grep beam`
3. Check bot logs: `tail -50 /var/log/bot_army/gtd_bot.log`

### "Unauthorized" or 403 error

**Cause:** Bearer token mismatch.

**Fix:**
- Verify AIPI's token matches your `TOKEN=` value
- Restart the server if you changed the token: `pkill -f aipi-bridge-mcp && make start-aipi-bridge-mcp TOKEN=new-token`

### "ngrok URL not found"

**Cause:** ngrok tunnel wasn't created or stopped.

**Fix:**
1. Verify ngrok is running: `ps aux | grep ngrok`
2. Check health: `make aipi-bridge-mcp-health` (should show healthy)
3. Re-deploy ngrok: `cd ~/code/bots/bot_army_infra && make deploy-ngrok`
4. Get URL: `cat /var/log/bot_army/ngrok-url-aipi-bridge-mcp.txt`

### Tools not appearing in AIPI

**Cause:** SSE handshake failed or MCP server crashed.

**Fix:**
1. Check server logs: `tail -50 /tmp/aipi-mcp.log` (if running in background)
2. Run smoke test: `make aipi-bridge-mcp-smoke-test`
3. Restart server: `pkill -f aipi-bridge-mcp && make start-aipi-bridge-mcp TOKEN=your-token`

## Security Notes

- **Token:** Use a strong, random token (not "test-token" in production)
- **ngrok URL:** Keep it private; it gives full access to Bot Army via MCP
- **Firewall:** ngrok is public by default; consider region restrictions if available
- **Rate Limits:** ngrok free tier has bandwidth limits; upgrade if you hit them

## Advanced: Running in Background

To keep the server running after you close the terminal:

```bash
nohup make start-aipi-bridge-mcp TOKEN=your-token > /tmp/aipi-mcp.log 2>&1 &
```

Or use a launchd plist (similar to ngrok) for persistent service.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                         AIPI Cloud                           │
│  (Custom MCP Client)                                         │
└────────────────────────┬────────────────────────────────────┘
                         │
                    HTTPS over ngrok
                   (SSE Transport)
                         │
    ┌────────────────────▼────────────────────┐
    │  ngrok Tunnel (public-facing)           │
    │  https://abc123-us.ngrok-free.app       │
    └────────────────────┬────────────────────┘
                         │
                    localhost:39895
                         │
    ┌────────────────────▼────────────────────┐
    │  AIPI Bridge MCP Server (Node.js)       │
    │  - SSE Endpoint: /sse                   │
    │  - Message Endpoint: /messages          │
    │  - Health: /health                      │
    └────────────────────┬────────────────────┘
                         │
                    NATS (prod)
                  localhost:4222
                         │
    ┌────────────────────▼────────────────────┐
    │     Bot Army Services                   │
    │  ┌─────────────┐  ┌──────────────────┐  │
    │  │  GTD Bot    │  │  LLM Bot         │  │
    │  └─────────────┘  └──────────────────┘  │
    │  ┌─────────────┐  ┌──────────────────┐  │
    │  │ Inbox       │  │ Context Broker   │  │
    │  └─────────────┘  └──────────────────┘  │
    └─────────────────────────────────────────┘
```

## Support

For issues or questions:
- Check `tools/aipi-bridge-mcp/README.md` for technical details
- Review bot logs in `/var/log/bot_army/`
- Run smoke test: `make aipi-bridge-mcp-smoke-test`
