// Self-hosted Excalidraw fonts (copied from node_modules at build time, see vite.config.ts) instead of the
// default CDN, so the map works inside the iPad WKWebView and without third-party requests.
(window as unknown as { EXCALIDRAW_ASSET_PATH: string }).EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/";
export {};
