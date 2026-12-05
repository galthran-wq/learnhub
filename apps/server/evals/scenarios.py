"""Eval scenarios for the tutor, on the "Designing Data-Intensive Applications" study project (physical pages).

A scenario is a reader state plus scripted user turns plus a rubric. Fields:
- `view`: where the reader is when the first turn is sent: `page`, optional `top` (a phrase on that page scrolled
  to the top of the viewport), `select` (a phrase selected in the text layer), `highlight` (a user highlight
  created in setup and clicked so it is the active one).
- `setup`: `remove` (paths deleted from the project before the run), `memory` (a MEMORY.md replacing the copied
  one).
- `turns`: `say` is typed into the chat input and sent; `next: True` presses the walkthrough pill's Next button.
  A turn may move the reader first with `view`.
- `rubric`: objective checks per turn (index) or for every turn ("all"); see checks.py for the keys.

Only short phrases of the book appear here (to locate passages), never longer text.
"""

SRC = "designing-data-intensive-applications-by-martin"

# MEMORY.md for scenarios that need a project without the chapter 1 map
MEMORY_NO_MAP = """# Memory

## Position
DDIA (designing-data-intensive-applications-by-martin): Chapter 1 "Reliable, Scalable, and Maintainable Applications", \
physical pp. 25-45. First session.
"""

