import { defineConfig } from "vite";

const BACKEND_ORIGIN = process.env.MC_ANIM_SERVER_URL ?? "http://127.0.0.1:4173";

export default defineConfig({
  root: ".",
  base: "/",
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: BACKEND_ORIGIN,
        changeOrigin: true,
        configure: (proxy) => {
          // Backend enforces Origin === Host; the Vite dev page is on port 5173.
          proxy.on("proxyReq", (proxyReq) => {
            proxyReq.setHeader("origin", BACKEND_ORIGIN);
          });
        },
      },
      "/ws": {
        target: BACKEND_ORIGIN,
        ws: true,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on("proxyReqWs", (proxyReq) => {
            proxyReq.setHeader("origin", BACKEND_ORIGIN);
          });
        },
      },
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    sourcemap: true,
  },
});
