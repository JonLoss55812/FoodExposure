/**
 * `useExposureRowEdits` against real SQL. The food-detail screen tests drive
 * these writes through `createMockDb()`, which never evaluates a `where` — so a
 * row write that matched every exposure, or a date-of-birth read keyed on the
 * wrong child, would pass there. Here the rows left in SQLite are the assertion.
 */
import { useState } from 'react';
import { Alert } from 'react-native';
import { act, renderHook } from '@testing-library/react';
import { eq } from 'drizzle-orm';

import * as schema from '@/src/db/schema';
import { createSqliteDb, seedTwoFamilies } from '@/src/test-utils/sqlite-db';
import { toLocalDateInput } from '@/src/lib/utils';
import { useExposureRowEdits, type ExposureHistoryEntry } from '../use-exposure-row-edits';

let mockSqlite: ReturnType<typeof createSqliteDb>;

jest.mock('@/src/db/client', () => ({
  get db() {
    return mockSqlite.db;
  },
}));

const selectRows = () =>
  mockSqlite.db
    .select({
      id: schema.exposures.id,
      childId: schema.exposures.childId,
      stage: schema.exposures.stage,
      rating: schema.exposures.rating,
      notes: schema.exposures.notes,
      occurredAt: schema.exposures.occurredAt,
      createdAt: schema.exposures.createdAt,
      mealType: schema.exposures.mealType,
      temperature: schema.exposures.temperature,
      texture: schema.exposures.texture,
      setting: schema.exposures.setting,
    })
    .from(schema.exposures)
    .where(eq(schema.exposures.foodId, 'apple'));

/** The raw column across every exposure, keyed by id, for "only one row moved". */
const column = (name: string) =>
  Object.fromEntries(
    (mockSqlite.raw.prepare(`SELECT id, ${name} AS v FROM exposures ORDER BY id`).all() as {
      id: string;
      v: unknown;
    }[]).map((r) => [r.id, r.v])
  );

async function setup() {
  const initial = await selectRows();
  const hook = renderHook(() => {
    const [list, setList] = useState<ExposureHistoryEntry[]>(initial);
    return { list, ...useExposureRowEdits(setList) };
  });
  const row = (id: string) => hook.result.current.list.find((r) => r.id === id)!;
  return { ...hook, row };
}

const daysAgo = (n: number) => toLocalDateInput(new Date(Date.now() - n * 86_400_000));

let alertSpy: jest.SpyInstance;

beforeEach(() => {
  mockSqlite = createSqliteDb();
  seedTwoFamilies(mockSqlite.raw);
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  alertSpy.mockRestore();
});

