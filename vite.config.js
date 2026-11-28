import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
export default defineConfig({
  root: "ui",
  base: "./",
  plugins: [vue()],
  build: {
    outDir: "../dist/extension",
    emptyOutDir: false,
    target: "chrome120",
  },
  preview: {
    headers: {
      "Content-Security-Policy": "script-src 'self'; object-src 'none'",
    },
  },
  server: { host: "127.0.0.1" },
});
