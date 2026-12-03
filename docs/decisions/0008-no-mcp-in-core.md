# 0008: No MCP in the core; tools are a plain function list
Status: accepted · Date: 2026-12-03

## Context
MCP connects outside clients to tools. Inside our own app it adds a process boundary, and it can't drive our UI. The user questioned whether MCP was needed.

## Decision
- Tools are plain Python functions with schemas, kept in one list.
- Server tools run in the agent loop. Client tools are forwarded over the project WebSocket (`request_id`, timeout).
- Later: expose the same list as a remote MCP server so Claude Desktop or Claude Code can use the workspace.

## Alternatives considered
- **MCP as the internal transport:** extra overhead, and no gain for UI tools.

## Consequences
- Adding MCP later is a thin adapter.

## Evidence
- [harness-and-backend §MCP](../research/2026-12-03-harness-and-backend.md)

## Revisit when
- We want outside agents working on the workspace; at that point, add the adapter.
