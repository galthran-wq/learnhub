// The tutor composer's slash menu: "/" at the start of the message lists the commands that have `slash` in the ⌘K
// registry (lib/commands.ts), so each is defined once. It filters as you type; ↑↓ move, Enter runs, Tab completes,
// Esc closes. A command with children (`/model`) shows them as sub-options once its name is complete; one with
// arguments (`/compact [instructions]`) takes the rest of the line when the message is sent. An unknown "/word"
// is sent as an ordinary message (the tutor's skills, e.g. "/quiz").
import { useEffect, useMemo, useState } from "react";
import { Check, CornerDownLeft } from "lucide-react";
import { commands, slashCommands, type Command } from "@/lib/commands";
import { coarse } from "@/lib/host";
import { useStore } from "@/lib/store";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

interface Item { key: string; label: string; hint?: string; args?: string; cmd: Command; child?: Command }

const parse = (text: string) => /^\/([\w-]*)(?:(\s+)([\s\S]*))?$/.exec(text);
const optionalArgs = (c: Command) => !c.slash?.args || c.slash.args.startsWith("[");
const matches = (c: Command, q: string) => `${c.title} ${c.hint ?? ""} ${c.keywords ?? ""}`.toLowerCase().includes(q.toLowerCase());

/** Run the message as a slash command if it is one (`/compact keep the exercise`, `/model kimi`). False: send it. */
export async function runSlash(text: string, setText: (t: string) => void): Promise<boolean> {
  const m = parse(text.trim());
  const c = m && slashCommands(commands.get()).find((x) => x.slash!.name === m[1]);
  if (!m || !c) return false;
  const arg = (m[3] ?? "").trim();
  if (c.slash!.run) { setText(""); await c.slash!.run(arg); return true; }
  if (c.children) {
    if (!arg) { setText(`/${c.slash!.name} `); return true; }
    const kids = (await c.children()).filter((k) => !k.when || k.when());
    const pick = kids.find((k) => k.title.toLowerCase() === arg.toLowerCase() || k.hint === arg) ?? kids.find((k) => matches(k, arg));
    if (!pick) { toast(`Nothing matches “${arg}” for /${c.slash!.name}.`); return true; }
    setText("");
    await pick.run?.();
    return true;
  }
  setText("");
  await c.run?.();
  return true;
}

/** The menu's state for the composer text; `onKey` handles ↑↓ Enter Tab Esc while it is open. */
export function useSlashMenu(text: string, setText: (t: string) => void) {
  const all = useStore(commands);
  const [idx, setIdx] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [kids, setKids] = useState<{ id: string; items: Command[] } | null>(null);
  const m = parse(text);
  const cmds = useMemo(() => slashCommands(all), [all, text]); // eslint-disable-line react-hooks/exhaustive-deps
  const parent = m && m[2] ? cmds.find((c) => c.slash!.name === m[1] && c.children && !c.slash!.run) : undefined;
  useEffect(() => {
    if (!parent) { setKids(null); return; }
    let live = true;
    void Promise.resolve(parent.children!()).then((items) => { if (live) setKids({ id: parent.id, items }); });
    return () => { live = false; };
  }, [parent?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const items: Item[] = useMemo(() => {
    if (!m) return [];
    if (parent) {
      const q = (m[3] ?? "").trim();
      return (kids?.id === parent.id ? kids.items : []).filter((k) => (!k.when || k.when()) && (!q || matches(k, q)))
        .map((k) => ({ key: k.id, label: k.title, hint: k.hint, cmd: parent, child: k }));
    }
    if (m[2]) return [];
    const q = m[1].toLowerCase();
    const named = cmds.filter((c) => c.slash!.name.startsWith(q));
    const rest = q ? cmds.filter((c) => !named.includes(c) && (c.slash!.name.includes(q) || matches(c, q))) : [];
    return [...named, ...rest].map((c) => ({ key: c.id, label: `/${c.slash!.name}`, args: c.slash!.args, hint: c.title, cmd: c }));
  }, [text, cmds, kids]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setIdx(0); }, [items.length, m?.[1], !!parent]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (dismissed !== null && text !== dismissed) setDismissed(null); }, [text, dismissed]);
  const open = items.length > 0 && dismissed !== text;
  // a complete command that takes arguments: a quiet hint of what Enter will do
  const typed = !open && m && m[2] ? cmds.find((c) => c.slash!.name === m[1] && c.slash!.run) : undefined;

  const complete = (it: Item) => setText(`/${it.cmd.slash!.name} `);
  const pick = async (it: Item) => {
    if (it.child) { setText(""); await it.child.run?.(); return; }
    if (it.cmd.children && !it.cmd.slash!.run) { complete(it); return; }
    if (!optionalArgs(it.cmd)) { complete(it); return; }
    setText("");
    if (it.cmd.slash!.run) await it.cmd.slash!.run("");
    else await it.cmd.run?.();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!open) return false;
    const n = items.length;
    if (e.key === "ArrowDown") setIdx((i) => (i + 1) % n);
    else if (e.key === "ArrowUp") setIdx((i) => (i - 1 + n) % n);
    else if (e.key === "Enter" && !e.shiftKey) void pick(items[Math.min(idx, n - 1)]);
    else if (e.key === "Tab" && !items[idx]?.child) complete(items[Math.min(idx, n - 1)]);
    else if (e.key === "Escape") setDismissed(text);
    else return false;
    e.preventDefault();
    return true;
  };
  return { open, items, idx: Math.min(idx, Math.max(0, items.length - 1)), setIdx, pick, onKey, typed, sub: !!parent };
}

