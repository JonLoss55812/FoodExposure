/**
 * Screen tests for `app/(tabs)/foods.tsx` — the food library, and the entry
 * point for every food-detail navigation in the app.
 *
 * The load-bearing untested logic here is the *read* path's three-way split.
 * The screen composes four pure helpers that are each unit-tested in
 * isolation (`buildFoodsWithStats`, `filterFoods`, `partitionSafeFoods`,
 * `getEmptyStateKind`) but nothing checked that the screen wires them
 * together correctly, and the wiring is where the user-visible mistakes live:
 *
 *  - the v0.5.2 fix that distinguishes "you have no foods" from "your filter
 *    matched none" — showing the "Add Food" CTA on a filtered-empty list
 *    actively nudges a parent into creating a duplicate row, which is the
 *    exact defect the v0.5.136 duplicate guard exists to prevent;
 *  - the v0.3.0 safe-foods row, which is pinned *above* the list and must
 *    therefore not also appear in it (the SOS "preferred food stays
 *    available alongside the target" surface);
 *  - the exposure counts, which come from a *second* query keyed on the
 *    selected child and must not be issued at all when no child is selected.
 *
 * Harness: the v0.5.146 seams plus the v0.5.148 tab-screen additions
 * (`useFocusEffect` mocked to a plain `useEffect`, `SafeArea` wrapper), now
 * imported from `src/test-utils/screen-helpers` rather than copied (v0.5.151).
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { Alert } from 'react-native';
import { createMockDb, type MockDb } from '@/src/test-utils/mock-db';
import { SafeArea, click, confirmAlert } from '@/src/test-utils/screen-helpers';

const mockRouter = { replace: jest.fn(), back: jest.fn(), push: jest.fn() };
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useFocusEffect: (cb: () => void) => {
    const { useEffect } = jest.requireActual('react');
    mockFocus.callback = cb;
    useEffect(cb, [cb]);
  },
}));
// The latest focus callback, so a test can drive a second focus (returning
// to the tab) the way `log.test.tsx` and `settings.test.tsx` do.
const mockFocus: { callback: (() => void) | null } = { callback: null };

// jsdom has no pull gesture, and FlashList never renders a custom
// `refreshControl` there, so record the element the screen hands it; a test
// reads the latest one and calls its `onRefresh` the way the gesture would.
let mockRefreshControl: React.ReactElement<{ refreshing: boolean; onRefresh: () => Promise<void> }> | undefined;
jest.mock('@shopify/flash-list', () => {
  const actual = jest.requireActual('@shopify/flash-list');
  const { createElement } = jest.requireActual('react');
  function FlashList(props: { refreshControl?: typeof mockRefreshControl }) {
    mockRefreshControl = props.refreshControl;
    return createElement(actual.FlashList, props);
  }
  return { ...actual, FlashList };
});

let mockDb: MockDb;
jest.mock('@/src/db/client', () => ({
  get db() {
    return mockDb.db;
  },
}));

import FoodsScreen from '../foods';
import { useAuthStore } from '@/src/stores/auth-store';
import { useChildStore } from '@/src/stores/child-store';
import { useSettingsStore } from '@/src/stores/settings-store';
import { darkTheme, lightTheme } from '@/src/styles/theme';
import { rgb, rgba, setMockTheme } from '@/src/test-utils/mock-theme';

const THEMES = [
  ['light', lightTheme],
  ['dark', darkTheme],
] as const;

const CHILD_ID = 'child-1';

function food(over: Record<string, unknown>) {
  return {
    id: 'food-x',
    familyId: 'fam-1',
    name: 'Food',
    category: 'other',
    isSafeFood: false,
    defaultPreparation: null,
    createdAt: new Date(),
    ...over,
  };
}

const APPLE = food({ id: 'food-1', name: 'Apple', category: 'fruit' });
const BROCCOLI = food({ id: 'food-2', name: 'Broccoli', category: 'vegetable' });
const CHICKEN = food({ id: 'food-3', name: 'Chicken', category: 'protein', isSafeFood: true });

/** Queue the two reads `loadFoods` issues, in order: foods, then exposures. */
function queueLoad(foods: unknown[], exposures: unknown[] = []) {
  mockDb.queueSelect(foods);
  mockDb.queueSelect(exposures);
}

