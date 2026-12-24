/**
 * Screen tests for `app/food/[id].tsx` — the second screen covered by the
 * v0.5.146 render harness, and the target NEXT_STEPS gap #1 named first.
 *
 * This screen holds the two most dangerous untested code paths in the app:
 * the v0.5.145 inline rename (which must not become a back door around the
 * v0.5.136 duplicate-name guard) and the v0.5.138 delete cascade (which
 * irreversibly discards every exposure logged against the food, for every
 * child). Both shipped screen-level and therefore unverified.
 *
 * Seams follow `app/onboarding/__tests__/join.test.tsx`: `expo-router`
 * mocked to a `mock`-prefixed spy object (jest's out-of-scope-variable
 * guard rejects a plain `router`), `@/src/db/client` mocked with a getter
 * so each test's fresh `createMockDb()` is picked up, `Alert.alert` spied
 * so alert copy is assertable, and the real zustand stores reset by hand.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { Alert } from 'react-native';
import { eq } from 'drizzle-orm';
import * as schema from '@/src/db/schema';
import { createMockDb, type MockDb } from '@/src/test-utils/mock-db';
import { click, confirmAlert, pressAlertButton } from '@/src/test-utils/screen-helpers';
import { toLocalDateInput } from '@/src/lib/utils';

const mockRouter = { replace: jest.fn(), back: jest.fn(), push: jest.fn() };
const mockParams = { id: 'food-1' };
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
}));

let mockDb: MockDb;
jest.mock('@/src/db/client', () => ({
  get db() {
    return mockDb.db;
  },
}));

import FoodDetailScreen from '../[id]';
import { useChildStore } from '@/src/stores/child-store';
import { useAuthStore } from '@/src/stores/auth-store';
import { darkTheme, lightTheme } from '@/src/styles/theme';
import { rgb, rgba, setMockTheme } from '@/src/test-utils/mock-theme';

const THEMES = [
  ['light', lightTheme],
  ['dark', darkTheme],
] as const;

const FOOD = {
  id: 'food-1',
  familyId: 'fam-1',
  name: 'Apple',
  category: 'fruit',
  defaultPreparation: null,
  isSafeFood: false,
  createdAt: new Date(0),
};

/** Queue the screen's mount reads: the food row, then its exposures. */
function queueLoad(food: unknown = FOOD, exposures: unknown[] = []) {
  mockDb.queueSelect(food === null ? [] : [food]);
  mockDb.queueSelect(exposures);
}

/**
 * Mount and settle. The screen loads in a `useEffect`, so the render has to
 * be awaited inside `act` or React warns that the resulting state updates
 * escaped the test's control.
 */
async function renderSettled() {
  await act(async () => {
    render(<FoodDetailScreen />);
  });
}

async function renderLoaded() {
  await renderSettled();
  await waitFor(() => expect(screen.getByLabelText('Rename Apple')).toBeTruthy());
}

/**
 * Open the inline editor, type a draft, and save. `act` wraps the save so
 * the handler's async continuation (the sibling query, then either the
 * update or an alert) settles under the test's control.
 */
async function startRename(next: string) {
  fireEvent.click(screen.getByLabelText('Rename Apple'));
  fireEvent.change(screen.getByLabelText('Food name'), { target: { value: next } });
  await act(async () => {
    fireEvent.click(screen.getByLabelText('Save food name'));
  });
}

