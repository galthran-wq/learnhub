// Opening links. PC: a link from a pane opens in the other pane when two are open, otherwise in place with a
// back pill. iPad panels never navigate themselves for lh:// links: the shell opens them (contract §iPad bridge).
import { isIpad } from "./host";
import { lhFor, parseLh, type LhTarget } from "./lhlink";
import { native } from "./nativeBridge";
import { readers, sameView, showIn, viewFor, ws, type View } from "./workspace";

function backEntry(i: number) {
  const p = ws.get().layout.panes[i];
  if (p.view.kind === "source") {
    const r = [...readers.values()].find((x) => x.paneId === p.id);
    const pos = r?.position?.() ?? null;
    const page = pos?.page ?? r?.currentPage() ?? p.view.page ?? 1;
    return { label: "", sticky: true, view: { kind: "source", source: p.view.source, page } as View, scroll: { page, y: pos?.y ?? 0 } };
  }
  return { label: "", sticky: true };
}

/** Open a target. `from` = the pane id the link was clicked in (undefined: the chat panel or elsewhere). */
export function openTarget(t: LhTarget, from?: string) {
  if (isIpad) { native.send("open", { url: lhFor(t) }); return; }
  const { panes, active } = ws.get().layout;
  const view = viewFor(t);
  const fromIdx = from ? panes.findIndex((p) => p.id === from) : -1;
  if (fromIdx >= 0) {
    if (panes.length === 2) {
      const other = 1 - fromIdx;
      const same = sameView(panes[other].view, view);
      showIn(other, view, same ? undefined : backEntry(other));
    } else {
      showIn(fromIdx, view, sameView(panes[fromIdx].view, view) ? undefined : backEntry(fromIdx));
    }
    return;
  }
  // from the chat: a pane that already shows it, else (for books) a pane showing any book, else the active pane
  let i = panes.findIndex((p) => sameView(p.view, view));
  if (i < 0 && view.kind === "source") i = panes.findIndex((p) => p.view.kind === "source");
  if (i < 0 && panes.length === 2 && view.kind !== "source") i = panes.findIndex((p) => p.view.kind !== "source");
  if (i < 0) i = active;
  showIn(i, view, sameView(panes[i].view, view) ? undefined : backEntry(i));
}

export function openUrl(url: string, from?: string) {
  const t = parseLh(url);
  if (t) openTarget(t, from);
  else if (/^https?:\/\//.test(url)) window.open(url, "_blank", "noopener");
}
