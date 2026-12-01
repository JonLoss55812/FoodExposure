import { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { View, Text, TextInput, ScrollView, Pressable, Alert, ActivityIndicator } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { eq, and } from 'drizzle-orm';
import { db } from '@/src/db/client';
import * as schema from '@/src/db/schema';
import { StageIndicator, ProgressBar, ExposureCard, EmptyState, Button } from '@/src/components';
import { useChildStore } from '@/src/stores/child-store';
import { useAuthStore } from '@/src/stores/auth-store';
import { useSettingsStore } from '@/src/stores/settings-store';
import { STAGE_CONFIG, STAGE_ORDER, CATEGORY_CONFIG, FOOD_CATEGORIES, PREPARATIONS, RATING_CONFIG, getCategoryConfig } from '@/src/lib/constants';
import type { ExposureStage, FoodCategory } from '@/src/lib/constants';
import { getNextStage, canBumpStage, getHighestStage } from '@/src/lib/stage';
import { getThresholdForProfile } from '@/src/lib/thresholds';
import { generateId, formatDate, isBeforeDateOfBirth, resolveCorrectedOccurredAt, toLocalDateInput } from '@/src/lib/utils';
import { deleteFoodCascade } from '@/src/lib/cascade-delete';
import { describeMergeOutcome, mergeFoods } from '@/src/lib/merge-foods';
import { findDuplicateFood } from '@/src/lib/food-partition';
import { foodSchema, exposureSchema } from '@/src/lib/validation';
import { createInFlightLatch } from '@/src/lib/in-flight';
import { EXPOSURES_NEWEST_FIRST, compareExposuresNewestFirst } from '@/src/lib/exposure-order';

// A render error here stays inside this screen, keeping the navigator (tab bar,
// modal dismiss) usable; see app/__tests__/route-error-boundaries.test.tsx.
export { RouteErrorBoundary as ErrorBoundary } from '@/src/components/RouteErrorBoundary';

type ExposureRow = Pick<
  typeof schema.exposures.$inferSelect,
  | 'id' | 'childId' | 'stage' | 'rating' | 'notes' | 'occurredAt' | 'createdAt'
  | 'mealType' | 'temperature' | 'texture' | 'setting'
>;

/** PREPARATIONS are stored lowercase; every surface displays them title-cased. */
const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** The four per-row exposure fields that are correctable in place. */
type ExposureEditField = 'stage' | 'rating' | 'notes' | 'date';

/** Which row's which field is currently open for editing, or being saved. */
type ExposureEdit = { id: string; field: ExposureEditField };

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
  // One open editor and one in-flight write across the whole history list,
  // rather than a pair of ids per field. Four fields on an exposure row are
  // correctable (v0.5.167-v0.5.171) and only one can ever be open or saving at
  // a time — `rowBusy` below disables every row action while any write is in
  // flight, precisely because the editors patch `exposuresList` instead of
  // reloading. Eight booleans-by-id encoded that invariant only by convention;
  // this pair makes it unrepresentable to have two rows open at once.
  const [editing, setEditing] = useState<ExposureEdit | null>(null);
  const [saving, setSaving] = useState<ExposureEdit | null>(null);
  const isEditing = (id: string, field: ExposureEditField) =>
    editing?.id === id && editing.field === field;
  const isSaving = (id: string, field: ExposureEditField) =>
    saving?.id === id && saving.field === field;
  /** Open this row's field, or close it if it is the one already open. */
  const toggleEditing = (id: string, field: ExposureEditField) =>
    setEditing((current) =>
      current?.id === id && current.field === field ? null : { id, field },
    );
  const [dateDraft, setDateDraft] = useState('');
  const [notesDraft, setNotesDraft] = useState('');
  const [nameDraft, setNameDraft] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [loading, setLoading] = useState(true);
  // Whose history is on screen (`undefined` until a load succeeds; `null` is a
  // real value, no child selected) and whether the last load failed. A failed
  // read is not a missing food, and after a child switch the list would pass
  // the previous child's rows off as this one's — the v0.5.282 rule.
  const [loadedChildId, setLoadedChildId] = useState<string | null | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  // `bumping`/`deleting` lag a render behind the tap; the latches are synchronous.
  const bumpLatch = useRef(createInFlightLatch()).current;
  const deleteLatch = useRef(createInFlightLatch()).current;
  const renameLatch = useRef(createInFlightLatch()).current;
  const mergeLatch = useRef(createInFlightLatch()).current;
  const categoryLatch = useRef(createInFlightLatch()).current;
  const prepLatch = useRef(createInFlightLatch()).current;
  const safeFoodLatch = useRef(createInFlightLatch()).current;
  const exposureLatch = useRef(createInFlightLatch()).current;
  // One latch for all four per-row editors: they are mutually exclusive by
  // construction (see `rowBusy`), so four separate latches only let a bug in
  // that gating go unnoticed.
  const rowEditLatch = useRef(createInFlightLatch()).current;

  const loadData = useCallback(async () => {
    if (!id || !familyId) {
      setLoading(false);
      return;
    }

    try {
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
      setLoadedChildId(selectedChildId);
      setLoadFailed(false);
    } catch (err) {
      setLoadFailed(true);
      console.error('Failed to load food detail:', err);
      Alert.alert('Error', 'Failed to load food details. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [id, familyId, selectedChildId]);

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

  /**
   * Correct a logged exposure's stage in place.
   *
   * v0.5.163 made an exposure deletable but not editable, so fixing a
   * mis-tapped stage meant delete-and-re-log — which discards the row's
   * original `createdAt` and every optional dimension the parent recorded
   * with it (rating, notes, meal, temperature, texture, setting). Stage is
   * the field that most needs correcting: it is what `getHighestStage`
   * reads, so one wrong tap can fix the food's highest reached level at a
   * stage the child never actually reached, which then drives the
   * "Bump to X" target and the dashboard's stage distribution.
   *
   * Same shape as the v0.5.160 category editor — stage is a closed enum, so
   * picking a chip *is* the commit and there is no separate Save step, and
   * re-picking the current stage is a no-op that just closes the row. Unlike
   * the v0.5.161 preparation editor there is no clear-on-re-tap: `stage` is
   * NOT NULL, so "unset" is not a legal persisted state.
   */
  const handleSelectExposureStage = async (exp: ExposureRow, next: ExposureStage) => {
    if (!rowEditLatch.tryAcquire()) return;

    if (next === exp.stage) {
      rowEditLatch.release();
      setEditing(null);
      return;
    }

    setSaving({ id: exp.id, field: 'stage' });
    try {
      await db.update(schema.exposures)
        .set({ stage: next })
        .where(eq(schema.exposures.id, exp.id));
      // Patch locally rather than reloading — this screen loads in a
      // useEffect, not on focus. Recomputing the highest stage is the
      // load-bearing half, in both directions: correcting the row that
      // established the highest stage downward must move the "Bump to X"
      // target back down, and correcting one upward must move it up.
      // Functional for the same reason as the delete: a concurrent bump's
      // reload must survive this patch (v0.5.207). `highestStage` is derived.
      setExposuresList((rows) =>
        rows.map((row) => (row.id === exp.id ? { ...row, stage: next } : row))
      );
      setEditing(null);
    } catch (err) {
      console.error('Failed to change exposure stage:', err);
      Alert.alert('Error', 'Failed to change stage. Please try again.');
      // Leave the row open so the retry is one tap rather than a re-open.
    } finally {
      rowEditLatch.release();
      setSaving(null);
    }
  };

  /**
   * Correct a logged exposure's **rating** in place (NEXT_STEPS gap #-1).
   *
   * v0.5.167 made stage correctable but left every other dimension only
   * fixable by delete-and-re-log, which discards the row's `createdAt` and
   * each optional dimension recorded alongside it. Rating is the next one
   * that matters: it is the only subjective signal in the schema, it drives
   * the Progress tab's "Avg Acceptance" gauge, and it is a column a feeding
   * therapist reads directly out of the CSV export. A mis-tapped "Refused"
   * on a exposure the child actually enjoyed is not distinguishable from a
   * real refusal once it is stored.
   *
   * Shape follows the v0.5.161 **preparation** editor rather than the
   * v0.5.160 category one, and that is the load-bearing difference:
   * `exposures.rating` is nullable, so "not recorded" is a legal persisted
   * state and has to stay reachable. Re-tapping the selected chip therefore
   * *clears* the rating to `null` (the v0.5.137 optional-chip deselect
   * contract) instead of being a no-op close. Without that a mis-tap would
   * be permanent all over again, which is the exact defect this closes.
   *
   * No `getHighestStage` recompute here — unlike stage, rating feeds no
   * derived value on this screen.
   */
  const handleSelectExposureRating = async (exp: ExposureRow, next: number) => {
    if (!rowEditLatch.tryAcquire()) return;

    const value = next === exp.rating ? null : next;

    setSaving({ id: exp.id, field: 'rating' });
    try {
      await db.update(schema.exposures)
        .set({ rating: value })
        .where(eq(schema.exposures.id, exp.id));
      // Patch locally rather than reloading — this screen loads in a
      // useEffect, not on focus, matching the other editors here.
      setExposuresList((rows) =>
        rows.map((row) => (row.id === exp.id ? { ...row, rating: value } : row)),
      );
      setEditing(null);
    } catch (err) {
      console.error('Failed to change exposure rating:', err);
      Alert.alert('Error', 'Failed to change rating. Please try again.');
      // Leave the row open so the retry is one tap rather than a re-open.
    } finally {
      rowEditLatch.release();
      setSaving(null);
    }
  };

  /**
   * Correct a logged exposure's **notes** in place (NEXT_STEPS gap #-1).
   *
   * Notes is the one free-text dimension on an exposure and the only place a
   * parent records *why* a session went the way it did — which is exactly the
   * context a feeding therapist reads in the CSV export. A typo, a note typed
   * against the wrong row, or a detail remembered afterwards was previously
   * only fixable by deleting the exposure and re-logging it, which discards
   * the row's `createdAt` and every other dimension recorded with it.
   *
   * Unlike the stage/rating chip rows this is free text, so it follows the
   * v0.5.145 **rename** editor instead: an inline TextInput with an explicit
   * Save, validated through `exposureSchema.shape.notes` rather than a
   * hand-rolled check, so the Log form and this editor agree on trim/max(500)
   * and the user sees the schema's own message.
   *
   * `notes` is nullable, so clearing is a legal outcome: the schema's
   * `optionalTrimmedText` maps a blank or whitespace-only draft to
   * `undefined`, which is persisted as `null`. A draft equal to the stored
   * value after trimming closes the editor without touching the DB.
   */
  const startEditingNotes = (exp: ExposureRow) => {
    setNotesDraft(exp.notes ?? '');
    setEditing({ id: exp.id, field: 'notes' });
  };

  const handleSaveNotes = async (exp: ExposureRow) => {
    if (!rowEditLatch.tryAcquire()) return;

    const parsed = exposureSchema.shape.notes.safeParse(notesDraft);
    if (!parsed.success) {
      rowEditLatch.release();
      Alert.alert('Invalid Notes', parsed.error.issues[0]?.message ?? 'Please shorten your notes.');
      return;
    }
    const value = parsed.data ?? null;
    if (value === (exp.notes ?? null)) {
      rowEditLatch.release();
      setEditing(null);
      return;
    }

    setSaving({ id: exp.id, field: 'notes' });
    try {
      await db.update(schema.exposures)
        .set({ notes: value })
        .where(eq(schema.exposures.id, exp.id));
      setExposuresList((rows) =>
        rows.map((row) => (row.id === exp.id ? { ...row, notes: value } : row)),
      );
      setEditing(null);
    } catch (err) {
      console.error('Failed to change exposure notes:', err);
      Alert.alert('Error', 'Failed to save notes. Please try again.');
      // Leave the editor open so the draft is not lost and the retry is one tap.
    } finally {
      rowEditLatch.release();
      setSaving(null);
    }
  };

  /**
   * Correct a logged exposure's date. `exposures.occurredAt` is NOT NULL, so
   * unlike notes (v0.5.169) and rating (v0.5.168) there is no clear-to-null
   * path — a blank draft resolves back to the stored instant and closes the
   * editor without touching the DB.
   *
   * The draft is validated by `exposureSchema.shape.occurredOn` (the same
   * format / not-future / not-older-than-MAX_BACKDATE_YEARS chain the Log
   * form's backdate field uses) and resolved by the pure
   * `resolveCorrectedOccurredAt`, which checks the draft against **the row's
   * own timestamp** first: a draft naming the day the row already carries
   * resolves back to the stored instant exactly, so re-saving an untouched
   * date keeps the row's time of day instead of snapping it to local midnight
   * (or to right now) and re-ordering the history under the parent. A draft
   * naming a different day resolves as the Log form would, so today means the
   * current time (v0.5.272).
   *
   * The list is ordered newest first (`occurredAt`, then `createdAt`), so unlike the other three
   * editors this one has to re-sort after the patch — otherwise the corrected
   * row stays where it was until the screen is reloaded.
   */
  const startEditingDate = (exp: ExposureRow) => {
    setDateDraft(toLocalDateInput(exp.occurredAt));
    setEditing({ id: exp.id, field: 'date' });
  };

  const handleSaveDate = async (exp: ExposureRow) => {
    if (!rowEditLatch.tryAcquire()) return;

    const parsed = exposureSchema.shape.occurredOn.safeParse(dateDraft);
    if (!parsed.success) {
      rowEditLatch.release();
      Alert.alert('Invalid Date', parsed.error.issues[0]?.message ?? 'Please enter a valid date.');
      return;
    }
    const stored = new Date(exp.occurredAt);
    const next = resolveCorrectedOccurredAt(parsed.data, stored);
    // Covers both no-ops in one check, deliberately: a draft naming the day
    // already stored, and a blank draft — `resolveCorrectedOccurredAt` returns
    // the row's own timestamp for both. There is no clear-to-null branch
    // because `occurredAt` is NOT NULL; "not recorded" is not a legal state
    // for this column.
    if (next.getTime() === stored.getTime()) {
      rowEditLatch.release();
      setEditing(null);
      return;
    }

    setSaving({ id: exp.id, field: 'date' });
    try {
      // The Log form's birth-date bound (v0.5.291). Read here rather than on
      // load: only a changed date needs it, and a failed read lands in the
      // catch below like a failed write. A missing child or date of birth
      // never blocks the save.
      const [child] = await db
        .select({ name: schema.children.name, dateOfBirth: schema.children.dateOfBirth })
        .from(schema.children)
        .where(eq(schema.children.id, exp.childId));
      if (child && isBeforeDateOfBirth(parsed.data, child.dateOfBirth)) {
        Alert.alert('Invalid Date', `Date is before ${child.name}'s date of birth.`);
        return;
      }
      await db.update(schema.exposures)
        .set({ occurredAt: next })
        .where(eq(schema.exposures.id, exp.id));
      setExposuresList((rows) =>
        rows
          .map((row) => (row.id === exp.id ? { ...row, occurredAt: next } : row))
          .sort(compareExposuresNewestFirst),
      );
      setEditing(null);
    } catch (err) {
      console.error('Failed to change exposure date:', err);
      Alert.alert('Error', 'Failed to save date. Please try again.');
      // Leave the editor open so the draft is not lost and the retry is one tap.
    } finally {
      rowEditLatch.release();
      setSaving(null);
    }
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
  const historyUnavailable = loadFailed && loadedChildId !== selectedChildId;
  const canBump = !!selectedChildId && !historyUnavailable && canBumpStage(highestStage);

  if (loading) {
    return (
      <View style={[styles.container, styles.centered]}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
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
        {loadFailed ? (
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
            <View key={exp.id}>
              <ExposureCard
                foodName={food.name}
                childName=""
                stage={exp.stage}
                rating={exp.rating ?? undefined}
                notes={exp.notes ?? undefined}
                occurredAt={new Date(exp.occurredAt)}
                mealType={exp.mealType ?? undefined}
                temperature={exp.temperature ?? undefined}
                texture={exp.texture ?? undefined}
                setting={exp.setting ?? undefined}
              />
              <View style={styles.exposureActions}>
                <Pressable
                  style={styles.exposureAction}
                  onPress={() => toggleEditing(exp.id, 'stage')}
                  disabled={rowBusy}
                  accessibilityRole="button"
                  accessibilityLabel={`Change stage of ${STAGE_CONFIG[exp.stage]?.label ?? exp.stage} exposure from ${formatDate(new Date(exp.occurredAt))}`}
                  accessibilityState={{
                    expanded: isEditing(exp.id, 'stage'),
                    disabled: rowBusy,
                    busy: isSaving(exp.id, 'stage'),
                  }}
                >
                  <Text style={styles.exposureActionText}>
                    {isSaving(exp.id, 'stage') ? 'Saving…' : 'Edit stage'}
                  </Text>
                </Pressable>
                <Pressable
                  style={styles.exposureAction}
                  onPress={() => toggleEditing(exp.id, 'rating')}
                  disabled={rowBusy}
                  accessibilityRole="button"
                  accessibilityLabel={`Change rating of ${STAGE_CONFIG[exp.stage]?.label ?? exp.stage} exposure from ${formatDate(new Date(exp.occurredAt))}`}
                  accessibilityState={{
                    expanded: isEditing(exp.id, 'rating'),
                    disabled: rowBusy,
                    busy: isSaving(exp.id, 'rating'),
                  }}
                >
                  <Text style={styles.exposureActionText}>
                    {isSaving(exp.id, 'rating') ? 'Saving…' : 'Edit rating'}
                  </Text>
                </Pressable>
                <Pressable
                  style={styles.exposureAction}
                  onPress={() =>
                    isEditing(exp.id, 'notes')
                      ? setEditing(null)
                      : startEditingNotes(exp)
                  }
                  disabled={rowBusy}
                  accessibilityRole="button"
                  accessibilityLabel={`Change notes of ${STAGE_CONFIG[exp.stage]?.label ?? exp.stage} exposure from ${formatDate(new Date(exp.occurredAt))}`}
                  accessibilityState={{
                    expanded: isEditing(exp.id, 'notes'),
                    disabled: rowBusy,
                    busy: isSaving(exp.id, 'notes'),
                  }}
                >
                  <Text style={styles.exposureActionText}>
                    {isSaving(exp.id, 'notes') ? 'Saving…' : 'Edit notes'}
                  </Text>
                </Pressable>
                <Pressable
                  style={styles.exposureAction}
                  onPress={() =>
                    isEditing(exp.id, 'date')
                      ? setEditing(null)
                      : startEditingDate(exp)
                  }
                  disabled={rowBusy}
                  accessibilityRole="button"
                  accessibilityLabel={`Change date of ${STAGE_CONFIG[exp.stage]?.label ?? exp.stage} exposure from ${formatDate(new Date(exp.occurredAt))}`}
                  accessibilityState={{
                    expanded: isEditing(exp.id, 'date'),
                    disabled: rowBusy,
                    busy: isSaving(exp.id, 'date'),
                  }}
                >
                  <Text style={styles.exposureActionText}>
                    {isSaving(exp.id, 'date') ? 'Saving…' : 'Edit date'}
                  </Text>
                </Pressable>
                <Pressable
                  style={styles.exposureDelete}
                  onPress={() => handleDeleteExposure(exp)}
                  disabled={rowBusy}
                  accessibilityRole="button"
                  accessibilityLabel={`Delete ${STAGE_CONFIG[exp.stage]?.label ?? exp.stage} exposure from ${formatDate(new Date(exp.occurredAt))}`}
                  accessibilityState={{
                    disabled: rowBusy,
                    busy: deletingExposureId === exp.id,
                  }}
                >
                  <Text style={styles.exposureDeleteText}>
                    {deletingExposureId === exp.id ? 'Deleting…' : 'Delete'}
                  </Text>
                </Pressable>
              </View>
              {isEditing(exp.id, 'stage') && (
                <View style={styles.editChipRow}>
                  {STAGE_ORDER.map((value) => {
                    const config = STAGE_CONFIG[value];
                    const isSelected = value === exp.stage;
                    return (
                      <Pressable
                        key={value}
                        style={[
                          styles.editChip,
                          isSelected && {
                            backgroundColor: config.color + '20',
                            borderColor: config.color,
                          },
                        ]}
                        onPress={() => handleSelectExposureStage(exp, value)}
                        disabled={rowBusy}
                        accessibilityRole="button"
                        accessibilityLabel={`Set stage: ${config.label}`}
                        accessibilityState={{
                          selected: isSelected,
                          disabled: rowBusy,
                        }}
                      >
                        <Text style={styles.editChipText}>
                          {config.icon} {config.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
              {isEditing(exp.id, 'rating') && (
                <View style={styles.editChipRow}>
                  {RATING_CONFIG.map((option) => {
                    const isSelected = option.value === exp.rating;
                    return (
                      <Pressable
                        key={option.value}
                        style={[
                          styles.editChip,
                          isSelected && {
                            backgroundColor: theme.colors.primaryLight,
                            borderColor: theme.colors.primaryStrong,
                          },
                        ]}
                        onPress={() => handleSelectExposureRating(exp, option.value)}
                        disabled={rowBusy}
                        accessibilityRole="button"
                        accessibilityLabel={`Set rating: ${option.label}`}
                        accessibilityState={{
                          selected: isSelected,
                          disabled: rowBusy,
                        }}
                      >
                        <Text style={styles.editChipText}>
                          {option.emoji} {option.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
              {isEditing(exp.id, 'date') && (
                <View style={styles.notesEditor}>
                  <TextInput
                    style={styles.notesInput}
                    value={dateDraft}
                    onChangeText={setDateDraft}
                    maxLength={10}
                    autoCapitalize="none"
                    autoFocus
                    accessibilityLabel="Exposure date"
                    placeholder="YYYY-MM-DD"
                    placeholderTextColor={theme.colors.textTertiary}
                  />
                  <View style={styles.notesEditorActions}>
                    <Pressable
                      style={styles.textAction}
                      onPress={() => handleSaveDate(exp)}
                      disabled={rowBusy}
                      accessibilityRole="button"
                      accessibilityLabel="Save exposure date"
                      accessibilityState={{ disabled: rowBusy, busy: isSaving(exp.id, 'date') }}
                    >
                      <Text style={styles.renameAction}>
                        {isSaving(exp.id, 'date') ? 'Saving…' : 'Save'}
                      </Text>
                    </Pressable>
                    <Pressable
                      style={styles.textAction}
                      onPress={() => setEditing(null)}
                      disabled={rowBusy}
                      accessibilityRole="button"
                      accessibilityLabel="Cancel editing exposure date"
                    >
                      <Text style={styles.renameCancel}>Cancel</Text>
                    </Pressable>
                  </View>
                </View>
              )}
              {isEditing(exp.id, 'notes') && (
                <View style={styles.notesEditor}>
                  <TextInput
                    style={styles.notesInput}
                    value={notesDraft}
                    onChangeText={setNotesDraft}
                    multiline
                    numberOfLines={3}
                    maxLength={500}
                    autoFocus
                    accessibilityLabel="Exposure notes"
                    placeholder="Notes (leave blank to clear)"
                    placeholderTextColor={theme.colors.textTertiary}
                  />
                  <View style={styles.notesEditorActions}>
                    <Pressable
                      style={styles.textAction}
                      onPress={() => handleSaveNotes(exp)}
                      disabled={rowBusy}
                      accessibilityRole="button"
                      accessibilityLabel="Save exposure notes"
                      accessibilityState={{ disabled: rowBusy, busy: isSaving(exp.id, 'notes') }}
                    >
                      <Text style={styles.renameAction}>
                        {isSaving(exp.id, 'notes') ? 'Saving…' : 'Save'}
                      </Text>
                    </Pressable>
                    <Pressable
                      style={styles.textAction}
                      onPress={() => setEditing(null)}
                      disabled={rowBusy}
                      accessibilityRole="button"
                      accessibilityLabel="Cancel editing exposure notes"
                    >
                      <Text style={styles.renameCancel}>Cancel</Text>
                    </Pressable>
                  </View>
                </View>
              )}
            </View>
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
  notesEditor: {
    marginTop: theme.spacing.sm,
    gap: theme.spacing.sm,
  },
  notesInput: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    padding: theme.spacing.md,
    fontSize: theme.fontSize.md,
    color: theme.colors.text,
    minHeight: 80,
    textAlignVertical: 'top',
  },
  notesEditorActions: {
    flexDirection: 'row',
    gap: theme.spacing.lg,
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
  exposureActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: theme.spacing.sm,
  },
  exposureAction: {
    alignSelf: 'flex-end',
    paddingHorizontal: theme.spacing.md,
    minHeight: 44,
    justifyContent: 'center',
  },
  exposureActionText: {
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    color: theme.colors.primaryStrong,
  },
  exposureDelete: {
    alignSelf: 'flex-end',
    paddingHorizontal: theme.spacing.sm,
    paddingVertical: theme.spacing.xs,
    marginTop: -theme.spacing.xs,
    marginBottom: theme.spacing.sm,
    minHeight: 44,
    justifyContent: 'center',
  },
  exposureDeleteText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.error,
    fontWeight: '600',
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
