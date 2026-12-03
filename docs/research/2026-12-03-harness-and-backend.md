# Agent harness, sandbox, client tools, storage

Date: 2026-12-03 · Method: web research by a subagent (Anthropic docs, vendor pages, third-party sandbox comparisons) · Evidence: mixed

## Harness options
| Option | Notes |
|---|---|
| Claude Agent SDK | Runs the Claude Code CLI as a subprocess. Built-in file and bash tools, an in-process MCP server for custom tools, sessions you can resume. Claude-first. **Other models only unofficially**, through `ANTHROPIC_BASE_URL` pointed at an Anthropic-compatible endpoint (Ollama since Jan 2026, vLLM, llama.cpp, LiteLLM). Claude Code's large system prompt needs strong tool calling and a context window of 64k+. |
| Messages API + tool runner | A thin loop; you bring all the tools. |
| Claude Managed Agents (beta) | Anthropic hosts the loop and a container. Custom tools work as client tools. $0.08 per running session-hour. Claude only; data stays with Anthropic. |
| OpenAI Agents SDK sandbox agents (beta) | Workspace manifest; Docker, E2B or Modal backends. |
| Vercel AI SDK 6 | Best ergonomics for tools the client runs (`onToolCall`/`addToolOutput`). TypeScript. No sandbox. |
| **pydantic-ai** | Python, many providers, deferred/external tools, AG-UI and Vercel stream adapters. **distillcourse already uses it.** |
| LangGraph | Too much for one tutor loop. |

## Sandbox (single user)
- **Cheapest and simplest:** one small VM ($5–15/mo) with Docker, the repos on a volume, and the agent in a rootless gVisor container with no secrets and an egress allowlist.
- Hosted alternatives:
  - E2B: about $0.05 per vCPU-hour.
  - Modal: no idle cost; 24 h maximum.
  - Cloudflare Sandbox: the disk resets after sleep, which is awkward for git.
  - Daytona: availability unclear.

## Tools that act in the client (UI tools)
- All frameworks share one pattern: the server declares the tool, the model calls it, the call is streamed to the client, the client runs it and posts the result back.
- Give each call a `request_id` and a timeout. With no client connected, return "no reader connected".
- Split the tools: those that change state run on the server (write the file, then emit an event); those that only change the view run on the client.

## MCP
Not useful as the core transport inside our own app. Keep the tool list as plain functions; it can be exposed later as a remote MCP server (Streamable HTTP) for Claude Desktop or Claude Code. MCP Apps (spec stable since 2026-01-26) is a v2+ idea.

## Storage
- A git repo per project is the source of truth; auto-commit per AI turn.
- PDFs as content-addressed blobs (not git LFS).
- SQLite as an index that can be rebuilt.
- One WebSocket or SSE channel per project.
- Postgres-centric backends (Supabase, Convex) fight the files-in-git model.

## PDF ingestion
- PyMuPDF: `get_text("words"/"dict")` gives text with bounding boxes; `search_for` gives quads; `get_pixmap` gives page images.
- Claude native PDF support sends text plus an image per page (about 1.5–3k text tokens plus up to about 1.6k image tokens per page).
- Prompt-cache a chapter (cache reads cost 0.05–0.1× the input price).
- The Citations API returns `page_location` and `cited_text`; map these to anchors with `search_for`.

## Sources
- https://code.claude.com/docs/en/agent-sdk/hosting · https://code.claude.com/docs/en/agent-sdk/python
- https://platform.claude.com/docs/en/managed-agents/overview
- https://platform.claude.com/docs/en/build-with-claude/pdf-support · https://platform.claude.com/docs/en/build-with-claude/citations · https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- https://docs.ollama.com/api/anthropic-compatibility · https://www.developersdigest.tech/reference/api-compatibility/vllm · https://gist.github.com/MarshallBelles/a1d29b7ad8ed829778122b8d14f66c16
- https://openai.github.io/openai-agents-python/sandbox_agents/
- https://vercel.com/blog/ai-sdk-6 · https://github.com/pydantic/pydantic-ai/blob/main/docs/deferred-tools.md
- https://docs.ag-ui.com/introduction · https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/
- https://www.marktechpost.com/2026/08/27/best-agent-sandboxes-2026-cold-start-pricing-network-policy/
- https://fly.io/pricing/
