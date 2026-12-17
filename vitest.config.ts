import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/**/tests/**/*.test.ts', 'apps/**/tests/unit/**/*.test.ts'],
    clearMocks: true,
    restoreMocks: true,
  },
});