describe('useExposureRowEdits over real SQL', () => {
  it('a stage correction writes only the edited exposure', async () => {
    const { result, row } = await setup();
    await act(() => result.current.selectStage(row('e1'), 'eat'));
    expect(column('stage')).toEqual({ e1: 'eat', e2: 'smell', e3: 'eat', e9: 'eat' });
    expect(row('e1').stage).toBe('eat');
  });

  it('re-picking the current stage writes nothing, closes the row, and releases the latch', async () => {
    const { result, row } = await setup();
    // Rewriting the same value leaves no trace in the rows, so watch the call.
    const updateSpy = jest.spyOn(mockSqlite.db, 'update');
    act(() => result.current.toggleEditor(row('e2'), 'stage'));
    await act(() => result.current.selectStage(row('e2'), 'smell'));
    expect(updateSpy).not.toHaveBeenCalled();
    expect(result.current.editing).toBeNull();

    // The latch is shared by every row's editors, so a no-op that kept it
    // would swallow every later correction on the screen.
    await act(() => result.current.selectStage(row('e2'), 'touch'));
    expect(column('stage').e2).toBe('touch');
  });

  it('a failed stage write alerts, leaves the row as it was, and stays retryable', async () => {
    const { result, row } = await setup();
    act(() => result.current.toggleEditor(row('e1'), 'stage'));
    // A CHECK violation: the stage enum is enforced in SQL, not just in TypeScript.
    await act(() => result.current.selectStage(row('e1'), 'not-a-stage' as never));
    expect(alertSpy).toHaveBeenCalledWith('Error', 'Failed to change stage. Please try again.');
    // No optimistic patch, in SQLite or in the list the screen renders.
    expect(column('stage').e1).toBe('touch');
    expect(row('e1').stage).toBe('touch');
    // Left open so the retry is one tap, and not stuck on "saving".
    expect(result.current.editing).toEqual({ id: 'e1', field: 'stage' });
    expect(result.current.saving).toBeNull();

    await act(() => result.current.selectStage(row('e1'), 'taste'));
    expect(column('stage').e1).toBe('taste');
    expect(result.current.editing).toBeNull();
  });

  it('a rating correction writes only the edited exposure', async () => {
    const { result, row } = await setup();
    await act(() => result.current.selectRating(row('e2'), 4));
    expect(column('rating')).toEqual({ e1: null, e2: 4, e3: null, e9: null });
  });

  it('re-picking the current rating clears only that row to null', async () => {
    mockSqlite.raw.exec(`UPDATE exposures SET rating = 3 WHERE id IN ('e1', 'e2')`);
    const { result, row } = await setup();
    await act(() => result.current.selectRating(row('e2'), 3));
    // rating is nullable: a re-tap is the only way back to "not recorded".
    expect(column('rating')).toEqual({ e1: 3, e2: null, e3: null, e9: null });
    expect(row('e2').rating).toBeNull();
  });

  it('a failed rating write alerts, leaves the row as it was, and stays retryable', async () => {
    mockSqlite.raw.exec(`UPDATE exposures SET rating = 2 WHERE id = 'e1'`);
    const { result, row } = await setup();
    act(() => result.current.toggleEditor(row('e1'), 'rating'));
    // CHECK(rating BETWEEN 1 AND 5) rejects it in SQL.
    await act(() => result.current.selectRating(row('e1'), 9));
    expect(alertSpy).toHaveBeenCalledWith('Error', 'Failed to change rating. Please try again.');
    expect(column('rating').e1).toBe(2);
    expect(row('e1').rating).toBe(2);
    expect(result.current.editing).toEqual({ id: 'e1', field: 'rating' });
    expect(result.current.saving).toBeNull();

    await act(() => result.current.selectRating(row('e1'), 5));
    expect(column('rating').e1).toBe(5);
    expect(result.current.editing).toBeNull();
  });

  it('a notes correction writes only the edited exposure', async () => {
    const { result, row } = await setup();
    act(() => result.current.toggleEditor(row('e1'), 'notes'));
    act(() => result.current.setNotesDraft('  licked it  '));
    await act(() => result.current.saveNotes(row('e1')));
    expect(column('notes')).toEqual({ e1: 'licked it', e2: null, e3: null, e9: null });
  });

  it('a blanked notes draft clears only that row to null', async () => {
    mockSqlite.raw.exec(`UPDATE exposures SET notes = 'gagged' WHERE id IN ('e1', 'e3')`);
    const { result, row } = await setup();
    act(() => result.current.toggleEditor(row('e1'), 'notes'));
    expect(result.current.notesDraft).toBe('gagged');
    act(() => result.current.setNotesDraft('   '));
    await act(() => result.current.saveNotes(row('e1')));
    // Never '' for "not recorded" (CLAUDE.md conventions).
    expect(column('notes')).toEqual({ e1: null, e2: null, e3: 'gagged', e9: null });
    expect(row('e1').notes).toBeNull();
    expect(result.current.editing).toBeNull();
  });

  it('a notes draft equal to the stored note after trimming writes nothing and releases the latch', async () => {
    mockSqlite.raw.exec(`UPDATE exposures SET notes = 'licked it' WHERE id = 'e1'`);
    const { result, row } = await setup();
    const updateSpy = jest.spyOn(mockSqlite.db, 'update');
    act(() => result.current.toggleEditor(row('e1'), 'notes'));
    act(() => result.current.setNotesDraft('  licked it '));
    await act(() => result.current.saveNotes(row('e1')));
    expect(updateSpy).not.toHaveBeenCalled();
    expect(result.current.editing).toBeNull();
    updateSpy.mockRestore();

    act(() => result.current.toggleEditor(row('e2'), 'notes'));
    act(() => result.current.setNotesDraft('sniffed'));
    await act(() => result.current.saveNotes(row('e2')));
    expect(column('notes').e2).toBe('sniffed');
  });

  it('an over-long note is rejected by the schema, writes nothing, and stays retryable', async () => {
    const { result, row } = await setup();
    act(() => result.current.toggleEditor(row('e1'), 'notes'));
    act(() => result.current.setNotesDraft('x'.repeat(501)));
    await act(() => result.current.saveNotes(row('e1')));
    expect(alertSpy).toHaveBeenCalledWith('Invalid Notes', expect.any(String));
    expect(column('notes').e1).toBeNull();
    expect(result.current.editing).toEqual({ id: 'e1', field: 'notes' });

    act(() => result.current.setNotesDraft('x'.repeat(500)));
    await act(() => result.current.saveNotes(row('e1')));
    expect(column('notes').e1).toBe('x'.repeat(500));
  });

  it('a failed notes write alerts, keeps the draft open, and stays retryable', async () => {
    // There is no CHECK on notes, so make SQLite itself refuse the write.
    mockSqlite.raw.exec(`
      CREATE TRIGGER refuse_notes BEFORE UPDATE OF notes ON exposures
      BEGIN SELECT RAISE(ABORT, 'refused'); END;
    `);
    const { result, row } = await setup();
    act(() => result.current.toggleEditor(row('e1'), 'notes'));
    act(() => result.current.setNotesDraft('spat it out'));
    await act(() => result.current.saveNotes(row('e1')));
    expect(alertSpy).toHaveBeenCalledWith('Error', 'Failed to save notes. Please try again.');
    expect(column('notes').e1).toBeNull();
    expect(row('e1').notes).toBeNull();
    expect(result.current.editing).toEqual({ id: 'e1', field: 'notes' });
    expect(result.current.notesDraft).toBe('spat it out');
    expect(result.current.saving).toBeNull();

    mockSqlite.raw.exec('DROP TRIGGER refuse_notes');
    await act(() => result.current.saveNotes(row('e1')));
    expect(column('notes').e1).toBe('spat it out');
    expect(result.current.editing).toBeNull();
  });

  it("a date correction is checked against the row's own child, not another", async () => {
    // e1 belongs to Emma (born long ago), e2 to Leo (born today). The same
    // corrected day is fine for Emma's row and before Leo's date of birth.
    mockSqlite.raw.exec(`
      UPDATE children SET date_of_birth = '2020-01-01' WHERE id = 'c1';
      UPDATE children SET date_of_birth = '${daysAgo(0)}' WHERE id = 'c2';
    `);
    const day = daysAgo(5);
    const { result, row } = await setup();

    act(() => result.current.toggleEditor(row('e2'), 'date'));
    act(() => result.current.setDateDraft(day));
    await act(() => result.current.saveDate(row('e2')));
    expect(alertSpy).toHaveBeenCalledWith('Invalid Date', "Date is before Leo's date of birth.");
    expect(column('occurred_at').e2).toBe(11);
    expect(result.current.editing).toEqual({ id: 'e2', field: 'date' });

    act(() => result.current.toggleEditor(row('e1'), 'date'));
    act(() => result.current.setDateDraft(day));
    await act(() => result.current.saveDate(row('e1')));
    const stored = column('occurred_at');
    expect(toLocalDateInput(new Date((stored.e1 as number) * 1000))).toBe(day);
    expect(stored).toMatchObject({ e2: 11, e3: 12, e9: 13 });
    expect(result.current.editing).toBeNull();
  });

  it('a blank or same-day date draft writes nothing, even on a row older than the schema allows', async () => {
    // The seeded rows sit at 1970 — far past the 2-year backdate bound, so a
    // validate-first ordering would reject re-saving them.
    const { result, row } = await setup();
    const updateSpy = jest.spyOn(mockSqlite.db, 'update');
    for (const draft of ['  ', toLocalDateInput(new Date(10_000))]) {
      act(() => result.current.toggleEditor(row('e1'), 'date'));
      act(() => result.current.setDateDraft(draft));
      await act(() => result.current.saveDate(row('e1')));
      expect(result.current.editing).toBeNull();
    }
    expect(updateSpy).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
    updateSpy.mockRestore();

    // The latch came back each time.
    const day = daysAgo(3);
    act(() => result.current.toggleEditor(row('e1'), 'date'));
    act(() => result.current.setDateDraft(day));
    await act(() => result.current.saveDate(row('e1')));
    expect(toLocalDateInput(new Date((column('occurred_at').e1 as number) * 1000))).toBe(day);
  });

  it('a future date is rejected by the schema, writes nothing, and stays open', async () => {
    const { result, row } = await setup();
    act(() => result.current.toggleEditor(row('e1'), 'date'));
    act(() => result.current.setDateDraft(daysAgo(-2)));
    await act(() => result.current.saveDate(row('e1')));
    expect(alertSpy).toHaveBeenCalledWith('Invalid Date', expect.any(String));
    expect(column('occurred_at').e1).toBe(10);
    expect(result.current.editing).toEqual({ id: 'e1', field: 'date' });
  });

  it('a failed date write alerts, leaves the row and order as they were, and stays retryable', async () => {
    mockSqlite.raw.exec(`
      CREATE TRIGGER refuse_date BEFORE UPDATE OF occurred_at ON exposures
      BEGIN SELECT RAISE(ABORT, 'refused'); END;
    `);
    const { result, row } = await setup();
    const order = result.current.list.map((r) => r.id);
    const day = daysAgo(1);
    act(() => result.current.toggleEditor(row('e2'), 'date'));
    act(() => result.current.setDateDraft(day));
    await act(() => result.current.saveDate(row('e2')));
    expect(alertSpy).toHaveBeenCalledWith('Error', 'Failed to save date. Please try again.');
    expect(column('occurred_at').e2).toBe(11);
    expect(result.current.list.map((r) => r.id)).toEqual(order);
    expect(result.current.editing).toEqual({ id: 'e2', field: 'date' });
    expect(result.current.dateDraft).toBe(day);
    expect(result.current.saving).toBeNull();

    mockSqlite.raw.exec('DROP TRIGGER refuse_date');
    await act(() => result.current.saveDate(row('e2')));
    expect(toLocalDateInput(new Date((column('occurred_at').e2 as number) * 1000))).toBe(day);
    // The list starts as [e1, e2]; e2 is now the newest, so it moves to the top.
    expect(order).toEqual(['e1', 'e2']);
    expect(result.current.list.map((r) => r.id)).toEqual(['e2', 'e1']);
    expect(result.current.editing).toBeNull();
  });

  it('deleting one exposure removes only that row, from SQLite and the list', async () => {
    const { result, row } = await setup();
    act(() => result.current.deleteRow(row('e1'), 'Apple'));
    expect(alertSpy).toHaveBeenCalledWith(
      'Delete Exposure?',
      expect.stringContaining('Touch exposure of Apple'),
      expect.any(Array)
    );
    const buttons = alertSpy.mock.calls[0][2] as { text: string; onPress?: () => Promise<void> }[];
    await act(() => buttons.find((b) => b.text === 'Delete')!.onPress!());

    expect(mockSqlite.ids('exposures')).toEqual(['e2', 'e3', 'e9']);
    expect(result.current.list.map((r) => r.id)).toEqual(['e2']);
    expect(result.current.deletingId).toBeNull();
    expect(result.current.rowBusy).toBe(false);
  });

  it('cancelling the delete confirm writes nothing', async () => {
    const { result, row } = await setup();
    act(() => result.current.deleteRow(row('e1'), 'Apple'));
    const buttons = alertSpy.mock.calls[0][2] as { text: string; onPress?: () => void }[];
    const cancel = buttons.find((b) => b.text === 'Cancel')!;
    await act(async () => cancel.onPress?.());

    expect(mockSqlite.ids('exposures')).toEqual(['e1', 'e2', 'e3', 'e9']);
    expect(result.current.list.map((r) => r.id)).toEqual(['e1', 'e2']);
    expect(result.current.deletingId).toBeNull();
  });

  it('a failed delete alerts, keeps the row in SQLite and the list, and stays retryable', async () => {
    mockSqlite.raw.exec(`
      CREATE TRIGGER refuse_delete BEFORE DELETE ON exposures
      BEGIN SELECT RAISE(ABORT, 'refused'); END;
    `);
    const { result, row } = await setup();
    const confirmDelete = async (call: number) => {
      const buttons = alertSpy.mock.calls[call][2] as {
        text: string;
        onPress?: () => Promise<void>;
      }[];
      await act(() => buttons.find((b) => b.text === 'Delete')!.onPress!());
    };

    act(() => result.current.deleteRow(row('e1'), 'Apple'));
    await confirmDelete(0);
    expect(alertSpy).toHaveBeenLastCalledWith('Error', 'Failed to delete exposure. Please try again.');
    // No optimistic removal, in SQLite or in the list the screen renders.
    expect(mockSqlite.ids('exposures')).toEqual(['e1', 'e2', 'e3', 'e9']);
    expect(result.current.list.map((r) => r.id)).toEqual(['e1', 'e2']);
    expect(result.current.deletingId).toBeNull();

    // The latch is released in `finally`, so the retry opens a confirm and lands.
    mockSqlite.raw.exec('DROP TRIGGER refuse_delete');
    act(() => result.current.deleteRow(row('e1'), 'Apple'));
    expect(alertSpy).toHaveBeenCalledTimes(3);
    await confirmDelete(2);
    expect(mockSqlite.ids('exposures')).toEqual(['e2', 'e3', 'e9']);
    expect(result.current.list.map((r) => r.id)).toEqual(['e2']);
  });
});
