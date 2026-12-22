import { useRef, useState } from 'react';
import { Alert } from 'react-native';
import { eq } from 'drizzle-orm';
import { db } from '@/src/db/client';
import * as schema from '@/src/db/schema';
import { describeMergeOutcome, mergeFoods } from '@/src/lib/merge-foods';
import { findDuplicateFood } from '@/src/lib/food-partition';
import { foodSchema } from '@/src/lib/validation';
import { createInFlightLatch } from '@/src/lib/in-flight';

type FoodRow = typeof schema.foods.$inferSelect;

/**
 * The food-detail screen's rename and merge, lifted out of `app/food/[id].tsx`
 * (NEXT_STEPS C1). They share a hook because a rename that collides with a
 * sibling offers the merge from its "Already Added" Alert. The screen owns the
 * row; this owns the name editor, the latches and the writes, patches a rename
 * through `patchFood`, and calls `onFoodGone` once a merge has deleted this
 * food's row.
 */
export function useFoodRename(
  food: FoodRow | null,
  patchFood: (patch: Partial<FoodRow>) => void,
  onFoodGone: () => void,
) {
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [savingName, setSavingName] = useState(false);
  const renameLatch = useRef(createInFlightLatch()).current;
  const mergeLatch = useRef(createInFlightLatch()).current;

  const startEditingName = () => {
    if (!food) return;
    setNameDraft(food.name);
    setEditingName(true);
  };

  /**
   * Fold this food into the one it collides with, keeping every exposure.
   *
   * Asks a second time, because this is destructive to *this* row: the merge
   * deletes it, and the copy has to say where the history went so a parent
   * does not read "merge" as "delete". The latch is acquired inside the
   * confirm callback, never in the function that opens the Alert — acquiring
   * at the top would strand it the moment the parent taps Cancel (the
   * v0.5.144 placement rule).
   */
  const mergeInto = (
    targetId: string,
    targetName: string,
    targetCategory: string,
    survivorName?: string
  ) => {
    if (!food || mergeLatch.busy) return;
    const sourceName = food.name;
    // mergeFoods renames the survivor to survivorName when one is given, so
    // the confirm names the food as it will be, not the twin's old spelling.
    const finalName = survivorName?.trim() || targetName;
    Alert.alert(
      'Merge Foods?',
      `Every exposure logged against "${sourceName}" will move to "${finalName}", and "${sourceName}" will be removed. ${describeMergeOutcome(food, { name: finalName, category: targetCategory })}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Merge',
          onPress: async () => {
            if (!mergeLatch.tryAcquire()) return;
            try {
              await mergeFoods(db, food.id, targetId, { survivorName });
              // This screen's row no longer exists, so the caller replaces
              // rather than pushes — going "back" to a deleted food is the
              // v0.5.6 not-found state, which reads as a failure.
              onFoodGone();
            } catch (err) {
              console.error('Failed to merge foods:', err);
              Alert.alert('Error', 'Failed to merge foods. Please try again.');
            } finally {
              mergeLatch.release();
            }
          },
        },
      ]
    );
  };

  const saveName = async () => {
    if (!food || !renameLatch.tryAcquire()) return;

    // The schema owns trim/min/max; reuse it so rename and Add Food agree.
    const parsed = foodSchema.shape.name.safeParse(nameDraft);
    if (!parsed.success) {
      renameLatch.release();
      Alert.alert('Invalid Name', parsed.error.issues[0]?.message ?? 'Please enter a food name.');
      return;
    }
    const nextName = parsed.data;
    if (nextName === food.name) {
      renameLatch.release();
      setEditingName(false);
      return;
    }

    setSavingName(true);
    try {
      // Rename must not bypass the v0.5.136 uniqueness guard — but the food
      // being renamed is excluded so a case-only fix ("apple" -> "Apple") works.
      const siblings = await db
        .select({ id: schema.foods.id, name: schema.foods.name, category: schema.foods.category })
        .from(schema.foods)
        .where(eq(schema.foods.familyId, food.familyId));
      const duplicate = findDuplicateFood(siblings, nextName, food.id);
      if (duplicate) {
        // The collision is the only place a parent actually meets the legacy
        // duplicates v0.5.136 was added too late to prevent — they typed the
        // corrected spelling and it is already taken. Refusing is right (a
        // rename must not be a back door around the uniqueness guard), but
        // refusing was previously the *only* answer, and the only exit left
        // was Delete Food, which discards the twin's whole exposure history.
        // Offering the merge here makes the lossless fix reachable at the
        // exact moment the parent is trying to make one.
        Alert.alert(
          'Already Added',
          `"${duplicate.name}" is already in your food library. You can merge this food into it — every exposure logged here moves across and nothing is lost.`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Merge',
              onPress: () =>
                mergeInto(duplicate.id, duplicate.name, duplicate.category, nextName),
            },
          ]
        );
        return;
      }

      await db.update(schema.foods)
        .set({ name: nextName })
        .where(eq(schema.foods.id, food.id));
      patchFood({ name: nextName });
      setEditingName(false);
    } catch (err) {
      console.error('Failed to rename food:', err);
      Alert.alert('Error', 'Failed to rename food. Please try again.');
    } finally {
      renameLatch.release();
      setSavingName(false);
    }
  };

  return {
    editingName,
    setEditingName,
    nameDraft,
    setNameDraft,
    savingName,
    startEditingName,
    saveName,
  };
}
