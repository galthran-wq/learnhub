// Test probe (Playwright and the iPad UI tests): counts animation frames in which a page on screen has no painted
// bitmap (no canvas yet, or an empty one). The reader must never show a blank page, while zooming least of all.
type Viewer = HTMLElement & { lhLayout?: () => { n: number; rect: number[] }[] };
interface Blank { t: number; pages: number[] }

function blankPages(): { onScreen: number; blank: number[] } {
  let onScreen = 0;
  const blank: number[] = [];
  for (const el of document.querySelectorAll<Viewer>("[data-viewer]")) {
    if (!el.lhLayout || !el.isConnected || !el.clientWidth) continue;
    const v = el.getBoundingClientRect();
    const l = v.left + el.clientLeft, t = v.top + el.clientTop, r = l + el.clientWidth, b = t + el.clientHeight;
    for (const { n, rect: [x, y, w, h] } of el.lhLayout()) {
      const iw = Math.min(r, x + w) - Math.max(l, x), ih = Math.min(b, y + h) - Math.max(t, y);
      if (iw < 4 || ih < 4) continue;
      onScreen++;
      const c = el.querySelector<HTMLCanvasElement>(`.page[data-page="${n}"] > canvas.page-canvas`);
      if (!c || !c.width || !c.height) blank.push(n);
    }
  }
  return { onScreen, blank };
}

let run: { frames: number; blankFrames: number; maxOnScreen: number; samples: Blank[]; raf: number; t0: number } | null = null;
function frame() {
  if (!run) return;
  const r = blankPages();
  run.frames++;
  run.maxOnScreen = Math.max(run.maxOnScreen, r.onScreen);
  if (r.blank.length) {
    run.blankFrames++;
    if (run.samples.length < 20) run.samples.push({ t: Math.round(performance.now() - run.t0), pages: r.blank });
  }
  run.raf = requestAnimationFrame(frame);
}

declare global { interface Window { lhProbe?: unknown } }
window.lhProbe = {
  blankPages,
  start() {
    if (run) cancelAnimationFrame(run.raf);
    run = { frames: 0, blankFrames: 0, maxOnScreen: 0, samples: [], raf: 0, t0: performance.now() };
    run.raf = requestAnimationFrame(frame);
    return true;
  },
  stop() {
    if (!run) return null;
    cancelAnimationFrame(run.raf);
    const { frames, blankFrames, maxOnScreen, samples } = run;
    run = null;
    return { frames, blankFrames, maxOnScreen, samples };
  },
};
export {};
