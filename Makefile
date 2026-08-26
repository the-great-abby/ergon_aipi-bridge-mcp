# aipi-bridge-mcp — SSE MCP server exposing bridge.chat + GTD tasks to
# external MCP clients (e.g. AIPI's Custom MCP skill config).
#
# See README.md for the tool list and why this exists instead of reusing
# tools/nats-gateway-mcp (stdio, generic bridge_request, local-dev only).

.PHONY: help install build dev start health smoke-test test test-watch test-docs setup_instructions clean

NATS_URL ?= nats://localhost:4222
PORT     ?= 39895
TOKEN    ?=

help: ## Show available targets
	@echo "aipi-bridge-mcp — SSE MCP server (bridge.chat + GTD tasks)"
	@echo ""
	@grep -E '^[a-zA-Z_-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "}; {printf "  make %-12s %s\n", $$1, $$2}'
	@echo ""
	@echo "Env vars: NATS_URL (default $(NATS_URL)), PORT (default $(PORT)), TOKEN (required before exposing externally)"

install: ## Install npm dependencies
	npm install

build: install ## Compile TypeScript to dist/
	npm run build

dev: install ## Run with tsx, no build (quick iteration). Defaults to dev NATS (4223) unless NATS_URL is set.
	NATS_URL=$(if $(filter nats://localhost:4222,$(NATS_URL)),nats://localhost:4223,$(NATS_URL)) \
	AIPI_BRIDGE_MCP_PORT=$(PORT) \
	AIPI_BRIDGE_MCP_TOKEN=$(TOKEN) \
	npm run dev

start: build ## Run the compiled server. Defaults to prod NATS (4222) — bridge.chat/task.* only have responders there. Set TOKEN=<token> before exposing externally via ngrok.
	NATS_URL=$(NATS_URL) AIPI_BRIDGE_MCP_PORT=$(PORT) AIPI_BRIDGE_MCP_TOKEN=$(TOKEN) npm start

health: ## Check the running server's /health endpoint
	@curl -sf http://localhost:$(PORT)/health >/dev/null && echo "✓ healthy on :$(PORT)" || echo "✗ not responding on :$(PORT)"

smoke-test: ## Full SSE MCP round-trip against a running instance (tools/list + tools/call). Run `make start`/`make dev` first, in another terminal.
	PORT=$(PORT) TOKEN=$(TOKEN) node test/smoke.mjs

test: ## Run comprehensive test suite (requires vitest). Run `npm install --save-dev vitest` first.
	npm test

test-watch: ## Run tests in watch mode for development
	npm run test:watch

test-docs: ## Show test guide and documentation
	@cat TEST_GUIDE.md

setup_instructions: ## Show setup guide and OAuth credentials for Claude connector
	@echo "--- AIPI OAuth Settings (extracted from src/index.ts) ---"
	@grep "registeredClients" -A 2 src/index.ts | grep "claude-web" | awk -F'[, ]+' '{print $$2 " : " $$3}' | tr -d '[]"'
	@echo "------------------------------------------------------------"
	@echo ""
	@echo "--- AIPI ngrok Tunnel URL ---"
	@if [ -f /var/log/bot_army/ngrok-url-aipi-bridge-mcp.txt ]; then cat /var/log/bot_army/ngrok-url-aipi-bridge-mcp.txt; else echo "ngrok URL not found - run 'cd ~/code/bot_army_infra && make deploy-ngrok' first"; fi
	@echo "----------------------------"
	@echo ""
	@cat AIPI_SETUP.md

verify: health smoke-test ## Run full verification suite (health + smoke test)
	@echo "✓ Verification complete"

clean: ## Remove build output and dependencies
	rm -rf dist node_modules
