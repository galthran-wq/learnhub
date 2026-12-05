// Opening links (spec 12): the target file's tab if one is open, else a new tab after the one the link was in.
// A link clicked in one side of a split shows its tab in the other side (unless it is on screen already); from the
// chat, books go to the side showing a book. Replacing what a side showed leaves a back pill to it.
// iPad panels never navigate themselves for lh:// links: the shell opens them (contract §iPad bridge).
import { isIpad } from "./host";
import { lhFor, parseLh, type LhTarget } from "./lhlink";
import { native } from "./nativeBridge";
import { findTab, HOME, openInTab, shownTabs, tabById, viewFor, ws, type BackEntry } from "./workspace";

/** Open a target. `from` = the tab id the link was clicked in (undefined: the chat panel or elsewhere). */
export function openTarget(t: LhTarget, from?: string) {
  if (isIpad) { native.send("open", { url: lhFor(t) }); return; }
  const l = ws.get().layout;
  const view = viewFor(t);
  const existing = findTab(view, l);
  const onScreen = existing ? l.sides.indexOf(existing.id) : -1;
  const fromSide = from ? l.sides.indexOf(from) : -1;
  let side: number;
  if (onScreen >= 0) side = onScreen;
  else if (fromSide >= 0) side = l.sides.length === 2 ? 1 - fromSide : fromSide;
  else {
    const shown = shownTabs(l);
    let i = view.kind === "source" ? shown.findIndex((p) => p.view.kind === "source") : -1;
    if (i < 0 && shown.length === 2 && view.kind !== "source") i = shown.findIndex((p) => p.view.kind !== "source");
    side = i >= 0 ? i : l.focus;
  }
  const replaced = tabById(l, l.sides[side]);
  const back: BackEntry[] = replaced && replaced.id !== existing?.id && replaced.id !== HOME ? [{ tab: replaced.id, view: replaced.view, label: "", sticky: true }] : [];
  openInTab(view, { side, back, after: fromSide >= 0 ? from : replaced?.id });
}

export function openUrl(url: string, from?: string) {
  const t = parseLh(url);
  if (t) openTarget(t, from);
  else if (/^https?:\/\//.test(url)) window.open(url, "_blank", "noopener");
}
