/**
 * Screen tests for `app/(tabs)/log.tsx` — the Log Exposure form, the last of
 * NEXT_STEPS gap #1's named targets and the app's primary write path.
 *
 * Every exposure the app ever records is inserted by this one handler, and
 * the row it writes is what the 15/20/30 acceptance threshold, the stage
 * distribution, and the therapist-facing CSV export are all computed from.
 * Two things here are load-bearing and shipped unverified: the child/food
 * required-selection guards (an insert with a blank id would be an orphan
 * row that every downstream join drops silently), and the v0.5.142 repair
 * that clears a `foodId` naming a food deleted since the last load — the
 * form outlives the list, so without it Save persists an orphan exposure.
 *
 * Seams follow `app/(tabs)/__tests__/settings.test.tsx`: mock-prefixed
 * router spy, `useFocusEffect` mocked to a plain `useEffect`, getter-based
 * db mock, and the `SafeAreaProvider` wrapper that `SafeAreaView` requires.
 */
import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Alert } from 'react-native';
import { createMockDb, type MockDb } from '@/src/test-utils/mock-db';
import { SafeArea } from '@/src/test-utils/screen-helpers';

// `setParams` clears the param the way Expo Router would, so a later render
// sees it gone.
const mockParams: { foodId?: string } = {};
const mockRouter = {
  replace: jest.fn(),
  back: jest.fn(),
  push: jest.fn(),
  setParams: jest.fn((next: { foodId?: string }) => {
    if (next.foodId === undefined) delete mockParams.foodId;
    else mockParams.foodId = next.foodId;
  }),
};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({ ...mockParams }),
  // The latest callback is kept so a test can stand in for a second focus.
  useFocusEffect: (cb: () => void) => {
    const { useEffect } = jest.requireActual('react');
    mockFocus.callback = cb;
    useEffect(cb, [cb]);
  },
}));
const mockFocus: { callback: (() => void) | null } = { callback: null };

let mockDb: MockDb;
jest.mock('@/src/db/client', () => ({
  get db() {
    return mockDb.db;
  },
}));

import LogExposureScreen from '../log';
import { useAuthStore } from '@/src/stores/auth-store';
import { useChildStore } from '@/src/stores/child-store';
import { darkTheme, lightTheme } from '@/src/styles/theme';
import { rgb, setMockTheme } from '@/src/test-utils/mock-theme';

const THEMES = [
  ['light', lightTheme],
  ['dark', darkTheme],
] as const;

const EMMA = { id: 'child-1', name: 'Emma', avatarEmoji: '👧' };
const APPLE = { id: 'food-1', name: 'Apple' };
const PEAR = { id: 'food-2', name: 'Pear' };

/** Queue the two reads `loadData` issues, in order: children, then foods. */
function queueLoad(children: unknown[], foods: unknown[]) {
  mockDb.queueSelect(children);
  mockDb.queueSelect(foods);
}

function renderScreen() {
  return render(
    <SafeArea>
      <LogExposureScreen />
    </SafeArea>,
  );
}

function tapSave() {
  fireEvent.click(screen.getByLabelText('Save Exposure'));
}

function lastInsert() {
  const write = mockDb.writes[mockDb.writes.length - 1] as {
    kind: string;
    values: Record<string, unknown>;
  };
  expect(write.kind).toBe('insert');
  return write.values;
}

