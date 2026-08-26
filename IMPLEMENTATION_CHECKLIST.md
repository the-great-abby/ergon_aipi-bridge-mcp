# AIPI Bridge MCP - Implementation & Verification Checklist

Complete guide for verifying and fixing the MCP tool ecosystem. Start here.

## 🎯 Three-Part Plan

### Part 1: ✅ Comprehensive Test Suite (COMPLETE)
- ✅ Full automated test suite with 20+ tests
- ✅ Smoke test for manual verification
- ✅ Regression tests for timeout and path leak bugs
- ✅ Documentation in `TEST_GUIDE.md`

**Run**: `npm test` or `npm run test:smoke`

### Part 2: ✅ High-Priority Fixes with Diagnostics (COMPLETE)
- ✅ Diagnostic guide for 3 critical tools
- ✅ Step-by-step fix instructions
- ✅ Verification procedures
- ✅ Documentation in `PRIORITY_FIXES.md`

**Run**: `npm test -- test/high-priority-fixes.test.ts`

### Part 3: ⏳ Implementation (IN PROGRESS)
Apply the fixes documented in `PRIORITY_FIXES.md` based on diagnostics.

---

## Quick Start

### 1. Understand Current State (5 minutes)

Run diagnostics:
```bash
make health              # Check AIPI MCP server

npm run test:smoke      # Verify MCP protocol works

npm test                # Run full test suite (requires vitest)
                        # or install: npm install --save-dev vitest
```

### 2. Check High-Priority Tools (10 minutes)

Read the assessment:
```bash
cat PRIORITY_FIXES.md   # Complete guide for 3 critical tools
```

Run diagnostics:
```bash
npm test -- test/high-priority-fixes.test.ts

# Manual checks from PRIORITY_FIXES.md:
ps aux | grep llm_bot                # Check LLM bot
nats request ... bridge.internal_docs.query '...'  # Test each tool
```

### 3. Apply Fixes (30-60 minutes)

Follow step-by-step instructions in `PRIORITY_FIXES.md`:

**Priority 1** (⚠️ BLOCKING): `internal_docs_query`
- Check if LLM bot is running
- Restart if needed
- Verify with test command

**Priority 2** (⚠️ BLOCKING): `para_write`
- Identify schema validation issue
- Edit bot_army_para to fix type
- Restart para_bot
- Verify with test command

**Priority 3** (🟡 DEGRADED): `para_query`
- Add async job polling logic to AIPI MCP
- Test with both sync and async responses
- Verify response times are acceptable

### 4. Verify All Green (5 minutes)

Run the verification:
```bash
npm run test:smoke

npm test

# Manual spot checks
nats request ... internal_docs_query '{"query":"test"}'
nats request ... para_write '{"relative_path":"test.txt","content":"test"}'
nats request ... para_query '{"query":"test"}'
```

---

## Implementation Status

### ✅ Complete (Tests & Docs)

- [x] Comprehensive test suite (`test/aipi-mcp.test.ts`)
- [x] Smoke test for manual verification
- [x] High-priority fixes guide (`PRIORITY_FIXES.md`)
- [x] Test documentation (`TEST_GUIDE.md`)
- [x] Diagnostic tests (`test/high-priority-fixes.test.ts`)
- [x] Makefile targets for testing

### ⏳ Pending Implementation (Based on Diagnostics)

- [ ] Fix 1: internal_docs_query
  - [ ] Check LLM bot health
  - [ ] Restart LLM bot if needed
  - [ ] Verify circuit breaker reset
  
- [ ] Fix 2: para_write
  - [ ] Identify exact schema_version issue
  - [ ] Edit bot_army_para handler
  - [ ] Verify schema format (string "1.0")
  
- [ ] Fix 3: para_query
  - [ ] Add async job polling logic
  - [ ] Test retry/polling behavior
  - [ ] Verify timeout handling

### 📊 Tool Status Dashboard

| Tool | Status | Issue | Fix Time | Docs |
|------|--------|-------|----------|------|
| para_write | 🔴 BLOCKING | Schema validation | 10 min | ✅ |
| internal_docs_query | 🔴 BLOCKING | Circuit breaker open | 2-5 min | ✅ |
| para_query | 🟡 DEGRADED | Async timeout | 30 min | ✅ |
| para_ls | 🟡 PARTIAL | Path validation | 1 hour | 📄 Needed |
| graph_query | 🟡 PARTIAL | Path validation | 30 min | 📄 Needed |
| timer tools | ❌ BROKEN | Dependency chain | 45 min | 📄 Needed |
| Others | ✅ WORKING | None | — | ✅ |

---

## Verification Checklist

