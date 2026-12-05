import { shell } from "@/lib/host";
import { native } from "@/lib/nativeBridge";
import { useEffect, useState } from "react";
import { BookOpen, LogOut, Plus } from "lucide-react";
import { api, type Project } from "@/lib/api";
import { go } from "@/lib/router";
import { Button, Spinner } from "./ui";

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
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-2xl px-6 pb-24 pt-12">
        <div className="mb-8 flex items-center">
          <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
          <div className="flex-1" />
          <Button size="sm" onClick={async () => { await api.logout(); if (shell && native.available) native.send("auth_required", { logout: true }); else location.href = "/login"; }}><LogOut />Log out</Button>
        </div>
        {error && <p className="mb-4 text-[13px] text-red-600">{error}</p>}
        {!projects ? <Spinner /> : (
          <div className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-stone-200 bg-white">
            {projects.map((p) => (
              <button key={p.id} data-project={p.id} onClick={() => go({ name: "project", project: p.id })} className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-stone-50 [&_svg]:size-4 [&_svg]:text-stone-400">
                <BookOpen /><span className="font-medium">{p.title}</span><span className="ml-auto text-[12.5px] text-stone-400">{p.id}</span>
              </button>
            ))}
            {projects.length === 0 && !adding && <div className="px-4 py-4 text-[13.5px] text-stone-500">No projects yet. A project holds the books, notes and maps for one subject.</div>}
            {adding ? (
              <form onSubmit={create} className="flex items-center gap-2 px-3 py-2.5">
                <input autoFocus id="project-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Project title, e.g. Python from the start"
                  onKeyDown={(e) => { if (e.key === "Escape") setAdding(false); }}
                  className="h-9 flex-1 rounded-md border border-stone-200 px-3 text-[14px] focus:border-indigo-400 focus:outline-none" />
                <Button type="submit" variant="default" disabled={!title.trim()}>Create</Button>
              </form>
            ) : (
              <button id="new-project" onClick={() => setAdding(true)} className="flex w-full items-center gap-3 px-4 py-3 text-left text-stone-600 hover:bg-stone-50 [&_svg]:size-4"><Plus />New project</button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
