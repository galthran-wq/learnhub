# 0007: Harness = pydantic-ai, copied (not shared) from distillcourse; models pluggable
Status: accepted · Date: 2026-12-03

## Context
- The user wants models to be pluggable (probably OpenRouter, maybe self-hosted).
- The Claude Agent SDK is Claude-first; other models work only unofficially through Anthropic-compatible endpoints.
- distillcourse already has a working pydantic-ai harness (about 2,350 lines): streaming, compaction, steering, untrusted fencing, memory index, cost ledger.

## Decision
- **Copy** the generic parts of `distillcourse/apps/backend/app/harness/` into learnhub and adapt them. Don't share a package.
- Write learnhub's tools fresh (§ spec/04).
- Provider and model come from configuration; OpenRouter is the default.
- Add prompt caching where the provider supports it.
- Shell and file tools are our own (`bash` inside the sandbox, see 0009).

## Alternatives considered
- **Claude Agent SDK:** built-in file and bash tools and sessions, but tied to Claude.
- **Claude Managed Agents:** least infrastructure, but beta, Claude only, and data hosted by Anthropic.
- **Vercel AI SDK (TypeScript):** great client tools, but we want Python for PyMuPDF, plotting and reusing the harness.
- **LangGraph:** too much for one tutor loop.
- **A shared package with distillcourse:** a maintenance burden for one person.

## Consequences
- We own the loop (including compaction quality).
- The tools stay framework-independent (see 0008), so the harness can be replaced.

## Evidence
- [distillcourse](../research/2026-12-03-distillcourse.md)
- [harness-and-backend](../research/2026-12-03-harness-and-backend.md)

## Revisit when
- We go Claude-only and want Claude Code's built-in capabilities: switch to the Agent SDK. The tool list ports over.
- The two harness copies converge: extract a shared package.
