import { defineConfig } from "@playwright/test";

export default defineConfig({
  testMatch: "*.e2e.ts",
  outputDir: "../test-results",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: {
    // The server and the page agree on the day, wherever this runs.
    timezoneId: "UTC",
    locale: "en-US",
    trace: "retain-on-failure",
  },
});
