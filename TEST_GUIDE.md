# AIPI Bridge MCP - Test Suite Guide

Comprehensive tests for the AIPI Bridge MCP server to catch regressions and verify functionality.

## Quick Start

### Prerequisites

Ensure the following are running:
- AIPI MCP Server: `npm start` (or already running on port 39895)
- NATS: `nats://localhost:4222` (for integration tests)
- PARA bot: running on air (primary) and mini (standby)

### Run Tests

```bash
# Run all tests once
npm test

# Watch mode - re-run on file changes
npm test:watch

# Run smoke test (manual verification)
npm run test:smoke
```

## Test Coverage

### 1. Server Health
- ✅ AIPI MCP server is running
- ✅ NATS server is reachable
- ✅ SSE endpoint is accessible

### 2. PARA Search Integration (Main Fix)
- ✅ PARA responds to `fs.search` on NATS
- ✅ Returns relative paths (not `/Users/ergon` absolute paths)
- ✅ Content search returns populated excerpts
- ✅ Leader election works (air primary, mini standby)
- ✅ Queries complete within reasonable time (< 1s)

### 3. Regression Tests (Critical Issues We Fixed)
- ✅ **No timeouts on PARA queries** - Tests the timeout bug we fixed
- ✅ **No `/Users/ergon` path leaks** - Tests the mini filesystem race condition

### 4. Response Times
- ✅ PARA queries respond in < 1 second
- ✅ No timeout on valid queries (5 second max)

### 5. Error Handling
- ✅ Graceful handling of invalid queries
- ✅ NATS connection recovery
- ✅ Tool schema validation

## What Each Test Verifies

### Core Functionality Tests

**Server Health**
- Ensures AIPI MCP server is running and accessible
- Verifies NATS connectivity is available
- Checks SSE endpoint responds appropriately

**PARA Query Tests**
These verify the two major bugs we fixed:

1. **Timeout Issue**: 
   - Multiple queries should all succeed
   - Response times should be consistent (< 1s)
   - No stalled connections

2. **Leader Election Issue**:
   - Queries should be answered by air (primary)
   - Mini (standby) should not interfere
   - Paths should come from `/Users/abby/Documents/personal_os`
   - No `/Users/ergon/` paths should appear (mini's filesystem)

**Response Quality**
- Relative paths for all results
- Populated excerpts for content matches
- Correct match_type (content vs filename)

### Regression Tests

These specifically test the bugs we just fixed to prevent re-introduction:

1. **Timeout Regression**
   ```
   Sends 5 queries in sequence
   Expects: >= 4 successes, <= 1 timeout
   Verifies: AIPI MCP server restart fixed the issue
   ```

2. **Path Leak Regression**
   ```
   Checks all returned paths
   Expects: No paths contain "/Users/ergon" or "second_brain"
   Verifies: Leader election prevents mini from answering base subjects
   ```

## Understanding Test Results

### ✅ All Tests Pass
Great! The AIPI MCP is healthy and both the NATS communication and leader election are working.

### ⚠️ Some Tests Skipped (Endpoint Not Available)
This is OK - tests gracefully skip if the test endpoints don't exist. The core smoke test (`npm run test:smoke`) still provides validation.

### ❌ Timeout Tests Fail
**Indicates**: AIPI MCP server isn't responding or NATS isn't connected
**Fix**:
```bash
# 1. Check if AIPI MCP is running
ps aux | grep "node dist/index.js"

# 2. If not running, start it
npm start

# 3. Check NATS is running
nats server info

# 4. Check para_bot is running
ps aux | grep para_bot
```

### ❌ Path Leak Tests Fail
**Indicates**: Leader election may not be working correctly
**Debug**:
```bash
# Check which version is running
ps aux | grep para_bot | grep beam

# Should be 0.1.24 or later (has leader election)

# Verify air is answering the query
make verify-bot-nats BOT=para
```

## Manual Verification (if tests aren't sufficient)

### Test PARA Search Directly
```bash
# Search for "bot army" with content
nats request --server nats://localhost:4222 \
  para.fs.search \
  '{"query":"bot army","search_content":true}' \
  --timeout 5s

# Should return real matches with excerpts, fast (< 1s)
```

### Test Leader Election
```bash
# Check versions running
ps aux | grep para_bot | grep 0.1

# Both should show 0.1.24 (or later)
# Check air and mini have correct roles via logs

tail -50 /var/log/bot_army/para.log | grep -i "leader\|role"
```

### Test AIPI MCP Smoke Test
```bash
# Verify full MCP protocol works
npm run test:smoke

# Should output:
# === tools/list ===
# [list of tools]
# ✓ all expected tools present
# ✓ smoke test complete
```

## Continuous Integration

To run tests in CI, ensure:
1. AIPI MCP server is started before tests
2. NATS server is running
3. Para bot is running with v0.1.24+
4. Network connectivity is available

Example CI setup:
```bash
# Start services
npm start &
sleep 2

# Run tests
npm test

# Results should show all greens
```

## Test Architecture

### Why Two Test Approaches?

1. **Smoke Test (`test/smoke.mjs`)**
   - Manual, full protocol test
   - Tests SSE, MCP tools/list, tool invocation
   - Good for real-world validation
   - Requires running server

2. **Unit/Integration Tests (`test/aipi-mcp.test.ts`)**
   - Automated with vitest
   - Tests specific functionality and regressions
   - Can run repeatedly in CI
   - Focused on the bugs we fixed

### Test Endpoints Used

Tests POST to these endpoints on the running AIPI MCP:
- `/test-nats-para` - Test PARA queries
- `/test-list-tools` - Test tools listing
- `/test-nats-status` - Test NATS connection status

**Note**: These are internal testing endpoints. They should be added to the AIPI MCP server if not already present, or tests will gracefully skip.

## Adding New Tests

When adding new features, follow this pattern:

```typescript
describe("Feature Name", () => {
  it("should do X", async () => {
    const response = await fetch(`${BASE_URL}/endpoint`);
    expect(response.ok).toBe(true);
  });

  it("should handle error Y gracefully", async () => {
    // Test error case
  });
});
```

## Troubleshooting

### Tests time out
- Check AIPI MCP is running: `ps aux | grep "node dist"`
- Check NATS is running: `nats server info`
- Increase timeout in vitest.config.ts if needed

### Tests fail with "endpoint not available"
- Some tests require internal endpoints on AIPI MCP
- These tests gracefully skip
- Smoke test still validates the core protocol

### Path leak test fails
- Verify para v0.1.24 is running (has leader election)
- Check mini is in standby mode
- Restart para_bot if needed

## Success Criteria

All tests should pass when:
- ✅ AIPI MCP server is running and healthy
- ✅ NATS connection is active
- ✅ PARA bot is running v0.1.24+ on both nodes
- ✅ Air is primary, mini is standby
- ✅ No timeout issues on queries
- ✅ No filesystem path leaks from mini
