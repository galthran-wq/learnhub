// The map tree: top-level maps with nested submaps. Content lives in MapView.
export type MapNode = { name: string; title: string; boxes: number; children: MapNode[] };

export const MAP_TREE: MapNode[] = [
  {
    name: "overview", title: "Book overview", boxes: 6, children: [
      { name: "ch5", title: "Chapter 5: Conditionals and recursion", boxes: 5, children: [
        { name: "ch5-rec", title: "Recursion", boxes: 6, children: [] },
      ] },
      { name: "ch6", title: "Chapter 6: Fruitful functions", boxes: 5, children: [] },
    ],
  },
];

export function flatMaps(nodes = MAP_TREE, depth = 0): (MapNode & { depth: number })[] {
  return nodes.flatMap(n => [{ ...n, depth }, ...flatMaps(n.children, depth + 1)]);
}
export function mapPath(name: string, nodes = MAP_TREE, trail: MapNode[] = []): MapNode[] {
  for (const n of nodes) { if (n.name === name) return [...trail, n]; const p = mapPath(name, n.children, [...trail, n]); if (p.length) return p; }
  return [];
}
export const mapTitle = (name: string) => mapPath(name).at(-1)?.title ?? name;
export const countSubmaps = (n: MapNode): number => n.children.reduce((a, c) => a + 1 + countSubmaps(c), 0);
