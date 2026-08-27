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

/**
 * Queue length varies with `id` (2, 3, or 4 entries, cycling) — deliberate
 * (Wave 4 round-2 verification fix): a fixed queue length made
 * trivialLevel(51) and trivialLevel(52) indistinguishable by
 * `remaining`, which made the nextLevel()-chaining test below
 * unfalsifiable — a silently no-op'd nextLevel() that left the app on
 * level 51 would report the SAME `remaining` (4) as correctly landing on
 * 52, so the assertion passed either way. Distinct queue lengths per id
 * make `remaining` a genuine fingerprint of which level is actually
 * loaded.
 */
function trivialLevel(id: number): LevelData {
  return {
    id,
    grid: { w: 2, h: 2 },
    vehicles: [{ id: 1, kind: 'car', color: 0, dir: 'N', anchor: [0, 1] }],
    queue: Array.from({ length: 2 + (id % 3) }, () => 0 as const),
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
    // Sanity check on the fixture itself — this is the property that makes
    // the assertion below actually discriminating (see trivialLevel's doc
    // comment): if this ever failed, the test below would pass whether or
    // not nextLevel() really advanced.
    expect(trivialLevel(51).queue.length).not.toBe(trivialLevel(52).queue.length);

    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [trivialLevel(1)] });
    app.loadLevel(1);
    app.loadGeneratedLevel(trivialLevel(51));
    // Currently on level 51 (loadGeneratedLevel just loaded it) — register
    // one more ahead and confirm nextLevel() reaches it.
    app.loadGeneratedLevel(trivialLevel(52));
    expect(app.status).toBe('playing');

    // Rewind to 51 (already registered) and confirm nextLevel() now finds
    // 52 — asserting against 52's OWN distinct queue length (not 51's),
    // so a no-op'd nextLevel() that silently stayed on 51 would report
    // trivialLevel(51).queue.length here instead and fail this assertion.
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