describe('FoodDetailScreen', () => {
  let alertSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    mockDb = createMockDb();
    jest.clearAllMocks();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    // The load is family-scoped (see id-family-scope.test.tsx for the real-SQL
    // proof); sign in to FOOD's family so the queued rows are reached. Sign in
    // first: a login into a different family drops the child selection.
    useAuthStore.getState().login({
      userId: 'user-1',
      familyId: 'fam-1',
      email: 'u@x.app',
      displayName: 'U',
    });
    useChildStore.getState().selectChild('child-1');
  });

  afterEach(() => {
    alertSpy.mockRestore();
    errorSpy.mockRestore();
    useChildStore.getState().clear();
    useAuthStore.getState().logout();
  });

  it('renders the loaded food with its rename affordance and delete action', async () => {
    queueLoad();
    await renderLoaded();
    expect(screen.getByLabelText('Delete Apple')).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  // Without the param, Log kept whatever food was already selected there, so
  // the exposure could be saved against a different food (v0.5.325).
  it('opens Log Exposure with this food preselected', async () => {
    queueLoad();
    await renderLoaded();

    await click('Log Detailed Exposure');
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/(tabs)/log',
      params: { foodId: FOOD.id },
    });
  });

  it('shows the not-found empty state when the id matches no row', async () => {
    queueLoad(null);
    await renderSettled();
    await waitFor(() => expect(screen.getByText('Food Not Found')).toBeTruthy());
    expect(screen.queryByLabelText('Delete Apple')).toBeNull();
  });

  it('alerts instead of rendering a misleading empty state when the read fails', async () => {
    mockDb.failReads();
    await renderSettled();
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Error');
  });

  // The screen's own alpha tints: the Safe Food tag (`success + '20'`), the
  // active safe-food switch (`success + '10'`) and the Delete Food button
  // (`error + '15'`). `success` is one hex in both themes, so only the
  // `error` tint and the plain tokens actually vary between the two cases.
  describe('theme', () => {
    afterEach(() => setMockTheme('light'));

    it.each(THEMES)('paints the safe-food, row-action and delete colours with the %s tokens', async (name, theme) => {
      setMockTheme(name);
      const row = {
        id: 'exp-1',
        stage: 'smell',
        rating: null,
        notes: null,
        occurredAt: new Date(2026, 0, 15),
        mealType: null,
        temperature: null,
        texture: null,
        setting: null,
      };
      queueLoad({ ...FOOD, isSafeFood: true }, [row]);
      await renderLoaded();

      let container = screen.getByLabelText('Delete Apple').parentElement!;
      const unpainted = ['', 'rgba(0, 0, 0, 0)'];
      while (unpainted.includes(getComputedStyle(container).backgroundColor)) {
        container = container.parentElement!;
      }
      const box = (el: Element) => {
        const style = getComputedStyle(el);
        return { background: style.backgroundColor, border: style.borderTopColor };
      };
      const color = (el: Element) => getComputedStyle(el).color;
      // Tag first, switch title second: the tag row renders above the switch.
      const [tagText, switchTitle] = screen.getAllByText('Safe Food');
      const label = (re: RegExp) => screen.getByLabelText(re).firstElementChild!;
      const c = theme.colors;
      expect({
        background: getComputedStyle(container).backgroundColor,
        safeTag: getComputedStyle(tagText.parentElement!).backgroundColor,
        safeTagText: color(tagText),
        safeSwitch: box(screen.getByLabelText('Mark as safe food')),
        safeSwitchTitle: color(switchTitle),
        safeSwitchDesc: color(screen.getByText('Pinned to the top of the Foods tab')),
        rowAction: color(label(/^Change stage of Smell exposure from /)),
        rowDelete: color(label(/^Delete Smell exposure from /)),
        deleteFood: getComputedStyle(screen.getByLabelText('Delete Apple')).backgroundColor,
        deleteFoodText: color(screen.getByText('Delete Food')),
      }).toEqual({
        background: rgb(c.background),
        safeTag: rgba(c.success, '20'),
        safeTagText: rgb(c.text),
        safeSwitch: { background: rgba(c.success, '10'), border: rgb(c.success) },
        safeSwitchTitle: rgb(c.text),
        safeSwitchDesc: rgb(c.textSecondary),
        rowAction: rgb(c.primaryStrong),
        rowDelete: rgb(c.error),
        deleteFood: rgba(c.error, '15'),
        deleteFoodText: rgb(c.error),
      });
    });
  });

  describe('rename (v0.5.145)', () => {
    it('rejects a whitespace-only name through the shared foodSchema and writes nothing', async () => {
      queueLoad();
      await renderLoaded();
      await startRename('   ');

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(alertSpy.mock.calls[0][0]).toBe('Invalid Name');
      expect(mockDb.writes).toHaveLength(0);
      // The editor stays open so the parent can correct in place, and the
      // correction must save rather than be dropped by a stranded latch.
      expect(screen.getByLabelText('Food name')).toBeTruthy();

      mockDb.queueSelect([{ id: 'food-1', name: 'Apple' }]);
      fireEvent.change(screen.getByLabelText('Food name'), { target: { value: 'Green Apple' } });
      await act(async () => {
        fireEvent.click(screen.getByLabelText('Save food name'));
      });
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
    });

    it('closes the editor without a query when the name is unchanged after trimming', async () => {
      queueLoad();
      await renderLoaded();
      const readsAfterLoad = mockDb.selectCount();
      await startRename('  Apple  ');

      await waitFor(() => expect(screen.getByLabelText('Rename Apple')).toBeTruthy());
      expect(mockDb.writes).toHaveLength(0);
      expect(mockDb.selectCount()).toBe(readsAfterLoad);
      expect(alertSpy).not.toHaveBeenCalled();

      // A later real rename still goes through.
      mockDb.queueSelect([{ id: 'food-1', name: 'Apple' }]);
      await startRename('Green Apple');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
    });

    it('blocks a rename that would collide with a different food (v0.5.136 guard)', async () => {
      queueLoad();
      await renderLoaded();
      // The sibling read the rename issues: a *different* row already named Pear.
      mockDb.queueSelect([
        { id: 'food-1', name: 'Apple' },
        { id: 'food-2', name: 'Pear' },
      ]);
      await startRename('pear');

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(alertSpy.mock.calls[0][0]).toBe('Already Added');
      expect(alertSpy.mock.calls[0][1]).toContain('Pear');
      expect(mockDb.writes).toHaveLength(0);
      expect(screen.getByLabelText('Food name')).toBeTruthy();
    });

    /**
     * The collision is the only place a parent meets the legacy duplicates
     * that v0.5.136 shipped too late to prevent: they typed the corrected
     * spelling and it is already taken. Refusing the rename is right, but it
     * used to be the *only* answer, and the only exit left was Delete Food —
     * which discards the twin's exposures, i.e. the history the 15/20/30
     * acceptance threshold is counted from. The merge offer makes the
     * lossless fix reachable at the moment the parent is trying to make one.
     */
    it('offers to merge into the colliding food rather than only refusing', async () => {
      queueLoad();
      await renderLoaded();
      mockDb.queueSelect([
        { id: 'food-1', name: 'Apple' },
        { id: 'food-2', name: 'Pear' },
      ]);
      await startRename('pear');

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      const actions = (alertSpy.mock.calls[0][2] ?? []) as { text: string }[];
      expect(actions.map((a) => a.text)).toEqual(['Cancel', 'Merge']);
      // The copy has to say the history survives, or "merge" reads as "lose
      // one of them" and the parent picks the destructive path instead.
      expect(alertSpy.mock.calls[0][1]).toContain('nothing is lost');
    });

    it('confirms a second time before merging, and cancelling writes nothing', async () => {
      queueLoad();
      await renderLoaded();
      mockDb.queueSelect([
        { id: 'food-1', name: 'Apple' },
        { id: 'food-2', name: 'pear' },
      ]);
      await startRename('Pear');
      await confirmAlert(alertSpy, 'Merge');

      // Destructive to *this* row, so it asks again and names both sides.
      await waitFor(() => expect(alertSpy.mock.calls[1][0]).toBe('Merge Foods?'));
      expect(alertSpy.mock.calls[1][1]).toContain('Apple');
      expect(alertSpy.mock.calls[1][1]).toContain('Pear');

      await pressAlertButton(alertSpy, 'Cancel');
      expect(mockDb.writes).toHaveLength(0);
      expect(mockRouter.replace).not.toHaveBeenCalled();
    });

    it('warns in the second confirm when the survivor files the food elsewhere (v0.5.214)', async () => {
      queueLoad();
      await renderLoaded();
      mockDb.queueSelect([
        { id: 'food-1', name: 'Apple', category: 'fruit' },
        { id: 'food-2', name: 'pear', category: 'vegetable' },
      ]);
      await startRename('Pear');
      await confirmAlert(alertSpy, 'Merge');

      await waitFor(() => expect(alertSpy.mock.calls[1][0]).toBe('Merge Foods?'));
      const body = alertSpy.mock.calls[1][1] as string;
      expect(body).not.toContain('Nothing is lost');
      expect(body).toContain('"Pear" stays filed under Vegetable');
      expect(body).toContain('the Fruit category is not carried over');
    });

    it('moves every exposure to the surviving food, drops this row, and leaves the screen', async () => {
      queueLoad();
      await renderLoaded();
      mockDb.queueSelect([
        { id: 'food-1', name: 'Apple' },
        { id: 'food-2', name: 'Pear' },
      ]);
      await startRename('pear');
      await confirmAlert(alertSpy, 'Merge');
      await pressAlertButton(alertSpy, 'Merge');

      await waitFor(() => expect(mockDb.writes.length).toBeGreaterThan(0));
      const kinds = mockDb.writes.map((w) => w.kind);
      // Reassignments first, the source row last: a mid-sequence failure must
      // leave a retryable state, not rows whose parent is already gone.
      expect(kinds).toEqual(['update', 'update', 'update', 'delete', 'update', 'delete']);
      // The load-bearing half — the exposures move rather than being deleted.
      expect((mockDb.writes[0] as { values: unknown }).values).toEqual({ foodId: 'food-2' });

      // This food no longer exists, so replace: going "back" to it would land
      // on the v0.5.6 not-found state, which reads as a failed merge.
      await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)/foods'));
    });

    /**
     * The parent typed the corrected spelling; merging into a twin that
     * differs only in casing must not throw that spelling away.
     */
    it('gives the surviving food the spelling the parent typed', async () => {
      queueLoad();
      await renderLoaded();
      mockDb.queueSelect([
        { id: 'food-1', name: 'Apple' },
        { id: 'food-2', name: 'pear' },
      ]);
      await startRename('  Pear ');
      await confirmAlert(alertSpy, 'Merge');
      await pressAlertButton(alertSpy, 'Merge');

      await waitFor(() => expect(mockDb.writes).toHaveLength(6));
      expect((mockDb.writes[4] as { values: { name?: string } }).values.name).toBe('Pear');
    });

    /**
     * The second confirm must name the food as it will be after the merge.
     * mergeFoods renames the survivor to the typed spelling (v0.5.216), so
     * naming the twin's old casing described a row that would not exist.
     */
    it('names the typed spelling in the second confirm, not the twin\'s old one', async () => {
      queueLoad();
      await renderLoaded();
      mockDb.queueSelect([
        { id: 'food-1', name: 'Apple', category: 'fruit' },
        { id: 'food-2', name: 'pear', category: 'vegetable' },
      ]);
      await startRename('Pear');
      await confirmAlert(alertSpy, 'Merge');

      await waitFor(() => expect(alertSpy.mock.calls[1][0]).toBe('Merge Foods?'));
      const body = alertSpy.mock.calls[1][1] as string;
      expect(body).toContain('will move to "Pear"');
      expect(body).toContain('"Pear" stays filed under Vegetable');
      expect(body).not.toContain('"pear"');
    });

    it('alerts and stays on the screen when the merge fails', async () => {
      queueLoad();
      await renderLoaded();
      mockDb.queueSelect([
        { id: 'food-1', name: 'Apple' },
        { id: 'food-2', name: 'Pear' },
      ]);
      await startRename('pear');
      await confirmAlert(alertSpy, 'Merge');

      const dbRef = mockDb.db as { update: (...a: unknown[]) => unknown };
      const realUpdate = dbRef.update;
      dbRef.update = () => ({
        set: () => ({ where: () => Promise.reject(new Error('merge failed')) }),
      });
      await pressAlertButton(alertSpy, 'Merge');

      await waitFor(() =>
        expect(alertSpy.mock.calls.some((c) => c[0] === 'Error')).toBe(true)
      );
      expect(mockRouter.replace).not.toHaveBeenCalled();
      dbRef.update = realUpdate;

      // The editor is still open on the typed name, so a retry is Save again —
      // and it must reach the merge, not be swallowed by a stranded latch.
      mockDb.queueSelect([
        { id: 'food-1', name: 'Apple' },
        { id: 'food-2', name: 'Pear' },
      ]);
      alertSpy.mockClear();
      await act(async () => {
        fireEvent.click(screen.getByLabelText('Save food name'));
      });
      await confirmAlert(alertSpy, 'Merge');
      await pressAlertButton(alertSpy, 'Merge');
      await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)/foods'));
    });

    it('allows a case-only fix, which collides only with the food itself', async () => {
      queueLoad();
      await renderLoaded();
      mockDb.queueSelect([{ id: 'food-1', name: 'Apple' }]);
      await startRename('APPLE');

      await waitFor(() => expect(screen.getByLabelText('Rename APPLE')).toBeTruthy());
      expect(mockDb.writes).toEqual([{ kind: 'update', values: { name: 'APPLE' }, where: expect.anything() }]);
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('persists the trimmed name and closes the editor on the happy path', async () => {
      queueLoad();
      await renderLoaded();
      mockDb.queueSelect([{ id: 'food-1', name: 'Apple' }]);
      await startRename('  Broccoli  ');

      await waitFor(() => expect(screen.getByLabelText('Rename Broccoli')).toBeTruthy());
      expect(mockDb.writes).toEqual([{ kind: 'update', values: { name: 'Broccoli' }, where: expect.anything() }]);
      expect(screen.queryByLabelText('Food name')).toBeNull();
    });

    it('releases the rename latch after a failure so a retry re-queries', async () => {
      queueLoad();
      await renderLoaded();
      mockDb.failReads();
      await startRename('Broccoli');
      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(alertSpy.mock.calls[0][0]).toBe('Error');

      const readsAfterFirst = mockDb.selectCount();
      await click('Save food name');
      await waitFor(() => expect(mockDb.selectCount()).toBeGreaterThan(readsAfterFirst));
    });

    it('abandons the draft when the parent cancels', async () => {
      queueLoad();
      await renderLoaded();
      fireEvent.click(screen.getByLabelText('Rename Apple'));
      fireEvent.change(screen.getByLabelText('Food name'), { target: { value: 'Typo' } });
      await click('Cancel renaming food');

      await waitFor(() => expect(screen.getByLabelText('Rename Apple')).toBeTruthy());
      expect(mockDb.writes).toHaveLength(0);
    });
  });

  describe('tap targets', () => {
    // The Save/Cancel actions are text-only; without a min-height their tap
    // target is the line of text alone. getComputedStyle resolves the
    // react-native-web min-height rule even though jsdom has no layout.
    const minHeight = (label: string) => getComputedStyle(screen.getByLabelText(label)).minHeight;

    it('gives the header Back link a 44pt tap target, loaded and not found', async () => {
    // The header link is text-only; the min-height makes its tap target 44pt
    // rather than the ~20px line of text (react-native-web ignores hitSlop).
      queueLoad(FOOD, []);
      await renderLoaded();
      expect(minHeight('Back')).toBe('44px');
      cleanup();

      queueLoad(null);
      await renderSettled();
      await waitFor(() => expect(screen.getByText('Food Not Found')).toBeTruthy());
      expect(minHeight('Back')).toBe('44px');
    });

    it('gives the rename Save and Cancel actions a 44pt tap target', async () => {
      queueLoad(FOOD, []);
      await renderLoaded();
      fireEvent.click(screen.getByLabelText('Rename Apple'));
      expect(minHeight('Save food name')).toBe('44px');
      expect(minHeight('Cancel renaming food')).toBe('44px');
    });

    it('gives the exposure notes and date Save and Cancel actions a 44pt tap target', async () => {
      const row = {
        id: 'exp-1',
        stage: 'smell',
        rating: null,
        notes: 'spat it out',
        occurredAt: new Date(2026, 0, 15),
        mealType: null,
        temperature: null,
        texture: null,
        setting: null,
      };
      queueLoad(FOOD, [row]);
      await renderLoaded();

      await act(async () => {
        fireEvent.click(screen.getByLabelText(/^Change notes of Smell exposure from /));
      });
      expect(minHeight('Save exposure notes')).toBe('44px');
      expect(minHeight('Cancel editing exposure notes')).toBe('44px');

      await act(async () => {
        fireEvent.click(screen.getByLabelText(/^Change date of Smell exposure from /));
      });
      expect(minHeight('Save exposure date')).toBe('44px');
      expect(minHeight('Cancel editing exposure date')).toBe('44px');
    });
  });

  describe('category (v0.5.159)', () => {
    it('opens a chip row from the category tag', async () => {
      queueLoad();
      await renderLoaded();

      expect(screen.queryByLabelText('Category: Protein')).toBeNull();
      await click('Change category, currently Fruit');
      expect(screen.getByLabelText('Category: Protein')).toBeTruthy();
      expect(screen.getByLabelText('Category: Fruit')).toBeTruthy();
    });

    it('labels the category and safe-food tags in theme text, not the hue', async () => {
      // Fruit amber is 1.95:1 and success green 2.05:1 as text on their own
      // light tint; the tint carries the hue, the label must clear AA.
      queueLoad({ ...FOOD, isSafeFood: true });
      await renderLoaded();
      expect(getComputedStyle(screen.getByText(/^Fruit/)).color).toBe('rgb(15, 23, 42)');
      // The header badge comes first; the toggle's title also reads "Safe Food".
      expect(getComputedStyle(screen.getAllByText('Safe Food')[0]).color).toBe('rgb(15, 23, 42)');
    });

    it('persists the picked category and reflects it in the tag', async () => {
      queueLoad();
      await renderLoaded();

      await click('Change category, currently Fruit');
      await click('Category: Vegetable');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(mockDb.writes[0]).toEqual({ kind: 'update', values: { category: 'vegetable' }, where: expect.anything() });
      // Local state is patched too, so the tag and the icon follow without a
      // reload — the screen has no focus effect to refetch on.
      expect(screen.getByLabelText('Change category, currently Vegetable')).toBeTruthy();
      expect(screen.queryByLabelText('Category: Vegetable')).toBeNull();
    });

    it('closes without a write when the current category is re-picked', async () => {
      queueLoad();
      await renderLoaded();

      await click('Change category, currently Fruit');
      await click('Category: Fruit');

      // A no-op update would still bump `foods` for no reason; more to the
      // point, the row must not be reachable as a write with no change.
      expect(mockDb.writes).toHaveLength(0);
      expect(screen.queryByLabelText('Category: Protein')).toBeNull();

      // The no-op must hand the latch back: a real change made afterwards
      // still has to save, not be silently swallowed.
      await click('Change category, currently Fruit');
      await click('Category: Vegetable');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(mockDb.writes[0]).toMatchObject({ kind: 'update', values: { category: 'vegetable' } });
    });

    it('alerts on a failed write and leaves the row open to retry', async () => {
      queueLoad();
      await renderLoaded();

      let failNext = true;
      (mockDb.db as { update: unknown }).update = () => ({
        set: (values: unknown) => ({
          where: (where: unknown) => {
            if (failNext) return Promise.reject(new Error('update failed'));
            mockDb.writes.push({ kind: 'update' as const, values, where });
            return Promise.resolve();
          },
        }),
      });

      await click('Change category, currently Fruit');
      await click('Category: Grain');

      expect(alertSpy).toHaveBeenCalledWith('Error', expect.stringContaining('Failed to change category'));
      // Still Fruit, and the chip row is still open, so the retry is one tap.
      expect(screen.getByLabelText('Change category, currently Fruit')).toBeTruthy();

      // The latch is released in `finally`, so the retry is not stranded.
      failNext = false;
      await click('Category: Grain');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(screen.getByLabelText('Change category, currently Grain')).toBeTruthy();
    });
  });

  describe('default preparation (v0.5.161)', () => {
    it('offers to set a preparation when the food has none', async () => {
      queueLoad();
      await renderLoaded();

      expect(screen.queryByLabelText('Preparation: Steamed')).toBeNull();
      await click('Set default preparation');
      expect(screen.getByLabelText('Preparation: Steamed')).toBeTruthy();
      expect(screen.getByLabelText('Preparation: Raw')).toBeTruthy();
    });

    it('persists the picked preparation and reflects it in the tag', async () => {
      queueLoad();
      await renderLoaded();

      await click('Set default preparation');
      await click('Preparation: Steamed');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      // Stored lowercase (the schema/constant shape), displayed title-cased.
      expect(mockDb.writes[0]).toEqual({
        kind: 'update',
        values: { defaultPreparation: 'steamed' },
        where: expect.anything(),
      });
      expect(screen.getByLabelText('Change preparation, currently Steamed')).toBeTruthy();
      expect(screen.queryByLabelText('Preparation: Steamed')).toBeNull();
    });

    it('clears the preparation when the selected chip is re-tapped', async () => {
      // The load-bearing difference from the category editor: this field is
      // nullable, so "not recorded" is a legal state and must stay reachable.
      // A no-op-on-re-tap (the category shape) would make a mis-tap permanent.
      queueLoad({ ...FOOD, defaultPreparation: 'baked' });
      await renderLoaded();

      await click('Change preparation, currently Baked');
      await click('Preparation: Baked');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(mockDb.writes[0]).toEqual({
        kind: 'update',
        values: { defaultPreparation: null },
        where: expect.anything(),
      });
      expect(screen.getByLabelText('Set default preparation')).toBeTruthy();
    });

    it('replaces an existing preparation with a different one', async () => {
      queueLoad({ ...FOOD, defaultPreparation: 'baked' });
      await renderLoaded();

      await click('Change preparation, currently Baked');
      await click('Preparation: Fried');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(mockDb.writes[0]).toEqual({
        kind: 'update',
        values: { defaultPreparation: 'fried' },
        where: expect.anything(),
      });
      expect(screen.getByLabelText('Change preparation, currently Fried')).toBeTruthy();
    });

    it('alerts on a failed write and leaves the row open to retry', async () => {
      queueLoad();
      await renderLoaded();

      let failNext = true;
      (mockDb.db as { update: unknown }).update = () => ({
        set: (values: unknown) => ({
          where: (where: unknown) => {
            if (failNext) return Promise.reject(new Error('update failed'));
            mockDb.writes.push({ kind: 'update' as const, values, where });
            return Promise.resolve();
          },
        }),
      });

      await click('Set default preparation');
      await click('Preparation: Roasted');

      expect(alertSpy).toHaveBeenCalledWith(
        'Error',
        expect.stringContaining('Failed to change preparation'),
      );
      // Unchanged, and the row is still open, so the retry is one tap.
      expect(screen.getByLabelText('Set default preparation')).toBeTruthy();

      // The latch is released in `finally`, so the retry is not stranded.
      failNext = false;
      await click('Preparation: Roasted');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(screen.getByLabelText('Change preparation, currently Roasted')).toBeTruthy();
    });
  });

  describe('delete (v0.5.138)', () => {
    it('names the food and its blast radius in the confirm alert', async () => {
      queueLoad();
      await renderLoaded();
      await click('Delete Apple');

      expect(alertSpy).toHaveBeenCalled();
      expect(alertSpy.mock.calls[0][0]).toBe('Delete Food?');
      // Exposures are family-wide per food, so the copy must not let a parent
      // assume the delete is scoped to the selected child.
      expect(alertSpy.mock.calls[0][1]).toContain('every child');
      expect(alertSpy.mock.calls[0][1]).toContain('Apple');
    });

    it('deletes nothing until the destructive button is pressed', async () => {
      queueLoad();
      await renderLoaded();
      await click('Delete Apple');

      expect(mockDb.writes).toHaveLength(0);
      await confirmAlert(alertSpy, 'Cancel');
      expect(mockDb.writes).toHaveLength(0);
      expect(mockRouter.replace).not.toHaveBeenCalled();
    });

    it('runs the dependents-first cascade and leaves the screen on confirm', async () => {
      queueLoad();
      await renderLoaded();
      await click('Delete Apple');
      await confirmAlert(alertSpy, 'Delete');

      // food_chains, then exposures, then the food row itself — the ordering
      // itself is pinned by cascade-delete.test.ts; here we pin that the
      // screen actually runs the cascade rather than a bare food delete.
      expect(mockDb.writes.map((w) => w.kind)).toEqual(['delete', 'delete', 'delete']);
      expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)/foods');
    });

    it('alerts and stays on the food when the cascade fails part-way, and a retry finishes it', async () => {
      // Fail the second step (exposures), after food_chains already went: the
      // half-done state a real I/O error leaves. Leaving the screen here would
      // hide a food that still exists; holding the latch would strand it.
      const realDelete = (mockDb.db as { delete: unknown }).delete;
      let calls = 0;
      (mockDb.db as { delete: unknown }).delete = (table: unknown) => {
        calls += 1;
        if (calls === 2) return { where: () => Promise.reject(new Error('delete failed')) };
        return (realDelete as (t: unknown) => unknown)(table);
      };

      queueLoad();
      await renderLoaded();
      await click('Delete Apple');
      await confirmAlert(alertSpy, 'Delete');

      await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(2));
      expect(alertSpy.mock.calls[1]).toEqual(['Error', 'Failed to delete food. Please try again.']);
      expect(mockRouter.replace).not.toHaveBeenCalled();
      expect(mockDb.writes).toHaveLength(1);

      alertSpy.mockClear();
      await click('Delete Apple');
      await confirmAlert(alertSpy, 'Delete');

      await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)/foods'));
      // The retry re-runs the whole cascade; deleting already-gone chains is a no-op.
      expect(mockDb.writes).toHaveLength(4);
    });
  });

  /**
   * The bump-stage action (v0.2.0) is the app's second write path and the
   * only one reachable without opening the Log form. Every row it writes is
   * counted toward the 15/20/30 acceptance threshold and moves the food
   * through the SOS hierarchy, so two things have to hold: it must write the
   * *next* stage rather than the current one, and it must never write at all
   * without a selected child.
   */
  describe('bump stage (v0.2.0)', () => {
    /** An exposure row as the screen's second read projects it. */
    const exposureAt = (stage: string) => ({
      id: `exp-${stage}`,
      stage,
      rating: null,
      notes: null,
      occurredAt: new Date(0),
      mealType: null,
      temperature: null,
      texture: null,
      setting: null,
    });

    /** The handler's family check on the selected child, then its reload. */
    function queueOwnChildThenReload() {
      mockDb.queueSelect([{ id: 'child-1' }]);
      queueLoad();
    }

    async function tapBump(label: string) {
      await act(async () => {
        fireEvent.click(screen.getByLabelText(label));
      });
    }

    it('offers the entry stage for a food with no exposures and records it', async () => {
      queueLoad();
      await renderLoaded();
      queueOwnChildThenReload();

      await tapBump('Bump to Tolerate');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      const values = (mockDb.writes[0] as { values: Record<string, unknown> }).values;
      expect(values).toEqual(
        expect.objectContaining({
          childId: 'child-1',
          foodId: 'food-1',
          stage: 'tolerate',
          // A one-tap bump records no dimensions; "not recorded" has to
          // round-trip as absent, not as an empty string or a 0 rating.
          rating: null,
          mealType: null,
          notes: null,
        }),
      );
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('advances one step past the highest stage already reached', async () => {
      // The load-bearing case: writing the *current* stage would add an
      // exposure toward the threshold without moving the hierarchy, which
      // reads on screen as the bump having silently done nothing.
      queueLoad(FOOD, [exposureAt('tolerate'), exposureAt('smell')]);
      await renderLoaded();
      queueOwnChildThenReload();

      await tapBump('Bump to Touch');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect((mockDb.writes[0] as { values: { stage: string } }).values.stage).toBe('touch');
    });

    it("refuses to write when the selected child is not in this family", async () => {
      // The check's read comes back empty: the persisted selection names a
      // child of another family. Mutation-paired with the real-SQL test in
      // id-family-scope.test.tsx, which proves the predicate itself.
      queueLoad();
      await renderLoaded();
      mockDb.queueSelect([]);

      await tapBump('Bump to Tolerate');

      await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('No child selected', expect.any(String)));
      expect(mockDb.writes).toHaveLength(0);
    });

    it('does not offer a bump past the top of the hierarchy', async () => {
      queueLoad(FOOD, [exposureAt('eat')]);
      await renderLoaded();

      expect(screen.queryByLabelText(/^Bump to /)).toBeNull();
      expect(mockDb.writes).toHaveLength(0);
    });

    it('does not offer a bump when no child is selected', async () => {
      // An exposure row with a blank childId is dropped silently by every
      // downstream join, so the action must be unreachable rather than a
      // no-op handler behind a live button.
      useChildStore.getState().clear();
      queueLoad();
      await renderLoaded();

      expect(screen.queryByLabelText(/^Bump to /)).toBeNull();
      // Limit recorded rather than papered over: the handler's own
      // `!selectedChildId` early return is defence-in-depth behind this
      // render gate, so relaxing it alone leaves the suite green — with no
      // child there is no button to press. The gate is what is observable.
    });

    it('alerts on a failed bump and stays retryable', async () => {
      let failNext = true;
      (mockDb.db as { insert: unknown }).insert = () => ({
        values: (values: unknown) => {
          if (failNext) return Promise.reject(new Error('insert failed'));
          mockDb.writes.push({ kind: 'insert', values });
          return Promise.resolve();
        },
      });

      queueLoad();
      await renderLoaded();
      mockDb.queueSelect([{ id: 'child-1' }]);
      await tapBump('Bump to Tolerate');

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(alertSpy.mock.calls[0][0]).toBe('Error');

      // The latch is released in `finally`, so the retry gets through.
      failNext = false;
      queueOwnChildThenReload();
      await tapBump('Bump to Tolerate');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
    });
  });

  /**
   * Deleting a single exposure. Before this, a mis-logged exposure (wrong
   * food, wrong stage, a double-tap) was permanent: it inflates the per-food
   * count the 15/20/30 acceptance threshold is read from, and it can fix the
   * food's highest reached stage at a level the child never reached. The only
   * removal path was the v0.5.138 Delete Food cascade, which discards *every*
   * exposure for the food across every child.
   */
  describe('delete a single exposure', () => {
    const exp = (id: string, stage: string) => ({
      id,
      stage,
      rating: null,
      notes: null,
      occurredAt: new Date(2026, 0, 15),
      mealType: null,
      temperature: null,
      texture: null,
      setting: null,
    });

    const deleteRow = (stage: string) =>
      screen.getByLabelText(new RegExp(`^Delete ${stage} exposure from `));

    it('offers a delete action per exposure row', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell'), exp('exp-2', 'tolerate')]);
      await renderLoaded();

      expect(deleteRow('Smell')).toBeTruthy();
      expect(deleteRow('Tolerate')).toBeTruthy();
    });

    it('names the exposure in the confirm copy and writes nothing on cancel', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell')]);
      await renderLoaded();

      fireEvent.click(deleteRow('Smell'));

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      const [title, message] = alertSpy.mock.calls[0];
      expect(title).toBe('Delete Exposure?');
      expect(message).toContain('Smell');
      expect(message).toContain('Apple');
      expect(message).toContain('permanently deleted');
      // Cancel is the default: nothing is written until Delete is pressed.
      expect(mockDb.writes).toHaveLength(0);
      expect(screen.getByText('Exposure History (1)')).toBeTruthy();
    });

    it('issues exactly one delete scoped to that exposure id and drops the row', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell'), exp('exp-2', 'tolerate')]);
      await renderLoaded();

      fireEvent.click(deleteRow('Smell'));
      await confirmAlert(alertSpy, 'Delete');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      const write = mockDb.writes[0] as { kind: string; where: unknown };
      expect(write.kind).toBe('delete');
      // Scoped to the row the user named — a drifted predicate would take
      // out an unrelated exposure with no on-screen cue.
      expect(write.where).toEqual(eq(schema.exposures.id, 'exp-1'));

      // Patched locally rather than reloaded; the surviving row stays.
      await waitFor(() => expect(screen.getByText('Exposure History (1)')).toBeTruthy());
      expect(screen.queryByLabelText(/^Delete Smell exposure/)).toBeNull();
      expect(deleteRow('Tolerate')).toBeTruthy();
    });

    it('moves the bump target back down when the highest-stage row is deleted', async () => {
      // The load-bearing half. Without recomputing the highest stage from the
      // remaining rows, the screen keeps offering the next stage past a level
      // the child no longer has any exposure at.
      queueLoad(FOOD, [exp('exp-1', 'smell'), exp('exp-2', 'tolerate')]);
      await renderLoaded();
      expect(screen.getByLabelText('Bump to Touch')).toBeTruthy();

      fireEvent.click(deleteRow('Smell'));
      await confirmAlert(alertSpy, 'Delete');

      await waitFor(() => expect(screen.getByLabelText('Bump to Interact')).toBeTruthy());
      expect(screen.queryByLabelText('Bump to Touch')).toBeNull();
    });

    it('returns to the entry stage when the last exposure is deleted', async () => {
      queueLoad(FOOD, [exp('exp-1', 'taste')]);
      await renderLoaded();

      fireEvent.click(deleteRow('Taste'));
      await confirmAlert(alertSpy, 'Delete');

      await waitFor(() => expect(screen.getByText('No exposures yet for this food.')).toBeTruthy());
      expect(screen.getByLabelText('Bump to Tolerate')).toBeTruthy();
    });

    it('alerts on a failed delete, keeps the row, and stays retryable', async () => {
      let failNext = true;
      (mockDb.db as { delete: unknown }).delete = () => ({
        where: (where: unknown) => {
          if (failNext) return Promise.reject(new Error('delete failed'));
          mockDb.writes.push({ kind: 'delete', where });
          return Promise.resolve();
        },
      });

      queueLoad(FOOD, [exp('exp-1', 'smell')]);
      await renderLoaded();

      fireEvent.click(deleteRow('Smell'));
      await confirmAlert(alertSpy, 'Delete');

      await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(2));
      expect(alertSpy.mock.calls[1][0]).toBe('Error');
      // The row survives a failed delete rather than disappearing optimistically.
      expect(screen.getByText('Exposure History (1)')).toBeTruthy();

      // The latch is released in `finally`, so the retry gets through.
      failNext = false;
      alertSpy.mockClear();
      fireEvent.click(deleteRow('Smell'));
      await confirmAlert(alertSpy, 'Delete');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
    });
  });

  /**
   * The safe-food flag (v0.3.0) is what pins a food to the Foods tab's
   * preferred row — the SOS "safe food kept available alongside new
   * targets". The toggle patches local state rather than reloading, so the
   * on-screen state and the persisted value can drift apart.
   */
  describe('safe food toggle (v0.3.0)', () => {
    it('persists the flip and follows it on screen', async () => {
      queueLoad();
      await renderLoaded();
      expect(screen.getByText('Mark as Safe Food')).toBeTruthy();

      await click('Mark as safe food');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(mockDb.writes[0]).toEqual({ kind: 'update', values: { isSafeFood: true }, where: expect.anything() });
      // Read through the toggle's own description, which is unique — the
      // header also grows a "Safe Food" badge once the flag is on.
      expect(screen.getByText('Pinned to the top of the Foods tab')).toBeTruthy();
    });

    it('unmarks a food that is already pinned', async () => {
      // Without this, a mis-tapped safe food is permanent: the flag drives
      // the Foods tab's preferred row, and there is no other surface to
      // clear it from.
      queueLoad({ ...FOOD, isSafeFood: true });
      await renderLoaded();
      expect(screen.getByText('Pinned to the top of the Foods tab')).toBeTruthy();

      await click('Mark as safe food');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(mockDb.writes[0]).toEqual({ kind: 'update', values: { isSafeFood: false }, where: expect.anything() });
      expect(screen.getByText('A food your child already accepts')).toBeTruthy();
    });

    it('leaves the on-screen state on the old value when the write fails', async () => {
      (mockDb.db as { update: unknown }).update = () => ({
        set: () => ({ where: () => Promise.reject(new Error('update failed')) }),
      });

      queueLoad();
      await renderLoaded();
      await click('Mark as safe food');

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(alertSpy.mock.calls[0][0]).toBe('Error');
      // Showing the pinned copy after a failed write would tell the parent
      // the food is pinned when the Foods tab will not pin it.
      expect(screen.getByText('Mark as Safe Food')).toBeTruthy();
      expect(screen.queryByText('Pinned to the top of the Foods tab')).toBeNull();
    });

    /**
     * Hold the first update open until the test resolves it; later updates go
     * through the normal recorder. Models a slow safe-food write.
     */
    function holdFirstUpdate() {
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      const realUpdate = (mockDb.db as { update: (t: unknown) => unknown }).update;
      let calls = 0;
      (mockDb.db as { update: unknown }).update = (table: unknown) => {
        calls += 1;
        if (calls > 1) return realUpdate(table);
        return { set: () => ({ where: () => held }) };
      };
      return () => act(async () => { release(); });
    }

    it('does not undo a category change that lands while the toggle is saving', async () => {
      // Each food-level editor patches local state from its own render's
      // `food`. A toggle that resolves after a category change used to spread
      // the pre-change row back over it, so the screen showed the old
      // category while SQLite held the new one.
      queueLoad();
      await renderLoaded();
      const releaseToggle = holdFirstUpdate();

      await click('Mark as safe food');
      await click('Change category, currently Fruit');
      await click('Category: Vegetable');
      expect(screen.getByLabelText('Change category, currently Vegetable')).toBeTruthy();

      await releaseToggle();

      expect(screen.getByText('Pinned to the top of the Foods tab')).toBeTruthy();
      expect(screen.getByLabelText('Change category, currently Vegetable')).toBeTruthy();
    });

    it('ignores a second tap while the first write is in flight', async () => {
      // Two taps in one in-flight window both read the same `isSafeFood`, so
      // both wrote the same value: the second tap was silently lost instead
      // of being refused. The latch makes the refusal explicit.
      queueLoad();
      await renderLoaded();
      const releaseToggle = holdFirstUpdate();

      await click('Mark as safe food');
      await click('Mark as safe food');
      await releaseToggle();

      expect(mockDb.writes).toHaveLength(0); // the held write is not recorded
      expect(screen.getByText('Pinned to the top of the Foods tab')).toBeTruthy();

      // ...and the latch is released, so the next tap un-pins it.
      await click('Mark as safe food');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(mockDb.writes[0]).toEqual({ kind: 'update', values: { isSafeFood: false }, where: expect.anything() });
      expect(screen.getByText('A food your child already accepts')).toBeTruthy();
    });

    it('does not undo the toggle when a category change resolves after it', async () => {
      // The reverse order: the category write is the slow one.
      queueLoad();
      await renderLoaded();
      const releaseCategory = holdFirstUpdate();

      await click('Change category, currently Fruit');
      await click('Category: Vegetable');
      await click('Mark as safe food');
      expect(screen.getByText('Pinned to the top of the Foods tab')).toBeTruthy();

      await releaseCategory();

      expect(screen.getByLabelText('Change category, currently Vegetable')).toBeTruthy();
      expect(screen.getByText('Pinned to the top of the Foods tab')).toBeTruthy();
    });
  });


  /**
   * Correcting a logged exposure's stage in place.
   *
   * v0.5.163 made an exposure deletable but not editable, so a mis-tapped
   * stage could only be fixed by delete-and-re-log — which discards the
   * row's original `createdAt` and every optional dimension recorded with
   * it. Stage is the field that most needs correcting: `getHighestStage`
   * reads it, so one wrong tap fixes the food's highest reached level at a
   * stage the child never reached, which then drives the "Bump to X" target
   * and the dashboard's stage distribution.
   */
  describe('edit an exposure stage', () => {
    const exp = (id: string, stage: string) => ({
      id,
      stage,
      rating: null,
      notes: null,
      occurredAt: new Date(2026, 0, 15),
      mealType: null,
      temperature: null,
      texture: null,
      setting: null,
    });

    const editRow = (stage: string) =>
      screen.getByLabelText(new RegExp(`^Change stage of ${stage} exposure from `));

    /** `click()` takes a literal label; the row labels embed a formatted date. */
    const openEditor = async (stage: string) => {
      await act(async () => {
        fireEvent.click(editRow(stage));
      });
    };

    it('offers an edit action per exposure row and opens a chip row', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell'), exp('exp-2', 'tolerate')]);
      await renderLoaded();

      expect(editRow('Tolerate')).toBeTruthy();
      // Closed until asked for — the chip row is per-row, so leaving every
      // row expanded would bury the history under six chips apiece.
      expect(screen.queryByLabelText('Set stage: Touch')).toBeNull();

      await openEditor('Smell');
      expect(screen.getByLabelText('Set stage: Touch')).toBeTruthy();
    });

    it('persists the picked stage, patches the row, and closes the chip row', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell')]);
      await renderLoaded();

      await openEditor('Smell');
      await click('Set stage: Taste');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      const write = mockDb.writes[0] as {
        kind: string;
        values: Record<string, unknown>;
        where: unknown;
      };
      expect(write.kind).toBe('update');
      expect(write.values).toEqual({ stage: 'taste' });
      // Scoped to the row the user named. A predicate keyed on foodId would
      // rewrite the whole history with no on-screen cue.
      expect(write.where).toEqual(eq(schema.exposures.id, 'exp-1'));

      // Patched locally rather than reloaded — this screen loads in a
      // useEffect, not on focus.
      await waitFor(() =>
        expect(
          screen.getByLabelText(/^Change stage of Taste exposure from /),
        ).toBeTruthy(),
      );
      expect(screen.queryByLabelText(/^Change stage of Smell exposure/)).toBeNull();
      // Picking a chip is the commit, so the row closes on success.
      expect(screen.queryByLabelText('Set stage: Touch')).toBeNull();
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('moves the bump target when the highest-stage row is corrected downward', async () => {
      // The load-bearing half, and the reason this feature exists: a stage
      // logged too high must be correctable *without* discarding the row,
      // and the "Bump to X" target has to follow it back down.
      queueLoad(FOOD, [exp('exp-1', 'taste'), exp('exp-2', 'tolerate')]);
      await renderLoaded();
      expect(screen.getByLabelText('Bump to Eat')).toBeTruthy();

      await openEditor('Taste');
      await click('Set stage: Interact');

      await waitFor(() => expect(screen.getByLabelText('Bump to Smell')).toBeTruthy());
      expect(screen.queryByLabelText('Bump to Eat')).toBeNull();
      // The row itself survives — this is a correction, not a delete.
      expect(screen.getByText('Exposure History (2)')).toBeTruthy();
    });

    it('moves the bump target up when a row is corrected upward', async () => {
      // The mirror direction, so a recompute that only ever lowers the
      // target fails loudly.
      queueLoad(FOOD, [exp('exp-1', 'tolerate')]);
      await renderLoaded();
      expect(screen.getByLabelText('Bump to Interact')).toBeTruthy();

      await openEditor('Tolerate');
      await click('Set stage: Touch');

      await waitFor(() => expect(screen.getByLabelText('Bump to Taste')).toBeTruthy());
    });

    it('re-picking the current stage writes nothing and closes the row', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell')]);
      await renderLoaded();

      await openEditor('Smell');
      await click('Set stage: Smell');

      expect(mockDb.writes).toHaveLength(0);
      expect(screen.queryByLabelText('Set stage: Touch')).toBeNull();
      expect(alertSpy).not.toHaveBeenCalled();

      // The row-edit latch is shared by every row's editors, so a no-op that
      // kept it would silently swallow every later correction on the screen.
      await openEditor('Smell');
      await click('Set stage: Touch');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(mockDb.writes[0]).toMatchObject({ kind: 'update', values: { stage: 'touch' } });
    });

    it('alerts on a failed write, keeps the old stage, and stays retryable', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell')]);
      await renderLoaded();

      // `failReads()` covers reads only; this screen's edit path issues a
      // write, so replace `update` for exactly one call.
      const target = mockDb.db as unknown as { update: (...a: unknown[]) => unknown };
      const realUpdate = target.update;
      let failed = false;
      target.update = (...args: unknown[]) => {
        if (failed) return realUpdate(...args);
        failed = true;
        return {
          set: () => ({ where: () => Promise.reject(new Error('boom')) }),
        };
      };

      await openEditor('Smell');
      await click('Set stage: Taste');

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(alertSpy.mock.calls[0][0]).toBe('Error');
      // No optimistic patch: the row still reads at its stored stage.
      expect(screen.getByLabelText(/^Change stage of Smell exposure from /)).toBeTruthy();
      // The chip row is left open so the retry is one tap, and the latch was
      // released in `finally` so the retry actually reaches the DB.
      expect(screen.getByLabelText('Set stage: Taste')).toBeTruthy();

      await click('Set stage: Taste');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
    });
  });

  describe('row writes that overlap a bump (v0.5.207)', () => {
    // A row write patches `exposuresList` when it resolves, but the one-tap
    // Bump is not gated by `rowBusy` — it inserts and reloads the list while
    // the row write is still in flight. A row write that patched the list it
    // captured when it *started* spread that stale list back over the reload,
    // and the bumped exposure vanished from the history until the next mount.
    const exp = (id: string, stage: string) => ({
      id,
      stage,
      rating: null,
      notes: null,
      occurredAt: new Date(2026, 0, 15),
      mealType: null,
      temperature: null,
      texture: null,
      setting: null,
    });

    /** Hold the first write of `kind` open until the returned release runs. */
    function holdFirst(kind: 'update' | 'delete') {
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      const dbAny = mockDb.db as Record<string, unknown>;
      const real = dbAny[kind] as (t: unknown) => unknown;
      let calls = 0;
      dbAny[kind] = (table: unknown) => {
        calls += 1;
        if (calls > 1) return real(table);
        return kind === 'update'
          ? { set: () => ({ where: () => held }) }
          : { where: () => held };
      };
      return () => act(async () => { release(); });
    }

    /** The bump's family check, then its reload with the freshly bumped row. */
    async function bumpWithReload(label: string, reloaded: unknown[]) {
      mockDb.queueSelect([{ id: 'child-1' }]);
      queueLoad(FOOD, reloaded);
      await act(async () => {
        fireEvent.click(screen.getByLabelText(label));
      });
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
    }

    it('keeps the bumped exposure when a stage edit resolves after it', async () => {
      queueLoad(FOOD, [exp('exp-1', 'tolerate')]);
      await renderLoaded();
      const release = holdFirst('update');

      await act(async () => {
        fireEvent.click(screen.getByLabelText(/^Change stage of Tolerate exposure from /));
      });
      await click('Set stage: Smell');
      await bumpWithReload('Bump to Interact', [exp('exp-2', 'interact'), exp('exp-1', 'tolerate')]);
      await release();

      await waitFor(() =>
        expect(screen.getByLabelText(/^Change stage of Smell exposure from /)).toBeTruthy(),
      );
      expect(screen.getByLabelText(/^Change stage of Interact exposure from /)).toBeTruthy();
      expect(screen.getByText('Exposure History (2)')).toBeTruthy();
      // Highest reached is now Smell (the edit), so the next bump is Touch.
      expect(screen.getByLabelText('Bump to Touch')).toBeTruthy();
    });

    it('keeps the bumped exposure when a single-exposure delete resolves after it', async () => {
      queueLoad(FOOD, [exp('exp-1', 'tolerate'), exp('exp-0', 'tolerate')]);
      await renderLoaded();
      const release = holdFirst('delete');

      // Two Tolerate rows so the delete leaves the highest stage in place;
      // the first is exp-1, per the load order.
      fireEvent.click(screen.getAllByLabelText(/^Delete Tolerate exposure from /)[0]);
      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      const buttons = alertSpy.mock.calls[0][2] as { text: string; onPress?: () => unknown }[];
      // Not awaited: the delete is held open while the bump runs.
      await act(async () => {
        void buttons.find((b) => b.text === 'Delete')!.onPress?.();
      });
      await bumpWithReload('Bump to Interact', [
        exp('exp-2', 'interact'),
        exp('exp-1', 'tolerate'),
        exp('exp-0', 'tolerate'),
      ]);
      await release();

      await waitFor(() => expect(screen.getByText('Exposure History (2)')).toBeTruthy());
      expect(screen.getByLabelText(/^Delete Interact exposure from /)).toBeTruthy();
      expect(screen.getByLabelText('Bump to Smell')).toBeTruthy();
    });
  });

  describe('edit an exposure rating', () => {
    const exp = (id: string, stage: string, rating: number | null) => ({
      id,
      stage,
      rating,
      notes: null,
      occurredAt: new Date(2026, 0, 15),
      mealType: null,
      temperature: null,
      texture: null,
      setting: null,
    });

    const ratingRow = (stage: string) =>
      screen.getByLabelText(new RegExp(`^Change rating of ${stage} exposure from `));

    /** `click()` takes a literal label; the row labels embed a formatted date. */
    const openEditor = async (stage: string) => {
      await act(async () => {
        fireEvent.click(ratingRow(stage));
      });
    };

    it('offers a rating action per exposure row and opens a chip row', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', null), exp('exp-2', 'tolerate', 3)]);
      await renderLoaded();

      expect(ratingRow('Tolerate')).toBeTruthy();
      // Closed until asked for — five chips per row would bury the history.
      expect(screen.queryByLabelText('Set rating: Willing')).toBeNull();

      await openEditor('Smell');
      expect(screen.getByLabelText('Set rating: Willing')).toBeTruthy();
    });

    it('persists the picked rating scoped to that row and closes the chip row', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', null)]);
      await renderLoaded();

      await openEditor('Smell');
      await click('Set rating: Willing');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      const write = mockDb.writes[0] as {
        kind: string;
        values: Record<string, unknown>;
        where: unknown;
      };
      expect(write.kind).toBe('update');
      expect(write.values).toEqual({ rating: 4 });
      // Scoped to the row the user named. A predicate keyed on foodId would
      // rewrite every rating in the history with no on-screen cue.
      expect(write.where).toEqual(eq(schema.exposures.id, 'exp-1'));

      // Picking a chip is the commit, so the row closes on success.
      await waitFor(() => expect(screen.queryByLabelText('Set rating: Willing')).toBeNull());
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('re-picking the current rating clears it to null', async () => {
      // The load-bearing case, and the one difference from the v0.5.160
      // category editor: `exposures.rating` is nullable, so "not recorded"
      // has to stay reachable or a mis-tap is permanent all over again.
      queueLoad(FOOD, [exp('exp-1', 'smell', 4)]);
      await renderLoaded();

      await openEditor('Smell');
      await click('Set rating: Willing');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      const write = mockDb.writes[0] as { values: Record<string, unknown> };
      expect(write.values).toEqual({ rating: null });

      // The local patch followed, so re-opening offers a clean slate — a
      // screen that only wrote `null` to the DB would still highlight the
      // old chip and re-tapping would look like a no-op.
      await waitFor(() => expect(screen.queryByLabelText('Set rating: Willing')).toBeNull());
      await openEditor('Smell');
      await click('Set rating: Willing');
      await waitFor(() => expect(mockDb.writes).toHaveLength(2));
      expect((mockDb.writes[1] as { values: Record<string, unknown> }).values).toEqual({
        rating: 4,
      });
    });

    it('replaces a different rating rather than clearing it', async () => {
      // Regression lock: a contributor implementing the deselect as "always
      // clear first" would make switching ratings a two-tap operation.
      queueLoad(FOOD, [exp('exp-1', 'smell', 2)]);
      await renderLoaded();

      await openEditor('Smell');
      await click('Set rating: Enjoyed');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect((mockDb.writes[0] as { values: Record<string, unknown> }).values).toEqual({
        rating: 5,
      });
    });

    it('alerts on a failed write, keeps the old rating, and stays retryable', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', 2)]);
      await renderLoaded();

      // `failReads()` covers reads only; this path issues a write, so
      // replace `update` for exactly one call.
      const target = mockDb.db as unknown as { update: (...a: unknown[]) => unknown };
      const realUpdate = target.update;
      let failed = false;
      target.update = (...args: unknown[]) => {
        if (failed) return realUpdate(...args);
        failed = true;
        return {
          set: () => ({ where: () => Promise.reject(new Error('boom')) }),
        };
      };

      await openEditor('Smell');
      await click('Set rating: Enjoyed');

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(alertSpy.mock.calls[0][0]).toBe('Error');
      // The chip row is left open so the retry is one tap, and the latch was
      // released in `finally` so the retry actually reaches the DB.
      expect(screen.getByLabelText('Set rating: Enjoyed')).toBeTruthy();

      await click('Set rating: Enjoyed');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      // No optimistic patch: the stored 2 survived the failure, so the
      // retry still writes the replacement rather than a clear.
      expect((mockDb.writes[0] as { values: Record<string, unknown> }).values).toEqual({
        rating: 5,
      });
    });
  });

  describe('edit an exposure note', () => {
    const exp = (id: string, stage: string, notes: string | null) => ({
      id,
      stage,
      rating: null,
      notes,
      occurredAt: new Date(2026, 0, 15),
      mealType: null,
      temperature: null,
      texture: null,
      setting: null,
    });

    const notesRow = (stage: string) =>
      screen.getByLabelText(new RegExp(`^Change notes of ${stage} exposure from `));

    const openEditor = async (stage: string) => {
      await act(async () => {
        fireEvent.click(notesRow(stage));
      });
    };

    /** The harness runs on jest-expo/web, so TextInputs take `fireEvent.change`. */
    const typeNotes = (value: string) => {
      fireEvent.change(screen.getByLabelText('Exposure notes'), {
        target: { value },
      });
    };

    it('opens an editor seeded with the stored note', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', 'spat it out')]);
      await renderLoaded();

      expect(screen.queryByLabelText('Exposure notes')).toBeNull();
      await openEditor('Smell');
      expect(
        (screen.getByLabelText('Exposure notes') as HTMLTextAreaElement).value,
      ).toBe('spat it out');
    });

    it('persists the trimmed note scoped to that row and closes the editor', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', 'spat it out')]);
      await renderLoaded();

      await openEditor('Smell');
      typeNotes('  licked it, then smiled  ');
      await click('Save exposure notes');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      const write = mockDb.writes[0] as {
        kind: string;
        values: Record<string, unknown>;
        where: unknown;
      };
      expect(write.kind).toBe('update');
      // Trimmed by the schema, not by a hand-rolled check on this screen.
      expect(write.values).toEqual({ notes: 'licked it, then smiled' });
      // Scoped to the row the user named. A predicate keyed on foodId would
      // overwrite every note in the history with no on-screen cue.
      expect(write.where).toEqual(eq(schema.exposures.id, 'exp-1'));

      await waitFor(() => expect(screen.queryByLabelText('Exposure notes')).toBeNull());
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('clears the note to null when the draft is blanked', async () => {
      // `notes` is nullable, so "not recorded" has to stay reachable — an
      // editor that could only ever overwrite would make a stray note
      // permanent, which is the defect this closes.
      queueLoad(FOOD, [exp('exp-1', 'smell', 'spat it out')]);
      await renderLoaded();

      await openEditor('Smell');
      typeNotes('   ');
      await click('Save exposure notes');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect((mockDb.writes[0] as { values: Record<string, unknown> }).values).toEqual({
        notes: null,
      });

      // The local patch followed: re-opening shows an empty draft rather
      // than the stale note.
      await openEditor('Smell');
      expect(
        (screen.getByLabelText('Exposure notes') as HTMLTextAreaElement).value,
      ).toBe('');
    });

    it('writes nothing when the draft matches the stored note after trimming', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', 'spat it out')]);
      await renderLoaded();

      await openEditor('Smell');
      typeNotes('  spat it out  ');
      await click('Save exposure notes');

      expect(mockDb.writes).toHaveLength(0);
      expect(screen.queryByLabelText('Exposure notes')).toBeNull();
      expect(alertSpy).not.toHaveBeenCalled();

      // A real edit afterwards still saves — the no-op released the latch.
      await openEditor('Smell');
      typeNotes('ate two bites');
      await click('Save exposure notes');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(mockDb.writes[0]).toMatchObject({ kind: 'update', values: { notes: 'ate two bites' } });
    });

    it('rejects an over-long note through the schema and writes nothing', async () => {
      // The schema owns the 500-char cap; the screen must not reach the DB.
      queueLoad(FOOD, [exp('exp-1', 'smell', null)]);
      await renderLoaded();

      await openEditor('Smell');
      typeNotes('a'.repeat(501));
      await click('Save exposure notes');

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(alertSpy.mock.calls[0][0]).toBe('Invalid Notes');
      expect(mockDb.writes).toHaveLength(0);
      // Left open so the note can be shortened in place rather than retyped.
      expect(screen.getByLabelText('Exposure notes')).toBeTruthy();

      // ...and the shortened note must then save, not hit a stranded latch.
      typeNotes('a'.repeat(500));
      await click('Save exposure notes');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(mockDb.writes[0]).toMatchObject({ kind: 'update', values: { notes: 'a'.repeat(500) } });
    });

    it('cancel abandons the draft without writing', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', 'spat it out')]);
      await renderLoaded();

      await openEditor('Smell');
      typeNotes('discarded');
      await click('Cancel editing exposure notes');

      expect(mockDb.writes).toHaveLength(0);
      expect(screen.queryByLabelText('Exposure notes')).toBeNull();
      // Re-opening reseeds from the stored value, not the abandoned draft.
      await openEditor('Smell');
      expect(
        (screen.getByLabelText('Exposure notes') as HTMLTextAreaElement).value,
      ).toBe('spat it out');
    });

    it('alerts on a failed write, keeps the draft, and stays retryable', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', 'spat it out')]);
      await renderLoaded();

      const target = mockDb.db as unknown as { update: (...a: unknown[]) => unknown };
      const realUpdate = target.update;
      let failed = false;
      target.update = (...args: unknown[]) => {
        if (failed) return realUpdate(...args);
        failed = true;
        return {
          set: () => ({ where: () => Promise.reject(new Error('boom')) }),
        };
      };

      await openEditor('Smell');
      typeNotes('licked it');
      await click('Save exposure notes');

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(alertSpy.mock.calls[0][0]).toBe('Error');
      // The draft survives, so the retry is one tap and nothing is retyped.
      expect(
        (screen.getByLabelText('Exposure notes') as HTMLTextAreaElement).value,
      ).toBe('licked it');

      // The latch was released in `finally`, so the retry reaches the DB.
      await click('Save exposure notes');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect((mockDb.writes[0] as { values: Record<string, unknown> }).values).toEqual({
        notes: 'licked it',
      });
    });
  });

  describe('edit an exposure date', () => {
    const exp = (id: string, stage: string, occurredAt: Date) => ({
      id,
      stage,
      rating: null,
      notes: null,
      occurredAt,
      mealType: null,
      temperature: null,
      texture: null,
      setting: null,
    });

    const dateRow = (stage: string) =>
      screen.getByLabelText(new RegExp(`^Change date of ${stage} exposure from `));

    const openEditor = async (stage: string) => {
      await act(async () => {
        fireEvent.click(dateRow(stage));
      });
    };

    const typeDate = (value: string) => {
      fireEvent.change(screen.getByLabelText('Exposure date'), {
        target: { value },
      });
    };

    const input = () => screen.getByLabelText('Exposure date') as HTMLInputElement;

    it('opens an editor seeded with the stored date as a local YYYY-MM-DD', async () => {
      // 23:30 local is the neighbouring UTC day in most zones; seeding from
      // UTC would show the parent a day they never logged.
      queueLoad(FOOD, [exp('exp-1', 'smell', new Date(2026, 8, 10, 23, 30))]);
      await renderLoaded();

      expect(screen.queryByLabelText('Exposure date')).toBeNull();
      await openEditor('Smell');
      expect(input().value).toBe('2026-09-10');
    });

    it('persists the backdated day at local midnight, scoped to that row', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', new Date(2026, 8, 10, 8, 0))]);
      await renderLoaded();

      await openEditor('Smell');
      typeDate('2026-09-08');
      await click('Save exposure date');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      const write = mockDb.writes[0] as {
        kind: string;
        values: Record<string, unknown>;
        where: unknown;
      };
      expect(write.kind).toBe('update');
      // Local midnight, matching `resolveOccurredAt` and every date-bucketed
      // surface in the app. A UTC parse would land the row on the 7th for
      // every user west of Greenwich.
      expect(write.values).toEqual({ occurredAt: new Date(2026, 8, 8) });
      // Scoped to the row the user named — a foodId predicate would rewrite
      // the whole history's dates with no on-screen cue.
      expect(write.where).toEqual(eq(schema.exposures.id, 'exp-1'));

      await waitFor(() => expect(screen.queryByLabelText('Exposure date')).toBeNull());
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it("rejects a date before the child's birth, writes nothing and keeps the editor open", async () => {
      // A year typo here used to save a row dated before the child existed,
      // which the CSV then exported with a blank age_months (v0.5.291).
      queueLoad(FOOD, [exp('exp-1', 'smell', new Date(2026, 8, 10, 8, 0))]);
      await renderLoaded();

      await openEditor('Smell');
      typeDate('2026-09-08');
      mockDb.queueSelect([{ name: 'Emma', dateOfBirth: '2026-09-09' }]);
      await click('Save exposure date');

      await waitFor(() =>
        expect(alertSpy).toHaveBeenCalledWith('Invalid Date', "Date is before Emma's date of birth."),
      );
      expect(mockDb.writes).toHaveLength(0);
      expect(input().value).toBe('2026-09-08');
    });

    it('accepts a corrected date on the day of birth', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', new Date(2026, 8, 10, 8, 0))]);
      await renderLoaded();

      await openEditor('Smell');
      typeDate('2026-09-08');
      mockDb.queueSelect([{ name: 'Emma', dateOfBirth: '2026-09-08' }]);
      await click('Save exposure date');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('moving an older row onto today stores the current time, as the Log form does', async () => {
      // The editor resolves the draft against the row's own timestamp so an
      // untouched date is a no-op. Before v0.5.272 that same argument made
      // "today" mean the row's old day, so the row landed at today 00:00 and
      // sorted below every exposure logged earlier today.
      const now = new Date();
      const threeDaysAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3, 9, 0);
      queueLoad(FOOD, [exp('exp-1', 'smell', threeDaysAgo)]);
      await renderLoaded();

      await openEditor('Smell');
      typeDate(toLocalDateInput(now));
      const before = Date.now();
      await click('Save exposure date');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      const write = mockDb.writes[0] as { kind: string; values: { occurredAt: Date } };
      expect(write.kind).toBe('update');
      expect(write.values.occurredAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(write.values.occurredAt.getTime()).toBeLessThanOrEqual(Date.now());
    });

    it('re-sorts the history after a correction, because it is ordered by date', async () => {
      // The other three per-row editors never move a row. This one does:
      // pulling the older exposure ahead of the newer one must reorder the
      // list, or the corrected row sits in the wrong place until reload.
      queueLoad(FOOD, [
        exp('exp-1', 'taste', new Date(2026, 8, 10)),
        exp('exp-2', 'smell', new Date(2026, 8, 1)),
      ]);
      await renderLoaded();

      await openEditor('Smell');
      typeDate('2026-09-12');
      await click('Save exposure date');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      await waitFor(() => {
        const labels = screen
          .getAllByLabelText(/^Delete (Taste|Smell) exposure from /)
          .map((el) => el.getAttribute('aria-label') ?? '');
        expect(labels[0]).toContain('Smell');
        expect(labels[1]).toContain('Taste');
      });
    });

    it('places a row corrected onto a tied day by when it was logged', async () => {
      // A backdated row is stored at local midnight, so a correction onto a
      // day that already has one ties on `occurredAt`. The load orders ties
      // newest-logged first (EXPOSURES_NEWEST_FIRST); the in-memory re-sort
      // must agree, or the corrected row sits below an older-logged one
      // until the next load reorders it.
      queueLoad(FOOD, [
        { ...exp('exp-1', 'taste', new Date(2026, 8, 8)), createdAt: new Date(2026, 8, 8, 9) },
        { ...exp('exp-2', 'smell', new Date(2026, 8, 1)), createdAt: new Date(2026, 8, 9, 9) },
      ]);
      await renderLoaded();

      await openEditor('Smell');
      typeDate('2026-09-08');
      await click('Save exposure date');

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      await waitFor(() => {
        const labels = screen
          .getAllByLabelText(/^Delete (Taste|Smell) exposure from /)
          .map((el) => el.getAttribute('aria-label') ?? '');
        expect(labels[0]).toContain('Smell');
        expect(labels[1]).toContain('Taste');
      });
    });

    it('writes nothing when the draft names the day already stored', async () => {
      // Resolved against the row's own timestamp, so the stored time of day
      // survives instead of snapping to local midnight (or to now) and
      // silently reordering the history.
      const stored = new Date(2026, 8, 10, 14, 45);
      queueLoad(FOOD, [exp('exp-1', 'smell', stored)]);
      await renderLoaded();

      await openEditor('Smell');
      await click('Save exposure date');

      await waitFor(() => expect(screen.queryByLabelText('Exposure date')).toBeNull());
      expect(mockDb.writes).toHaveLength(0);
      expect(alertSpy).not.toHaveBeenCalled();

      // A real correction afterwards still saves — the no-op released the latch.
      await openEditor('Smell');
      typeDate('2026-09-08');
      await click('Save exposure date');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(mockDb.writes[0]).toMatchObject({ kind: 'update', values: { occurredAt: new Date(2026, 8, 8) } });
    });

    it('closes without an alert when an unchanged date is older than the schema allows', async () => {
      // The schema rejects dates over 2 years old, but that bound is for new
      // entries. Re-saving the date a row already has must stay a no-op, or
      // every exposure in an aging history becomes un-closable via Save.
      const now = new Date();
      const stored = new Date(now.getFullYear() - 3, now.getMonth(), 1, 14, 45);
      queueLoad(FOOD, [exp('exp-1', 'smell', stored)]);
      await renderLoaded();

      await openEditor('Smell');
      await click('Save exposure date');

      await waitFor(() => expect(screen.queryByLabelText('Exposure date')).toBeNull());
      expect(mockDb.writes).toHaveLength(0);
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('still rejects an unchanged-looking but malformed draft instead of closing', async () => {
      // The no-op check runs before validation, so it must compare the draft
      // itself: `resolveCorrectedOccurredAt` returns the stored instant for
      // unparseable input too, which would close the editor silently.
      queueLoad(FOOD, [exp('exp-1', 'smell', new Date(2026, 8, 10))]);
      await renderLoaded();

      await openEditor('Smell');
      typeDate('2026-9-10');
      await click('Save exposure date');

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(alertSpy.mock.calls[0][0]).toBe('Invalid Date');
      expect(mockDb.writes).toHaveLength(0);
    });

    it('writes nothing when the draft is blanked, because occurredAt is NOT NULL', async () => {
      // Unlike notes (v0.5.169) and rating (v0.5.168) there is no clear path:
      // "not recorded" is not a legal state for this column.
      queueLoad(FOOD, [exp('exp-1', 'smell', new Date(2026, 8, 10))]);
      await renderLoaded();

      await openEditor('Smell');
      typeDate('   ');
      await click('Save exposure date');

      await waitFor(() => expect(screen.queryByLabelText('Exposure date')).toBeNull());
      expect(mockDb.writes).toHaveLength(0);
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('rejects a future date via the schema, writes nothing, and stays open', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', new Date(2026, 8, 10))]);
      await renderLoaded();

      const future = new Date(Date.now() + 40 * 24 * 60 * 60 * 1000);
      await openEditor('Smell');
      typeDate(
        `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(
          future.getDate(),
        ).padStart(2, '0')}`,
      );
      await click('Save exposure date');

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(alertSpy.mock.calls[0][0]).toBe('Invalid Date');
      expect(mockDb.writes).toHaveLength(0);
      // Left open so the parent corrects in place instead of retyping.
      expect(input()).toBeTruthy();
    });

    it('rejects a malformed date via the schema and writes nothing', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', new Date(2026, 8, 10))]);
      await renderLoaded();

      await openEditor('Smell');
      // A calendar rollover, not a syntax error: `2026-02-30` would silently
      // become Mar 1 under a bare `new Date(...)`.
      typeDate('2026-02-30');
      await click('Save exposure date');

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(alertSpy.mock.calls[0][0]).toBe('Invalid Date');
      expect(mockDb.writes).toHaveLength(0);
      expect(input().value).toBe('2026-02-30');

      // Fixing the typo in place must then save, not hit a stranded latch.
      typeDate('2026-02-28');
      await click('Save exposure date');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(mockDb.writes[0]).toMatchObject({ kind: 'update', values: { occurredAt: new Date(2026, 1, 28) } });
    });

    it('abandons the draft on Cancel and reseeds from the stored value', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', new Date(2026, 8, 10))]);
      await renderLoaded();

      await openEditor('Smell');
      typeDate('2026-01-01');
      await click('Cancel editing exposure date');

      await waitFor(() => expect(screen.queryByLabelText('Exposure date')).toBeNull());
      expect(mockDb.writes).toHaveLength(0);
      await openEditor('Smell');
      expect(input().value).toBe('2026-09-10');
    });

    it('alerts on a failed write, keeps the draft, and stays retryable', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell', new Date(2026, 8, 10))]);
      await renderLoaded();

      const target = mockDb.db as unknown as { update: (...a: unknown[]) => unknown };
      const realUpdate = target.update;
      let failed = false;
      target.update = (...args: unknown[]) => {
        if (failed) return realUpdate(...args);
        failed = true;
        return {
          set: () => ({ where: () => Promise.reject(new Error('boom')) }),
        };
      };

      await openEditor('Smell');
      typeDate('2026-09-08');
      await click('Save exposure date');

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(alertSpy.mock.calls[0][0]).toBe('Error');
      expect(input().value).toBe('2026-09-08');

      // The latch was released in `finally`, so the retry reaches the DB.
      await click('Save exposure date');
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect((mockDb.writes[0] as { values: Record<string, unknown> }).values).toEqual({
        occurredAt: new Date(2026, 8, 8),
      });
    });
  });


  describe('only one row editor is open at a time (v0.5.173)', () => {
    // v0.5.173 collapsed the four `editingXId` / `savingXId` pairs into one
    // `editing: { id, field }`. That is strictly safer for cross-*row* state —
    // two rows open at once is now unrepresentable — but it introduces one new
    // way to be wrong that the per-field ids could not be: forgetting to
    // discriminate on `field`, so opening any editor opens all four on that
    // row. Measured: dropping the `field` comparison from `isEditing` left the
    // whole suite green before these tests existed.
    const exp = (id: string, stage: string) => ({
      id,
      stage,
      rating: null,
      notes: 'crunchy',
      occurredAt: new Date(2026, 0, 15),
      mealType: null,
      temperature: null,
      texture: null,
      setting: null,
    });

    const open = async (field: string, stage: string) => {
      await act(async () => {
        fireEvent.click(
          screen.getByLabelText(new RegExp(`^Change ${field} of ${stage} exposure from `)),
        );
      });
    };

    it.each([
      ['stage', 'Set stage: Touch'],
      ['rating', 'Set rating: Enjoyed'],
    ])('opening the %s chip row leaves the notes and date editors closed', async (field, chip) => {
      queueLoad(FOOD, [exp('exp-1', 'smell')]);
      await renderLoaded();

      await open(field, 'Smell');

      expect(screen.getByLabelText(chip)).toBeTruthy();
      expect(screen.queryByLabelText('Exposure notes')).toBeNull();
      expect(screen.queryByLabelText('Exposure date')).toBeNull();
    });

    it('opening the notes editor leaves the date editor and both chip rows closed', async () => {
      queueLoad(FOOD, [exp('exp-1', 'smell')]);
      await renderLoaded();

      await open('notes', 'Smell');

      expect(screen.getByLabelText('Exposure notes')).toBeTruthy();
      expect(screen.queryByLabelText('Exposure date')).toBeNull();
      expect(screen.queryByLabelText('Set stage: Touch')).toBeNull();
      expect(screen.queryByLabelText('Set rating: Enjoyed')).toBeNull();
    });

    it('opening a second field closes the first', async () => {
      // The shared `editing` slot holds one field, so switching fields must
      // swap rather than accumulate — otherwise the row grows an editor per
      // tap and the notes draft stays mounted under the date input.
      queueLoad(FOOD, [exp('exp-1', 'smell')]);
      await renderLoaded();

      await open('notes', 'Smell');
      expect(screen.getByLabelText('Exposure notes')).toBeTruthy();

      await open('date', 'Smell');
      expect(screen.getByLabelText('Exposure date')).toBeTruthy();
      expect(screen.queryByLabelText('Exposure notes')).toBeNull();
    });
  });


  /**
   * Load failures (NEXT_STEPS C15, the v0.5.281–v0.5.284 rule). A failed read
   * is not a missing food, and the history list is per child, so a failed
   * load after a child switch must not pass the previous child's rows off as
   * this one's.
   */
  describe('load failures', () => {
    const tasteRow = {
      id: 'exp-taste',
      stage: 'taste',
      rating: null,
      notes: null,
      occurredAt: new Date(0),
      createdAt: new Date(0),
      mealType: null,
      temperature: null,
      texture: null,
      setting: null,
    };

    /** Let the next `skip` reads through, then fail every read after them. */
    function failReadsAfter(skip: number) {
      const db = mockDb.db as { select: (...args: unknown[]) => unknown };
      const select = db.select;
      let calls = 0;
      db.select = (...args: unknown[]) => {
        calls += 1;
        if (calls > skip) mockDb.failReads();
        return select(...args);
      };
    }

    it('says the load failed, not "Food Not Found", when the food read fails', async () => {
      mockDb.failReads();
      await renderSettled();

      await waitFor(() => expect(screen.getByText("Couldn't Load Food")).toBeTruthy());
      expect(screen.queryByText('Food Not Found')).toBeNull();
    });

    it('retries the load from the failed state', async () => {
      mockDb.failReads();
      await renderSettled();
      await waitFor(() => expect(screen.getByText("Couldn't Load Food")).toBeTruthy());

      // The client mock reads through a getter, so a fresh db is a recovered one.
      mockDb = createMockDb();
      queueLoad();
      await click('Try Again');

      await waitFor(() => expect(screen.getByLabelText('Rename Apple')).toBeTruthy());
      expect(screen.queryByText("Couldn't Load Food")).toBeNull();
    });

    it('says the history failed to load, not "No exposures yet", when only the exposures read fails', async () => {
      mockDb.queueSelect([FOOD]);
      failReadsAfter(1);
      await renderLoaded();

      await waitFor(() => expect(screen.getByText("This child's exposures could not be loaded.")).toBeTruthy());
      expect(screen.queryByText('No exposures yet for this food.')).toBeNull();
      // With no history read there is no stage to bump from.
      expect(screen.queryByLabelText(/^Bump to/)).toBeNull();
    });

    it("does not show the previous child's history or bump target when the new child's read fails", async () => {
      queueLoad(FOOD, [tasteRow]);
      await renderLoaded();
      await waitFor(() => expect(screen.getByLabelText('Bump to Eat')).toBeTruthy());

      mockDb.queueSelect([FOOD]);
      failReadsAfter(1);
      act(() => useChildStore.getState().selectChild('child-2'));

      await waitFor(() => expect(screen.getByText("This child's exposures could not be loaded.")).toBeTruthy());
      expect(screen.queryByLabelText('Bump to Eat')).toBeNull();
      expect(screen.queryByText('Exposure History (1)')).toBeNull();
    });

    it("drops the previous child's progress when the selection is cleared", async () => {
      queueLoad(FOOD, [tasteRow]);
      await renderLoaded();
      expect(screen.getByText(/^1\/\d+$/)).toBeTruthy();

      // Cleared selection: the reload reads the food only, no exposures.
      mockDb.queueSelect([FOOD]);
      await act(async () => {
        useChildStore.getState().clear();
      });

      // ensureSelection leaves no child selected only when the family has
      // none, so there is nothing on the dashboard to pick (v0.5.324).
      await waitFor(() =>
        expect(screen.getByText('Add a child to see exposure history.')).toBeTruthy()
      );
      expect(screen.queryByText(/^1\/\d+$/)).toBeNull();
      expect(screen.getByText(/^0\/\d+$/)).toBeTruthy();

      await click('Add Child');
      expect(mockRouter.push).toHaveBeenCalledWith('/child/add');
    });

    it('keeps the history when a reload for the same child fails', async () => {
      queueLoad(FOOD, [tasteRow]);
      await renderLoaded();

      // The bump's own-child check passes, its insert succeeds, and only the
      // reload after it fails.
      mockDb.queueSelect([{ id: 'child-1' }]);
      failReadsAfter(1);
      await act(async () => {
        fireEvent.click(screen.getByLabelText('Bump to Eat'));
      });

      await waitFor(() => expect(alertSpy.mock.calls.some(([t]) => t === 'Error')).toBe(true));
      expect(screen.getByText('Exposure History (1)')).toBeTruthy();
      expect(screen.queryByText("This child's exposures could not be loaded.")).toBeNull();
    });
  });
});
