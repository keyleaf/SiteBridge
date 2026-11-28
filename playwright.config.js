import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "test-ui",
  fullyParallel: false,
  workers: 1,
  timeout: 30000,
  use: {
    baseURL: "http://127.0.0.1:4173",
    headless: true,
    viewport: { width: 1440, height: 1000 },
    channel: process.env.PLAYWRIGHT_CHANNEL || "chrome",
  },
  webServer: {
    command:
      '"' +
      process.execPath +
      '" node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4173 --strictPort',
    url: "http://127.0.0.1:4173/options.html",
    reuseExistingServer: false,
  },
});
