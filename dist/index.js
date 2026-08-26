#!/usr/bin/env node
/**
 * AIPI Bridge MCP Server
 *
 * SSE-transport MCP server for external clients that only speak SSE (e.g.
 * AIPI's "Custom MCPs" skill config, which documents SSE as the only
 * supported format — see https://static.aipi.com/AIPI_InstructionBook).
 *
 * Deliberately curated, not a generic bridge.* passthrough: this is meant to
 * be reachable from a third-party vendor's cloud (via ngrok), not a trusted
 * local dev session, so it exposes exactly three tools rather than letting a
 * caller invoke arbitrary bridge.* subjects. For local/trusted MCP clients
 * that want the full surface, use tools/nats-gateway-mcp instead (stdio,
 * generic bridge_request tool).
 *
 * Tools:
 * - bridge_chat: ask Bot Army a question via the ChatResponder
 * - gtd_task_list: list GTD tasks
 * - gtd_task_create: create a GTD task (with Verification block enforcement)
 * - gtd_task_complete: mark a task complete
 * - gtd_task_search: search tasks by text
 * - internal_docs_query: semantic search over the internal docs corpus
 * - graph_query: query the Knowledge Graph for relationships and architecture
 * - save_context: externalize the current thread of thought
 * - restore_context: retrieve the last saved mental state
 * - random_roll: dice roll (novelty, no side effects)
 *
 * bridge.task.update and bridge.project.* are deliberately not exposed here:
 * update risks a misheard voice command silently mutating an existing task
 * with no confirmation screen, and bridge.project.list is a known-broken
 * responder (returns empty despite tasks carrying project_ids) as of
 * 2026-08-15.
 */
