import type { ReactNode } from "react";

// Scripted walkthrough of §5.8–5.10 of Think Python (physical pages 65–67).
export type Step = {
  page: number;
  phrase: string; // passage to focus (must exist in the text layer)
  title: string;
  body: ReactNode;
  suggestions?: string[];
  draw?: { circle: string; arrowTo: string; label: string };
};

export const STEPS: Step[] = [
  {
    page: 65, phrase: "It is legal for one function to call another; it is also legal for a function to call itself.",
    title: "A function can call itself",
    body: <p>This is the whole idea of the section in one sentence. Everything else is about making sure such a function <b>stops</b>.</p>,
  },
  {
    page: 65, phrase: "def countdown(n):",
    title: "Read the code first",
    body: <p>Two branches: one prints and returns, the other prints <code>n</code> and calls <code>countdown</code> again with a <b>smaller</b> number. I've circled the line that decides which branch runs.</p>,
    draw: { circle: "if n <= 0:", arrowTo: "If n is 0 or negative, it outputs the word", label: "base case" },
  },
  {
    page: 65, phrase: "The execution of countdown begins with n=3, and since n is greater than 0, it outputs the value 3, and then calls itself...",
    title: "Follow one call at a time",
    body: <p>Each indented line is a new call, waiting for the one below it. Notice the calls <b>finish in reverse order</b> once n reaches 0.</p>,
    suggestions: ["Why do they finish in reverse?"],
  },
  {
    page: 66, phrase: "Figure 5.1: Stack diagram.",
    title: "The same thing as a picture",
    body: <p>Each box is one call's frame with its own <code>n</code>. Four calls are alive at the same time, stacked on top of each other.</p>,
    suggestions: ["Why are there four frames?"],
  },
  {
    page: 66, phrase: "The bottom of the stack, where n=0, is called the base case.",
    title: "Name it: the base case",
    body: <p>The call that doesn't recurse is the <b>base case</b>. Every recursive function needs one, and every call must move towards it.</p>,
  },
  {
    page: 67, phrase: "review your function to confirm that there is a base case that does not make a recursive call",
    title: "When it goes wrong",
    body: <p>Without a reachable base case Python stops at about 1000 frames with an error. This is the checklist to use when that happens.</p>,
    suggestions: ["Quiz me on this section"],
  },
];
