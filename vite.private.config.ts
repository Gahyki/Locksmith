import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// The private page's own build: never into dist/, which every host serves.
// Vercel bundles build/private into api/index.ts, and server/appGate.ts serves it after the account check.
export default defineConfig({
  root: fileURLToPath(new URL("./private", import.meta.url)),
  publicDir: false,
  plugins: [react()],
  build: {
    outDir: fileURLToPath(new URL("./build/private", import.meta.url)),
    emptyOutDir: true,
    assetsDir: "private-assets",
  },
});
