import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { fileURLToPath } from "node:url";

export default defineConfig(({ mode }) => {
  // The GUI is served by the orchestrator itself at / (and /gui), which nginx reaches as
  // /apps/orchestrator/... - so prefix builds must emit prefixed asset URLs; a bare "./"
  // resolves against the current route depth and 404s on deep links after a reload.
  const env = loadEnv(mode, fileURLToPath(new URL("./web", import.meta.url)));
  const appBase = (env.VITE_APP_BASE ?? "").replace(/\/+$/, "");
  const base = appBase.length > 0 ? `${appBase}/` : "./";

  return {
    plugins: [
      react(),
      VitePWA({
        registerType: "autoUpdate",
        includeAssets: ["icon-192.png", "icon-512.png"],
        manifest: {
          name: "LocalOrchestrator",
          short_name: "Orchestrator",
          description: "Local LLM tools orchestrator with chat interface",
          theme_color: "#6c8cff",
          background_color: "#12141c",
          display: "standalone",
          // Relative so an install behind nginx (/apps/orchestrator/) launches inside the prefix,
          // not at the domain root where the RemoteControl dashboard lives.
          start_url: ".",
          scope: ".",
          icons: [
            {
              src: "icon-192.png",
              sizes: "192x192",
              type: "image/png",
              purpose: "any maskable"
            },
            {
              src: "icon-512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "any maskable"
            }
          ]
        },
        workbox: {
          globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2}"],
          // Force service worker update on every build
          cleanupOutdatedCaches: true,
          skipWaiting: true,
          clientsClaim: true
        }
      })
    ],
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