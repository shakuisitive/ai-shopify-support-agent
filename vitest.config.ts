import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "app/**/*.test.ts"],
    // Database tests start an in-memory Postgres each, and password hashing is deliberately slow,
    // so on a busy laptop running every file in parallel a few tests pass the 5s default.
    testTimeout: 20_000,
    // Makes loading the Laminar SDK fail in every test.
    setupFiles: ["src/testing/no-laminar.setup.ts"],
  },
});
