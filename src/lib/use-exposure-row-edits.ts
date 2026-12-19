import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Alert } from 'react-native';
import { eq } from 'drizzle-orm';
import { db } from '@/src/db/client';
import * as schema from '@/src/db/schema';
import type { ExposureEditField } from '@/src/components/ExposureHistoryRow';
import { STAGE_CONFIG, type ExposureStage } from '@/src/lib/constants';
import {
  formatDate,
  isBeforeDateOfBirth,
  resolveCorrectedOccurredAt,
  toLocalDateInput,
} from '@/src/lib/utils';
import { exposureSchema } from '@/src/lib/validation';
import { createInFlightLatch } from '@/src/lib/in-flight';
import { compareExposuresNewestFirst } from '@/src/lib/exposure-order';

/** The exposure columns the food-detail history list reads and edits. */
export type ExposureHistoryEntry = Pick<
  typeof schema.exposures.$inferSelect,
  | 'id' | 'childId' | 'stage' | 'rating' | 'notes' | 'occurredAt' | 'createdAt'
  | 'mealType' | 'temperature' | 'texture' | 'setting'
>;
type ExposureRow = ExposureHistoryEntry;

/** Which row's which field is currently open for editing, or being saved. */
type ExposureEdit = { id: string; field: ExposureEditField };

/**
 * The per-row writes on the food-detail history list — the four editors
 * (stage, rating, notes, date) and the single-exposure delete — lifted out of
 * `app/food/[id].tsx` (NEXT_STEPS C1). The screen owns the list; this owns
 * which row is open, the drafts, the latches and the writes, and patches the
 * list through `setExposuresList`. The food-level writes (rename, category,
 * bump, merge, Delete Food) stay on the screen.
 */
