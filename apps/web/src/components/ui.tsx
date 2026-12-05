import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import * as Popover from "@radix-ui/react-popover";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { cva, type VariantProps } from "class-variance-authority";
import { Check } from "lucide-react";
import { coarse } from "@/lib/host";
import { keyLabel } from "@/lib/commands";
import { createStore, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

// ui-v4 primitives. Touch sizing (44 pt) comes from `(pointer: coarse)`, not from the host: the iPad shows this app
// full screen. One focus style: the accent outline.
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-ui font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-stone-900 text-white hover:bg-stone-800",
        accent: "bg-accent text-white hover:bg-accent-strong",
        outline: "bg-white text-stone-700 shadow-[inset_0_0_0_1px_var(--color-stone-300)] hover:bg-stone-50",
        ghost: "text-stone-600 hover:bg-stone-900/5 hover:text-stone-900",
        link: "text-accent hover:underline underline-offset-2 px-0",
        subtle: "bg-stone-100 text-stone-900 hover:bg-stone-200",
        on: "bg-accent-soft text-accent",
        danger: "bg-white text-red-700 shadow-[inset_0_0_0_1px_var(--color-stone-300)] hover:bg-red-50",
      },
      size: { default: "h-8 px-3", sm: "h-7 px-2", icon: "size-8", "icon-sm": "size-7" },
    },
    defaultVariants: { variant: "ghost", size: "default" },
  },
);

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> { asChild?: boolean }
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, asChild = false, ...props }, ref) => {
  const Comp = asChild ? Slot : "button";
  const touch = coarse ? (size === "icon-sm" || size === "icon" ? "size-11" : "h-11 px-3.5") : "";
  return <Comp className={cn(buttonVariants({ variant, size }), touch, className)} ref={ref} {...props} />;
});
Button.displayName = "Button";

