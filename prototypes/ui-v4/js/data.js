// Sample content for the prototype. Page numbers are PDF indices internally;
// everything the user sees goes through label() and shows the printed number.
const roman = n => ["", "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv", "xv", "xvi", "xvii", "xviii", "xix", "xx", "xxi", "xxii"][n] || String(n);

export const BOOKS = [
  { id: "tp", title: "Think Python", author: "Allen B. Downey", ed: "2nd edition", url: "../books/thinkpython2.pdf", pages: 244, front: 22, last: 39, progress: 0.16, color: "#2f4b7c" },
  { id: "ts", title: "Think Stats", author: "Allen B. Downey", ed: "2nd edition", url: "../books/thinkstats2.pdf", pages: 264, front: 20, last: 21, progress: 0.02, color: "#7c4a2f" },
  { id: "tb", title: "Think Bayes", author: "Allen B. Downey", ed: "1st edition", url: "../books/thinkbayes.pdf", pages: 210, front: 18, last: 1, progress: 0, color: "#3d6b4f" },
  { id: "td", title: "Think DSP", author: "Allen B. Downey", ed: "1st edition", url: "../books/thinkdsp.pdf", pages: 153, front: 12, last: 1, progress: 0, color: "#5b4b8a" },
];
export const book = id => BOOKS.find(b => b.id === id);
/** printed page label for a PDF page index */
export function label(b, n) {
  if (typeof b === "string") b = book(b);
  if (b.labels?.[n - 1]) return b.labels[n - 1];
  return n <= b.front ? roman(n) : String(n - b.front);
}
/** PDF page index for a printed label ("17", "xii") */
export function fromLabel(b, s) {
  s = String(s).trim().toLowerCase();
  if (b.labels) { const i = b.labels.findIndex(l => l.toLowerCase() === s); if (i >= 0) return i + 1; }
  const n = parseInt(s, 10); return Number.isFinite(n) ? n + b.front : null;
}

export const PROJECTS = [
  { id: "think-python", name: "Think Python", sub: "4 books · 4 notes · 2 maps", color: "#2f4b7c", current: true },
  { id: "genki", name: "Japanese · Genki I", sub: "1 book · vocabulary 212 words", color: "#b0413e" },
  { id: "ddia", name: "System design", sub: "1 book · 3 maps", color: "#6b5b2e" },
];

export const FOLDERS = ["ch03", "ideas"];
export const NOTES = [
  { id: "n1", title: "Function calls", folder: "ch03", pinned: { book: "tp", page: 39 }, edited: "2 h ago",
    preview: "A function is a named sequence of statements that performs a computation. You call it by name to run it.", hasDiagram: true },
  { id: "n2", title: "Why int() truncates", folder: "ch03", pinned: { book: "tp", page: 39 }, edited: "Today",
    preview: "int(3.99) gives 3 — it chops the fraction off, it never rounds. Use round() for rounding." },
  { id: "n3", title: "Recursion basics", folder: "ideas", edited: "Yesterday",
    preview: "A function that calls itself. Needs a base case or it never stops (RecursionError)." },
  { id: "n4", title: "Questions for chapter 4", folder: null, edited: "Mon",
    preview: "• What does turtle.fd take?  • Why is encapsulation worth the extra function?" },
];
export const MAPS = [
  { id: "m1", title: "Chapter 3 · main ideas", edited: "Yesterday", links: 6 },
  { id: "m2", title: "Python so far", edited: "Nov 28", links: 9 },
];
export const COLLECTIONS = [
  { id: "c1", title: "Glossary", count: 18, items: [
    ["function", "a named sequence of statements that performs some useful operation", 39],
    ["argument", "a value provided to a function when it is called", 39],
    ["return value", "the result of a function", 39],
    ["module", "a file that contains a collection of related functions", 40],
    ["composition", "using an expression as part of a larger expression", 41],
    ["parameter", "a name used inside a function to refer to the value passed as an argument", 44],
    ["local variable", "a variable defined inside a function", 45],
    ["stack diagram", "a graphical representation of a stack of functions and their variables", 46],
  ] },
];

