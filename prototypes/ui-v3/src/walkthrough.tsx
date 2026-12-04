import type { ReactNode } from "react";
import { Ref } from "@/components/Tutor";
import type { AnnSpec } from "@/types";

// Scripted walkthrough of §5.8–5.10 of Think Python (physical pages 65–67).
// Every annotation refers to text on the page; the reader works out where to draw it.
export type Step = {
  page: number;
  phrase: string; // passage the book scrolls to and highlights (must exist in the text layer)
  title: string;
  body: ReactNode;
  summary: string; // plain text, for saving the walkthrough as a note
  anns?: AnnSpec[];
  suggestions?: string[];
};

const COUNTDOWN_IF = "if n <= 0:";

export const STEPS: Step[] = [
  {
    page: 65, phrase: "It is legal for one function to call another; it is also legal for a function to call itself.",
    title: "A function can call itself",
    body: <p>This sentence is the whole section <Ref page={65} q="It is legal for one function to call another" />. Everything after it is about making sure such a function <b>stops</b>.</p>,
    summary: "A function may call itself; the rest is about making sure it stops.",
    anns: [
      { kind: "underline", at: { page: 65, text: "it is also legal for a function to call itself." } },
      { kind: "margin", at: { page: 65, text: "It is legal for one function to call another; it is also legal for a function to call itself." }, text: "The whole section in one sentence." },
    ],
  },
  {
    page: 65, phrase: "def countdown(n):",
    title: "Read the code first",
    body: <p>Two branches. The <code>if</code> line decides which one runs: at <code>n &lt;= 0</code> it prints and stops, otherwise it prints <code>n</code> and calls itself with a <b>smaller</b> number. The sentence under the code says the same in words <Ref page={65} q="If n is 0 or negative, it outputs the word" />.</p>,
    summary: "Two branches: at n <= 0 it prints and stops; otherwise it prints n and calls itself with n-1.",
    anns: [
      { kind: "bracket", at: { page: 65, text: "def countdown(n):" }, through: "countdown(n-1)", label: "one function" },
      { kind: "arrow", from: { page: 65, text: COUNTDOWN_IF }, to: { page: 65, text: "If n is 0 or negative, it outputs the word, “Blastoff!” Otherwise, it outputs n and then calls" }, label: "base case" },
    ],
  },
  {
    page: 65, phrase: "The execution of countdown begins with n=3, and since n is greater than 0, it outputs the value 3, and then calls itself...",
    title: "Follow one call at a time",
    body: <p>Each indented line is a new call, started by the last line of the code. The calls <b>finish in reverse order</b> once n reaches 0 <Ref page={65} q="The countdown that got n=1 returns." />.</p>,
    summary: "Each call starts the next one and waits; they finish in reverse order once n reaches 0.",
    anns: [
      { kind: "arrow", from: { page: 65, text: "countdown(n-1)" }, to: { page: 65, text: "The execution of countdown begins with n=2, and since n is greater than 0, it" }, label: "starts the next call" },
      { kind: "bracket", at: { page: 65, text: "The execution of countdown begins with n=1" }, through: "The countdown that got n=1 returns.", label: "waits" },
    ],
    suggestions: ["Why do they finish in reverse?"],
  },
  {
    page: 66, phrase: "Figure 5.1: Stack diagram.",
    title: "The same thing as a picture",
    body: <p>Each box is one call's frame with its own <code>n</code> <Ref page={66} q="Figure 5.1: Stack diagram." />. Four calls are alive at the same time, stacked on top of each other.</p>,
    summary: "Figure 5.1: one frame per call that has not returned yet, each with its own n.",
    anns: [
      { kind: "bracket", at: { page: 66, text: "countdown" }, through: "n 0", label: "4 frames" },
      { kind: "margin", at: { page: 66, text: "n 1" }, text: "One box per call that hasn't returned yet." },
    ],
    suggestions: ["Why are there four frames?"],
  },
  {
    page: 66, phrase: "The bottom of the stack, where n=0, is called the base case.",
    title: "Name it: the base case",
    body: <p>The call that doesn't recurse is the <b>base case</b> <Ref page={66} q="The bottom of the stack, where n=0, is called the base case" />. It's the bottom frame in the figure. Every recursive function needs one, and every call must move towards it.</p>,
    summary: "The call that does not recurse is the base case; every call must move towards it.",
    anns: [
      { kind: "arrow", from: { page: 66, text: "n 0" }, to: { page: 66, text: "The four countdown frames have different values for the parameter n. The bottom of the" }, label: "this frame" },
    ],
  },
  {
    page: 67, phrase: "review your function to confirm that there is a base case that does not make a recursive call",
    title: "When it goes wrong",
    body: <p>Without a reachable base case the calls never stop <Ref page={66} q="If a recursion never reaches a base case" />, and Python gives up at about 1000 frames with the error on the next page. The last paragraph is the checklist for that moment <Ref page={67} q="review your function to confirm" />.</p>,
    summary: "No reachable base case means infinite recursion; Python stops at about 1000 frames. Check the base case exists and is reached.",
    anns: [
      { kind: "arrow", from: { page: 66, text: "If a recursion never reaches a base case, it goes on making recursive calls forever, and the" }, to: { page: 67, text: "RuntimeError: Maximum recursion depth exceeded" }, label: "what you see" },
      { kind: "margin", at: { page: 67, text: "review your function to confirm that there is a base case that does not make a recursive call" }, text: "Your checklist when this happens." },
    ],
    suggestions: ["Quiz me on this section"],
  },
];
