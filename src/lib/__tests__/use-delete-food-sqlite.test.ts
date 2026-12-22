/**
 * `useDeleteFood` against real SQL, with foreign keys on. The screen tests
 * use `createMockDb()`, which never evaluates a `where`, so a cascade that
 * removed another food's (or family's) rows would pass there.
 */
import { Alert } from 'react-native';
import { act, renderHook } from '@testing-library/react';
import { eq } from 'drizzle-orm';

import * as schema from '@/src/db/schema';
import { createSqliteDb, seedTwoFamilies } from '@/src/test-utils/sqlite-db';
import { useDeleteFood } from '../use-delete-food';

let mockSqlite: ReturnType<typeof createSqliteDb>;

jest.mock('@/src/db/client', () => ({
  get db() {
    return mockSqlite.db;
  },
}));

type AlertButton = { text?: string; onPress?: () => unknown };

const ids = (table: string) =>
  (mockSqlite.raw.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as { id: string }[])
    .map((r) => r.id);

let alertSpy: jest.SpyInstance;
let onFoodGone: jest.Mock;

/** The button named `text` on the most recent Alert. */
const button = (text: string) => {
  const found = (alertSpy.mock.calls.at(-1)?.[2] as AlertButton[]).find((b) => b.text === text);
  if (!found) throw new Error(`No "${text}" button on the latest Alert`);
  return found;
};

async function setup(id = 'apple') {
  const [food] = await mockSqlite.db.select().from(schema.foods).where(eq(schema.foods.id, id));
  return renderHook(() => useDeleteFood(food, onFoodGone));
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

describe('useDeleteFood over real SQL', () => {
  it('confirming deletes this food and its dependents only, then leaves', async () => {
    const { result } = await setup();
    act(() => result.current.deleteFood());
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe('Delete Food?');
    // Nothing is deleted until the parent confirms.
    expect(ids('foods')).toEqual(['apple', 'fig', 'kiwi', 'pear']);

    const confirm = button('Delete');
    await act(async () => {
      await confirm.onPress?.();
    });
    expect(ids('foods')).toEqual(['fig', 'kiwi', 'pear']);
    expect(ids('exposures')).toEqual(['e3', 'e9']);
    expect(ids('food_chains')).toEqual(['ch9']);
    expect(onFoodGone).toHaveBeenCalledTimes(1);
    expect(result.current.deleting).toBe(true);

    // Success keeps the latch: the screen is leaving, and a late second
    // press of the same confirm must not run the cascade again.
    await act(async () => {
      await confirm.onPress?.();
    });
    expect(onFoodGone).toHaveBeenCalledTimes(1);
  });

  it('Cancel deletes nothing and leaves Delete Food usable', async () => {
    const { result } = await setup();
    act(() => result.current.deleteFood());
    // Cancel has no handler; the latch was never taken.
    expect(button('Cancel').onPress).toBeUndefined();
    act(() => result.current.deleteFood());
    expect(alertSpy).toHaveBeenCalledTimes(2);
    expect(ids('foods')).toContain('apple');
  });

  it('a failed delete says so, clears Deleting…, and can be retried', async () => {
    const { result } = await setup();
    act(() => result.current.deleteFood());
    const confirm = button('Delete');

    const deleteSpy = jest.spyOn(mockSqlite.db, 'delete').mockImplementationOnce(() => {
      throw new Error('boom');
    });
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      await confirm.onPress?.();
    });
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe('Error');
    expect(result.current.deleting).toBe(false);
    expect(ids('foods')).toContain('apple');
    expect(onFoodGone).not.toHaveBeenCalled();

    await act(async () => {
      await confirm.onPress?.();
    });
    expect(ids('foods')).not.toContain('apple');
    expect(onFoodGone).toHaveBeenCalledTimes(1);
    deleteSpy.mockRestore();
    errorSpy.mockRestore();
  });
});
