# High-Priority MCP Tools Fixes

Three critical tools need fixes to restore full functionality. This guide provides diagnostics and step-by-step fixes.

## Priority 1: `internal_docs_query` - Circuit Breaker Open ⚠️ BLOCKING

**Symptom**: Consistent timeout (55 second max), no results returned.

**Root Cause**: LLM service unavailable → circuit breaker open → all requests blocked.

### Diagnosis

Check LLM bot health:

```bash
# 1. Is llm_bot running?
ps aux | grep llm_bot | grep beam

# 2. Is it on the right version? (should be 0.7.x+)
ps aux | grep llm_bot | grep -o "0\.[0-9]*\.[0-9]*"

# 3. Is it responding on NATS?
nats request --server nats://localhost:4222 system.health.llm '{}' --timeout 3s

# 4. Can it reach LLM providers?
curl http://127.0.0.1:8790/health  (ollama)
curl https://api.blackbox.ai/health  (blackbox)
# or check openrouter via network connectivity
```

### Fix Steps

**If LLM bot is down:**

```bash
# Restart LLM bot
cd ~/code/bots/bot_army_llm
make deploy TARGET=air
# or manually:
launchctl unload -w /Library/LaunchDaemons/com.botarmy.llm_bot.plist
sleep 1
launchctl load -w /Library/LaunchDaemons/com.botarmy.llm_bot.plist
```

**If LLM bot is running but providers are unreachable:**

```bash
# Check provider connectivity
# For ollama:
ssh air "curl http://127.0.0.1:8790/health"

# For blackbox:
curl -I https://api.blackbox.ai

# For openrouter:
curl -I https://openrouter.ai/health
```

**To reset circuit breaker immediately:**

```bash
# Force circuit breaker reset in llm_bot
nats request --server nats://localhost:4222 llm.circuit_breaker.reset '{"provider":"all"}' --timeout 3s

# Or restart the LLM bot entirely (more reliable)
ssh air "launchctl unload -w /Library/LaunchDaemons/com.botarmy.llm_bot.plist && sleep 1 && launchctl load -w /Library/LaunchDaemons/com.botarmy.llm_bot.plist"
```

### Verification

```bash
# Test that internal_docs_query now works
nats request --server nats://localhost:4222 bridge.internal_docs.query '{"query":"architecture","limit":3}' --timeout 10s

# Should return:
# - If async: {"status":"accepted","job_id":"..."}
# - If sync: {"ok":true,"data":{...}}
```

---

## Priority 2: `para_write` - Schema Validation Error ⚠️ BREAKING

**Symptom**: Returns `"schema_version must be '1.0'"` even though response shows `schema_version: 1.0`.

**Root Cause**: Backend validation is type-strict (expecting string "1.0", may be receiving number or different format).

### Diagnosis

Test the actual NATS endpoint:

```bash
# Send a minimal write request
nats request --server nats://localhost:4222 para.fs.write '{
  "relative_path": "test/mcp-test.txt",
  "content": "Test write from MCP",
  "mode": "write"
}' --timeout 3s

# Response should be:
# {"ok":true,"data":...,"schema_version":"1.0"}
# NOT: {"error":"schema_version must be..."}
```

### Root Issue Investigation

Check `bot_army_para` consumer:

```bash
# View the handler code
cd ~/code/bots/bot_army_para
grep -n "schema_version" lib/bot_army_para/nats/consumer.ex

# Check the reply format in para_fs.ex
grep -n "schema_version" lib/bot_army_para/para_fs.ex
```

**Expected format** (from bot_army_library_runtime Reply module):

```elixir
{:ok, %{
  "schema_version" => "1.0",  # STRING, not atom
  "data" => results,
  "ok" => true
}}
```

### Fix Steps

**If schema_version is a number (1.0) instead of string ("1.0"):**

```elixir
# In bot_army_para/lib/bot_army_para/para_fs.ex or consumer.ex

# WRONG:
Reply.ok(%{"schema_version" => 1.0, ...})

# RIGHT:
Reply.ok(%{"schema_version" => "1.0", ...})
```

**Code fix:**

```bash
cd ~/code/bots/bot_army_para

# Search for the issue
grep -rn "schema_version.*1\.0" lib/

# Fix: Ensure all Reply.ok calls use STRING "1.0"
# Edit the file and change:
#   schema_version: 1.0  →  schema_version: "1.0"
```

**If schema_version is being validated by the wrong module:**

Check if bot_army_library_runtime has the correct Reply serialization:

```bash
cd ~/code/bots/bot_army_library_runtime
grep -A10 "def ok" lib/bot_army_library_runtime/nats/reply.ex
```

### Verification

```bash
# After fix: restart para_bot
ssh air "launchctl unload -w /Library/LaunchDaemons/com.botarmy.para_bot.plist && sleep 1 && launchctl load -w /Library/LaunchDaemons/com.botarmy.para_bot.plist"

# Test para_write
nats request --server nats://localhost:4222 para.fs.write '{
  "relative_path": "test/mcp-write-test.txt",
  "content": "MCP write test at '$(date)'",
  "mode": "write"
}' --timeout 3s

# Should succeed with {"ok":true,"data":...,"schema_version":"1.0"}
```

