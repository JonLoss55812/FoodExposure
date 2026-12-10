/**
 * Family scoping of the food detail load, run against **real SQL**.
 *
 * `createMockDb` serves queued rows without evaluating a `where`, so a load
 * that forgot the family predicate passes there. Here the screen reads through
 * `createSqliteDb()`, seeded with two families, so a route param naming the
 * *other* family's food has to come back as Food Not Found — otherwise its
 * rename, merge and delete-cascade actions are one tap away on another
 * family's history (a shared device after sign-out / join is enough).
 */
import React from 'react';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { Alert } from 'react-native';
import { createSqliteDb, seedTwoFamilies } from '@/src/test-utils/sqlite-db';

const mockRouter = { replace: jest.fn(), back: jest.fn(), push: jest.fn() };
let mockParams: { id?: string } = {};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
}));

let mockSqlite: ReturnType<typeof createSqliteDb>;
jest.mock('@/src/db/client', () => ({
  get db() {
    return mockSqlite.db;
  },
}));

import FoodDetailScreen from '../[id]';
import { useAuthStore } from '@/src/stores/auth-store';
import { useChildStore } from '@/src/stores/child-store';

async function renderFood(id: string) {
  mockParams = { id };
  await act(async () => {
    render(<FoodDetailScreen />);
  });
}

describe('FoodDetailScreen family scoping (real SQL)', () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    mockSqlite = createSqliteDb();
    seedTwoFamilies(mockSqlite.raw);
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    useAuthStore.getState().login({
      userId: 'u1',
      familyId: 'f1',
      email: 'a@x.app',
      displayName: 'A',
    });
    useChildStore.getState().selectChild('c1');
  });

  afterEach(() => {
    alertSpy.mockRestore();
    useAuthStore.getState().logout();
    useChildStore.getState().clear();
  });

  it("opens the signed-in family's own food", async () => {
    await renderFood('apple');
    await waitFor(() => expect(screen.getByLabelText('Rename Apple')).toBeTruthy());
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("reads another family's food as Food Not Found and offers none of its actions", async () => {
    await renderFood('kiwi');
    await waitFor(() => expect(screen.getByText('Food Not Found')).toBeTruthy());
    expect(screen.queryByLabelText('Rename Kiwi')).toBeNull();
    expect(screen.queryByLabelText('Delete Kiwi')).toBeNull();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('reads as Food Not Found with nobody signed in', async () => {
    useAuthStore.getState().logout();
    await renderFood('apple');
    await waitFor(() => expect(screen.getByText('Food Not Found')).toBeTruthy());
  });

  /**
   * The bump writes an exposure with the persisted `selectedChildId`, which
   * this screen never repairs. A stale id from another family (shared device,
   * Sign Out then Join Family) names a child row that exists, so the foreign
   * key passes and the insert would put this family's food into that child's
   * history — the v0.5.200 Log-form defect, on the one-tap path.
   */
  it("bumps the signed-in family's own child", async () => {
    await renderFood('apple');
    await waitFor(() => expect(screen.getByLabelText('Bump to Taste')).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Bump to Taste'));
    });
    await waitFor(() =>
      expect(mockSqlite.ids('exposures', "child_id = 'c1' AND food_id = 'apple'")).toHaveLength(2),
    );
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("never writes an exposure for another family's selected child", async () => {
    useChildStore.getState().selectChild('c9');
    await renderFood('apple');
    await waitFor(() => expect(screen.getByLabelText('Rename Apple')).toBeTruthy());
    const bump = screen.queryByLabelText(/^Bump to /);
    if (bump) {
      await act(async () => {
        fireEvent.click(bump);
      });
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    // No row for the foreign child, whether the action was hidden or refused.
    expect(mockSqlite.ids('exposures', "child_id = 'c9'")).toEqual(['e9']);
  });

  /**
   * History, the threshold count and the bump target are per child. Emma (c1)
   * and Leo (c2) both have an Apple exposure; read by food alone, Leo's would
   * count toward Emma's acceptance threshold and sit in her editable history.
   */
  it("shows only the selected child's exposures of this food", async () => {
    await renderFood('apple');
    await waitFor(() => expect(screen.getByText('Exposure History (1)')).toBeTruthy());
    expect(screen.getByLabelText(/^Change date of Touch exposure from /)).toBeTruthy();
    expect(screen.queryByLabelText(/^Change date of Smell exposure from /)).toBeNull();
  });

  /**
   * The rename duplicate guard reads siblings to compare against. Read across
   * families, another family's "Kiwi" would refuse this rename — and the
   * "Already Added" alert offers Merge, which would move this family's
   * exposures onto that family's food and delete this one.
   */
  async function rename(next: string) {
    await renderFood('apple');
    await waitFor(() => expect(screen.getByLabelText('Rename Apple')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Rename Apple'));
    fireEvent.change(screen.getByLabelText('Food name'), { target: { value: next } });
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Save food name'));
    });
  }

  const foodName = (id: string) =>
    (mockSqlite.raw.prepare('SELECT name FROM foods WHERE id = ?').get(id) as { name: string }).name;

  it("renames to a name only another family's library contains", async () => {
    await rename('Kiwi');
    await waitFor(() => expect(foodName('apple')).toBe('Kiwi'));
    expect(alertSpy).not.toHaveBeenCalled();
    expect(foodName('kiwi')).toBe('Kiwi');
  });

  it("still refuses a rename onto the family's own food, offering its own twin", async () => {
    await rename('pear');
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Already Added');
    expect(alertSpy.mock.calls[0][1]).toContain('"Pear"');
    expect(foodName('apple')).toBe('Apple');
  });

  /**
   * The row date editor checks a corrected day against the row's own child's
   * date of birth (v0.5.291). `createMockDb` returns fixture rows whole, so it
   * cannot see the load forget to project `childId`; without it the lookup
   * matches no child and the check silently never runs.
   */
  it("refuses a corrected date before the row's child was born", async () => {
    const ymd = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
    const storedSeconds = Math.floor(daysAgo(10).getTime() / 1000);
    mockSqlite.raw.exec(`
      UPDATE children SET date_of_birth = '${ymd(daysAgo(30))}' WHERE id = 'c1';
      UPDATE exposures SET occurred_at = ${storedSeconds} WHERE id = 'e1';
    `);
    await renderFood('apple');
    const row = await screen.findByLabelText(/^Change date of Touch exposure from /);
    await act(async () => {
      fireEvent.click(row);
    });
    fireEvent.change(screen.getByLabelText('Exposure date'), {
      target: { value: ymd(daysAgo(31)) },
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Save exposure date'));
    });

    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith('Invalid Date', "Date is before Emma's date of birth."),
    );
    expect(mockSqlite.ids('exposures', `id = 'e1' AND occurred_at = ${storedSeconds}`)).toEqual(['e1']);
  });
});
