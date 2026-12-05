// All projects (ui-v4): project cards, a dashed "New project" card, Settings and Log out.
import { useEffect, useState } from "react";
import { LogOut, Plus, Settings } from "lucide-react";
import { api, type Project } from "@/lib/api";
import { go } from "@/lib/router";
import { Button, Spinner } from "./ui";
import { logout, openSettings } from "./ProjectHome";

export function Projects() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.projects().then(setProjects).catch((e) => setError(String(e.message))); }, []);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      const p = await api.createProject(title.trim());
      go({ name: "project", project: p.id });
    } catch (err) { setError(String((err as Error).message)); }
  };

  return (
    <div className="h-full overflow-auto bg-[#fbfaf8]">
      <div className="mx-auto max-w-[900px] px-8 pb-24 pt-12 md:px-12">
        <div className="mb-8 flex items-center gap-2">
          <h1 className="font-serif text-title font-semibold text-stone-900">Projects</h1>
          <div className="flex-1" />
          <Button onClick={openSettings}><Settings />Settings</Button>
          <Button onClick={() => void logout()}><LogOut />Log out</Button>
        </div>
        {error && <p className="mb-4 text-ui text-red-700">{error}</p>}
        {!projects ? <Spinner /> : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4">
            {projects.map((p) => (
              <button key={p.id} data-project={p.id} onClick={() => go({ name: "project", project: p.id })}
                className="flex items-center gap-3.5 rounded-[14px] bg-white p-[18px] text-left shadow-[var(--sh-sm)] transition-shadow hover:shadow-[var(--sh)]">
                <span className="grid size-11 shrink-0 place-items-center rounded-[11px] bg-accent font-serif text-[18px] font-semibold text-white">{p.title.trim()[0]?.toUpperCase() ?? "?"}</span>
                <span className="min-w-0"><b className="block truncate text-body font-semibold text-stone-900">{p.title}</b></span>
              </button>
            ))}
            {adding ? (
              <form onSubmit={create} className="flex flex-col gap-2 rounded-[14px] bg-white p-[18px] shadow-[var(--sh-sm)]">
                <input autoFocus id="project-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Name, e.g. Python from the start"
                  onKeyDown={(e) => { if (e.key === "Escape") setAdding(false); }}
                  className="h-10 rounded-lg border border-stone-300 px-3 text-ui outline-none focus:border-accent" />
                <Button type="submit" variant="default" disabled={!title.trim()}>Create</Button>
              </form>
            ) : (
              <button id="new-project" onClick={() => setAdding(true)} className="flex items-center gap-3.5 rounded-[14px] border-[1.5px] border-dashed border-stone-300 p-[18px] text-left hover:border-accent">
                <span className="grid size-11 shrink-0 place-items-center rounded-[11px] bg-stone-200 text-stone-600"><Plus className="size-5" /></span>
                <span><b className="block text-body font-semibold text-stone-900">New project</b><small className="text-meta text-stone-500">A book, a language, a topic</small></span>
              </button>
            )}
          </div>
        )}
        {projects?.length === 0 && !adding && <p className="mt-4 text-ui text-stone-500">A project holds the books, notes and maps for one subject.</p>}
      </div>
    </div>
  );
}
