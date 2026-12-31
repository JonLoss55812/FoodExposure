/**
 * `useFoodRename` against real SQL. The food-detail screen tests drive rename
 * and merge through `createMockDb()`, which never evaluates a `where` — so a
 * sibling read that saw every family's foods, or an UPDATE that renamed every
 * row, would pass there. Here the rows left in SQLite are the assertion.
 */
import { useState } from 'react';
import { Alert } from 'react-native';
import { act, renderHook } from '@testing-library/react';
import { eq } from 'drizzle-orm';

import * as schema from '@/src/db/schema';
import { createSqliteDb, seedTwoFamilies } from '@/src/test-utils/sqlite-db';
import { useFoodRename } from '../use-food-rename';

let mockSqlite: ReturnType<typeof createSqliteDb>;

jest.mock('@/src/db/client', () => ({
  get db() {
    return mockSqlite.db;
  },
}));

type FoodRow = typeof schema.foods.$inferSelect;
type AlertButton = { text?: string; onPress?: () => unknown };

const rows = (sql: string) => mockSqlite.raw.prepare(sql).all() as Record<string, unknown>[];
const names = () =>
  Object.fromEntries(rows('SELECT id, name FROM foods ORDER BY id').map((r) => [r.id, r.name]));

let alertSpy: jest.SpyInstance;
let onFoodGone: jest.Mock;

/** Press `text` on the most recent Alert and wait for its handler. */
async function press(text: string) {
  const buttons = alertSpy.mock.calls.at(-1)?.[2] as AlertButton[];
  const button = buttons.find((b) => b.text === text);
  if (!button) throw new Error(`No "${text}" button on the latest Alert`);
  await act(async () => {
    await button.onPress?.();
  });
}

async function setup(id = 'apple') {
  const [initial] = await mockSqlite.db.select().from(schema.foods).where(eq(schema.foods.id, id));
  return renderHook(() => {
    const [food, setFood] = useState<FoodRow | null>(initial);
    const patchFood = (patch: Partial<FoodRow>) =>
      setFood((current) => (current ? { ...current, ...patch } : current));
    return { food, ...useFoodRename(food, patchFood, onFoodGone) };
  });
}

async function rename(result: Awaited<ReturnType<typeof setup>>['result'], to: string) {
  act(() => result.current.startEditingName());
  act(() => result.current.setNameDraft(to));
  await act(() => result.current.saveName());
}

beforeEach(() => {
  mockSqlite = createSqliteDb();
  seedTwoFamilies(mockSqlite.raw);
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  onFoodGone = jest.fn();
});

afterEach(() => {
  alertSpy.mockRestore();
});

describe('useFoodRename over real SQL', () => {
  it('a rename writes only this food', async () => {
    const { result } = await setup();
    await rename(result, '  Green Apple ');
    expect(names()).toEqual({ apple: 'Green Apple', fig: 'Fig', kiwi: 'Kiwi', pear: 'Pear' });
    expect(result.current.food?.name).toBe('Green Apple');
    expect(result.current.editingName).toBe(false);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("another family's food of the same name is not a collision", async () => {
    const { result } = await setup();
    await rename(result, 'kiwi');
    expect(alertSpy).not.toHaveBeenCalled();
    expect(names()).toEqual({ apple: 'kiwi', fig: 'Fig', kiwi: 'Kiwi', pear: 'Pear' });
  });

  it('a same-family collision offers the merge, which moves every exposure', async () => {
    const { result } = await setup();
    await rename(result, 'pear');
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe('Already Added');
    // Nothing is written until the parent confirms twice.
    expect(names().apple).toBe('Apple');

    await press('Merge');
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe('Merge Foods?');
    await press('Merge');

    expect(names()).toEqual({ fig: 'Fig', kiwi: 'Kiwi', pear: 'pear' });
    expect(rows("SELECT id FROM exposures WHERE food_id = 'pear' ORDER BY id").map((r) => r.id))
      .toEqual(['e1', 'e2', 'e3']);
    expect(rows("SELECT id FROM exposures WHERE food_id = 'kiwi'").map((r) => r.id)).toEqual(['e9']);
    expect(onFoodGone).toHaveBeenCalledTimes(1);
  });

  it('a failed merge keeps the food, says so, and leaves the merge retryable', async () => {
    const { result } = await setup();
    await rename(result, 'pear');
    await press('Merge');
    const confirm = alertSpy.mock.calls.at(-1)?.[2] as AlertButton[];

    const updateSpy = jest.spyOn(mockSqlite.db, 'update').mockImplementationOnce(() => {
      throw new Error('boom');
    });
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await press('Merge');
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe('Error');
    expect(names().apple).toBe('Apple');
    expect(onFoodGone).not.toHaveBeenCalled();

    // The latch was released, so the same confirm can run again.
    await act(async () => {
      await confirm.find((b) => b.text === 'Merge')?.onPress?.();
    });
    expect(names().apple).toBeUndefined();
    expect(onFoodGone).toHaveBeenCalledTimes(1);
    updateSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it('an invalid name writes nothing and releases the latch', async () => {
    const { result } = await setup();
    await rename(result, '   ');
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe('Invalid Name');
    expect(names().apple).toBe('Apple');

    await rename(result, 'Red Apple');
    expect(names().apple).toBe('Red Apple');
  });

  it('a name unchanged after trimming closes the editor without a read or a write', async () => {
    const { result } = await setup();
    const selectSpy = jest.spyOn(mockSqlite.db, 'select');
    await rename(result, '  Apple  ');
    expect(selectSpy).not.toHaveBeenCalled();
    expect(result.current.editingName).toBe(false);
    expect(alertSpy).not.toHaveBeenCalled();
    selectSpy.mockRestore();

    // The early return released the latch, so a real rename still lands.
    await rename(result, 'Green Apple');
    expect(names().apple).toBe('Green Apple');
  });

  it('a case-only fix collides only with the food itself, so it saves', async () => {
    const { result } = await setup();
    await rename(result, 'APPLE');
    expect(alertSpy).not.toHaveBeenCalled();
    expect(names().apple).toBe('APPLE');
  });

  it('the merge gives the survivor the spelling the parent typed', async () => {
    const { result } = await setup();
    await rename(result, ' PEAR ');
    await press('Merge');
    expect(alertSpy.mock.calls.at(-1)?.[1]).toContain('will move to "PEAR"');
    await press('Merge');
    expect(names()).toEqual({ fig: 'Fig', kiwi: 'Kiwi', pear: 'PEAR' });
  });

  it('a failed sibling read says so, writes nothing and releases the latch', async () => {
    const { result } = await setup();
    const selectSpy = jest.spyOn(mockSqlite.db, 'select').mockImplementationOnce(() => {
      throw new Error('boom');
    });
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await rename(result, 'Broccoli');
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe('Error');
    expect(names().apple).toBe('Apple');
    expect(result.current.editingName).toBe(true);
    expect(result.current.savingName).toBe(false);

    await act(() => result.current.saveName());
    expect(names().apple).toBe('Broccoli');
    selectSpy.mockRestore();
    errorSpy.mockRestore();
  });
});
