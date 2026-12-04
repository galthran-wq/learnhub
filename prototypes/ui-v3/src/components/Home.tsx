import { useEffect, useRef } from "react";
import { ChevronDown, FileText, Map as MapIcon, ListChecks, Brain, Upload, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { renderThumb, type Book } from "@/lib/pdf";
import type { Note } from "@/types";

type Props = { book: Book | null; lastPage: number; notes: Note[]; onOpenBook: () => void; onOpenNote: (id: string) => void; onOpenMap: (name: string) => void; onNewNote: () => void; onOpenMemory: () => void; onMock: () => void };

export function Home({ book, lastPage, notes, onOpenBook, onOpenNote, onOpenMap, onNewNote, onOpenMemory, onMock }: Props) {
  const thumb = useRef<HTMLDivElement>(null);
  useEffect(() => { if (book && thumb.current) renderThumb(book.doc, thumb.current, 168); }, [book]);
  const total = book?.sizes.length ?? 244;
  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-4xl px-8 pb-24 pt-10">
        <button className="mb-1 flex items-center gap-1.5 rounded-md text-2xl font-semibold tracking-tight hover:text-stone-600" onClick={onMock}>
          Python, from the start <ChevronDown className="size-5 text-stone-400" />
        </button>
        <p className="mb-8 text-[13px] text-stone-500">Last studied today · chapter 5</p>

        <Section title="Sources" action={<Button size="sm" variant="ghost" onClick={onMock}><Upload />Upload PDF</Button>}>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] items-start gap-6">
            <button className="group text-left" onClick={onOpenBook} data-open="book">
              <div className="aspect-[0.77] overflow-hidden rounded-md border border-stone-200 bg-white shadow-sm transition group-hover:shadow-md">
                <div ref={thumb} className="h-full w-full" />
              </div>
              <div className="mt-2.5 text-[13.5px] font-medium">Think Python</div>
              <div className="text-[12px] text-stone-500">p. {lastPage} of {total}</div>
              <div className="mt-1.5 h-1 rounded-full bg-stone-200"><div className="h-full rounded-full bg-indigo-500" style={{ width: `${(lastPage / total) * 100}%` }} /></div>
            </button>
            {[["Recursion lecture notes", "18 pages · not started"], ["Stack frames explained", "9 pages · p. 3"]].map(([t, m]) => (
              <button key={t} className="group text-left" onClick={onMock}>
                <div className="flex aspect-[0.77] items-center justify-center rounded-md border border-stone-200 bg-white text-stone-300 shadow-sm transition group-hover:shadow-md"><FileText className="size-8" strokeWidth={1.2} /></div>
                <div className="mt-2.5 text-[13.5px] font-medium">{t}</div>
                <div className="text-[12px] text-stone-500">{m}</div>
              </button>
            ))}
          </div>
        </Section>

        <Section title="Notes" action={<Button size="sm" variant="ghost" onClick={onNewNote}><Plus />New note</Button>}>
          <Rows>{notes.map(n => <Row key={n.id} icon={<FileText />} title={n.title} meta={n.meta} onClick={() => onOpenNote(n.id)} />)}</Rows>
        </Section>

        <Section title="Maps" action={<Button size="sm" variant="ghost" onClick={onMock}><Plus />New map</Button>}>
          <Rows>
            <Row icon={<MapIcon />} title="Book overview" meta="6 boxes · links into the book" onClick={() => onOpenMap("overview")} data-map="overview" />
            <Row icon={<MapIcon />} title="Chapter 5: Conditionals and recursion" meta="submap" onClick={() => onOpenMap("ch5")} />
          </Rows>
        </Section>

        <Section title="Lists">
          <Rows>
            <Row icon={<ListChecks />} title="Terms" meta="23 items · kept by the tutor" onClick={onMock} />
            <Row icon={<ListChecks />} title="Exercises to redo" meta="4 items" onClick={onMock} />
          </Rows>
        </Section>

        <Section title="Tutor">
          <Rows><Row icon={<Brain />} title="What the tutor knows about you" meta="MEMORY.md · updated today" onClick={onOpenMemory} /></Rows>
        </Section>
      </div>
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mb-9">
      <div className="mb-3 flex h-8 items-center"><h2 className="text-[12px] font-medium uppercase tracking-wide text-stone-500">{title}</h2><div className="flex-1" />{action}</div>
      {children}
    </section>
  );
}
const Rows = ({ children }: { children: React.ReactNode }) => <div className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-stone-200 bg-white">{children}</div>;
function Row({ icon, title, meta, onClick, ...rest }: { icon: React.ReactNode; title: string; meta: string; onClick: () => void; [k: string]: unknown }) {
  return (
    <button onClick={onClick} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-stone-50 [&_svg]:size-4 [&_svg]:text-stone-400" {...rest}>
      {icon}<span className="font-medium">{title}</span><span className="ml-auto truncate pl-4 text-[12.5px] text-stone-500">{meta}</span>
    </button>
  );
}
