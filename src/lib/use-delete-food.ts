import { useRef, useState } from 'react';
import { Alert } from 'react-native';
import { db } from '@/src/db/client';
import * as schema from '@/src/db/schema';
import { deleteFoodCascade } from '@/src/lib/cascade-delete';
import { createInFlightLatch } from '@/src/lib/in-flight';

type FoodRow = typeof schema.foods.$inferSelect;

/**
 * The food-detail screen's Delete Food, lifted out of `app/food/[id].tsx`
 * (NEXT_STEPS C1). The confirm is the only guard on a cascade that removes
 * every child's exposures of this food, so the copy says so. The latch is
 * acquired inside the confirm callback (the v0.5.144 placement rule) and
 * released only on failure: success calls `onFoodGone`, which leaves the
 * screen, and a released latch would let a late second tap delete again.
 */
export function useDeleteFood(food: FoodRow | null, onFoodGone: () => void) {
  // `deleting` drives the button and lags a render behind the tap; the latch
  // is synchronous.
  const [deleting, setDeleting] = useState(false);
  const deleteLatch = useRef(createInFlightLatch()).current;

  const deleteFood = () => {
    // Guarding on the latch rather than `deleting` matches merge and the
    // per-row delete. It does not stop a double tap opening two dialogs (the
    // latch is taken inside the callback); the latch still allows one delete.
    if (!food || deleteLatch.busy) return;
    Alert.alert(
      'Delete Food?',
      `"${food.name}" and all of its logged exposures for every child will be permanently deleted. This cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            if (!deleteLatch.tryAcquire()) return;
            setDeleting(true);
            try {
              await deleteFoodCascade(db, food.id);
              onFoodGone();
            } catch (err) {
              console.error('Failed to delete food:', err);
              Alert.alert('Error', 'Failed to delete food. Please try again.');
              deleteLatch.release();
              setDeleting(false);
            }
          },
        },
      ]
    );
  };

  return { deleting, deleteFood };
}
