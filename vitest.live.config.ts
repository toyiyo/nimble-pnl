import { defineConfig } from 'vitest/config';

// Live checks call external APIs. `npm run test` does not collect tests/live,
// because the main config includes only tests/unit and tests/perf.
// Run them with: npm run check:openrouter-models
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/live/**/*.test.ts'],
    testTimeout: 30000,
  },
});