export function SlashMenu({ menu }: { menu: ReturnType<typeof useSlashMenu> }) {
  if (menu.typed) {
    const c = menu.typed;
    return (
      <div data-slash-hint className="pointer-events-none absolute inset-x-2.5 bottom-full mb-1 flex items-center gap-1.5 truncate px-1 text-meta text-stone-500">
        <span className="font-medium text-accent-strong">/{c.slash!.name}</span>{c.title}<CornerDownLeft className="ml-auto size-3 shrink-0" aria-label="Enter to run" />
      </div>
    );
  }
  if (!menu.open) return null;
  return (
    <div id="chat-slash-menu" role="listbox" aria-label={menu.sub ? "Options" : "Commands"}
      className="card-in absolute inset-x-2.5 bottom-full z-30 mb-1 max-h-72 overflow-auto rounded-xl border border-stone-200 bg-white p-1 shadow-[0_12px_40px_rgba(0,0,0,0.12)]">
      {menu.items.map((it, i) => (
        <button key={it.key} type="button" role="option" aria-selected={i === menu.idx} data-slash-cmd={it.child ? undefined : it.cmd.slash!.name} data-slash-option={it.child?.id}
          onMouseDown={(e) => e.preventDefault()} onClick={() => void menu.pick(it)} onMouseMove={() => i !== menu.idx && menu.setIdx(i)}
          className={cn("flex w-full items-center gap-2 rounded-lg px-2.5 text-left text-ui", coarse ? "min-h-11" : "min-h-8 py-1", i === menu.idx ? "bg-accent-soft" : "hover:bg-stone-50")}>
          {it.child ? (
            <>
              <span className={cn("min-w-0 flex-1 truncate", i === menu.idx ? "text-accent-strong" : "text-stone-800")}>{it.label}</span>
              {it.hint && <span className="max-w-[45%] shrink-0 truncate text-meta text-stone-500">{it.hint}</span>}
              {it.child.checked && <Check className="size-3.5 shrink-0 text-accent" aria-label="Current" />}
            </>
          ) : (
            <>
              <span className={cn("shrink-0 font-medium", i === menu.idx ? "text-accent-strong" : "text-stone-900")}>{it.label}</span>
              {it.args && <span className="shrink-0 text-meta text-stone-400">{it.args}</span>}
              <span className="min-w-0 flex-1 truncate text-right text-meta text-stone-500">{it.hint}</span>
            </>
          )}
        </button>
      ))}
    </div>
  );
}
