import * as Popover from "@radix-ui/react-popover";
import { CircleHelp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";

const TRY: [string, string][] = [
  ["Notes in the book", "Open Think Python (it opens at chapter 5). Select a sentence and choose New note, or click in the page margin and choose New note here. The note is anchored there and shows as a card in the margin; click the card to open it."],
  ["Comments", "Select text, Highlight, type a short comment, Enter saves. Expand into note turns the quote and the comment into a full note anchored to the passage."],
  ["Folders", "Notes live in folders on Home and in the switcher (⌘K). New folder, and the … menu on a note moves it. New note on Home makes a note that isn't anchored."],
  ["Inside a note", "Type / for blocks (math, images, code). The Pencil writes anywhere on the note; with a mouse hold Alt and drag. The lasso moves ink. Book chips like p. 66 open the passage."],
  ["Walkthrough", "Open the conversation (⌘J) and tap “Walk me through this section”, or type it. The book scrolls to each passage and highlights it; the tutor draws arrows, braces and margin notes that refer to the text. Back and Next are in the tutor's message (or the arrow keys)."],
  ["Asking", "Select text and choose Ask tutor; select more and Add to question to ask about several passages at once. p. 66 chips in the tutor's answers scroll the book to the passage."],
  ["Chats", "New chat starts a fresh conversation; the clock button lists earlier chats with their dates."],
  ["Maps", "Home → Maps. Boxes with a link icon open a passage: the book takes over the screen and a Back to the map pill brings you back to the same spot."],
];

export function Help() {
  return (
    <Popover.Root>
      <Tip label="What to try"><Popover.Trigger asChild><Button size="icon-sm" aria-label="What to try" id="help-btn"><CircleHelp /></Button></Popover.Trigger></Tip>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} id="help" className="card-in z-50 max-h-[80vh] w-[400px] overflow-auto rounded-xl border border-stone-200 bg-white p-4 text-[13px] leading-relaxed shadow-[0_12px_40px_rgba(0,0,0,0.12)]">
          <div className="mb-1 font-semibold">What to try</div>
          <p className="mb-3 text-[12.5px] text-stone-500">A clickable sketch. The tutor is scripted and nothing is saved.</p>
          <ol className="space-y-2.5">
            {TRY.map(([t, d], i) => <li key={t} className="flex gap-2.5"><span className="w-4 shrink-0 text-right tabular-nums text-stone-400">{i + 1}.</span><span><b className="font-medium">{t}.</b> <span className="text-stone-600">{d}</span></span></li>)}
          </ol>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
