// Which host the app runs in. PC browser: the full app with the pdf.js reader. iPad: web panels inside the
// native shell (`?host=ipad`, contract §iPad bridge); the shell injects window.lhHost before any script.
declare global {
  interface Window { lhHost?: { host: string; device?: string; project?: string; noteInk?: boolean } }
}

const params = new URLSearchParams(location.search);
if (params.get("host") === "ipad") sessionStorage.setItem("lh.host", "ipad");

export const isIpad = window.lhHost?.host === "ipad" || sessionStorage.getItem("lh.host") === "ipad";

/** The shell draws note ink natively over this panel (contract §iPad bridge, `lhHost.noteInk`): a note is laid
 *  out as the whole document (720 px viewport, column at the origin, document scroll) so the shell's PencilKit
 *  layer can follow WebKit's own scroll view. */
export const noteInkHost = isIpad && window.lhHost?.noteInk === true;

/** Touch-first sizing (44 px targets): the iPad shell, or any coarse pointer (the iPad's full-screen web app). */
export const coarse = isIpad || matchMedia("(pointer: coarse)").matches;

function browserDevice() {
  // one name per tab, so the server routes client tools to the tab that sent the chat message
  let d = sessionStorage.getItem("lh.device");
  if (!d) { d = `web-${Math.random().toString(36).slice(2, 8)}`; sessionStorage.setItem("lh.device", d); }
  return d;
}

export const device: string = (isIpad && window.lhHost?.device) || (isIpad ? `ipad-panel-${Math.random().toString(36).slice(2, 8)}` : browserDevice());
export const deviceKind = isIpad ? "ipad-panel" : "browser";

/** Keep ?host=ipad on app links so a reload inside the shell stays in panel mode. */
export const withHost = (path: string) => (isIpad && !path.includes("host=ipad") ? path + (path.includes("?") ? "&" : "?") + "host=ipad" : path);
