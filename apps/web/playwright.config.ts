import { defineConfig, devices } from "@playwright/test";

// Chromium: unhinted fractional font metrics like WebKit/CoreText (S6).
const chromiumArgs = ["--font-render-hinting=none"];

export default defineConfig({
  testDir: "tests",
  globalSetup: "./tests/global-setup.ts",
  fullyParallel: false,
  workers: 1, // the tests share one workspace folder
  timeout: 120_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 2 : 0, // CI WebKit (software rendering) occasionally freezes a tab
  reporter: [["list"], ["html", { open: "never" }]],
  use: { baseURL: "http://127.0.0.1:5174", trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: { command: "npx vite --port 5174 --strictPort", url: "http://127.0.0.1:5174", reuseExistingServer: !process.env.CI, timeout: 120_000 },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1400, height: 900 }, launchOptions: { args: chromiumArgs } }, testIgnore: /touch\.spec/ },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1400, height: 900 } }, testIgnore: /touch\.spec/ },
    // iPad-sized WebKit with touch: approximates the iPad WKWebView
    { name: "webkit-ipad", use: { ...devices["iPad Pro 11 landscape"] }, testMatch: /touch\.spec/ },
  ],
});