import { connect, JSONCodec } from "nats";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import express from "express";
import { z } from "zod";
const NATS_URL = process.env.NATS_URL ?? "nats://localhost:4222";
const PORT = Number(process.env.AIPI_BRIDGE_MCP_PORT ?? 39895);
const AUTH_TOKEN = process.env.AIPI_BRIDGE_MCP_TOKEN ?? "";
if (!AUTH_TOKEN) {
    console.warn("⚠️  AIPI_BRIDGE_MCP_TOKEN is not set — the SSE endpoint is unauthenticated. " +
        "Required before tunneling this externally (e.g. via ngrok).");
}
// NATS connection (for tool execution)
let natsConn = null;
async function getNatsConnection() {
    if (natsConn)
        return natsConn;
    try {
        natsConn = await connect({ servers: NATS_URL });
        return natsConn;
    }
    catch (e) {
        console.error("Failed to connect to NATS:", e);
        return null;
    }
}
const jc = JSONCodec();
async function withConnection(fn) {
    // Use persistent connection instead of creating a new one for every call
    const nc = await getNatsConnection();
    if (!nc) {
        throw new Error("Failed to get NATS connection");
    }
    return fn(nc);
}
async function bridgeRequest(subject, payload, timeoutMs) {
    return withConnection(async (nc) => {
        const msg = await nc.request(subject, jc.encode(payload), { timeout: timeoutMs });
        return jc.decode(msg.data);
    });
}
function jsonBlock(label, subject, result) {
    return [`**${label}:** \`${subject}\``, "", "```json", JSON.stringify(result, null, 2), "```"].join("\n");
}
function errorBlock(label, subject, err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
        content: [{ type: "text", text: `**${label} failed**\n- Subject: ${subject}\n- Error: ${message}` }],
        isError: true,
    };
}
// Matches the ## Verification block contract in .claude/skills/gtd/skill.md.
// Test command is left TBD rather than guessing a `mix test` invocation —
// tasks created from an external voice device aren't necessarily about any
// particular bot's codebase.
function ensureVerificationBlock(description, title) {
    const base = description?.trim() || "(created via AIPI bridge)";
    if (/##\s*Verification/i.test(base))
        return base;
    const today = new Date().toISOString().slice(0, 10);
    return [
        base,
        "",
        "## Verification",
        `Acceptance Criteria: ${title}`,
        "Test case: TBD",
        "Test command: TBD",
        `Verification updated: ${today}`,
    ].join("\n");
}
function buildServer() {
    const server = new McpServer({ name: "aipi-bridge-mcp", version: "0.2.0" });
    server.registerTool("check_job_status", {
        description: "Check the status and result of a deferred background job. Use this when a tool returns 'accepted' with a job_id.",
        inputSchema: z.object({
            job_id: z.string().min(1).describe("The job_id returned by the initial request"),
        }),
    }, async ({ job_id }) => {
        const subject = "bridge.job.status";
        try {
            const result = await bridgeRequest(subject, { job_id }, 55_000);
            // Check if the response indicates an error
            if (result && typeof result === "object" && !("ok" in result ? result.ok : true)) {
                const error = "error" in result ? String(result.error) : "Unknown error";
                return {
                    content: [{ type: "text", text: `**check_job_status failed**\n- Job ID: ${job_id}\n- Error: ${error}` }],
                    isError: true,
                };
            }
            return { content: [{ type: "text", text: jsonBlock("check_job_status", subject, result) }] };
        }
        catch (err) {
            return errorBlock("check_job_status", subject, err);
        }
    });
    server.registerTool("para_ls", {
        description: "List contents of a directory in the PARA filesystem. Supports recursive walking.",
        inputSchema: z.object({
            relative_path: z.string().min(1).describe("Path relative to PARA root, e.g. 'projects/Bot Army'"),
            recursive: z.boolean().optional().default(false).describe("Whether to walk subdirectories recursively"),
        }),
    }, async ({ relative_path, recursive }) => {
        const subject = "para.fs.list";
        try {
            const result = await bridgeRequest(subject, { relative_path, recursive }, 55_000);
            return { content: [{ type: "text", text: jsonBlock("para_ls", subject, result) }] };
        }
        catch (err) {
            return errorBlock("para_ls", subject, err);
        }
    });
    server.registerTool("para_read", {
        description: "Read a file from the PARA filesystem.",
        inputSchema: z.object({
            relative_path: z.string().min(1).describe("Path relative to PARA root, e.g. 'projects/Bot Army/task.md'"),
        }),
    }, async ({ relative_path }) => {
        const subject = "para.fs.read";
        try {
            const result = await bridgeRequest(subject, { relative_path }, 55_000);
            return { content: [{ type: "text", text: jsonBlock("para_read", subject, result) }] };
        }
        catch (err) {
            return errorBlock("para_read", subject, err);
        }
    });
    server.registerTool("para_write", {
        description: "Write or append content to a file in the PARA filesystem.",
        inputSchema: z.object({
            relative_path: z.string().min(1).describe("Path relative to PARA root"),
            content: z.string().min(1).describe("UTF-8 content to write"),
            mode: z.enum(["write", "append"]).optional().default("write").describe("Write mode: 'write' overwrites, 'append' adds to end"),
        }),
    }, async ({ relative_path, content, mode }) => {
        const subject = "bridge.para.fs.write";
        try {
            const result = await bridgeRequest(subject, { relative_path, content, mode }, 55_000);
            return { content: [{ type: "text", text: jsonBlock("para_write", subject, result) }] };
        }
        catch (err) {
            return errorBlock("para_write", subject, err);
        }
    });
    server.registerTool("bridge_chat", {
        description: "Ask Bot Army a question via the ChatResponder (tasks, bots, system status). Answers in plain language. May return 'accepted' with a job_id; poll check_job_status if so.",
        inputSchema: z.object({
            query: z.string().min(1).describe("Natural-language question, e.g. 'what are my tasks?'"),
        }),
    }, async ({ query }) => {
        const subject = "bridge.chat";
        try {
            const result = await bridgeRequest(subject, { query }, 155_000);
            return { content: [{ type: "text", text: jsonBlock("bridge_chat", subject, result) }] };
        }
        catch (err) {
            return errorBlock("bridge_chat", subject, err);
        }
    });
    server.registerTool("gtd_task_list", {
        description: "List GTD tasks from Bot Army.",
        inputSchema: z.object({
            limit: z.number().int().min(1).max(200).default(50).describe("Max tasks to return"),
            offset: z.number().int().min(0).default(0).describe("Pagination offset"),
        }),
    }, async ({ limit, offset }) => {
        const subject = "bridge.task.list";
        try {
            const result = await bridgeRequest(subject, { limit, offset }, 555_000);
            return { content: [{ type: "text", text: jsonBlock("gtd_task_list", subject, result) }] };
        }
        catch (err) {
            return errorBlock("gtd_task_list", subject, err);
        }
    });
    server.registerTool("gtd_task_create", {
        description: "Create a GTD task in Bot Army. Deduplicates against active tasks with the same title (returns the existing task instead of creating a duplicate).",
        inputSchema: z.object({
            title: z.string().min(1).describe("Task title"),
            description: z.string().optional().describe("Task description (a Verification block is appended if missing)"),
            context: z.enum(["inbox", "next", "someday", "reference", "waiting"]).optional(),
            priority: z.enum(["low", "normal", "high"]).default("normal"),
            labels: z.array(z.string()).optional(),
            project_id: z.string().optional(),
            parent_task_id: z.string().optional(),
        }),
    }, async ({ title, description, context, priority, labels, project_id, parent_task_id }) => {
        const subject = "bridge.task.create";
        const payload = {
            title,
            description: ensureVerificationBlock(description, title),
            priority,
        };
        if (context)
            payload.context = context;
        if (labels)
            payload.labels = labels;
        if (project_id)
            payload.project_id = project_id;
        if (parent_task_id)
            payload.parent_task_id = parent_task_id;
        try {
            const result = await bridgeRequest(subject, payload, 555_000);
            // Never report success without a concrete task_id in the response —
            // a bare "ok" or empty reply is not proof the task was created.
            const taskId = typeof result === "object" && result !== null && "task_id" in result
                ? result.task_id
                : undefined;
            if (typeof taskId === "string" && taskId.length > 0) {
                return {
                    content: [
                        { type: "text", text: `Created task ${taskId}: "${title}"\n\n` + jsonBlock("gtd_task_create", subject, result) },
                    ],
                };
            }
            return {
                content: [
                    {
                        type: "text",
                        text: `gtd_task_create did not return a task_id — cannot confirm creation succeeded.\n\n` +
                            jsonBlock("gtd_task_create (unconfirmed)", subject, result),
                    },
                ],
                isError: true,
            };
        }
        catch (err) {
            return errorBlock("gtd_task_create", subject, err);
        }
    });
    server.registerTool("gtd_task_complete", {
        description: "Mark a GTD task as complete.",
        inputSchema: z.object({
            task_id: z.string().min(1).describe("The task_id to complete"),
        }),
    }, async ({ task_id }) => {
        const subject = "bridge.task.complete";
        try {
            const result = await bridgeRequest(subject, { task_id }, 555_000);
            return { content: [{ type: "text", text: jsonBlock("gtd_task_complete", subject, result) }] };
        }
        catch (err) {
            return errorBlock("gtd_task_complete", subject, err);
        }
    });
    server.registerTool("gtd_task_search", {
        description: "Search GTD tasks by text query, e.g. \"find my task about the greek trip\".",
        inputSchema: z.object({
            query: z.string().min(1).describe("Search text"),
            status: z.enum(["active", "completed", "deleted"]).optional().describe("Filter by status"),
            context: z
                .enum(["inbox", "next", "someday", "reference", "waiting"])
                .optional()
                .describe("Filter by GTD context"),
            limit: z.number().int().min(1).max(200).default(50),
            offset: z.number().int().min(0).default(0),
        }),
    }, async ({ query, status, context, limit, offset }) => {
        const subject = "bridge.task.search";
        const filters = {};
        if (status)
            filters.status = status;
        if (context)
            filters.context = context;
        try {
            const result = await bridgeRequest(subject, { query, filters, limit, offset }, 555_000);
            return { content: [{ type: "text", text: jsonBlock("gtd_task_search", subject, result) }] };
        }
        catch (err) {
            return errorBlock("gtd_task_search", subject, err);
        }
    });
    server.registerTool("internal_docs_query", {
        description: "Semantic search over Bot Army's internal docs corpus, e.g. \"what did I write about X\". May return 'accepted' with a job_id; poll check_job_status if so.",
        inputSchema: z.object({
            query: z.string().min(1).describe("Search text"),
            limit: z.number().int().min(1).max(50).default(5),
        }),
    }, async ({ query, limit }) => {
        const subject = "bridge.internal_docs.query";
        try {
            const result = await bridgeRequest(subject, { query, limit }, 555_000);
            return { content: [{ type: "text", text: jsonBlock("internal_docs_query", subject, result) }] };
        }
        catch (err) {
            return errorBlock("internal_docs_query", subject, err);
        }
    });
    server.registerTool("graph_query", {
        description: "Search the Bot Army Knowledge Graph for relationships and architecture. May return 'accepted' with a job_id; poll check_job_status if so.",
        inputSchema: z.object({
            query: z.string().min(1).describe("The relationship or component to search for"),
            repo_path: z.string().min(1).describe("Absolute path to the repository to query"),
            search_type: z.enum(["semantic", "exact"]).default("semantic").describe("Type of search to perform"),
        }),
    }, async ({ query, repo_path, search_type }) => {
        const subject = "bridge.graph.search";
        try {
            const result = await bridgeRequest(subject, { query, repo_path, search_type }, 155_000);
            return { content: [{ type: "text", text: jsonBlock("graph_query", subject, result) }] };
        }
        catch (err) {
            return errorBlock("graph_query", subject, err);
        }
    });
    server.registerTool("random_roll", {
        description: "Roll dice using standard notation (e.g. '2d6', '1d20+3'). Pure novelty — no side effects.",
        inputSchema: z.object({
            notation: z.string().min(1).describe("Dice notation, e.g. '2d6', '1d20+3'"),
            purpose: z.string().optional().describe("Optional label for the roll, e.g. 'aipi_fun_roll'"),
        }),
    }, async ({ notation, purpose }) => {
        const subject = "bridge.random.roll";
        const payload = { notation };
        if (purpose)
            payload.purpose = purpose;
        try {
            const result = await bridgeRequest(subject, payload, 555_000);
            return { content: [{ type: "text", text: jsonBlock("random_roll", subject, result) }] };
        }
        catch (err) {
            return errorBlock("random_roll", subject, err);
        }
    });
    server.registerTool("save_context", {
        description: "Externalize the current thread of thought or context to be restored later, e.g. 'I'm halfway through fixing the NATS timeout'.",
        inputSchema: z.object({
            state: z.string().min(1).describe("The mental state or thought to save"),
        }),
    }, async ({ state }) => {
        const subject = "bridge.context.save";
        try {
            const result = await bridgeRequest(subject, { state }, 555_000);
            return { content: [{ type: "text", text: jsonBlock("save_context", subject, result) }] };
        }
        catch (err) {
            return errorBlock("save_context", subject, err);
        }
    });
    server.registerTool("restore_context", {
        description: "Retrieve the last saved mental state or context to resume work after an interruption.",
        inputSchema: z.object({}),
    }, async () => {
        const subject = "bridge.context.restore";
        try {
            const result = await bridgeRequest(subject, {}, 555_000);
            return { content: [{ type: "text", text: jsonBlock("restore_context", subject, result) }] };
        }
        catch (err) {
            return errorBlock("restore_context", subject, err);
        }
    });
    // Fitness: Kinetic-session coaching (one card at a time, ADHD-first)
    server.registerTool("fitness_session_start", {
        description: "Start a kinetic-session workout. One card at a time, ADHD-first. Responds with first exercise and session state.",
        inputSchema: z.object({
            routine: z.string().default("Quick Workout").describe("Workout routine"),
            energy_level: z.enum(["low", "medium", "high"]).default("medium").describe("Current energy"),
        }),
    }, async ({ routine, energy_level }) => {
        const subject = "bridge.fitness.session.start";
        try {
            const result = await bridgeRequest(subject, { routine, energy_level }, 555_000);
            return { content: [{ type: "text", text: jsonBlock("fitness_session_start", subject, result) }] };
        }
        catch (err) {
            return errorBlock("fitness_session_start", subject, err);
        }
    });
    server.registerTool("fitness_session_update", {
        description: "Log exercise, get next action. Supports adjustments: 'gassed', 'too_heavy', 'strong'.",
        inputSchema: z.object({
            session_id: z.string().min(1).describe("Session ID"),
            reps: z.number().int().optional().describe("Reps completed"),
            weight: z.number().optional().describe("Weight (kg)"),
            time_seconds: z.number().int().optional().describe("Time (seconds)"),
            adjustment: z.enum(["too_heavy", "gassed", "strong"]).optional().describe("Feedback on adjustment"),
        }),
    }, async ({ session_id, reps, weight, time_seconds, adjustment }) => {
        const subject = "bridge.fitness.session.update";
        try {
            const result = await bridgeRequest(subject, { session_id, reps, weight, time_seconds, adjustment }, 555_000);
            return { content: [{ type: "text", text: jsonBlock("fitness_session_update", subject, result) }] };
        }
        catch (err) {
            return errorBlock("fitness_session_update", subject, err);
        }
    });
    server.registerTool("fitness_session_end", {
        description: "Close workout session and capture progress to PARA fitness tracker.",
        inputSchema: z.object({
            session_id: z.string().min(1).describe("Session ID to close"),
        }),
    }, async ({ session_id }) => {
        const subject = "bridge.fitness.session.end";
        try {
            const result = await bridgeRequest(subject, { session_id }, 555_000);
            return { content: [{ type: "text", text: jsonBlock("fitness_session_end", subject, result) }] };
        }
        catch (err) {
            return errorBlock("fitness_session_end", subject, err);
        }
    });
    // 8 Progress Tools: capture, energy, journal, message, daily, project, decision, timer, charts
    server.registerTool("inbox_capture", { description: "Capture to PARA inbox with tags.", inputSchema: z.object({ text: z.string().min(1), tags: z.array(z.string()).optional() }) }, async ({ text, tags }) => { const subject = "bridge.inbox.capture"; try {
        const result = await bridgeRequest(subject, { text, tags }, 55_000);
        return { content: [{ type: "text", text: jsonBlock("inbox_capture", subject, result) }] };
    }
    catch (err) {
        return errorBlock("inbox_capture", subject, err);
    } });
    server.registerTool("energy_log", { description: "Log energy level (high/medium/low) for pattern tracking.", inputSchema: z.object({ level: z.enum(["high", "medium", "low"]), note: z.string().optional() }) }, async ({ level, note }) => { const subject = "bridge.energy.log"; try {
        const result = await bridgeRequest(subject, { level, note }, 55_000);
        return { content: [{ type: "text", text: jsonBlock("energy_log", subject, result) }] };
    }
    catch (err) {
        return errorBlock("energy_log", subject, err);
    } });
    server.registerTool("journal_append", { description: "Daily reflection to PARA journal.", inputSchema: z.object({ entry: z.string().min(1), mood: z.enum(["positive", "neutral", "negative"]).optional() }) }, async ({ entry, mood }) => { const subject = "bridge.journal.append"; try {
        const result = await bridgeRequest(subject, { entry, mood }, 55_000);
        return { content: [{ type: "text", text: jsonBlock("journal_append", subject, result) }] };
    }
    catch (err) {
        return errorBlock("journal_append", subject, err);
    } });
    server.registerTool("synapse_message", { description: "Send Discord message via Synapse.", inputSchema: z.object({ text: z.string().min(1), channel: z.string().min(1), urgent: z.boolean().optional() }) }, async ({ text, channel, urgent }) => { const subject = "bridge.synapse.message"; try {
        const result = await bridgeRequest(subject, { text, channel, urgent }, 55_000);
        return { content: [{ type: "text", text: jsonBlock("synapse_message", subject, result) }] };
    }
    catch (err) {
        return errorBlock("synapse_message", subject, err);
    } });
    server.registerTool("daily_brief", { description: "Today's one-card summary: top tasks, fitness, energy, system health.", inputSchema: z.object({}) }, async () => { const subject = "bridge.daily.brief"; try {
        const result = await bridgeRequest(subject, {}, 55_000);
        return { content: [{ type: "text", text: jsonBlock("daily_brief", subject, result) }] };
    }
    catch (err) {
        return errorBlock("daily_brief", subject, err);
    } });
    server.registerTool("project_status", { description: "Current project progress, blockers, next milestone.", inputSchema: z.object({ project_id: z.string().optional() }) }, async ({ project_id }) => { const subject = "bridge.project.status"; try {
        const result = await bridgeRequest(subject, { project_id }, 55_000);
        return { content: [{ type: "text", text: jsonBlock("project_status", subject, result) }] };
    }
    catch (err) {
        return errorBlock("project_status", subject, err);
    } });
    server.registerTool("decision_helper", { description: "2-option decision support with recommendation.", inputSchema: z.object({ option_a: z.string().min(1), option_b: z.string().min(1), context: z.string().optional() }) }, async ({ option_a, option_b, context }) => { const subject = "bridge.decision.help"; try {
        const result = await bridgeRequest(subject, { option_a, option_b, context }, 55_000);
        return { content: [{ type: "text", text: jsonBlock("decision_helper", subject, result) }] };
    }
    catch (err) {
        return errorBlock("decision_helper", subject, err);
    } });
    server.registerTool("timer_start", {
        description: "Start work session timer (pomodoro/custom).",
        inputSchema: z.object({
            name: z.string().optional().default("Focus"),
            duration_minutes: z.number().optional().default(25),
        }),
    }, async ({ name, duration_minutes }) => {
        const subject = "bridge.timer.start";
        try {
            const result = await bridgeRequest(subject, { name, duration_minutes }, 55_000);
            // Check if the response indicates an error
            if (result && typeof result === "object" && !("ok" in result ? result.ok : true)) {
                const error = "error" in result ? String(result.error) : "Unknown error";
                return {
                    content: [{ type: "text", text: `**timer_start failed**\n- Subject: ${subject}\n- Error: ${error}` }],
                    isError: true,
                };
            }
            return { content: [{ type: "text", text: jsonBlock("timer_start", subject, result) }] };
        }
        catch (err) {
            return errorBlock("timer_start", subject, err);
        }
    });
    server.registerTool("timer_status", { description: "Check active timer progress.", inputSchema: z.object({ timer_id: z.string().min(1) }) }, async ({ timer_id }) => { const subject = "bridge.timer.status"; try {
        const result = await bridgeRequest(subject, { timer_id }, 55_000);
        return { content: [{ type: "text", text: jsonBlock("timer_status", subject, result) }] };
    }
    catch (err) {
        return errorBlock("timer_status", subject, err);
    } });
    server.registerTool("timer_complete", { description: "End timer, log to PARA.", inputSchema: z.object({ timer_id: z.string().min(1) }) }, async ({ timer_id }) => { const subject = "bridge.timer.complete"; try {
        const result = await bridgeRequest(subject, { timer_id }, 55_000);
        return { content: [{ type: "text", text: jsonBlock("timer_complete", subject, result) }] };
    }
    catch (err) {
        return errorBlock("timer_complete", subject, err);
    } });
    server.registerTool("chart_render", { description: "Visualize + markdown summary from PARA (energy/fitness/tasks).", inputSchema: z.object({ chart_type: z.enum(["energy", "fitness", "tasks"]), days: z.number().optional().default(7), format: z.enum(["svg", "markdown"]).optional().default("svg"), store: z.boolean().optional().default(true) }) }, async ({ chart_type, days, format, store }) => { const subject = "bridge.chart.render"; try {
        const result = await bridgeRequest(subject, { chart_type, days, format, store }, 55_000);
        return { content: [{ type: "text", text: jsonBlock("chart_render", subject, result) }] };
    }
    catch (err) {
        return errorBlock("chart_render", subject, err);
    } });
    // Mobile walk companion: system health + habits
    server.registerTool("system_health", { description: "Quick check: Claude Bridge health status (all bots running? any issues?)", inputSchema: z.object({}) }, async () => { const subject = "bot.claude_bridge.health"; try {
        const result = await bridgeRequest(subject, {}, 55_000);
        return { content: [{ type: "text", text: jsonBlock("system_health", subject, result) }] };
    }
    catch (err) {
        return errorBlock("system_health", subject, err);
    } });
    server.registerTool("habits_status", { description: "Current streaks: Fitness 7d ✓ | Outreach 2d ⚠️ (walking companion)", inputSchema: z.object({}) }, async () => { const subject = "bridge.habits.status"; try {
        const result = await bridgeRequest(subject, {}, 55_000);
        return { content: [{ type: "text", text: jsonBlock("habits_status", subject, result) }] };
    }
    catch (err) {
        return errorBlock("habits_status", subject, err);
    } });
    // Workflow builder: chain actions together
    server.registerTool("workflow_execute", { description: "Chain multiple actions: capture+task, energy+suggest, habits+nudge, or custom steps. May return 'accepted' with a job_id; poll check_job_status if so.", inputSchema: z.object({ name: z.string().optional().describe("Predefined: capture_and_task, energy_and_suggest, habits_and_nudge"), steps: z.array(z.object({ subject: z.string().describe("bridge.* subject"), params: z.record(z.any()).optional().describe("Parameters for subject") })).optional().describe("Custom steps if no predefined name") }) }, async ({ name, steps }) => { const subject = "bridge.workflow.execute"; try {
        const result = await bridgeRequest(subject, { name, steps }, 55_000);
        return { content: [{ type: "text", text: jsonBlock("workflow_execute", subject, result) }] };
    }
    catch (err) {
        return errorBlock("workflow_execute", subject, err);
    } });
    // Inbound awareness: pull data from your world
    server.registerTool("para_query", {
        description: "Search PARA: \"What's my plan?\", \"Project X notes?\", \"Recent progress?\". Automatically polls for results if job is async.",
        inputSchema: z.object({
            query: z.string().optional().describe("Text to search"),
            folder: z.string().optional().describe("Folder to search: projects, inbox, health, etc."),
            days: z.number().optional().default(30).describe("Look back N days"),
        }),
    }, async ({ query, folder, days }) => {
        const subject = "bridge.para.query";
        try {
            let result = await bridgeRequest(subject, { query, folder, days }, 55_000);
            // If result is async, poll for completion
            if (result && typeof result === "object" && "status" in result && result.status === "accepted" && "job_id" in result) {
                const job_id = result.job_id;
                const maxAttempts = 20; // ~60 seconds (3s * 20)
                let attempts = 0;
                while (attempts < maxAttempts) {
                    await new Promise((resolve) => setTimeout(resolve, 3000)); // Wait 3 seconds
                    attempts++;
                    try {
                        const statusResult = await bridgeRequest("bridge.job.status", { job_id }, 55_000);
                        if (statusResult && typeof statusResult === "object") {
                            // Check for error in response
                            if (!("ok" in statusResult ? statusResult.ok : true)) {
                                const error = "error" in statusResult ? String(statusResult.error) : "Unknown error";
                                console.error(`Job error: ${error}`);
                                return {
                                    content: [
                                        {
                                            type: "text",
                                            text: `**para_query job error**\n- Subject: ${subject}\n- Job ID: ${job_id}\n- Error: ${error}`,
                                        },
                                    ],
                                    isError: true,
                                };
                            }
                            // Check if job is done
                            if ("status" in statusResult && statusResult.status === "done") {
                                result = statusResult;
                                break;
                            }
                        }
                    }
                    catch (err) {
                        console.error(`Error polling job status: ${err}`);
                        // Continue polling
                    }
                }
                if (attempts >= maxAttempts) {
                    return {
                        content: [
                            {
                                type: "text",
                                text: `**para_query job timeout**\n- Subject: ${subject}\n- Job ID: ${job_id}\n- Status: Polling exceeded 60 seconds. Job may still be processing.`,
                            },
                        ],
                        isError: true,
                    };
                }
            }
            return { content: [{ type: "text", text: jsonBlock("para_query", subject, result) }] };
        }
        catch (err) {
            return errorBlock("para_query", subject, err);
        }
    });
    server.registerTool("people_action_items", { description: "Who needs what from you? Louiza waiting? Team needs review? Outreach overdue?", inputSchema: z.object({}) }, async () => { const subject = "bridge.people.action_items"; try {
        const result = await bridgeRequest(subject, {}, 55_000);
        return { content: [{ type: "text", text: jsonBlock("people_action_items", subject, result) }] };
    }
    catch (err) {
        return errorBlock("people_action_items", subject, err);
    } });
    // Decision roller: dice-based decision making
    server.registerTool("decision_roll", { description: "Let the dice decide. Define choices, it picks d2/d3/d4/d6/d8/d10/d12/d20 and tells you which choice won.", inputSchema: z.object({ choices: z.array(z.string()).min(2).describe("Choices to roll for: [\"Go run\", \"Stretch\", \"Rest\"]"), question: z.string().optional().describe("The question being decided") }) }, async ({ choices, question }) => { const subject = "bridge.decision.roll"; try {
        const result = await bridgeRequest(subject, { choices, question }, 55_000);
        return { content: [{ type: "text", text: jsonBlock("decision_roll", subject, result) }] };
    }
    catch (err) {
        return errorBlock("decision_roll", subject, err);
    } });
    // Intelligent decision support: context-aware next action
    server.registerTool("next_action_suggest", {
        description: "Smart recommendation: given your energy, time, habits, and tasks—what should you actually do right now? Scores tasks and suggests top action.",
        inputSchema: z.object({}),
    }, async () => {
        const subject = "bridge.next_action.suggest";
        try {
            const result = await bridgeRequest(subject, {}, 55_000);
            // Check if the response indicates an error
            if (result && typeof result === "object" && !("ok" in result ? result.ok : true)) {
                const error = "error" in result ? String(result.error) : "Unknown error";
                return {
                    content: [{ type: "text", text: `**next_action_suggest failed**\n- Subject: ${subject}\n- Error: ${error}` }],
                    isError: true,
                };
            }
            return { content: [{ type: "text", text: jsonBlock("next_action_suggest", subject, result) }] };
        }
        catch (err) {
            return errorBlock("next_action_suggest", subject, err);
        }
    });
    return server;
}
async function main() {
    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));
    const transports = new Map();
    // OAuth token storage (will be set after OAuth endpoints defined)
    let oauthTokensForAuth;
    function checkAuth(req, res) {
        if (!AUTH_TOKEN)
            return true;
        const header = req.header("authorization") ?? "";
        // Check basic bearer token
        if (header === `Bearer ${AUTH_TOKEN}`)
            return true;
        // Check OAuth token (if defined)
        if (oauthTokensForAuth) {
            const token = header.replace("Bearer ", "");
            const tokenData = oauthTokensForAuth.get(token);
            if (tokenData && tokenData.expires_at > Date.now())
                return true;
        }
        res.status(401).json({ error: "unauthorized" });
        return false;
    }
    app.get("/sse", async (req, res) => {
        if (!checkAuth(req, res))
            return;
        const transport = new SSEServerTransport("/messages", res);
        transports.set(transport.sessionId, transport);
        res.on("close", () => transports.delete(transport.sessionId));
        await buildServer().connect(transport);
    });
    app.post("/messages", async (req, res) => {
        if (!checkAuth(req, res))
            return;
        const sessionId = req.query.sessionId;
        const transport = sessionId ? transports.get(sessionId) : undefined;
        if (!transport) {
            res.status(400).json({ error: "no active session for sessionId" });
            return;
        }
        await transport.handlePostMessage(req, res, req.body);
    });
    app.get("/", (_req, res) => {
        res.json({
            name: "AIPI Bridge MCP",
            version: "0.2.0",
            description: "MCP server for Bot Army via SSE transport",
            protocolVersion: "2025-11-25",
            capabilities: {
                tools: {
                    listChanged: true,
                },
            },
            tools: [
                { name: "gtd_task_list", description: "Get current GTD tasks" },
                { name: "gtd_task_create", description: "Create a new GTD task" },
                { name: "fitness_session_start", description: "Start a kinetic fitness session" },
                { name: "inbox_capture", description: "Capture to inbox" },
                { name: "energy_log", description: "Log current energy level" },
                { name: "journal_append", description: "Append to journal" },
                { name: "decision_helper", description: "Help with decisions" },
                { name: "timer_start", description: "Start a timer" },
                { name: "habits_status", description: "Check habit status" },
                { name: "people_action_items", description: "See who needs what from you" },
                { name: "para_query", description: "Search PARA knowledge base" },
                { name: "next_action_suggest", description: "Get intelligent next action" },
                { name: "workflow_execute", description: "Execute a workflow" },
            ],
            auth: {
                type: "oauth2",
                authorize_url: "/authorize",
                token_url: "/oauth/token",
                client_id: "claude-web",
                client_secret: "claude-web-secret-k9j2m5l7p4w8x3q6r9t2",
            },
            transport: {
                type: "sse",
                url: "/sse",
                method: "GET",
                headers: {
                    "Authorization": "Bearer <access_token>",
                },
            },
        });
    });
    app.get("/health", (_req, res) => res.status(200).send("ok"));
    // OAuth endpoints for Claude web integration
    // Alias: /authorize → /oauth/authorize (for Claude web compatibility)
    app.get("/authorize", (req, res) => {
        res.redirect(`/oauth/authorize?${new URLSearchParams(req.query).toString()}`);
    });
    const oauthTokens = new Map();
    const oauthCodes = new Map();
    // Registered OAuth clients (client_id -> client_secret)
    const registeredClients = new Map([
        ["claude-web", "claude-web-secret-k9j2m5l7p4w8x3q6r9t2"],
    ]);
    // Link OAuth tokens to auth checker
    oauthTokensForAuth = oauthTokens;
    app.get("/oauth/authorize", (req, res) => {
        const client_id = req.query.client_id;
        const redirect_uri = req.query.redirect_uri;
        const state = req.query.state;
        if (!client_id || !redirect_uri || !state) {
            return res.status(400).json({ error: "Missing required OAuth parameters" });
        }
        // Generate authorization code (valid for 10 minutes)
        const code = `code_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        oauthCodes.set(code, { client_id, issued_at: Date.now() });
        // Redirect back to Claude with authorization code
        const redirectUrl = new URL(redirect_uri);
        redirectUrl.searchParams.set("code", code);
        redirectUrl.searchParams.set("state", state);
        res.redirect(redirectUrl.toString());
    });
    // Token endpoint (both /oauth/token and /token for MCP compatibility)
    const handleTokenRequest = (req, res) => {
        const { code, grant_type, client_id, client_secret, redirect_uri } = req.body;
        // Verify required parameters
        if (!grant_type || grant_type !== "authorization_code" || !code) {
            return res.status(400).json({ error: "Invalid OAuth request" });
        }
        if (!client_id || !client_secret) {
            return res.status(401).json({ error: "Missing client credentials" });
        }
        // Verify client credentials
        if (!registeredClients.has(client_id) || registeredClients.get(client_id) !== client_secret) {
            return res.status(401).json({ error: "Invalid client credentials" });
        }
        const codeData = oauthCodes.get(code);
        if (!codeData || codeData.client_id !== client_id) {
            return res.status(401).json({ error: "Invalid authorization code" });
        }
        // Check if code expired (10 minutes)
        if (Date.now() - codeData.issued_at > 10 * 60 * 1000) {
            oauthCodes.delete(code);
            return res.status(401).json({ error: "Authorization code expired" });
        }
        // Generate access token (valid for 1 hour)
        const access_token = `token_${Date.now()}_${Math.random().toString(36).substr(2, 20)}`;
        oauthTokens.set(access_token, {
            access_token,
            expires_at: Date.now() + 60 * 60 * 1000,
        });
        oauthCodes.delete(code);
        res.json({
            access_token,
            token_type: "Bearer",
            expires_in: 3600,
        });
    };
    // Register token endpoint on both paths
    app.post("/token", handleTokenRequest);
    app.post("/oauth/token", handleTokenRequest);
    // Handle tool execution via NATS bridge
    async function handleToolCall(req, res, id, params) {
        const { name, arguments: args } = params || {};
        if (!name) {
            return res.status(400).json({
                jsonrpc: "2.0",
                id,
                error: { code: -32602, message: "Missing tool name" },
            });
        }
        try {
            const nats = await getNatsConnection();
            if (!nats) {
                throw new Error("NATS not available");
            }
            // Route to appropriate bridge responder based on tool name
            const bridgeSubject = getBridgeSubject(name);
            const requestBody = JSON.stringify(args || {});
            console.log(`[tool-call] ${name} -> ${bridgeSubject}`);
            // bridge.chat can take ~15-20s for a real LLM round trip; other subjects stay fast.
            const timeoutMs = 55000;
            const response = await nats.request(bridgeSubject, requestBody, { timeout: timeoutMs });
            const result = response.data ? JSON.parse(new TextDecoder().decode(response.data)) : {};
            // Format result for MCP client
            const resultText = typeof result === "string" ? result : JSON.stringify(result, null, 2);
            return res.status(200).json({
                jsonrpc: "2.0",
                id,
                result: {
                    content: [
                        {
                            type: "text",
                            text: resultText,
                        },
                    ],
                },
            });
        }
        catch (err) {
            console.error(`[tool-error] ${name}:`, err.message);
            return res.status(200).json({
                jsonrpc: "2.0",
                id,
                error: {
                    code: -32603,
                    message: `Failed to execute ${name}: ${err.message}`,
                },
            });
        }
    }
    // Map tool names to bridge NATS subjects
    function getBridgeSubject(toolName) {
        const subjectMap = {
            // GTD
            gtd_task_list: "bridge.task.list",
            gtd_task_create: "bridge.task.create",
            gtd_status: "bridge.task.list",
            project_create: "bridge.project.create",
            // Fitness & Energy
            fitness_session_start: "bridge.fitness.session.start",
            energy_log: "bridge.energy.log",
            // Capture & Journal
            inbox_capture: "bridge.inbox.capture",
            journal_append: "bridge.journal.append",
            // Decision & Randomness
            decision_helper: "bridge.decision.helper",
            decision_roll: "bridge.decision.roll",
            random_roll: "bridge.random.roll",
            // Time Management
            timer_start: "bridge.timer.start",
            // Status & Health
            habits_status: "bridge.habits.status",
            system_health: "bot.claude_bridge.health",
            blocked_tasks: "bridge.blocked.tasks",
            brief_today: "bridge.brief.today",
            // Information
            people_action_items: "bridge.people.action_items",
            para_query: "bridge.para.query",
            next_action_suggest: "bridge.next_action.suggest",
            project_snapshot: "bridge.project.snapshot",
            daily_brief: "bridge.daily.brief",
            // Messaging & Sync
            synapse_message: "bridge.synapse.message",
            chat: "bridge.chat",
            // Visualization
            chart_render: "bridge.chart.render",
            // Workflow
            workflow_execute: "bridge.workflow.execute",
            // Operator
            operator_read: "bridge.operator.read",
            voice_command: "bridge.voice.command",
            // Logging
            wrong_turn_log: "bridge.wrong_turn.log",
            emergency_log: "bridge.emergency.log",
            // Undo/Confirm
            undo: "bridge.undo",
            confirm_action: "bridge.confirm.action",
        };
        return subjectMap[toolName] || `bridge.${toolName.replace(/_/g, ".")}`;
    }
    // POST / for MCP JSON-RPC calls (handle initialize, list_tools, call_tool)
    app.post("/", async (req, res) => {
        const { jsonrpc, id, method, params } = req.body || {};
        // Log incoming request
        console.log(`[MCP] ${method || "unknown"} (id: ${id})`);
        // Only handle JSON-RPC 2.0
        if (jsonrpc !== "2.0") {
            console.log(`[MCP] Invalid jsonrpc version: ${jsonrpc}`);
            return res.status(400).json({
                jsonrpc: "2.0",
                id: null,
                error: { code: -32600, message: "Invalid Request" },
            });
        }
        try {
            switch (method) {
                case "initialize":
                    return res.json({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            protocolVersion: "2025-11-25",
                            capabilities: { tools: { listChanged: true } },
                            serverInfo: {
                                name: "AIPI Bridge MCP",
                                version: "0.2.0",
                            },
                        },
                    });
                case "server/discover":
                // New MCP 2025+ protocol: server/discover replaces tools/list
                // Falls through to tools/list handler
                // eslint-disable-next-line no-fallthrough
                case "tools/list":
                    console.log(`[MCP] Returning ${method} response with tools...`);
                    const toolsResponse = {
                        jsonrpc: "2.0",
                        id,
                        result: {
                            tools: [
                                {
                                    name: "check_job_status",
                                    description: "Check status of a deferred background job",
                                    inputSchema: {
                                        type: "object",
                                        properties: { job_id: { type: "string" } },
                                        required: ["job_id"],
                                    },
                                },
                                {
                                    name: "para_ls",
                                    description: "List contents of a PARA directory",
                                    inputSchema: {
                                        type: "object",
                                        properties: {
                                            relative_path: { type: "string" },
                                            recursive: { type: "boolean" },
                                        },
                                        required: ["relative_path"],
                                    },
                                },
                                {
                                    name: "para_read",
                                    description: "Read a file from PARA",
                                    inputSchema: {
                                        type: "object",
                                        properties: { relative_path: { type: "string" } },
                                        required: ["relative_path"],
                                    },
                                },
                                {
                                    name: "para_write",
                                    description: "Write or append to a PARA file",
                                    inputSchema: {
                                        type: "object",
                                        properties: {
                                            relative_path: { type: "string" },
                                            content: { type: "string" },
                                            mode: { type: "string", enum: ["write", "append"] },
                                        },
                                        required: ["relative_path", "content"],
                                    },
                                },
                                {
                                    name: "gtd_task_list",
                                    description: "Get current GTD tasks and projects",
                                    inputSchema: { type: "object", properties: {} },
                                },
                                {
                                    name: "gtd_task_create",
                                    description: "Create a new GTD task with title and description",
                                    inputSchema: {
                                        type: "object",
                                        properties: {
                                            title: { type: "string", description: "Task title" },
                                            description: { type: "string", description: "Task description" },
                                        },
                                        required: ["title"],
                                    },
                                },
                                {
                                    name: "fitness_session_start",
                                    description: "Start a kinetic fitness coaching session",
                                    inputSchema: {
                                        type: "object",
                                        properties: {
                                            duration_minutes: { type: "number" },
                                            intensity: { type: "string", enum: ["low", "medium", "high"] },
                                        },
                                    },
                                },
                                {
                                    name: "inbox_capture",
                                    description: "Capture a quick idea or task to inbox",
                                    inputSchema: {
                                        type: "object",
                                        properties: { content: { type: "string" } },
                                        required: ["content"],
                                    },
                                },
                                {
                                    name: "energy_log",
                                    description: "Log current energy level (1-10)",
                                    inputSchema: {
                                        type: "object",
                                        properties: { level: { type: "number", minimum: 1, maximum: 10 } },
                                        required: ["level"],
                                    },
                                },
                                {
                                    name: "decision_helper",
                                    description: "Get help making a decision with pros/cons analysis",
                                    inputSchema: {
                                        type: "object",
                                        properties: { question: { type: "string" } },
                                        required: ["question"],
                                    },
                                },
                                {
                                    name: "people_action_items",
                                    description: "See who needs what from you and what's urgent",
                                    inputSchema: { type: "object", properties: {} },
                                },
                                {
                                    name: "next_action_suggest",
                                    description: "Get intelligent next action recommendation based on energy and time",
                                    inputSchema: { type: "object", properties: {} },
                                },
                                {
                                    name: "para_query",
                                    description: "Search your PARA knowledge base",
                                    inputSchema: {
                                        type: "object",
                                        properties: { query: { type: "string" } },
                                        required: ["query"],
                                    },
                                },
                                {
                                    name: "journal_append",
                                    description: "Append an entry to your journal",
                                    inputSchema: {
                                        type: "object",
                                        properties: { entry: { type: "string" } },
                                        required: ["entry"],
                                    },
                                },
                                {
                                    name: "timer_start",
                                    description: "Start a timer for focused work",
                                    inputSchema: {
                                        type: "object",
                                        properties: { minutes: { type: "number" } },
                                        required: ["minutes"],
                                    },
                                },
                                {
                                    name: "habits_status",
                                    description: "Check status of your habits and streaks",
                                    inputSchema: { type: "object", properties: {} },
                                },
                                {
                                    name: "synapse_message",
                                    description: "Send a message via Synapse Discord",
                                    inputSchema: {
                                        type: "object",
                                        properties: { message: { type: "string" } },
                                        required: ["message"],
                                    },
                                },
                                {
                                    name: "daily_brief",
                                    description: "Get today's brief and priorities",
                                    inputSchema: { type: "object", properties: {} },
                                },
                                {
                                    name: "project_snapshot",
                                    description: "Get snapshot of current projects",
                                    inputSchema: { type: "object", properties: {} },
                                },
                                {
                                    name: "system_health",
                                    description: "Check system and bot health status",
                                    inputSchema: { type: "object", properties: {} },
                                },
                                {
                                    name: "decision_roll",
                                    description: "Use dice to help with decisions",
                                    inputSchema: {
                                        type: "object",
                                        properties: {
                                            choices: { type: "array", items: { type: "string" } },
                                            question: { type: "string" },
                                        },
                                        required: ["choices"],
                                    },
                                },
                                {
                                    name: "chart_render",
                                    description: "Render a chart for data visualization",
                                    inputSchema: {
                                        type: "object",
                                        properties: {
                                            data: { type: "object" },
                                            chart_type: { type: "string" },
                                        },
                                    },
                                },
                                {
                                    name: "workflow_execute",
                                    description: "Execute a predefined workflow",
                                    inputSchema: {
                                        type: "object",
                                        properties: { workflow: { type: "string" } },
                                        required: ["workflow"],
                                    },
                                },
                                {
                                    name: "chat",
                                    description: "Chat with the Bot Army via bridge.chat",
                                    inputSchema: {
                                        type: "object",
                                        properties: { query: { type: "string" } },
                                        required: ["query"],
                                    },
                                },
                                {
                                    name: "blocked_tasks",
                                    description: "Get currently blocked tasks",
                                    inputSchema: { type: "object", properties: {} },
                                },
                                {
                                    name: "brief_today",
                                    description: "Get today's executive brief",
                                    inputSchema: { type: "object", properties: {} },
                                },
                                {
                                    name: "random_roll",
                                    description: "Roll random dice for probability-based decisions",
                                    inputSchema: {
                                        type: "object",
                                        properties: {
                                            sides: { type: "number", description: "Number of sides (d6, d20, etc)" },
                                        },
                                    },
                                },
                                {
                                    name: "operator_read",
                                    description: "Read operator-level system status",
                                    inputSchema: { type: "object", properties: {} },
                                },
                                {
                                    name: "wrong_turn_log",
                                    description: "Log a wrong turn or mistake for tracking",
                                    inputSchema: {
                                        type: "object",
                                        properties: {
                                            description: { type: "string" },
                                            lesson: { type: "string" },
                                        },
                                        required: ["description"],
                                    },
                                },
                                {
                                    name: "emergency_log",
                                    description: "Log an emergency or critical event",
                                    inputSchema: {
                                        type: "object",
                                        properties: { message: { type: "string" } },
                                        required: ["message"],
                                    },
                                },
                                {
                                    name: "voice_command",
                                    description: "Send a voice command to the bot army",
                                    inputSchema: {
                                        type: "object",
                                        properties: { command: { type: "string" } },
                                        required: ["command"],
                                    },
                                },
                                {
                                    name: "undo",
                                    description: "Undo the last action",
                                    inputSchema: { type: "object", properties: {} },
                                },
                                {
                                    name: "confirm_action",
                                    description: "Confirm a pending action",
                                    inputSchema: {
                                        type: "object",
                                        properties: { action_id: { type: "string" } },
                                        required: ["action_id"],
                                    },
                                },
                                {
                                    name: "gtd_status",
                                    description: "Get complete GTD status and overview",
                                    inputSchema: { type: "object", properties: {} },
                                },
                                {
                                    name: "project_create",
                                    description: "Create a new GTD project",
                                    inputSchema: {
                                        type: "object",
                                        properties: {
                                            title: { type: "string" },
                                            description: { type: "string" },
                                        },
                                        required: ["title"],
                                    },
                                },
                            ],
                        },
                    };
                    console.log(`[MCP] Sending ${method} response with ${toolsResponse.result.tools.length} tools`);
                    // Debug: log full response JSON (first 500 chars)
                    const fullResponse = JSON.stringify(toolsResponse);
                    console.log(`[MCP] Response JSON (first 500 chars):`, fullResponse.substring(0, 500));
                    if (toolsResponse.result.tools.length > 0) {
                        console.log(`[MCP] First tool:`, JSON.stringify(toolsResponse.result.tools[0], null, 2).substring(0, 300));
                    }
                    console.log(`[MCP] Full response size: ${fullResponse.length} bytes`);
                    return res.json(toolsResponse);
                case "tools/call":
                    return handleToolCall(req, res, id, params);
                default:
                    console.error(`[MCP] Unknown method: "${method}" (id: ${id})`);
                    console.error(`[MCP] Request body:`, JSON.stringify(req.body).substring(0, 200));
                    return res.status(400).json({
                        jsonrpc: "2.0",
                        id,
                        error: { code: -32601, message: `Method not found: ${method}` },
                    });
            }
        }
        catch (err) {
            const errorMsg = err instanceof Error ? err.message : String(err);
            console.error(`[MCP] Unhandled error in ${method} (id: ${id}):`, errorMsg);
            if (err instanceof Error) {
                console.error(`[MCP] Stack:`, err.stack);
            }
            res.status(500).json({
                jsonrpc: "2.0",
                id,
                error: { code: -32603, message: "Internal error: " + errorMsg },
            });
        }
    });
    app.listen(PORT, "0.0.0.0", () => {
        console.log(`aipi-bridge-mcp listening on 0.0.0.0:${PORT} (SSE at /sse, OAuth at /oauth/*, NATS at ${NATS_URL})`);
    });
}
main().catch((err) => {
    console.error("aipi-bridge-mcp error:", err);
    process.exit(1);
});
