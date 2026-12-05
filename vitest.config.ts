import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    pool: 'forks',
    // Dates and times are checked in the company's time zone, whatever computer runs the tests.
    env: { TZ: 'America/New_York' },
    reporters: ['default', 'json'],
    outputFile: { json: 'reports/unit-results.json' },
  },
});
