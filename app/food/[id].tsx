import { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { View, Text, TextInput, ScrollView, Pressable, Alert, ActivityIndicator } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { eq, and } from 'drizzle-orm';
import { db } from '@/src/db/client';
import * as schema from '@/src/db/schema';
import { StageIndicator, ProgressBar, EmptyState, Button, ExposureHistoryRow } from '@/src/components';
import { useChildStore } from '@/src/stores/child-store';
import { useAuthStore } from '@/src/stores/auth-store';
import { useSettingsStore } from '@/src/stores/settings-store';
import { STAGE_CONFIG, CATEGORY_CONFIG, FOOD_CATEGORIES, PREPARATIONS, getCategoryConfig } from '@/src/lib/constants';
import type { FoodCategory } from '@/src/lib/constants';
import { getNextStage, canBumpStage, getHighestStage } from '@/src/lib/stage';
import { getThresholdForProfile } from '@/src/lib/thresholds';
import { generateId, formatDate } from '@/src/lib/utils';
import { deleteFoodCascade } from '@/src/lib/cascade-delete';
import { describeMergeOutcome, mergeFoods } from '@/src/lib/merge-foods';
import { findDuplicateFood } from '@/src/lib/food-partition';
import { foodSchema } from '@/src/lib/validation';
import { createInFlightLatch } from '@/src/lib/in-flight';
import { useScopedLoad } from '@/src/lib/use-scoped-load';
import { useExposureRowEdits, type ExposureHistoryEntry } from '@/src/lib/use-exposure-row-edits';
import { EXPOSURES_NEWEST_FIRST } from '@/src/lib/exposure-order';

// A render error here stays inside this screen, keeping the navigator (tab bar,
// modal dismiss) usable; see app/__tests__/route-error-boundaries.test.tsx.
export { RouteErrorBoundary as ErrorBoundary } from '@/src/components/RouteErrorBoundary';

type ExposureRow = ExposureHistoryEntry;

/** PREPARATIONS are stored lowercase; every surface displays them title-cased. */
const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

export default function FoodDetailScreen() {
  const { theme } = useUnistyles();
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { selectedChildId } = useChildStore();
  const { userId, familyId } = useAuthStore();
  const { feedingProfile } = useSettingsStore();
  const [food, setFood] = useState<typeof schema.foods.$inferSelect | null>(null);
  // The food-level editors (name, category, preparation, safe-food) each hold
  // their own latch, so two can be in flight at once. Patch the *latest* row,
  // not the render that started the write, or the slower write spreads its
  // stale copy back over the faster one's change.
  const patchFood = (patch: Partial<typeof schema.foods.$inferSelect>) =>
    setFood((current) => (current ? { ...current, ...patch } : current));
  const [exposuresList, setExposuresList] = useState<ExposureRow[]>([]);
  // Derived, not stored: every write that patches the list (row edits, a
  // single-exposure delete, the bump's reload) moves the "Bump to X" target
  // with it, and a separately-set copy could only drift from the list.
  const highestStage = useMemo(() => getHighestStage(exposuresList), [exposuresList]);
  const [bumping, setBumping] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [editingCategory, setEditingCategory] = useState(false);
  const [savingCategory, setSavingCategory] = useState(false);
  const [editingPrep, setEditingPrep] = useState(false);
  const [savingPrep, setSavingPrep] = useState(false);
  const [deletingExposureId, setDeletingExposureId] = useState<string | null>(null);
  const {
    editing,
    saving,
    dateDraft,
    notesDraft,
    setDateDraft,
    setNotesDraft,
    toggleEditor,
    closeEditor,
    selectStage,
    selectRating,
    saveNotes,
    saveDate,
  } = useExposureRowEdits(setExposuresList);
  const [nameDraft, setNameDraft] = useState('');
  const [savingName, setSavingName] = useState(false);
  // `bumping`/`deleting` lag a render behind the tap; the latches are synchronous.
  const bumpLatch = useRef(createInFlightLatch()).current;
  const deleteLatch = useRef(createInFlightLatch()).current;
  const renameLatch = useRef(createInFlightLatch()).current;
  const mergeLatch = useRef(createInFlightLatch()).current;
  const categoryLatch = useRef(createInFlightLatch()).current;
  const prepLatch = useRef(createInFlightLatch()).current;
  const safeFoodLatch = useRef(createInFlightLatch()).current;
  const exposureLatch = useRef(createInFlightLatch()).current;

  const fetchData = useCallback(async () => {
    if (!id || !familyId) return; // narrows; `enabled` gates the call
    // Scoped by family as well as id (the `app/child/[id].tsx` rule): a
    // route param naming another family's food must read as not-found,
    // not open its rename, merge and delete-cascade actions.
    const foodResult = await db
      .select()
      .from(schema.foods)
      .where(and(eq(schema.foods.id, id), eq(schema.foods.familyId, familyId)));
    setFood(foodResult[0] ?? null);

    if (selectedChildId) {
      const exps = await db.select({
        id: schema.exposures.id,
        // The date editor checks a corrected day against this row's own
        // child's date of birth, not whoever is selected by then.
        childId: schema.exposures.childId,
        stage: schema.exposures.stage,
        rating: schema.exposures.rating,
        notes: schema.exposures.notes,
        occurredAt: schema.exposures.occurredAt,
        // Read for the date editor's in-memory re-sort, which must break
        // ties the way EXPOSURES_NEWEST_FIRST does.
        createdAt: schema.exposures.createdAt,
        mealType: schema.exposures.mealType,
        temperature: schema.exposures.temperature,
        texture: schema.exposures.texture,
        setting: schema.exposures.setting,
      })
        .from(schema.exposures)
        .where(and(
          eq(schema.exposures.foodId, id),
          eq(schema.exposures.childId, selectedChildId)
        ))
        .orderBy(...EXPOSURES_NEWEST_FIRST);

      setExposuresList(exps);
    } else {
      // With no child there is no history to read; keeping the last list
      // would leave Progress showing the previous child's count and stage.
      setExposuresList([]);
    }
  }, [id, familyId, selectedChildId]);

  // The v0.5.282 rule: a failed read is not a missing food, and after a child
  // switch the list would pass the previous child's rows off as this one's.
  // The spinner shows only until the first load settles.
  const { loading, failedForScope, reload: loadData } = useScopedLoad({
    scope: [id, familyId, selectedChildId],
    enabled: Boolean(id && familyId),
    load: fetchData,
    onError: (err) => {
      console.error('Failed to load food detail:', err);
      Alert.alert('Error', 'Failed to load food details. Please try again.');
    },
  });

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleBumpStage = async () => {
    if (!id || !familyId || !selectedChildId) return;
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
        foodId: id,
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
      await loadData();
    } catch (err) {
      console.error('Failed to bump stage:', err);
      Alert.alert('Error', 'Failed to bump stage. Please try again.');
    } finally {
      bumpLatch.release();
      setBumping(false);
    }
  };

  /**
   * Remove a single mis-logged exposure. Without this the only removal path is
   * the v0.5.138 Delete Food cascade, which discards every exposure for the food
   * across every child — so correcting one double-tap cost the whole history the
   * acceptance threshold is counted from.
   */
  const handleDeleteExposure = (exp: ExposureRow) => {
    if (!food || exposureLatch.busy) return;
    const when = formatDate(new Date(exp.occurredAt));
    Alert.alert(
      'Delete Exposure?',
      `This ${STAGE_CONFIG[exp.stage]?.label ?? exp.stage} exposure of ${food.name}` +
        `${when ? ` from ${when}` : ''} will be permanently deleted.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            if (!exposureLatch.tryAcquire()) return;
            setDeletingExposureId(exp.id);
            try {
              await db.delete(schema.exposures).where(eq(schema.exposures.id, exp.id));
              // Patch locally rather than reloading — this screen loads in a
              // useEffect, not on focus. Recomputing the highest stage is the
              // load-bearing half: deleting the row that established it must
              // move the "Bump to X" target back down.
              // Functional: the one-tap Bump is not gated by `rowBusy` and
              // reloads the list, so a list captured when this delete started
              // would drop a bump that landed in between (v0.5.207).
              setExposuresList((rows) => rows.filter((row) => row.id !== exp.id));
            } catch (err) {
              console.error('Failed to delete exposure:', err);
              Alert.alert('Error', 'Failed to delete exposure. Please try again.');
            } finally {
              exposureLatch.release();
              setDeletingExposureId(null);
            }
          },
        },
      ]
    );
  };

  const handleToggleSafeFood = async () => {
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
  const handleMergeInto = (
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
              // This screen's row no longer exists, so replace rather than
              // push — going "back" to a deleted food is the v0.5.6 not-found
              // state, which reads as a failure.
              router.replace('/(tabs)/foods' as never);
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

  const handleSaveName = async () => {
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
                handleMergeInto(duplicate.id, duplicate.name, duplicate.category, nextName),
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
  const handleSelectCategory = async (next: FoodCategory) => {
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
  const handleSelectPreparation = async (next: string) => {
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

  const handleDeleteFood = () => {
    if (!food || deleting) return;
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
              router.replace('/(tabs)/foods' as any);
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

  /**
   * Any in-flight per-row write disables every row action. The editors patch
   * `exposuresList` rather than reloading, so two concurrent writes would race
   * on the same list and one would clobber the other with no on-screen cue.
   */
  const rowBusy = deletingExposureId !== null || saving !== null;
  // A failed refresh for the same child keeps its (still correct) history.
  // With none of this child's to show, the progress, the bump target and the
  // list would all be another child's (or a blank read as "no exposures").
  const historyUnavailable = failedForScope;
  const canBump = !!selectedChildId && !historyUnavailable && canBumpStage(highestStage);

  if (loading) {
    return (
      <View style={[styles.container, styles.centered]}>
        <ActivityIndicator size="large" color={theme.colors.primary} accessibilityLabel="Loading" />
      </View>
    );
  }

  if (!food) {
    return (
      <View style={styles.container}>
        <View style={styles.header}>
          <Pressable
            style={styles.backAction}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <Text style={styles.back}>Back</Text>
          </Pressable>
        </View>
        {failedForScope ? (
          <EmptyState
            icon="⚠️"
            title="Couldn't Load Food"
            description="This food could not be read. Please try again."
            actionLabel="Try Again"
            onAction={loadData}
          />
        ) : (
          <EmptyState
            icon="🤔"
            title="Food Not Found"
            description="This food may have been deleted. Try going back to the foods list."
            actionLabel="Go to Foods"
            onAction={() => router.replace('/(tabs)/foods' as any)}
          />
        )}
      </View>
    );
  }

  const categoryConfig = getCategoryConfig(food.category);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Pressable
          style={styles.backAction}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Text style={styles.back}>Back</Text>
        </Pressable>
      </View>

      {/* Food Info */}
      <View style={styles.foodHeader}>
        <View style={[styles.categoryBadge, { backgroundColor: categoryConfig.color + '20' }]}>
          <Text style={{ fontSize: 40 }}>{categoryConfig.icon}</Text>
        </View>
        {editingName ? (
          <View style={styles.renameRow}>
            <TextInput
              style={styles.renameInput}
              value={nameDraft}
              onChangeText={setNameDraft}
              autoFocus
              maxLength={80}
              accessibilityLabel="Food name"
              placeholder="Food name"
            />
            <Pressable
              style={styles.textAction}
              onPress={handleSaveName}
              disabled={savingName}
              accessibilityRole="button"
              accessibilityLabel="Save food name"
              accessibilityState={{ disabled: savingName, busy: savingName }}
            >
              <Text style={styles.renameAction}>{savingName ? 'Saving…' : 'Save'}</Text>
            </Pressable>
            <Pressable
              style={styles.textAction}
              onPress={() => setEditingName(false)}
              disabled={savingName}
              accessibilityRole="button"
              accessibilityLabel="Cancel renaming food"
            >
              <Text style={styles.renameCancel}>Cancel</Text>
            </Pressable>
          </View>
        ) : (
          <Pressable
            onPress={startEditingName}
            accessibilityRole="button"
            accessibilityLabel={`Rename ${food.name}`}
          >
            <Text style={styles.foodName}>{food.name} <Text style={styles.editHint}>✏️</Text></Text>
          </Pressable>
        )}
        <View style={styles.tags}>
          <Pressable
            onPress={() => setEditingCategory((open) => !open)}
            style={[styles.tag, { backgroundColor: categoryConfig.color + '20' }]}
            accessibilityRole="button"
            accessibilityLabel={`Change category, currently ${categoryConfig.label}`}
            accessibilityState={{ expanded: editingCategory }}
          >
            <Text style={styles.tagText}>
              {categoryConfig.label} <Text style={styles.editHint}>✏️</Text>
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setEditingPrep((open) => !open)}
            style={[styles.tag, styles.prepTag]}
            accessibilityRole="button"
            accessibilityLabel={
              food.defaultPreparation
                ? `Change preparation, currently ${titleCase(food.defaultPreparation)}`
                : 'Set default preparation'
            }
            accessibilityState={{ expanded: editingPrep }}
          >
            <Text style={[styles.tagText, styles.prepTagText]}>
              {food.defaultPreparation ? titleCase(food.defaultPreparation) : 'Add prep'}{' '}
              <Text style={styles.editHint}>✏️</Text>
            </Text>
          </Pressable>
          {food.isSafeFood && (
            <View style={[styles.tag, styles.safeTag]}>
              <Text style={styles.tagText}>Safe Food</Text>
            </View>
          )}
        </View>
        {editingCategory && (
          <View style={styles.editChipRow}>
            {FOOD_CATEGORIES.map((value) => {
              const config = CATEGORY_CONFIG[value];
              const isSelected = value === food.category;
              return (
                <Pressable
                  key={value}
                  style={[
                    styles.editChip,
                    isSelected && { backgroundColor: config.color + '20', borderColor: config.color },
                  ]}
                  onPress={() => handleSelectCategory(value)}
                  disabled={savingCategory}
                  accessibilityRole="button"
                  accessibilityLabel={`Category: ${config.label}`}
                  accessibilityState={{ selected: isSelected, disabled: savingCategory }}
                >
                  <Text style={styles.editChipText}>{config.icon} {config.label}</Text>
                </Pressable>
              );
            })}
          </View>
        )}
        {editingPrep && (
          <View style={styles.editChipRow}>
            {PREPARATIONS.map((prep) => {
              const isSelected = prep === food.defaultPreparation;
              return (
                <Pressable
                  key={prep}
                  style={[styles.editChip, isSelected && styles.editChipSelected]}
                  onPress={() => handleSelectPreparation(prep)}
                  disabled={savingPrep}
                  accessibilityRole="button"
                  accessibilityLabel={`Preparation: ${titleCase(prep)}`}
                  accessibilityState={{ selected: isSelected, disabled: savingPrep }}
                >
                  <Text style={styles.editChipText}>{titleCase(prep)}</Text>
                </Pressable>
              );
            })}
          </View>
        )}
      </View>

      {/* Progress */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Progress</Text>
        {historyUnavailable ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyText}>Progress is unavailable until the history loads.</Text>
          </View>
        ) : (
          <View style={styles.progressCard}>
            <StageIndicator currentStage={highestStage ?? undefined} size="md" />
            <ProgressBar
              current={exposuresList.length}
              target={getThresholdForProfile(feedingProfile)}
              color={highestStage ? STAGE_CONFIG[highestStage].color : undefined}
              accessibilityLabel={`${food.name} exposures progress`}
            />
          </View>
        )}
      </View>

      {/* Quick Log */}
      <View style={styles.section}>
        {canBump && (
          <Button
            label={`Bump to ${STAGE_CONFIG[getNextStage(highestStage)!].label}`}
            onPress={handleBumpStage}
            loading={bumping}
            fullWidth
            icon="⬆️"
          />
        )}
        <Button
          label="Log Detailed Exposure"
          onPress={() => router.push('/(tabs)/log')}
          fullWidth
          variant={canBump ? 'secondary' : 'primary'}
          icon="➕"
        />
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel="Mark as safe food"
          accessibilityState={{ checked: !!food.isSafeFood }}
          style={[styles.safeToggle, food.isSafeFood && styles.safeToggleActive]}
          onPress={handleToggleSafeFood}
        >
          <Text style={styles.safeIcon}>{food.isSafeFood ? '⭐' : '☆'}</Text>
          <View style={styles.safeInfo}>
            <Text style={styles.safeToggleTitle}>
              {food.isSafeFood ? 'Safe Food' : 'Mark as Safe Food'}
            </Text>
            <Text style={styles.safeToggleDesc}>
              {food.isSafeFood
                ? 'Pinned to the top of the Foods tab'
                : 'A food your child already accepts'}
            </Text>
          </View>
        </Pressable>
      </View>

      {/* Exposure History */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>
          {historyUnavailable ? 'Exposure History' : `Exposure History (${exposuresList.length})`}
        </Text>
        {historyUnavailable ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyText}>This child's exposures could not be loaded.</Text>
            <Button label="Try Again" onPress={loadData} variant="secondary" />
          </View>
        ) : !selectedChildId ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyText}>
              Select a child on the dashboard to see exposure history.
            </Text>
          </View>
        ) : exposuresList.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyText}>No exposures yet for this food.</Text>
          </View>
        ) : (
          exposuresList.map((exp) => (
            <ExposureHistoryRow
              key={exp.id}
              exposure={exp}
              foodName={food.name}
              rowBusy={rowBusy}
              editingField={editing?.id === exp.id ? editing.field : null}
              savingField={saving?.id === exp.id ? saving.field : null}
              deleting={deletingExposureId === exp.id}
              dateDraft={dateDraft}
              notesDraft={notesDraft}
              onChangeDateDraft={setDateDraft}
              onChangeNotesDraft={setNotesDraft}
              onToggleEditor={(field) => toggleEditor(exp, field)}
              onCloseEditor={closeEditor}
              onSelectStage={(stage) => selectStage(exp, stage)}
              onSelectRating={(rating) => selectRating(exp, rating)}
              onSaveNotes={() => saveNotes(exp)}
              onSaveDate={() => saveDate(exp)}
              onDelete={() => handleDeleteExposure(exp)}
            />
          ))
        )}
      </View>

      {/* Delete Food */}
      <View style={styles.section}>
        <Pressable
          style={styles.deleteButton}
          onPress={handleDeleteFood}
          disabled={deleting}
          accessibilityRole="button"
          accessibilityLabel={`Delete ${food.name}`}
          accessibilityState={{ disabled: deleting, busy: deleting }}
        >
          <Text style={styles.deleteText}>{deleting ? 'Deleting…' : 'Delete Food'}</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  centered: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    paddingBottom: theme.spacing.xxl * 2,
  },
  header: {
    paddingHorizontal: theme.spacing.md,
    paddingTop: 48,
  },
  // A 44pt tap target for the header link without moving it: the 12px this
  // adds above the ~20px text line comes out of the header's paddingTop.
  backAction: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  back: {
    fontSize: theme.fontSize.md,
    color: theme.colors.primaryStrong,
    fontWeight: '600',
  },
  foodHeader: {
    alignItems: 'center',
    paddingVertical: theme.spacing.lg,
    gap: theme.spacing.sm,
  },
  categoryBadge: {
    width: 80,
    height: 80,
    borderRadius: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  foodName: {
    fontSize: theme.fontSize.xxl,
    fontWeight: '800',
    color: theme.colors.text,
  },
  editHint: {
    fontSize: theme.fontSize.md,
  },
  renameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    alignSelf: 'stretch',
    paddingHorizontal: theme.spacing.lg,
  },
  renameInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    fontSize: theme.fontSize.lg,
    color: theme.colors.text,
    backgroundColor: theme.colors.surface,
  },
  // Floor for the text-only Save/Cancel actions: without it the tap target is
  // the line of text alone, well under 44pt.
  textAction: {
    minHeight: 44,
    justifyContent: 'center',
  },
  renameAction: {
    fontSize: theme.fontSize.md,
    fontWeight: '700',
    color: theme.colors.primaryStrong,
  },
  renameCancel: {
    fontSize: theme.fontSize.md,
    color: theme.colors.textSecondary,
  },
  tags: {
    flexDirection: 'row',
    gap: theme.spacing.sm,
  },
  tag: {
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.xs,
    borderRadius: theme.borderRadius.full,
  },
  safeTag: {
    backgroundColor: theme.colors.success + '20',
  },
  // The tint carries the category/safe-food hue; the label is theme text.
  // Category hues as text were 1.9-3.2:1 on their own light tint (AA is 4.5:1).
  tagText: {
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    color: theme.colors.text,
  },
  editChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.spacing.sm,
    marginTop: theme.spacing.sm,
  },
  editChip: {
    paddingHorizontal: theme.spacing.md,
    minHeight: 44,
    justifyContent: 'center',
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  prepTag: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  prepTagText: {
    color: theme.colors.textSecondary,
  },
  editChipSelected: {
    backgroundColor: theme.colors.primaryLight,
    borderColor: theme.colors.primaryStrong,
  },
  editChipText: {
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    color: theme.colors.text,
  },
  section: {
    paddingHorizontal: theme.spacing.md,
    marginTop: theme.spacing.lg,
    gap: theme.spacing.sm,
  },
  sectionTitle: {
    fontSize: theme.fontSize.lg,
    fontWeight: '700',
    color: theme.colors.text,
  },
  progressCard: {
    backgroundColor: theme.colors.cardBackground,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing.md,
    gap: theme.spacing.md,
    ...theme.shadows.sm,
  },
  emptyCard: {
    backgroundColor: theme.colors.surface,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing.lg,
    gap: theme.spacing.sm,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.textSecondary,
  },
  safeToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  safeToggleActive: {
    borderColor: theme.colors.success,
    backgroundColor: theme.colors.success + '10',
  },
  safeIcon: {
    fontSize: 24,
  },
  safeInfo: {
    flex: 1,
    gap: 2,
  },
  safeToggleTitle: {
    fontSize: theme.fontSize.md,
    fontWeight: '600',
    color: theme.colors.text,
  },
  safeToggleDesc: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.textSecondary,
  },
  deleteButton: {
    padding: theme.spacing.md,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.error + '15',
    alignItems: 'center',
  },
  deleteText: {
    fontSize: theme.fontSize.md,
    fontWeight: '600',
    color: theme.colors.error,
  },
}));
