// ⌘K commands for the book guide and the study plan (decision 0024): "Rebuild book guide" (one child per book) and
// "Plan this book" (sends /plan: the intake and plan skill).
import { useEffect } from "react";
import { api, type SourceInfo } from "./api";
import { registerCommands } from "./commands";
import { send, setChatOpen } from "./chat";
import { toast } from "./toast";

export function useStudyCommands(project: string, sources: SourceInfo[] | null) {
  useEffect(() => {
    const ready = (sources ?? []).filter((s) => s.status === "ready");
    return registerCommands([
      {
        id: "guide.rebuild", group: "Tutor", title: "Rebuild book guide", keywords: "review book guide chapters notes tutor",
        when: () => ready.length > 0,
        children: () => ready.map((s) => ({
          id: `guide.rebuild.${s.id}`, group: "Books", title: s.title,
          hint: s.guide?.status === "done" ? `last: $${(s.guide.cost ?? 0).toFixed(2)}` : s.guide?.status ?? undefined,
          run: async () => {
            try { await api.buildGuide(project, s.id, true); toast(`The tutor is reviewing ${s.title}`); }
            catch (e) { toast(`Could not start the review: ${(e as Error).message}`); }
          },
        })),
      },
      {
        id: "tutor.plan", group: "Tutor", title: "Plan this book", keywords: "intake goals study plan",
        slash: { name: "plan", args: "[what to change]", run: (arg) => send(arg ? `/plan ${arg}` : "/plan") },
        run: () => { setChatOpen(true); void send("/plan"); },
      },
    ]);
  }, [project, sources]);
}
