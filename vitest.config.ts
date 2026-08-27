import { configDefaults, defineConfig } from 'vitest/config';

// Kept separate from vite.config.ts: importing `defineConfig` from
// 'vitest/config' (not 'vite') is what lets the `test` key typecheck here.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    exclude: [...configDefaults.exclude, '**/*.slow.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/core/**/*.ts', 'src/ui/save.ts', 'src/ui/economy.ts'],
      thresholds: {
        lines: 85,
        branches: 75,
      },
    },
  },
});
