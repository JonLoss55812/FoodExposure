import { useRef, useState } from 'react';
import { Alert } from 'react-native';
import { eq } from 'drizzle-orm';
import { db } from '@/src/db/client';
import * as schema from '@/src/db/schema';
import type { FoodCategory } from '@/src/lib/constants';
import { createInFlightLatch } from '@/src/lib/in-flight';

type FoodRow = typeof schema.foods.$inferSelect;

/**
 * The food-detail screen's one-tap food-level writes — category, default
 * preparation and the safe-food toggle — lifted out of `app/food/[id].tsx`
 * (NEXT_STEPS C1). Picking a chip is the commit, so each is a single UPDATE
 * on this food's row. The screen owns the row; this owns which picker is open,
 * the saving flags, the latches and the writes, and patches the row through
 * `patchFood`. Rename, bump, merge and Delete Food stay on the screen.
 */
export function useFoodFieldEdits(
  food: FoodRow | null,
  patchFood: (patch: Partial<FoodRow>) => void,
) {
  const [editingCategory, setEditingCategory] = useState(false);
  const [savingCategory, setSavingCategory] = useState(false);
  const [editingPrep, setEditingPrep] = useState(false);
  const [savingPrep, setSavingPrep] = useState(false);
  // One latch each, so two different fields can be in flight at once;
  // `patchFood` merges into the latest row, so neither undoes the other.
  const categoryLatch = useRef(createInFlightLatch()).current;
  const prepLatch = useRef(createInFlightLatch()).current;
  const safeFoodLatch = useRef(createInFlightLatch()).current;

  /**
   * Persist a new category. Until now the only way to fix a mis-tapped
   * category was Delete Food + re-add, which discards every logged exposure
   * for the food across every child — so a one-tap mistake on Add Food cost
   * the exposure history that the acceptance threshold is counted from.
   *
   * Category is a closed enum, so there is no uniqueness guard to respect
   * (unlike the rename path) and no separate Save step: picking a chip is the
   * commit. Picking the current category is a no-op that just closes the row.
   */
  const selectCategory = async (next: FoodCategory) => {
    if (!food || !categoryLatch.tryAcquire()) return;

    if (next === food.category) {
      categoryLatch.release();
      setEditingCategory(false);
      return;
    }

    setSavingCategory(true);
    try {
      await db.update(schema.foods)
        .set({ category: next })
        .where(eq(schema.foods.id, food.id));
      patchFood({ category: next });
      setEditingCategory(false);
    } catch (err) {
      console.error('Failed to change food category:', err);
      Alert.alert('Error', 'Failed to change category. Please try again.');
    } finally {
      categoryLatch.release();
      setSavingCategory(false);
    }
  };

  /**
   * Persist a new default preparation. Same shape as the category editor —
   * closed suggestion list, so picking a chip is the commit — with one
   * deliberate difference: `defaultPreparation` is nullable, so "not
   * recorded" is a legal persisted state and has to stay reachable. Re-tapping
   * the selected chip therefore *clears* the field rather than being a no-op,
   * matching the v0.5.137 optional-chip deselect contract. Without that a
   * mis-tap here would be permanent-or-destructive all over again, which is
   * the exact defect this closes.
   */
  const selectPreparation = async (next: string) => {
    if (!food || !prepLatch.tryAcquire()) return;

    const value = next === food.defaultPreparation ? null : next;

    setSavingPrep(true);
    try {
      await db.update(schema.foods)
        .set({ defaultPreparation: value })
        .where(eq(schema.foods.id, food.id));
      patchFood({ defaultPreparation: value });
      setEditingPrep(false);
    } catch (err) {
      console.error('Failed to change default preparation:', err);
      Alert.alert('Error', 'Failed to change preparation. Please try again.');
    } finally {
      prepLatch.release();
      setSavingPrep(false);
    }
  };

  const toggleSafeFood = async () => {
    if (!food || !safeFoodLatch.tryAcquire()) return;
    const next = !food.isSafeFood;
    try {
      await db.update(schema.foods)
        .set({ isSafeFood: next })
        .where(eq(schema.foods.id, food.id));
      patchFood({ isSafeFood: next });
    } catch (err) {
      console.error('Failed to toggle safe food:', err);
      Alert.alert('Error', 'Failed to update safe-food status.');
    } finally {
      safeFoodLatch.release();
    }
  };

  return {
    editingCategory,
    setEditingCategory,
    savingCategory,
    selectCategory,
    editingPrep,
    setEditingPrep,
    savingPrep,
    selectPreparation,
    toggleSafeFood,
  };
}