export const TooltipProvider = TooltipPrimitive.Provider;
/** A tooltip with an optional hotkey (portable form, "Mod+K"). None on touch: a tap would leave it up. */
export function Tip({ label, keys, children, side = "bottom" }: { label: string; keys?: string; children: React.ReactNode; side?: "top" | "bottom" | "left" | "right" }) {
  if (coarse) return <>{children}</>;
  return (
    <TooltipPrimitive.Root delayDuration={400}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content side={side} sideOffset={6} className="z-[90] flex items-center gap-2 rounded-md bg-stone-900 px-2 py-1 text-meta text-white shadow-md">
          {label}{keys && <span className="text-stone-300">{keyLabel(keys)}</span>}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <span className={cn("inline-block size-3.5 animate-spin rounded-full border-2 border-stone-300 border-t-stone-600", className)} aria-hidden />;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full items-center justify-center p-6 text-center text-ui text-stone-500">{children}</div>;
}

/** A not-found state with a way back (project, note, book, map). */
export function NotFound({ title, body, actions }: { title: string; body?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div data-not-found className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <h2 className="font-serif text-section font-semibold text-stone-900">{title}</h2>
      {body && <p className="max-w-sm text-ui text-stone-500">{body}</p>}
      {actions && <div className="mt-2 flex flex-wrap justify-center gap-2">{actions}</div>}
    </div>
  );
}

export const popoverCls = "card-in z-50 rounded-xl bg-white p-1.5 shadow-[var(--sh-lg)]";

// ------------------------------------------------------------------------------------------------ menus
export type MenuItem =
  | "-"
  | { heading: string }
  | { custom: React.ReactNode }
  | { label: string; sub?: string; icon?: React.ReactNode; keys?: string; hint?: string; danger?: boolean; checked?: boolean; disabled?: boolean; id?: string; onSelect: () => void };

/** The items of a menu (inside a Popover.Content or any container); `close` runs after a choice. */
export function MenuItems({ items, close }: { items: MenuItem[]; close?: () => void }) {
  return (
    <>
      {items.map((it, i) => {
        if (it === "-") return <div key={i} className="mx-1 my-1.5 h-px bg-stone-200" />;
        if ("heading" in it) return <div key={i} className="px-2 pb-1 pt-2 text-meta font-medium text-stone-500">{it.heading}</div>;
        if ("custom" in it) return <div key={i} className="px-1.5 py-1">{it.custom}</div>;
        return (
          <button key={i} role="menuitem" data-menu={it.id} disabled={it.disabled} onClick={() => { close?.(); it.onSelect(); }}
            className={cn("flex w-full items-center gap-2.5 rounded-lg px-2 text-left text-ui outline-none hover:bg-stone-900/5 focus-visible:bg-stone-900/5 disabled:opacity-40",
              coarse ? "min-h-11 py-2" : "min-h-8 py-1.5", it.danger ? "text-red-700" : "text-stone-900")}>
            {it.icon !== undefined && <span className={cn("flex w-4 shrink-0 justify-center [&_svg]:size-4", it.danger ? "text-red-700" : "text-stone-600")}>{it.icon}</span>}
            <span className="flex min-w-0 flex-1 flex-col"><span className="truncate">{it.label}</span>{it.sub && <span className="truncate text-meta text-stone-500">{it.sub}</span>}</span>
            {it.checked && <Check className="size-4 shrink-0 text-accent" />}
            {(it.keys || it.hint) && <span className="shrink-0 text-meta text-stone-500">{it.keys ? keyLabel(it.keys) : it.hint}</span>}
          </button>
        );
      })}
    </>
  );
}

/** A popover menu on a trigger element. */
export function Menu({ trigger, items, align = "start", width = 240, label, side = "bottom" }: { trigger: React.ReactNode; items: MenuItem[] | (() => MenuItem[]); align?: "start" | "center" | "end"; width?: number; label?: string; side?: "top" | "bottom" }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content role="menu" aria-label={label} align={align} side={side} sideOffset={6} collisionPadding={8} className={cn(popoverCls, "max-h-[min(70vh,560px)] overflow-y-auto")} style={{ width }}
          onClick={(e) => e.stopPropagation()}>
          {open && <MenuItems items={typeof items === "function" ? items() : items} close={() => setOpen(false)} />}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// ------------------------------------------------------------------------------------------------ dialogs
type DialogReq =
  | { kind: "prompt"; title: string; value?: string; placeholder?: string; ok?: string; resolve: (v: string | null) => void }
  | { kind: "confirm"; title: string; body?: string; ok?: string; danger?: boolean; resolve: (v: string | null) => void };
const dialogStore = createStore<DialogReq | null>(null);
/** Ask for a line of text (rename, new map). Resolves to the trimmed text, or null when cancelled. */
export function prompt(o: { title: string; value?: string; placeholder?: string; ok?: string }) {
  return new Promise<string | null>((resolve) => dialogStore.set({ kind: "prompt", ...o, resolve }));
}
export function confirm(o: { title: string; body?: string; ok?: string; danger?: boolean }) {
  return new Promise<boolean>((resolve) => dialogStore.set({ kind: "confirm", ...o, resolve: (v) => resolve(v !== null) }));
}
export function Dialogs() {
  const d = useStore(dialogStore);
  const [v, setV] = React.useState("");
  React.useEffect(() => { if (d?.kind === "prompt") setV(d.value ?? ""); }, [d]);
  if (!d) return null;
  const done = (val: string | null) => { dialogStore.set(null); d.resolve(val); };
  const ok = () => { if (d.kind === "prompt") { const t = v.trim(); if (t) done(t); } else done("ok"); };
  return (
    <div role="dialog" aria-modal aria-label={d.title} className="fixed inset-0 z-[95] grid place-items-start justify-center bg-stone-900/30 pt-[18vh]" onPointerDown={(e) => { if (e.target === e.currentTarget) done(null); }}>
      <form className="card-in w-[min(420px,92vw)] rounded-2xl bg-white p-5 shadow-[var(--sh-lg)]" onSubmit={(e) => { e.preventDefault(); ok(); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); done(null); } }}>
        <h3 className="mb-3 text-body font-semibold text-stone-900">{d.title}</h3>
        {d.kind === "prompt"
          ? <input autoFocus data-dialog-input value={v} placeholder={d.placeholder} onChange={(e) => setV(e.target.value)} onFocus={(e) => e.target.select()}
              className="h-10 w-full rounded-lg border border-stone-300 px-3 text-ui outline-none focus:border-accent focus:ring-3 focus:ring-accent-soft" />
          : d.body && <p className="text-ui text-stone-600">{d.body}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => done(null)}>Cancel</Button>
          <Button type="submit" data-dialog-ok autoFocus={d.kind === "confirm"} variant={d.kind === "confirm" && d.danger ? "danger" : "default"}>{d.ok ?? (d.kind === "prompt" ? "Save" : "OK")}</Button>
        </div>
      </form>
    </div>
  );
}