function renderScreen() {
  return render(
    <SafeArea>
      <FoodsScreen />
    </SafeArea>,
  );
}

async function search(text: string) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Search foods'), { target: { value: text } });
  });
}

describe('FoodsScreen', () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    mockDb = createMockDb();
    mockFocus.callback = null;
    jest.clearAllMocks();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    useAuthStore.getState().logout();
    useAuthStore.getState().login({
      userId: 'user-1',
      familyId: 'fam-1',
      email: 'anne@tonguetutor.app',
      displayName: 'Anne',
    });
    useChildStore.getState().selectChild(CHILD_ID);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    useSettingsStore.getState().setFeedingProfile('typical');
  });

  it('renders the loaded foods', async () => {
    queueLoad([APPLE, BROCCOLI]);
    renderScreen();

    await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());
    expect(screen.getByText('Broccoli')).toBeTruthy();
  });

  it('pins a safe food above the list and does not repeat it in the list', async () => {
    queueLoad([APPLE, CHICKEN]);
    renderScreen();

    await waitFor(() => expect(screen.getByText('⭐ Safe Foods')).toBeTruthy());
    // The pinned chip is the only place the safe food appears — a duplicate
    // would mean `partitionSafeFoods` was not applied to the list data.
    expect(screen.getAllByText('Chicken')).toHaveLength(1);
    expect(screen.getByLabelText('Open Chicken details')).toBeTruthy();
    expect(screen.getByText('Apple')).toBeTruthy();
  });

  it('omits the safe-foods section when the family has none', async () => {
    queueLoad([APPLE, BROCCOLI]);
    renderScreen();

    await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());
    expect(screen.queryByText('⭐ Safe Foods')).toBeNull();
  });

  it('counts exposures per food from the selected child', async () => {
    queueLoad(
      [APPLE, BROCCOLI],
      [
        { id: 'e1', foodId: APPLE.id, childId: CHILD_ID, stage: 'taste' },
        { id: 'e2', foodId: APPLE.id, childId: CHILD_ID, stage: 'smell' },
      ],
    );
    renderScreen();

    await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());
    // FoodCard renders the count through ProgressBar's "current/target"
    // label; the target is the typical profile's threshold, 15.
    expect(screen.getByText('2/15')).toBeTruthy();
    expect(screen.getByText('0/15')).toBeTruthy();
  });

  it('measures each food against the feeding profile threshold, not a fixed 15', async () => {
    // The Progress tab and the food detail page both read the profile's
    // threshold (20 picky, 30 ARFID). A Foods tab still showing "2/15" to an
    // ARFID parent tells them the food is halfway when it is a fifteenth in.
    useSettingsStore.getState().setFeedingProfile('arfid');
    queueLoad(
      [APPLE, BROCCOLI],
      [
        { id: 'e1', foodId: APPLE.id, childId: CHILD_ID, stage: 'taste' },
        { id: 'e2', foodId: APPLE.id, childId: CHILD_ID, stage: 'smell' },
      ],
    );
    renderScreen();

    await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());
    expect(screen.getByText('2/30')).toBeTruthy();
    expect(screen.getByText('0/30')).toBeTruthy();
    expect(screen.queryByText('2/15')).toBeNull();
  });

  it('re-measures the rows when the profile changes while the tab stays mounted', async () => {
    // Settings is a sibling tab, so the Foods list is still mounted when the
    // parent switches profile there; a memoized row renderer must not keep 15.
    queueLoad([APPLE], [{ id: 'e1', foodId: APPLE.id, childId: CHILD_ID, stage: 'taste' }]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('1/15')).toBeTruthy());

    act(() => useSettingsStore.getState().setFeedingProfile('picky'));

    await waitFor(() => expect(screen.getByText('1/20')).toBeTruthy());
  });

  it('does not query exposures when no child is selected', async () => {
    useChildStore.getState().selectChild(null as unknown as string);
    // Only one read is queued; a second would drain to [] and pass silently,
    // so assert on the recorded read count instead of the render.
    mockDb.queueSelect([APPLE]);
    renderScreen();

    await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());
    expect(mockDb.selectCount()).toBe(1);
  });

  it('narrows the list by search, case-insensitively', async () => {
    queueLoad([APPLE, BROCCOLI]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());

    await search('brocc');

    expect(screen.getByText('Broccoli')).toBeTruthy();
    expect(screen.queryByText('Apple')).toBeNull();
  });

  it('narrows the list by category', async () => {
    queueLoad([APPLE, BROCCOLI]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());

    await click('Filter by Vegetable');

    expect(screen.getByText('Broccoli')).toBeTruthy();
    expect(screen.queryByText('Apple')).toBeNull();
  });

  it('"All" undoes a category filter', async () => {
    queueLoad([APPLE, BROCCOLI]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());
    await click('Filter by Vegetable');
    expect(screen.queryByText('Apple')).toBeNull();

    await click('Filter by all categories');

    expect(screen.getByText('Apple')).toBeTruthy();
    expect(screen.getByText('Broccoli')).toBeTruthy();
  });

  // This tab is the way into food detail, which owns rename, merge, Bump and
  // the per-exposure editors. Each entry must route to the row that was
  // tapped: a wrong or shared id opens another food's history without warning.
  describe('navigation', () => {
    it('opens the tapped food from the list', async () => {
      queueLoad([APPLE, BROCCOLI]);
      renderScreen();
      await waitFor(() => expect(screen.getByText('Broccoli')).toBeTruthy());

      await click('Open Broccoli details');

      expect(mockRouter.push).toHaveBeenCalledTimes(1);
      expect(mockRouter.push).toHaveBeenCalledWith('/food/food-2');
    });

    it('opens a safe food from its pinned chip', async () => {
      queueLoad([APPLE, CHICKEN]);
      renderScreen();
      await waitFor(() => expect(screen.getByText('⭐ Safe Foods')).toBeTruthy());

      await click('Open Chicken details');

      expect(mockRouter.push).toHaveBeenCalledTimes(1);
      expect(mockRouter.push).toHaveBeenCalledWith('/food/food-3');
    });

    it('opens Add Food from the header when the library is not empty', async () => {
      queueLoad([APPLE]);
      renderScreen();
      await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());

      await click('Add new food');

      expect(mockRouter.push).toHaveBeenCalledWith('/food/add');
    });
  });

  it('shows the add-food empty state when the family has no foods at all', async () => {
    queueLoad([]);
    renderScreen();

    await waitFor(() => expect(screen.getByText('No Foods Yet')).toBeTruthy());
    expect(screen.queryByText('No Matches')).toBeNull();

    await click('Add Food');
    expect(mockRouter.push).toHaveBeenCalledWith('/food/add');
  });

  it('shows the no-matches empty state — not the add-food CTA — when a filter matches nothing', async () => {
    queueLoad([APPLE, BROCCOLI]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());

    await search('zzz');

    // The v0.5.2 distinction: offering "Add Food" here nudges a parent into
    // creating a duplicate of a food they already have but cannot see.
    expect(screen.getByText('No Matches')).toBeTruthy();
    expect(screen.queryByText('No Foods Yet')).toBeNull();
  });

  it('Clear Filters restores the full list', async () => {
    queueLoad([APPLE, BROCCOLI]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());

    await search('zzz');
    await waitFor(() => expect(screen.getByText('No Matches')).toBeTruthy());

    await click('Clear Filters');

    expect(screen.getByText('Apple')).toBeTruthy();
    expect(screen.getByText('Broccoli')).toBeTruthy();
  });

  it('alerts and renders no foods when the load fails', async () => {
    mockDb.failReads();
    renderScreen();

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Error');
    expect(screen.queryByText('Apple')).toBeNull();
  });

  // An unread library is not an empty one: "No Foods Yet / Add Food" there
  // invites re-adding foods the family already has (the v0.5.2 reasoning).
  it('says the load failed, not "No Foods Yet", when the first load fails', async () => {
    mockDb.failReads();
    renderScreen();

    await waitFor(() => expect(screen.getByText("Couldn't Load Foods")).toBeTruthy());
    expect(screen.queryByText('No Foods Yet')).toBeNull();
  });

  it('retries the load from the failed state', async () => {
    mockDb.failReads();
    renderScreen();
    await waitFor(() => expect(screen.getByText("Couldn't Load Foods")).toBeTruthy());

    // The client mock reads through a getter, so a fresh db is a recovered one.
    mockDb = createMockDb();
    queueLoad([APPLE]);
    await click('Try Again');

    await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());
    expect(screen.queryByText("Couldn't Load Foods")).toBeNull();
  });

  it('reloads the list and counts on pull-to-refresh, then stops the spinner', async () => {
    queueLoad([APPLE]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('0/15')).toBeTruthy());
    expect(mockRefreshControl?.props.refreshing).toBe(false);

    // Logged elsewhere since the first load: a new food and an exposure.
    queueLoad([APPLE, BROCCOLI], [{ foodId: APPLE.id, stage: 'taste' }]);
    let pending!: Promise<void>;
    act(() => {
      pending = mockRefreshControl!.props.onRefresh();
    });
    expect(mockRefreshControl?.props.refreshing).toBe(true);
    await act(async () => {
      await pending;
    });

    expect(screen.getByText('Broccoli')).toBeTruthy();
    expect(screen.getByText('1/15')).toBeTruthy();
    expect(mockRefreshControl?.props.refreshing).toBe(false);
  });

  // Returning to the tab is how a food added on Add Food or an exposure logged
  // on Log reaches this list; pull-to-refresh is the manual fallback.
  it('reloads the list and counts when the tab is focused again', async () => {
    queueLoad([APPLE]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('0/15')).toBeTruthy());

    queueLoad([APPLE, BROCCOLI], [{ foodId: APPLE.id, stage: 'taste' }]);
    await act(async () => {
      mockFocus.callback?.();
    });

    await waitFor(() => expect(screen.getByText('Broccoli')).toBeTruthy());
    expect(screen.getByText('1/15')).toBeTruthy();
  });

  // The cards' counts are per child and the screen never names the child, so
  // after a failed switch the previous child's counts would read as this one's.
  it("does not show the previous child's counts when the newly selected child's load fails", async () => {
    queueLoad([APPLE], [
      { id: 'e1', foodId: APPLE.id, childId: CHILD_ID, stage: 'taste' },
      { id: 'e2', foodId: APPLE.id, childId: CHILD_ID, stage: 'smell' },
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('2/15')).toBeTruthy());

    mockDb.failReads();
    act(() => useChildStore.getState().selectChild('child-2'));

    await waitFor(() => expect(screen.getByText("Couldn't Load Foods")).toBeTruthy());
    expect(screen.queryByText('2/15')).toBeNull();
  });

  // The library is the family's, so a failed load after a family change must
  // not leave the previous family's foods on screen, even when the selected
  // child (here none) is the same before and after.
  it("does not show the previous family's foods when the new family's load fails", async () => {
    useChildStore.getState().clear();
    mockDb.queueSelect([APPLE]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());

    mockDb.failReads();
    act(() => {
      useAuthStore.getState().login({
        userId: 'user-2',
        familyId: 'fam-2',
        email: 'bo@tonguetutor.app',
        displayName: 'Bo',
      });
    });

    await waitFor(() => expect(screen.getByText("Couldn't Load Foods")).toBeTruthy());
    expect(screen.queryByText('Apple')).toBeNull();
  });

  // A failed reload for the same child keeps the list: it is still this
  // child's. The reload after a merge is one this harness can drive.
  it('keeps the list when a reload for the same child fails', async () => {
    const APPLE_TWIN = food({ id: 'food-9', name: 'apple', category: 'fruit' });
    queueLoad([APPLE, APPLE_TWIN, BROCCOLI]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('Broccoli')).toBeTruthy());

    // failReads() covers reads only, so the merge's writes succeed and only
    // the reload that follows them fails.
    mockDb.failReads();
    await click('Merge duplicates of Apple');
    await confirmAlert(alertSpy, 'Merge');

    await waitFor(() => expect(alertSpy.mock.calls.some(([t]) => t === 'Error')).toBe(true));
    expect(screen.getByText('Broccoli')).toBeTruthy();
    expect(screen.queryByText("Couldn't Load Foods")).toBeNull();
  });

  /**
   * The duplicate banner (NEXT_STEPS gap #2(a)). v0.5.176 made merging
   * lossless but reachable only from a rename *collision*, so a family with
   * legacy casing twins had no way to discover the problem existed.
   */
  describe('duplicate banner', () => {
    const APPLE_LOWER = food({ id: 'food-9', name: 'apple', category: 'fruit' });

    it('stays absent when no two foods share a name', async () => {
      queueLoad([APPLE, BROCCOLI]);
      renderScreen();

      await waitFor(() => expect(screen.getByText('Apple')).toBeTruthy());
      expect(screen.queryByLabelText('Merge duplicates of Apple')).toBeNull();
    });

    it('names the food and its copy count when a casing twin exists', async () => {
      queueLoad([APPLE, APPLE_LOWER, BROCCOLI]);
      renderScreen();

      await waitFor(() =>
        expect(screen.getByLabelText('Merge duplicates of Apple')).toBeTruthy(),
      );
      expect(
        screen.getByText(
          '"Apple" is in your library 2 times. Merging keeps every logged exposure.',
        ),
      ).toBeTruthy();
    });

    it('stays visible when a search hides one of the twins', async () => {
      // Duplication is a property of the library, not of the current filter —
      // a filter that hides one twin must not read as "the problem is gone".
      queueLoad([APPLE, APPLE_LOWER, BROCCOLI]);
      renderScreen();

      await waitFor(() => expect(screen.getByText('Broccoli')).toBeTruthy());
      await search('Broccoli');

      expect(screen.getByLabelText('Merge duplicates of Apple')).toBeTruthy();
    });

    it('names both spellings in the confirm and writes nothing on Cancel', async () => {
      queueLoad([APPLE, APPLE_LOWER]);
      renderScreen();

      await waitFor(() =>
        expect(screen.getByLabelText('Merge duplicates of Apple')).toBeTruthy(),
      );
      await click('Merge duplicates of Apple');

      expect(alertSpy).toHaveBeenCalled();
      const [title, body] = alertSpy.mock.calls[0];
      expect(title).toBe('Merge Duplicates?');
      expect(body).toContain('"apple"');
      expect(body).toContain('"Apple"');
      expect(body).toContain('Nothing is lost');
      expect(mockDb.writes).toHaveLength(0);
    });

    it('says when the twin\'s category will be discarded (v0.5.214)', async () => {
      // A twin filed under a different category loses it on merge; the
      // confirm must not promise "Nothing is lost" in that case.
      const APPLE_VEG = food({ id: 'food-9', name: 'apple', category: 'vegetable' });
      queueLoad([APPLE, APPLE_VEG]);
      renderScreen();

      await waitFor(() =>
        expect(screen.getByLabelText('Merge duplicates of Apple')).toBeTruthy(),
      );
      await click('Merge duplicates of Apple');

      const body = alertSpy.mock.calls[0][1] as string;
      expect(body).not.toContain('Nothing is lost');
      expect(body).toContain('"Apple" stays filed under Fruit');
      expect(body).toContain('the Vegetable category is not carried over');
    });

    it('merges the later twin into the first and reloads without it', async () => {
      queueLoad([APPLE, APPLE_LOWER]);
      // The reload that follows a successful merge.
      queueLoad([APPLE]);
      renderScreen();

      await waitFor(() =>
        expect(screen.getByLabelText('Merge duplicates of Apple')).toBeTruthy(),
      );
      await click('Merge duplicates of Apple');
      await confirmAlert(alertSpy, 'Merge');

      // mergeFoods issues its six writes; the last is the source row delete.
      await waitFor(() => expect(mockDb.writes.length).toBe(6));
      expect(mockDb.writes.map((w) => w.kind)).toEqual([
        'update',
        'update',
        'update',
        'delete',
        'update',
        'delete',
      ]);
      // The exposures reassignment moves rows onto the *surviving* row.
      const first = mockDb.writes[0];
      expect(first.kind === 'update' && first.values).toEqual({ foodId: APPLE.id });
      await waitFor(() =>
        expect(screen.queryByLabelText('Merge duplicates of Apple')).toBeNull(),
      );
    });

    it('alerts and keeps both rows when the merge fails', async () => {
      queueLoad([APPLE, APPLE_LOWER]);
      renderScreen();

      await waitFor(() =>
        expect(screen.getByLabelText('Merge duplicates of Apple')).toBeTruthy(),
      );
      // `failReads()` covers reads only, so the merge's catch block is
      // reached by replacing `update` for the duration of the attempt — the
      // v0.5.159 inline pattern.
      const realUpdate = (mockDb.db as { update: unknown }).update;
      (mockDb.db as { update: unknown }).update = () => {
        throw new Error('update failed');
      };
      // The reload that follows a failed merge: nothing moved, both remain.
      queueLoad([APPLE, APPLE_LOWER]);
      await click('Merge duplicates of Apple');
      await confirmAlert(alertSpy, 'Merge');
      (mockDb.db as { update: unknown }).update = realUpdate;

      await waitFor(() =>
        expect(alertSpy.mock.calls.some((c) => c[0] === 'Error')).toBe(true),
      );
      // Still offered, so the retry is one tap — and that tap must get
      // through: a latch held past the failure makes the banner a dead button.
      expect(screen.getByLabelText('Merge duplicates of Apple')).toBeTruthy();

      queueLoad([APPLE]);
      alertSpy.mockClear();
      await click('Merge duplicates of Apple');
      await confirmAlert(alertSpy, 'Merge');
      await waitFor(() => expect(mockDb.writes.length).toBe(6));
      await waitFor(() =>
        expect(screen.queryByLabelText('Merge duplicates of Apple')).toBeNull(),
      );
    });

    // mergeFoods runs without a transaction, so a failure after its first
    // write has already moved the twin's exposures. The list must reload
    // anyway, or both cards keep counts the database no longer holds.
    it('reloads the counts when the merge fails partway', async () => {
      queueLoad(
        [APPLE, APPLE_LOWER],
        [
          { foodId: APPLE.id, stage: 'taste' },
          { foodId: APPLE_LOWER.id, stage: 'taste' },
          { foodId: APPLE_LOWER.id, stage: 'taste' },
        ],
      );
      renderScreen();
      await waitFor(() => expect(screen.getByText('2/15')).toBeTruthy());

      // The first update (the exposure reassignment) lands; the second throws.
      const realUpdate = (mockDb.db as { update: (...a: unknown[]) => unknown }).update;
      let updates = 0;
      (mockDb.db as { update: unknown }).update = (...args: unknown[]) => {
        updates += 1;
        if (updates > 1) throw new Error('update failed');
        return realUpdate(...args);
      };
      queueLoad(
        [APPLE, APPLE_LOWER],
        Array.from({ length: 3 }, () => ({ foodId: APPLE.id, stage: 'taste' })),
      );
      await click('Merge duplicates of Apple');
      await confirmAlert(alertSpy, 'Merge');
      (mockDb.db as { update: unknown }).update = realUpdate;

      await waitFor(() =>
        expect(alertSpy.mock.calls.some((c) => c[0] === 'Error')).toBe(true),
      );
      await waitFor(() => expect(screen.getByText('3/15')).toBeTruthy());
      expect(screen.queryByText('2/15')).toBeNull();
      // The twin still exists, so the retry stays one tap away.
      expect(screen.getByLabelText('Merge duplicates of Apple')).toBeTruthy();
    });
  });

  // The library is the second most-visited tab, so a light token left on it
  // would be seen. The 'All' chip starts selected and the others do not, so
  // both chip states are pinned without a tap; the duplicate banner and the
  // safe-foods row are on screen because the fixture has a twin and a safe food.
  describe('theme', () => {
    afterEach(() => setMockTheme('light'));

    it.each(THEMES)('paints the library with the %s tokens', async (name, theme) => {
      setMockTheme(name);
      const appleTwin = food({ id: 'food-4', name: 'apple', category: 'fruit' });
      queueLoad([APPLE, appleTwin, CHICKEN]);
      renderScreen();
      await waitFor(() => expect(screen.getByTestId('duplicate-banner')).toBeTruthy());

      // The first ancestor of the title that paints a background is the screen.
      let container = screen.getByText('Foods').parentElement!;
      const unpainted = ['', 'rgba(0, 0, 0, 0)'];
      while (unpainted.includes(getComputedStyle(container).backgroundColor)) {
        container = container.parentElement!;
      }
      const color = (text: string | RegExp) => getComputedStyle(screen.getByText(text)).color;
      const box = (label: string) => {
        const style = getComputedStyle(screen.getByLabelText(label));
        return { background: style.backgroundColor, border: style.borderTopColor };
      };
      const searchInput = screen.getByLabelText('Search foods');
      const searchStyle = getComputedStyle(searchInput);
      const c = theme.colors;
      expect({
        background: getComputedStyle(container).backgroundColor,
        title: color('Foods'),
        addButton: getComputedStyle(screen.getByLabelText('Add new food')).backgroundColor,
        addButtonText: color('+ Add'),
        banner: getComputedStyle(screen.getByTestId('duplicate-banner')).backgroundColor,
        bannerText: color(/is in your library 2 times/),
        mergeText: color('Merge'),
        search: {
          background: searchStyle.backgroundColor,
          color: searchStyle.color,
          border: searchStyle.borderTopColor,
          placeholder: searchInput.style.getPropertyValue('--placeholderTextColor'),
        },
        selectedChip: box('Filter by all categories'),
        selectedChipText: color('All'),
        unselectedChip: box('Filter by Fruit'),
        unselectedChipText: color('Fruit'),
        safeTitle: color('⭐ Safe Foods'),
        safeCount: color('1'),
        safeSection: getComputedStyle(screen.getByTestId('safe-foods-section')).backgroundColor,
        safeChip: box('Open Chicken details'),
      }).toEqual({
        background: rgb(c.background),
        title: rgb(c.text),
        addButton: rgb(c.primaryStrong),
        addButtonText: rgb(c.onPrimaryStrong),
        banner: rgb(c.primaryLight),
        bannerText: rgb(c.textSecondary),
        mergeText: rgb(c.primaryStrong),
        search: {
          background: rgb(c.inputBackground),
          color: rgb(c.text),
          border: rgb(c.border),
          // react-native-web passes placeholderTextColor through unconverted.
          placeholder: c.textTertiary,
        },
        selectedChip: { background: rgb(c.primaryLight), border: rgb(c.primary) },
        selectedChipText: rgb(c.primaryStrong),
        unselectedChip: { background: rgb(c.surface), border: rgb(c.border) },
        unselectedChipText: rgb(c.textSecondary),
        safeTitle: rgb(c.text),
        safeCount: rgb(c.textSecondary),
        safeSection: rgba(c.success, '10'),
        safeChip: { background: rgb(c.cardBackground), border: rgba(c.success, '40') },
      });
    });
  });
});
