# 0010: The AI acts without approval; undo = git revert
Status: accepted · Date: 2026-12-03

## Context
Competitors put an approval step in front of AI writes (MarginNote accept/reject, Zotero confirmation cards). The user finds approval redundant, because every change can be undone.

## Decision
- AI highlights, notes and edits apply immediately and are marked `author: ai` (shown in a distinct style).
- Each AI turn that changes files is one git commit (`ai: <summary>`). "Undo that" means reverting that commit.
- Any single AI highlight can be removed with one tap.

## Alternatives considered
- **Pending state plus accept/reject:** safer, but adds friction on every action.

## Consequences
- Undo must be reliable and quick: one commit per turn, and the UI refreshes on revert.
- Destructive operations (deleting artifacts) are still just commits that can be reverted.

## Evidence
- [perplexity-landscape](../research/2026-12-03-perplexity-landscape.md)
- [prior-art-reader-agent-tools](../research/2026-12-03-prior-art-reader-agent-tools.md)

## Revisit when
- The AI makes unwanted changes often enough to be annoying. Then consider a per-tool "ask first" setting.
