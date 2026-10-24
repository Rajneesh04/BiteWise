import { defineConfig, devices } from "@playwright/test";

// Starts the Rust backend in demo mode and the Next.js app, unless they are
// already running. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE to use a preinstalled Chromium.
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:3000",
    trace: "retain-on-failure",
    launchOptions: executablePath ? { executablePath } : {},
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: [
    {
      command: "cargo run --quiet --manifest-path ../backend/Cargo.toml",
      url: "http://127.0.0.1:8080/api/health",
      env: { BITEWISE_MODE: "demo", BITEWISE_RATE_WEEK_PER_HOUR: "0", BITEWISE_RATE_AI_PER_HOUR: "0", BITEWISE_RATE_CHEAP_PER_HOUR: "0" },
      reuseExistingServer: true,
      timeout: 300_000,
    },
    {
      command: "npm run build && npm run start",
      url: "http://localhost:3000",
      reuseExistingServer: true,
      timeout: 300_000,
    },
  ],
});
