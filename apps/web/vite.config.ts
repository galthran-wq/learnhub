import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { workspacePlugin } from "./server/workspace.ts";

export default defineConfig({
  plugins: [react(), workspacePlugin()],
  server: { port: 5174, strictPort: true, host: "127.0.0.1" },
  preview: { port: 5174, strictPort: true, host: "127.0.0.1" },
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
});
