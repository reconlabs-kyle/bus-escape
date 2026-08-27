// Persistent save store. Renderer/DOM-independent — only depends on an
// injected StorageLike (see plan §4 M4-T1, spec §1.3 "저장" row: localStorage,
// versioned key, try/catch guard). Every storage access is wrapped so a
// corrupt value, a version mismatch, or a StorageLike that throws (quota
// exceeded, disabled storage, private-mode Safari) never propagates an
// exception to the caller — it silently falls back to a fresh default save.

import { INITIAL_BOOSTERS, INITIAL_COINS } from '../core/tuning';
import { FREE_SLOTS, TOTAL_SLOTS } from '../core/rules';
import type { SaveData } from '../core/types';

/** Minimal storage shape the store depends on — satisfied by `localStorage`
 * directly, and trivially fakeable in tests without touching jsdom/globals. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Fixed key + schema version (spec §1.3). Bumping `SaveData.v` and adding a
 * migration branch in `isValidSaveData`/`load` is the sanctioned way to
 * evolve the schema — old saves under the old version fall back to defaults
 * rather than being interpreted as the new shape. */
export const SAVE_KEY = 'bus-escape:v1';

export interface SaveStore {
  /** Reads and validates the stored save. Never throws — corrupt JSON, a
   * `v` mismatch, a missing/malformed field, or a storage read failure all
   * resolve to `defaultSaveData()`. */
  load(): SaveData;
  /** Writes the save. Never throws — a storage write failure (quota, private
   * mode) is swallowed; the caller's in-memory state is unaffected either
   * way since this store holds no state of its own between calls. */
  save(data: SaveData): void;
}

/** Fresh-install save: starting coins/boosters from tuning.ts (the single
 * source of truth for these numbers, R6), 4 free slots from rules.ts. */
export function defaultSaveData(): SaveData {
  return {
    v: 1,
    level: 1,
    coins: INITIAL_COINS,
    boosters: { ...INITIAL_BOOSTERS },
    unlockedSlots: FREE_SLOTS,
  };
}

/** Non-negative integer check for a value already narrowed to `unknown` —
 * shared by every counter field below (coins/boosters), all of which must
 * reject fractional/negative/non-finite values, not just "is a number". */
function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * Security hardening (LOW-1, Wave 4 verification round): a corrupt or
 * hand-edited localStorage value that merely satisfied `typeof === 'number'`
 * used to pass validation even when wildly out of range — an
 * `unlockedSlots` of -1 permanently soft-bricked slot lookups (rules.ts's
 * slot-index math assumes `FREE_SLOTS..TOTAL_SLOTS`), and one of 1e9 caused
 * an out-of-bounds TypeError deep in sim.ts's slot array indexing. Every
 * numeric field is now range- AND integer-checked, not just finite-checked
 * — an out-of-range value is treated exactly like any other corruption
 * (falls back to `defaultSaveData()`, see `load()`'s doc comment).
 */
function isValidSaveData(value: unknown): value is SaveData {
  if (typeof value !== 'object' || value === null) return false;
  const obj = value as Record<string, unknown>;
  if (obj.v !== 1) return false;
  if (typeof obj.level !== 'number' || !Number.isInteger(obj.level) || obj.level < 1) return false;
  if (!isNonNegativeInt(obj.coins)) return false;
  if (
    typeof obj.unlockedSlots !== 'number' ||
    !Number.isInteger(obj.unlockedSlots) ||
    obj.unlockedSlots < FREE_SLOTS ||
    obj.unlockedSlots > TOTAL_SLOTS
  ) {
    return false;
  }
  if (typeof obj.boosters !== 'object' || obj.boosters === null) return false;
  const boosters = obj.boosters as Record<string, unknown>;
  return isNonNegativeInt(boosters.sort) && isNonNegativeInt(boosters.remix) && isNonNegativeInt(boosters.remove);
}

/**
 * Builds a save store bound to `storage`. `createSaveStore(localStorage)` is
 * the production wiring; tests inject an in-memory `StorageLike` fake.
 */
export function createSaveStore(storage: StorageLike): SaveStore {
  function load(): SaveData {
    try {
      const raw = storage.getItem(SAVE_KEY);
      if (raw === null) return defaultSaveData();
      const parsed: unknown = JSON.parse(raw);
      return isValidSaveData(parsed) ? parsed : defaultSaveData();
    } catch {
      // Corrupt JSON, a storage.getItem that throws, or anything else
      // unexpected — recover to a fresh default rather than propagate.
      return defaultSaveData();
    }
  }

  function save(data: SaveData): void {
    try {
      storage.setItem(SAVE_KEY, JSON.stringify(data));
    } catch {
      // Storage write failed (quota exceeded, disabled, private mode) —
      // nothing to roll back to since this store is stateless between
      // calls; the caller's own in-memory copy of `data` is untouched.
    }
  }

  return { load, save };
}
