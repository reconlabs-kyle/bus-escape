import { defineConfig } from 'vitest/config';

// Separates the ~85s levels.json/seeds.json checksum regression suite from
// the default `npm run test` run. Run explicitly via `npm run test:levels`.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.slow.test.ts'],
  },
});
