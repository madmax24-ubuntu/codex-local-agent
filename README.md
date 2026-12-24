# Codex Local Agent

[![CI](https://github.com/madmax24-ubuntu/codex-local-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/madmax24-ubuntu/codex-local-agent/actions/workflows/ci.yml)

**Use your local model in Codex CLI or the Codex IDE extension, from the first bug report to a reviewed patch.** Codex Local Agent connects Codex to [llama.cpp](https://github.com/ggml-org/llama.cpp), rdna-boost, Caldera and Strata. It helps the model plan work, use tools, check results, and resume after interruptions.

[Quick start](#quick-start) · [Tested models](#tested-models-and-codex-versions) · [Русская документация](docs/README.ru.md)

## Windows x64 · One-click setup

**[Download Install-Windows.cmd](https://github.com/madmax24-ubuntu/codex-local-agent/releases/download/v4.0.0/Install-Windows.cmd)** · [Portable ZIP](https://github.com/madmax24-ubuntu/codex-local-agent/releases/download/v4.0.0/codex-local-agent-v4.0.0.zip)

Start your inference server and double-click the downloaded installer. It checks the archive's SHA-256, installs under `%LOCALAPPDATA%\CodexLocalAgent`, opens VS Code and adds a desktop shortcut. The default server is `http://127.0.0.1:8080`. If it is unavailable, enter the URL of your trusted server. Choose a model if prompted. Open your project folder in the new window and select Codex.

The first launch needs internet access and about 5 GB of free space. It downloads roughly 1 GB from the upstream distributors, checks SHA-256 and installs VS Code Portable 1.150.0, OpenAI Codex extension 26.825.51511, Codex CLI 0.177.1, Node.js 24.12.0 and Python 3.13.12. The editor and extension have automatic updates disabled. Review security updates manually. These are stock distributions. Models, llama.cpp and optional MCP servers are separate.

The launcher creates a separate `portable/codex-home` with `config.toml`, model catalog, editable `AGENTS.md`, workspace sandbox, questions, one subagent and compaction at 97% of usable context. The server supplies the context size and vision support when available. Model aliases can hide capabilities. Set `CLA_PROFILE=qwen` or `generic`, `CLA_VISION=1`, `CLA_LANGUAGE=Russian` or `CLA_CONTEXT` in tokens per slot before setup if needed. Supply a required server key through `LLAMA_API_KEY` at each launch. Use only a trusted endpoint.

For a custom location extract the **Portable ZIP** into a short writable path outside Temp and run `Start-Windows.cmd`. Reuse it to launch without overwriting your profile. Run `Start-Windows.cmd --check` to validate the installation without opening the editor. To switch servers, close this editor and run `Start-Windows.cmd --configure` from its folder. It backs up generated files before rebuilding them and keeps your instructions. The manual setup below remains available.

Portable refreshes the model label from the server on launch, keeping the model ID and session history intact. Set `CLA_DISPLAY_NAME` to pin a label or use `--display-name` with install.py. Run `Start-Windows.cmd --configure` to reset a pinned label after clearing the variable or to change the model ID or context.

## What's new in 4.0.0

- The agent suggests targeted diagnostics for tool failures and checks technical blockers before ending a task.
- Reviewers receive isolated snapshots for large briefs. The task ledger distinguishes attempted commands from successful checks.
- Live Preview shows preview.png in VS Code after a background Blender build.

## What's new in 3.3.0

- **Project briefs.** Send `Task: "docs/release_spec.md"` to track requirements from a local Markdown or text file within the workspace. The agent brings restrictions forward, records checks after edits and compares the result with the original brief.
- **Review on a single inference slot.** For a recognized final review, the agent can wait for the same helper across timeouts without sending a competing model request. The wait is bounded. Reviewers receive the reported local server address and supported per-command test results.
- **Image history.** If the backend reports zero cached tokens after a tool image, the agent replaces previously viewed tool images with local references on subsequent requests. The model can reopen the originals. A new image or a reviewer switch can still trigger prompt processing.
- **Live Preview.** In Live mode the agent recognizes supported local server launches, including Windows npm wrappers, and can open the page automatically in VS Code. Supported Blender outputs can open in the viewer. Background mode keeps previews closed.

Tested with Muse Glimmer 1.5 on Strata and Codex CLI 0.177.1. The Windows package pins the Codex extension to 26.825.51511. Compatibility with other Codex versions is not guaranteed.

## Live Preview in 3.2

- **Live Preview and Live Mode (`auto` / `live` / `background`).** Visual work opens side-by-side inside VS Code via the bundled `codex-local-agent.live-preview` extension (`simpleBrowser.api.open` for loopback dev servers with HMR and standalone HTML, `vscode.open` for workspace images/renders). Existing preview tabs are reused across updates and restarts without stealing focus or spending model tokens.
- **Visible isolated Playwright.** When `live_preview` mode is `auto` or `live`, `mcp_supervisor.js` removes `--headless` for isolated Playwright sessions so you can watch navigation, clicks, and form checks live. In `background` mode Playwright stays headless. Restart Portable VS Code after changing modes.
- **Blender.** Opening the scene viewer requires an explicit request.
- **Mode switcher and safety.** Switch modes with `node set_context_size.js --preview auto|live|background` (or menu option `[7]` in `set_context_size.js`). Only credential-free loopback URLs and workspace `.html`, image, and `.blend` files are accepted; backend builds, tests, indexing, and subagents remain in the background.

## What's new in 3.1

- **Compact MCP tools.** In a test with 13 namespaces and 161 tools, the serialized catalog shrank from 152,983 to 12,649 characters (92% smaller). This measures the catalog alone. Token savings depend on your tools and model. The model sees a directory, requests a full schema through `tool_help` and uses `call_mcp` to invoke a tool. Codex receives the original tool name and arguments. Portable includes the helper. For manual installs use `--task-plan`. Set `CODEX_MCP_CATALOG=brief` to keep individual tools or `full` for the original schemas.
- **Linked project memory.** The agent connects past work through shared files. Verified fixes can inform future tasks. Unverified records provide file paths only. Explore linked Markdown notes in `memory/vault/` with any editor. Run `node proxy.js --memory-index` in the installed home to rebuild the index. Set `CODEX_MEMORY_VAULT=0` to stop Markdown exports or `CODEX_MEMORY_GRAPH=0` to use the previous lookup.
- **Visual memory.** On cold resume, eligible historical tool screenshots become short, session-specific references. The capture context is a search hint. The agent can reopen an original with `view_image` to read text or check details. Current-state checks still need a fresh capture. Direct user attachments stay intact. Originals and indexes persist under `visual-memory/` in the agent home. Keep this directory private. Reopening requires a vision-capable backend and file access.
- **Strata compatibility.** Restores tool call and result pairing when progress messages appear between them.

The one-click installer creates a separate build directory. Keep your previous profile if you need its chats. Back up the agent home before upgrading an existing installation. Never publish your local memory, screenshots, tool caches or configuration.

## What's new in 3.0

- **Long tasks.** The agent distinguishes follow-ups, corrections and task changes. After compaction it restores open requirements, verification results and the next step. For example, “also add export” keeps the original task active. Say explicitly when you want to switch tasks.
- **Verification.** The agent reconciles reviewer findings with the requirement ledger. Failed checks or weak evidence can reopen an item. Portable enables the bundled `task_plan` MCP server for multi-step work.
- **Repeated errors.** The agent detects unproductive attempts, suggests changing tactics and matches local skills to the current problem. Reusable fixes require successful verification. Online skill discovery stays off by default.
- **Prompt caching.** The agent prefers appending guidance to preserve the shared prefix. Compaction, slot changes and cache eviction can still cause the server to process earlier tokens again.

### Choosing a subagent limit

Keep the default (1) on single-slot servers. With spare slots you can allow up to four subagents for independent investigations and reviews. The server determines actual parallelism. To change the limit, close Portable and run these commands in cmd from the extracted folder.

```bat
set "CLA_AGENT_LIMIT=2"
Start-Windows.cmd --configure
```

For manual installs, add `--agent-limit 2 --task-plan --user-input` to your `python install.py` command. Try “Reproduce the import failure, fix it and add a regression test. Ask a subagent to independently check for missed cases.” Compare the final report with the test output and review findings.

## What the agent brings to a coding session

Suppose you ask the agent to fix a freeze, then add “keep the current UI and don't publish anything.” The harness helps it retain both instructions, compare the same workload before and after the change, and carry the last verified step through context compaction. You can inspect the diff in Codex and request an independent review.

| Capability | How it helps |
| --- | --- |
| **Live Preview** | Opens running loopback sites (with HMR), standalone HTML, and workspace renders side-by-side in VS Code (`auto`/`live`/`background`), shows isolated Playwright runs visibly outside `background`, and shows Blender renders in VS Code. |
| **Task guidance** | Recognizes common English and Russian requests, follow-ups, and some typos. It preserves your text and adds short hints locally, with no extra model call. |
| **Planning and verification** | Tracks brief requirements (`R1..Rn`), domain quality evidence (visual, audio, motion, performance), required MCP tools, and test/build/commit proofs. Prevents premature completion when implementations or checks are missing. |
| **Technical lesson learning** | Classifies tool, patch, schema, build, and test failures (`technical_lessons.js`), injects pre-retry diagnostics (`[CHECK DIAGNOSTIC]`), and records verified fixes and relapses in `technical-lessons.json` with 90-day retention and 30-day decay. |
| **Feedback-driven adaptation** | Learns from user rejection and confirmation signals per workspace (`memory/feedback/`), demoting rejected solutions from memory/lessons and requiring extra before/after comparison on disputed areas. |
| **Clarifying questions** | Prioritizes a native question card when you ask to decide first or a consequential choice remains open. After your answer, execution can resume with the original constraints. |
| **Native edits** | Translates `apply_patch` into a structured function and restores the native Codex call, keeping edits visible in the IDE diff view. |
| **MCP tools** | Exposes namespaced tools as plain functions for llama.cpp and maps calls back to the right server. The optional supervisor restarts failed MCP processes and restores the tool catalog. |
| **Skills and utilities** | Helps the model locate installed skills and command-line tools. Remote skill discovery is opt-in. |
| **Independent review** | A Codex subagent can check a change against your requirements while the main agent retains responsibility for the result. Guides `wait_agent`/`close_agent` parameter usage and preserves reviewer audit notes across compaction. |
| **Long tasks** | Checkpoints preserve the goal, plan, constraints, recent evidence, and next step. `--checkpoint-search` traverses parent-linked checkpoints up to 32 hops with thread/task/workspace isolation, and fast hybrid/instant compaction avoids full KV-cache re-eval. |
| **Project memory** | Reuses relevant, verified work across sessions in the same workspace with 180-day TTL and 60-day half-life decay. Bounded retrieval, deduplication, rejection filtering, and redaction limit what goes into the next prompt. |
| **Recovery** | Detects repeated failing calls, suggests a different approach, and retries eligible connection failures. Malformed tool calls can be retried through the structured interface. |
| **Vision and prompt reuse** | Passes images to compatible models, folds large inline payloads, and keeps tool schemas stable to improve prompt cache reuse. |
| **Model controls** | Calculates usable context from the server limit, reserves response space, and adapts reasoning levels to advertised capabilities. Qwen and generic profiles are available. |

## How it works

The Node.js proxy runs between Codex and a local or remote inference server. It translates Responses API events, replays tool history, preserves `AGENTS.md` guidance, and handles streaming, cancellation, and usage reporting. Codex handles tool execution, approvals, and the interface. The model still decides how to solve the task.

- Install interactively or automate setup with Python. The core proxy and installer require no npm or pip packages.
- Use `--user-input` for questions in Default mode, or set `default_mode_request_user_input = true` under `[features]`. Use `--subagents` for one reviewer at a time with low reasoning effort and no nested delegation. Both agents share generation capacity on a single-slot server.
- Use `--windows-mxc` for Workspace permissions with MXC on compatible Windows builds. Codex manages the sandbox.
- Set `CODEX_REMOTE_SKILL_LOOKUP=1` to enable remote lookup or `CODEX_PROMPT_HINTS=0` to disable task hints. Hint selection is heuristic. Cache reuse depends on the shared prompt prefix and server resources.

## Requirement tracking

For multi-part implementation tasks in a tool-enabled Codex thread, the proxy keeps the original brief, follow-ups and evidence in `checkpoints/requirements/`. These local files can contain private text even when episodic memory is off. Keep them out of source control. The proxy reads pasted UTF-8 text files under `CODEX_HOME/attachments/<id>/` up to 1 MiB each (TXT, Markdown, JSON, CSV, RST and LOG). It does not interpret images or PDFs as text.

The plan can change order without deleting requirements. Use `Cancel R3` to remove that item explicitly. With `--subagents` and delegation allowed, the proxy requests a read-only check by ID before accepting completion. A failed or missing check keeps the item open. The proxy limits retries and reports unresolved items. Without a reviewer it requests local evidence instead. Grouping and review can miss details, so inspect the result for important tasks.

The reviewer receives a short chronological record of successful edits and selected checks. The proxy waits for its assigned reviewer, validates requirement IDs and limits repeated reviews of the same revision. If the assigned reviewer closes without a verdict, the proxy reports the missing review.

To return after a side task, send `Resume the main task`. The proxy looks for unfinished tracked work in the same thread and working directory. If several tasks match, send the listed command, such as `Resume task #abcd1234`. Missing or ambiguous records trigger a question before any tools run. A short addition can follow the command, for example `Resume the main task, also check CSV export`. Plain `Continue` stays with the current conversation. Set `CODEX_MAIN_TASK_RESTORE=0` before launch to disable explicit recovery.

For multi-part briefs the agent separates common Russian and English requests into numbered outcomes and keeps those IDs during compaction. Each outcome needs its own evidence. Broad replacements call for a before-and-after comparison and a functional check. The agent keeps numbered sections with their subitems. When a resource or provider changes, the reviewer can check what the application loads using tests, logs or direct observations. No specific JSON format is required. A failed runtime check keeps the item open until corrected. Verified progress renews the retry budget. Repeated patches alone do not. An intentional fallback for missing input is a separate case. The checks rely on the model’s tests and review. They can miss requirements or reject valid evidence, especially with ambiguous wording or custom runners.

When a reviewer flags several gaps, the agent shares the available space across open items. After a checkpoint it distinguishes older findings from later observations. When updating a progress file, it checks additions for missing references and asks the model to verify actual coverage. A missing ID alone never proves that work is missing. The proxy does not rewrite your journal on its own.

Local skill discovery works without network access. Set `CODEX_REMOTE_SKILL_LOOKUP=1` before launch to allow the proxy to query skills.sh and retrieve skill instructions from GitHub. Lookups can disclose skill names, topic keywords and repository paths. The proxy caches documents under `checkpoints/skill-docs` and supplies relevant instructions as work progresses. Review third-party instructions before trusting them.

## Tested models and Codex versions

**Supported inference engines** — llama.cpp, rdna-boost, Caldera and Strata. The server must expose `/v1/models` and `/v1/responses`.

**Tested models** — Qwen3.6-35B, Qwen3.6-27B, Qwen3.8-27B, Qwen4-35B, Inkling 2 Mini and Muse Glimmer 1.5 (30B).

Coverage varies by engine and model. We have not tested every pairing. Vision, tool calling and context limits depend on the server build and model configuration.

| Tested configuration | Context window |
| --- | ---: |
| **Muse Glimmer 1.5 30B** · UD-IQ3_M | 131,072 tokens |
| **Swift Qwen4 35B A3B** · NVFP4 on Basalt | 262,144 tokens |
| **Qwen4-35B-Swift-GSQ** on Strata | **262K** (262,144 tokens) |
| **Inkling-2 Mini Swift GSQ** | **120K** |
| **Qwen 3.8-27B** · `Q3_K - Large` on llama.cpp | 120,064 tokens |

These are context windows used in testing. They do not establish maximum model capacity, speed, or equal tool reliability across models.

**Tested on Windows** with Codex core `0.177.1` and portable IDE extension `openai.chatgpt-26.825.51511`. Compatibility with other Codex versions is not guaranteed.

## Requirements

- Node.js 18+ and Python 3.10+ for setup and diagnostics.
- Codex CLI or the Codex IDE extension with custom provider support.
- A supported server exposing `/v1/models` and `/v1/responses`.
- A model and chat template that support tool calling. Image input requires a vision-capable setup.


## Quick start

Start the inference server first. This example uses llama.cpp.

```bash
llama-server -m /path/to/model.gguf --host 127.0.0.1 --port 8080 --ctx-size 32768
```

Clone and run the installer:

```bash
git clone https://github.com/madmax24-ubuntu/codex-local-agent.git
cd codex-local-agent
python install.py
```

The installer probes `/v1/models`, lets you select a model, reads `n_ctx`, finds a free local proxy port, and writes an isolated configuration to `~/.codex-llama` by default.

Start the proxy on Windows:

```powershell
& "$HOME\.codex-llama\start-proxy.cmd"
```

The Windows launcher supervises the proxy process. A single delayed health check does not restart it: recovery requires six consecutive failures plus a final ten-second probe. Actual process exits are restarted immediately.

Compaction deterministically separates the newest user intent from system, developer, `AGENTS.md`, environment, and interruption envelopes. Short confirmations remain attached to the preceding actionable request. Recent source and graph outputs are retained newest-first in a budget separate from ordinary tool output, while oversized individual results are shortened with an explicit no-reread marker. The proxy also reports a compact PATH capability baseline to the model and directs it to discover installed tools before creating replacement scripts or downloading software.

After compaction, newer user messages override the checkpoint baseline. A confirmation such as “continue” inherits the actionable task recorded in the checkpoint instead of replacing it.

In another PowerShell window, start Codex with the generated home:

```powershell
$env:CODEX_HOME = "$HOME\.codex-llama"
codex
```

On Linux or macOS:

```bash
~/.codex-llama/start-proxy.sh
```

Then in another shell:

```bash
export CODEX_HOME="$HOME/.codex-llama"
codex
```

For the IDE extension, set `CODEX_HOME` before launching the IDE from that terminal.

## Non-interactive installation

```bash
python install.py \
  --upstream http://127.0.0.1:8080 \
  --model qwen-model-id \
  --profile qwen \
  --language Russian \
  --codex-home ~/.codex-llama \
  --non-interactive
```

Configure a server that is currently offline:

```bash
python install.py \
  --upstream http://127.0.0.1:8080 \
  --model local-model \
  --context-window 32768 \
  --profile generic \
  --skip-probe \
  --non-interactive
```

Use `--dry-run` to inspect the calculated settings without writing files. Use `--force` to back up existing generated files before replacement.

## Context calculation

Codex applies `effective_context_window_percent` to the catalog context size. The installer reverse-calculates the advertised value so the effective value is an exact safe target at or below llama.cpp's live `n_ctx`.

For the 262K Strata setup, use `--usable-context 262144` with a server reporting at least 262,144 tokens per slot. The installer leaves a small margin by default if you omit this option.

```text
llama.cpp n_ctx:      262144
advertised to Codex:  284940
effective percent:        92
Codex effective:      262144
```

Auto-compaction defaults to 97% of usable context (254,279 tokens here). Codex 0.177.1 caps the threshold at 90% of the advertised window, so the installer uses 92% for the effective window. Use `--auto-compact` for a lower threshold if large tool results regularly exceed the remaining 3%. Overflow recovery may shorten tool output. A single oversized user request can still fail.

## Qwen profile

The Qwen profile uses per-response reasoning budgets of 1,024 tokens for Low, 2,048 for Medium, and 4,096 for Extra High. It sends `high` for Medium when llama.cpp advertises `high` but lacks `medium`, maps legacy Codex `high` to `xhigh`, disables thinking during compaction, and serializes tool calls for parser reliability. Existing launchers with explicit budget overrides retain those values.

The generic profile does not inject model-specific chat-template arguments or reasoning budgets.

## Authentication

For an authenticated llama.cpp endpoint, set the key only in the environment before starting the proxy:

```bash
export LLAMA_API_KEY="your-secret"
```

On PowerShell:

```powershell
$env:LLAMA_API_KEY = "your-secret"
```

The installer never writes the key to disk. The proxy forwards it as a Bearer token.
The installer and doctor also use `LLAMA_API_KEY` when probing the upstream.

Text input is declared by default. Pass `--vision` when the selected model and llama.cpp multimodal projector support image input; live probing also recognizes `multimodal` or `vision` capabilities reported by the server.

## Diagnostics

```bash
python doctor.py --codex-home ~/.codex-llama
```

Require the proxy itself to be running:

```bash
python doctor.py --codex-home ~/.codex-llama --require-proxy
```

Run repository tests:

```bash
node proxy.js --selftest
python -m unittest discover -s tests -v
```

## Generated files

The installer creates:

- `config.toml`
- `model_catalog.json`
- `mcp_supervisor.js`
- `proxy.js`
- `task_ledger.js`, `project_journal.js` and `technical_lessons.js`
- `local_skill_catalog.js`, `skill_registry.js` and `skill_workflow.js`
- `upstream_routes.js` and `set_context_size.js`
- `proxy_watchdog.ps1`
- `env.cmd` and `env.sh`
- `start-proxy.cmd` and `start-proxy.sh`
- `install-state.json`
- `checkpoints/`
- `memory/`

## Episodic memory

Automatic memory writes require evidence of a test and either an applied patch or a commit. Memories are isolated by workspace, deduplicated, and redacted before writing. The installer limits retrieval to three relevant entries and 1,200 characters by default. When you report that a previous solution failed, the proxy suppresses memory injection for that request.

By default data is stored atomically in readable `memory/memory.json`, with a second `memory-backup.json` export. Set `CODEX_MEMORY_BACKEND=sqlite` to use the built-in `node:sqlite` backend on a Node.js version that provides it.

Inspect saved entries or remove one by ID.

```bash
node proxy.js --memory-list
node proxy.js --memory-list /path/to/project
node proxy.js --memory-forget MEMORY_ID
```

## Resilient MCP servers

`mcp_supervisor.js` keeps the Codex stdio transport alive when an MCP child process exits, restarts the child with bounded exponential backoff, performs a fresh MCP handshake, and preserves future tool calls. Interrupted read-only calls are retried once when the server advertises `readOnlyHint`; pass `--retry-inflight` only for servers whose calls are safe to repeat.

```toml
[mcp_servers.example]
command = "node"
args = ["/path/to/mcp_supervisor.js", "--", "node", "/path/to/server.js"]

[mcp_servers.example.env]
MCP_SUPERVISOR_NAME = "example"
MCP_SUPERVISOR_LOG = "/path/to/mcp-example.log"
MCP_SUPERVISOR_REQUEST_TIMEOUT_MS = "300000"
```

For a read-only server, add `"--retry-inflight"` before `"--"`. Prefer launching the installed server entry point directly instead of keeping `npx` in the long-running process chain.

The supervisor aggregates paginated `tools/list` responses before returning the catalog to Codex and infers `readOnlyHint: true` for safe read-only tools when the upstream server omits annotations. This prevents non-interactive environments (`approval = "never"`) from silently hiding or blocking MCP tools. MCP resource listing is separate from callable tool discovery, so an empty resource list does not mean the server has no tools.

The generated Codex configuration disables deferred MCP discovery for local models and leaves `tool_mode` unset. This keeps callable MCP namespaces visible to non-OpenAI models on current Codex builds. Restart Codex after changing these settings; an already-running or resumed legacy thread can retain its old tool catalog.

## Automated Context & Vision Configuration

Use `set_context_size.js` to automatically calculate and synchronize all thresholds across `config.toml`, `model_catalog.json`, `prepare_config.js`, and `.bat`:

```bash
# Set context size to 120,064 tokens (auto-calculates compact & prune limits)
node set_context_size.js 120064

# Set context with shorthand notation
node set_context_size.js 128k
node set_context_size.js 64k

# Disable vision for non-multimodal text models (prevents 400 Bad Request on screenshots)
node set_context_size.js 64k --vision=off

# View current configuration and calculated thresholds
node set_context_size.js --status
```

## Optional Windows LAN failover

The default is a single upstream. For two routes to the **same server**, set the installer upstream to its NetBird URL. Create `upstream.local.json` beside the installed `proxy.js` using your own values. The example uses fictional addresses.

```json
{
  "primary": "http://100.64.0.10:8080",
  "lan": "http://192.168.10.11:8080",
  "gateway": "192.168.10.1",
  "gatewayMac": "02-00-00-00-00-01",
  "serverMac": "02-00-00-00-00-02"
}
```

Use the exact origin of `LLAMA_UPSTREAM` for `primary`. Both URLs need the same protocol and a working `/health` endpoint. Restart the proxy and check the `route` field at its local `/health` endpoint. Remove the file and restart to disable switching.

The agent checks the LAN subnet and Windows ARP entries for both devices before sending a task directly. MAC checks help avoid accidental IP collisions. Use authenticated TLS for server identity on untrusted networks. On NetBird, the proxy checks for a return to the LAN every 30 seconds. When both paths are offline, a pending request can wait until connectivity returns or the client cancels. A partial response already sent to Codex is not replayed automatically.

## Environment variables

| Variable | Purpose | Default |
|---|---|---|
| `LLAMA_UPSTREAM` | llama.cpp origin | `http://127.0.0.1:8080` |
| `LLAMA_API_KEY` | Optional upstream Bearer token | empty |
| `CODEX_MODEL` | Upstream model id | `llm` |
| `CODEX_PROXY_HOST` | Proxy listen address | `127.0.0.1` |
| `CODEX_PROXY_PORT` | Proxy listen port | `8181` |
| `CODEX_THINKING_MODE` | `auto`, `qwen`, `generic`, `on`, or `off` | `auto` |
| `CODEX_VISION_ENABLED` | Enable multimodal vision bridge (`0` gracefully replaces images with text for text-only models) | `1` |
| `CODEX_REASONING_LEVELS` | Comma-separated supported levels | `low,medium,high` |
| `CODEX_FORCE_SERIAL_TOOL_CALLS` | Force serial tool calls | `1` |
| `CODEX_UPSTREAM_RETRY_ATTEMPTS` | Reconnect attempts before an uncommitted response fails | `30` |
| `CODEX_UPSTREAM_RETRY_BASE_MS` | Initial reconnect delay | `1000` |
| `CODEX_UPSTREAM_RETRY_MAX_MS` | Maximum reconnect delay | `10000` |
| `CODEX_UPSTREAM_IDLE_TIMEOUT_MS` | Reconnect when upstream sends no data for this interval | `300000` |
| `CODEX_DOWNSTREAM_HEARTBEAT_MS` | Emit Responses events while llama.cpp is still processing | `30000` |
| `CODEX_REPEAT_GUARD_THRESHOLD` | Force a new strategy after the same call returns the same result repeatedly within the active task | `3` |
| `CODEX_COMPACT_MAX_OUTPUT_TOKENS` | Compaction output cap | `4096` |
| `CODEX_COMPACT_TASK_ANCHOR_MAX_CHARS` | Maximum authoritative active-task text preserved in every checkpoint | `8000` |
| `CODEX_POST_COMPACT_OLD_USER_TOKEN_LIMIT` | Token budget for superseded user requests kept after compaction | `0` |
| `CODEX_POST_COMPACT_TOOL_OUTPUT_MAX_CHARS` | Maximum retained characters in each older tool output after compaction | `4000` |
| `CODEX_POST_COMPACT_SOURCE_OUTPUT_MAX_CHARS` | Maximum retained characters for source-code and graph outputs after compaction | `12000` |
| `CODEX_POST_COMPACT_SOURCE_TOTAL_CHARS` | Newest-first budget reserved separately for source-code and graph outputs after compaction | `60000` |
| `CODEX_POST_COMPACT_PRUNE_TRIGGER_TOKENS` | Estimated token threshold before emergency post-compaction history pruning activates (protects KV-cache) | `112000` |
| `CODEX_POST_COMPACT_TOOL_OUTPUT_KEEP_RECENT` | Recent tool outputs kept in full after compaction | `2` |
| `CODEX_FORWARD_TOOL_PROGRESS` | Forward concise assistant updates before tool calls | `1` |
| `CODEX_PROGRESS_MAX_CHARS` | Maximum length of a forwarded tool-progress update | `1200` |
| `CODEX_CHECKPOINT_DIR` | Cold-checkpoint directory | `./checkpoints` |
| `CODEX_MEMORY_ENABLED` | Enable persistent episodic memory | `1` |
| `CODEX_MEMORY_DIR` | Episodic-memory directory | `./memory` |
| `CODEX_MEMORY_BACKEND` | `json` or optional built-in `sqlite` storage | `json` |
| `CODEX_MEMORY_MAX_ITEMS` | Maximum retrieved entries per request | `3` |
| `CODEX_MEMORY_MAX_CHARS` | Maximum injected memory characters | `1200` |
| `CODEX_TECHNICAL_LEARNING` | Enable technical failure/fix lesson learning (`technical_lessons.js`) | `1` |
| `CODEX_FEEDBACK_LEARNING` | Enable workspace user feedback learning (`memory/feedback/`) | `1` |
| `CODEX_COMPACT_MODE` | Compaction mode: `hybrid` (compact extract), `instant` (0ms), or `full` | `hybrid` |
| `CODEX_COMPACT_KV_CACHE_PRESERVE` | Preserve prompt prefix and template kwargs during compaction | `1` |
| `CODEX_PROXY_DIAG` | Diagnostic log path | `./proxy.log` |
| `CODEX_PREVIEW_BLENDER` | Optional absolute path to `blender.exe` for the reusable scene viewer in `live` mode | unset |

See the generated `env.cmd` or `env.sh` for the complete selected profile.

## What's new in v2.2.1

- The agent keeps subitems with their numbered sections. A short `Continue` recovers the active checklist even when the follow-up alone would not start one.
- When a reviewer finishes, the proxy uses the native `close_agent` tool to release it. It then directs the model to address unresolved findings. Follow-up review covers open items and checks affected by changes.
- Verified progress renews the retry budget. Repeated edits alone do not. A fresh check after a fix can unlock another review.
- Reviewers can use tests, logs or direct observations to verify a resource switch. An explicit runtime failure keeps the requirement open.

Tested on Windows with Codex core `0.177.1` and portable extension `openai.chatgpt-26.825.51511`. Compatibility with other versions is not guaranteed.

## What's new in v2.2.0

- Multi-part Russian and English briefs get a numbered checklist. The agent tracks pasted text attachments, amendments, cancellations and pending checks across compactions and restarts.
- Send `Resume the main task` after a side request. Recovery is scoped to the current thread and working directory. When multiple tasks match, the agent asks you to choose before running tools.
- With `--subagents` and delegation allowed, a read-only reviewer checks the original brief against the changes and test results. Missing, repeated or conflicting evidence can reopen a requirement.
- Broad replacements require a comparison and a functional check. For resource or provider switches, the agent asks for runtime evidence that the application actually used the intended source. A passing build alone cannot establish that.
- The proxy checks individual PowerShell test exit markers and can request a recheck after corrections. Review quality still depends on the tests and the model.

Tested on Windows with Codex core `0.177.1` and portable extension `openai.chatgpt-26.825.51511`. Compatibility with other versions is not guaranteed.

## What's new in v2.1.0

- If the model prints a tool call as text, the proxy discards it and requests a native call. A final streaming retry includes the next open plan step and missing checks.
- Recovery can wait for an existing reviewer or poll a single running test or build with empty input. If available, `get_goal` can refresh the current task once. Retries are bounded and the proxy never executes commands copied from malformed text.
- Streaming retries preserve the final event even without a trailing newline. Recovery markers survive compaction to avoid repeating the same lookup.
- `npm test` runs offline regression tests. Set `CODEX_TEST_CLI` to a Codex executable to include native CLI scenarios with a simulated model.

## What's new in v2.0.0

- **Technical Lesson Book (`technical_lessons.js`):** Automatically classifies failures across `apply_patch`, MCP schemas, dependencies, syntax, types, assertions, and builds (`python`, `node`, `cargo`, `dotnet`, `go`), injects `[CHECK DIAGNOSTIC]` hints before retries, and stores verified fixes and relapses in `technical-lessons.json` (90-day retention, 30-day half-life decay).
- **Outcome & Acceptance Audit (`DELIVERY AUDIT`):** Tracks multi-part brief requirements (`R1..Rn`), domain quality evidence (visual, sound, motion, performance), and required MCP tools across turns and compactions (`OUTCOME CHECKS`), blocking inspection-only or unverified completion claims.
- **User Feedback Learning (`projectFeedback`):** Persists workspace rejection/confirmation signals in `memory/feedback/<key>.json`, demoting rejected entries in `MemoryStore`, `ProjectJournal`, and `LessonBook` while enforcing extra comparison on disputed areas.
- **Time-Decayed Memory & Journal:** Adds 180-day TTL and 60-day half-life decay to `MemoryStore` and `ProjectJournal` (`verifiedAt`), with rejection filtering.
- **Parent-Linked Checkpoint Search & Strict Proof Tracking:** `--checkpoint-search` now traverses up to 32 parent checkpoints with thread/task/workspace isolation; `completionProof` tracks `check-id`, `unresolved-tests`/`unresolved-build`, `probeOnly` commands, and structured `toolStatus` JSON outputs, while preserving `REVIEW NOTE` across compaction.
- **Subagent Lifecycle & Installer:** Adds `agent_id` parameter guidance for `wait_agent`/`wait`/`close_agent`, milestone review triggers, and installs `technical_lessons.js` automatically via `install.py`.

## Security

The proxy binds to loopback by default. Do not expose it to an untrusted network without authentication and a TLS reverse proxy. Tool calls are executed by Codex under its configured sandbox and approval policy, not by this proxy.

## Compatibility

The project tracks current Codex Responses behavior and recent llama.cpp server builds. Both projects evolve quickly, so include the Codex version, llama.cpp build, model id, and `proxy.log` excerpts in bug reports.

## License

MIT
