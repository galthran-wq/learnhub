import { lazy, Suspense } from "react";
import { Reader } from "./reader/Reader";

// The map (Excalidraw) is a separate chunk so the reader does not pay for it.
const MapView = lazy(() => import("./map/MapView"));

export function App() {
  const q = new URLSearchParams(location.search);
  const view = q.get("view") ?? "split"; // split | reader | map
  return (
    <div className={`app only-${view}`}>
      {view !== "map" && <div className="pane reader-pane"><Reader initialSource={q.get("source") ?? undefined} /></div>}
      {view !== "reader" && (
        <div className="pane map-pane">
          <Suspense fallback={<div>loading map…</div>}>
            <MapView initialMap={q.get("map") ?? "overview"} />
          </Suspense>
        </div>
      )}
    </div>
  );
}
