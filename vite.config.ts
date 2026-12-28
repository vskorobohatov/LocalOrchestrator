import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig(({ mode }) => {
  // The GUI is served by the orchestrator itself at / (and /gui), which nginx reaches as
  // /apps/orchestrator/... - so prefix builds must emit prefixed asset URLs; a bare "./"
  // resolves against the current route depth and 404s on deep links after a reload.
  const env = loadEnv(mode, fileURLToPath(new URL("./web", import.meta.url)));
  const appBase = (env.VITE_APP_BASE ?? "").replace(/\/+$/, "");
  const base = appBase.length > 0 ? `${appBase}/` : "./";

  return {
    plugins: [react()],
    root: "web",
    base,
    build: {
      outDir: "../dist/web",
      emptyOutDir: true,
    },
    server: {
      port: 5173,
      proxy: {
        "/api": "http://127.0.0.1:8094",
        "/health": "http://127.0.0.1:8094",
      },
    },
  };
});