// highlights live per book (PDF page numbers)
export const HIGHLIGHTS = [
  { id: "h1", book: "tp", page: 39, quote: "a named sequence of statements that performs a computation", color: "yellow", comment: "Definition to remember" },
  { id: "h2", book: "tp", page: 39, quote: "The name of the function is type", color: "tutor", tutor: true },
  { id: "h3", book: "tp", page: 39, quote: "The result is also called the return value", color: "tutor", tutor: true },
  { id: "h4", book: "tp", page: 40, quote: "A module is a file that contains a collection of related functions", color: "green", comment: "" },
  { id: "h5", book: "tp", page: 41, quote: "Almost anywhere you can put a value, you can put an arbitrary expression", color: "blue", comment: "Composition rule" },
];
// tutor margin notes and pinned notes (shown in the margin, or as markers when it is narrow)
export const MARGIN = [
  { id: "a1", book: "tp", page: 39, quote: ">>> type(42)", text: "type = the function · 42 = the argument", tutor: true },
  { id: "a2", book: "tp", page: 39, quote: "int can convert floating-point values to integers", text: "Why int() truncates", note: "n2" },
];
export const BOOKMARKS = { tp: [23, 39, 51] };

export const MODELS = [
  { id: "kimi", name: "Kimi K3.1 Pro", price: "$0.60 · $2.50", note: "Default · vision" },
  { id: "ds", name: "DeepSeek V4.1 Flash", price: "$0.07 · $0.28", note: "Fast, cheap" },
  { id: "grok", name: "Grok 4.7", price: "$3.00 · $15.00", note: "Vision" },
  { id: "qwen", name: "Qwen3.8 Max", price: "$1.20 · $6.00", note: "" },
];

// chats: text uses {{p:39}} page chips, {{s:39|§3.1}} section chips, {{map:m1}}, {{note:n1}}
export const CHATS = [
  { id: "k1", title: "Function calls, step by step", when: "Today", group: "Today", model: "kimi", walk: { step: 2, total: 4, title: "Arguments and results" },
    msgs: [
      { role: "user", text: "Walk me through {{s:39|§3.1 Function calls}}, step by step." },
      { role: "assistant", step: [1, 4, "Anatomy of a call"],
        tools: { sum: "Looked at pp. 17–18 · highlighted 1 passage", items: ["Read pp. 17–18", "Moved the book to p. 17", "Highlighted “The name of the function is type”"] },
        text: "In `type(42)`, **type** is the function's name and **42** is the argument, the value you hand to it. The parentheses are what make Python actually *call* it {{p:39}}.\n\nQuick check: what does `type(42)` give back?" },
      { role: "user", text: "The type of 42, so int?" },
      { role: "assistant", step: [2, 4, "Arguments and results"],
        tools: { sum: "Highlighted 1 passage · added a margin note", items: ["Highlighted “The result is also called the return value”", "Margin note on p. 17: type = the function · 42 = the argument"] },
        text: "Right: it returns `<class 'int'>`. That value is the **return value**. A call *takes* an argument and *returns* a result {{p:39}}.\n\nNext up are conversion functions: `int('32')` gives 32, but `int('Hello')` raises a `ValueError`.",
        suggest: ["Why does int(3.99) give 3?", "What does float('3.14') return?"] },
    ] },
  { id: "k2", title: "Why int() chops instead of rounding", when: "Today", group: "Today", model: "ds",
    msgs: [
      { role: "user", quote: { text: "int can convert floating-point values to integers, but it doesn't round off; it chops off the fraction part", page: 39 }, text: "Why not round?" },
      { role: "assistant", tools: { sum: "Looked at p. 17", items: ["Read p. 17"] }, text: "`int()` is a *conversion*, not arithmetic: it keeps the whole-number part and drops the rest, so `int(3.99)` is 3 and `int(-2.3)` is −2 {{p:39}}. Use `round(3.99)` if you want 4. I saved this as {{note:n2}}." },
    ] },
  { id: "k3", title: "Map of chapter 3", when: "Yesterday", group: "Yesterday", model: "kimi",
    msgs: [
      { role: "user", text: "Make a small map of chapter 3's main ideas, each box linked to its passage." },
      { role: "assistant", tools: { sum: "Looked at pp. 17–23 · made a map with 6 boxes", items: ["Read pp. 17–23", "Created map “Chapter 3 · main ideas”", "Linked 6 boxes to their passages"] }, text: "Here it is: {{map:m1}}. Six ideas, from calling a function to the flow of execution; tap a box's link to jump to its passage." },
    ] },
  { id: "k4", title: "Stack diagrams", when: "Mon", group: "Earlier", model: "kimi", msgs: [{ role: "user", text: "What's a stack diagram for?" }, { role: "assistant", text: "It shows which variables live in which function call {{p:46}}." }] },
  { id: "k5", title: "Variables vs values", when: "Nov 28", group: "Earlier", model: "grok", msgs: [{ role: "user", text: "Is a variable the same as a value?" }, { role: "assistant", text: "No: a variable is a name that refers to a value {{p:31}}." }] },
];

