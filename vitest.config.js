import { defineConfig } from "vitest/config";

export default defineConfig({
  // Passwords are slow to check on purpose, and the Windows checks on GitHub need more than the usual 5 seconds.
  test: { testTimeout: 30_000 },
});
