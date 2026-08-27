// P1 (plan §2.1): src/core/**/*.ts may never import three/gsap (statically,
// dynamically, or for side effects), reference document/window/globalThis/
// navigator, or call Math.random(/Date.now(/performance.now(/crypto./
// require(. src/game/app.ts (once it exists — Wave 3, Lane D) must also
// never import three, so the headless test path (AC#1) can inject a
// RendererPort without ever touching a real WebGL context.
//
// Comments are stripped before scanning (so this very file's own
// explanatory comments about banned patterns don't trigger false
// positives), and string-literal *contents* are blanked for the
// general banned-call scan (so a string that happens to contain, say, the
// word "window" as data isn't a violation) — but NOT for the module-
// specifier check, which must inspect what's inside the quotes of
// import/require/dynamic-import statements to catch real 'three'/'gsap'
// imports.

import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...collectTsFiles(full));
    else if (entry.endsWith('.ts')) out.push(full);
  }
  return out;
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function stripStringContents(src: string): string {
  return src.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, (_m, q: string) => `${q}${q}`);
}

function moduleSpecifiers(commentStripped: string): string[] {
  const specs: string[] = [];
  const re = /(?:from|require|import)\s*\(?\s*['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(commentStripped))) specs.push(m[1]!);
  return specs;
}

function isForbiddenSpecifier(spec: string): boolean {
  return spec === 'three' || spec.startsWith('three/') || spec === 'gsap' || spec.startsWith('gsap/');
}

const BANNED_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: 'document reference', re: /\bdocument\b/ },
  { label: 'window reference', re: /\bwindow\b/ },
  { label: 'globalThis reference', re: /\bglobalThis\b/ },
  { label: 'navigator reference', re: /\bnavigator\b/ },
  { label: 'Math.random(', re: /Math\.random\(/ },
  { label: 'Date.now(', re: /Date\.now\(/ },
  { label: 'performance.now(', re: /performance\.now\(/ },
  { label: 'crypto.', re: /crypto\./ },
  { label: 'require(', re: /require\(/ },
  { label: 'dynamic import(', re: /\bimport\s*\(/ },
];

const CORE_DIR = join(process.cwd(), 'src/core');
const APP_TS = join(process.cwd(), 'src/game/app.ts');

describe('purity: src/core/** stays renderer-independent (P1)', () => {
  const files = collectTsFiles(CORE_DIR);

  it('scans a non-empty set of core files', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    const label = file.replace(process.cwd(), '.');
    it(`${label}: no forbidden imports or global references`, () => {
      const raw = readFileSync(file, 'utf8');
      const commentStripped = stripComments(raw);

      const forbiddenSpecifiers = moduleSpecifiers(commentStripped).filter(isForbiddenSpecifier);
      expect(forbiddenSpecifiers, `forbidden module import(s) in ${label}: ${forbiddenSpecifiers.join(', ')}`).toEqual(
        [],
      );

      const scanTarget = stripStringContents(commentStripped);
      for (const { label: patternLabel, re } of BANNED_PATTERNS) {
        expect(re.test(scanTarget), `forbidden pattern "${patternLabel}" found in ${label}`).toBe(false);
      }
    });
  }
});

describe('purity: src/game/app.ts never imports three (P1, AC#1 headless precondition)', () => {
  it('has no "three" import once the file exists (Wave 3, Lane D)', () => {
    if (!existsSync(APP_TS)) {
      // app.ts is Lane D / Wave 3 scope, not yet created by this lane.
      // Nothing to assert until it exists.
      return;
    }
    const raw = readFileSync(APP_TS, 'utf8');
    const commentStripped = stripComments(raw);
    const forbidden = moduleSpecifiers(commentStripped).filter((s) => s === 'three' || s.startsWith('three/'));
    expect(forbidden, `app.ts must not import three: ${forbidden.join(', ')}`).toEqual([]);
  });
});
