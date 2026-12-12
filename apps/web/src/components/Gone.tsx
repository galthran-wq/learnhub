// Not-found states (ui-v4): a book, note or map that isn't there (deleted, moved, a bad link), with a way back.
import { LayoutGrid, Search, X } from "lucide-react";
import { closeTab, HOME, selectTab, type Pane } from "@/lib/workspace";
import { togglePalette } from "./Switcher";
import { Button, NotFound } from "./ui";

const NOUN = { source: "book", note: "note", map: "map", notebook: "notebook", collection: "collection", home: "page" } as const;

export function Gone({ pane, name }: { pane: Pane; name?: string }) {
  const noun = NOUN[pane.view.kind];
  return (
    <NotFound title={`This ${noun} isn't here`}
      body={<>{name ? <>“{name}” </> : null}may have been deleted, moved or renamed.</>}
      actions={<>
        <Button variant="outline" data-gone-home onClick={() => selectTab(HOME)}><LayoutGrid />Go to Home</Button>
        <Button variant="outline" onClick={() => togglePalette()}><Search />Search</Button>
        {pane.id !== HOME && <Button variant="ghost" data-gone-close onClick={() => closeTab(pane.id)}><X />Close tab</Button>}
      </>} />
  );
}
