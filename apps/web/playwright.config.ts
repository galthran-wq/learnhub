import { defineConfig, devices } from "@playwright/test";

// The tests run against the real API (apps/server) serving the built app: `npm run build` first.
// scripts/test-server.sh starts it with fresh data and test-only credentials (tests/env.ts).
const PORT = Number(process.env.LH_PORT ?? 8931);

export default defineConfig({
  testDir: "tests",
  globalSetup: "./tests/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    storageState: "test-results/.auth.json",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "./scripts/test-server.sh",
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { LH_PORT: String(PORT) },
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } }, testIgnore: /ipad\.spec/ },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 } }, testIgnore: /ipad\.spec/ },
    // iPad-sized WebKit with touch, for the panel mode (the iPad shell's WKWebView)
    { name: "webkit-ipad", use: { ...devices["iPad Pro 11 landscape"] }, testMatch: /ipad\.spec/ },
  ],
});
