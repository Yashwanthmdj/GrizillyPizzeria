import { defineConfig, devices } from "@playwright/test";

/**
 * Browser regression against the isolated synthetic e2e harness.
 * Never points at production. Never initiates real charges.
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  forbidOnly: !!process.env["CI"],
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:4177",
    trace: "on-first-retry",
  },
  webServer: {
    command: "npx tsx --import ./scripts/asset-stub-register.mjs e2e/server.ts",
    url: "http://127.0.0.1:4177/health",
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      E2E_PORT: "4177",
      GRIZZLY_MOCK_RAZORPAY: "1",
      GRIZZLY_ALLOW_MOCK_RAZORPAY: "1",
      NODE_ENV: "test",
      INTERAKT_ENABLED: "false",
      RAZORPAY_MODE: "test",
    },
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // Prefer installed Chrome when sandbox blocks Playwright's bundled headless shell.
        channel: process.env["PW_CHANNEL"] || "chrome",
      },
    },
  ],
});
