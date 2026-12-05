// Note folders (plain directories under notes/): the "Move to" menu.
import type { ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, Folder as FolderIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { popoverCls } from "../ui";

export const folderOf = (path: string) => path.split("/").slice(1, -1).join("/");
export const folderLabel = (f: string) => f ? f.split("/").join(" / ") : "No folder";

/** "Move to" menu: every folder, indented, plus the top level. */
export function MoveMenu({ folders, current, onMove, trigger, align = "end" }: { folders: string[]; current: string; onMove: (folder: string) => void; trigger: ReactNode; align?: "start" | "end" }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align={align} sideOffset={4} onClick={(e) => e.stopPropagation()} className={cn(popoverCls, "w-60")} id="move-menu">
          <div className="px-2.5 pb-1 pt-1 text-meta font-medium uppercase tracking-wide text-stone-500">Move to</div>
          {["", ...folders].map((f) => (
            <Popover.Close asChild key={f || "root"}>
              <button data-move-to={f || "No folder"} onClick={() => onMove(f)} style={{ paddingLeft: 10 + (f ? f.split("/").length - 1 : 0) * 16 }}
                className="flex w-full items-center gap-2 rounded-lg py-1.5 pr-2.5 text-left text-ui hover:bg-stone-100 [&_svg]:size-3.5 [&_svg]:text-stone-400">
                <FolderIcon /><span className="flex-1 truncate">{f ? f.split("/").pop() : "No folder"}</span>{current === f && <Check className="!text-accent" />}
              </button>
            </Popover.Close>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
