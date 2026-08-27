// M3-T4 completion check (plan §4 M3-T4): "임의 LevelData 재현 정확도
// 100%(차량 수·격자 위치·색·화살표 방향 전수 assert)". Exercises
// buildLevelScene — the pure, canvas-free half of sceneBinder.ts (same R7/R8
// split as render/spike.ts's buildSpikeScene) — against both a hand-built
// LevelData covering every VehicleKind x Dir combination and a batch of
// generator-produced levels.

import { describe, expect, it } from 'vitest';
import type { LevelData, VehicleDef } from '../src/core/types';
import { TOTAL_SLOTS } from '../src/core/rules';
import { generateLevel } from '../src/core/generator';
import { buildLevelScene, reproductionErrors } from '../src/game/sceneBinder';
import { smallGeneratorParams } from './fixtures';

function handBuiltLevel(): LevelData {
  const kinds: VehicleDef['kind'][] = ['car', 'shortBus', 'longBus'];
  const dirs: VehicleDef['dir'][] = ['N', 'S', 'E', 'W'];
  const vehicles: VehicleDef[] = [];
  let id = 1;
  let col = 0;
  let row = 0;
  for (const kind of kinds) {
    for (const dir of dirs) {
      vehicles.push({ id: id++, kind, color: ((id - 1) % 8) as VehicleDef['color'], dir, anchor: [col, row], tiltDeg: 0 });
      col += 2;
      if (col >= 10) {
        col = 0;
        row += 2;
      }
    }
  }
  const queue = vehicles.flatMap((v) => Array.from({ length: v.kind === 'car' ? 4 : v.kind === 'shortBus' ? 6 : 10 }, () => v.color));
  return {
    id: 999,
    grid: { w: 12, h: 10 },
    vehicles,
    queue,
    freeSlots: 4,
    difficulty: 1,
  };
}

describe('M3-T4 sceneBinder (자동 검사)', () => {
  it('reproduces a hand-built level covering every kind x dir combination with 0 errors', () => {
    const level = handBuiltLevel();
    const built = buildLevelScene(level);
    expect(built.vehicleMeshes.size).toBe(level.vehicles.length);
    expect(reproductionErrors(level, built)).toEqual([]);
  });

  it('reproduces 30 arbitrary generator-produced levels with 0 errors each', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const generated = generateLevel(smallGeneratorParams({ id: seed, seed, w: 8, h: 8, vehicleCount: 10 }));
      if (!generated) continue; // generator failure is generator.test.ts's concern, not this test's
      const built = buildLevelScene(generated.level);
      const errors = reproductionErrors(generated.level, built);
      expect(errors, `seed=${seed}: ${errors.join('; ')}`).toEqual([]);
    }
  });

  it('builds exactly TOTAL_SLOTS slot-lock meshes, all initially unlocked (invisible)', () => {
    const level = handBuiltLevel();
    const built = buildLevelScene(level);
    expect(built.slotLockMeshes).toHaveLength(TOTAL_SLOTS);
    expect(built.slotLockMeshes.every((m) => m.visible === false)).toBe(true);
  });

  it('vehicle userData.vehicleId matches its def id (picking precondition)', () => {
    const level = handBuiltLevel();
    const built = buildLevelScene(level);
    for (const def of level.vehicles) {
      const vm = built.vehicleMeshes.get(def.id)!;
      expect(vm.group.userData.vehicleId).toBe(def.id);
    }
  });
});