describe('LogExposureScreen', () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    mockDb = createMockDb();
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
    useChildStore.getState().selectChild(EMMA.id);
    delete mockParams.foodId;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders the loaded children and foods as selectable chips', async () => {
    queueLoad([EMMA], [APPLE, PEAR]);
    renderScreen();

    await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());
    expect(screen.getByLabelText('Select Emma')).toBeTruthy();
    expect(screen.getByLabelText('Select Pear')).toBeTruthy();
  });

  // Food detail's "Log Detailed Exposure" passes its food (v0.5.325). Before,
  // Log kept whatever chip was already selected, so the exposure could land on
  // a different food than the page the parent came from.
  describe('foodId route param', () => {
    it('selects the food named by the param, then clears the param', async () => {
      mockParams.foodId = PEAR.id;
      queueLoad([EMMA], [APPLE, PEAR]);
      renderScreen();

      await waitFor(() => expect(mockRouter.setParams).toHaveBeenCalledWith({ foodId: undefined }));
      tapSave();
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(lastInsert().foodId).toBe(PEAR.id);
    });

    it('replaces a food selected earlier on Log', async () => {
      queueLoad([EMMA], [APPLE, PEAR]);
      const { rerender } = renderScreen();
      await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());
      fireEvent.click(screen.getByLabelText('Select Apple'));

      // The parent opens Pear's detail page and taps Log Detailed Exposure.
      mockParams.foodId = PEAR.id;
      queueLoad([EMMA], [APPLE, PEAR]);
      rerender(
        <SafeArea>
          <LogExposureScreen />
        </SafeArea>,
      );
      await act(async () => {
        mockFocus.callback?.();
      });

      await waitFor(() => expect(mockRouter.setParams).toHaveBeenCalled());
      tapSave();
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(lastInsert().foodId).toBe(PEAR.id);
    });

    it('does not re-apply a consumed param over a later pick', async () => {
      mockParams.foodId = PEAR.id;
      queueLoad([EMMA], [APPLE, PEAR]);
      renderScreen();
      await waitFor(() => expect(mockRouter.setParams).toHaveBeenCalled());

      fireEvent.click(screen.getByLabelText('Select Apple'));
      queueLoad([EMMA], [APPLE, PEAR]);
      await act(async () => {
        mockFocus.callback?.();
      });

      tapSave();
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(lastInsert().foodId).toBe(APPLE.id);
    });

    it('ignores a param naming a food outside the loaded list', async () => {
      mockParams.foodId = 'food-elsewhere';
      queueLoad([EMMA], [APPLE, PEAR]);
      renderScreen();
      await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());

      tapSave();
      expect(mockDb.writes).toHaveLength(0);
    });
  });

  it('shows the add-food call to action when the family has no foods', async () => {
    queueLoad([EMMA], []);
    renderScreen();

    await waitFor(() =>
      expect(screen.getByLabelText('Add foods to start logging exposures')).toBeTruthy(),
    );
  });

  // Settings lets a parent delete the last child. Before v0.5.323 the Child
  // row was then blank (ChildSelector renders nothing for an empty list), the
  // rest of the form still filled in, and Save said "Select a child" with
  // nothing to select and no way to add one from this screen.
  it('offers Add Child when the family has no children (v0.5.323)', async () => {
    useChildStore.getState().clear();
    queueLoad([], [APPLE]);
    renderScreen();

    const cta = await screen.findByLabelText('Add a child to start logging exposures');
    expect(getComputedStyle(cta).minHeight).toBe('44px');
    fireEvent.click(cta);
    expect(mockRouter.push).toHaveBeenCalledWith('/child/add');
  });

  it('shows no Add Child prompt once the family has a child', async () => {
    queueLoad([EMMA], [APPLE]);
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText('Select Emma')).toBeTruthy());
    expect(screen.queryByLabelText('Add a child to start logging exposures')).toBeNull();
  });

  it('gives the food chips, Add New link and details toggle 44pt tap targets (v0.5.270)', async () => {
    // Each was a line of 14px text plus padding: 35-39px, and a ~20px Add New
    // link. The food chip is the control every exposure log taps.
    queueLoad([EMMA], [APPLE]);
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());

    for (const label of ['Select Apple', 'Add new food', 'Show additional details']) {
      expect([label, getComputedStyle(screen.getByLabelText(label)).minHeight]).toEqual([label, '44px']);
    }
  });

  it('gives the empty-foods call to action a 44pt tap target (v0.5.270)', async () => {
    queueLoad([EMMA], []);
    renderScreen();
    const cta = await screen.findByLabelText('Add foods to start logging exposures');
    expect(getComputedStyle(cta).minHeight).toBe('44px');
  });

  it('blocks Save with no food selected and writes nothing', async () => {
    queueLoad([EMMA], [APPLE]);
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());

    tapSave();

    // A blank foodId would insert an exposure row that every downstream
    // join drops silently — the schema owns the rejection, the screen must
    // surface it inline and never reach the insert.
    await waitFor(() => expect(screen.getByText('Select a food')).toBeTruthy());
    expect(mockDb.writes).toHaveLength(0);
  });

  it('blocks Save with no child selected and writes nothing', async () => {
    useChildStore.getState().clear();
    queueLoad([], [APPLE]);
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());

    fireEvent.click(screen.getByLabelText('Select Apple'));
    tapSave();

    await waitFor(() => expect(screen.getByText('Select a child')).toBeTruthy());
    expect(mockDb.writes).toHaveLength(0);
  });

  it('clears the "Select a food" error as soon as a food is picked', async () => {
    // The chip writes through setValue, which react-hook-form does not
    // re-validate by default, so the error used to stay on screen beside a
    // selected chip until the next Save.
    queueLoad([EMMA], [APPLE]);
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());

    tapSave();
    await waitFor(() => expect(screen.getByText('Select a food')).toBeTruthy());

    fireEvent.click(screen.getByLabelText('Select Apple'));
    await waitFor(() => expect(screen.queryByText('Select a food')).toBeNull());
    expect(mockDb.writes).toHaveLength(0);
  });

  it('clears the "Select a child" error once a child becomes selected', async () => {
    // A child added after a failed Save reaches the form through the store
    // effect, not a tap; that path must clear the stale error too.
    useChildStore.getState().clear();
    queueLoad([], [APPLE]);
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());

    tapSave();
    await waitFor(() => expect(screen.getByText('Select a child')).toBeTruthy());

    act(() => useChildStore.getState().selectChild(EMMA.id));
    await waitFor(() => expect(screen.queryByText('Select a child')).toBeNull());
  });

  it('inserts the exposure with the selected child, food and stage', async () => {
    queueLoad([EMMA], [APPLE, PEAR]);
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText('Select Pear')).toBeTruthy());

    fireEvent.click(screen.getByLabelText('Select Pear'));
    fireEvent.click(screen.getByLabelText('Stage: Smell'));
    tapSave();

    await waitFor(() => expect(mockDb.writes).toHaveLength(1));
    const values = lastInsert();
    expect(values.childId).toBe(EMMA.id);
    expect(values.foodId).toBe(PEAR.id);
    expect(values.stage).toBe('smell');
    expect(values.loggedBy).toBe('user-1');
    // The optional dimensions are `.optional()` in the schema and nullable
    // in SQLite; "not recorded" has to land as null, not as ''.
    expect(values.rating).toBeNull();
    expect(values.notes).toBeNull();
    expect(alertSpy.mock.calls[0][0]).toBe('Logged!');
  });

  it('defaults the stage to tolerate, the entry level of the hierarchy', async () => {
    queueLoad([EMMA], [APPLE]);
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());

    fireEvent.click(screen.getByLabelText('Select Apple'));
    tapSave();

    await waitFor(() => expect(mockDb.writes).toHaveLength(1));
    expect(lastInsert().stage).toBe('tolerate');
  });

  it('keeps the child but clears the food after a successful save', async () => {
    queueLoad([EMMA], [APPLE]);
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());

    fireEvent.click(screen.getByLabelText('Select Apple'));
    tapSave();
    await waitFor(() => expect(mockDb.writes).toHaveLength(1));

    // v0.5.7: a parent logs several short exposures per meal, so the child
    // must survive the reset while the food must not (logging the same food
    // twice by accident double-counts toward the acceptance threshold).
    tapSave();
    await waitFor(() => expect(screen.getByText('Select a food')).toBeTruthy());
    expect(screen.queryByText('Select a child')).toBeNull();
    expect(mockDb.writes).toHaveLength(1);
  });

  /**
   * Backdating (v0.5.164). Before this the handler stamped `occurredAt:
   * new Date()` unconditionally, so an exposure logged the morning after was
   * recorded as today — misreporting the dashboard's Today count, the
   * Progress tab's trailing-7-day window, and the date column of the CSV a
   * therapist reads. Exposures are logged after the fact by design.
   */
  describe('backdating the exposure date', () => {
    async function openDetails() {
      await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());
      fireEvent.click(screen.getByLabelText('Show additional details'));
      return screen.getByLabelText('Date (optional)');
    }

    const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
    const ymd = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;

    it('stamps the current time when the date field is left blank', async () => {
      queueLoad([EMMA], [APPLE]);
      renderScreen();
      await openDetails();

      const before = Date.now();
      fireEvent.click(screen.getByLabelText('Select Apple'));
      tapSave();

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      const occurredAt = lastInsert().occurredAt as Date;
      expect(occurredAt).toBeInstanceOf(Date);
      expect(occurredAt.getTime()).toBeGreaterThanOrEqual(before);
    });

    it('persists a backdated day at local midnight', async () => {
      queueLoad([EMMA], [APPLE]);
      renderScreen();
      const input = await openDetails();

      const past = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
      fireEvent.change(input, { target: { value: ymd(past) } });
      fireEvent.click(screen.getByLabelText('Select Apple'));
      tapSave();

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      const occurredAt = lastInsert().occurredAt as Date;
      // Local, not UTC: a UTC parse would put a user west of Greenwich on the
      // previous calendar day, outside the day they actually named.
      expect(occurredAt.getFullYear()).toBe(past.getFullYear());
      expect(occurredAt.getMonth()).toBe(past.getMonth());
      expect(occurredAt.getDate()).toBe(past.getDate());
      expect(occurredAt.getHours()).toBe(0);
    });

    it("rejects a date before the child's birth inline and writes nothing", async () => {
      // A year typo (2025 for 2026) used to save, and the CSV then showed the
      // row with a blank age_months. Relative dates: the backdate window is
      // MAX_BACKDATE_YEARS, so a fixed fixture would age out of it.
      queueLoad([{ ...EMMA, dateOfBirth: ymd(daysAgo(30)) }], [APPLE]);
      renderScreen();
      const input = await openDetails();

      fireEvent.change(input, { target: { value: ymd(daysAgo(31)) } });
      fireEvent.click(screen.getByLabelText('Select Apple'));
      tapSave();

      await waitFor(() =>
        expect(screen.getByText("Date is before Emma's date of birth")).toBeTruthy(),
      );
      expect(mockDb.writes).toHaveLength(0);
    });

    it('accepts a backdate on the day of birth', async () => {
      queueLoad([{ ...EMMA, dateOfBirth: ymd(daysAgo(30)) }], [APPLE]);
      renderScreen();
      const input = await openDetails();

      fireEvent.change(input, { target: { value: ymd(daysAgo(30)) } });
      fireEvent.click(screen.getByLabelText('Select Apple'));
      tapSave();

      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
    });

    it('reopens the hidden details when the date is before birth', async () => {
      queueLoad([{ ...EMMA, dateOfBirth: ymd(daysAgo(30)) }], [APPLE]);
      renderScreen();
      const input = await openDetails();
      fireEvent.change(input, { target: { value: ymd(daysAgo(31)) } });
      fireEvent.click(screen.getByLabelText('Hide additional details'));
      expect(screen.queryByLabelText('Date (optional)')).toBeNull();

      fireEvent.click(screen.getByLabelText('Select Apple'));
      tapSave();

      await waitFor(() =>
        expect(screen.getByText("Date is before Emma's date of birth")).toBeTruthy(),
      );
      expect(mockDb.writes).toHaveLength(0);
    });

    it('rejects a future date inline and writes nothing', async () => {
      // A future-dated row is invisible in every backward-looking window and
      // would sit at the top of the therapist's CSV forever.
      queueLoad([EMMA], [APPLE]);
      renderScreen();
      const input = await openDetails();

      const future = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
      fireEvent.change(input, { target: { value: ymd(future) } });
      fireEvent.click(screen.getByLabelText('Select Apple'));
      tapSave();

      await waitFor(() =>
        expect(screen.getByText('Date cannot be in the future')).toBeTruthy(),
      );
      expect(mockDb.writes).toHaveLength(0);
    });

    it('reopens the hidden details so a rejected date is not a silent Save', async () => {
      // The typed date survives "Hide Details", but its error renders only
      // inside that section; Save used to do nothing and say nothing.
      queueLoad([EMMA], [APPLE]);
      renderScreen();
      const input = await openDetails();

      fireEvent.change(input, { target: { value: '09/08/2026' } });
      fireEvent.click(screen.getByLabelText('Hide additional details'));
      expect(screen.queryByLabelText('Date (optional)')).toBeNull();
      fireEvent.click(screen.getByLabelText('Select Apple'));
      tapSave();

      await waitFor(() => expect(screen.getByLabelText('Date (optional)')).toBeTruthy());
      expect(screen.getByText('Date must be a valid YYYY-MM-DD date')).toBeTruthy();
      expect(mockDb.writes).toHaveLength(0);
    });

    it('rejects a malformed date inline and writes nothing', async () => {
      queueLoad([EMMA], [APPLE]);
      renderScreen();
      const input = await openDetails();

      fireEvent.change(input, { target: { value: '09/08/2026' } });
      fireEvent.click(screen.getByLabelText('Select Apple'));
      tapSave();

      await waitFor(() =>
        expect(screen.getByText('Date must be a valid YYYY-MM-DD date')).toBeTruthy(),
      );
      expect(mockDb.writes).toHaveLength(0);
    });

    it('clears the note after a save, so Log Another does not show it on the next exposure', async () => {
      queueLoad([EMMA], [APPLE]);
      renderScreen();
      await openDetails();

      const notes = screen.getByLabelText('Notes (optional)') as HTMLTextAreaElement;
      fireEvent.change(notes, { target: { value: 'gagged on texture' } });
      fireEvent.click(screen.getByLabelText('Select Apple'));
      tapSave();
      await waitFor(() => expect(mockDb.writes).toHaveLength(1));
      expect(lastInsert().notes).toBe('gagged on texture');

      // The details stay open after the save. React Native pushes a `value` to
      // the native text box only when it is a string, so a reset that left
      // `notes` undefined kept the old note on screen, while the next save
      // stored none.
      await waitFor(() =>
        expect((screen.getByLabelText('Notes (optional)') as HTMLTextAreaElement).value).toBe(''),
      );
    });

    /**
     * There is deliberately no "the date clears after a successful save" test.
     * One was written and then removed: it passed with `occurredOn: ''`
     * deleted from the post-submit `reset(...)`, because react-hook-form's
     * an omitted field falls back to its `defaultValues` entry, which for
     * `occurredOn` is also ''. (`notes` had no default, so it fell to
     * undefined and kept the old text; see the test above.)
     * The assertion therefore could not tell the two implementations apart.
     * The explicit `occurredOn: ''` is kept in the reset for symmetry with
     * the other fields, but it is not load-bearing and is not pinned here.
     */
  });

  it('alerts on a failed load and renders no food chips', async () => {
    mockDb.failReads();
    renderScreen();

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Error');
    expect(screen.queryByLabelText('Select Apple')).toBeNull();
  });

  // The v0.5.282 rule: with nothing of this family's on screen, a failed load
  // must say so. An empty food row reads "No foods yet — tap to add your first
  // one", which invites re-adding a library that only could not be read; after
  // a family switch the old chips would let Save log another family's food.
  describe('load failures', () => {
    it('says the load failed, not "No foods yet", when the first load fails', async () => {
      mockDb.failReads();
      renderScreen();

      await waitFor(() => expect(screen.getByText("Couldn't Load")).toBeTruthy());
      expect(screen.queryByText(/No foods yet/)).toBeNull();
      expect(screen.queryByLabelText('Save Exposure')).toBeNull();
    });

    it('retries the load from the failed state', async () => {
      mockDb.failReads();
      renderScreen();
      await waitFor(() => expect(screen.getByText("Couldn't Load")).toBeTruthy());

      // The client mock reads through a getter, so a fresh db is a recovered one.
      mockDb = createMockDb();
      queueLoad([EMMA], [APPLE]);
      fireEvent.click(screen.getByLabelText('Try Again'));

      await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());
      expect(screen.queryByText("Couldn't Load")).toBeNull();
    });

    it("hides the previous family's foods when the new family's load fails", async () => {
      queueLoad([EMMA], [APPLE]);
      renderScreen();
      await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());

      mockDb.failReads();
      act(() => {
        useAuthStore.getState().login({
          userId: 'user-2',
          familyId: 'fam-2',
          email: 'bo@tonguetutor.app',
          displayName: 'Bo',
        });
      });

      await waitFor(() => expect(screen.getByText("Couldn't Load")).toBeTruthy());
      expect(screen.queryByLabelText('Select Apple')).toBeNull();
      expect(screen.queryByLabelText('Save Exposure')).toBeNull();
    });

    it('keeps the form when a refresh for the same family fails', async () => {
      queueLoad([EMMA], [APPLE]);
      renderScreen();
      await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());

      mockDb.failReads();
      await act(async () => {
        mockFocus.callback?.();
      });

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(screen.getByLabelText('Select Apple')).toBeTruthy();
      expect(screen.getByLabelText('Save Exposure')).toBeTruthy();
      expect(screen.queryByText("Couldn't Load")).toBeNull();
    });
  });

  it('alerts and does not clear the form when the insert fails', async () => {
    queueLoad([EMMA], [APPLE]);
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());

    const chip = screen.getByLabelText('Select Apple');
    // Fail the insert only, after the load has already resolved.
    mockDb.failNextWrite(new Error('insert failed'));
    fireEvent.click(chip);
    tapSave();

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Error');
    // The selection survives, so the parent can retry without re-tapping:
    // the form was not reset, so Save re-validates cleanly rather than
    // surfacing the "Select a food" error. (react-native-web does not
    // serialize `accessibilityState.selected`, so the chip's highlight is
    // not assertable directly — the retry is the observable behaviour.)
    expect(screen.queryByText('Select a food')).toBeNull();
    tapSave();
    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(2));
    expect(alertSpy.mock.calls[1][0]).toBe('Logged!');
    expect(mockDb.writes).toHaveLength(1);
  });

  // This is the screen a parent uses at every meal, so a light token left on
  // it is the one most likely to be seen. Selected and unselected chips are
  // both pinned: the selected state is told apart only by its colours.
  describe('theme', () => {
    afterEach(() => setMockTheme('light'));

    it.each(THEMES)('paints the form and its chips with the %s tokens', async (name, theme) => {
      setMockTheme(name);
      queueLoad([EMMA], [APPLE, PEAR]);
      renderScreen();
      await waitFor(() => expect(screen.getByLabelText('Select Apple')).toBeTruthy());
      fireEvent.click(screen.getByLabelText('Select Apple'));
      fireEvent.click(screen.getByLabelText('Show additional details'));
      fireEvent.click(screen.getByLabelText('Meal: Breakfast'));

      // The first ancestor of the title that paints a background is the screen.
      let container = screen.getByText('Log Exposure').parentElement!;
      const unpainted = ['', 'rgba(0, 0, 0, 0)'];
      while (unpainted.includes(getComputedStyle(container).backgroundColor)) {
        container = container.parentElement!;
      }
      const color = (text: string) => getComputedStyle(screen.getByText(text)).color;
      const box = (label: string) => {
        const style = getComputedStyle(screen.getByLabelText(label));
        return { background: style.backgroundColor, border: style.borderTopColor };
      };
      const notes = screen.getByLabelText('Notes (optional)');
      const notesStyle = getComputedStyle(notes);
      const c = theme.colors;
      expect({
        background: getComputedStyle(container).backgroundColor,
        title: color('Log Exposure'),
        subtitle: color('Record a food interaction'),
        sectionLabel: color('Food'),
        addLink: color('+ Add New'),
        selectedFood: box('Select Apple'),
        unselectedFood: getComputedStyle(screen.getByLabelText('Select Pear')).backgroundColor,
        foodText: color('Pear'),
        detailsToggle: color('Hide Details'),
        selectedMeal: box('Meal: Breakfast'),
        selectedMealText: color('Breakfast'),
        unselectedMeal: box('Meal: Lunch'),
        unselectedMealText: color('Lunch'),
        notes: {
          background: notesStyle.backgroundColor,
          color: notesStyle.color,
          border: notesStyle.borderTopColor,
          placeholder: notes.style.getPropertyValue('--placeholderTextColor'),
        },
      }).toEqual({
        background: rgb(c.background),
        title: rgb(c.text),
        subtitle: rgb(c.textSecondary),
        sectionLabel: rgb(c.text),
        addLink: rgb(c.primaryStrong),
        selectedFood: { background: rgb(c.primaryLight), border: rgb(c.primary) },
        unselectedFood: rgb(c.surface),
        foodText: rgb(c.text),
        detailsToggle: rgb(c.primaryStrong),
        selectedMeal: { background: rgb(c.primaryLight), border: rgb(c.primary) },
        selectedMealText: rgb(c.primaryStrong),
        unselectedMeal: { background: rgb(c.surface), border: rgb(c.border) },
        unselectedMealText: rgb(c.textSecondary),
        notes: {
          background: rgb(c.inputBackground),
          color: rgb(c.text),
          border: rgb(c.border),
          // react-native-web passes placeholderTextColor through unconverted.
          placeholder: c.textTertiary,
        },
      });
    });

    // A new family's first visit lands here with no foods, so the call to
    // action and the inline error a premature Save raises are the whole form.
    it.each(THEMES)('paints the empty-foods call to action with the %s tokens', async (name, theme) => {
      setMockTheme(name);
      queueLoad([EMMA], []);
      renderScreen();
      const cta = await screen.findByLabelText('Add foods to start logging exposures');
      tapSave();
      await waitFor(() => expect(screen.getByText('Select a food')).toBeTruthy());

      const ctaStyle = getComputedStyle(cta);
      const color = (text: string) => getComputedStyle(screen.getByText(text)).color;
      const c = theme.colors;
      expect({
        background: ctaStyle.backgroundColor,
        border: ctaStyle.borderTopColor,
        text: color('No foods yet — tap to add your first one →'),
        error: color('Select a food'),
      }).toEqual({
        background: rgb(c.primaryLight),
        border: rgb(c.primary),
        text: rgb(c.primaryStrong),
        error: rgb(c.error),
      });
    });
  });
});
