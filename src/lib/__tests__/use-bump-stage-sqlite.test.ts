/**
 * `useBumpStage` against real SQL. The food-detail screen tests use
 * `createMockDb()`, which never evaluates a `where` — so the own-child check
 * (a stale MMKV child id from another family must not receive this family's
 * food) could be keyed on anything and still pass there. Here the exposures
 * left in SQLite are the assertion.
 */
import { Alert } from 'react-native';
import { act, renderHook } from '@testing-library/react';

import { createSqliteDb, seedTwoFamilies } from '@/src/test-utils/sqlite-db';
import type { ExposureStage } from '@/src/lib/constants';
import { useBumpStage } from '../use-bump-stage';

let mockSqlite: ReturnType<typeof createSqliteDb>;

jest.mock('@/src/db/client', () => ({
  get db() {
    return mockSqlite.db;
  },
}));

type Row = { child_id: string; food_id: string; stage: string; logged_by: string | null };

const exposuresBeyondSeed = () =>
  mockSqlite.raw
    .prepare(
      `SELECT child_id, food_id, stage, logged_by FROM exposures
       WHERE id NOT IN ('e1', 'e2', 'e3', 'e9')`
    )
    .all() as Row[];

function setup(overrides: {
  selectedChildId?: string | null;
  highestStage?: ExposureStage | null;
  foodId?: string;
} = {}) {
  const onBumped = jest.fn(async () => {});
  const { result } = renderHook(() =>
    useBumpStage({
      foodId: overrides.foodId ?? 'apple',
      familyId: 'f1',
      selectedChildId: overrides.selectedChildId === undefined ? 'c1' : overrides.selectedChildId,
      userId: 'u1',
      highestStage: overrides.highestStage === undefined ? 'touch' : overrides.highestStage,
      onBumped,
    })
  );
  return { result, onBumped };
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

describe('useBumpStage over real SQL', () => {
  it('logs one exposure at the next stage for the selected child, then reloads', async () => {
    const { result, onBumped } = setup();
    await act(() => result.current.bumpStage());
    expect(exposuresBeyondSeed()).toEqual([
      { child_id: 'c1', food_id: 'apple', stage: 'taste', logged_by: 'u1' },
    ]);
    expect(onBumped).toHaveBeenCalledTimes(1);
    expect(result.current.bumping).toBe(false);
  });

  it('with no history yet, logs the first stage', async () => {
    const { result } = setup({ highestStage: null });
    await act(() => result.current.bumpStage());
    expect(exposuresBeyondSeed()).toEqual([
      { child_id: 'c1', food_id: 'apple', stage: 'tolerate', logged_by: 'u1' },
    ]);
  });

  it("refuses a stale child id from another family: nothing is logged against that child", async () => {
    // c9 exists (family f2), so the foreign key alone would let the insert through.
    const { result, onBumped } = setup({ selectedChildId: 'c9' });
    await act(() => result.current.bumpStage());
    expect(exposuresBeyondSeed()).toEqual([]);
    expect(alertSpy).toHaveBeenCalledWith(
      'No child selected',
      'Select a child on the dashboard, then try again.'
    );
    expect(onBumped).not.toHaveBeenCalled();
  });

  it('at the last stage there is nothing to bump to', async () => {
    const { result } = setup({ highestStage: 'eat' });
    await act(() => result.current.bumpStage());
    expect(exposuresBeyondSeed()).toEqual([]);
    // A silent no-op, not a NULL-stage insert that fails into the error Alert.
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('a failed insert alerts and does not reload', async () => {
    // No such food: the exposures.food_id foreign key rejects the insert.
    const failing = setup({ foodId: 'missing' });
    await act(() => failing.result.current.bumpStage());
    expect(alertSpy).toHaveBeenCalledWith('Error', 'Failed to bump stage. Please try again.');
    expect(exposuresBeyondSeed()).toEqual([]);
    expect(failing.onBumped).not.toHaveBeenCalled();
    expect(failing.result.current.bumping).toBe(false);
  });
});
