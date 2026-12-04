import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export function SimpleSelect({ value, onChange, options, className }: { value: string; onChange: (v: string) => void; options: { value: string; label: string; hint?: string }[]; className?: string }) {
  return (
    <SelectPrimitive.Root value={value} onValueChange={onChange}>
      <SelectPrimitive.Trigger className={cn("inline-flex h-7 items-center gap-1 rounded-md border border-stone-200 bg-white px-2 text-[13px] text-stone-700 hover:bg-stone-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40", className)}>
        <SelectPrimitive.Value />
        <SelectPrimitive.Icon><ChevronDown className="size-3.5 text-stone-400" /></SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content position="popper" sideOffset={4} className="z-50 min-w-[220px] overflow-hidden rounded-lg border border-stone-200 bg-white p-1 shadow-lg">
          <SelectPrimitive.Viewport>
            {options.map(o => (
              <SelectPrimitive.Item key={o.value} value={o.value} className="relative flex cursor-pointer select-none flex-col rounded-md py-1.5 pl-7 pr-2 text-[13px] outline-none data-[highlighted]:bg-stone-100">
                <SelectPrimitive.ItemIndicator className="absolute left-2 top-2"><Check className="size-3.5" /></SelectPrimitive.ItemIndicator>
                <SelectPrimitive.ItemText>{o.label}</SelectPrimitive.ItemText>
                {o.hint && <span className="text-xs text-stone-500">{o.hint}</span>}
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
