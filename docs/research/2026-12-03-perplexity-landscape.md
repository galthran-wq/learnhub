# Perplexity brief: landscape, agents in readers, learning science

Date: 2026-12-03 · Method: a Perplexity research run, pasted by the user · Evidence: **unverified unless a later note confirms it.** Some links looked doubtful. DeepTutor, LearnHarness, llm-for-zotero, the view-pdf MCP and the tutor skills were later checked against their code (see the prior-art notes).

## Agents that act inside a reader (create highlights / navigate / attach notes)
- **llm-for-zotero:** `annotate_pdf`, `reader_open`, notes. *Verified later.*
- **Anthropic view-pdf skill / MCP pdf-server:** `highlight_text`, `navigate`, `zoom`. *Verified later.*
- **pdf-reader-writer-mcp:** `mark_text`, `goto`, `add_note`. *Verified later.*
- Adobe Acrobat AI Assistant: highlights from chat.
- MarginNote: AI auto-highlight.
- Readwise MCP: creates highlights by exact text.
- Heptabase: reads highlights, but **cannot** create them or move the view.
- Nutrient and Syncfusion SDKs: tool sets for agents.
- LiquidText AI Suite: "Coming Soon".

**Takeaways:**
- Anchor by exact text, not coordinates; models are bad at coordinates.
- Every agent that writes data has some review or undo mechanism. In a git workspace, every AI edit can be a commit.

## "Claude Code for a textbook" projects
- DeepTutor, LearnHarness and Curio. *All three verified later.*
- The socratic-tutor skills. *Verified later.*
- claude-tutor variants.
- Show HN projects: Study Junkie, BookWith, Ruminate, Gamma PDF.

## Platform
- Goodnotes compiled its Swift core to Wasm, with a dedicated team over 6 + 9 months.
- tldraw: "gigantic" latency gap in Safari.
- Recommendation for a solo developer: web first, wrap it for iPad, use native PencilKit for ink.

## Learning science (the most decision-relevant part)
| Study | Result | Caveat |
|---|---|---|
| Kestin et al., *Sci Rep* 2025, Harvard physics RCT (N=194) | Structured AI tutor beat in-class active learning: 0.63 effect (0.73–1.3 SD after correcting for the score ceiling) | Pre-written expert answers; step-by-step scaffolding; short |
| Bastani et al., *PNAS* 2025 (about 1,000 students) | Plain GPT: practice +48%, **unassisted exam −17%**. Guarded tutor: practice +127%, exam ≈ control | Students copied answers |
| Eedi + DeepMind (N=165, 7 weeks) | LearnLM ≥ human tutor on transfer | Every message reviewed by a human |
| World Bank, Nigeria | +0.31 SD | Teacher-guided |
| Melumad & Yun, *PNAS Nexus* 2025 (n≈10k) | Learning from LLM summaries → shallower knowledge than learning from web links | Everyday topics |
| Stadler et al., *CHB* 2024 | ChatGPT lowered useful (germane) effort; worse justifications | Small study |
| Salden et al. 2010 | Adaptive fading of worked examples > fixed fading > plain problem solving | Supports "skip or simplify by performance" |
| Adesope et al., *RER* 2017 | Practice testing beats restudy (g≈0.61) | Strong |
| QuizBot, CHI 2019 | Chatbot review gave better recall than flashcards, but took about 3× the time | Pre-LLM; N=76 |
| Pan et al. 2023 | Cards you write yourself beat premade cards (d≈0.45), with time held equal | 6 experiments |

**Design implications:**
- The text is the spine.
- The tutor asks; it doesn't retell.
- Use conversation for understanding and scheduled retrieval (FSRS) for retention.
- The learner writes the card answers.
- AI review sessions are short and scheduled.

## Sources
- https://www.nature.com/articles/s41598-025-97652-6
- https://pmc.ncbi.nlm.nih.gov/articles/PMC12232635/
- https://arxiv.org/html/2512.23633
- https://pmc.ncbi.nlm.nih.gov/articles/PMC12560091/
- https://www.sciencedirect.com/science/article/pii/S0747563224002541
- https://link.springer.com/10.1007/s11251-009-9107-8
- https://journals.sagepub.com/doi/full/10.3102/0034654316689306
- https://hci.stanford.edu/publications/2019/quizbot/quizbot-chi2019.pdf
- https://sc-pan.github.io/pdf/PZIZQ_2022.pdf
- https://web.dev/case-studies/goodnotes · https://news.ycombinator.com/item?id=45293839
- https://readwise.io/mcp · https://support.heptabase.com/en/articles/17060792-heptabase-mcp-tool-reference
- https://www.nutrient.io/guides/web/ai-assistant/ai-agent-tools/tool-reference/ · https://help.syncfusion.com/document-processing/webmcp/pdfviewersdk
