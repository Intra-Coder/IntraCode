import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    // The Orchestrator accepts a POST only from its own origin.
    proxy: {
      "/api": {
        target: process.env.FACTORY_ORCHESTRATOR_URL ?? "http://127.0.0.1:4310",
        changeOrigin: true,
        headers: {
          origin:
            process.env.FACTORY_ORCHESTRATOR_URL ?? "http://127.0.0.1:4310",
        },
      },
    },
  },
});