export function useExposureRowEdits(
  setExposuresList: Dispatch<SetStateAction<ExposureRow[]>>,
) {
  // One open editor and one in-flight write across the whole history list,
  // rather than a pair of ids per field. Four fields on an exposure row are
  // correctable (v0.5.167-v0.5.171) and only one can ever be open or saving at
  // a time — `rowBusy` (returned below) disables every row action while any write is in
  // flight, precisely because the editors patch `exposuresList` instead of
  // reloading. Eight booleans-by-id encoded that invariant only by convention;
  // this pair makes it unrepresentable to have two rows open at once.
  const [editing, setEditing] = useState<ExposureEdit | null>(null);
  const [saving, setSaving] = useState<ExposureEdit | null>(null);
  /**
   * Open a row's field, or close it if it is the one already open. Opening
   * notes or date seeds the draft from the stored value.
   */
  const toggleEditor = (exp: ExposureRow, field: ExposureEditField) => {
    if (editing?.id === exp.id && editing.field === field) {
      setEditing(null);
    } else if (field === 'notes') {
      startEditingNotes(exp);
    } else if (field === 'date') {
      startEditingDate(exp);
    } else {
      setEditing({ id: exp.id, field });
    }
  };
  const [dateDraft, setDateDraft] = useState('');
  const [notesDraft, setNotesDraft] = useState('');
  // One latch for all four per-row editors: they are mutually exclusive by
  // construction (see `rowBusy`), so four separate latches only let a bug in
  // that gating go unnoticed.
  const rowEditLatch = useRef(createInFlightLatch()).current;
  const deleteLatch = useRef(createInFlightLatch()).current;
  const [deletingId, setDeletingId] = useState<string | null>(null);

  /**
   * The write half shared by the four row editors. The caller has already
   * acquired `rowEditLatch` and handled its own no-op and validation returns;
   * this releases the latch on every path from here. `beforeWrite` runs inside
   * the try, so a failed read in it is reported like a failed write; returning
   * false abandons the save with the editor left open. A changed date re-sorts
   * the list, which is ordered newest first.
   */
  const saveExposureField = async (
    exp: ExposureRow,
    field: ExposureEditField,
    patch: Partial<Pick<ExposureRow, 'stage' | 'rating' | 'notes' | 'occurredAt'>>,
    failure: { log: string; alert: string },
    beforeWrite?: () => Promise<boolean>,
  ) => {
    setSaving({ id: exp.id, field });
    try {
      if (beforeWrite && !(await beforeWrite())) return;
      await db.update(schema.exposures)
        .set(patch)
        .where(eq(schema.exposures.id, exp.id));
      // Patch locally rather than reloading — this screen loads in a
      // useEffect, not on focus. Functional so a concurrent bump's reload
      // survives the patch (v0.5.207); `highestStage` is derived, so a stage
      // correction moves the "Bump to X" target in either direction.
      setExposuresList((rows) => {
        const patched = rows.map((row) => (row.id === exp.id ? { ...row, ...patch } : row));
        return 'occurredAt' in patch ? patched.sort(compareExposuresNewestFirst) : patched;
      });
      setEditing(null);
    } catch (err) {
      console.error(`Failed to change exposure ${failure.log}:`, err);
      Alert.alert('Error', `${failure.alert} Please try again.`);
      // Leave the row open so the draft survives and the retry is one tap.
    } finally {
      rowEditLatch.release();
      setSaving(null);
    }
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

    await saveExposureField(exp, 'stage', { stage: next }, {
      log: 'stage',
      alert: 'Failed to change stage.',
    });
  };

  /**
   * Correct a logged exposure's **rating** in place (v0.5.168).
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

    await saveExposureField(exp, 'rating', { rating: value }, {
      log: 'rating',
      alert: 'Failed to change rating.',
    });
  };

  /**
   * Correct a logged exposure's **notes** in place (v0.5.169).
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

    await saveExposureField(exp, 'notes', { notes: value }, {
      log: 'notes',
      alert: 'Failed to save notes.',
    });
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

    const stored = new Date(exp.occurredAt);
    // Both no-ops close before validation: a blank draft, and a draft naming
    // the day already stored. Validating first would reject re-saving a row
    // older than the schema's 2-year bound, which is for new dates only.
    // There is no clear-to-null branch because `occurredAt` is NOT NULL; "not
    // recorded" is not a legal state for this column. Compared as strings, not
    // via `resolveCorrectedOccurredAt`, which also returns `stored` for
    // unparseable input and so would close on a typo.
    const draft = dateDraft.trim();
    if (!draft || draft === toLocalDateInput(stored)) {
      rowEditLatch.release();
      setEditing(null);
      return;
    }

    const parsed = exposureSchema.shape.occurredOn.safeParse(draft);
    if (!parsed.success) {
      rowEditLatch.release();
      Alert.alert('Invalid Date', parsed.error.issues[0]?.message ?? 'Please enter a valid date.');
      return;
    }
    const next = resolveCorrectedOccurredAt(parsed.data, stored);

    const draftDay = parsed.data;
    await saveExposureField(exp, 'date', { occurredAt: next }, {
      log: 'date',
      alert: 'Failed to save date.',
    }, async () => {
      // The Log form's birth-date bound (v0.5.291). Read here rather than on
      // load: only a changed date needs it, and a failed read is reported like
      // a failed write. A missing child or date of birth never blocks the save.
      const [child] = await db
        .select({ name: schema.children.name, dateOfBirth: schema.children.dateOfBirth })
        .from(schema.children)
        .where(eq(schema.children.id, exp.childId));
      if (child && isBeforeDateOfBirth(draftDay, child.dateOfBirth)) {
        Alert.alert('Invalid Date', `Date is before ${child.name}'s date of birth.`);
        return false;
      }
      return true;
    });
  };

  /**
   * Remove a single mis-logged exposure. Without this the only removal path is
   * the v0.5.138 Delete Food cascade, which discards every exposure for the food
   * across every child — so correcting one double-tap cost the whole history the
   * acceptance threshold is counted from. The latch is acquired inside the
   * confirm callback, not here (the CLAUDE.md confirm-dialog rule).
   */
  const handleDeleteExposure = (exp: ExposureRow, foodName: string) => {
    if (deleteLatch.busy) return;
    const when = formatDate(new Date(exp.occurredAt));
    Alert.alert(
      'Delete Exposure?',
      `This ${STAGE_CONFIG[exp.stage]?.label ?? exp.stage} exposure of ${foodName}` +
        `${when ? ` from ${when}` : ''} will be permanently deleted.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            if (!deleteLatch.tryAcquire()) return;
            setDeletingId(exp.id);
            try {
              await db.delete(schema.exposures).where(eq(schema.exposures.id, exp.id));
              // Patch locally rather than reloading — this screen loads in a
              // useEffect, not on focus. `highestStage` is derived from the
              // list, so deleting the row that established it moves the
              // "Bump to X" target back down.
              // Functional: the one-tap Bump is not gated by `rowBusy` and
              // reloads the list, so a list captured when this delete started
              // would drop a bump that landed in between (v0.5.207).
              setExposuresList((rows) => rows.filter((row) => row.id !== exp.id));
            } catch (err) {
              console.error('Failed to delete exposure:', err);
              Alert.alert('Error', 'Failed to delete exposure. Please try again.');
            } finally {
              deleteLatch.release();
              setDeletingId(null);
            }
          },
        },
      ]
    );
  };

  return {
    editing,
    saving,
    dateDraft,
    notesDraft,
    setDateDraft,
    setNotesDraft,
    toggleEditor,
    closeEditor: () => setEditing(null),
    selectStage: handleSelectExposureStage,
    selectRating: handleSelectExposureRating,
    saveNotes: handleSaveNotes,
    saveDate: handleSaveDate,
    deletingId,
    deleteRow: handleDeleteExposure,
    /**
     * Any in-flight per-row write disables every row action. The editors patch
     * `exposuresList` rather than reloading, so two concurrent writes would race
     * on the same list and one would clobber the other with no on-screen cue.
     */
    rowBusy: deletingId !== null || saving !== null,
  };
}
