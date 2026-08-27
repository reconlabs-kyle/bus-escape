// Regression tripwire for the shipped "no bus is tappable" bug (2026-08-27,
// found on the live GitHub Pages deploy): .hud-shell covers the whole screen
// on top of the WebGL canvas, so unless the shell root itself declares
// pointer-events: none, every tap on shell background (i.e. most of the lot,
// which the .hud-zone children do not fully cover) is swallowed before the
// canvas 'pointerdown' listener in sceneBinder ever fires — DOM buttons keep
// working, bus picking dies on every browser.
//
// jsdom does not compute cascaded styles from a stylesheet file, so this is
// a source-level assertion: the .hud-shell rule block must contain the
// pointer-events: none declaration (and .hud-zone must keep its own, since
// the same failure mode applies to any zone that grows to cover the lot).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf8');

function ruleBlock(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `selector "${selector}" must exist in styles.css`).toBeGreaterThanOrEqual(0);
  const end = css.indexOf('}', start);
  return css.slice(start, end);
}

describe('overlay pass-through (pointer-events)', () => {
  it('.hud-shell root passes taps through to the canvas', () => {
    expect(ruleBlock('.hud-shell')).toMatch(/pointer-events:\s*none/);
  });

  it('.hud-zone keeps its pass-through default', () => {
    expect(ruleBlock('.hud-zone')).toMatch(/pointer-events:\s*none/);
  });

  it('interactive containers opt back in with pointer-events: auto', () => {
    // At least the booster buttons and slot strip must re-enable themselves,
    // or the fix above would make the whole UI untappable instead.
    const auto = css.match(/pointer-events:\s*auto/g) ?? [];
    expect(auto.length).toBeGreaterThanOrEqual(3);
  });

  it('index.html never re-enables pointer-events on #ui-root children wholesale', () => {
    // The actual shipped bug: index.html's scaffolding rule
    // `#ui-root > * { pointer-events: auto }` out-specifies .hud-shell's
    // class-level pass-through (ID selector beats class selector), which
    // silently re-swallowed every canvas tap even after styles.css was
    // fixed. Any ID-based pointer-events:auto near #ui-root is forbidden.
    // Strip CSS comments first — index.html deliberately documents the old
    // offending rule inside a /* ... */ warning comment, which must not trip
    // the wire itself.
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const withoutComments = html.replace(/\/\*[\s\S]*?\*\//g, '');
    const idAutoRule = /#ui-root[^{]*\{[^}]*pointer-events:\s*auto/;
    expect(withoutComments).not.toMatch(idAutoRule);
  });
});