// scripted tutor replies (picked by keyword)
export const REPLIES = [
  { match: /int|round|chop|3\.99/i, tools: { sum: "Looked at p. 17 · highlighted 1 passage", items: ["Read p. 17", "Highlighted “it chops off the fraction part”"] },
    hl: { page: 39, quote: "it chops off the fraction part" },
    text: "It doesn't round, it **chops**: `int(3.99)` keeps the 3 and throws away .99 {{p:39}}. Negative numbers go toward zero too, so `int(-2.3)` is −2.\n\nIf you want rounding, `round(3.99)` gives 4." },
  { match: /float|3\.14/i, tools: { sum: "Looked at p. 17", items: ["Read p. 17"] }, hl: { page: 39, quote: "float converts integers and strings to floating-point numbers" },
    text: "`float('3.14159')` returns the number **3.14159**: it parses the string {{p:39}}. `float(32)` gives `32.0`, the same value as a float." },
  { match: /math|module|sqrt|sin/i, tools: { sum: "Looked at p. 18 · highlighted 1 passage", items: ["Read p. 18", "Moved the book to p. 18"] }, hl: { page: 40, quote: "A module is a file that contains a collection of related functions" }, jump: 40,
    text: "A **module** is a file of related functions {{p:40}}. You `import math` once, then use dot notation: `math.sqrt(2)`, `math.pi`." },
  { match: /next|continue|go on/i, step: true },
  { match: /./, tools: { sum: "Looked at pp. 17–18", items: ["Read pp. 17–18"] },
    text: "Short version: a call is **name(arguments)**, and it hands back a **return value** you can store or print {{p:39}}. Want me to quiz you on it with two quick questions?" },
];
export const WALK_STEPS = [
  null,
  ["Anatomy of a call", 39, "The name of the function is type"],
  ["Arguments and results", 39, "The result is also called the return value"],
  ["Conversion functions", 39, "Python provides functions that convert values from one type to another"],
  ["Math functions", 40, "A module is a file that contains a collection of related functions"],
];
export const WALK_TEXT = {
  3: "Conversion functions turn a value into another type: `int('32')` → 32, `str(32)` → `'32'`, `float(32)` → `32.0` {{p:39}}.\n\nTry it: what does `int('3.5')` do?",
  4: "Last step. Functions like `sqrt` live in **modules**; `import math` makes them available as `math.sqrt` {{p:40}}.\n\nThat's §3.1–3.2. Want a short quiz, or shall we move on to composition?",
};

export const VOICES = {
  cascade: [
    { id: "eve", name: "Eve", sub: "Warm, clear · default" },
    { id: "ara", name: "Ara", sub: "Bright, quick" },
    { id: "rex", name: "Rex", sub: "Low, calm" },
    { id: "sal", name: "Sal", sub: "Neutral" },
  ],
  phonic: [
    { id: "sabrina", name: "Sabrina", sub: "Phonic default" },
    { id: "grant", name: "Grant", sub: "Deeper" },
  ],
};
