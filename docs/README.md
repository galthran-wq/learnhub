# learnhub docs

The docs come in three layers. Each answers a different question:

| Layer | Answers | Changes how |
|---|---|---|
| [`spec/`](spec/) | **What are we building?** The current truth. | Edited freely; always reflects the current decisions |
| [`decisions/`](decisions/) | **Why is it this way, and what would change it?** | Append-only. A new record supersedes an old one |
| [`research/`](research/) | **What did we find out, and where?** Dated, with sources. | Append-only snapshots. Never rewritten |

Flow: research → decision → spec. To change something, add new research if needed, write a decision that supersedes the old one, then update the spec.

## Spec
0. [Overview](spec/00-overview.md): what it is, principles, use cases, non-goals
1. [Concepts](spec/01-concepts.md): the building blocks
2. [Workspace and formats](spec/02-workspace-and-formats.md): repo layout, sources, anchors, notes, ink, collections
3. [Reader and ink](spec/03-reader-and-ink.md): the iPad native and PC web readers
4. [Agent and tools](spec/04-agent-and-tools.md): harness, tool list, quote verification, execution
5. [Tutor](spec/05-tutor.md): strategies, grounding, memory
6. [Architecture](spec/06-architecture.md): components and how they connect
7. [Testing](spec/07-testing.md): what the agent can verify and what only you can
8. [Roadmap](spec/08-roadmap.md): spikes, then the MVP
9. [Open questions](spec/09-open-questions.md)
10. [MVP](spec/10-mvp.md): Epic 1, scope and milestones
13. [Notebooks and jobs contract](spec/13-notebooks-contract.md): marimo sessions, the proxy, sync, background jobs
14. [GPU notebooks](spec/14-gpu-notebooks.md): RunPod pods as a second compute target, artifacts, cost guards, sandbox internet

## Decisions
See [decisions/README.md](decisions/README.md) (21 records).

## Research
See [research/README.md](research/README.md) (8 dated notes, 2026-12-03).
