// Self-hosted Excalidraw fonts (served from node_modules by server/workspace.ts) instead of the default CDN,
// so the map works offline and inside the iPad WKWebView.
(window as any).EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/";
export {};
