import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "test/e2e",
  timeout: 120_000,
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01 } },
  snapshotPathTemplate: "test/e2e/__screenshots__/{testFilePath}/{arg}{ext}",
  use: {
    channel: "chrome",
    headless: true,
    deviceScaleFactor: 1,
    baseURL: "http://localhost:5179",
  },
  webServer: {
    command: "npx vite --port 5179",
    url: "http://localhost:5179/harness.html",
    reuseExistingServer: true,
  },
});
