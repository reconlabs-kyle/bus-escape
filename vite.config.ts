import { defineConfig } from 'vite';

// Vitest config lives in vitest.config.ts (kept separate on purpose: putting
// a `test` key here means `defineConfig` resolves to vite's overload, which
// does not know about the `test` key and breaks `tsc --noEmit` with TS2769).
export default defineConfig({
  base: './',
  build: {
    target: 'es2020',
    sourcemap: false,
  },
});
