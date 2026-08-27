// AppApi.loadGeneratedLevel — additive Wave 4 support for endless mode
// (plan §4 M5-T2): CreateAppOptions.levels is fixed at construction, but
// endless levels are generated one at a time, asynchronously, well after
// createApp() has already run. This is the mechanism main.ts uses to feed
// each freshly-generated level into a running app so nextLevel() can find
// it in the normal id-ordered sequence exactly like a curated level.

import { describe, expect, it } from 'vitest';
import type { LevelData } from '../src/core/types';
import { createApp } from '../src/game/app';
import { createNullRenderer } from '../src/game/null-renderer';

function trivialLevel(id: number): LevelData {
  return {
    id,
    grid: { w: 2, h: 2 },
    vehicles: [{ id: 1, kind: 'car', color: 0, dir: 'N', anchor: [0, 1] }],
    queue: [0, 0, 0, 0],
    freeSlots: 4,
    difficulty: 1,
  };
}

describe('AppApi.loadGeneratedLevel', () => {
  it('registers a level not present at construction and loads it', () => {
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [trivialLevel(1)] });
    app.loadLevel(1);
    const generated = trivialLevel(51);
    app.loadGeneratedLevel(generated);
    expect(app.status).toBe('playing');
    expect(app.sim.snapshot().remaining).toBe(generated.queue.length);
  });

  it('nextLevel() finds a level registered via loadGeneratedLevel in id order', () => {
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [trivialLevel(1)] });
    app.loadLevel(1);
    app.loadGeneratedLevel(trivialLevel(51));
    // Currently on level 51 (loadGeneratedLevel just loaded it) — register
    // one more ahead and confirm nextLevel() reaches it.
    app.loadGeneratedLevel(trivialLevel(52));
    expect(app.status).toBe('playing');

    // Rewind to 51 (already registered) and confirm nextLevel() now finds 52.
    app.loadLevel(51);
    app.nextLevel();
    expect(app.sim.snapshot().remaining).toBe(trivialLevel(52).queue.length);
  });

  it('re-registering an already-known id overwrites it (last write wins) and loads', () => {
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [trivialLevel(1)] });
    app.loadLevel(1);
    const first = trivialLevel(51);
    app.loadGeneratedLevel(first);
    app.sim.tap(1); // make some progress on the first registration

    const replacement: LevelData = { ...trivialLevel(51), queue: [0, 0] }; // same id, different queue
    app.loadGeneratedLevel(replacement);
    expect(app.sim.snapshot().remaining).toBe(2); // the replacement's queue, freshly loaded
  });
});
