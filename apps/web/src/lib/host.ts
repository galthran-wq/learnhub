// Which host the app runs in (contract 11 §iPad bridge). PC browser: the full app. iPad: the same full app, full
// screen in the native shell's WKWebView; the shell injects `window.lhHost` before any script and draws Pencil ink
// itself, natively, over the pages and notes (decision 0023).
declare global {
  interface Window { lhHost?: { host: string; device?: string; ink?: boolean; version?: number } }
}

/** Running inside the iPad app. */
export const shell = window.lhHost?.host === "ipad";

/** The shell draws ink over pages and notes (PencilKit): the web reports where they are and shows the tool strip,
 *  and doesn't show the ink PNGs itself. */
export const inkHost = shell && window.lhHost?.ink === true;

/** Touch-first sizing (44 px targets): the iPad shell, or any coarse pointer (the iPad's full-screen web app). */
export const coarse = shell || matchMedia("(pointer: coarse)").matches;

function browserDevice() {
  // one name per tab, so the server routes client tools to the tab that sent the chat message
  let d = sessionStorage.getItem("lh.device");
  if (!d) { d = `web-${Math.random().toString(36).slice(2, 8)}`; sessionStorage.setItem("lh.device", d); }
  return d;
}

export const device: string = (shell && window.lhHost?.device) || browserDevice();
/** `hello.kind`: the iPad app is one connection (not a `*-panel`), so client tools reach it. */
export const deviceKind = shell ? "ipad-web" : "browser";
