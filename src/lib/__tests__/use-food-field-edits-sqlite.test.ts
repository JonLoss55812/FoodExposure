/**
 * `useFoodFieldEdits` against real SQL. The food-detail screen tests drive
 * these writes through `createMockDb()`, which never evaluates a `where` — so
 * an UPDATE that rewrote every food in every family would pass there. Here the
 * rows left in SQLite are the assertion.
 */
import { useState } from 'react';
import { Alert } from 'react-native';
import { act, renderHook } from '@testing-library/react';
import { eq } from 'drizzle-orm';

import * as schema from '@/src/db/schema';
import { createSqliteDb, seedTwoFamilies } from '@/src/test-utils/sqlite-db';
import { useFoodFieldEdits } from '../use-food-field-edits';

let mockSqlite: ReturnType<typeof createSqliteDb>;

jest.mock('@/src/db/client', () => ({
  get db() {
    return mockSqlite.db;
  },
}));

type FoodRow = typeof schema.foods.$inferSelect;

/** The raw column across every food, keyed by id, for "only one row moved". */
const column = (name: string) =>
  Object.fromEntries(
    (mockSqlite.raw.prepare(`SELECT id, ${name} AS v FROM foods ORDER BY id`).all() as {
      id: string;
      v: unknown;
    }[]).map((r) => [r.id, r.v])
  );

async function setup(id = 'apple') {
  const [initial] = await mockSqlite.db.select().from(schema.foods).where(eq(schema.foods.id, id));
  const hook = renderHook(() => {
    const [food, setFood] = useState<FoodRow | null>(initial);
    const patchFood = (patch: Partial<FoodRow>) =>
      setFood((current) => (current ? { ...current, ...patch } : current));
    return { food, ...useFoodFieldEdits(food, patchFood) };
  });
  return hook;
}

let alertSpy: jest.SpyInstance;

beforeEach(() => {
  mockSqlite = createSqliteDb();
  seedTwoFamilies(mockSqlite.raw);
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  alertSpy.mockRestore();
});