---

## Priority 3: `para_query` - Intermittent Timeouts ⚠️ DEGRADED

**Symptom**: Sometimes returns results in < 1s, sometimes times out after 55s.

**Root Cause**: Query returns `{"status":"accepted","job_id":"..."}` indicating async job, but caller doesn't know to poll for results.

### Diagnosis

Monitor response types:

```bash
# Run 5 sequential queries and note response times + types
for i in {1..5}; do
  echo "=== Query $i ==="
  start=$(date +%s%N)
  result=$(nats request --server nats://localhost:4222 bridge.para.query '{
    "query": "bot army",
    "folder": "projects",
    "days": 7
  }' --timeout 10s)
  elapsed=$(($(date +%s%N) - start))
  echo "Time: ${elapsed}ms"
  echo "$result" | jq 'if .status then "ASYNC: " + .status else "SYNC: " + (.data.matches | length | tostring) + " matches" end'
done
```

### Fix Steps

**Root cause**: Bridge calls LLM for semantic search, which is slow. Response pattern:

```json
// Fast response (cache hit):
{"ok": true, "data": {"matches": [...]}}

// Slow response (LLM needed):
{"status": "accepted", "job_id": "abc123"}  // <- Caller must poll!
```

**Solution: Add automatic job polling to MCP client**

Update `src/index.ts` para_query handler:

```typescript
server.registerTool(
  "para_query",
  { /* schema */ },
  async ({ query, folder, days }) => {
    const subject = "bridge.para.query";
    try {
      const result = await bridgeRequest(subject, { query, folder, days }, 55_000);
      
      // NEW: Handle async job responses
      if (result.status === "accepted" && result.job_id) {
        // Poll for job completion
        for (let attempt = 0; attempt < 10; attempt++) {
          await new Promise(r => setTimeout(r, 3000)); // Wait 3s between polls
          
          const jobStatus = await bridgeRequest(
            "bridge.job.status",
            { job_id: result.job_id },
            5_000
          );
          
          if (jobStatus.status === "completed") {
            return { content: [{ type: "text", text: jsonBlock("para_query (async)", subject, jobStatus.result) }] };
          }
        }
        
        // Timeout after 30 seconds of polling
        return { content: [{ type: "text", text: "Query still processing (async job). Try again in 30 seconds." }] };
      }
      
      return { content: [{ type: "text", text: jsonBlock("para_query", subject, result) }] };
    } catch (err) {
      return errorBlock("para_query", subject, err);
    }
  }
);
```

**Or add timeout retry logic:**

```typescript
async function queryWithRetry(subject: string, payload: any, maxRetries = 2) {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const result = await bridgeRequest(subject, payload, 30_000); // Shorter timeout
      return result;
    } catch (err) {
      if (attempt < maxRetries - 1) {
        await new Promise(r => setTimeout(r, 2000)); // Wait 2s before retry
        continue;
      }
      throw err;
    }
  }
}
```

### Verification

```bash
# Test para_query with both sync and async responses
nats request --server nats://localhost:4222 bridge.para.query '{
  "query": "deployment process",
  "folder": "projects",
  "days": 30
}' --timeout 60s

# Should either:
# - Return results quickly (sync): {"ok":true,"data":{...}}
# - Return job_id (async): {"status":"accepted","job_id":"..."}
```

---

## Testing All Three Fixes

### Automated Test

```bash
cd ~/code/elixir_bots/tools/aipi-bridge-mcp

# Install test dependencies
npm install --save-dev vitest

# Run high-priority fix tests
npm test -- test/high-priority-fixes.test.ts

# Expected output:
# ✓ Issue #1: internal_docs_query Circuit Breaker
# ✓ Issue #2: para_write Schema Validation
# ✓ Issue #3: para_query Intermittent Timeouts
```

### Manual Smoke Test

```bash
# 1. Test internal_docs_query
echo "Testing internal_docs_query..."
nats request --server nats://localhost:4222 bridge.internal_docs.query '{"query":"architecture"}' --timeout 10s | jq .

# 2. Test para_write
echo "Testing para_write..."
nats request --server nats://localhost:4222 para.fs.write '{
  "relative_path": "test/fix-validation.txt",
  "content": "Testing para_write fix",
  "mode": "write"
}' --timeout 3s | jq .

# 3. Test para_query
echo "Testing para_query..."
nats request --server nats://localhost:4222 bridge.para.query '{"query":"test","days":7}' --timeout 60s | jq .
```

---

## Summary Table

| Tool | Issue | Status | Fix | Time |
|------|-------|--------|-----|------|
| internal_docs_query | Circuit breaker open | 🔴 BLOCKING | Restart LLM bot | 2-5 min |
| para_write | Schema validation type | 🔴 BLOCKING | Change to string "1.0" | 10 min |
| para_query | Async job handling | 🟡 DEGRADED | Add retry/polling logic | 30 min |

---

## Prevention

Add these to the test suite to catch regressions:

```bash
# Weekly verification
npm test -- test/high-priority-fixes.test.ts

# Continuous monitoring
make test-watch
```

This ensures all three tools stay functional and catch timeouts/errors early.
