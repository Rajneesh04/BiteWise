import { defineConfig, devices } from "@playwright/test";

// Starts the Rust backend in demo mode and the Next.js app, unless they are
// already running. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE to use a preinstalled Chromium.
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
// PW_PORT / PW_BACKEND_PORT let several test runs share one machine.
const port = process.env.PW_PORT ?? "3000";
const backendPort = process.env.PW_BACKEND_PORT ?? "8080";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${port}`,
    trace: "retain-on-failure",
    // Animations finish instantly, so accessibility scans never catch half-faded colours.
    reducedMotion: "reduce",
    launchOptions: executablePath ? { executablePath } : {},
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: [
    {
      command: "cargo run --quiet --manifest-path ../backend/Cargo.toml",
      url: `http://127.0.0.1:${backendPort}/api/health`,
      env: { BITEWISE_BIND: `127.0.0.1:${backendPort}`, BITEWISE_MODE: "demo", BITEWISE_DEV_LOGIN: "1", BITEWISE_ADMIN_EMAILS: "admin@example.com", BITEWISE_GUEST_WEEKS_PER_IP: "0", BITEWISE_RATE_WEEK_PER_HOUR: "0", BITEWISE_RATE_AI_PER_HOUR: "0", BITEWISE_RATE_CHEAP_PER_HOUR: "0" },
      reuseExistingServer: true,
      timeout: 300_000,
    },
    {
      command: `npm run build && npm run start -- -p ${port}`,
      url: `http://localhost:${port}`,
      env: { BITEWISE_BACKEND_URL: `http://127.0.0.1:${backendPort}`, BITEWISE_DEV_LOGIN: "1", SESSION_SECRET: "e2e-only-session-secret-0123456789abcdef", GOOGLE_CLIENT_ID: "e2e.apps.googleusercontent.com" },
      reuseExistingServer: true,
      timeout: 300_000,
    },
  ],
});