### Before Starting
- [ ] Read `PRIORITY_FIXES.md` completely
- [ ] Run `npm run test:smoke` - should pass
- [ ] Run diagnostic tests: `npm test -- test/high-priority-fixes.test.ts`

### For Each High-Priority Fix
- [ ] Run diagnostic command from `PRIORITY_FIXES.md`
- [ ] Identify the issue
- [ ] Follow step-by-step fix
- [ ] Restart affected service
- [ ] Run verification command
- [ ] Confirm response format

### After All Fixes
- [ ] Run full test suite: `npm test`
- [ ] Run smoke test: `npm run test:smoke`
- [ ] Verify all 3 tools respond correctly
- [ ] Check response times (< 1s for sync)
- [ ] Check for regressions on other tools

---

## Success Criteria

✅ **internal_docs_query** works:
```json
{
  "ok": true,
  "data": {...}
}
```

✅ **para_write** returns correct schema:
```json
{
  "ok": true,
  "data": {...},
  "schema_version": "1.0"  // <- String, not number
}
```

✅ **para_query** handles both sync and async:
```json
// Sync (fast)
{"ok": true, "data": {...}}

// Async (slow)
{"status": "accepted", "job_id": "..."}
// Caller polls check_job_status
```

---

## Quick Reference

### Test Commands
```bash
npm test              # Full automated test suite
npm test:watch       # Watch mode for development
npm run test:smoke   # Manual MCP protocol test
make test            # Makefile target
make verify          # Health + smoke test
```

### Diagnostic Commands
```bash
ps aux | grep llm_bot              # Check LLM bot
ps aux | grep para_bot             # Check PARA bot
nats request ... system.health.llm # LLM health
curl http://127.0.0.1:8790/health # Ollama health
```

### Fix Commands
```bash
# Restart LLM bot
ssh air "launchctl unload -w /Library/LaunchDaemons/com.botarmy.llm_bot.plist && \
         sleep 1 && \
         launchctl load -w /Library/LaunchDaemons/com.botarmy.llm_bot.plist"

# Restart PARA bot
ssh air "launchctl unload -w /Library/LaunchDaemons/com.botarmy.para_bot.plist && \
         sleep 1 && \
         launchctl load -w /Library/LaunchDaemons/com.botarmy.para_bot.plist"
```

---

## Documentation

1. **Test Guide** (`TEST_GUIDE.md`)
   - How to run tests
   - What each test verifies
   - Troubleshooting
   - Success criteria

2. **Priority Fixes** (`PRIORITY_FIXES.md`)
   - Detailed fix instructions
   - Verification procedures
   - Prevention strategies

3. **Test Endpoints Reference** (`TEST_ENDPOINTS_REFERENCE.md`)
   - Implementation guide for test endpoints
   - Code examples
   - Integration steps

---

## Next Steps After Fixes

### 1. Monitor Continuously
```bash
npm test:watch      # Auto-run tests on file changes
make verify         # Weekly verification
```

### 2. Add More Tests
- Extend tests in `test/` for other 6 non-functional tools
- Add integration tests for cross-tool workflows
- Document timeout handling patterns

### 3. Document Other Tools
Similar to `PRIORITY_FIXES.md`, create guides for:
- `para_ls` - Path validation fix
- `graph_query` - Parameter validation
- Timer ecosystem - Dependency fix

---

## Maintenance

### Weekly
- [ ] Run full test suite: `npm test`
- [ ] Run smoke test: `npm run test:smoke`
- [ ] Check for timeout patterns in logs

### Monthly
- [ ] Review test coverage
- [ ] Add tests for new tools
- [ ] Update documentation
- [ ] Check for circuit breaker issues

### On Each Deployment
- [ ] Run `make verify` before and after
- [ ] Check all high-priority tools respond
- [ ] Verify response times haven't degraded
- [ ] Review test results

---

## Support

### If Tests Fail
See `TEST_GUIDE.md` → Troubleshooting section

### If Fixes Don't Work
See `PRIORITY_FIXES.md` → Diagnosis section
Run diagnostic commands to identify root cause

### If New Tools Break
Follow the pattern in `PRIORITY_FIXES.md`:
1. Create diagnostic test
2. Create fix guide
3. Document verification

---

## Summary

You now have:
- ✅ Comprehensive test suite (catches regressions)
- ✅ Diagnostic guide for 3 critical tools
- ✅ Step-by-step fix procedures
- ✅ Verification commands
- ✅ Maintenance playbook

**Next**: Follow `PRIORITY_FIXES.md` to implement the fixes. Then run `npm test` to verify everything works.

**Estimated total time**: 45 minutes to 1 hour for all three fixes.
