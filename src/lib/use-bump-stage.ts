import { useRef, useState } from 'react';
import { Alert } from 'react-native';
import { and, eq } from 'drizzle-orm';
import { db } from '@/src/db/client';
import * as schema from '@/src/db/schema';
import type { ExposureStage } from '@/src/lib/constants';
import { createInFlightLatch } from '@/src/lib/in-flight';
import { getNextStage } from '@/src/lib/stage';
import { generateId } from '@/src/lib/utils';

type BumpScope = {
  foodId: string | undefined;
  familyId: string | null | undefined;
  selectedChildId: string | null | undefined;
  userId: string | null | undefined;
  /** The highest stage in the selected child's history for this food. */
  highestStage: ExposureStage | null;
  /** Runs after the insert lands; the screen reloads the history. */
  onBumped: () => Promise<unknown>;
};

/**
 * The food-detail "Bump to X" one-tap write, lifted out of `app/food/[id].tsx`
 * (NEXT_STEPS C1): it logs a bare exposure at the stage after `highestStage`
 * for the selected child, then calls `onBumped`.
 */
export function useBumpStage({
  foodId,
  familyId,
  selectedChildId,
  userId,
  highestStage,
  onBumped,
}: BumpScope) {
  const [bumping, setBumping] = useState(false);
  // `bumping` lags a render behind the tap; the latch is synchronous.
  const bumpLatch = useRef(createInFlightLatch()).current;

  const bumpStage = async () => {
    if (!foodId || !familyId || !selectedChildId) return;
    const next = getNextStage(highestStage);
    if (!next) return;
    if (!bumpLatch.tryAcquire()) return;

    setBumping(true);
    try {
      // `selectedChildId` is persisted in MMKV and this screen never repairs
      // it. A stale id from another family names a child row that exists, so
      // the foreign key passes and the insert would land this family's food in
      // that child's history (the v0.5.200 Log-form defect). Check first.
      const ownChild = await db
        .select({ id: schema.children.id })
        .from(schema.children)
        .where(and(
          eq(schema.children.id, selectedChildId),
          eq(schema.children.familyId, familyId),
        ));
      if (ownChild.length === 0) {
        Alert.alert('No child selected', 'Select a child on the dashboard, then try again.');
        return;
      }
      await db.insert(schema.exposures).values({
        id: generateId(),
        childId: selectedChildId,
        foodId,
        stage: next,
        rating: null,
        preparation: null,
        temperature: null,
        texture: null,
        mealType: null,
        setting: null,
        notes: null,
        loggedBy: userId,
        occurredAt: new Date(),
        createdAt: new Date(),
      });
      await onBumped();
    } catch (err) {
      console.error('Failed to bump stage:', err);
      Alert.alert('Error', 'Failed to bump stage. Please try again.');
    } finally {
      bumpLatch.release();
      setBumping(false);
    }
  };

  return { bumping, bumpStage };
}