describe('useFoodFieldEdits over real SQL', () => {
  it('a category change writes only this food', async () => {
    const { result } = await setup();
    act(() => result.current.setEditingCategory(true));
    await act(() => result.current.selectCategory('vegetable'));
    expect(column('category')).toEqual({
      apple: 'vegetable', fig: 'fruit', kiwi: 'fruit', pear: 'fruit',
    });
    expect(result.current.food?.category).toBe('vegetable');
    expect(result.current.editingCategory).toBe(false);
  });

  it('picking the current category writes nothing and closes the picker', async () => {
    const { result } = await setup();
    // Rewriting the same value leaves no trace in the rows, so watch the call.
    const updateSpy = jest.spyOn(mockSqlite.db, 'update');
    act(() => result.current.setEditingCategory(true));
    await act(() => result.current.selectCategory('fruit'));
    expect(updateSpy).not.toHaveBeenCalled();
    expect(result.current.editingCategory).toBe(false);

    // The no-op hands the latch back: a real change made afterwards still saves.
    await act(() => result.current.selectCategory('vegetable'));
    expect(column('category').apple).toBe('vegetable');
  });

  it('a preparation pick writes only this food, and re-tapping it clears to NULL', async () => {
    const { result } = await setup();
    await act(() => result.current.selectPreparation('steamed'));
    expect(column('default_preparation')).toEqual({
      apple: 'steamed', fig: null, kiwi: null, pear: null,
    });
    expect(result.current.food?.defaultPreparation).toBe('steamed');

    await act(() => result.current.selectPreparation('steamed'));
    expect(column('default_preparation')).toEqual({
      apple: null, fig: null, kiwi: null, pear: null,
    });
    expect(result.current.food?.defaultPreparation).toBeNull();
  });

  it('a different preparation replaces the stored one rather than clearing it', async () => {
    const { result } = await setup();
    await act(() => result.current.selectPreparation('baked'));
    await act(() => result.current.selectPreparation('fried'));
    expect(column('default_preparation').apple).toBe('fried');
    expect(result.current.food?.defaultPreparation).toBe('fried');
  });

  it('a failed preparation write alerts, keeps the picker open, and releases the latch', async () => {
    const { result } = await setup();
    // default_preparation has no CHECK, so no value makes SQLite refuse it.
    jest.spyOn(mockSqlite.db, 'update').mockImplementationOnce(() => ({
      set: () => ({ where: () => Promise.reject(new Error('disk I/O error')) }),
    }) as never);
    act(() => result.current.setEditingPrep(true));
    await act(() => result.current.selectPreparation('roasted'));
    expect(alertSpy).toHaveBeenCalledWith('Error', 'Failed to change preparation. Please try again.');
    expect(column('default_preparation').apple).toBeNull();
    expect(result.current.food?.defaultPreparation).toBeNull();
    // Still open, so the retry is one tap, and not stuck on "saving".
    expect(result.current.editingPrep).toBe(true);
    expect(result.current.savingPrep).toBe(false);

    await act(() => result.current.selectPreparation('roasted'));
    expect(column('default_preparation').apple).toBe('roasted');
    expect(result.current.editingPrep).toBe(false);
  });

  it('the safe-food toggle flips only this food, both ways', async () => {
    const { result } = await setup();
    await act(() => result.current.toggleSafeFood());
    expect(column('is_safe_food')).toEqual({ apple: 1, fig: 0, kiwi: 0, pear: 0 });
    expect(result.current.food?.isSafeFood).toBe(true);

    await act(() => result.current.toggleSafeFood());
    expect(column('is_safe_food')).toEqual({ apple: 0, fig: 0, kiwi: 0, pear: 0 });
  });

  it('a failed toggle alerts, leaves the flag as it was, and releases the latch', async () => {
    const { result } = await setup();
    jest.spyOn(mockSqlite.db, 'update').mockImplementationOnce(() => ({
      set: () => ({ where: () => Promise.reject(new Error('disk I/O error')) }),
    }) as never);
    await act(() => result.current.toggleSafeFood());
    expect(alertSpy).toHaveBeenCalledWith('Error', 'Failed to update safe-food status.');
    // Showing "pinned" after a failed write would claim a pin the Foods tab will not show.
    expect(column('is_safe_food').apple).toBe(0);
    expect(result.current.food?.isSafeFood).toBe(false);

    await act(() => result.current.toggleSafeFood());
    expect(column('is_safe_food').apple).toBe(1);
  });

  it('a second toggle while the first is in flight is refused, not written twice', async () => {
    const { result } = await setup();
    // Hold the first UPDATE open, then let it through to real SQL.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const realUpdate = mockSqlite.db.update.bind(mockSqlite.db);
    const updateSpy = jest.spyOn(mockSqlite.db, 'update').mockImplementationOnce(((table: never) => ({
      set: (values: never) => ({
        where: async (where: never) => {
          await held;
          return realUpdate(table).set(values).where(where);
        },
      }),
    })) as never);

    let first!: Promise<void>;
    act(() => { first = result.current.toggleSafeFood(); });
    // Both taps read isSafeFood = false, so an unguarded second tap would
    // write true again and the parent's intent (pin, then unpin) is lost.
    await act(() => result.current.toggleSafeFood());
    expect(updateSpy).toHaveBeenCalledTimes(1);

    await act(async () => { release(); await first; });
    expect(column('is_safe_food').apple).toBe(1);

    // The latch came back, so the next tap unpins.
    await act(() => result.current.toggleSafeFood());
    expect(column('is_safe_food').apple).toBe(0);
  });

  it('writes from two fields in flight together both land on the row', async () => {
    const { result } = await setup();
    await act(async () => {
      await Promise.all([
        result.current.selectCategory('vegetable'),
        result.current.toggleSafeFood(),
      ]);
    });
    expect(result.current.food).toMatchObject({ category: 'vegetable', isSafeFood: true });
    expect(column('category').apple).toBe('vegetable');
    expect(column('is_safe_food').apple).toBe(1);
  });

  it('a failed write alerts, leaves the row as it was, and releases the latch', async () => {
    const { result } = await setup();
    // A CHECK violation: the enum is enforced in SQL, not just in TypeScript.
    act(() => result.current.setEditingCategory(true));
    await act(() => result.current.selectCategory('not-a-category' as never));
    expect(alertSpy).toHaveBeenCalledWith('Error', 'Failed to change category. Please try again.');
    expect(column('category').apple).toBe('fruit');
    expect(result.current.food?.category).toBe('fruit');
    // Still open, so the retry is one tap, and not stuck on "saving".
    expect(result.current.editingCategory).toBe(true);
    expect(result.current.savingCategory).toBe(false);

    await act(() => result.current.selectCategory('grain'));
    expect(column('category').apple).toBe('grain');
    expect(result.current.food?.category).toBe('grain');
    expect(result.current.editingCategory).toBe(false);
  });
});
