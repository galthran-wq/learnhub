// A collection (M8, contract §Collections): collections/<name>.jsonl, one item per line, with search; each item
// links to where it was first seen.
import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { useRecords } from "@/lib/data";
import { openTarget } from "@/lib/open";
import { useProject } from "@/lib/project";
import { trunc } from "@/lib/utils";
import { Empty, Spinner } from "./ui";

interface Item { id: string; term: string; translation?: string; gloss?: string; example?: string; tags?: string[]; first_seen?: { source: string; page: number; quote?: string }; added?: string; author?: string }

export function CollectionView({ project, name, paneId }: { project: string; name: string; paneId?: string }) {
  const d = useProject();
  const { records } = useRecords<Item>(project, `collections/${name}.jsonl`);
  const [q, setQ] = useState("");
  const list = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return (records ?? []).filter((r) => !ql || [r.term, r.translation, r.gloss, r.example, ...(r.tags ?? [])].some((x) => x?.toLowerCase().includes(ql)))
      .sort((a, b) => a.term.localeCompare(b.term));
  }, [records, q]);
  if (!records) return <Empty><Spinner /></Empty>;
  return (
    <div className="h-full overflow-auto" data-collection-view={name}>
      <div className="mx-auto max-w-3xl px-6 pb-24 pt-6">
        <div className="mb-4 flex items-center gap-3">
          <label className="flex h-9 flex-1 items-center gap-2 rounded-lg border border-stone-200 bg-white px-3 focus-within:border-indigo-400">
            <Search className="size-4 text-stone-400" />
            <input id="collection-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${records.length} items`} className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none" />
          </label>
        </div>
        {list.length === 0 ? <p className="px-1 text-[13.5px] text-stone-500">{q ? "Nothing matches." : "This collection is empty."}</p> : (
          <div className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-stone-200 bg-white">
            {list.map((it) => {
              const src = it.first_seen ? d.sources?.find((s) => s.id === it.first_seen!.source) : undefined;
              return (
                <div key={it.id} data-item={it.id} className="flex items-start gap-4 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="text-[15px] font-semibold text-stone-900">{it.term}</span>
                      {it.translation && <span className="text-[14px] text-stone-700">{it.translation}</span>}
                    </div>
                    {it.gloss && <div className="mt-0.5 text-[13px] text-stone-600">{it.gloss}</div>}
                    {it.example && <div className="mt-1 font-serif text-[13px] italic text-stone-500">{it.example}</div>}
                    {it.tags?.length ? <div className="mt-1.5 flex flex-wrap gap-1">{it.tags.map((t) => <span key={t} className="rounded bg-stone-100 px-1.5 py-0.5 text-[11.5px] text-stone-600">{t}</span>)}</div> : null}
                  </div>
                  {it.first_seen && (
                    <button data-first-seen={it.id} onClick={() => openTarget({ kind: "source", source: it.first_seen!.source, page: it.first_seen!.page, quote: it.first_seen!.quote }, paneId)}
                      title={it.first_seen.quote} className="shrink-0 rounded-md bg-indigo-50 px-2 py-1 text-left text-[12px] font-medium text-indigo-700 hover:bg-indigo-100">
                      p. {it.first_seen.page}{src ? <span className="block max-w-[140px] truncate text-[11px] font-normal text-indigo-500">{trunc(src.title, 30)}</span> : null}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
