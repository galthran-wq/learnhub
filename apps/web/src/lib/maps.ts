export const mapTitleFromPath = (path: string) =>
  path.split("/").pop()!.replace(/\.excalidraw$/, "").replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** Breadcrumb for a map path: maps/ch5/rec.excalidraw → parents that exist as maps (maps/ch5.excalidraw) + itself. */
export function mapCrumbs(path: string, all: string[]) {
  const parts = path.replace(/^maps\//, "").replace(/\.excalidraw$/, "").split("/");
  const out: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    const p = `maps/${parts.slice(0, i).join("/")}.excalidraw`;
    if (all.includes(p)) out.push(p);
  }
  out.push(path);
  return out;
}

/** An empty normalized map (same header as the serializer in map/mapFile.ts, which pulls in Excalidraw). */
export const newMapText = (title: string) =>
  `{"appState":{"viewBackgroundColor":"#ffffff"},"lh":{"title":${JSON.stringify(title)},"v":1},"source":"learnhub","type":"excalidraw","version":2,\n "elements": [\n\n ]}\n`;
