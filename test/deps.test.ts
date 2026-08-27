import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// AC#8 / plan §1.3: "런타임 의존성 정확히 2개(three, gsap)". React or any
// other runtime dependency would silently violate the "vanilla Three.js +
// GSAP, no framework" constraint without this ever showing up in a test
// failure otherwise — package.json is data, not code, so nothing else in
// this suite would catch a stray `npm install` landing in `dependencies`.
// devDependencies is intentionally NOT checked here — the constraint is
// about what ships in the runtime bundle, not the toolchain.
//
// Read from disk rather than a static `import pkg from '../package.json'`
// (resolveJsonModule): this must reflect whatever's on disk right now, not
// a value vitest's module graph could cache stale across a package.json
// edit within a single watch-mode session.
describe('AC#8 dependency budget (G7)', () => {
  it('package.json dependencies is exactly ["gsap", "three"]', () => {
    const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url));
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { dependencies?: Record<string, string> };
    expect(Object.keys(pkg.dependencies ?? {}).sort()).toEqual(['gsap', 'three']);
  });
});
