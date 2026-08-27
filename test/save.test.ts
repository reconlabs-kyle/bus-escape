import { beforeEach, describe, expect, it } from 'vitest';
import { createSaveStore, defaultSaveData, SAVE_KEY, type StorageLike } from '../src/ui/save';
import { FREE_SLOTS } from '../src/core/rules';
import type { SaveData } from '../src/core/types';

/** In-memory StorageLike fake — deliberately not `localStorage`/jsdom, so
 * this suite runs under the default `environment: 'node'` vitest config. */
class MemoryStorage implements StorageLike {
  private data = new Map<string, string>();
  private failNextSet = false;

  getItem(key: string): string | null {
    return this.data.has(key) ? (this.data.get(key) as string) : null;
  }

  setItem(key: string, value: string): void {
    if (this.failNextSet) {
      this.failNextSet = false;
      throw new Error('quota exceeded (simulated)');
    }
    this.data.set(key, value);
  }

  /** Directly seed the backing store, bypassing SaveStore.save — used to
   * inject corrupt/legacy values. */
  setRaw(key: string, value: string): void {
    this.data.set(key, value);
  }

  throwOnNextSet(): void {
    this.failNextSet = true;
  }
}

describe('save store', () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
  });

  it('returns default save data when nothing has been stored yet', () => {
    const store = createSaveStore(storage);
    expect(store.load()).toEqual(defaultSaveData());
  });

  it('round-trips a save through save() then load() (deep-equal)', () => {
    const store = createSaveStore(storage);
    const data: SaveData = {
      v: 1,
      level: 12,
      coins: 743,
      boosters: { sort: 2, remix: 0, remove: 5 },
      unlockedSlots: 6,
    };
    store.save(data);
    expect(store.load()).toEqual(data);
  });

  it('round-trips across two independent store instances sharing storage', () => {
    const writer = createSaveStore(storage);
    const data: SaveData = {
      v: 1,
      level: 3,
      coins: 250,
      boosters: { sort: 1, remix: 1, remove: 1 },
      unlockedSlots: 5,
    };
    writer.save(data);

    const reader = createSaveStore(storage);
    expect(reader.load()).toEqual(data);
  });

  it('writes under the documented fixed key', () => {
    const store = createSaveStore(storage);
    store.save(defaultSaveData());
    expect(storage.getItem(SAVE_KEY)).not.toBeNull();
  });

  it('recovers to default save data on corrupt JSON, without throwing', () => {
    storage.setRaw(SAVE_KEY, '{ not valid json');
    const store = createSaveStore(storage);
    expect(() => store.load()).not.toThrow();
    expect(store.load()).toEqual(defaultSaveData());
  });

  it('recovers to default save data on a schema version mismatch', () => {
    storage.setRaw(
      SAVE_KEY,
      JSON.stringify({ v: 2, level: 5, coins: 999, boosters: { sort: 9, remix: 9, remove: 9 }, unlockedSlots: 7 }),
    );
    const store = createSaveStore(storage);
    expect(store.load()).toEqual(defaultSaveData());
  });

  it('recovers to default save data when a required field is missing', () => {
    storage.setRaw(SAVE_KEY, JSON.stringify({ v: 1, level: 5, coins: 999, unlockedSlots: 7 }));
    const store = createSaveStore(storage);
    expect(store.load()).toEqual(defaultSaveData());
  });

  it('recovers to default save data when a field has the wrong type', () => {
    storage.setRaw(
      SAVE_KEY,
      JSON.stringify({
        v: 1,
        level: '5',
        coins: 999,
        boosters: { sort: 1, remix: 1, remove: 1 },
        unlockedSlots: 7,
      }),
    );
    const store = createSaveStore(storage);
    expect(store.load()).toEqual(defaultSaveData());
  });

  it('does not propagate a storage.setItem failure', () => {
    const store = createSaveStore(storage);
    storage.throwOnNextSet();
    expect(() => store.save(defaultSaveData())).not.toThrow();
  });

  it('does not propagate a storage.getItem failure', () => {
    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error('storage disabled (simulated)');
      },
      setItem: () => {
        throw new Error('storage disabled (simulated)');
      },
    };
    const store = createSaveStore(throwingStorage);
    expect(() => store.load()).not.toThrow();
    expect(store.load()).toEqual(defaultSaveData());
  });

  it('persists an unlocked-slot purchase across a reload (slot unlock survives reload)', () => {
    const writer = createSaveStore(storage);
    const before = writer.load();
    expect(before.unlockedSlots).toBe(FREE_SLOTS);

    const afterUnlock: SaveData = { ...before, unlockedSlots: before.unlockedSlots + 1, coins: before.coins - 300 };
    writer.save(afterUnlock);

    const reader = createSaveStore(storage);
    expect(reader.load().unlockedSlots).toBe(FREE_SLOTS + 1);
    expect(reader.load()).toEqual(afterUnlock);
  });
});