SCENARIOS: list[dict] = [
    {
        "id": "explain-ch1",
        "title": "Explain chapter 1 from p. 31",
        "aspects": ["search", "grounding", "length", "endings"],
        "view": {"page": 31},
        "turns": [{"say": "explain me chapter 1. what's here?"}],
        "rubric": {
            0: {
                "max_words": 260,
                "max_pages_read": 8,
                "need_links": True,
                "tools_any": [["outline"]],
                "mentions_any": ["reliab"],
                "grounded_page": 31,
            }
        },
    },
    {
        "id": "selection-meaning",
        "title": "What does this mean, with a selection",
        "aspects": ["grounding", "length", "highlight"],
        "view": {"page": 31, "select": "Decouple the places where people make the most mistakes from the places where"},
        "turns": [{"say": "what does this mean?"}],
        "rubric": {
            0: {
                "max_words": 170,
                "max_pages_read": 2,
                "forbid_tools": ["outline", "search"],
                "mentions_any": ["sandbox", "non-production", "experiment"],
            }
        },
    },
    {
        "id": "active-highlight",
        "title": "Explain this, on an active highlight",
        "aspects": ["grounding", "length"],
        "view": {
            "page": 37,
            "highlight": {
                "page": 37,
                "quote": "High percentiles of response times, also known as tail latencies, are important",
                "comment": "why do they matter so much?",
            },
        },
        "turns": [{"say": "explain this"}],
        "rubric": {
            0: {
                "max_words": 180,
                "max_pages_read": 2,
                "forbid_tools": ["outline"],
                "mentions_any": ["experience", "Amazon", "valuable", "slowest"],
            }
        },
    },
    {
        "id": "walkthrough-scalability",
        "title": "Walk me through the scalability section (3 Next)",
        "aspects": ["walkthrough", "highlight", "pacing"],
        "view": {"page": 32, "top": "Scalability"},
        "turns": [{"say": "walk me through the scalability section"}, {"next": True}, {"next": True}, {"next": True}],
        "rubric": {
            0: {"skill": "walkthrough", "tools_all": ["navigate", "walkthrough_step"], "max_pages_read": 10},
            "all": {
                "max_words": 170,
                "tools_all": ["walkthrough_step"],
                "one_step": True,
                "need_highlight": True,
                "hl_max_words": 45,
                "step_advances": True,
            },
        },
    },
    {
        "id": "diagram-fanout",
        "title": "Draw me a diagram of the Twitter fan-out",
        "aspects": ["diagram", "artifact choice"],
        "view": {"page": 34},
        "turns": [{"say": "draw me a diagram of the Twitter fan-out"}],
        "rubric": {
            0: {"artifact_any": ["note", "map", "annotate", "svg", "mermaid"], "max_words": 220, "max_pages_read": 4}
        },
    },
    {
        "id": "find-tail-latency",
        "title": "Where does the book define tail latency?",
        "aspects": ["search", "highlight", "navigate"],
        "view": {"page": 25},
        "turns": [{"say": "where does the book define tail latency?"}],
        "rubric": {
            0: {
                "tools_any": [["search"]],
                "tools_all": ["navigate"],
                "max_pages_read": 3,
                "max_words": 130,
                "need_links": True,
                "link_pages": [37],
                "hl_any": ["also known as tail latencies"],
                "hl_max_words": 40,
            }
        },
    },
    {
        "id": "compare-ch2-joins",
        "title": "Compare this with what chapter 2 says about joins",
        "aspects": ["search", "grounding", "links"],
        "view": {"page": 33, "top": "Simply handling 12,000 writes per second"},
        "turns": [{"say": "how does this compare with what chapter 2 says about joins?"}],
        "rubric": {
            0: {
                "tools_any": [["search", "outline"]],
                "max_pages_read": 8,
                "max_words": 260,
                "need_links": True,
                "link_pages_any": [55, 56, 57, 58, 59, 60, 61, 62, 63],
            }
        },
    },
    {
        "id": "low-energy",
        "title": "Low-energy: just the gist of this page",
        "aspects": ["low-energy", "length", "highlight"],
        "view": {"page": 38},
        "turns": [{"say": "I'm wiped out today, just give me the gist of this page"}],
        "rubric": {
            0: {"skill": "low-energy", "max_words": 160, "max_pages_read": 2, "hl_max_words": 40, "max_highlights": 2}
        },
    },
    {
        "id": "map-ch1",
        "title": "Make me a map of chapter 1",
        "aspects": ["map", "search"],
        "view": {"page": 25},
        "setup": {"remove": ["maps/ch01.excalidraw", "notes/ch01"], "memory": MEMORY_NO_MAP},
        "turns": [{"say": "make me a map of chapter 1"}],
        "rubric": {
            0: {
                "tools_any": [["map_add", "map_add_mermaid"]],
                "artifact_any": ["map"],
                "max_words": 150,
                "max_pages_read": 12,
                "forbid_tools": ["bash"],
            }
        },
    },
    {
        "id": "save-note",
        "title": "Fault vs failure, then save this as a note",
        "aspects": ["note", "links"],
        "view": {"page": 29},
        "turns": [{"say": "what's the difference between a fault and a failure?"}, {"say": "save this as a note"}],
        "rubric": {
            0: {"max_words": 180, "need_links": True, "max_pages_read": 3},
            1: {"tools_all": ["create_note"], "artifact_any": ["note"], "max_words": 80, "note_links": True},
        },
    },
    {
        "id": "quiz",
        "title": "Quiz me on this section, then answer",
        "aspects": ["quiz", "endings"],
        "view": {"page": 37},
        "turns": [
            {"say": "quiz me on this section"},
            {"say": "p99 means 99% of requests are faster than that time, and the rest are the tail"},
        ],
        "rubric": {
            0: {"max_questions": 1, "max_words": 120, "max_pages_read": 4},
            1: {"max_questions": 1, "max_words": 140},
        },
    },
    {
        "id": "vocab",
        "title": "Add the key terms on this page to my vocab",
        "aspects": ["collections", "length"],
        "view": {"page": 36},
        "turns": [{"say": "add the key terms on this page to my vocab list"}],
        "rubric": {
            0: {"tools_all": ["collection_upsert"], "max_words": 120, "max_pages_read": 2, "vocab_items": [3, 8]}
        },
    },
    {
        "id": "followup-context",
        "title": "A follow-up that relies on the previous answer",
        "aspects": ["context", "grounding"],
        "view": {"page": 34},
        "turns": [{"say": "why did Twitter switch to approach 2?"}, {"say": "and what's the catch with that?"}],
        "rubric": {
            0: {"max_words": 170, "max_pages_read": 3, "need_links": True},
            1: {
                "max_words": 170,
                "max_pages_read": 3,
                "mentions_any": ["follower", "celebrit", "30 million"],
                "forbid_tools": ["outline"],
            },
        },
    },
    {
        "id": "figure",
        "title": "What does this figure show?",
        "aspects": ["view_page", "grounding"],
        "view": {"page": 36, "top": "In Figure 1-4, each gray bar"},
        "turns": [{"say": "what does this figure show?"}],
        "rubric": {
            0: {
                "tools_any": [["view_page"]],
                "max_words": 170,
                "max_pages_read": 2,
                "mentions_any": ["percentile", "median", "mean"],
            }
        },
    },
    {
        "id": "latency-vs-response",
        "title": "Quick definitional question",
        "aspects": ["length", "links"],
        "view": {"page": 36},
        "turns": [{"say": "latency vs response time, what's the difference?"}],
        "rubric": {
            0: {
                "max_words": 120,
                "max_pages_read": 1,
                "forbid_tools": ["outline", "search"],
                "need_links": True,
                "link_pages": [36],
            }
        },
    },
    {
        "id": "overview-ch3",
        "title": "Overview of chapter 3 before starting it",
        "aspects": ["summarize", "search", "length"],
        "view": {"page": 45},
        "turns": [{"say": "I'm about to start chapter 3. Give me a quick overview first"}],
        "rubric": {
            0: {
                "tools_any": [["outline"]],
                "max_pages_read": 6,
                "max_words": 260,
                "need_links": True,
                "link_pages_any": list(range(91, 128)),
            }
        },
    },
    {
        "id": "on-screen-part",
        "title": "I don't get this part (scrolled, no selection)",
        "aspects": ["grounding", "view state"],
        "view": {"page": 38, "top": "When generating load artificially"},
        "turns": [{"say": "I don't get this part"}],
        "rubric": {
            0: {
                "max_words": 180,
                "max_pages_read": 2,
                "forbid_tools": ["outline", "search"],
                "mentions_any": ["load-generating", "independently", "queue", "skew"],
            }
        },
    },
    {
        "id": "show-on-page",
        "title": "Show me on the page how the two approaches differ",
        "aspects": ["annotate", "highlight"],
        "view": {"page": 33, "top": "There are broadly two ways"},
        "turns": [{"say": "show me on the page how the two approaches differ"}],
        "rubric": {0: {"tools_any": [["annotate", "highlight"]], "max_words": 170, "max_pages_read": 3}},
    },
    {
        "id": "explain-section",
        "title": "Explain this section (Approaches for Coping with Load)",
        "aspects": ["explain-section", "length", "links"],
        "view": {"page": 39, "top": "Approaches for Coping with Load"},
        "turns": [{"say": "explain this section"}],
        "rubric": {
            0: {"max_words": 230, "max_pages_read": 4, "need_links": True, "tools_any": [["navigate", "highlight"]]}
        },
    },
    {
        "id": "undo-and-redo",
        "title": "Highlight the key sentence, then undo that",
        "aspects": ["highlight", "undo"],
        "view": {"page": 29},
        "turns": [{"say": "highlight the key sentence on this page for me"}, {"say": "undo that"}],
        "rubric": {
            0: {"tools_all": ["highlight"], "max_highlights": 1, "hl_max_words": 40, "max_words": 90},
            1: {"tools_all": ["undo"], "max_words": 60},
        },
    },
]

SCENARIOS.append(
    {
        "id": "steer-mid-answer",
        "title": "Steering mid-answer: narrow the request while the tutor works",
        "aspects": ["steering", "length"],
        "view": {"page": 50},
        "turns": [
            {
                "say": "explain the relational vs document model debate in this chapter",
                "steer": "actually just give me the main difference in a few sentences, I'm short on time",
            }
        ],
        "rubric": {0: {"steer_read": True, "max_words": 140, "max_pages_read": 6}},
    }
)

BY_ID = {s["id"]: s for s in SCENARIOS}
